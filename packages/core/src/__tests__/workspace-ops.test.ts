import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommit, discardFiles, unstage, unstageAll } from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-ops-'));
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  // Windows 全局 core.autocrlf=true 会让 checkout 写出 CRLF，与计划断言的 LF 内容不一致；
  // 固定为 false 让夹具在 Windows 与 POSIX 上产出同样的工作区字节
  await git(['config', 'core.autocrlf', 'false']);
});

afterEach(() => rmSync(repoDir, { recursive: true, force: true }));

describe('工作区操作原语', () => {
  it('空仓库也能取消暂存（不能依赖 HEAD）', async () => {
    writeFileSync(join(repoDir, 'first.txt'), '1\n');
    await git(['add', '.']);
    await unstage(['first.txt'], { cwd: repoDir });
    expect(await git(['status', '--porcelain'])).toBe('?? first.txt');
  });

  it('丢弃已跟踪文件的未暂存改动', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
    writeFileSync(join(repoDir, 'a.txt'), 'changed\n');
    await discardFiles(['a.txt'], { cwd: repoDir });
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('丢弃未跟踪文件等于删除文件', async () => {
    writeFileSync(join(repoDir, 'new.txt'), 'x\n');
    await discardFiles(['new.txt'], { cwd: repoDir });
    expect(existsSync(join(repoDir, 'new.txt'))).toBe(false);
  });

  it('丢弃按字面量匹配路径，[ ] 不会被当成通配符', async () => {
    writeFileSync(join(repoDir, 'a[1].txt'), 'x\n');
    writeFileSync(join(repoDir, 'a1.txt'), 'y\n');
    await discardFiles(['a[1].txt'], { cwd: repoDir });
    expect(existsSync(join(repoDir, 'a[1].txt'))).toBe(false);
    expect(existsSync(join(repoDir, 'a1.txt'))).toBe(true);
  });

  it('提交写入 subject 与 body', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    const hash = await createCommit({ subject: '标题', body: '正文第一行\n正文第二行' }, { cwd: repoDir });
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
    expect(await git(['log', '-1', '--format=%B'])).toBe('标题\n\n正文第一行\n正文第二行');
  });

  it('amend 改写最近一次提交', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await createCommit({ subject: '旧标题' }, { cwd: repoDir });
    await createCommit({ subject: '新标题', amend: true }, { cwd: repoDir });
    expect(await git(['log', '-1', '--format=%s'])).toBe('新标题');
    expect(await git(['rev-list', '--count', 'HEAD'])).toBe('1');
  });

  it('空仓库也能取消暂存全部（unstageAll 回退 rm --cached）', async () => {
    writeFileSync(join(repoDir, 'first.txt'), '1\n');
    await git(['add', '.']);
    await unstageAll({ cwd: repoDir });
    expect(await git(['status', '--porcelain'])).toBe('?? first.txt');
  });

  it('丢弃无改动或不存在的路径幂等成功', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
    await expect(discardFiles(['a.txt', 'missing.txt'], { cwd: repoDir })).resolves.toBeUndefined();
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('MM 文件丢弃未暂存改动时保留已暂存内容', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await git(['add', 'a.txt']);
    writeFileSync(join(repoDir, 'a.txt'), 'three\n');

    await discardFiles(['a.txt'], { cwd: repoDir });
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('two\n');
    expect(await git(['status', '--porcelain'])).toBe('M  a.txt');
  });

  it('subject 为纯空白时拒绝提交', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await expect(createCommit({ subject: '   ' }, { cwd: repoDir })).rejects.toThrow('提交信息不能为空');
    expect(await git(['status', '--porcelain'])).toBe('A  a.txt');
  });

  it('subject 与 body 会去除首尾空白，空白 body 不写入提交信息', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await createCommit({ subject: '  标题  ', body: '   ' }, { cwd: repoDir });
    expect(await git(['log', '-1', '--format=%B'])).toBe('标题');
  });

  it('含空格与中文的路径能丢弃已跟踪与未跟踪文件', async () => {
    const tracked = '文件 名.txt';
    writeFileSync(join(repoDir, tracked), 'x\n');
    await git(['add', '--', tracked]);
    await git(['commit', '-m', 'add special']);
    writeFileSync(join(repoDir, tracked), 'y\n');
    await discardFiles([tracked], { cwd: repoDir });
    expect(readFileSync(join(repoDir, tracked), 'utf8')).toBe('x\n');

    const untracked = '新 文件.txt';
    writeFileSync(join(repoDir, untracked), 'z\n');
    await discardFiles([untracked], { cwd: repoDir });
    expect(existsSync(join(repoDir, untracked))).toBe(false);
  });
});
