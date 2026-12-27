import { constants } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { gitExec } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import { getOperationState } from './conflict.js';
import { getFileDiff, getStagedFileDiff, parseNumstat } from './diff.js';
import { assertRepoRelativePath } from './file-ops.js';
import type {
  FileDiff,
  GitCommandOptions,
  FileStatus,
  WorkspaceDiffSection,
  WorkspaceFileEntry,
  WorkspaceStatus,
} from './types.js';

/** 未跟踪文件直接合成差异时的体积上限（1 MB） */
const UNTRACKED_PREVIEW_LIMIT = 1024 * 1024;

/**
 * 状态快照里计算 numstat 的已跟踪改动文件数上限
 *
 * 大改动工作区里 `git diff --numstat` 会遍历并统计每个改动文件（实测数千文件需数百毫秒），
 * 每次轮询重算成本过高。超过上限时状态接口只返回文件列表与状态，不返回增删行数，
 * 由面板在选中单个文件后按差异内容懒回填。
 */
export const MAX_NUMSTAT_FILES = 300;

/**
 * 解析 porcelain v1/v2 共用的单字符状态码
 * @param code - X（索引）或 Y（工作区）状态码
 * @returns 文件状态
 */
function statusFromCode(code: string): FileStatus {
  switch (code) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    case 'T':
      return 'modified';
    default:
      return 'modified';
  }
}

/**
 * 判断 XY 是否表示未合并冲突
 * @param x - 索引状态码
 * @param y - 工作区状态码
 * @returns 是否冲突
 */
function isConflict(x: string, y: string): boolean {
  return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
}

/**
 * 从 porcelain v2 条目中切出固定数量字段与剩余路径
 * @param text 去掉行类型前缀后的文本
 * @param fixedCount 固定字段数
 * @returns 固定字段数组（最后一项为剩余路径文本）；字段不足返回 null
 */
function splitFixedFields(text: string, fixedCount: number): string[] | null {
  const fields: string[] = [];
  let pos = 0;
  for (let i = 0; i < fixedCount; i += 1) {
    const space = text.indexOf(' ', pos);
    if (space < 0) return null;
    fields.push(text.slice(pos, space));
    pos = space + 1;
  }
  fields.push(text.slice(pos));
  return fields;
}

/**
 * 把 porcelain v2 的 `XY` 归入已暂存 / 未暂存 / 冲突列表
 * @param x 索引状态码
 * @param y 工作区状态码
 * @param path 新路径
 * @param oldPath 重命名/复制旧路径
 * @param parsed 写入目标
 */
function pushV2Entry(
  x: string,
  y: string,
  path: string,
  oldPath: string | undefined,
  parsed: Pick<ParsedV2Status, 'staged' | 'unstaged' | 'conflicted'>,
): void {
  if (!path) return;
  if (isConflict(x, y)) {
    parsed.conflicted.push(path);
    parsed.unstaged.push({ path, status: 'conflicted' });
    return;
  }
  if (x !== '.') parsed.staged.push({ path, oldPath, status: statusFromCode(x) });
  if (y !== '.') parsed.unstaged.push({ path, oldPath, status: statusFromCode(y) });
}

/** `git status --porcelain=v2 --branch -z -uall` 的解析结果 */
type ParsedV2Status = Pick<
  WorkspaceStatus,
  'currentBranch' | 'hasCommits' | 'upstream' | 'ahead' | 'behind' | 'staged' | 'unstaged' | 'conflicted'
>;

/**
 * 解析 `git status --porcelain=v2 --branch -z -uall` 输出
 *
 * 一条命令同时得到分支、HEAD、upstream、ahead/behind 与全部文件状态，
 * 替代原先分别 spawn symbolic-ref / rev-parse HEAD / rev-parse @{u} / status / rev-list 的做法。
 * @param output status 原始输出
 * @returns 解析结果
 */
function parseStatusV2(output: string): ParsedV2Status {
  const parsed: ParsedV2Status = {
    currentBranch: 'HEAD',
    hasCommits: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    conflicted: [],
  };
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token) continue;

    if (token.startsWith('# ')) {
      if (token.startsWith('# branch.oid ')) {
        parsed.hasCommits = token.slice('# branch.oid '.length) !== '(initial)';
      } else if (token.startsWith('# branch.head ')) {
        const head = token.slice('# branch.head '.length);
        parsed.currentBranch = head === '(detached)' ? 'HEAD' : head;
      } else if (token.startsWith('# branch.upstream ')) {
        parsed.upstream = token.slice('# branch.upstream '.length).trim() || null;
      } else if (token.startsWith('# branch.ab ')) {
        const match = /^\+(\d+) -(\d+)$/.exec(token.slice('# branch.ab '.length).trim());
        if (match) {
          parsed.ahead = Number(match[1]) || 0;
          parsed.behind = Number(match[2]) || 0;
        }
      }
      continue;
    }

    if (token.startsWith('? ')) {
      parsed.unstaged.push({ path: token.slice(2), status: 'untracked' });
      continue;
    }
    if (token.startsWith('! ')) continue;

    if (token.startsWith('1 ')) {
      const fields = splitFixedFields(token.slice(2), 7);
      if (!fields) continue;
      const [xy, , , , , , , path] = fields;
      pushV2Entry(xy![0]!, xy![1]!, path!, undefined, parsed);
      continue;
    }
    if (token.startsWith('2 ')) {
      const fields = splitFixedFields(token.slice(2), 8);
      if (!fields) continue;
      const [xy, , , , , , , , path] = fields;
      const next = tokens[i + 1] ?? undefined;
      i += 1;
      const old = xy![0] === 'R' || xy![0] === 'C' || xy![1] === 'R' || xy![1] === 'C' ? next : undefined;
      pushV2Entry(xy![0]!, xy![1]!, path!, old, parsed);
      continue;
    }
    if (token.startsWith('u ')) {
      const fields = splitFixedFields(token.slice(2), 9);
      if (!fields) continue;
      const [xy, , , , , , , , , path] = fields;
      pushV2Entry(xy![0]!, xy![1]!, path!, undefined, parsed);
    }
  }
  return parsed;
}

/**
 * 把 numstat 统计回填到对应侧条目
 * @param entries 文件条目
 * @param stats numstat 输出
 * @param skipUntracked 是否跳过未跟踪条目
 */
function applyNumstat(entries: WorkspaceFileEntry[], stats: string, skipUntracked: boolean): void {
  if (!stats) return;
  const map = new Map(parseNumstat(stats).map(s => [s.path, s]));
  for (const entry of entries) {
    if (skipUntracked && entry.status === 'untracked') continue;
    const stat = map.get(entry.path);
    if (stat) {
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
      entry.binary = stat.binary;
    }
  }
}

/**
 * 获取工作区状态快照（已暂存/未暂存列表、行数统计、分支与 upstream 信息）
 *
 * 性能口径：clean 仓库 3 次 git spawn（status v2 合并分支/上游/差距 + remote + 操作状态目录检查）；
 * 无已暂存改动时跳过 `diff --cached --numstat`，无已跟踪未暂存改动时跳过 `diff --numstat`；
 * 已跟踪改动文件超过 MAX_NUMSTAT_FILES 时暂不计算行数统计（由选中文件懒回填）。
 *
 * @param options - Git 命令选项
 * @returns 工作区状态
 */
export async function getWorkspaceStatus(options: GitCommandOptions): Promise<WorkspaceStatus> {
  const [statusResult, remotesResult, operation] = await Promise.all([
    gitExec(['status', '--porcelain=v2', '--branch', '-z', '-uall'], options),
    gitExec('remote', options),
    getOperationState(options),
  ]);

  let parsed: ParsedV2Status;
  if (statusResult.exitCode === 0) {
    parsed = parseStatusV2(statusResult.stdout);
  } else {
    parsed = {
      currentBranch: await resolveCurrentBranch(options),
      hasCommits: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      conflicted: [],
    };
  }

  const hasStaged = parsed.staged.length > 0;
  const hasUnstagedTracked = parsed.unstaged.some(entry => entry.status !== 'untracked');
  const trackedCount = parsed.staged.length
    + parsed.unstaged.filter(entry => entry.status !== 'untracked').length;
  const wantStats = trackedCount > 0 && trackedCount <= MAX_NUMSTAT_FILES;

  if (wantStats) {
    const [stagedStats, unstagedStats] = await Promise.all([
      hasStaged ? gitExec(['diff', '--cached', '--numstat', '-z'], options) : null,
      hasUnstagedTracked ? gitExec(['diff', '--numstat', '-z'], options) : null,
    ]);
    if (stagedStats?.stdout) applyNumstat(parsed.staged, stagedStats.stdout, false);
    if (unstagedStats?.stdout) applyNumstat(parsed.unstaged, unstagedStats.stdout, true);
  }

  return {
    ...parsed,
    remotes: remotesResult.stdout
      .split('\n')
      .map(r => r.trim())
      .filter(Boolean),
    operation,
  };
}

/**
 * 未跟踪文件合成「全新增」差异；超大、二进制或符号链接只返回标记
 *
 * 安全边界：
 * - 用 lstat 识别符号链接，不跟随读取链接目标（仓库内指向仓库外的链接可能泄露外部文件）；
 * - 读取前用 realpath 确认目标仍在仓库根目录内（防链接 / 目录替换越界）；
 * - 读取后按实际字节长度再次校验 UNTRACKED_PREVIEW_LIMIT，避免 stat 与 read 之间文件被替换。
 *
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件差异
 */
async function getUntrackedDiff(path: string, options: GitCommandOptions): Promise<FileDiff> {
  assertRepoRelativePath(path);
  const absolute = join(options.cwd, path);
  const linkInfo = await lstat(absolute);

  // 符号链接：不展开内容，只显示链接指向，避免读取仓库外文件
  if (linkInfo.isSymbolicLink()) {
    const target = await readlink(absolute).catch(() => '');
    return {
      path,
      status: 'untracked',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: `符号链接 → ${target}`, newLine: 1 }],
    };
  }
  // 非普通文件（目录、FIFO、设备等）不做内容预览
  if (!linkInfo.isFile()) {
    return { path, status: 'untracked', additions: 0, deletions: 0, lines: [], binary: true };
  }
  if (linkInfo.size > UNTRACKED_PREVIEW_LIMIT) {
    return { path, status: 'untracked', additions: 0, deletions: 0, lines: [], truncated: true };
  }

  // 读取前确认真实路径仍位于仓库根目录内（防止父级目录被替换成指向外部的链接）
  const [rootReal, fileReal] = await Promise.all([
    realpath(options.cwd),
    realpath(absolute),
  ]);
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const rootPrefix = `${normalize(rootReal).replace(/[\\/]+$/, '')}${sep}`;
  if (normalize(fileReal) !== normalize(rootReal) && !normalize(fileReal).startsWith(rootPrefix)) {
    throw new Error(`文件路径指向仓库外，已拒绝读取: ${path}`);
  }

  // O_NOFOLLOW（可用时）防止 realpath 与 open 之间被替换成符号链接
  const noFollow = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
  let handle;
  try {
    handle = await open(absolute, constants.O_RDONLY | noFollow);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') {
      return {
        path,
        status: 'untracked',
        additions: 1,
        deletions: 0,
        lines: [{ type: 'add', content: '符号链接（未展开）', newLine: 1 }],
      };
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > UNTRACKED_PREVIEW_LIMIT) {
      return { path, status: 'untracked', additions: 0, deletions: 0, lines: [], truncated: true };
    }
    const buffer = await handle.readFile();
    // 以实际读到的字节数为准，覆盖 stat 之后文件被写大的 TOCTOU 情形
    if (buffer.byteLength > UNTRACKED_PREVIEW_LIMIT) {
      return { path, status: 'untracked', additions: 0, deletions: 0, lines: [], truncated: true };
    }
    if (buffer.includes(0)) {
      return { path, status: 'untracked', additions: 0, deletions: 0, lines: [], binary: true };
    }
    const rawLines = buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    if (rawLines[rawLines.length - 1] === '') rawLines.pop();
    return {
      path,
      status: 'untracked',
      additions: rawLines.length,
      deletions: 0,
      lines: rawLines.map((content, index) => ({ type: 'add', content, newLine: index + 1 })),
    };
  } finally {
    await handle.close();
  }
}

/**
 * 获取工作区单个文件在指定侧的差异
 * @param path - 文件路径（仓库内相对路径）
 * @param section - 差异所在侧：staged / unstaged / untracked
 * @param options - Git 命令选项
 * @returns 文件差异
 */
export async function getWorkspaceFileDiff(
  path: string,
  section: WorkspaceDiffSection,
  options: GitCommandOptions,
  oldPath?: string,
  ignoreWhitespace = false,
  fullContext = false
): Promise<FileDiff> {
  assertRepoRelativePath(path);
  if (section === 'staged') {
    if (oldPath) assertRepoRelativePath(oldPath);
    return getStagedFileDiff(path, options, oldPath, ignoreWhitespace, fullContext);
  }
  if (section === 'untracked') return getUntrackedDiff(path, options);
  return getFileDiff(path, options, ignoreWhitespace, fullContext);
}
