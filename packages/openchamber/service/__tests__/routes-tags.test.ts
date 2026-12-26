/**
 * service 路由测试：标签创建与列表
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

/** 测试仓库目录 */
let repoDir: string;
const TOKEN = 'test-token';

/** 在测试仓库执行 git 命令 */
async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

/** 调用 service 路由 */
async function call(path: string, body: Record<string, unknown> = {}): Promise<{
  status: number;
  data: unknown;
}> {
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

describe('service 路由：标签操作', () => {
  let head: string;

  beforeEach(async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'git-manage-svc-t-'));
    process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
    vi.resetModules();

    await git(['init', '-b', 'main']);
    await git(['config', 'user.email', 'test@example.com']);
    await git(['config', 'user.name', '测试用户']);
    await git(['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repoDir, 'a.txt'), 'a\n');
    await git(['add', '.']);
    await git(['commit', '-m', '初始提交']);
    head = await git(['rev-parse', 'HEAD']);
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('git-tag-create 应在指定提交创建标签，git-tags 能列出并解析到该提交', async () => {
    const create = await call('git-tag-create', { directory: repoDir, name: 'v1.0.0', hash: head });
    expect(create.status).toBe(200);
    expect(create.data).toEqual({ success: true });

    const list = await call('git-tags', { directory: repoDir });
    expect(list.status).toBe(200);
    expect(list.data).toEqual([{ name: 'v1.0.0', commit: head }]);
  });

  it('附注标签应解引用到其指向的提交', async () => {
    await git(['tag', '-a', 'v2.0.0', '-m', 'release', head]);
    const list = await call('git-tags', { directory: repoDir });
    expect(list.data).toEqual([{ name: 'v2.0.0', commit: head }]);
  });

  it('git-tag-delete / git-tag-checkout 应删除与检出标签', async () => {
    await call('git-tag-create', { directory: repoDir, name: 'v3.0.0', hash: head });
    const checkout = await call('git-tag-checkout', { directory: repoDir, name: 'v3.0.0' });
    expect(checkout.status).toBe(200);
    const del = await call('git-tag-delete', { directory: repoDir, name: 'v3.0.0' });
    expect(del.status).toBe(200);
    const list = await call('git-tags', { directory: repoDir });
    expect(list.data).toEqual([]);
  });

  it('标签名为空或非法时应返回错误', async () => {
    const empty = await call('git-tag-create', { directory: repoDir, name: '  ', hash: head });
    expect(empty.status).toBe(400);
    const bad = await call('git-tag-create', { directory: repoDir, name: 'bad..name', hash: head });
    expect(bad.status).not.toBe(200);
  });
});
