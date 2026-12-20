import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  listBranches,
  resolveBranchUpdateMethod,
  updateBranches,
  pullRemoteIntoCurrent,
  getOperationState,
  getWorkspaceStatus,
  abortMerge,
  rebaseAbort,
  rebaseContinue,
  clearGitCommandLogs,
  getGitCommandLogs,
} from '../index.js';

const execFileAsync = promisify(execFile);

let baseDir = '';
let remoteDir = '';
let repoDir = '';
let otherDir = '';
let previousConfigGlobal: string | undefined;
let previousConfigNoSystem: string | undefined;

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function configureRepo(dir: string): Promise<void> {
  await git(['config', 'user.name', 'Tester'], dir);
  await git(['config', 'user.email', 'tester@example.com'], dir);
  await git(['config', 'commit.gpgsign', 'false'], dir);
  // 固定换行，避免 Windows autocrlf 让冲突测试内容变化
  await git(['config', 'core.autocrlf', 'false'], dir);
}

async function commitFile(
  dir: string,
  file: string,
  content: string,
  message: string,
): Promise<string> {
  writeFileSync(join(dir, file), content);
  await git(['add', file], dir);
  await git(['commit', '-q', '-m', message], dir);
  return git(['rev-parse', 'HEAD'], dir);
}

async function pushFromOther(file: string, content: string, message: string): Promise<string> {
  return commitAndPush(otherDir, file, content, message);
}

async function commitAndPush(
  dir: string,
  file: string,
  content: string,
  message: string,
  branch?: string,
): Promise<string> {
  const oid = await commitFile(dir, file, content, message);
  await git(['push', '-q', ...(branch ? ['origin', branch] : [])], dir);
  return oid;
}

beforeEach(async () => {
  // 用原生真实路径，避免 Windows 8.3 短路径与 git worktree 输出的长路径不一致
  baseDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gm-update-')));
  // 隔离用户/系统 git 配置（如全局 pull.rebase），避免策略解析测试受本机配置影响
  previousConfigGlobal = process.env.GIT_CONFIG_GLOBAL;
  previousConfigNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = join(baseDir, 'empty-global-config');
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  process.env.GIT_CONFIG_NOSYSTEM = '1';

  remoteDir = join(baseDir, 'origin.git');
  repoDir = join(baseDir, 'repo');
  otherDir = join(baseDir, 'other');

  mkdirSync(remoteDir);
  await git(['init', '-q', '--bare'], remoteDir);
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], remoteDir);

  mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], repoDir);
  await configureRepo(repoDir);
  await commitFile(repoDir, 'a.txt', 'base\n', 'init');
  await git(['remote', 'add', 'origin', remoteDir], repoDir);
  await git(['push', '-q', '-u', 'origin', 'main'], repoDir);

  await git(['clone', '-q', remoteDir, otherDir], baseDir);
  await configureRepo(otherDir);
  await git(['checkout', '-q', 'main'], otherDir);
});

afterEach(() => {
  if (previousConfigGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = previousConfigGlobal;
  if (previousConfigNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = previousConfigNoSystem;
  rmSync(baseDir, { recursive: true, force: true });
});

describe('resolveBranchUpdateMethod', () => {
  it('默认 merge，显式模式优先', async () => {
    expect(await resolveBranchUpdateMethod('main', { cwd: repoDir })).toEqual({
      method: 'merge',
      source: 'default',
    });
    expect(await resolveBranchUpdateMethod('main', { cwd: repoDir }, 'rebase')).toEqual({
      method: 'rebase',
      source: 'explicit',
    });
  });

  it('pull.rebase=true 走 rebase', async () => {
    await git(['config', 'pull.rebase', 'true'], repoDir);
    expect(await resolveBranchUpdateMethod('main', { cwd: repoDir })).toEqual({
      method: 'rebase',
      source: 'pull-config',
    });
  });

  it('branch.<name>.rebase=false 显式覆盖 pull.rebase=true', async () => {
    await git(['config', 'pull.rebase', 'true'], repoDir);
    await git(['config', 'branch.main.rebase', 'false'], repoDir);
    expect(await resolveBranchUpdateMethod('main', { cwd: repoDir })).toEqual({
      method: 'merge',
      source: 'branch-config',
    });
  });

  it('branch.<name>.rebase=interactive 视为 rebase；未知值回退', async () => {
    await git(['config', 'branch.main.rebase', 'interactive'], repoDir);
    expect((await resolveBranchUpdateMethod('main', { cwd: repoDir })).method).toBe('rebase');

    await git(['config', 'branch.main.rebase', 'weird-value'], repoDir);
    expect(await resolveBranchUpdateMethod('main', { cwd: repoDir })).toEqual({
      method: 'merge',
      source: 'default',
    });
  });
});

describe('listBranches 扩展字段', () => {
  it('返回本地分支 upstream 与 worktreePath', async () => {
    await git(['checkout', '-b', 'feature'], repoDir);
    await git(['push', '-q', '-u', 'origin', 'feature'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);

    const worktreePath = join(baseDir, 'wt-feature');
    await git(['worktree', 'add', '-q', worktreePath, 'feature'], repoDir);

    const branches = await listBranches({ cwd: repoDir });
    const main = branches.find((b) => b.name === 'main');
    const feature = branches.find((b) => b.name === 'feature');
    const remoteFeature = branches.find((b) => b.name === 'origin/feature');

    expect(main?.upstream).toBe('origin/main');
    expect(main?.worktreePath).toBeTruthy();
    expect(feature?.upstream).toBe('origin/feature');
    expect(feature?.isCurrent).toBe(false);
    expect(resolve(feature?.worktreePath ?? '')).toBe(resolve(worktreePath));
    expect(remoteFeature?.isRemote).toBe(true);
    expect(remoteFeature?.worktreePath).toBeUndefined();
  });
});

describe('updateBranches 当前分支', () => {
  it('默认 merge：fetch 后更新当前分支；再次调用为 up-to-date', async () => {
    await pushFromOther('b.txt', 'remote\n', 'remote change');

    const report = await updateBranches(['main'], { cwd: repoDir });
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'updated',
      location: 'current',
      method: 'merge',
    });
    expect(readFileSync(join(repoDir, 'b.txt'), 'utf8')).toBe('remote\n');

    const again = await updateBranches(['main'], { cwd: repoDir });
    expect(again.results[0]).toMatchObject({ status: 'up-to-date', location: 'current' });
  });

  it('显式 rebase：本地提交变基到远程提交之上且保留两边改动', async () => {
    await commitFile(repoDir, 'local.txt', 'local\n', 'local commit');
    await pushFromOther('remote.txt', 'remote\n', 'remote commit');

    const report = await updateBranches(['main'], { cwd: repoDir, mode: 'rebase' });
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'updated',
      location: 'current',
      method: 'rebase',
    });
    expect(existsSync(join(repoDir, 'local.txt'))).toBe(true);
    expect(existsSync(join(repoDir, 'remote.txt'))).toBe(true);
    expect(await git(['rev-list', '--merges', '--count', 'HEAD'], repoDir)).toBe('0');
    const log = await git(['log', '--oneline', '-2'], repoDir);
    expect(log.split('\n')[0]).toContain('local commit');
    expect(log.split('\n')[1]).toContain('remote commit');
  });

  it('auto 策略遵循 branch.<name>.rebase=true', async () => {
    await git(['config', 'branch.main.rebase', 'true'], repoDir);
    await commitFile(repoDir, 'local.txt', 'local\n', 'local commit');
    await pushFromOther('remote.txt', 'remote\n', 'remote commit');

    const report = await updateBranches(['main'], { cwd: repoDir });
    expect(report.results[0]).toMatchObject({ method: 'rebase', status: 'updated' });
    expect(await git(['rev-list', '--merges', '--count', 'HEAD'], repoDir)).toBe('0');
  });

  it('merge 冲突返回结构化冲突结果，可放弃合并', async () => {
    await commitFile(repoDir, 'a.txt', 'local\n', 'local edit');
    await pushFromOther('a.txt', 'remote\n', 'remote edit');

    const report = await updateBranches(['main'], { cwd: repoDir, mode: 'merge' });
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'failed',
      location: 'current',
      method: 'merge',
      reason: 'conflict',
    });
    expect(report.results[0]?.conflicts).toContain('a.txt');
    expect(await getOperationState({ cwd: repoDir })).toBe('merge');
    expect((await getWorkspaceStatus({ cwd: repoDir })).operation).toBe('merge');

    const second = await updateBranches(['main'], { cwd: repoDir });
    expect(second.results[0]).toMatchObject({ status: 'failed', reason: 'not-ready' });

    await abortMerge({ cwd: repoDir });
    expect(await getOperationState({ cwd: repoDir })).toBeNull();
    expect(await git(['status', '--porcelain'], repoDir)).toBe('');
  });

  it('rebase 冲突返回结构化结果，支持放弃与继续变基（非交互）', async () => {
    await commitFile(repoDir, 'a.txt', 'local\n', 'local edit');
    await pushFromOther('a.txt', 'remote\n', 'remote edit');

    const report = await updateBranches(['main'], { cwd: repoDir, mode: 'rebase' });
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'failed',
      location: 'current',
      method: 'rebase',
      reason: 'conflict',
    });
    expect(report.results[0]?.conflicts).toContain('a.txt');
    expect(await getOperationState({ cwd: repoDir })).toBe('rebase');
    expect((await getWorkspaceStatus({ cwd: repoDir })).operation).toBe('rebase');

    // 解决冲突后继续变基：不应卡在编辑器
    writeFileSync(join(repoDir, 'a.txt'), 'resolved\n');
    await git(['add', 'a.txt'], repoDir);
    await rebaseContinue({ cwd: repoDir });
    expect(await getOperationState({ cwd: repoDir })).toBeNull();
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('resolved\n');
    expect(await git(['rev-list', '--merges', '--count', 'HEAD'], repoDir)).toBe('0');
  });

  it('rebase 冲突后可放弃变基', async () => {
    await commitFile(repoDir, 'a.txt', 'local\n', 'local edit');
    await pushFromOther('a.txt', 'remote\n', 'remote edit');

    await updateBranches(['main'], { cwd: repoDir, mode: 'rebase' });
    expect(await getOperationState({ cwd: repoDir })).toBe('rebase');
    await rebaseAbort({ cwd: repoDir });
    expect(await getOperationState({ cwd: repoDir })).toBeNull();
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('local\n');
  });
});

describe('updateBranches 其它 worktree 与未检出的分支', () => {
  it('其它 worktree 中检出的分支仅 fast-forward 更新', async () => {
    await git(['checkout', '-q', '-b', 'feature'], repoDir);
    await git(['push', '-q', '-u', 'origin', 'feature'], repoDir);
    await commitFile(repoDir, 'feature.txt', 'v1\n', 'feature v1');
    await git(['push', '-q'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);

    const worktreePath = join(baseDir, 'wt-feature');
    await git(['worktree', 'add', '-q', worktreePath, 'feature'], repoDir);

    await git(['fetch', '-q', 'origin', 'feature'], otherDir);
    await git(['checkout', '-q', '-b', 'feature', 'origin/feature'], otherDir);
    await commitAndPush(otherDir, 'feature.txt', 'v2\n', 'feature v2', 'feature');

    const report = await updateBranches(['feature'], { cwd: repoDir });
    expect(report.results[0]).toMatchObject({
      branch: 'feature',
      status: 'updated',
      location: 'worktree',
    });
    expect(resolve(report.results[0]?.worktreePath ?? '')).toBe(resolve(worktreePath));
    expect(readFileSync(join(worktreePath, 'feature.txt'), 'utf8')).toBe('v2\n');
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('base\n');
  });

  it('其它 worktree 分支分叉时报 diverged 且不移动引用', async () => {
    await git(['checkout', '-q', '-b', 'feature'], repoDir);
    await commitFile(repoDir, 'feature.txt', 'v1\n', 'feature v1');
    await git(['push', '-q', '-u', 'origin', 'feature'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);

    const worktreePath = join(baseDir, 'wt-feature');
    await git(['worktree', 'add', '-q', worktreePath, 'feature'], repoDir);
    await commitFile(worktreePath, 'local.txt', 'local\n', 'local diverge');

    await git(['fetch', '-q', 'origin', 'feature'], otherDir);
    await git(['checkout', '-q', '-b', 'feature', 'origin/feature'], otherDir);
    await commitAndPush(otherDir, 'remote.txt', 'remote\n', 'remote diverge', 'feature');

    const before = await git(['rev-parse', 'refs/heads/feature'], repoDir);
    const report = await updateBranches(['feature'], { cwd: repoDir });
    expect(report.results[0]).toMatchObject({
      branch: 'feature',
      status: 'failed',
      location: 'worktree',
      reason: 'diverged',
    });
    expect(resolve(report.results[0]?.worktreePath ?? '')).toBe(resolve(worktreePath));
    expect(await git(['rev-parse', 'refs/heads/feature'], repoDir)).toBe(before);
  });

  it('其它 worktree 路径缺失报 worktree-missing', async () => {
    await git(['checkout', '-q', '-b', 'feature'], repoDir);
    await git(['push', '-q', '-u', 'origin', 'feature'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);

    const worktreePath = join(baseDir, 'wt-gone');
    await git(['worktree', 'add', '-q', worktreePath, 'feature'], repoDir);
    // 只删目录不 prune：git worktree list 仍记录该分支路径，但路径已不存在
    rmSync(worktreePath, { recursive: true, force: true });

    await pushFromOther('feature.txt', 'remote\n', 'remote update');
    // 当前 feature 分支还没跟踪 feature? 已设置 upstream origin/feature
    const report = await updateBranches(['feature'], { cwd: repoDir });
    expect(report.results[0]).toMatchObject({
      branch: 'feature',
      status: 'failed',
      location: 'worktree',
      reason: 'worktree-missing',
    });
    expect(resolve(report.results[0]?.worktreePath ?? '')).toBe(resolve(worktreePath));
  });

  it('未检出分支通过 update-ref fast-forward；分叉时不动引用', async () => {
    await git(['checkout', '-q', '-b', 'topic'], repoDir);
    await git(['push', '-q', '-u', 'origin', 'topic'], repoDir);
    await commitFile(repoDir, 'topic.txt', 'v1\n', 'topic v1');
    await git(['push', '-q'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);

    await git(['fetch', '-q', 'origin', 'topic'], otherDir);
    await git(['checkout', '-q', '-b', 'topic', 'origin/topic'], otherDir);
    await commitAndPush(otherDir, 'topic.txt', 'v2\n', 'topic v2', 'topic');
    const remoteTip = await git(['rev-parse', 'refs/heads/topic'], otherDir);

    const report = await updateBranches(['topic'], { cwd: repoDir });
    expect(report.results[0]).toMatchObject({
      branch: 'topic',
      status: 'updated',
      location: 'ref',
    });
    expect(await git(['rev-parse', 'refs/heads/topic'], repoDir)).toBe(remoteTip);

    // 分叉：本地 topic 新增提交，远程也不同
    await git(['checkout', '-q', 'topic'], repoDir);
    await commitFile(repoDir, 'topic-local.txt', 'local\n', 'topic local');
    await git(['checkout', '-q', 'main'], repoDir);
    await commitAndPush(otherDir, 'topic-remote.txt', 'remote\n', 'topic remote', 'topic');
    const localTip = await git(['rev-parse', 'refs/heads/topic'], repoDir);

    const diverged = await updateBranches(['topic'], { cwd: repoDir });
    expect(diverged.results[0]).toMatchObject({
      branch: 'topic',
      status: 'failed',
      location: 'ref',
      reason: 'diverged',
    });
    expect(await git(['rev-parse', 'refs/heads/topic'], repoDir)).toBe(localTip);
  });
});

describe('updateBranches 批量与错误处理', () => {
  it('无上游/不存在分支返回结构化失败，批量结果按输入顺序且部分成功不阻断', async () => {
    await git(['branch', 'local-only'], repoDir);
    await pushFromOther('b.txt', 'remote\n', 'remote change');

    const report = await updateBranches(['local-only', 'no-such', 'main'], { cwd: repoDir });
    expect(report.results.map((r) => [r.branch, r.status])).toEqual([
      ['local-only', 'failed'],
      ['no-such', 'failed'],
      ['main', 'updated'],
    ]);
    expect(report.results[0]).toMatchObject({ reason: 'no-upstream', location: 'ref' });
    expect(report.results[1]).toMatchObject({ reason: 'no-branch', location: 'ref' });
  });

  it('remote branch 已删除时返回 upstream-missing', async () => {
    await git(['checkout', '-q', '-b', 'gone'], repoDir);
    await git(['push', '-q', '-u', 'origin', 'gone'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);
    // 由另一个克隆删除远程分支，保留本仓库过期的远程跟踪引用，由更新时的 fetch --prune 清理
    await git(['push', '-q', 'origin', '--delete', 'gone'], otherDir);

    const report = await updateBranches(['gone'], { cwd: repoDir });
    expect(report.results[0]).toMatchObject({
      branch: 'gone',
      status: 'failed',
      reason: 'upstream-missing',
    });
  });

  it('只读阶段批量化：for-each-ref 与 config 不随分支数增长', async () => {
    const branches = ['main'];
    for (let i = 0; i < 6; i += 1) {
      const name = `topic-${i}`;
      await git(['branch', name], repoDir);
      await git(['push', '-q', '-u', 'origin', name], repoDir);
      branches.push(name);
    }
    await pushFromOther('b.txt', 'remote\n', 'remote change');

    clearGitCommandLogs();
    const report = await updateBranches(branches, { cwd: repoDir });
    expect(report.results).toHaveLength(branches.length);
    const commands = getGitCommandLogs().map((entry) => entry.command);
    const refCommands = commands.filter((cmd) => cmd.startsWith('git for-each-ref'));
    expect(refCommands.length).toBeLessThanOrEqual(2);
    const configRegexp = commands.filter((cmd) => cmd.startsWith('git config') && cmd.includes('--get-regexp'));
    expect(configRegexp).toHaveLength(1);
  });

  it('同一 remote 只 fetch 一次，且不依赖 git 2.22+ / 新命令', async () => {
    await git(['checkout', '-q', '-b', 'topic'], repoDir);
    await git(['push', '-q', '-u', 'origin', 'topic'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);
    await pushFromOther('b.txt', 'remote\n', 'remote change');

    clearGitCommandLogs();
    await updateBranches(['main', 'topic'], { cwd: repoDir });
    const commands = getGitCommandLogs().map((entry) => entry.command);

    expect(commands.filter((cmd) => /\bgit fetch --prune origin\b/.test(cmd))).toHaveLength(1);
    expect(commands.some((cmd) => cmd.includes('show-current'))).toBe(false);
    expect(commands.some((cmd) => /\bgit switch\b/.test(cmd))).toBe(false);
    expect(commands.some((cmd) => /\bgit restore\b/.test(cmd))).toBe(false);
    expect(commands.some((cmd) => /merge\s+--autostash/.test(cmd))).toBe(false);
  });
});

describe('pullRemoteIntoCurrent', () => {
  it('将远程分支 merge 到当前分支', async () => {
    await git(['checkout', '-q', '-b', 'feature'], repoDir);
    await commitFile(repoDir, 'feature.txt', 'feature\n', 'feature commit');
    await git(['push', '-q', '-u', 'origin', 'feature'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);

    const report = await pullRemoteIntoCurrent('origin', 'feature', 'merge', { cwd: repoDir });
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'updated',
      location: 'current',
      method: 'merge',
    });
    expect(readFileSync(join(repoDir, 'feature.txt'), 'utf8')).toBe('feature\n');
  });

  it('将远程分支 rebase 到当前分支（线性历史）', async () => {
    await git(['checkout', '-q', '-b', 'feature'], repoDir);
    await commitFile(repoDir, 'feature.txt', 'feature\n', 'feature commit');
    await git(['push', '-q', '-u', 'origin', 'feature'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);
    await commitFile(repoDir, 'local.txt', 'local\n', 'local commit');

    const report = await pullRemoteIntoCurrent('origin', 'feature', 'rebase', { cwd: repoDir });
    expect(report.results[0]).toMatchObject({ status: 'updated', method: 'rebase' });
    expect(existsSync(join(repoDir, 'feature.txt'))).toBe(true);
    expect(existsSync(join(repoDir, 'local.txt'))).toBe(true);
    expect(await git(['rev-list', '--merges', '--count', 'HEAD'], repoDir)).toBe('0');
  });

  it('远程不存在/分支不存在返回结构化失败', async () => {
    const missingRemote = await pullRemoteIntoCurrent('nope', 'main', 'merge', { cwd: repoDir });
    expect(missingRemote.results[0]).toMatchObject({
      status: 'failed',
      reason: 'failed',
    });

    const missingBranch = await pullRemoteIntoCurrent('origin', 'no-such', 'merge', { cwd: repoDir });
    expect(missingBranch.results[0]).toMatchObject({
      status: 'failed',
      reason: 'fetch-failed',
    });
  });

  it('分离 HEAD 时拒绝拉取到当前分支', async () => {
    await git(['checkout', '-q', '--detach'], repoDir);
    const report = await pullRemoteIntoCurrent('origin', 'main', 'merge', { cwd: repoDir });
    expect(report.results[0]).toMatchObject({
      status: 'failed',
      reason: 'not-ready',
    });
  });
});
