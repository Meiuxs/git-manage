import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getWorkspaceFileDiff,
  getStagedFileDiff,
  getCommitDiff,
} from '../index.js';

const execFileAsync = promisify(execFile);
let repo: string;

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repo });
  return stdout.trim();
}

describe('diff 忽略空白（-w）', () => {
  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'git-manage-ws-'));
    await git(['init', '-b', 'main']);
    await git(['config', 'user.email', 'test@example.com']);
    await git(['config', 'user.name', '测试']);
    await git(['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repo, 'a.txt'), 'hello world\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('工作区空白改动在 ignoreWhitespace=true 时不再显示差异行', async () => {
    writeFileSync(join(repo, 'a.txt'), 'hello   world \n');
    const normal = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: repo });
    expect(normal.lines.length).toBeGreaterThan(0);
    const ignored = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: repo }, undefined, true);
    expect(ignored.lines.length).toBe(0);
  });

  it('暂存区空白改动支持 ignoreWhitespace 参数', async () => {
    writeFileSync(join(repo, 'a.txt'), 'hello   world \n');
    await git(['add', 'a.txt']);
    const normal = await getStagedFileDiff('a.txt', { cwd: repo });
    expect(normal.lines.length).toBeGreaterThan(0);
    const ignored = await getStagedFileDiff('a.txt', { cwd: repo }, undefined, true);
    expect(ignored.lines.length).toBe(0);
  });

  it('提交级差异在 ignoreWhitespace=true 时忽略纯空白改动', async () => {
    writeFileSync(join(repo, 'a.txt'), 'hello   world \n');
    await git(['add', '.']);
    await git(['commit', '-m', 'spaces']);
    const normal = await getCommitDiff('HEAD~1', 'HEAD', { cwd: repo });
    expect(normal[0]?.lines.length ?? 0).toBeGreaterThan(0);
    const ignored = await getCommitDiff('HEAD~1', 'HEAD', { cwd: repo }, true);
    expect(ignored.length).toBe(0);
  });
});
