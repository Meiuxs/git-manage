import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getWorkspaceStatus,
  getWorkspaceFileDiff,
  MAX_NUMSTAT_FILES,
  clearGitCommandLogs,
  getGitCommandLogs,
} from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';
let bareDir = '';

async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function initRepo(dir: string): Promise<void> {
  await git(['init', '-b', 'main'], dir);
  await git(['config', 'user.email', 't@example.com'], dir);
  await git(['config', 'user.name', 'T'], dir);
  await git(['config', 'commit.gpgsign', 'false'], dir);
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-ws-'));
  bareDir = mkdtempSync(join(tmpdir(), 'gm-bare-'));
  await git(['init', '--bare'], bareDir);
  await initRepo(repoDir);
  writeFileSync(join(repoDir, 'a.txt'), 'one\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
  rmSync(bareDir, { recursive: true, force: true });
});

describe('getWorkspaceStatus', () => {
  it('MM 文件同时出现在两侧并各自带统计', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await git(['add', 'a.txt']);
    writeFileSync(join(repoDir, 'a.txt'), 'three\nfour\n');

    const status = await getWorkspaceStatus({ cwd: repoDir });
    const staged = status.staged.find(e => e.path === 'a.txt');
    const unstaged = status.unstaged.find(e => e.path === 'a.txt');
    expect(staged?.status).toBe('modified');
    expect(unstaged?.status).toBe('modified');
    expect(staged?.additions).toBe(1);
    expect(unstaged?.additions).toBe(2);
  });

  it('未跟踪文件进 unstaged 且状态为 untracked，无行数统计', async () => {
    writeFileSync(join(repoDir, 'new file.txt'), 'x\n');
    const status = await getWorkspaceStatus({ cwd: repoDir });
    const entry = status.unstaged.find(e => e.path === 'new file.txt');
    expect(entry?.status).toBe('untracked');
    expect(entry?.additions).toBeUndefined();
  });

  it('冲突文件只进 unstaged 且出现在 conflicted', async () => {
    await git(['checkout', '-b', 'feature']);
    writeFileSync(join(repoDir, 'c.txt'), 'feature\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'feature']);
    await git(['checkout', 'main']);
    writeFileSync(join(repoDir, 'c.txt'), 'main\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'main']);
    await expect(git(['merge', 'feature'])).rejects.toBeTruthy();

    const status = await getWorkspaceStatus({ cwd: repoDir });
    expect(status.conflicted).toContain('c.txt');
    expect(status.unstaged.find(e => e.path === 'c.txt')?.status).toBe('conflicted');
    expect(status.staged.map(e => e.path)).not.toContain('c.txt');
  });

  it('空仓库 hasCommits=false，已暂存文件正常返回', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'gm-empty-'));
    try {
      await initRepo(empty);
      writeFileSync(join(empty, 'first.txt'), '1\n');
      await git(['add', '.'], empty);
      const status = await getWorkspaceStatus({ cwd: empty });
      expect(status.hasCommits).toBe(false);
      expect(status.staged.map(e => e.path)).toEqual(['first.txt']);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('有 upstream 时统计 ahead/behind', async () => {
    await git(['remote', 'add', 'origin', bareDir]);
    await git(['push', '-u', 'origin', 'main']);
    writeFileSync(join(repoDir, 'b.txt'), 'b\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'second']);

    const status = await getWorkspaceStatus({ cwd: repoDir });
    expect(status.upstream).toBe('origin/main');
    expect(status.remotes).toContain('origin');
    expect(status.ahead).toBe(1);
    expect(status.behind).toBe(0);
  });

  it('重命名取新路径并保留 oldPath', async () => {
    await git(['mv', 'a.txt', 'renamed.txt']);

    const status = await getWorkspaceStatus({ cwd: repoDir });
    const entry = status.staged.find(e => e.path === 'renamed.txt');
    expect(entry?.status).toBe('renamed');
    expect(entry?.oldPath).toBe('a.txt');
    expect(status.staged.map(e => e.path)).not.toContain('a.txt');
  });

  it('新增与删除的已暂存条目带各自状态与统计', async () => {
    writeFileSync(join(repoDir, 'added.txt'), '1\n2\n');
    await git(['rm', 'a.txt']);
    await git(['add', 'added.txt']);

    const status = await getWorkspaceStatus({ cwd: repoDir });
    const added = status.staged.find(e => e.path === 'added.txt');
    const deleted = status.staged.find(e => e.path === 'a.txt');
    expect(added?.status).toBe('added');
    expect(added?.additions).toBe(2);
    expect(added?.deletions).toBe(0);
    expect(deleted?.status).toBe('deleted');
    expect(deleted?.additions).toBe(0);
    expect(deleted?.deletions).toBe(1);
    expect(status.unstaged).toEqual([]);
  });

  it('未跟踪目录用 -uall 展开到文件级', async () => {
    mkdirSync(join(repoDir, 'dir'));
    writeFileSync(join(repoDir, 'dir', 'nested.txt'), 'x\n');

    const status = await getWorkspaceStatus({ cwd: repoDir });
    expect(status.unstaged.map(e => e.path)).toContain('dir/nested.txt');
    expect(status.unstaged.some(e => e.path === 'dir/')).toBe(false);
  });

  it('已跟踪二进制改动的 numstat 标记 binary 且行数为 0', async () => {
    writeFileSync(join(repoDir, 'logo.bin'), Buffer.from([0, 1, 2, 3]));
    await git(['add', '.']);
    await git(['commit', '-m', 'bin']);
    writeFileSync(join(repoDir, 'logo.bin'), Buffer.from([0, 9, 8, 7]));

    const status = await getWorkspaceStatus({ cwd: repoDir });
    const entry = status.unstaged.find(e => e.path === 'logo.bin');
    expect(entry?.status).toBe('modified');
    expect(entry?.binary).toBe(true);
    expect(entry?.additions).toBe(0);
    expect(entry?.deletions).toBe(0);
  });

  it('无 upstream 时 upstream 为 null、ahead/behind 为 0，并返回当前分支与远程名', async () => {
    const status = await getWorkspaceStatus({ cwd: repoDir });
    expect(status.currentBranch).toBe('main');
    expect(status.upstream).toBeNull();
    expect(status.ahead).toBe(0);
    expect(status.behind).toBe(0);
    expect(status.remotes).toEqual([]);
  });

  it('干净工作区只 spawn status(v2)/remote/rev-parse 三条命令，不跑 numstat/diff', async () => {
    clearGitCommandLogs();
    await getWorkspaceStatus({ cwd: repoDir });
    const commands = getGitCommandLogs().map((entry) => entry.command);
    expect(commands.length).toBeLessThanOrEqual(3);
    expect(commands.some((cmd) => cmd.startsWith('git status') && cmd.includes('--porcelain=v2') && cmd.includes('--branch'))).toBe(true);
    expect(commands.some((cmd) => cmd.includes('--numstat'))).toBe(false);
    expect(commands.some((cmd) => /git diff\b/.test(cmd))).toBe(false);
  });

  it('改动数超过阈值时跳过 numstat，条目统计留空由面板按需回填', async () => {
    const total = MAX_NUMSTAT_FILES + 1;
    for (let i = 0; i < total; i += 1) {
      writeFileSync(join(repoDir, `bulk-${i}.txt`), 'base\n');
    }
    await git(['add', '.']);
    await git(['commit', '-q', '-m', 'bulk']);
    for (let i = 0; i < total; i += 1) {
      writeFileSync(join(repoDir, `bulk-${i}.txt`), 'changed\n');
    }
    clearGitCommandLogs();
    const status = await getWorkspaceStatus({ cwd: repoDir });
    const commands = getGitCommandLogs().map((entry) => entry.command);
    expect(status.unstaged.length).toBe(total);
    expect(status.unstaged[0]?.additions).toBeUndefined();
    expect(commands.some((cmd) => cmd.includes('--numstat'))).toBe(false);
  });

  it('已暂存重命名带 oldPath 提示时不触发全量 status 反查', async () => {
    await git(['mv', 'a.txt', 'renamed.txt']);
    clearGitCommandLogs();
    const diff = await getWorkspaceFileDiff('renamed.txt', 'staged', { cwd: repoDir }, 'a.txt');
    const commands = getGitCommandLogs().map((entry) => entry.command);
    expect(diff.status).toBe('renamed');
    expect(commands.some((cmd) => cmd.startsWith('git status'))).toBe(false);
  });
});
