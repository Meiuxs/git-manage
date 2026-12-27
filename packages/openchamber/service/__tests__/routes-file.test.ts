/**
 * service 路由测试：变更文件区域单文件操作
 *
 * 面板右键菜单的每个动作都映射到这些路由；用真实 git 仓库断言副作用，
 * 避免出现「路由返回 200 但什么都没做」的假成功。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

/** 测试仓库目录 */
let repoDir: string;
/** 测试 token */
const TOKEN = 'file-routes-token';
/** 父提交哈希 */
let parentHash: string;
/** 最新提交哈希 */
let headHash: string;

/**
 * 执行 git 命令
 * @param args git 参数
 * @returns stdout
 */
async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

/**
 * 调用 service 路由
 * @param path 路由路径（不含前导 /）
 * @param body 请求体
 * @returns 状态码与解析后的响应
 */
async function call(path: string, body: Record<string, unknown> = {}): Promise<{
  status: number;
  data: unknown;
}> {
  // 动态导入：避免模块顶层启动服务器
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
  return { status: res.status, data };
}

/**
 * 创建 fixture：父提交新增/修改若干文件，HEAD 再改一处
 */
async function createRepo(): Promise<void> {
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', '测试用户']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['config', 'core.autocrlf', 'false']);

  writeFileSync(join(repoDir, 'modify.txt'), 'old\n');
  writeFileSync(join(repoDir, 'remove.txt'), 'gone\n');
  writeFileSync(join(repoDir, 'rename.txt'), 'same\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'base']);
  parentHash = await git(['rev-parse', 'HEAD']);

  writeFileSync(join(repoDir, 'modify.txt'), 'old\nnew line\n');
  writeFileSync(join(repoDir, 'added.txt'), 'brand new\n');
  unlinkSync(join(repoDir, 'remove.txt'));
  renameSync(join(repoDir, 'rename.txt'), join(repoDir, 'renamed.txt'));
  await git(['add', '-A']);
  await git(['commit', '-m', 'changes']);
  headHash = await git(['rev-parse', 'HEAD']);
}

describe('service 路由：单文件操作', () => {
  beforeEach(async () => {
    repoDir = mkdtempSync(join(tmpdir(), 'git-manage-svc-file-'));
    process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
    vi.resetModules();
    await createRepo();
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  describe('/git-file-diff', () => {
    it('返回单文件差异与状态', async () => {
      const res = await call('git-file-diff', {
        directory: repoDir,
        path: 'modify.txt',
        from: parentHash,
        to: headHash,
      });

      expect(res.status).toBe(200);
      expect(res.data).toMatchObject({
        path: 'modify.txt',
        status: 'modified',
        additions: 1,
        deletions: 0,
      });
    });

    it('to 为空时与工作区比较', async () => {
      writeFileSync(join(repoDir, 'modify.txt'), 'old\nnew line\nworktree\n');
      const res = await call('git-file-diff', {
        directory: repoDir,
        path: 'modify.txt',
        from: parentHash,
        to: '',
      });

      expect(res.status).toBe(200);
      expect((res.data as { additions: number }).additions).toBe(2);
    });

    it('fullContext=true 返回完整上下文，默认仅返回差异附近上下文', async () => {
      const big = Array.from({ length: 30 }, (_, index) => `row-${index}`).join('\n') + '\n';
      writeFileSync(join(repoDir, 'big.txt'), big);
      await git(['add', 'big.txt']);
      await git(['commit', '-m', 'add big']);
      const beforeBig = await git(['rev-parse', 'HEAD']);

      writeFileSync(join(repoDir, 'big.txt'), big.replace('row-0', 'row-0 changed'));
      await git(['add', 'big.txt']);
      await git(['commit', '-m', 'change big']);
      const afterBig = await git(['rev-parse', 'HEAD']);

      const short = await call('git-file-diff', {
        directory: repoDir,
        path: 'big.txt',
        from: beforeBig,
        to: afterBig,
      });
      expect(short.status).toBe(200);
      expect((short.data as { lines: Array<{ content: string }> }).lines.some(l => l.content === 'row-20')).toBe(false);

      const full = await call('git-file-diff', {
        directory: repoDir,
        path: 'big.txt',
        from: beforeBig,
        to: afterBig,
        fullContext: true,
      });
      expect(full.status).toBe(200);
      const fullLines = (full.data as { lines: Array<{ content: string }> }).lines;
      expect(fullLines.length).toBeGreaterThan(
        (short.data as { lines: unknown[] }).lines.length,
      );
      expect(fullLines.some(l => l.content === 'row-20')).toBe(true);
      expect(fullLines.some(l => l.content === 'row-0 changed')).toBe(true);
    });

    it('拒绝越出仓库的路径', async () => {
      const res = await call('git-file-diff', {
        directory: repoDir,
        path: '../outside.txt',
        from: parentHash,
        to: headHash,
      });

      expect(res.status).toBe(500);
      expect(String(res.data)).toContain('..');
    });
  });

  describe('/git-file-content', () => {
    it('返回指定版本的文件内容', async () => {
      const res = await call('git-file-content', {
        directory: repoDir,
        path: 'modify.txt',
        revision: parentHash,
      });

      expect(res.status).toBe(200);
      expect(res.data).toMatchObject({ content: 'old\n', binary: false, truncated: false });
    });

    it('版本不存在时返回 500', async () => {
      const res = await call('git-file-content', {
        directory: repoDir,
        path: 'modify.txt',
        revision: 'no-such-rev',
      });

      expect(res.status).toBe(500);
    });
  });

  describe('/git-file-history', () => {
    it('返回截止到指定版本的文件历史', async () => {
      const res = await call('git-file-history', {
        directory: repoDir,
        path: 'modify.txt',
        revision: headHash,
        limit: 10,
      });

      expect(res.status).toBe(200);
      expect((res.data as Array<{ hash: string }>).map(c => c.hash)).toEqual([headHash, parentHash]);
    });
  });

  describe('/git-file-patch', () => {
    it('返回可直接应用的 patch 文本', async () => {
      const res = await call('git-file-patch', {
        directory: repoDir,
        path: 'modify.txt',
        from: parentHash,
        to: headHash,
      });

      expect(res.status).toBe(200);
      expect((res.data as { patch: string }).patch).toContain('+new line');
    });
  });

  describe('/git-file-checkout', () => {
    it('用指定版本覆盖工作区文件', async () => {
      const res = await call('git-file-checkout', {
        directory: repoDir,
        path: 'modify.txt',
        revision: parentHash,
      });

      expect(res.status).toBe(200);
      expect(readFileSync(join(repoDir, 'modify.txt'), 'utf8')).toBe('old\n');
    });
  });

  describe('/git-file-revert', () => {
    it('修改文件回滚到父版本', async () => {
      const res = await call('git-file-revert', {
        directory: repoDir,
        path: 'modify.txt',
        hash: headHash,
      });

      expect(res.status).toBe(200);
      expect(readFileSync(join(repoDir, 'modify.txt'), 'utf8')).toBe('old\n');
    });

    it('新增文件回滚时删除', async () => {
      const res = await call('git-file-revert', {
        directory: repoDir,
        path: 'added.txt',
        hash: headHash,
      });

      expect(res.status).toBe(200);
      expect(() => readFileSync(join(repoDir, 'added.txt'), 'utf8')).toThrow();
      // 回滚只改工作区/暂存区，不回写提交历史：删除会以已暂存状态出现
      expect(await git(['status', '--porcelain'])).toContain('added.txt');
    });

    it('重命名文件回滚时还原旧路径', async () => {
      const res = await call('git-file-revert', {
        directory: repoDir,
        path: 'renamed.txt',
        oldPath: 'rename.txt',
        hash: headHash,
      });

      expect(res.status).toBe(200);
      expect(readFileSync(join(repoDir, 'rename.txt'), 'utf8')).toBe('same\n');
      expect(() => readFileSync(join(repoDir, 'renamed.txt'), 'utf8')).toThrow();
    });
  });

  describe('/git-file-apply', () => {
    it('把提交对文件的改动应用到工作区', async () => {
      // 先回到父版本，模拟当前工作区没有该改动
      await git(['checkout', parentHash, '--', 'modify.txt']);

      const res = await call('git-file-apply', {
        directory: repoDir,
        path: 'modify.txt',
        hash: headHash,
      });

      expect(res.status).toBe(200);
      expect(readFileSync(join(repoDir, 'modify.txt'), 'utf8')).toBe('old\nnew line\n');
    });
  });
});
