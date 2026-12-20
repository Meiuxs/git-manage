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
 * 解析 porcelain v1 的单字符状态码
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
 * 判断 porcelain v1 的 XY 是否表示未合并冲突
 * @param x - 索引状态码
 * @param y - 工作区状态码
 * @returns 是否冲突
 */
function isConflict(x: string, y: string): boolean {
  return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
}

/** `git status --porcelain=v1 -z -uall` 的解析结果 */
interface ParsedStatus {
  /** 已暂存条目 */
  staged: WorkspaceFileEntry[];
  /** 未暂存条目（含未跟踪与冲突） */
  unstaged: WorkspaceFileEntry[];
  /** 冲突文件路径 */
  conflicted: string[];
}

/**
 * 解析 `git status --porcelain=v1 -z -uall` 输出
 *
 * - `-z` 下路径以 NUL 分隔且不做 C 风格转义，含空格/中文/换行的路径可原样拿到；
 * - 重命名/复制条目在 `XY new\0old\0` 中，新路径在前、旧路径紧随其后；
 * - 冲突文件只进 unstaged（未 `git add` 前不存在「已暂存」语义）。
 *
 * @param output - status 原始输出
 * @returns 分侧结果
 */
function parseStatusOutput(output: string): ParsedStatus {
  const tokens = output.split('\0');
  const staged: WorkspaceFileEntry[] = [];
  const unstaged: WorkspaceFileEntry[] = [];
  const conflicted: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]!;
    if (!entry.trim()) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const path = entry.slice(3);
    if (!path) continue;
    let oldPath: string | undefined;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = tokens[i + 1] ?? undefined;
      i += 1;
    }

    if (x === '?' && y === '?') {
      unstaged.push({ path, status: 'untracked' });
      continue;
    }
    if (isConflict(x, y)) {
      conflicted.push(path);
      unstaged.push({ path, oldPath, status: 'conflicted' });
      continue;
    }
    if (x !== ' ') staged.push({ path, oldPath, status: statusFromCode(x) });
    if (y !== ' ') unstaged.push({ path, oldPath, status: statusFromCode(y) });
  }
  return { staged, unstaged, conflicted };
}

/**
 * 读取当前分支相对 upstream 的 ahead/behind 提交数
 * @param options - Git 命令选项
 * @param hasUpstream - 是否有 upstream
 * @returns ahead/behind 数量
 */
async function readAheadBehind(
  options: GitCommandOptions,
  hasUpstream: boolean
): Promise<{ ahead: number; behind: number }> {
  if (!hasUpstream) return { ahead: 0, behind: 0 };
  const result = await gitExec(['rev-list', '--left-right', '--count', 'HEAD...@{u}'], options);
  if (result.exitCode !== 0) return { ahead: 0, behind: 0 };
  const [ahead, behind] = result.stdout.split('\t');
  return { ahead: Number(ahead) || 0, behind: Number(behind) || 0 };
}

/**
 * 获取工作区状态快照（已暂存/未暂存列表、行数统计、分支与 upstream 信息）
 *
 * @param options - Git 命令选项
 * @returns 工作区状态
 */
export async function getWorkspaceStatus(options: GitCommandOptions): Promise<WorkspaceStatus> {
  const [currentBranch, statusResult, headResult, upstreamResult, remotesResult, operation] = await Promise.all([
    resolveCurrentBranch(options),
    gitExec(['status', '--porcelain=v1', '-z', '-uall'], options),
    gitExec(['rev-parse', '--verify', '--quiet', 'HEAD'], options),
    gitExec(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], options),
    gitExec('remote', options),
    getOperationState(options),
  ]);

  const parsed =
    statusResult.exitCode === 0
      ? parseStatusOutput(statusResult.stdout)
      : { staged: [], unstaged: [], conflicted: [] };

  const [stagedStats, unstagedStats] = await Promise.all([
    gitExec(['diff', '--cached', '--numstat', '-z'], options),
    gitExec(['diff', '--numstat', '-z'], options),
  ]);
  const stagedMap = new Map(parseNumstat(stagedStats.stdout).map(s => [s.path, s]));
  const unstagedMap = new Map(parseNumstat(unstagedStats.stdout).map(s => [s.path, s]));

  for (const entry of parsed.staged) {
    const stat = stagedMap.get(entry.path);
    if (stat) {
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
      entry.binary = stat.binary;
    }
  }
  for (const entry of parsed.unstaged) {
    if (entry.status === 'untracked') continue;
    const stat = unstagedMap.get(entry.path);
    if (stat) {
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
      entry.binary = stat.binary;
    }
  }

  const upstream = upstreamResult.exitCode === 0 ? upstreamResult.stdout.trim() || null : null;
  const { ahead, behind } = await readAheadBehind(options, upstream !== null);

  return {
    currentBranch,
    hasCommits: headResult.exitCode === 0,
    operation,
    upstream,
    remotes: remotesResult.stdout
      .split('\n')
      .map(r => r.trim())
      .filter(Boolean),
    ahead,
    behind,
    staged: parsed.staged,
    unstaged: parsed.unstaged,
    conflicted: parsed.conflicted,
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
  options: GitCommandOptions
): Promise<FileDiff> {
  assertRepoRelativePath(path);
  if (section === 'staged') return getStagedFileDiff(path, options);
  if (section === 'untracked') return getUntrackedDiff(path, options);
  return getFileDiff(path, options);
}
