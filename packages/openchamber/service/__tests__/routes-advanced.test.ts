/**
 * service 新路由测试：watcher 长轮询 / 分支同步状态 / 逐行暂存 / 冲突合并结果
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
const TOKEN = 'svc-advanced-token';
let repoDir = '';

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

describe('service 新路由', () => {
  beforeEach(async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'git-manage-svc-adv-'));
    process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
    vi.resetModules();
    await git(['init', '-b', 'main']);
    await git(['config', 'user.email', 'test@example.com']);
    await git(['config', 'user.name', '测试']);
    await git(['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repoDir, 'f.txt'), `${Array.from({ length: 20 }, (_, i) => `line${i + 1}`).join('\n')}\n`);
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
  });

  afterEach(async () => {
    const mod = await import('../repo-watch');
    mod.closeAllRepoWatches();
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('git-watch 长轮询在外部创建分支后返回变更', async () => {
    const first = await call('git-watch', { directory: repoDir, since: null, timeoutMs: 100 });
    expect(first.status).toBe(200);
    const firstId = (first.data as { id: string }).id;
    expect(firstId).toBeTruthy();

    const waiting = call('git-watch', { directory: repoDir, since: firstId, timeoutMs: 4000 });
    await new Promise(resolve => setTimeout(resolve, 100));
    await git(['branch', 'watch-branch']);
    const result = await waiting;
    expect(result.status).toBe(200);
    const payload = result.data as { id: string; changed: boolean };
    expect(payload.changed).toBe(true);
    expect(payload.id).not.toBe(firstId);
  });

  it('git-branch-sync 返回全部分支同步状态与 lastFetchAt', async () => {
    const res = await call('git-branch-sync', { directory: repoDir });
    expect(res.status).toBe(200);
    const data = res.data as { branches: Array<{ name: string; ahead: number; behind: number }>; lastFetchAt: number | null };
    expect(data.branches.some(branch => branch.name === 'main')).toBe(true);
    expect(data.lastFetchAt).toBeNull();
  });

  it('git-partial-stage 按 hunk 暂存并返回新状态', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => (i === 1 ? 'L2' : i === 17 ? 'L18' : `line${i + 1}`));
    writeFileSync(join(repoDir, 'f.txt'), `${lines.join('\n')}\n`);
    const res = await call('git-partial-stage', {
      directory: repoDir,
      path: 'f.txt',
      section: 'unstaged',
      selection: { hunks: [0] },
    });
    expect(res.status).toBe(200);
    expect((res.data as { success: boolean }).success).toBe(true);
    expect(await git(['show', ':f.txt'])).toContain('L2');
    expect(await git(['show', ':f.txt'])).not.toContain('L18');
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toContain('L18');
  });

  it('git-partial-stage 拒绝非法请求', async () => {
    const res = await call('git-partial-stage', {
      directory: repoDir,
      path: '../outside',
      section: 'unstaged',
      selection: { hunks: [0] },
    });
    expect(res.status).toBe(400);
  });

  it('git-conflict-apply 写入解决内容并标记已解决', async () => {
    await git(['checkout', '-b', 'feature']);
    writeFileSync(join(repoDir, 'f.txt'), 'ours\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'feature']);
    await git(['checkout', 'main']);
    writeFileSync(join(repoDir, 'f.txt'), 'theirs\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'main']);
    await expect(git(['merge', 'feature'])).rejects.toThrow();

    const sides = await call('git-conflict-sides', { directory: repoDir, path: 'f.txt' });
    expect(sides.status).toBe(200);
    expect((sides.data as { working: string }).working).toContain('<<<<<<<');

    const apply = await call('git-conflict-apply', {
      directory: repoDir,
      path: 'f.txt',
      content: 'resolved\n',
    });
    expect(apply.status).toBe(200);
    expect(await git(['ls-files', '-u'])).toBe('');
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toBe('resolved\n');
  });
});
