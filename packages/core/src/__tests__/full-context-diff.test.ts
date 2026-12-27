import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getWorkspaceFileDiff,
  getStagedFileDiff,
  getFileDiffBetween,
} from '../index.js';

const execFileAsync = promisify(execFile);
let repo: string;

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repo });
  return stdout.trim();
}

const ORIGINAL = Array.from({ length: 12 }, (_, i) => `line-${i + 1}`).join('\n') + '\n';
const CHANGED = ORIGINAL.replace('line-6', 'line-6-changed');

describe('diff 完整文件上下文（fullContext）', () => {
  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'git-manage-full-ctx-'));
    await git(['init', '-b', 'main']);
    await git(['config', 'user.email', 'test@example.com']);
    await git(['config', 'user.name', '测试']);
    await git(['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repo, 'a.txt'), ORIGINAL);
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('工作区差异 fullContext=true 返回首尾未改动行，默认模式不含', async () => {
    writeFileSync(join(repo, 'a.txt'), CHANGED);
    const normal = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: repo });
    expect(normal.lines.some(line => line.content === 'line-1')).toBe(false);

    const full = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: repo }, undefined, false, true);
    expect(full.lines.some(line => line.type === 'context' && line.content === 'line-1')).toBe(true);
    expect(full.lines.some(line => line.type === 'context' && line.content === 'line-12')).toBe(true);
    expect(full.lines.some(line => line.type === 'add' && line.content === 'line-6-changed')).toBe(true);
  });

  it('暂存差异与版本间差异同样支持完整上下文', async () => {
    writeFileSync(join(repo, 'a.txt'), CHANGED);
    await git(['add', 'a.txt']);
    const staged = await getStagedFileDiff('a.txt', { cwd: repo }, undefined, false, true);
    expect(staged.lines[0]?.type).toBe('context');
    expect(staged.lines[0]?.content).toBe('line-1');

    await git(['commit', '-m', 'change']);
    const between = await getFileDiffBetween('a.txt', 'HEAD~1', 'HEAD', { cwd: repo }, undefined, false, true);
    expect(between.lines.some(line => line.type === 'context' && line.content === 'line-12')).toBe(true);
  });

  it('与忽略空白组合仍保持完整上下文', async () => {
    writeFileSync(join(repo, 'a.txt'), `${ORIGINAL.split('\n')[0]}  \n` + CHANGED.split('\n').slice(1).join('\n'));
    const full = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: repo }, undefined, true, true);
    expect(full.lines.some(line => line.type === 'context' && line.content === 'line-12')).toBe(true);
    expect(full.lines.some(line => line.type === 'context' && line.content === 'line-2')).toBe(true);
  });
});
