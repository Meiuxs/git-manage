import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { push, clearGitCommandLogs, getGitCommandLogs } from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';
let bareDir = '';

async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-push-'));
  bareDir = mkdtempSync(join(tmpdir(), 'gm-push-bare-'));
  await git(['init', '--bare'], bareDir);
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['remote', 'add', 'origin', bareDir]);
  writeFileSync(join(repoDir, 'a.txt'), 'a\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
  rmSync(bareDir, { recursive: true, force: true });
});

describe('push', () => {
  it('setUpstream 首次推送并建立跟踪关系', async () => {
    await push({ cwd: repoDir }, 'origin', 'main', true);
    expect(await git(['rev-parse', '--abbrev-ref', 'main@{u}'])).toBe('origin/main');
    // bare 仓库里收到的是分支本身 refs/heads/main；origin/main 只是源仓库的远程跟踪引用，
    // 在 bare 仓库里不存在（计划用例写成 origin/main 会报 unknown revision）
    expect(await git(['rev-parse', 'main'], bareDir)).toBe(await git(['rev-parse', 'HEAD']));
  });

  it('setUpstream 时参数为 push -u <remote> <branch>', async () => {
    clearGitCommandLogs();
    await push({ cwd: repoDir }, 'origin', 'main', true);
    const logs = getGitCommandLogs();
    expect(logs.some(log => log.command === 'git push -u origin main')).toBe(true);
  });

  it('默认行为保持 push <remote> <branch>（不带 -u）', async () => {
    await push({ cwd: repoDir }, 'origin', 'main', true);
    clearGitCommandLogs();
    await push({ cwd: repoDir }, 'origin', 'main');
    const logs = getGitCommandLogs();
    expect(logs.some(log => log.command === 'git push origin main')).toBe(true);
  });

  it('setUpstream 未指定分支时拒绝执行', async () => {
    await expect(push({ cwd: repoDir }, 'origin', undefined, true)).rejects.toThrow('分支');
  });
});
