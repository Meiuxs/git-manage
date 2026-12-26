/**
 * service 路由测试：仓库变更监听标识
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
let repoDir: string;
const TOKEN = 'test-token';

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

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
  try { data = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, data };
}

describe('service 路由：git-change-id', () => {
  beforeEach(async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'git-manage-svc-c-'));
    process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
    vi.resetModules();
    await git(['init', '-b', 'main']);
    await git(['config', 'user.email', 'test@example.com']);
    await git(['config', 'user.name', '测试']);
    await git(['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repoDir, 'a.txt'), 'a\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
  });

  afterEach(async () => {
    const mod = await import('../repo-watch');
    mod.closeAllRepoWatches();
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('应返回仓库变更标识，并在外部创建分支后递增', async () => {
    const first = await call('git-change-id', { directory: repoDir });
    expect(first.status).toBe(200);
    const firstId = (first.data as { id: string | null }).id;
    expect(firstId).toBeTruthy();

    await git(['branch', 'external-branch']);

    // fs.watch 事件可能在稍后到达：轮询等待序号变化
    let changed = false;
    for (let i = 0; i < 30; i += 1) {
      await new Promise(r => setTimeout(r, 100));
      const next = await call('git-change-id', { directory: repoDir });
      if ((next.data as { id: string }).id !== firstId) {
        changed = true;
        break;
      }
    }
    expect(changed).toBe(true);
  });

  it('非仓库目录返回 id=null', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'git-manage-not-repo-'));
    try {
      const res = await call('git-change-id', { directory: outside });
      expect(res.status).toBe(200);
      expect((res.data as { id: string | null }).id).toBeNull();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
