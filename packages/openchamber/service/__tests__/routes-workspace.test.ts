/**
 * service 路由测试：工作区（本地更改）
 * 用真实临时仓库验证「本地更改」相关路由的副作用与返回结构，
 * 沿用 routes-commit.test.ts 的 call/waitJob 风格。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
/** 测试 token（verifyToken 依赖环境变量） */
const TOKEN = 'test-token-workspace-workspace';
/** 测试仓库目录 */
let repoDir = '';

/** 工作区状态的最小字段（只声明断言用到的部分） */
interface WorkspaceStatusLike {
  currentBranch: string;
  hasCommits: boolean;
  staged: Array<{ path: string }>;
  unstaged: Array<{ path: string }>;
  conflicted: Array<{ path: string }>;
}

/** 单文件差异的最小字段 */
interface FileDiffLike {
  path: string;
  status?: string;
  additions: number;
  deletions: number;
  lines: Array<{ type: string; content: string }>;
  binary?: boolean;
  truncated?: boolean;
}

/** 变更路由的返回结构 */
interface MutationResult {
  success: boolean;
  status: WorkspaceStatusLike;
}

/**
 * 在测试仓库执行 git 命令
 * @param args git 参数
 * @param cwd 工作目录，默认测试仓库
 * @returns stdout
 */
async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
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

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-svc-ws-'));
  process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
  vi.resetModules();
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  // 固定行尾，避免 Windows 全局 core.autocrlf=true 让写入内容被 checkout 成 CRLF
  await git(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repoDir, 'a.txt'), 'one\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
});

describe('service 工作区路由', () => {
  it('status → stage → unstage 返回最新状态', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    const status = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
    expect(status.status).toBe(200);
    expect(status.data.unstaged.map(e => e.path)).toContain('a.txt');

    const staged = await call<MutationResult>('git-stage', { directory: repoDir, paths: ['a.txt'] });
    expect(staged.status).toBe(200);
    expect(staged.data.success).toBe(true);
    expect(staged.data.status.staged.map(e => e.path)).toEqual(['a.txt']);

    const unstaged = await call<MutationResult>('git-unstage', { directory: repoDir, paths: ['a.txt'] });
    expect(unstaged.status).toBe(200);
    expect(unstaged.data.success).toBe(true);
    expect(unstaged.data.status.staged).toEqual([]);
    expect(unstaged.data.status.unstaged.map(e => e.path)).toContain('a.txt');
  });

  it('workspace-diff 按 staged / unstaged / untracked 返回差异，非法 section 返回 400', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    const unstaged = await call<FileDiffLike>('git-workspace-diff', {
      directory: repoDir,
      path: 'a.txt',
      section: 'unstaged',
    });
    expect(unstaged.status).toBe(200);
    expect(unstaged.data.path).toBe('a.txt');
    expect(unstaged.data.lines.map(l => l.content)).toContain('two');

    await call('git-stage', { directory: repoDir, paths: ['a.txt'] });
    const staged = await call<FileDiffLike>('git-workspace-diff', {
      directory: repoDir,
      path: 'a.txt',
      section: 'staged',
    });
    expect(staged.status).toBe(200);
    expect(staged.data.lines.map(l => l.content)).toContain('two');

    writeFileSync(join(repoDir, 'new.txt'), 'x\n');
    const untracked = await call<FileDiffLike>('git-workspace-diff', {
      directory: repoDir,
      path: 'new.txt',
      section: 'untracked',
    });
    expect(untracked.status).toBe(200);
    expect(untracked.data.status).toBe('untracked');
    expect(untracked.data.lines.map(l => l.content)).toContain('x');

    const invalid = await call('git-workspace-diff', {
      directory: repoDir,
      path: 'a.txt',
      section: 'nope',
    });
    expect(invalid.status).toBe(400);
  });

  it('fullContext=true 返回完整上下文，默认仅返回差异附近上下文', async () => {
    const big = Array.from({ length: 30 }, (_, index) => `row-${index}`).join('\n') + '\n';
    writeFileSync(join(repoDir, 'big.txt'), big);
    await git(['add', 'big.txt']);
    await git(['commit', '-m', 'add big']);
    writeFileSync(join(repoDir, 'big.txt'), big.replace('row-0', 'row-0 changed'));

    const short = await call<FileDiffLike>('git-workspace-diff', {
      directory: repoDir,
      path: 'big.txt',
      section: 'unstaged',
    });
    expect(short.status).toBe(200);
    expect(short.data.lines.some(l => l.content === 'row-20')).toBe(false);

    const full = await call<FileDiffLike>('git-workspace-diff', {
      directory: repoDir,
      path: 'big.txt',
      section: 'unstaged',
      fullContext: true,
    });
    expect(full.status).toBe(200);
    expect(full.data.lines.length).toBeGreaterThan(short.data.lines.length);
    expect(full.data.lines.some(l => l.content === 'row-20')).toBe(true);
    expect(full.data.lines.some(l => l.content === 'row-0 changed')).toBe(true);
  });

  it('staged 重命名可传 oldPath 取到重命名差异，非法 oldPath 返回 400', async () => {
    await git(['mv', 'a.txt', 'renamed.txt']);
    const renamed = await call<FileDiffLike>('git-workspace-diff', {
      directory: repoDir,
      path: 'renamed.txt',
      section: 'staged',
      oldPath: 'a.txt',
    });
    expect(renamed.status).toBe(200);
    expect(renamed.data.status).toBe('renamed');
    expect(renamed.data.path).toBe('renamed.txt');

    const bad = await call('git-workspace-diff', {
      directory: repoDir,
      path: 'renamed.txt',
      section: 'staged',
      oldPath: '../outside.txt',
    });
    expect(bad.status).toBe(400);
  });

  it('变更路由只接受字符串路径，非字符串与空串被过滤；空 paths 幂等', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    writeFileSync(join(repoDir, 'b.txt'), 'b\n');

    // 非字符串/空串被过滤，只暂存 a.txt
    const staged = await call<MutationResult>('git-stage', {
      directory: repoDir,
      paths: ['a.txt', 42, '', null, { path: 'b.txt' }],
    });
    expect(staged.status).toBe(200);
    expect(staged.data.success).toBe(true);
    expect(staged.data.status.staged.map(e => e.path)).toEqual(['a.txt']);
    expect(staged.data.status.unstaged.map(e => e.path)).toContain('b.txt');

    // 空数组直接成功，返回当前状态且不改动任何内容
    const noop = await call<MutationResult>('git-stage', { directory: repoDir, paths: [] });
    expect(noop.status).toBe(200);
    expect(noop.data.success).toBe(true);
    expect(noop.data.status.staged.map(e => e.path)).toEqual(['a.txt']);

    // paths 不是数组时也按空数组处理
    const missing = await call<MutationResult>('git-unstage', { directory: repoDir, paths: 'a.txt' });
    expect(missing.status).toBe(200);
    expect(missing.data.success).toBe(true);
    expect(missing.data.status.staged.map(e => e.path)).toEqual(['a.txt']);
  });

  it('discard 分别处理已跟踪与未跟踪文件', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'changed\n');
    writeFileSync(join(repoDir, 'new.txt'), 'x\n');
    const res = await call<MutationResult>('git-discard', {
      directory: repoDir,
      paths: ['a.txt', 'new.txt'],
    });
    expect(res.status).toBe(200);
    expect(res.data.success).toBe(true);
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('one\n');
    expect(existsSync(join(repoDir, 'new.txt'))).toBe(false);
    expect(res.data.status.unstaged).toEqual([]);
  });

  it('commit 作为后台任务执行并返回 hash', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    writeFileSync(join(repoDir, 'b.txt'), 'b\n');
    await call('git-stage', { directory: repoDir, paths: ['a.txt', 'b.txt'] });
    const started = await call<{ jobId: string }>('git-commit', {
      directory: repoDir,
      subject: '标题',
      body: '正文',
    });
    expect(started.status).toBe(202);
    const result = await waitJob<{ hash: string }>(started.data.jobId);
    expect(result.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(result.hash).toBe(await git(['rev-parse', 'HEAD']));
    expect(await git(['log', '-1', '--format=%B'])).toBe('标题\n\n正文');
  });

  it('commit amend 改写最近提交并返回新 hash', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await call('git-stage', { directory: repoDir, paths: ['a.txt'] });
    const before = await git(['rev-parse', 'HEAD']);
    const started = await call<{ jobId: string }>('git-commit', {
      directory: repoDir,
      subject: '新标题',
      amend: true,
    });
    expect(started.status).toBe(202);
    const result = await waitJob<{ hash: string }>(started.data.jobId);
    expect(result.hash).not.toBe(before);
    expect(result.hash).toBe(await git(['rev-parse', 'HEAD']));
    expect(await git(['log', '-1', '--format=%s'])).toBe('新标题');
    expect((await git(['log', '--format=%H'])).split('\n')).toHaveLength(1);
  });

  it('commit 空 subject 由任务失败返回错误', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await call('git-stage', { directory: repoDir, paths: ['a.txt'] });
    const started = await call<{ jobId: string }>('git-commit', { directory: repoDir, subject: '   ' });
    expect(started.status).toBe(202);
    await expect(waitJob(started.data.jobId)).rejects.toThrow(/提交信息不能为空/);
  });

  it('commit 钩子失败把 stderr 带进任务错误', async () => {
    writeFileSync(join(repoDir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho boom >&2\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await call('git-stage', { directory: repoDir, paths: ['a.txt'] });
    const started = await call<{ jobId: string }>('git-commit', { directory: repoDir, subject: 'x' });
    expect(started.status).toBe(202);
    await expect(waitJob(started.data.jobId)).rejects.toThrow(/boom/);
    // 失败后提交历史不变（仍只有 init）
    expect((await git(['log', '--format=%H'])).split('\n')).toHaveLength(1);
  });

  it('push 带 setUpstream 推到本地 bare 仓库', async () => {
    const bareDir = mkdtempSync(join(tmpdir(), 'gm-svc-bare-'));
    try {
      await git(['init', '--bare'], bareDir);
      // 统一为正斜杠，避免 Windows 路径在远端 URL 中被转义
      await git(['remote', 'add', 'origin', bareDir.replace(/\\/g, '/')]);
      const started = await call<{ jobId: string }>('git-push', {
        directory: repoDir,
        branch: 'main',
        setUpstream: true,
      });
      expect(started.status).toBe(202);
      await waitJob(started.data.jobId);
      expect(await git(['rev-parse', '--abbrev-ref', 'main@{u}'])).toBe('origin/main');
    } finally {
      rmSync(bareDir, { recursive: true, force: true });
    }
  });
  it('all=true 时整侧暂存与取消暂存', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    writeFileSync(join(repoDir, 'new.txt'), 'n\n');
    type StageResult = {
      status: {
        staged: Array<{ path: string }>;
        unstaged: Array<{ path: string }>;
      };
    };
    const staged = await call<StageResult>('git-stage', { directory: repoDir, all: true });
    expect(staged.status).toBe(200);
    expect(staged.data.status.unstaged).toEqual([]);
    expect(staged.data.status.staged.map(entry => entry.path).sort()).toEqual(['a.txt', 'new.txt']);

    const unstaged = await call<StageResult>('git-unstage', { directory: repoDir, all: true });
    expect(unstaged.data.status.staged).toEqual([]);
  });

  it('非法路径返回 400 而不是交给 git', async () => {
    const res = await call('git-stage', { directory: repoDir, paths: ['../evil.txt'] });
    expect(res.status).toBe(400);
  });
});

describe('service linked worktree 本地更改与安全边界', () => {
  it('按 linked worktree 路径读取未暂存/已暂存/未跟踪改动与差异，主仓库互不串扰', async () => {
    const wtDir = mkdtempSync(join(tmpdir(), 'gm-svc-wt 空间 中-'));
    rmSync(wtDir, { recursive: true, force: true });
    await git(['branch', 'feat']);
    await git(['worktree', 'add', '-q', wtDir, 'feat']);
    try {
      // 链接工作区：a.txt 未暂存、staged.txt 已暂存、untracked.txt 未跟踪
      writeFileSync(join(wtDir, 'a.txt'), 'two\n');
      writeFileSync(join(wtDir, 'staged.txt'), 'staged-in-wt\n');
      await git(['add', 'staged.txt'], wtDir);
      writeFileSync(join(wtDir, 'untracked.txt'), 'untracked-in-wt\n');

      expect((await call('git-is-repo', { directory: wtDir })).data).toBe(true);
      expect((await call('git-is-repo', { directory: repoDir })).data).toBe(true);

      const wtStatus = await call<WorkspaceStatusLike & {
        staged: Array<{ path: string }>;
        unstaged: Array<{ path: string; status?: string }>;
      }>('git-workspace-status', { directory: wtDir });
      expect(wtStatus.status).toBe(200);
      expect(wtStatus.data.currentBranch).toBe('feat');
      expect(wtStatus.data.staged.map(e => e.path)).toContain('staged.txt');
      expect(wtStatus.data.unstaged.map(e => e.path)).toContain('a.txt');
      expect(wtStatus.data.unstaged.map(e => e.path)).toContain('untracked.txt');

      const unstaged = await call<FileDiffLike>('git-workspace-diff', {
        directory: wtDir,
        path: 'a.txt',
        section: 'unstaged',
      });
      expect(unstaged.status).toBe(200);
      expect(unstaged.data.lines.map(l => l.content)).toContain('two');

      const staged = await call<FileDiffLike>('git-workspace-diff', {
        directory: wtDir,
        path: 'staged.txt',
        section: 'staged',
      });
      expect(staged.status).toBe(200);
      expect(staged.data.lines.map(l => l.content)).toContain('staged-in-wt');

      const untracked = await call<FileDiffLike>('git-workspace-diff', {
        directory: wtDir,
        path: 'untracked.txt',
        section: 'untracked',
      });
      expect(untracked.status).toBe(200);
      expect(untracked.data.lines.map(l => l.content)).toContain('untracked-in-wt');

      // 主仓库保持干净，不出现 worktree 的改动
      const mainStatus = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
      expect(mainStatus.status).toBe(200);
      expect(mainStatus.data.staged).toEqual([]);
      expect(mainStatus.data.unstaged).toEqual([]);
      expect(mainStatus.data.conflicted).toEqual([]);
      const mainDiff = await call<FileDiffLike>('git-workspace-diff', {
        directory: repoDir,
        path: 'staged.txt',
        section: 'staged',
      });
      expect(JSON.stringify(mainDiff.data)).not.toContain('staged-in-wt');

      // 主仓库改动不影响 worktree 状态
      writeFileSync(join(repoDir, 'only-main.txt'), 'main\n');
      const mainAfter = await call<WorkspaceStatusLike>('git-workspace-status', { directory: repoDir });
      expect(mainAfter.data.unstaged.map(e => e.path)).toContain('only-main.txt');
      const wtAfter = await call<WorkspaceStatusLike>('git-workspace-status', { directory: wtDir });
      expect(wtAfter.data.unstaged.map(e => e.path)).not.toContain('only-main.txt');
    } finally {
      await git(['worktree', 'remove', '--force', wtDir], repoDir).catch(() => {});
      rmSync(wtDir, { recursive: true, force: true });
    }
  });

  it('非法目录 / bare / 非仓库 / 恶意字符串被安全拒绝，不执行命令也不读越界文件', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'gm-svc-bare-'));
    const plain = mkdtempSync(join(tmpdir(), 'gm-svc-plain-'));
    const outside = mkdtempSync(join(tmpdir(), 'gm-svc-outside-'));
    const outsideFile = join(outside, 'secret.txt');
    writeFileSync(outsideFile, 'TOP-SECRET-OUTSIDE\n');
    const pwnFile = join(process.cwd(), 'gm-pwn-check.txt');
    const maliciousDir = `${repoDir}; echo pwned > gm-pwn-check.txt`;
    try {
      await git(['init', '--bare'], bare);
      expect(existsSync(pwnFile)).toBe(false);

      // git-is-repo 对各类非法目录返回 false
      for (const directory of [
        bare,
        plain,
        join(outside, 'missing-dir'),
        '--upload-pack=touch pwn',
        maliciousDir,
        `${repoDir}\u0000x`,
      ]) {
        const res = await call('git-is-repo', { directory });
        expect(res.status, `is-repo ${directory}`).toBeLessThan(500);
        expect(res.data, `is-repo ${directory}`).toBe(false);
      }
      expect(existsSync(pwnFile)).toBe(false);

      // 状态接口：非工作区目录只能安全失败或返回空列表，不泄露文件
      for (const directory of [bare, plain, maliciousDir]) {
        const res = await call<WorkspaceStatusLike>('git-workspace-status', { directory });
        if (res.status === 200) {
          expect(res.data.staged).toEqual([]);
          expect(res.data.unstaged).toEqual([]);
          expect(res.data.conflicted).toEqual([]);
        } else {
          expect(res.status).toBeGreaterThanOrEqual(400);
        }
      }

      // 差异接口：越界路径/非法目录被拒绝，且不返回仓库外内容
      for (const [directory, path, section] of [
        [repoDir, '../secret.txt', 'untracked'],
        [repoDir, '..\\secret.txt', 'untracked'],
        [bare, 'secret.txt', 'untracked'],
        [plain, 'secret.txt', 'untracked'],
      ] as Array<[string, string, string]>) {
        const res = await call('git-workspace-diff', { directory, path, section });
        expect(res.status, `${directory} ${path}`).not.toBe(200);
        expect(JSON.stringify(res.data)).not.toContain('TOP-SECRET-OUTSIDE');
      }
      expect(existsSync(pwnFile)).toBe(false);
    } finally {
      rmSync(bare, { recursive: true, force: true });
      rmSync(plain, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
      rmSync(pwnFile, { force: true });
    }
  });
});
