/**
 * 提交日志选项与全历史查询单元/集成测试
 * 覆盖：buildLogArgs 参数拼装（排序 / first-parent / no-merges / grep / author / since / until / 分页 / 路径）、
 * 非法值拒绝、ISO 日期归一化，以及真实 git 仓库下 getLog / countLog / resolveRevision 的端到端行为
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildLogArgs,
  countLog,
  escapeLogPattern,
  getLog,
  resolveRevision,
  toGitDate,
} from '../index.js';

/** 同步执行 git，失败直接抛出，便于夹具快速失败 */
function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** 每次提交写入独立文件（自增序号），避免两条分支改同一文件导致合并冲突 */
let fileSeq = 0;

/** 按指定时间提交（夹具用；可指定作者姓名以构造同名前缀场景） */
function commitAt(repo: string, iso: string, message: string, authorName = 'Alice'): void {
  fileSeq += 1;
  writeFileSync(join(repo, `f${fileSeq}.txt`), `${message}\n`, 'utf8');
  git(['add', '-A'], repo);
  // 使用 git 内部日期格式（空格分隔 + 数值时区），不依赖 ISO 解析器对 T 分隔符的处理
  const date = `${iso.replace('T', ' ')} +0800`;
  execFileSync(
    'git',
    ['commit', '-qm', message],
    {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: authorName,
        GIT_AUTHOR_EMAIL: 'alice@example.com',
        GIT_COMMITTER_NAME: authorName,
        GIT_COMMITTER_EMAIL: 'alice@example.com',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    },
  );
}

describe('buildLogArgs：参数拼装', () => {
  it('默认选项不产生任何排序/过滤参数', () => {
    expect(buildLogArgs({})).toEqual([]);
    expect(buildLogArgs({ order: 'date', firstParent: false, noMerges: false })).toEqual([]);
  });

  it('拓扑顺序、仅第一父、隐藏合并分别对应三个 git 开关且可叠加', () => {
    expect(buildLogArgs({ order: 'topo' })).toEqual(['--topo-order']);
    expect(buildLogArgs({ firstParent: true })).toEqual(['--first-parent']);
    expect(buildLogArgs({ noMerges: true })).toEqual(['--no-merges']);
    expect(buildLogArgs({ order: 'topo', firstParent: true, noMerges: true }))
      .toEqual(['--topo-order', '--first-parent', '--no-merges']);
  });

  it('分页参数：maxCount / skip 为非负整数时拼出 --max-count / --skip', () => {
    expect(buildLogArgs({ maxCount: 51, skip: 50 })).toEqual(['--max-count=51', '--skip=50']);
    // 0 沿用既有语义：maxCount=0 表示不限制、skip=0 等价于不跳过
    expect(buildLogArgs({ maxCount: 0, skip: 0 })).toEqual([]);
  });

  it('分页参数非法（负数 / 小数 / NaN）时抛错而不是拼出 git 无法理解的参数', () => {
    expect(() => buildLogArgs({ maxCount: -1 })).toThrow(/maxCount/);
    expect(() => buildLogArgs({ maxCount: 1.5 })).toThrow(/maxCount/);
    expect(() => buildLogArgs({ maxCount: Number.NaN })).toThrow(/maxCount/);
    expect(() => buildLogArgs({ skip: -5 })).toThrow(/skip/);
    expect(() => buildLogArgs({ skip: 0.5 })).toThrow(/skip/);
  });

  it('排序方式与匹配模式只接受约定枚举值', () => {
    expect(() => buildLogArgs({ order: 'weird' as never })).toThrow(/order/);
    expect(() => buildLogArgs({ grepMode: 'basic' as never, grep: 'x' })).toThrow(/grepMode/);
  });

  it('字面量 grep 转义正则元字符并统一下发扩展正则开关', () => {
    expect(buildLogArgs({ grep: 'fix(a.b) [v2] *+$' })).toEqual([
      '--extended-regexp',
      '--grep=fix\\(a\\.b\\) \\[v2\\] \\*\\+\\$',
    ]);
  });

  it('正则模式原样下发用户表达式，忽略大小写时追加 --regexp-ignore-case', () => {
    expect(buildLogArgs({ grep: 'feat(:| )', grepMode: 'regex' })).toEqual([
      '--extended-regexp',
      '--grep=feat(:| )',
    ]);
    expect(buildLogArgs({ grep: 'FEAT', grepIgnoreCase: true })).toEqual([
      '--extended-regexp',
      '--regexp-ignore-case',
      '--grep=FEAT',
    ]);
  });

  it('作者按「姓名 <」锚定并转义，避免同名前缀误命中', () => {
    expect(buildLogArgs({ author: 'Alice (Work)' })).toEqual([
      '--extended-regexp',
      '--author=^Alice \\(Work\\) <',
    ]);
  });

  it('过滤文本含换行或不是字符串时抛错', () => {
    expect(() => buildLogArgs({ grep: 'a\nb' })).toThrow(/grep/);
    expect(() => buildLogArgs({ grep: 'a\rb' })).toThrow(/grep/);
    expect(() => buildLogArgs({ grep: 42 as unknown as string })).toThrow(/grep/);
    expect(() => buildLogArgs({ author: 'x\ny' })).toThrow(/author/);
    expect(() => buildLogArgs({ since: 'x\ny' })).toThrow(/since/);
  });

  it('ISO 日期区间归一化为 git 稳定识别的 UTC 格式', () => {
    expect(buildLogArgs({ since: '2026-12-27T00:00:00.000Z', until: '2026-12-28T15:59:59.999+08:00' }))
      .toEqual(['--since=2026-12-27 00:00:00 +0000', '--until=2026-12-28 07:59:59 +0000']);
    // 非 ISO 串原样透传，交给 git 的日期解析器
    expect(buildLogArgs({ since: '2 weeks ago' })).toEqual(['--since=2 weeks ago']);
  });

  it('分支排在路径分隔符之前，路径排在之后', () => {
    expect(buildLogArgs({ branch: 'dev', path: ['src', 'docs'] }))
      .toEqual(['dev', '--', 'src', 'docs']);
    expect(buildLogArgs({ noMerges: true, grep: 'x', branch: 'main', path: 'a' }))
      .toEqual(['--no-merges', '--extended-regexp', '--grep=x', 'main', '--', 'a']);
  });
});

describe('toGitDate / escapeLogPattern', () => {
  it('ISO 8601 转 UTC 的 git 日期格式（带时区偏移时换算到 UTC）', () => {
    expect(toGitDate('2026-01-02T03:04:05Z')).toBe('2026-01-02 03:04:05 +0000');
    expect(toGitDate('2026-01-02T03:04:05.123Z')).toBe('2026-01-02 03:04:05 +0000');
    expect(toGitDate('2026-01-02T03:04:05+08:00')).toBe('2026-01-01 19:04:05 +0000');
    expect(toGitDate('2026-01-02T03:04:05+0800')).toBe('2026-01-01 19:04:05 +0000');
  });

  it('非 ISO 字符串与非法日期原样返回', () => {
    expect(toGitDate('yesterday')).toBe('yesterday');
    expect(toGitDate('2026-13-45T99:99:99Z')).toBe('2026-13-45T99:99:99Z');
  });

  it('转义全部 ERE 元字符，普通字符不变', () => {
    expect(escapeLogPattern('a.b*c')).toBe('a\\.b\\*c');
    expect(escapeLogPattern('^$()[]{}|?+\\')).toBe('\\^\\$\\(\\)\\[\\]\\{\\}\\|\\?\\+\\\\');
    expect(escapeLogPattern('fix: 登录失败')).toBe('fix: 登录失败');
  });
});

describe('真实仓库：getLog / countLog / resolveRevision', () => {
  let repo: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'git-manage-log-opt-'));
    git(['init', '-q'], repo);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], repo);
    git(['config', 'user.name', 'Alice'], repo);
    git(['config', 'user.email', 'alice@example.com'], repo);
    git(['config', 'commit.gpgsign', 'false'], repo);
    git(['config', 'core.autocrlf', 'false'], repo);
    commitAt(repo, '2026-01-01T10:00:00', 'feat: add alpha');
    commitAt(repo, '2026-02-01T10:00:00', 'fix: alpha bug (v2)');
    git(['checkout', '-qb', 'feat'], repo);
    commitAt(repo, '2026-03-01T10:00:00', 'docs: on branch feat');
    git(['checkout', '-q', 'main'], repo);
    commitAt(repo, '2026-04-01T10:00:00', 'chore: main work');
    git(['merge', '-q', '--no-ff', 'feat', '-m', 'merge feat'], repo);
    git(['tag', 'v1'], repo);
    git(['tag', '-a', 'v1a', '-m', 'annotated'], repo);
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  const messages = async (options: Parameters<typeof getLog>[0]) =>
    (await getLog(options, { cwd: repo })).map(c => c.message);

  it('默认顺序包含合并提交；--no-merges 隐藏合并提交', async () => {
    const all = await messages({});
    expect(all).toContain('merge feat');
    expect(await messages({ noMerges: true })).not.toContain('merge feat');
    expect(await messages({ noMerges: true })).toHaveLength(all.length - 1);
  });

  it('--first-parent 只沿第一父链，分支上的独有提交被排除', async () => {
    expect(await messages({ firstParent: true })).not.toContain('docs: on branch feat');
    expect(await messages({ firstParent: true })).toEqual([
      'merge feat',
      'chore: main work',
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
  });

  it('--topo-order 保证子提交先于父提交且不与并行线交错', async () => {
    expect(await messages({ order: 'topo' })).toEqual([
      'merge feat',
      'docs: on branch feat',
      'chore: main work',
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
  });

  it('分页与图选项叠加：skip + max-count 在过滤之后的序列上生效', async () => {
    expect(await messages({ firstParent: true, skip: 1, maxCount: 2 })).toEqual([
      'chore: main work',
      'fix: alpha bug (v2)',
    ]);
  });

  it('字面量 grep：含元字符的文本按原文命中，未转义的点号不会被当成通配', async () => {
    expect(await messages({ grep: 'alpha bug (v2)' })).toEqual(['fix: alpha bug (v2)']);
    expect(await messages({ grep: 'add.alpha' })).toEqual([]);
  });

  it('正则 grep 与忽略大小写', async () => {
    expect(await messages({ grep: '^(feat|fix):', grepMode: 'regex' })).toEqual([
      'fix: alpha bug (v2)',
      'feat: add alpha',
    ]);
    expect(await messages({ grep: 'ALPHA', grepIgnoreCase: true })).toHaveLength(2);
    expect(await messages({ grep: 'ALPHA' })).toEqual([]);
  });

  it('作者精确匹配：姓名是其它作者姓名前缀时不会互相误命中', async () => {
    // 再追加一位姓名以 Alice 为前缀的作者，验证「姓名 <」锚定的必要性
    commitAt(repo, '2026-06-01T10:00:00', 'docs: by alice smith', 'Alice Smith');
    expect(await messages({ author: 'Alice' })).toHaveLength(5);
    expect(await messages({ author: 'Alice Smith' })).toEqual(['docs: by alice smith']);
    expect(await messages({ author: 'Al' })).toEqual([]);
    expect(await messages({ author: 'Bob' })).toEqual([]);
  });

  it('since / until 按提交时间过滤并接受 ISO 输入', async () => {
    expect(await messages({ since: '2026-03-15T00:00:00Z' })).toEqual(['merge feat', 'chore: main work']);
    expect(await messages({ until: '2026-01-15T00:00:00Z' })).toEqual(['feat: add alpha']);
  });

  it('grep / since / 分页可以组合', async () => {
    expect(await messages({ grep: 'alpha', grepIgnoreCase: true, skip: 1, maxCount: 1 }))
      .toEqual(['feat: add alpha']);
  });

  it('countLog 统计过滤后的总数且不受 skip / maxCount 影响', async () => {
    expect(await countLog({}, { cwd: repo })).toBe(5);
    expect(await countLog({ noMerges: true }, { cwd: repo })).toBe(4);
    expect(await countLog({ grep: 'alpha', grepIgnoreCase: true, skip: 10, maxCount: 1 }, { cwd: repo })).toBe(2);
    expect(await countLog({ branch: 'feat' }, { cwd: repo })).toBe(3);
    expect(await countLog({ since: '2026-03-15T00:00:00Z' }, { cwd: repo })).toBe(2);
  });

  it('countLog 与 getLog 在同一条件下的条数一致', async () => {
    const options = { grep: 'alpha', grepIgnoreCase: true, order: 'topo' as const, noMerges: true };
    const commits = await getLog(options, { cwd: repo });
    expect(await countLog(options, { cwd: repo })).toBe(commits.length);
  });

  it('resolveRevision 解析分支 / 标签 / 附注标签 / 哈希前缀为完整哈希', async () => {
    const head = git(['rev-parse', 'HEAD'], repo);
    const cwd = { cwd: repo };
    expect(await resolveRevision('HEAD', cwd)).toBe(head);
    expect(await resolveRevision('main', cwd)).toBe(head);
    expect(await resolveRevision('v1', cwd)).toBe(head);
    expect(await resolveRevision('v1a', cwd)).toBe(head);
    expect(await resolveRevision(head.slice(0, 6), cwd)).toBe(head);
    expect(await resolveRevision('HEAD~1', cwd)).toBe(git(['rev-parse', 'HEAD~1'], repo));
  });

  it('resolveRevision 对不存在或有歧义的引用返回 null', async () => {
    const cwd = { cwd: repo };
    expect(await resolveRevision('no-such-ref', cwd)).toBeNull();
    // 单个十六进制字符在本夹具中必然对应多个对象，属于歧义前缀
    expect(await resolveRevision('0', cwd)).toBeNull();
    expect(await resolveRevision('zzzzzz', cwd)).toBeNull();
  });

  it('resolveRevision 拒绝不合法引用（选项前缀 / 含空白）', async () => {
    await expect(resolveRevision('--help', { cwd: repo })).rejects.toThrow(/不合法/);
    await expect(resolveRevision('a b', { cwd: repo })).rejects.toThrow(/不合法/);
    await expect(resolveRevision('', { cwd: repo })).rejects.toThrow();
  });

  it('getLog 对非法日志选项抛错且不会执行 git', async () => {
    await expect(getLog({ order: 'nope' as never }, { cwd: repo })).rejects.toThrow(/order/);
    await expect(getLog({ skip: -1 }, { cwd: repo })).rejects.toThrow(/skip/);
  });
});
