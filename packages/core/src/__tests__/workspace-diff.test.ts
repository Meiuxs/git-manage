import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getWorkspaceFileDiff } from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-wsdiff-'));
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repoDir, 'a.txt'), 'one\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => rmSync(repoDir, { recursive: true, force: true }));

describe('getWorkspaceFileDiff', () => {
  it('staged 差异只包含索引相对 HEAD 的改动', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await git(['add', 'a.txt']);
    writeFileSync(join(repoDir, 'a.txt'), 'three\n');

    const staged = await getWorkspaceFileDiff('a.txt', 'staged', { cwd: repoDir });
    const unstaged = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: repoDir });
    expect(staged.lines.some(l => l.type === 'add' && l.content === 'two')).toBe(true);
    expect(unstaged.lines.some(l => l.type === 'add' && l.content === 'three')).toBe(true);
  });

  it('未跟踪文件合成为全新增差异', async () => {
    writeFileSync(join(repoDir, 'new.txt'), 'x\ny\n');
    const diff = await getWorkspaceFileDiff('new.txt', 'untracked', { cwd: repoDir });
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(0);
    expect(diff.lines.every(l => l.type === 'add')).toBe(true);
  });

  it('二进制未跟踪文件返回 binary 标记且无逐行内容', async () => {
    writeFileSync(join(repoDir, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    const diff = await getWorkspaceFileDiff('bin.dat', 'untracked', { cwd: repoDir });
    expect(diff.binary).toBe(true);
    expect(diff.lines).toEqual([]);
  });

  it('超过 1MB 的未跟踪文件返回 truncated', async () => {
    writeFileSync(join(repoDir, 'big.txt'), 'a\n'.repeat(600 * 1024));
    const diff = await getWorkspaceFileDiff('big.txt', 'untracked', { cwd: repoDir });
    expect(diff.truncated).toBe(true);
    expect(diff.lines).toEqual([]);
  });

  it('已跟踪二进制文件的差异标记 binary 且无逐行内容', async () => {
    writeFileSync(join(repoDir, 'logo.bin'), Buffer.from([0, 1, 2, 3]));
    await git(['add', '.']);
    await git(['commit', '-m', 'bin']);
    writeFileSync(join(repoDir, 'logo.bin'), Buffer.from([0, 9, 8, 7]));

    const diff = await getWorkspaceFileDiff('logo.bin', 'unstaged', { cwd: repoDir });
    expect(diff.binary).toBe(true);
    expect(diff.lines).toEqual([]);
  });

  it('含空格与中文的路径在 staged / unstaged 两侧都按原样传给 git', async () => {
    const special = '文件 名.txt';
    writeFileSync(join(repoDir, special), 'x\n');
    await git(['add', '--', special]);
    writeFileSync(join(repoDir, special), 'x\ny\n');

    const staged = await getWorkspaceFileDiff(special, 'staged', { cwd: repoDir });
    const unstaged = await getWorkspaceFileDiff(special, 'unstaged', { cwd: repoDir });
    expect(staged.lines.some(l => l.type === 'add' && l.content === 'x')).toBe(true);
    expect(unstaged.lines.some(l => l.type === 'add' && l.content === 'y')).toBe(true);
  });

  it('子目录下的未跟踪文件同样合成全新增差异', async () => {
    mkdirSync(join(repoDir, 'sub'));
    writeFileSync(join(repoDir, 'sub', 'new.txt'), 'a\nb\n');
    const diff = await getWorkspaceFileDiff('sub/new.txt', 'untracked', { cwd: repoDir });
    expect(diff.additions).toBe(2);
    expect(diff.lines.map(l => l.content)).toEqual(['a', 'b']);
  });

  it('符号链接不展开内容：指向仓库外也只显示链接目标，不泄露外部文件', async () => {
    const outside = join(tmpdir(), `gm-wsdiff-outside-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
    writeFileSync(outside, 'TOP-SECRET-OUTSIDE-CONTENT\n');
    try {
      try {
        symlinkSync(outside, join(repoDir, 'link-out.txt'));
      } catch (error) {
        // Windows 无符号链接权限时跳过（其余平台必测）
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
        return;
      }
      const diff = await getWorkspaceFileDiff('link-out.txt', 'untracked', { cwd: repoDir });
      expect(diff.lines.some((line) => line.content.includes('符号链接'))).toBe(true);
      expect(diff.lines.some((line) => line.content.includes('TOP-SECRET-OUTSIDE-CONTENT'))).toBe(false);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('仓库内相对符号链接同样不展开为文件内容', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'real-content\n');
    try {
      try {
        symlinkSync('a.txt', join(repoDir, 'link-in.txt'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
        return;
      }
      const diff = await getWorkspaceFileDiff('link-in.txt', 'untracked', { cwd: repoDir });
      expect(diff.lines.some((line) => line.content.includes('real-content'))).toBe(false);
      expect(diff.lines[0]?.content).toContain('符号链接');
    } finally {
      rmSync(join(repoDir, 'link-in.txt'), { force: true });
    }
  });

  it('目录链接指向仓库外时（junction/符号链接）拒绝读取', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'gm-wsdiff-outdir-'));
    writeFileSync(join(outsideDir, 'secret.txt'), 'OUTSIDE-DIR-SECRET\n');
    try {
      try {
        symlinkSync(outsideDir, join(repoDir, 'linkdir'), process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        // Windows 无权限且 junction 不可用时跳过
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EPERM' || code === 'EACCES') return;
        throw error;
      }
      await expect(
        getWorkspaceFileDiff('linkdir/secret.txt', 'untracked', { cwd: repoDir })
      ).rejects.toThrow(/仓库外|符号链接|不合法/);
    } finally {
      rmSync(join(repoDir, 'linkdir'), { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('拒绝越界路径', async () => {
    await expect(getWorkspaceFileDiff('../outside.txt', 'untracked', { cwd: repoDir })).rejects.toThrow();
  });

  it('空仓库（无 HEAD）也能取已暂存差异', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'gm-wsdiff-empty-'));
    try {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: empty });
      await execFileAsync('git', ['config', 'user.email', 't@example.com'], { cwd: empty });
      await execFileAsync('git', ['config', 'user.name', 'T'], { cwd: empty });
      await execFileAsync('git', ['config', 'commit.gpgsign', 'false'], { cwd: empty });
      writeFileSync(join(empty, 'first.txt'), '1\n2\n');
      await execFileAsync('git', ['add', '.'], { cwd: empty });

      const diff = await getWorkspaceFileDiff('first.txt', 'staged', { cwd: empty });
      expect(diff.status).toBe('added');
      expect(diff.additions).toBe(2);
      expect(diff.lines.every(l => l.type === 'add')).toBe(true);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('已暂存重命名返回 renamed 状态与 oldPath，纯重命名没有增删行', async () => {
    await git(['mv', 'a.txt', 'b.txt']);
    const diff = await getWorkspaceFileDiff('b.txt', 'staged', { cwd: repoDir });
    expect(diff.status).toBe('renamed');
    expect(diff.oldPath).toBe('a.txt');
    expect(diff.additions).toBe(0);
    expect(diff.deletions).toBe(0);
    expect(diff.lines).toEqual([]);
  });

  it('已暂存重命名同时改内容时保留 rename 标记并统计改动', async () => {
    await git(['mv', 'a.txt', 'b.txt']);
    writeFileSync(join(repoDir, 'b.txt'), 'one\ntwo\n');
    await git(['add', 'b.txt']);
    const diff = await getWorkspaceFileDiff('b.txt', 'staged', { cwd: repoDir });
    expect(diff.status).toBe('renamed');
    expect(diff.oldPath).toBe('a.txt');
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(0);
    expect(diff.lines.some(l => l.type === 'add' && l.content === 'two')).toBe(true);
  });

  it('重命名路径含空格与中文时仍能识别 rename', async () => {
    writeFileSync(join(repoDir, 'old 名.txt'), 'one\n');
    await git(['add', '--', 'old 名.txt']);
    await git(['commit', '-m', 'special']);
    await git(['mv', 'old 名.txt', '新 名.txt']);
    const diff = await getWorkspaceFileDiff('新 名.txt', 'staged', { cwd: repoDir });
    expect(diff.status).toBe('renamed');
    expect(diff.oldPath).toBe('old 名.txt');
  });
});
