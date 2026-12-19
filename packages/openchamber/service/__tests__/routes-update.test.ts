/**
 * service 路由测试：分支更新 / Pull into Current
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
const TOKEN = 'test-token';

let baseDir = '';
let repoDir = '';
let remoteDir = '';
let otherDir = '';
let previousConfigGlobal: string | undefined;

/**
 * 在指定目录执行 git
 * @param args git 参数
 * @param cwd 目录
 * @returns stdout
 */
async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

/**
 * 配置测试仓库身份与换行
 * @param dir 仓库目录
 */
async function configureRepo(dir: string): Promise<void> {
  await git(['config', 'user.name', 'Tester'], dir);
  await git(['config', 'user.email', 'tester@example.com'], dir);
  await git(['config', 'commit.gpgsign', 'false'], dir);
  await git(['config', 'core.autocrlf', 'false'], dir);
}

/**
 * 写入文件并提交
 * @param dir 仓库目录
 * @param file 文件
 * @param content 内容
 * @param message 提交信息
 */
async function commitFile(dir: string, file: string, content: string, message: string): Promise<void> {
  writeFileSync(join(dir, file), content);
  await git(['add', file], dir);
  await git(['commit', '-q', '-m', message], dir);
}

/**
 * 调用 service 路由
 * @param path 路由路径
 * @param body 请求体
 * @returns 状态码与解析后的数据
 */
async function call(path: string, body: Record<string, unknown> = {}): Promise<{ status: number; data: unknown }> {
  const { handleRequest } = await import('../main');
  const res = await handleRequest(
    new Request(`http://localhost/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // 非 JSON 保留原文
  }
  return { status: res.status, data };
}

/**
 * 轮询等待后台任务结束
 * @param jobId 任务 id
 * @returns 任务结果
 */
async function waitJob(jobId: string): Promise<unknown> {
  for (let i = 0; i < 200; i += 1) {
    const res = await call('git-job-status', { jobId });
    const status = res.data as { state?: string; result?: unknown; error?: string };
    if (status.state === 'done') return status.result;
    if (status.state === 'failed') throw new Error(status.error ?? 'job failed');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('job timeout');
}

beforeEach(async () => {
  baseDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gm-svc-update-')));
  previousConfigGlobal = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = join(baseDir, 'empty-global-config');
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');

  remoteDir = join(baseDir, 'origin.git');
  repoDir = join(baseDir, 'repo');
  otherDir = join(baseDir, 'other');

  mkdirSync(remoteDir);
  await git(['init', '-q', '--bare'], remoteDir);
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], remoteDir);

  mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], repoDir);
  await configureRepo(repoDir);
  await commitFile(repoDir, 'a.txt', 'base\n', 'init');
  await git(['remote', 'add', 'origin', remoteDir], repoDir);
  await git(['push', '-q', '-u', 'origin', 'main'], repoDir);

  await git(['clone', '-q', remoteDir, otherDir], baseDir);
  await configureRepo(otherDir);

  process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
  vi.resetModules();
});

afterEach(() => {
  if (previousConfigGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = previousConfigGlobal;
  rmSync(baseDir, { recursive: true, force: true });
});

describe('service 路由：分支更新', () => {
  it('参数非法返回 400', async () => {
    expect((await call('git-update-branch', { directory: '', branches: ['main'] })).status).toBe(400);
    expect((await call('git-update-branch', { directory: repoDir, branches: [] })).status).toBe(400);
    expect((await call('git-update-branch', { directory: repoDir, branches: 'main' })).status).toBe(400);
    expect((await call('git-update-branch', { directory: repoDir, branches: ['-bad'] })).status).toBe(400);
    expect((await call('git-update-branch', { directory: repoDir, branches: ['main'], mode: 'fast' })).status).toBe(400);
  });

  it('更新本地分支并返回结构化报告', async () => {
    await commitFile(otherDir, 'b.txt', 'remote\n', 'remote change');
    await git(['push', '-q'], otherDir);

    const res = await call('git-update-branch', { directory: repoDir, branches: ['main'], mode: 'merge' });
    expect(res.status).toBe(202);
    const jobId = (res.data as { jobId: string }).jobId;
    const report = await waitJob(jobId) as { results: Array<Record<string, unknown>> };
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'updated',
      location: 'current',
      method: 'merge',
    });
    expect(readFileSync(join(repoDir, 'b.txt'), 'utf8')).toBe('remote\n');

    const branches = await call('git-branches', { directory: repoDir });
    const main = (branches.data as Array<{ name: string; upstream?: string }>).find((b) => b.name === 'main');
    expect(main?.upstream).toBe('origin/main');
  });

  it('同一仓库并发更新时第二个请求返回 409，任务完成后可再次更新', async () => {
    await commitFile(otherDir, 'c.txt', 'remote\n', 'remote change');
    await git(['push', '-q'], otherDir);

    const [first, second] = await Promise.all([
      call('git-update-branch', { directory: repoDir, branches: ['main'] }),
      call('git-update-branch', { directory: repoDir, branches: ['main'] }),
    ]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([202, 409]);
    const accepted = first.status === 202 ? first : second;
    const jobId = (accepted.data as { jobId: string }).jobId;
    await waitJob(jobId);

    const next = await call('git-update-branch', { directory: repoDir, branches: ['main'] });
    expect(next.status).toBe(202);
    // 等待第二个任务结束，避免测试结束清理目录时仍在后台运行
    const nextReport = await waitJob((next.data as { jobId: string }).jobId) as { results: Array<Record<string, unknown>> };
    expect(nextReport.results[0]).toMatchObject({ status: 'up-to-date' });
  });

  it('rebase 冲突后 workspace-status 返回 rebase 操作状态，修复冲突后可继续变基', async () => {
    await commitFile(repoDir, 'a.txt', 'local\n', 'local edit');
    await commitFile(otherDir, 'a.txt', 'remote\n', 'remote edit');
    await git(['push', '-q'], otherDir);

    const res = await call('git-update-branch', { directory: repoDir, branches: ['main'], mode: 'rebase' });
    expect(res.status).toBe(202);
    const report = await waitJob((res.data as { jobId: string }).jobId) as { results: Array<Record<string, unknown>> };
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'failed',
      reason: 'conflict',
      method: 'rebase',
    });

    const status = await call('git-workspace-status', { directory: repoDir });
    expect(status.data).toMatchObject({ operation: 'rebase', conflicted: ['a.txt'] });

    writeFileSync(join(repoDir, 'a.txt'), 'resolved\n');
    await git(['add', 'a.txt'], repoDir);
    const continueRes = await call('git-rebase-continue', { directory: repoDir });
    expect(continueRes.status).toBe(202);
    await waitJob((continueRes.data as { jobId: string }).jobId);

    const after = await call('git-workspace-status', { directory: repoDir });
    expect(after.data).toMatchObject({ operation: null, conflicted: [] });
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('resolved\n');
  });
});

describe('service 路由：Pull into Current', () => {
  it('参数非法返回 400', async () => {
    expect((await call('git-pull-into-current', { directory: repoDir, remote: 'origin', branch: 'main', mode: 'fast' })).status).toBe(400);
    expect((await call('git-pull-into-current', { directory: repoDir, remote: '-bad', branch: 'main', mode: 'merge' })).status).toBe(400);
    expect((await call('git-pull-into-current', { directory: repoDir, remote: 'origin', branch: '', mode: 'merge' })).status).toBe(400);
  });

  it('将远程分支 merge 到当前分支', async () => {
    await git(['checkout', '-q', '-b', 'feature'], repoDir);
    await commitFile(repoDir, 'feature.txt', 'feature\n', 'feature commit');
    await git(['push', '-q', '-u', 'origin', 'feature'], repoDir);
    await git(['checkout', '-q', 'main'], repoDir);

    const res = await call('git-pull-into-current', {
      directory: repoDir,
      remote: 'origin',
      branch: 'feature',
      mode: 'merge',
    });
    expect(res.status).toBe(202);
    const report = await waitJob((res.data as { jobId: string }).jobId) as { results: Array<Record<string, unknown>> };
    expect(report.results[0]).toMatchObject({
      branch: 'main',
      status: 'updated',
      location: 'current',
      method: 'merge',
    });
    expect(readFileSync(join(repoDir, 'feature.txt'), 'utf8')).toBe('feature\n');
  });

  it('远程不存在时任务仍完成并返回结构化失败结果', async () => {
    const res = await call('git-pull-into-current', {
      directory: repoDir,
      remote: 'missing',
      branch: 'main',
      mode: 'merge',
    });
    expect(res.status).toBe(202);
    const report = await waitJob((res.data as { jobId: string }).jobId) as { results: Array<Record<string, unknown>> };
    expect(report.results[0]).toMatchObject({ status: 'failed', reason: 'failed' });
  });
});
