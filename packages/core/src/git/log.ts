import { gitExec } from './executor.js';
import { GitError } from './types.js';
import type { GitCommandOptions, Commit, CommitDetail, BlameLine, LogOptions } from './types.js';
import { getCommitDiff } from './diff.js';
import { assertSafeRevision } from './file-ops.js';

/**
 * 解析提交信息
 * @param raw - 原始提交数据
 * @returns 提交对象
 */
function parseCommit(raw: string): Commit | null {
  const lines = raw.split('\n');
  if (lines.length < 4) return null;

  const hash = lines[0];
  const shortHash = hash.substring(0, 7);
  const message = lines[1];
  const authorName = lines[2];
  const authorEmail = lines[3].replace(/[<>]/g, '');
  const date = lines[4] || '';
  const commitDate = lines[5] || '';
  const parents = lines[6] ? lines[6].split(' ').filter(Boolean) : [];

  return {
    hash,
    shortHash,
    message,
    authorName,
    authorEmail,
    date,
    commitDate,
    parents,
  };
}

/** POSIX 扩展正则（ERE）中必须转义才能按原文匹配的字符 */
const ERE_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/** ISO 8601 日期时间（面板日期区间过滤的输入形式，如 2026-12-27T00:00:00.000Z） */
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** 完整提交哈希（兼容 SHA-1 的 40 位与 SHA-256 的 64 位） */
const FULL_HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * 把字面量文本转义为 POSIX 扩展正则，使其按原文匹配
 * @param text 字面量文本
 * @returns 转义后的正则
 */
export function escapeLogPattern(text: string): string {
  return text.replace(ERE_SPECIAL, '\\$&');
}

/**
 * 把 ISO 8601 日期时间转成 git 日期解析器稳定识别的格式（统一 UTC）
 * 兼容最低 Git 2.20：旧版 approxidate 对带 Z 后缀的 ISO 串支持不稳定，
 * 统一输出 git 自己的 `YYYY-MM-DD HH:MM:SS +0000` 形式
 * @param value 日期时间字符串
 * @returns git 可识别的日期串；不是 ISO 8601 或无法解析时原样返回
 */
export function toGitDate(value: string): string {
  if (!ISO_8601.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} +0000`;
}

/**
 * 校验分页数值：必须是非负整数（NaN、负数、小数拼出的参数 git 无法理解）
 * @param name 参数名（用于错误文案）
 * @param value 参数值
 * @throws Error 数值非法时抛出
 */
function assertCount(name: 'maxCount' | 'skip', value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`日志参数 ${name} 不合法: ${String(value)}（必须是非负整数）`);
  }
}

/**
 * 校验作为过滤值传给 git 的文本：必须是字符串且不含 NUL / 换行
 * （`--grep` 的换行会被 git 解释为跨行匹配模式，等价于改变用户输入的语义）
 * @param name 参数名（用于错误文案）
 * @param value 参数值
 * @returns 去掉首尾空白后的文本
 * @throws Error 类型或内容非法时抛出
 */
function assertFilterText(name: string, value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`日志参数 ${name} 不合法: 必须是字符串`);
  }
  if (/[\0\r\n]/.test(value)) {
    throw new Error(`日志参数 ${name} 不合法: 不能包含换行符`);
  }
  return value;
}

/**
 * 拼装 git log / git rev-list 共用的提交范围参数（排序、过滤、分页、修订与路径）
 * 所有选项排在 `--` 之前、路径排在 `--` 之后，否则分支名会被当成路径
 * @param options 日志选项
 * @returns 不含子命令名的参数数组
 * @throws Error 参数非法（排序方式、匹配模式、分页数值、过滤文本）时抛出
 */
export function buildLogArgs(options: LogOptions = {}): string[] {
  const args: string[] = [];

  const order = options.order ?? 'date';
  if (order !== 'date' && order !== 'topo') {
    throw new Error(`日志参数 order 不合法: ${String(order)}`);
  }
  if (order === 'topo') args.push('--topo-order');
  if (options.firstParent === true) args.push('--first-parent');
  if (options.noMerges === true) args.push('--no-merges');

  // maxCount 为 0 沿用「不限制条数」的既有语义
  if (options.maxCount !== undefined) {
    assertCount('maxCount', options.maxCount);
    if (options.maxCount > 0) args.push(`--max-count=${options.maxCount}`);
  }
  if (options.skip !== undefined && options.skip !== 0) {
    assertCount('skip', options.skip);
    args.push(`--skip=${options.skip}`);
  }
  if (options.since) {
    args.push(`--since=${toGitDate(assertFilterText('since', options.since))}`);
  }
  if (options.until) {
    args.push(`--until=${toGitDate(assertFilterText('until', options.until))}`);
  }

  const grepMode = options.grepMode ?? 'literal';
  if (grepMode !== 'literal' && grepMode !== 'regex') {
    throw new Error(`日志参数 grepMode 不合法: ${String(grepMode)}`);
  }
  const grep = options.grep ? assertFilterText('grep', options.grep) : '';
  const author = options.author ? assertFilterText('author', options.author) : '';
  if (grep || author) {
    // git 的正则开关对 --grep 与 --author 同时生效：统一按扩展正则（-E）下发，
    // 字面量与作者姓名都经 escapeLogPattern 转义，避免用户输入里的元字符被解释
    args.push('--extended-regexp');
    if (options.grepIgnoreCase === true) args.push('--regexp-ignore-case');
    if (grep) args.push(`--grep=${grepMode === 'regex' ? grep : escapeLogPattern(grep)}`);
    // 作者按「姓名 <」锚定头部行起点，排除同名前缀的其它作者；邮箱不参与匹配
    if (author) args.push(`--author=^${escapeLogPattern(author)} <`);
  }

  // 分支必须在 `--` 之前 push：`--` 之后的参数一律按路径处理
  if (options.branch) {
    args.push(options.branch);
  }
  // 路径过滤放在 `--` 之后，作为 pathspec：
  // - 字符串：单路径，行为保持不变（空串沿用既有 falsy 语义跳过）
  // - 数组：多个 pathspec 为并集语义（命中任一路径的提交均返回），
  //   过滤空串后无剩余（含空数组）则跳过，等价于不按路径过滤
  if (typeof options.path === 'string') {
    if (options.path) {
      args.push('--', options.path);
    }
  } else if (Array.isArray(options.path)) {
    const paths = options.path.filter((p) => p !== '');
    if (paths.length > 0) {
      args.push('--', ...paths);
    }
  }

  return args;
}

/**
 * 获取提交日志
 * @param options - 日志选项
 *   - path: 路径过滤，仅返回触碰该路径的提交（作为 `--` 之后的 pathspec 传给 git）。
 *     支持字符串（单路径）与字符串数组（多选路径）；数组形式为**并集**语义，
 *     即命中任一路径的提交都会返回（等价 `git log -- a b`）；过滤空串后无剩余
 *     或传入空数组时跳过路径过滤
 *   - branch: 分支过滤，作为 revision 排在 `--` 之前；若放在 `--` 之后，
 *     git 会把分支名当路径解释，导致 branch+path 组合结果错误
 *   - order / firstParent / noMerges: 排序与图选项（见 buildLogArgs）
 *   - grep / author / since / until: 服务端过滤（见 buildLogArgs）
 * @param gitOptions - Git 命令选项
 * @returns 提交列表
 */
export async function getLog(
  options: LogOptions = {},
  gitOptions: GitCommandOptions
): Promise<Commit[]> {
  const format = '%H%n%s%n%an%n%ae%n%ai%n%cI%n%P';
  // 使用数组构建参数：gitExec 数组形式保留参数边界、不经 shell，
  // 含空格的路径不会被按空白拆碎
  const args: string[] = ['log', `--format=${format}`, ...buildLogArgs(options)];

  const result = await gitExec(args, gitOptions);

  // 非零退出码不能静默当作「没有提交」：分支名写错、历史为空等情况必须区分，
  // 否则界面会显示空白列表而用户无从判断原因
  if (result.exitCode !== 0) {
    throw new GitError(`Git 命令执行失败: ${args.join(' ')}\n${result.stderr}`, result);
  }

  if (!result.stdout) {
    return [];
  }

  const commits: Commit[] = [];
  const lines = result.stdout.split('\n');

  // 每 7 行为一条提交: hash, subject, author, email, authorDate, commitDate, parents
  // 注意: root 提交 %P 为空，尾部空行被 trimEnd 消耗后末块只有 5 行，
  // 故按步长推进循环，块完整性交由 parseCommit 校验（不足 4 行返回 null）
  const COMMIT_FIELDS = 7;
  for (let i = 0; i < lines.length; i += COMMIT_FIELDS) {
    const block = lines.slice(i, i + COMMIT_FIELDS).join('\n');
    const commit = parseCommit(block.trim());
    if (commit) {
      commits.push(commit);
    }
  }

  return commits;
}

/**
 * 获取文件的提交历史
 * @param path - 文件路径
 * @param maxCount - 最大返回数量
 * @param options - Git 命令选项
 * @returns 提交列表
 */
export async function getFileHistory(
  path: string,
  maxCount: number = 50,
  options: GitCommandOptions
): Promise<Commit[]> {
  return getLog({ path, maxCount }, options);
}

/**
 * 获取文件截止到指定版本的提交历史
 *
 * 与 getFileHistory 的区别是把 `revision` 作为 log 的起点，
 * 用于文件列表右键「此处为止的历史」。
 *
 * @param path - 文件路径
 * @param revision - 历史截止版本（提交/分支/标签）
 * @param maxCount - 最大返回数量
 * @param options - Git 命令选项
 * @returns 提交列表
 */
export async function getFileHistoryUpTo(
  path: string,
  revision: string,
  maxCount: number = 50,
  options: GitCommandOptions
): Promise<Commit[]> {
  return getLog({ path, branch: revision, maxCount }, options);
}

/**
 * 统计满足过滤条件的提交总数（不受 maxCount / skip 影响）
 * 与 getLog 共用 buildLogArgs，保证「全历史搜索结果 · N 条」与列表口径一致
 * @param options 日志选项（maxCount / skip 被忽略）
 * @param gitOptions Git 命令选项
 * @returns 提交总数
 * @throws GitError git 执行失败（如空仓库没有 HEAD）时抛出
 */
export async function countLog(
  options: LogOptions = {},
  gitOptions: GitCommandOptions
): Promise<number> {
  // rev-list 必须显式给出起点：不带分支时沿用 git log 的默认 HEAD
  const args: string[] = [
    'rev-list',
    '--count',
    ...buildLogArgs({ ...options, maxCount: undefined, skip: undefined, branch: options.branch || 'HEAD' }),
  ];
  const result = await gitExec(args, gitOptions);

  if (result.exitCode !== 0) {
    throw new GitError(`Git 命令执行失败: ${args.join(' ')}\n${result.stderr}`, result);
  }
  const count = Number.parseInt(result.stdout.trim(), 10);
  return Number.isFinite(count) && count >= 0 ? count : 0;
}

/**
 * 把引用解析为完整提交哈希（分支 / 标签 / 哈希前缀 / HEAD~n）
 * `^{commit}` 把附注标签剥离到提交，并要求对象确实是提交；
 * `--verify --quiet` 让无法解析（不存在或前缀有歧义）时静默退出 1
 * @param revision 引用
 * @param gitOptions Git 命令选项
 * @returns 完整提交哈希；无法解析返回 null
 * @throws Error 引用不合法（以选项前缀开头、含空白等）时抛出
 */
export async function resolveRevision(
  revision: string,
  gitOptions: GitCommandOptions
): Promise<string | null> {
  assertSafeRevision(revision);
  const result = await gitExec(
    ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`],
    gitOptions
  );
  if (result.exitCode !== 0) return null;
  const hash = result.stdout.trim();
  return FULL_HASH.test(hash) ? hash : null;
}

/**
 * 获取提交详情（包含差异）
 * @param hash - 提交哈希
 * @param options - Git 命令选项
 * @returns 提交详情
 */
export async function showCommit(
  hash: string,
  options: GitCommandOptions,
  ignoreWhitespace = false
): Promise<CommitDetail | null> {
  // 获取提交基本信息（-s 不输出补丁与 --stat：差异改由 getCommitDiff 一次计算，避免重复统计）
  const format = '%H%n%s%n%an%n%ae%n%ai%n%cI%n%P';
  const result = await gitExec(['show', '-s', `--format=${format}`, hash], options);

  if (!result.stdout) {
    return null;
  }

  const lines = result.stdout.split('\n');
  // 根提交 %P 为空且 exec 会去掉末尾换行，此时只有 6 行
  if (lines.length < 6) return null;

  const commit: Commit = {
    hash: lines[0],
    shortHash: lines[0].substring(0, 7),
    message: lines[1],
    authorName: lines[2],
    authorEmail: lines[3].replace(/[<>]/g, ''),
    date: lines[4],
    commitDate: lines[5] || undefined,
    parents: lines[6] ? lines[6].split(' ').filter(Boolean) : [],
  };

  // 获取提交差异
  const diffs = await getCommitDiff(commit.parents[0] || '', hash, options, ignoreWhitespace);

  return {
    ...commit,
    diffs,
  };
}

/**
 * 文件追溯（blame）
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns Blame 行信息列表
 */
export async function getBlame(
  path: string,
  options: GitCommandOptions
): Promise<BlameLine[]> {
  // `git blame` 不支持 --format，且 --porcelain 的元信息是多行块：
  // 用 --line-porcelain 让每一行都带完整头信息，逐块解析
  // 数组传参：路径含空格时不会被拆成多个参数
  const result = await gitExec(['blame', '--line-porcelain', '--', path], options);

  if (result.exitCode !== 0 || !result.stdout) {
    return [];
  }

  const lines: BlameLine[] = [];
  let current: BlameLine | null = null;

  for (const raw of result.stdout.split('\n')) {
    // 头部形如 `<sha> <原始行号> <当前行号> [<重复行数>]`
    const header = /^([0-9a-f]{40,64}) (\d+) (\d+)(?: \d+)?$/.exec(raw);
    if (header) {
      current = {
        hash: header[1]!,
        authorName: '',
        authorEmail: '',
        date: '',
        message: '',
        originalLine: Number(header[2]),
        currentLine: Number(header[3]),
        content: '',
      };
      continue;
    }

    if (!current) continue;

    // 内容行以制表符开头，出现即表示当前行解析完成
    if (raw.startsWith('\t')) {
      current.content = raw.slice(1);
      lines.push(current);
      current = null;
      continue;
    }

    if (raw.startsWith('author ')) {
      current.authorName = raw.slice('author '.length);
    } else if (raw.startsWith('author-mail ')) {
      current.authorEmail = raw.slice('author-mail '.length).replace(/[<>]/g, '');
    } else if (raw.startsWith('author-time ')) {
      const seconds = Number(raw.slice('author-time '.length));
      current.date = Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : '';
    } else if (raw.startsWith('summary ')) {
      current.message = raw.slice('summary '.length);
    }
  }

  return lines;
}

/**
 * 获取两个提交之间的提交列表
 * @param from - 起始提交
 * @param to - 结束提交
 * @param options - Git 命令选项
 * @returns 提交列表
 */
export async function getCommitRange(
  from: string,
  to: string,
  options: GitCommandOptions
): Promise<Commit[]> {
  const format = '%H%n%s%n%an%n%ae%n%ai%n%cI%n%P';
  const result = await gitExec(['log', `--format=${format}`, `${from}..${to}`], options);

  if (!result.stdout) {
    return [];
  }

  const commits: Commit[] = [];
  const lines = result.stdout.split('\n');

  const COMMIT_FIELDS = 7;
  for (let i = 0; i + COMMIT_FIELDS - 1 < lines.length; i += COMMIT_FIELDS) {
    const block = lines.slice(i, i + COMMIT_FIELDS).join('\n');
    const commit = parseCommit(block.trim());
    if (commit) {
      commits.push(commit);
    }
  }

  return commits;
}

/**
 * 获取当前分支的图表日志
 * @param maxCount - 最大返回数量
 * @param options - Git 命令选项
 * @returns 图表日志字符串
 */
export async function getGraphLog(
  maxCount: number = 20,
  options: GitCommandOptions
): Promise<string> {
  const result = await gitExec(
    `log --graph --oneline --decorate -n ${maxCount}`,
    options
  );
  return result.stdout;
}
