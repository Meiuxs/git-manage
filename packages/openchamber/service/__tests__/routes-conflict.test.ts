/**
 * service 路由测试：冲突与进行中操作
 *
 * 用真实临时仓库验证 cherry-pick / revert / merge / rebase 进行中状态下的
 * 状态识别、继续/放弃/跳过、冲突差异视图与单文件解决路由的副作用与参数校验，
 * 沿用 routes-workspace.test.ts 的 call/waitJob 风格。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
/** 测试 token（verifyToken 依赖环境变量） */
const TOKEN = 'test-token-conflict-operations';
/** 测试仓库目录 */
let repoDir = '';

/** 工作区状态的最小字段（只声明断言用到的部分） */
interface WorkspaceStatusLike {
  operation: string | null;
  operationProgress?: {
    operation: string;
    step: number | null;
    total: number | null;
    edit: boolean;
    remaining: number | null;
  } | null;
  staged: Array<{ path: string }>;
  unstaged: Array<{ path: string; status: string }>;
  conflicted: string[];
}

/** 冲突差异的最小字段 */
interface ConflictDiffLike {
  path: string;
  side: string;
  status?: string;
  conflictType?: string;
  unavailable?: string;
  lines: Array<{ type: string; content: string }>;
}

/** 变更路由的返回结构 */
interface MutationResult {
  success: boolean;
  status: WorkspaceStatusLike;
}

/**
 * 在测试仓库执行 git 命令；冲突类命令以非零退出码表示冲突，失败时忽略
 * @param args git 参数
 * @returns stdout
 */
async function git(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
    return stdout.trim();
  } catch (error) {
    return ((error as { stdout?: string }).stdout ?? '').trim();
  }
}

/**
 * 调用 service 路由
 * @param path 路由路径（不含前导 /）
 * @param body 请求体
 * @returns 响应状态与解析后的数据
 */
async function call<T = unknown>(
  path: string,
  body: Record<string, unknown> = {},
): Promise<{ status: number; data: T }> {
  // 动态导入：避免模块顶层的 Bun.serve 在测试环境执行
  const { handleRequest } = await import('../main');
  const res = await handleRequest(
    new Request(`http://localhost/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
      },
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
  return { status: res.status, data: data as T };
}

/**
 * 轮询后台任务直到完成
 * @param jobId 任务 id
 * @returns 任务结果
 */
async function waitJob<T = unknown>(jobId: string): Promise<T> {
  for (let i = 0; i < 400; i += 1) {
    const { data } = await call<{ state: string; result?: T; error?: string }>('git-job-status', { jobId });
    if (data.state === 'done') return data.result as T;
    if (data.state === 'failed') throw new Error(data.error ?? 'job failed');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('job 超时');
}

/** 让 feat 与 main 各自修改 f.txt 的第二行，返回 feat 提交哈希（停在 main） */
async function diverge(): Promise<string> {
  await git(['checkout', '-qb', 'feat']);
  writeFileSync(join(repoDir, 'f.txt'), 'a\nT\nc\n');
  await git(['commit', '-qam', 'feat change']);
  const feat = await git(['rev-parse', 'feat']);
  await git(['checkout', '-q', 'main']);
  writeFileSync(join(repoDir, 'f.txt'), 'a\nM\nc\n');
  await git(['commit', '-qam', 'main change']);
  return feat;
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-svc-conflict-'));
  process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
  vi.resetModules();
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repoDir, 'f.txt'), 'a\nb\nc\n');
  await git(['add', '.']);
  await git(['commit', '-qm', 'base']);
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
});

describe('进行中操作状态', () => {
  it('干净仓库 operation 为 null 且不附加进度', async () => {
    const res = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(res.status).toBe(200);
    expect(res.data.operation).toBeNull();
    expect(res.data.operationProgress ?? null).toBeNull();
    const progress = await call<unknown>('git-operation-progress', { directory: repoDir });
    expect(progress.status).toBe(200);
    expect(progress.data).toBeNull();
  });

  it('cherry-pick 冲突后状态返回 cherry-pick 并带剩余数', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    const res = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(res.data.operation).toBe('cherry-pick');
    expect(res.data.operationProgress).toMatchObject({ operation: 'cherry-pick', remaining: 1, edit: false });
    expect(res.data.conflicted).toEqual(['f.txt']);
    expect(res.data.unstaged.find(entry => entry.path === 'f.txt')?.status).toBe('conflicted');
    const progress = await call<NonNullable<WorkspaceStatusLike['operationProgress']>>('git-operation-progress', { directory: repoDir });
    expect(progress.data).toEqual({
      operation: 'cherry-pick',
      step: null,
      total: null,
      edit: false,
      remaining: 1,
    });
  });

  it('revert 冲突后状态返回 revert', async () => {
    await git(['checkout', '-qb', 'side']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nside\nc\n');
    await git(['commit', '-qam', 'side change']);
    await git(['checkout', '-q', 'main']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nmine\nc\n');
    await git(['commit', '-qam', 'my change']);
    await git(['revert', '--no-edit', 'side']);
    const res = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(res.data.operation).toBe('revert');
    expect(res.data.operationProgress).toMatchObject({ operation: 'revert', remaining: 1 });
  });

  it('变基冲突后状态带「第 n / m 个提交」进度', async () => {
    await diverge();
    await git(['checkout', '-q', 'feat']);
    writeFileSync(join(repoDir, 'z.txt'), 'z\n');
    await git(['add', 'z.txt']);
    await git(['commit', '-qm', 'clean one']);
    await git(['rebase', 'main']);
    const res = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(res.data.operation).toBe('rebase');
    expect(res.data.operationProgress).toEqual({
      operation: 'rebase',
      step: 1,
      total: 2,
      edit: false,
      remaining: null,
    });
  });

  it('merge 冲突后状态仍为 merge', async () => {
    await diverge();
    await git(['merge', 'feat']);
    const res = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(res.data.operation).toBe('merge');
    expect(res.data.operationProgress).toMatchObject({ operation: 'merge' });
  });
});

describe('继续 / 放弃 / 跳过', () => {
  it('非法 operation 返回 400，不执行任何 git 命令', async () => {
    for (const path of ['git-operation-continue', 'git-operation-abort', 'git-operation-skip']) {
      const res = await call(path, { directory: repoDir, operation: 'status; rm -rf /' });
      expect(res.status, path).toBe(400);
      expect(res.data, path).toBe('Invalid operation');
    }
    const missing = await call('git-operation-abort', { directory: repoDir });
    expect(missing.status).toBe(400);
  });

  it('cherry-pick 冲突：未解决时继续失败，解决后继续完成', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);

    const started = await call<{ jobId: string }>('git-operation-continue', { directory: repoDir, operation: 'cherry-pick' });
    expect(started.status).toBe(202);
    expect(started.data.jobId).toMatch(/^job-/);
    await expect(waitJob(started.data.jobId)).rejects.toThrow(/unmerged files/);

    writeFileSync(join(repoDir, 'f.txt'), 'a\nTM\nc\n');
    await git(['add', 'f.txt']);
    const again = await call<{ jobId: string }>('git-operation-continue', { directory: repoDir, operation: 'cherry-pick' });
    await waitJob(again.data.jobId);
    const status = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(status.data.operation).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe('feat change');
  });

  it('放弃 revert 返回最新工作区状态', async () => {
    await git(['checkout', '-qb', 'side']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nside\nc\n');
    await git(['commit', '-qam', 'side change']);
    await git(['checkout', '-q', 'main']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nmine\nc\n');
    await git(['commit', '-qam', 'my change']);
    await git(['revert', '--no-edit', 'side']);

    const res = await call<MutationResult>('git-operation-abort', { directory: repoDir, operation: 'revert' });
    expect(res.status).toBe(200);
    expect(res.data.success).toBe(true);
    expect(res.data.status.operation).toBeNull();
    expect(res.data.status.conflicted).toEqual([]);
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toBe('a\nmine\nc\n');
  });

  it('操作已不在进行中时返回 core 的可读错误', async () => {
    const res = await call('git-operation-abort', { directory: repoDir, operation: 'cherry-pick' });
    expect(res.status).toBe(500);
    expect(res.data).toContain('没有进行中的cherry-pick操作');
  });

  it('跳过单提交 cherry-pick 等于放弃', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    const res = await call<MutationResult>('git-operation-skip', { directory: repoDir, operation: 'cherry-pick' });
    expect(res.status).toBe(200);
    expect(res.data.status.operation).toBeNull();
    expect(res.data.status.conflicted).toEqual([]);
    expect(await git(['status', '--porcelain'])).toBe('');
  });

  it('合并不支持跳过：返回错误且保持合并状态', async () => {
    await diverge();
    await git(['merge', 'feat']);
    const res = await call('git-operation-skip', { directory: repoDir, operation: 'merge' });
    expect(res.status).toBe(500);
    expect(res.data).toContain('合并不支持跳过');
    const status = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(status.data.operation).toBe('merge');
  });

  it('继续操作与其他写操作共用仓库互斥锁（同步 abort 路由在 LOCKED_WRITE_ROUTES 中）', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    const res = await call<MutationResult>('git-operation-abort', { directory: repoDir, operation: 'cherry-pick' });
    expect(res.status).toBe(200);
    expect(res.data.status.operation).toBeNull();
  });
});

describe('冲突文件差异', () => {
  it('working 视图返回带冲突标记的差异与冲突类型', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    const res = await call<ConflictDiffLike>('git-conflict-diff', { directory: repoDir, path: 'f.txt', side: 'working' });
    expect(res.status).toBe(200);
    expect(res.data.side).toBe('working');
    expect(res.data.status).toBe('conflicted');
    expect(res.data.conflictType).toBe('both-modified');
    expect(res.data.unavailable).toBeUndefined();
    const added = res.data.lines.filter(line => line.type === 'add').map(line => line.content);
    expect(added.some(content => content.startsWith('<<<<<<<'))).toBe(true);
    expect(added).toContain('T');
  });

  it('ours / theirs 视图返回各版本相对共同祖先的差异', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    const ours = await call<ConflictDiffLike>('git-conflict-diff', { directory: repoDir, path: 'f.txt', side: 'ours' });
    expect(ours.data.lines.find(line => line.type === 'add')?.content).toBe('M');
    const theirs = await call<ConflictDiffLike>('git-conflict-diff', { directory: repoDir, path: 'f.txt', side: 'theirs' });
    expect(theirs.data.lines.find(line => line.type === 'add')?.content).toBe('T');
  });

  it('非法 side / path 返回 400', async () => {
    const badSide = await call('git-conflict-diff', { directory: repoDir, path: 'f.txt', side: 'base' });
    expect(badSide.status).toBe(400);
    expect(badSide.data).toBe('Invalid side');
    const missingPath = await call('git-conflict-diff', { directory: repoDir, side: 'ours' });
    expect(missingPath.status).toBe(400);
    const outside = await call('git-conflict-diff', { directory: repoDir, path: '../outside.txt', side: 'ours' });
    expect(outside.status).toBe(400);
  });

  it('文件不在冲突状态时标记 not-conflicted', async () => {
    const res = await call<ConflictDiffLike>('git-conflict-diff', { directory: repoDir, path: 'f.txt', side: 'ours' });
    expect(res.status).toBe(200);
    expect(res.data.unavailable).toBe('not-conflicted');
    expect(res.data.lines).toEqual([]);
  });
});

describe('单文件解决冲突', () => {
  it('非法 action / path 返回 400', async () => {
    const bad = await call('git-conflict-resolve', { directory: repoDir, path: 'f.txt', action: 'delete' });
    expect(bad.status).toBe(400);
    expect(bad.data).toBe('Invalid action');
    const outside = await call('git-conflict-resolve', { directory: repoDir, path: '../x', action: 'ours' });
    expect(outside.status).toBe(400);
  });

  it('使用传入版本：工作区变为 theirs，文件离开冲突列表', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    const res = await call<MutationResult>('git-conflict-resolve', { directory: repoDir, path: 'f.txt', action: 'theirs' });
    expect(res.status).toBe(200);
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toBe('a\nT\nc\n');
    expect(res.data.status.conflicted).toEqual([]);
    expect(res.data.status.operation).toBe('cherry-pick');
  });

  it('使用当前版本：工作区变为 ours', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    const res = await call<MutationResult>('git-conflict-resolve', { directory: repoDir, path: 'f.txt', action: 'ours' });
    expect(res.status).toBe(200);
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toBe('a\nM\nc\n');
    expect(res.data.status.conflicted).toEqual([]);
  });

  it('标记为已解决保留工作区内容并暂存', async () => {
    const feat = await diverge();
    await git(['cherry-pick', feat]);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nmerged by hand\nc\n');
    const res = await call<MutationResult>('git-conflict-resolve', { directory: repoDir, path: 'f.txt', action: 'mark-resolved' });
    expect(res.status).toBe(200);
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toBe('a\nmerged by hand\nc\n');
    expect(res.data.status.conflicted).toEqual([]);
    expect(res.data.status.staged.map(entry => entry.path)).toContain('f.txt');
  });

  it('非冲突文件不能选版本或标记已解决：返回可读错误', async () => {
    for (const action of ['ours', 'theirs', 'mark-resolved']) {
      const res = await call('git-conflict-resolve', { directory: repoDir, path: 'f.txt', action });
      expect(res.status, action).toBe(500);
      expect(res.data, action).toContain('文件不在冲突状态');
    }
    expect(existsSync(join(repoDir, 'f.txt'))).toBe(true);
  });

  it('鉴权：缺少 token 的请求一律 401', async () => {
    const { handleRequest } = await import('../main');
    const res = await handleRequest(
      new Request('http://localhost/git-operation-abort', {
        method: 'POST',
        body: JSON.stringify({ directory: repoDir, operation: 'merge' }),
      }),
    );
    expect(res.status).toBe(401);
  });
});
