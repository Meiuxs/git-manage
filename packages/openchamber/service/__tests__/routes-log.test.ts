/**
 * service 路由测试：提交日志查询
 * 覆盖 /git-log 的日志选项与全历史搜索参数透传、非法参数 400、分页夹取，
 * /git-log-count 计数与 /git-resolve-revision 引用解析（均为只读路由，共用一个仓库）
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
const TOKEN = 'test-token';

let repoDir = '';

type CommitRow = { hash: string; message: string; authorName: string; date: string; parents: string[] };
type Result = { status: number; text: string; data: unknown };

async function git(args: string[], env: Record<string, string> = {}): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir, env: { ...process.env, ...env } });
  return stdout.trim();
}

async function commit(message: string, iso: string, author = 'Alice'): Promise<void> {
  writeFileSync(join(repoDir, `${message.replace(/\W+/g, '-')}.txt`), `${message}\n`);
  await git(['add', '-A']);
  const date = `${iso.replace('T', ' ')} +0800`;
  await git(['commit', '-qm', message], {
    GIT_AUTHOR_NAME: author,
    GIT_AUTHOR_EMAIL: 'alice@example.com',
    GIT_COMMITTER_NAME: author,
    GIT_COMMITTER_EMAIL: 'alice@example.com',
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
}

async function call(path: string, body: Record<string, unknown> = {}): Promise<Result> {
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
  return { status: res.status, text, data };
}

const log = async (body: Record<string, unknown>) =>
  (await call('git-log', { directory: repoDir, limit: 50, ...body })).data as CommitRow[];
const messages = async (body: Record<string, unknown>) => (await log(body)).map(c => c.message);

beforeAll(async () => {
  repoDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'gm-svc-log-')));
  await git(['init', '-q'], { GIT_CONFIG_GLOBAL: '' });
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await git(['config', 'user.name', 'Alice']);
  await git(['config', 'user.email', 'alice@example.com']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['config', 'core.autocrlf', 'false']);
  await commit('feat: add alpha', '2026-01-01T10:00:00');
  await commit('fix: alpha bug (v2)', '2026-02-01T10:00:00');
  await git(['checkout', '-qb', 'feat']);
  await commit('docs: on branch feat', '2026-03-01T10:00:00');
  await git(['checkout', '-q', 'main']);
  await commit('chore: main work', '2026-04-01T10:00:00');
  // 合并提交同样固定日期（否则取当前时间，落在 since 之后让区间断言失真）
  await git(['merge', '-q', '--no-ff', 'feat', '-m', 'merge feat'], {
    GIT_AUTHOR_DATE: '2026-05-01 10:00:00 +0800',
    GIT_COMMITTER_DATE: '2026-05-01 10:00:00 +0800',
  });
  await git(['tag', 'v1']);
  await commit('docs: by alice smith', '2026-06-01T10:00:00', 'Alice Smith');
}, 60_000);

afterAll(() => {
  rmSync(repoDir, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
  vi.resetModules();
});

describe('/git-log：日志选项透传', () => {
  it('默认返回当前分支全部提交（含合并提交）', async () => {
    const list = await messages({});
    expect(list).toEqual([
      'docs: by alice smith',
      'merge feat',
      'chore: main work',
      'docs: on branch feat',
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
  });

  it('noMerges 隐藏合并提交', async () => {
    const list = await messages({ noMerges: true });
    expect(list).toHaveLength(5);
    expect(list).not.toContain('merge feat');
  });

  it('firstParent 只沿第一父链', async () => {
    expect(await messages({ firstParent: true })).toEqual([
      'docs: by alice smith',
      'merge feat',
      'chore: main work',
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
  });

  it('order=topo 按拓扑顺序输出', async () => {
    expect(await messages({ order: 'topo' })).toEqual([
      'docs: by alice smith',
      'merge feat',
      'docs: on branch feat',
      'chore: main work',
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
  });

  it('日志选项与分页、分支可以叠加', async () => {
    expect(await messages({ firstParent: true, skip: 1, limit: 2 })).toEqual([
      'merge feat',
      'chore: main work',
    ]);
    expect(await messages({ branch: 'feat', noMerges: true })).toEqual([
      'docs: on branch feat',
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
  });
});

describe('/git-log：全历史搜索参数', () => {
  it('grep 字面量：含正则元字符的搜索词按原文命中', async () => {
    expect(await messages({ grep: 'alpha bug (v2)' })).toEqual(['fix: alpha bug (v2)']);
    expect(await messages({ grep: 'add.alpha' })).toEqual([]);
  });

  it('grep 正则模式与忽略大小写', async () => {
    expect(await messages({ grep: '^(feat|fix):', grepMode: 'regex' })).toEqual([
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
    expect(await messages({ grep: 'ALPHA', grepIgnoreCase: true })).toHaveLength(2);
    expect(await messages({ grep: 'ALPHA' })).toEqual([]);
  });

  it('author 按作者姓名精确过滤', async () => {
    expect(await messages({ author: 'Alice' })).toHaveLength(5);
    expect(await messages({ author: 'Alice Smith' })).toEqual(['docs: by alice smith']);
  });

  it('since / until 接受 ISO 日期并按提交时间过滤', async () => {
    expect(await messages({ since: '2026-05-15T00:00:00.000Z' })).toEqual(['docs: by alice smith']);
    expect(await messages({ until: '2026-01-15T00:00:00.000Z' })).toEqual(['feat: add alpha']);
    // 空串等价于不过滤
    expect(await messages({ since: '', until: '' })).toHaveLength(6);
  });

  it('grep + author + 分页组合', async () => {
    expect(await messages({ grep: 'alpha', grepIgnoreCase: true, skip: 1, limit: 1 }))
      .toEqual(['feat: add alpha']);
  });
});

describe('/git-log：参数校验', () => {
  it('排序方式与匹配模式只接受约定枚举值', async () => {
    expect((await call('git-log', { directory: repoDir, order: 'random' })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, grep: 'x', grepMode: 'glob' })).status).toBe(400);
  });

  it('开关项必须是布尔值', async () => {
    expect((await call('git-log', { directory: repoDir, firstParent: 'yes' })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, noMerges: 1 })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, grep: 'x', grepIgnoreCase: 'true' })).status).toBe(400);
  });

  it('搜索文本必须是字符串、不得含换行且长度受限', async () => {
    expect((await call('git-log', { directory: repoDir, grep: 'a\nb' })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, grep: 42 })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, grep: 'x'.repeat(600) })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, author: ['a'] })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, since: 'x\ry' })).status).toBe(400);
  });

  it('分页数值非法返回 400，limit 夹取到 [1, 上限]', async () => {
    expect((await call('git-log', { directory: repoDir, limit: -1 })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, skip: 1.5 })).status).toBe(400);
    expect((await call('git-log', { directory: repoDir, skip: '2' })).status).toBe(400);
    // limit=0 不再被当成「不限制」，至少返回 1 条
    expect(await log({ limit: 0 })).toHaveLength(1);
    // 超过上限的 limit 被夹取后仍能正常返回（本仓库仅 6 条）
    expect(await log({ limit: 10_000_000 })).toHaveLength(6);
  });

  it('分支名不安全时仍由引用校验拦截', async () => {
    expect((await call('git-log', { directory: repoDir, branch: '--output=x' })).status).toBe(400);
  });
});

describe('/git-log-count', () => {
  it('返回满足条件的提交总数，与 /git-log 口径一致且不受分页影响', async () => {
    expect((await call('git-log-count', { directory: repoDir })).data).toEqual({ count: 6 });
    expect((await call('git-log-count', { directory: repoDir, noMerges: true })).data).toEqual({ count: 5 });
    expect(
      (await call('git-log-count', { directory: repoDir, grep: 'alpha', grepIgnoreCase: true, limit: 1, skip: 5 })).data,
    ).toEqual({ count: 2 });
    expect((await call('git-log-count', { directory: repoDir, branch: 'feat' })).data).toEqual({ count: 3 });
    // 2026-03-15 之后：chore(04-01)、merge(05-01)、alice smith(06-01) 共 3 条
    expect(
      (await call('git-log-count', { directory: repoDir, since: '2026-03-15T00:00:00Z' })).data,
    ).toEqual({ count: 3 });
  });

  it('非法查询参数返回 400', async () => {
    expect((await call('git-log-count', { directory: repoDir, order: 'x' })).status).toBe(400);
    expect((await call('git-log-count', { directory: repoDir, firstParent: 'true' })).status).toBe(400);
    expect((await call('git-log-count', { directory: repoDir, branch: '-p' })).status).toBe(400);
  });
});

describe('/git-resolve-revision', () => {
  it('把分支 / 标签 / 哈希前缀解析为完整提交哈希', async () => {
    const head = await git(['rev-parse', 'HEAD']);
    const res = async (revision: string) =>
      (await call('git-resolve-revision', { directory: repoDir, revision })).data;
    expect(await res('HEAD')).toEqual({ hash: head });
    expect(await res('main')).toEqual({ hash: head });
    expect(await res('v1')).toEqual({ hash: (await git(['rev-parse', 'v1^{commit}'])) });
    expect(await res(head.slice(0, 8))).toEqual({ hash: head });
  });

  it('无法解析的引用返回 hash:null 而不是错误', async () => {
    const result = await call('git-resolve-revision', { directory: repoDir, revision: 'no-such-thing' });
    expect(result.status).toBe(200);
    expect(result.data).toEqual({ hash: null });
  });

  it('空引用、不安全引用与缺失目录返回 400', async () => {
    expect((await call('git-resolve-revision', { directory: repoDir, revision: '  ' })).status).toBe(400);
    expect((await call('git-resolve-revision', { directory: repoDir, revision: '--help' })).status).toBe(400);
    expect((await call('git-resolve-revision', { directory: repoDir, revision: 'a b' })).status).toBe(400);
    expect((await call('git-resolve-revision', { revision: 'main' })).status).toBe(400);
  });
});
