/**
 * git 2.20 兼容性回归测试
 *
 * 背景：统信 UOS 20 自带 git 2.20.1。`git branch --show-current` 自 2.22 才引入，
 * 在 2.20.1 上会直接报 `unknown option 'show-current'`。
 * 这里锁定两条约束：
 *   1) 读取当前分支不得依赖 2.22+ 的选项；
 *   2) 未推送/未拉取计数不得使用 shell 管道（gitExec 走 execFile，不经过 shell）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getCurrentBranch,
  listBranches,
  clearGitCommandLogs,
  getGitCommandLogs,
  getGitVersion,
  parseGitVersion,
  compareGitVersion,
  isGitVersionAtLeast,
  MIN_GIT_VERSION,
} from '../index.js';

/** 同步执行 git，失败直接抛出，便于 fixture 快速失败 */
function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
  });
}

describe('git 版本解析', () => {
  it('解析常见版本串', () => {
    expect(parseGitVersion('git version 2.20.1')).toMatchObject({ major: 2, minor: 20, patch: 1 });
    expect(parseGitVersion('git version 2.20.1.windows.1')).toMatchObject({ major: 2, minor: 20, patch: 1 });
    expect(parseGitVersion('git version 2.39.2 (Apple Git-143)')).toMatchObject({ major: 2, minor: 39, patch: 2 });
    expect(parseGitVersion('not a version')).toBeNull();
  });

  it('比较版本', () => {
    const v = (s: string) => parseGitVersion(s)!;
    expect(compareGitVersion(v('2.20.0'), v('2.22.0'))).toBeLessThan(0);
    expect(compareGitVersion(v('2.20.1'), v('2.20.0'))).toBeGreaterThan(0);
    expect(compareGitVersion(v('2.20.0'), v('2.20.0'))).toBe(0);
  });

  it('下限判定把 2.20.1 视为受支持', () => {
    expect(MIN_GIT_VERSION).toBe('2.20.0');
    expect(isGitVersionAtLeast(parseGitVersion('git version 2.20.1'))).toBe(true);
    expect(isGitVersionAtLeast(parseGitVersion('git version 2.19.6'))).toBe(false);
    expect(isGitVersionAtLeast(null)).toBe(false);
  });

  it('能读取本机真实版本', async () => {
    const version = await getGitVersion();
    expect(version).not.toBeNull();
    expect(version!.raw).toContain('git version');
    expect(version!.major).toBeGreaterThanOrEqual(2);
  });
});

describe('读取当前分支（兼容 git 2.20）', () => {
  let repo: string;
  let remote: string;

  beforeEach(() => {
    const base = mkdtempSync(join(tmpdir(), 'git-manage-compat-'));
    repo = join(base, 'repo');
    remote = join(base, 'origin.git');
    mkdirSync(repo);
    git(['init', '-q', '--bare', remote], base);
    git(['init', '-q'], repo);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], repo);
    git(['config', 'user.name', 'Tester'], repo);
    git(['config', 'user.email', 'tester@example.com'], repo);
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git(['add', 'a.txt'], repo);
    git(['commit', '-q', '-m', 'first'], repo);
  });

  afterEach(() => {
    rmSync(join(repo, '..'), { recursive: true, force: true });
  });

  it('普通分支返回分支名', async () => {
    expect(await getCurrentBranch({ cwd: repo })).toBe('main');
  });

  it('分离 HEAD 返回 HEAD', async () => {
    git(['checkout', '-q', '--detach'], repo);
    expect(await getCurrentBranch({ cwd: repo })).toBe('HEAD');
  });

  it('未出生分支（无提交）也能返回分支名', async () => {
    const empty = join(repo, '..', 'empty');
    mkdirSync(empty);
    git(['init', '-q'], empty);
    git(['symbolic-ref', 'HEAD', 'refs/heads/fresh'], empty);
    expect(await getCurrentBranch({ cwd: empty })).toBe('fresh');
  });

  it('底层不调用 2.22+ 的 branch --show-current', async () => {
    clearGitCommandLogs();
    await getCurrentBranch({ cwd: repo });
    const commands = getGitCommandLogs().map((entry) => entry.command);
    expect(commands.some((cmd) => cmd.includes('show-current'))).toBe(false);
    expect(commands.some((cmd) => cmd.includes('symbolic-ref'))).toBe(true);
  });

  it('未推送提交数用单次 for-each-ref 获取，不逐分支 spawn rev-list', async () => {
    git(['remote', 'add', 'origin', remote], repo);
    git(['push', '-q', '-u', 'origin', 'main'], repo);

    writeFileSync(join(repo, 'a.txt'), 'two\n');
    git(['commit', '-q', '-am', 'second'], repo);

    clearGitCommandLogs();
    const branches = await listBranches({ cwd: repo });
    const main = branches.find((branch) => branch.name === 'main');
    expect(main?.hasUnpushed).toBe(true);
    expect(main?.unpushedCount).toBe(1);

    const commands = getGitCommandLogs().map((entry) => entry.command);
    expect(commands.some((cmd) => cmd.includes('| wc -l'))).toBe(false);
    // 一次 for-each-ref 取全部本地分支的 ahead/behind，分支多时不再 N+1 次 spawn
    expect(commands.some((cmd) => cmd.startsWith('git rev-list --count'))).toBe(false);
    expect(commands.some((cmd) => cmd.includes('upstream:track'))).toBe(true);
  });
});
