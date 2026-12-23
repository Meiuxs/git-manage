/**
 * linked worktree 本地更改集成测试
 * 覆盖：从 worktree 路径查看未暂存/已暂存/未跟踪改动与差异、与主工作区互不串扰、
 * 含空格与特殊字符的路径、bare/非仓库/不存在目录的安全失败、路径越界拒绝。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getWorkspaceFileDiff,
  getWorkspaceStatus,
  isRepository,
  listWorktrees,
} from '../index.js';

const execFileAsync = promisify(execFile);

let baseDir = '';
let repoDir = '';
let wtDir = '';
let plainDir = '';
let bareDir = '';

/**
 * 执行 git 命令（fixture 搭建）
 * @param args git 参数
 * @param cwd 工作目录
 * @returns stdout
 */
async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout.trim();
}

beforeEach(async () => {
  baseDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gm-core-wt-')));
  repoDir = join(baseDir, 'main-repo');
  wtDir = join(baseDir, 'wt feat 中文;echo');
  plainDir = join(baseDir, 'plain');
  bareDir = join(baseDir, 'bare.git');
  mkdirSync(repoDir);
  mkdirSync(plainDir);

  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.email', 'tester@example.com']);
  await git(['config', 'user.name', 'Tester']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repoDir, 'a.txt'), 'base\n');
  writeFileSync(join(repoDir, 'b.txt'), 'main-only\n');
  await git(['add', '.']);
  await git(['commit', '-q', '-m', 'init']);
  await git(['branch', 'feat']);
  await git(['worktree', 'add', '-q', wtDir, 'feat']);

  await git(['init', '-q', '--bare', bareDir], baseDir);
});

afterEach(() => {
  rmSync(baseDir, { recursive: true, force: true });
});

describe('linked worktree 本地更改', () => {
  it('识别 worktree 为有效仓库并列出主工作区与链接工作区', async () => {
    expect(await isRepository(repoDir)).toBe(true);
    expect(await isRepository(wtDir)).toBe(true);
    expect(await isRepository(plainDir)).toBe(false);
    expect(await isRepository(bareDir)).toBe(false);
    expect(await isRepository(join(baseDir, 'missing-dir'))).toBe(false);

    const worktrees = await listWorktrees({ cwd: repoDir });
    expect(worktrees).toHaveLength(2);
    expect(worktrees[0]?.isMain).toBe(true);
    expect(worktrees[0]?.path.replace(/\\/g, '/')).toBe(repoDir.replace(/\\/g, '/'));
    expect(worktrees.some(w => w.path.replace(/\\/g, '/') === wtDir.replace(/\\/g, '/'))).toBe(true);
  });

  it('按 worktree 路径返回未暂存/已暂存/未跟踪改动与差异，主工作区不受影响', async () => {
    // worktree：a.txt 未暂存修改、staged.txt 已暂存新增、untracked.txt 未跟踪
    writeFileSync(join(wtDir, 'a.txt'), 'base\nwt-change\n');
    writeFileSync(join(wtDir, 'staged.txt'), 'staged-in-wt\n');
    await git(['add', 'staged.txt'], wtDir);
    writeFileSync(join(wtDir, 'untracked.txt'), 'untracked-in-wt\n');

    const wtStatus = await getWorkspaceStatus({ cwd: wtDir });
    expect(wtStatus.currentBranch).toBe('feat');
    expect(wtStatus.unstaged.map(e => e.path)).toContain('a.txt');
    expect(wtStatus.unstaged.map(e => e.path)).toContain('untracked.txt');
    expect(wtStatus.staged.map(e => e.path)).toContain('staged.txt');
    expect(wtStatus.unstaged.find(e => e.path === 'untracked.txt')?.status).toBe('untracked');

    const unstaged = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: wtDir });
    expect(unstaged.lines.some(l => l.type === 'add' && l.content === 'wt-change')).toBe(true);
    const staged = await getWorkspaceFileDiff('staged.txt', 'staged', { cwd: wtDir });
    expect(staged.lines.some(l => l.type === 'add' && l.content === 'staged-in-wt')).toBe(true);
    const untracked = await getWorkspaceFileDiff('untracked.txt', 'untracked', { cwd: wtDir });
    expect(untracked.lines.some(l => l.type === 'add' && l.content === 'untracked-in-wt')).toBe(true);

    // 主工作区保持干净，看不到 worktree 的改动
    const mainStatus = await getWorkspaceStatus({ cwd: repoDir });
    expect(mainStatus.currentBranch).toBe('main');
    expect(mainStatus.staged).toEqual([]);
    expect(mainStatus.unstaged).toEqual([]);
    expect(existsSync(join(repoDir, 'staged.txt'))).toBe(false);
    const mainDiff = await getWorkspaceFileDiff('staged.txt', 'staged', { cwd: repoDir });
    expect(mainDiff.lines.some(l => l.content.includes('staged-in-wt'))).toBe(false);

    // 主工作区新增改动也不会污染 worktree 状态
    writeFileSync(join(repoDir, 'b.txt'), 'main-change\n');
    const mainAfter = await getWorkspaceStatus({ cwd: repoDir });
    expect(mainAfter.unstaged.map(e => e.path)).toEqual(['b.txt']);
    const wtAfter = await getWorkspaceStatus({ cwd: wtDir });
    expect(wtAfter.unstaged.map(e => e.path)).not.toContain('b.txt');
  });

  it('worktree 路径含空格/中文/分号时仍可安全读取且不执行注入命令', async () => {
    writeFileSync(join(wtDir, 'a.txt'), 'special\n');
    const status = await getWorkspaceStatus({ cwd: wtDir });
    expect(status.unstaged.some(e => e.path === 'a.txt')).toBe(true);

    // 分号路径仅作为 cwd 参数，不应触发 shell 命令
    expect(existsSync(join(process.cwd(), 'echo'))).toBe(false);
    expect(existsSync(join(baseDir, 'echo'))).toBe(false);
  });

  it('恶意目录参数与越界路径被安全拒绝，不泄露仓库外文件', async () => {
    const outside = join(baseDir, 'outside-secret.txt');
    writeFileSync(outside, 'TOP-SECRET-OUTSIDE\n');

    for (const badDir of [
      '--upload-pack=touch pwned',
      `${wtDir}; touch pwned`,
      join(baseDir, 'missing'),
      plainDir,
      bareDir,
    ]) {
      expect(await isRepository(badDir)).toBe(false);
    }
    // 注入字符串没有被当作选项执行
    expect(existsSync(join(process.cwd(), 'pwned'))).toBe(false);

    await expect(
      getWorkspaceFileDiff('../outside-secret.txt', 'untracked', { cwd: wtDir }),
    ).rejects.toThrow();
    await expect(
      getWorkspaceFileDiff('..\\outside-secret.txt', 'untracked', { cwd: wtDir }),
    ).rejects.toThrow();

    // bare / 普通目录 / 缺失目录调用状态接口不会返回任何文件内容
    for (const dir of [bareDir, plainDir, join(baseDir, 'missing')]) {
      const status = await getWorkspaceStatus({ cwd: dir });
      expect(status.staged).toEqual([]);
      expect(status.unstaged).toEqual([]);
      expect(status.conflicted).toEqual([]);
    }
  });
});
