/**
 * service 路由加固测试
 * 覆盖：
 * - 仓库互斥锁：路径别名（尾部斜杠/Windows 大小写）规范化、写操作排队
 * - 请求体体积上限：chunked / 无 Content-Length 同样返回 413
 * - 鉴权：TOKEN 为空拒绝全部请求、错误 Token 401、正确 Token 通过
 * - directory 参数校验、引用字段安全校验（拒绝选项注入）
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
const TOKEN = 'test-token';

let baseDir = '';
let repoDir = '';
let previousConfigGlobal: string | undefined;

async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function configureRepo(dir: string): Promise<void> {
  await git(['config', 'user.name', 'Tester'], dir);
  await git(['config', 'user.email', 'tester@example.com'], dir);
  await git(['config', 'commit.gpgsign', 'false'], dir);
  await git(['config', 'core.autocrlf', 'false'], dir);
}

async function call(
  path: string,
  body: Record<string, unknown> = {},
  token: string | null = TOKEN,
): Promise<{ status: number; text: string; data: unknown }> {
  const { handleRequest } = await import('../main');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  const res = await handleRequest(
    new Request(`http://localhost/${path}`, {
      method: 'POST',
      headers,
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
  return { status: res.status, text, data };
}

beforeEach(async () => {
  baseDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gm-svc-hardening-')));
  previousConfigGlobal = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = join(baseDir, 'empty-global-config');
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');

  repoDir = join(baseDir, 'repo');
  mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], repoDir);
  await configureRepo(repoDir);
  writeFileSync(join(repoDir, 'a.txt'), 'base\n');
  await git(['add', 'a.txt']);
  await git(['commit', '-q', '-m', 'init']);

  process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
  vi.resetModules();
});

afterEach(() => {
  if (previousConfigGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = previousConfigGlobal;
  rmSync(baseDir, { recursive: true, force: true });
});

describe('仓库互斥锁', () => {
  it('repoLockKey 将同一仓库的路径别名归一化为同一 key', async () => {
    const { repoLockKey } = await import('../main');
    const base = repoLockKey(repoDir);
    expect(repoLockKey(`${repoDir}/`)).toBe(base);
    expect(repoLockKey(`${repoDir}${String.fromCharCode(92)}`)).toBe(base);
    if (process.platform === 'win32') {
      expect(repoLockKey(repoDir.toUpperCase())).toBe(base);
    }
    // 不存在的路径回退到 resolve（仍会去掉尾部分隔符）
    expect(repoLockKey(join(baseDir, 'missing', 'x', '..'))).toBe(repoLockKey(join(baseDir, 'missing')));
  });

  it('不同仓库不互相阻塞', async () => {
    const { withRepoLock } = await import('../main');
    const order: string[] = [];
    const first = withRepoLock(repoDir, async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      order.push('first');
    });
    const other = join(baseDir, 'other');
    mkdirSync(other);
    await withRepoLock(other, async () => {
      order.push('other');
    });
    await first;
    expect(order).toEqual(['other', 'first']);
  });

  it('同一仓库（含路径别名）的写操作串行排队执行', async () => {
    const { withRepoLock } = await import('../main');
    const order: string[] = [];
    const first = withRepoLock(repoDir, async () => {
      order.push('a-start');
      await new Promise((resolve) => setTimeout(resolve, 40));
      order.push('a-end');
    });
    const second = withRepoLock(`${repoDir}/`, async () => {
      order.push('b-start');
    });
    await Promise.all([first, second]);
    expect(order).toEqual(['a-start', 'a-end', 'b-start']);
  });

  it('同一仓库使用尾部斜杠别名并发分支更新仍返回 409', async () => {
    const [first, second] = await Promise.all([
      call('git-update-branch', { directory: repoDir, branches: ['main'], mode: 'merge' }),
      call('git-update-branch', { directory: `${repoDir}/`, branches: ['main'], mode: 'merge' }),
    ]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([202, 409]);
    const accepted = first.status === 202 ? first : second;
    const jobId = (accepted.data as { jobId: string }).jobId;
    for (let i = 0; i < 200; i += 1) {
      const res = await call('git-job-status', { jobId });
      const state = (res.data as { state: string }).state;
      if (state !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });

  it('写路由排队超时返回 409 REPO_BUSY_TIMEOUT，避免超时后延迟执行', async () => {
    const previous = process.env.GIT_MANAGE_REPO_LOCK_TIMEOUT_MS;
    process.env.GIT_MANAGE_REPO_LOCK_TIMEOUT_MS = '60';
    try {
      const { withRepoLock } = await import('../main');
      let release!: () => void;
      const held = withRepoLock(repoDir, () => new Promise<void>((resolve) => { release = resolve; }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const res = await call('git-stage', { directory: repoDir, paths: ['a.txt'] });
      expect(res.status).toBe(409);
      expect((res.data as { code?: string }).code).toBe('REPO_BUSY_TIMEOUT');
      release();
      await held;
      // 超时请求没有在释放后被延迟执行
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect((await call('git-status', { directory: repoDir })).data).toMatchObject({ hasStagedChanges: false });
    } finally {
      if (previous === undefined) delete process.env.GIT_MANAGE_REPO_LOCK_TIMEOUT_MS;
      else process.env.GIT_MANAGE_REPO_LOCK_TIMEOUT_MS = previous;
    }
  });

  it('写路由运行期间，同仓库的写任务返回 409', async () => {
    const { withRepoLock } = await import('../main');
    let release!: () => void;
    const held = withRepoLock(repoDir, () => new Promise<void>((resolve) => { release = resolve; }));
    // 等待锁确实被拿住
    await new Promise((resolve) => setTimeout(resolve, 0));
    const res = await call('git-fetch', { directory: repoDir });
    expect(res.status).toBe(409);
    release();
    await held;
  });
});

describe('鉴权加固', () => {
  it('TOKEN 为空时拒绝所有请求（含 Bearer 空令牌）', async () => {
    process.env.OPENCHAMBER_SERVICE_TOKEN = '';
    vi.resetModules();
    expect((await call('git-status', { directory: repoDir }, TOKEN)).status).toBe(401);
    expect((await call('git-status', { directory: repoDir }, '')).status).toBe(401);
    expect((await call('git-status', { directory: repoDir }, null)).status).toBe(401);
  });

  it('错误 Token 返回 401，正确 Token 通过', async () => {
    expect((await call('git-status', { directory: repoDir }, 'wrong-token')).status).toBe(401);
    expect((await call('git-status', { directory: repoDir }, `${TOKEN}x`)).status).toBe(401);
    expect((await call('git-status', { directory: repoDir })).status).toBe(200);
  });
});

describe('请求体上限（不依赖 Content-Length）', () => {
  it('chunked 超限请求体返回 413', async () => {
    const { handleRequest } = await import('../main');
    const encoder = new TextEncoder();
    const chunk = encoder.encode('a'.repeat(64 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 20) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const request = new Request('http://localhost/git-status', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(request.headers.get('Content-Length')).toBeNull();
    const res = await handleRequest(request);
    expect(res.status).toBe(413);
  });

  it('无 Content-Length 的小体积 JSON 仍能正常解析', async () => {
    const { handleRequest } = await import('../main');
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(JSON.stringify({ directory: repoDir })));
        controller.close();
      },
    });
    const request = new Request('http://localhost/git-status', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    const res = await handleRequest(request);
    expect(res.status).toBe(200);
  });

  it('Content-Length 超限时直接 413', async () => {
    const { handleRequest } = await import('../main');
    const res = await handleRequest(
      new Request('http://localhost/git-status', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          'Content-Type': 'application/json',
          'Content-Length': String(2 * 1024 * 1024),
        },
        body: JSON.stringify({ directory: repoDir }),
      }),
    );
    expect(res.status).toBe(413);
  });
});

describe('路由参数校验', () => {
  it('缺少或非法 directory 返回 400，无需目录的路由不受影响', async () => {
    expect((await call('git-status', {})).status).toBe(400);
    expect((await call('git-status', { directory: 123 })).status).toBe(400);
    expect((await call('git-checkout', { directory: '', branch: 'main' })).status).toBe(400);
    expect((await call('git-command-logs-clear', {})).status).toBe(200);
    expect((await call('git-job-status', { jobId: 'missing' })).status).toBe(200);
  });

  it('拒绝以 - 开头或含空白/冒号的引用字段', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['git-checkout', { directory: repoDir, branch: '--force' }],
      ['git-checkout', { directory: repoDir, branch: 'bad branch' }],
      ['git-checkout-smart', { directory: repoDir, branch: 'a:b' }],
      ['git-checkout-new', { directory: repoDir, name: '-b' }],
      ['git-merge', { directory: repoDir, branch: '--abort' }],
      ['git-rebase', { directory: repoDir, branch: '-i' }],
      ['git-delete-branch', { directory: repoDir, branch: '-D' }],
      ['git-create-branch', { directory: repoDir, name: 'ok', startPoint: '--no-verify' }],
      ['git-restore-branch', { directory: repoDir, branch: 'ok', tip: '-x' }],
      ['git-restore-branch', { directory: repoDir, branch: 'ok', tip: 'HEAD', upstream: { remote: '--upload-pack=x', branch: 'main' } }],
      ['git-delete-remote-branch', { directory: repoDir, remote: '--all', branch: 'main' }],
      ['git-rename-branch', { directory: repoDir, oldName: 'main', newName: '-m' }],
      ['git-reset', { directory: repoDir, hash: '--hard', mode: 'soft' }],
      ['git-undo-commit', { directory: repoDir, hash: '-x' }],
      ['git-update-branch', { directory: repoDir, branches: ['main', '--bad'] }],
      ['git-pull-into-current', { directory: repoDir, remote: 'origin', branch: 'a b', mode: 'merge' }],
      ['git-push', { directory: repoDir, remote: 'origin', branch: 'ok', localBranch: '--mirror' }],
    ];
    for (const [path, body] of cases) {
      const res = await call(path, body);
      expect(res.status, `${path} ${JSON.stringify(body)}`).toBe(400);
    }
  });

  it('合法引用参数仍可正常执行', async () => {
    expect((await call('git-create-branch', { directory: repoDir, name: 'feature/x' })).status).toBe(200);
    expect((await call('git-checkout', { directory: repoDir, branch: 'feature/x' })).status).toBe(200);
    expect((await call('git-rename-branch', { directory: repoDir, oldName: 'feature/x', newName: 'feature/y' })).status).toBe(200);
  });
});
