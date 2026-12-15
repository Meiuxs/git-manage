/**
 * 智能签出集成测试
 * 使用真实 git 仓库验证携带未提交改动切换分支、冲突产生、stash 保留与回滚保护。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkoutSmart,
  getCurrentBranch,
  clearGitCommandLogs,
  getGitCommandLogs,
} from '../index.js';

const execFileAsync = promisify(execFile);

/** 在测试仓库执行 git 命令 */
async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

/** 测试用临时仓库目录 */
let repoDir: string;

/**
 * 创建基础仓库：main 分支含 a/b/c 三个文件
 * @returns 初始仓库目录
 */
async function createRepository(): Promise<void> {
  await git(['init', '-b', 'main'], repoDir);
  await git(['config', 'user.email', 'test@example.com'], repoDir);
  await git(['config', 'user.name', '测试用户'], repoDir);
  await git(['config', 'commit.gpgsign', 'false'], repoDir);
  writeFileSync(join(repoDir, 'a.txt'), 'line1\nline2\nline3\nline4\n');
  writeFileSync(join(repoDir, 'b.txt'), 'b1\nb2\n');
  writeFileSync(join(repoDir, 'c.txt'), 'c1\nc2\n');
  await git(['add', '.'], repoDir);
  await git(['commit', '-m', '初始提交'], repoDir);
}

describe('checkoutSmart', () => {
  beforeEach(async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'git-manage-smart-'));
    await createRepository();
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('无改动时普通签出，不创建 stash', async () => {
    await git(['branch', 'target'], repoDir);

    const result = await checkoutSmart('target', { cwd: repoDir });

    expect(result).toEqual({ conflicts: [], stashed: false });
    expect(await getCurrentBranch({ cwd: repoDir })).toBe('target');
    expect(await git(['stash', 'list'], repoDir)).toBe('');
  });

  it('无冲突时携带改动到目标分支，并保留暂存/未暂存区分', async () => {
    await git(['checkout', '-b', 'target'], repoDir);
    writeFileSync(join(repoDir, 'c.txt'), 'c1-target\nc2\n');
    await git(['commit', '-am', '目标分支修改 c'], repoDir);
    await git(['checkout', 'main'], repoDir);

    // a.txt 暂存修改，b.txt 未暂存修改
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nSTAGED\nline3\nline4\n');
    await git(['add', 'a.txt'], repoDir);
    writeFileSync(join(repoDir, 'b.txt'), 'b1\nUNSTAGED\n');

    const result = await checkoutSmart('target', { cwd: repoDir });

    expect(result).toEqual({ conflicts: [], stashed: true });
    expect(await getCurrentBranch({ cwd: repoDir })).toBe('target');
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toContain('STAGED');
    expect(readFileSync(join(repoDir, 'b.txt'), 'utf8')).toContain('UNSTAGED');
    expect(readFileSync(join(repoDir, 'c.txt'), 'utf8')).toContain('c1-target');
    expect(await git(['diff', '--cached', '--name-only'], repoDir)).toBe('a.txt');
    expect(await git(['diff', '--name-only'], repoDir)).toBe('b.txt');
    expect(await git(['stash', 'list'], repoDir)).toBe('');
  });

  it('目标分支与本地修改同一文件的不同位置时自动合并且无冲突', async () => {
    await git(['checkout', '-b', 'target'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'TARGET1\nline2\nline3\nline4\n');
    await git(['commit', '-am', '目标分支修改第一行'], repoDir);
    await git(['checkout', 'main'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nline2\nline3\nLOCAL4\n');

    const result = await checkoutSmart('target', { cwd: repoDir });

    expect(result).toEqual({ conflicts: [], stashed: true });
    expect(await getCurrentBranch({ cwd: repoDir })).toBe('target');
    const content = readFileSync(join(repoDir, 'a.txt'), 'utf8');
    expect(content).toContain('TARGET1');
    expect(content).toContain('LOCAL4');
    expect(await git(['stash', 'list'], repoDir)).toBe('');
  });

  it('修改同一位置产生冲突时切换成功、写出冲突标记并保留 stash', async () => {
    await git(['checkout', '-b', 'target'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nTARGET\nline3\nline4\n');
    await git(['commit', '-am', '目标分支修改 a'], repoDir);
    await git(['checkout', 'main'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nLOCAL\nline3\nline4\n');
    await git(['add', 'a.txt'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nLOCAL WORKTREE\nline3\nline4\n');

    const result = await checkoutSmart('target', { cwd: repoDir });

    expect(result.stashed).toBe(true);
    expect(result.conflicts).toEqual(['a.txt']);
    expect(result.stashRef).toBeTruthy();
    expect(await getCurrentBranch({ cwd: repoDir })).toBe('target');
    const content = readFileSync(join(repoDir, 'a.txt'), 'utf8');
    expect(content).toContain('<<<<<<<');
    expect(content).toContain('LOCAL WORKTREE');
    expect(content).toContain('TARGET');
    expect(await git(['status', '--porcelain'], repoDir)).toContain('UU a.txt');

    // 冲突时 stash 保留，且包含本地改动
    const stashList = await git(['stash', 'list', '--format=%H'], repoDir);
    expect(stashList).toContain(result.stashRef);
    const patch = await git(['stash', 'show', '-p', result.stashRef!], repoDir);
    expect(patch).toContain('LOCAL WORKTREE');
  });

  it('暂存删除与目标分支修改同一文件时产生冲突并保留 stash', async () => {
    await git(['checkout', '-b', 'target'], repoDir);
    writeFileSync(join(repoDir, 'c.txt'), 'c1-target\nc2\n');
    await git(['commit', '-am', '目标分支修改 c'], repoDir);
    await git(['checkout', 'main'], repoDir);
    await git(['rm', 'c.txt'], repoDir);

    const result = await checkoutSmart('target', { cwd: repoDir });

    expect(result.conflicts).toContain('c.txt');
    expect(result.stashRef).toBeTruthy();
    expect(await getCurrentBranch({ cwd: repoDir })).toBe('target');
    expect(await git(['status', '--porcelain'], repoDir)).toContain('c.txt');
  });

  it('未跟踪文件与目标分支同名时拒绝切换且不改动工作区', async () => {
    await git(['checkout', '-b', 'target'], repoDir);
    writeFileSync(join(repoDir, 'new.txt'), 'target version\n');
    await git(['add', 'new.txt'], repoDir);
    await git(['commit', '-m', '目标分支新增文件'], repoDir);
    await git(['checkout', 'main'], repoDir);
    writeFileSync(join(repoDir, 'new.txt'), 'local untracked\n');
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nLOCAL\nline3\nline4\n');

    await expect(checkoutSmart('target', { cwd: repoDir }))
      .rejects.toThrow(/未跟踪|new\.txt/);

    expect(await getCurrentBranch({ cwd: repoDir })).toBe('main');
    expect(readFileSync(join(repoDir, 'new.txt'), 'utf8')).toBe('local untracked\n');
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toContain('LOCAL');
    expect(await git(['stash', 'list'], repoDir)).toBe('');
  });

  it('仅存在不冲突的未跟踪文件时切换分支，文件保留在原处', async () => {
    await git(['checkout', '-b', 'target'], repoDir);
    writeFileSync(join(repoDir, 'c.txt'), 'c1-target\nc2\n');
    await git(['commit', '-am', '目标分支修改 c'], repoDir);
    await git(['checkout', 'main'], repoDir);
    writeFileSync(join(repoDir, 'notes.md'), 'local notes\n');

    const result = await checkoutSmart('target', { cwd: repoDir });

    expect(result).toEqual({ conflicts: [], stashed: false });
    expect(await getCurrentBranch({ cwd: repoDir })).toBe('target');
    expect(readFileSync(join(repoDir, 'notes.md'), 'utf8')).toBe('local notes\n');
  });

  it('存在未解决冲突时拒绝智能签出', async () => {
    await git(['checkout', '-b', 'side'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nSIDE\nline3\nline4\n');
    await git(['commit', '-am', 'side 修改 a'], repoDir);
    await git(['checkout', 'main'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nMAIN\nline3\nline4\n');
    await git(['commit', '-am', 'main 修改 a'], repoDir);
    await git(['branch', 'target'], repoDir);
    await expect(git(['merge', 'side'], repoDir)).rejects.toThrow();

    await expect(checkoutSmart('target', { cwd: repoDir })).rejects.toThrow(/合并冲突/);

    expect(await getCurrentBranch({ cwd: repoDir })).toBe('main');
    expect(await git(['stash', 'list'], repoDir)).toBe('');
  });

  it('目标分支不存在时直接拒绝，不 stash 当前改动', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nLOCAL\nline3\nline4\n');

    await expect(checkoutSmart('no-such-branch', { cwd: repoDir }))
      .rejects.toThrow(/不存在/);

    expect(await getCurrentBranch({ cwd: repoDir })).toBe('main');
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toContain('LOCAL');
    expect(await git(['stash', 'list'], repoDir)).toBe('');
  });

  it('目标分支被其他 worktree 占用导致 checkout 失败时回滚并恢复原改动', async () => {
    await git(['branch', 'target'], repoDir);
    const worktreeDir = mkdtempSync(join(tmpdir(), 'git-manage-smart-wt-'));
    try {
      await git(['worktree', 'add', worktreeDir, 'target'], repoDir);
      writeFileSync(join(repoDir, 'a.txt'), 'line1\nLOCAL\nline3\nline4\n');
      await git(['add', 'a.txt'], repoDir);
      writeFileSync(join(repoDir, 'b.txt'), 'b1\nLOCAL_B\n');

      await expect(checkoutSmart('target', { cwd: repoDir }))
        .rejects.toThrow(/无法切换到分支 target/);

      expect(await getCurrentBranch({ cwd: repoDir })).toBe('main');
      expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toContain('LOCAL');
      expect(readFileSync(join(repoDir, 'b.txt'), 'utf8')).toContain('LOCAL_B');
      expect(await git(['diff', '--cached', '--name-only'], repoDir)).toBe('a.txt');
      expect(await git(['diff', '--name-only'], repoDir)).toBe('b.txt');
      expect(await git(['stash', 'list'], repoDir)).toBe('');
    } finally {
      await git(['worktree', 'remove', '--force', worktreeDir], repoDir).catch(() => {});
      rmSync(worktreeDir, { recursive: true, force: true });
    }
  });

  it('命令序列兼容 Git 2.20，不依赖新版本命令', async () => {
    await git(['checkout', '-b', 'target'], repoDir);
    writeFileSync(join(repoDir, 'c.txt'), 'c1-target\nc2\n');
    await git(['commit', '-am', '目标分支修改 c'], repoDir);
    await git(['checkout', 'main'], repoDir);
    writeFileSync(join(repoDir, 'a.txt'), 'line1\nLOCAL\nline3\nline4\n');

    clearGitCommandLogs();
    await checkoutSmart('target', { cwd: repoDir });
    const commands = getGitCommandLogs().map((entry) => entry.command);

    expect(commands.some((cmd) => /\bgit switch\b/.test(cmd))).toBe(false);
    expect(commands.some((cmd) => /\bgit restore\b/.test(cmd))).toBe(false);
    expect(commands.some((cmd) => cmd.includes('show-current'))).toBe(false);
    expect(commands.some((cmd) => /checkout\s+-m\b/.test(cmd))).toBe(false);
    expect(commands.some((cmd) => cmd.includes('stash push -m'))).toBe(true);
    expect(commands.some((cmd) => cmd.includes('stash apply'))).toBe(true);
  });
});
