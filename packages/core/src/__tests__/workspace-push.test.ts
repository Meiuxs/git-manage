import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  push,
  pull,
  fetch,
  resolveCurrentRemote,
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

describe('非 origin 远程（fork 工作流）', () => {
  it('resolveCurrentRemote 优先当前分支 upstream 的远程', async () => {
    await git(['remote', 'remove', 'origin']);
    await git(['remote', 'add', 'upstream', bareDir]);
    await git(['remote', 'add', 'fork', bareDir]);
    expect(await resolveCurrentRemote({ cwd: repoDir })).toBeNull();
    await git(['push', '-u', 'upstream', 'main']);
    expect(await resolveCurrentRemote({ cwd: repoDir })).toBe('upstream');
  });

  it('fetch 未指定 remote 时抓取 upstream 的远程（无 origin 不报错）', async () => {
    await git(['remote', 'remove', 'origin']);
    await git(['remote', 'add', 'upstream', bareDir]);
    await git(['push', '-u', 'upstream', 'main']);

    // 另一份克隆向 bare 推进一个提交，模拟远程有新内容
    const otherDir = mkdtempSync(join(tmpdir(), 'gm-push-other-'));
    try {
      await git(['clone', '-b', 'main', bareDir, otherDir], repoDir);
      await git(['config', 'user.email', 't@example.com'], otherDir);
      await git(['config', 'user.name', 'T'], otherDir);
      await git(['config', 'commit.gpgsign', 'false'], otherDir);
      writeFileSync(join(otherDir, 'b.txt'), 'b\n');
      await git(['add', '.'], otherDir);
      await git(['commit', '-m', 'remote update'], otherDir);
      await git(['push'], otherDir);
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }

    await fetch({ cwd: repoDir }, undefined, undefined, true);
    expect(await git(['rev-parse', 'refs/remotes/upstream/main']))
      .toBe(await git(['rev-parse', 'refs/heads/main'], bareDir));
  });

  it('pull 未指定 remote 时按当前分支 upstream 拉取', async () => {
    await git(['remote', 'remove', 'origin']);
    await git(['remote', 'add', 'upstream', bareDir]);
    await git(['push', '-u', 'upstream', 'main']);

    const otherDir = mkdtempSync(join(tmpdir(), 'gm-push-other-'));
    try {
      await git(['clone', '-b', 'main', bareDir, otherDir], repoDir);
      await git(['config', 'user.email', 't@example.com'], otherDir);
      await git(['config', 'user.name', 'T'], otherDir);
      await git(['config', 'commit.gpgsign', 'false'], otherDir);
      writeFileSync(join(otherDir, 'pulled.txt'), 'pulled\n');
      await git(['add', '.'], otherDir);
      await git(['commit', '-m', 'pull me'], otherDir);
      await git(['push'], otherDir);
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }

    await pull({ cwd: repoDir });
    expect(await git(['log', '-1', '--format=%s'])).toBe('pull me');
  });

  it('push 未指定 remote 时推送到 upstream 跟踪分支', async () => {
    await git(['remote', 'remove', 'origin']);
    await git(['remote', 'add', 'upstream', bareDir]);
    await git(['push', '-u', 'upstream', 'main']);

    writeFileSync(join(repoDir, 'c.txt'), 'c\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'local update']);
    await push({ cwd: repoDir });

    expect(await git(['rev-parse', 'refs/heads/main'], bareDir))
      .toBe(await git(['rev-parse', 'HEAD']));
  });

  it('无远程仓库时给出可归类的错误', async () => {
    await git(['remote', 'remove', 'origin']);
    await expect(fetch({ cwd: repoDir }, undefined, undefined, true)).rejects.toThrow('no such remote');
  });
});
