import { gitExec } from './executor.js';
import { assertRepoRelativePath, assertSafeRevision } from './file-ops.js';
import { parsePatchSections, unquoteGitPath } from './paths.js';
import type { GitCommandOptions, FileDiff, DiffLine, FileStatus } from './types.js';

/** 完整文件上下文：用超大 -U 让 git 把未改动行也作为 context 输出 */
const FULL_CONTEXT_UNIFIED = '-U1000000';
/** 完整文件差异可能接近整文件大小的两倍，放宽 git 输出缓冲上限 */
const FULL_CONTEXT_MAX_BUFFER = 32 * 1024 * 1024;

/**
 * 按需给 git diff/show 参数追加差异选项
 * @param args 原始参数数组
 * @param ignoreWhitespace 是否忽略空白
 * @param fullContext 是否输出完整文件上下文
 * @returns 新参数数组
 */
function withDiffFlags(args: string[], ignoreWhitespace: boolean, fullContext = false): string[] {
  const flags: string[] = [];
  if (ignoreWhitespace) flags.push('-w');
  if (fullContext) flags.push(FULL_CONTEXT_UNIFIED);
  if (flags.length === 0) return args;
  return [args[0]!, ...flags, ...args.slice(1)];
}

/**
 * 构造原始 patch 输出的 git 选项（完整上下文时放宽缓冲上限）
 * @param options 基础选项
 * @param fullContext 是否完整上下文
 * @returns git 命令选项
 */
function patchOptions(options: GitCommandOptions, fullContext = false): GitCommandOptions {
  if (!fullContext) return { ...options, rawOutput: true };
  return {
    ...options,
    rawOutput: true,
    maxBuffer: Math.max(options.maxBuffer ?? 0, FULL_CONTEXT_MAX_BUFFER),
  };
}

/**
 * 解析差异行
 * @param line - 差异行文本
 * @param lineType - 行类型
 * @param newLineNum - 新文件行号
 * @param oldLineNum - 旧文件行号
 * @returns 解析后的差异行
 */
function parseDiffLine(
  line: string,
  lineType: DiffLine['type'],
  newLineNum: number,
  oldLineNum: number,
  hunkIndex?: number,
): DiffLine {
  return {
    type: lineType,
    content: line.substring(1),
    newLine: lineType !== 'delete' ? newLineNum : undefined,
    oldLine: lineType !== 'add' ? oldLineNum : undefined,
    ...(hunkIndex !== undefined ? { hunkIndex } : {}),
  };
}

/**
 * 解析 unified diff 输出
 * @param diffOutput - diff 命令输出
 * @returns 差异行列表
 */
function parseUnifiedDiff(diffOutput: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let newLineNum = 0;
  let oldLineNum = 0;
  let inHunk = false;
  let oldRemaining = 0;
  let newRemaining = 0;
  let hunkIndex = -1;

  for (const line of diffOutput.split('\n')) {
    // 解析 hunk 头部
    if (line.startsWith('@@')) {
      const match = line.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (match) {
        hunkIndex += 1;
        oldLineNum = parseInt(match[1], 10) - 1;
        newLineNum = parseInt(match[3], 10) - 1;
        oldRemaining = match[2] === undefined ? 1 : parseInt(match[2], 10);
        newRemaining = match[4] === undefined ? 1 : parseInt(match[4], 10);
        inHunk = oldRemaining > 0 || newRemaining > 0;
      }
      continue;
    }

    // 文件头只在 hunk 外出现：hunk 内的 `---` / `+++` 是内容行
    // （删除以 `--` 开头的行、新增以 `++` 开头的行），不能当文件头跳过
    if (!inHunk) continue;

    // `\ No newline at end of file` 不属于文件内容
    if (line.startsWith('\\')) continue;

    if (line.startsWith('+')) {
      newLineNum++;
      lines.push(parseDiffLine(line, 'add', newLineNum, oldLineNum, hunkIndex));
      newRemaining -= 1;
    } else if (line.startsWith('-')) {
      oldLineNum++;
      lines.push(parseDiffLine(line, 'delete', newLineNum, oldLineNum, hunkIndex));
      oldRemaining -= 1;
    } else if (line.startsWith(' ')) {
      newLineNum++;
      oldLineNum++;
      lines.push(parseDiffLine(line, 'context', newLineNum, oldLineNum, hunkIndex));
      oldRemaining -= 1;
      newRemaining -= 1;
    } else {
      // 空串来自输出末尾换行，不能构造出多余上下文行
      continue;
    }

    if (oldRemaining <= 0 && newRemaining <= 0) {
      inHunk = false;
    }
  }

  return lines;
}

/**
 * 从 patch 头部判断单个文件的变更类型
 *
 * 优先读 patch 自带的 `new file mode` / `deleted file mode` / `rename from` 等标记，
 * 比对路径做字符串猜测可靠：旧实现用 `.new.`、`.modified.` 之类文件名约定，
 * 真实仓库里几乎永远命中不了，所有文件都被显示成 M。
 *
 * @param body - 单个文件的 patch 文本
 * @returns 文件状态
 */
function detectFileStatus(body: string): FileStatus {
  if (/^new file mode /m.test(body)) return 'added';
  if (/^deleted file mode /m.test(body)) return 'deleted';
  if (/^rename from /m.test(body)) return 'renamed';
  if (/^copy from /m.test(body)) return 'copied';
  return 'modified';
}

/**
 * 从 patch 头部提取重命名/复制前的路径
 * @param body - 单个文件的 patch 文本
 * @returns 旧路径；不是重命名/复制时返回 undefined
 */
function detectOldPath(body: string): string | undefined {
  const matched = /^(?:rename|copy) from (.+)$/m.exec(body);
  return matched ? unquoteGitPath(matched[1]!) : undefined;
}

/**
 * 从 patch 文本判断是否为二进制文件差异
 *
 * 文本 diff 对二进制只输出一行 `Binary files a/x and b/x differ`（没有 hunk）；
 * `--binary` 形式则包含 `GIT binary patch`。命中时逐行内容为空，需要 binary 标记
 * 让前端显示「二进制文件，无法预览差异」而不是「无差异」。
 *
 * @param body - 单个文件的 patch 文本
 * @returns 是否二进制
 */
function isBinaryPatch(body: string): boolean {
  return /^Binary files .* differ\r?$/m.test(body) || /^GIT binary patch\r?$/m.test(body);
}

/**
 * 把单个文件的 patch 解析成 FileDiff
 * @param path - 文件路径（外层已由 numstat 或调用方确定）
 * @param patch - 该文件的 patch 文本
 * @returns 文件差异
 */
function parseFilePatch(path: string, patch: string): FileDiff {
  const lines = parseUnifiedDiff(patch);
  const status = detectFileStatus(patch);
  const binary = isBinaryPatch(patch);
  return {
    path,
    status,
    ...(status === 'renamed' || status === 'copied' ? { oldPath: detectOldPath(patch) } : {}),
    additions: lines.filter((line) => line.type === 'add').length,
    deletions: lines.filter((line) => line.type === 'delete').length,
    lines,
    ...(binary ? { binary: true } : {}),
  };
}

/**
 * 把完整 patch 拆成按文件的差异列表
 *
 * 路径由 `parsePatchSections` 从 `diff --git` 头部还原（支持含空格/特殊字符的路径），
 * 不再用正则从 `b/` 后面硬切。
 *
 * @param output - `git diff` 输出
 * @returns 文件差异列表
 */
function toFileDiffs(output: string, stats: NumstatEntry[]): FileDiff[] {
  return parsePatchSections(output).map((section, index) => {
    // 路径以 --numstat -z 的结果为准：`diff --git` 头部在路径含空格时
    // 是 `a/a b.txt b/a b.txt`，无法无歧义地切出两段
    const path = stats[index]?.path ?? section.path;
    return parseFilePatch(path, section.body);
  });
}

/** `--numstat -z` 解析结果：一个文件的路径、行数与二进制标记 */
export interface NumstatEntry {
  /** 仓库内相对路径 */
  path: string;
  /** 新增行数（二进制文件为 0） */
  additions: number;
  /** 删除行数（二进制文件为 0） */
  deletions: number;
  /** 是否为二进制文件（numstat 中增删均为 `-`） */
  binary: boolean;
}

/**
 * 解析 `git diff --numstat -z` 输出
 *
 * 普通条目为 `增\t删\t路径\0`；重命名条目为 `增\t删\t\0旧路径\0新路径\0`，
 * 即路径字段为空，随后两个 NUL 片段分别是旧、新路径。
 *
 * @param output - numstat -z 原始输出
 * @returns 按 diff 顺序排列的文件统计
 */
export function parseNumstat(output: string): NumstatEntry[] {
  const tokens = output.split('\0');
  const stats: NumstatEntry[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token) continue;

    const matched = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(token);
    if (!matched) continue;

    const binary = matched[1] === '-';
    const additions = binary ? 0 : Number(matched[1]);
    const deletions = matched[2] === '-' ? 0 : Number(matched[2]);
    let path = matched[3]!;

    if (path === '') {
      // 重命名：后面两个片段依次是旧路径、新路径
      path = tokens[i + 2] ?? '';
      i += 2;
    }

    if (path) stats.push({ path, additions, deletions, binary });
  }

  return stats;
}

/**
 * 取一次 diff 的文件统计
 *
 * @param args - 不含 --numstat 的 diff 参数
 * @param options - Git 命令选项
 * @returns 文件统计
 */
async function getDiffFileStats(
  args: string[],
  options: GitCommandOptions,
  ignoreWhitespace = false
): Promise<NumstatEntry[]> {
  const result = await gitExec(
    [...withDiffFlags(args, ignoreWhitespace), '--numstat', '-z'],
    { ...options, rawOutput: true },
  );
  return result.stdout ? parseNumstat(result.stdout) : [];
}

/**
 * 执行 diff 并组装成文件差异列表
 *
 * patch 与 numstat 用同一组参数各跑一次：patch 提供逐行内容，
 * numstat 提供无歧义的路径与行数统计。
 *
 * @param patchArgs - 输出 patch 的参数
 * @param statsArgs - 输出 numstat 的参数
 * @param options - Git 命令选项
 * @returns 文件差异列表
 */
async function diffFiles(
  patchArgs: string[],
  statsArgs: string[],
  options: GitCommandOptions,
  ignoreWhitespace = false
): Promise<FileDiff[]> {
  const [patch, stats] = await Promise.all([
    gitExec(withDiffFlags(patchArgs, ignoreWhitespace), { ...options, rawOutput: true }),
    getDiffFileStats(statsArgs, options, ignoreWhitespace),
  ]);

  if (!patch.stdout) return [];
  return toFileDiffs(patch.stdout, stats);
}

/**
 * 获取文件差异
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件差异
 */
export async function getFileDiff(
  path: string,
  options: GitCommandOptions,
  ignoreWhitespace = false,
  fullContext = false
): Promise<FileDiff> {
  // 用数组传参：路径含空格时字符串形式会被 gitExec 按空白拆成多个 pathspec
  const result = await gitExec(
    withDiffFlags(['diff', '--', path], ignoreWhitespace, fullContext),
    patchOptions(options, fullContext),
  );
  return parseFilePatch(path, result.stdout);
}

/**
 * 从实时 status 中找出已暂存重命名/复制的旧路径
 *
 * `git diff --cached -- <新路径>` 带 pathspec 时不会做重命名检测，整文件会被当成新增；
 * 需要从 `status --porcelain=v1 -z -uall` 的 `R/C 新路径\0旧路径\0` 条目取回旧路径，
 * 再把旧路径一并交给 git diff，才能得到 rename 标记与真实统计。
 *
 * @param path - 重命名后的新路径
 * @param options - Git 命令选项
 * @returns 旧路径；不是已暂存的重命名/复制时返回 undefined
 */
async function findStagedRenameSource(
  path: string,
  options: GitCommandOptions
): Promise<string | undefined> {
  const result = await gitExec(['status', '--porcelain=v1', '-z', '-uall'], options);
  if (result.exitCode !== 0) return undefined;
  const tokens = result.stdout.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]!;
    if (!entry.trim()) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const entryPath = entry.slice(3);
    if (!entryPath) continue;
    if (x !== 'R' && x !== 'C' && y !== 'R' && y !== 'C') continue;
    const oldPath = tokens[i + 1] ?? undefined;
    i += 1;
    if (entryPath === path && oldPath) return oldPath;
  }
  return undefined;
}

/**
 * 获取单个文件的已暂存差异（索引 vs HEAD）
 *
 * 重命名文件只给新路径时 git 无法关联旧路径（会当成新增）。
 * 优先复用调用方传入的 `oldPathHint`（来自工作区状态快照），避免再跑一次全量 status；
 * 未提供时（兼容旧调用）再从实时 status 找回旧路径重取一次。
 *
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @param oldPathHint - 可选：已暂存重命名/复制的旧路径
 * @returns 文件差异
 */
export async function getStagedFileDiff(
  path: string,
  options: GitCommandOptions,
  oldPathHint?: string,
  ignoreWhitespace = false,
  fullContext = false
): Promise<FileDiff> {
  assertRepoRelativePath(path);
  const result = await gitExec(
    withDiffFlags(['diff', '--cached', '--', path], ignoreWhitespace, fullContext),
    patchOptions(options, fullContext),
  );
  const diff = parseFilePatch(path, result.stdout);
  if (diff.status !== 'added') return diff;
  let oldPath: string | undefined;
  if (oldPathHint) {
    assertRepoRelativePath(oldPathHint);
    oldPath = oldPathHint;
  } else {
    oldPath = await findStagedRenameSource(path, options);
  }
  if (!oldPath) return diff;
  // 旧路径来自 status 输出（放在 `--` 之后），合法文件名可能以 `-` 开头，不再做相对路径校验
  const renameResult = await gitExec(
    withDiffFlags(['diff', '--cached', '--', oldPath, path], ignoreWhitespace, fullContext),
    patchOptions(options, fullContext),
  );
  return parseFilePatch(path, renameResult.stdout);
}

/**
 * 获取暂存区差异
 * @param options - Git 命令选项
 * @returns 文件差异列表
 */
export async function getStagedDiff(
  options: GitCommandOptions,
  ignoreWhitespace = false
): Promise<FileDiff[]> {
  return diffFiles(['diff', '--cached'], ['diff', '--cached'], options, ignoreWhitespace);
}

/**
 * 获取工作区差异
 * @param options - Git 命令选项
 * @returns 文件差异列表
 */
export async function getWorkingDiff(
  options: GitCommandOptions,
  ignoreWhitespace = false
): Promise<FileDiff[]> {
  return diffFiles(['diff'], ['diff'], options, ignoreWhitespace);
}

/**
 * 获取两个提交之间的差异
 * @param from - 起始提交哈希
 * @param to - 结束提交哈希
 * @param options - Git 命令选项
 * @returns 文件差异列表
 */
export async function getCommitDiff(
  from: string,
  to: string,
  options: GitCommandOptions,
  ignoreWhitespace = false
): Promise<FileDiff[]> {
  // 根提交没有父提交：`diff '' <hash>` 会退化成「工作区 vs 提交」，改用 show 取补丁
  if (!from) {
    if (!to) return [];
    return diffFiles(
      ['show', '--format=', '--patch', to],
      ['show', '--format=', to],
      options,
      ignoreWhitespace,
    );
  }

  // to 为空表示与工作区比较（`git diff <commit>`），不能把空串当参数传给 git
  const args = to ? ['diff', from, to] : ['diff', from];
  return diffFiles(args, args, options, ignoreWhitespace);
}

/**
 * 获取文件相对于某个提交的差异
 * @param path - 文件路径
 * @param commit - 提交哈希（默认 HEAD）
 * @param options - Git 命令选项
 * @returns 文件差异
 */
export async function getFileDiffAtCommit(
  path: string,
  commit: string = 'HEAD',
  options: GitCommandOptions,
  ignoreWhitespace = false,
  fullContext = false
): Promise<FileDiff> {
  const result = await gitExec(
    withDiffFlags(['diff', commit, '--', path], ignoreWhitespace, fullContext),
    patchOptions(options, fullContext),
  );
  return parseFilePatch(path, result.stdout);
}

/**
 * 获取单个文件在两个版本之间的差异
 *
 * 参数语义与 getCommitDiff 一致：
 * - `from` 为空：用 `git show` 取 `to`（根提交没有父提交）
 * - `to` 为空：与工作区比较（`git diff <from> -- <path>`）
 *
 * @param path - 文件路径
 * @param from - 起始版本（父提交哈希；根提交传空串）
 * @param to - 结束版本（提交哈希；与工作区比较时传空串）
 * @param options - Git 命令选项
 * @returns 文件差异
 */
export async function getFileDiffBetween(
  path: string,
  from: string,
  to: string,
  options: GitCommandOptions,
  oldPath?: string,
  ignoreWhitespace = false,
  fullContext = false
): Promise<FileDiff> {
  assertRepoRelativePath(path);
  if (oldPath) assertRepoRelativePath(oldPath);
  if (from) assertSafeRevision(from);
  if (to) assertSafeRevision(to);

  if (!from) {
    if (!to) return { path, additions: 0, deletions: 0, lines: [] };
    const result = await gitExec(
      withDiffFlags(['show', '--format=', to, '--', ...(oldPath ? [oldPath] : []), path], ignoreWhitespace, fullContext),
      patchOptions(options, fullContext),
    );
    return parseFilePatch(path, result.stdout);
  }

  // 重命名文件的旧路径也交给 pathspec：只给新路径时 git 会把整文件当成新增，
  // diff 里看不到 rename 标记，状态/统计都会失真
  const pathArgs = oldPath ? [oldPath, path] : [path];
  const args = to
    ? ['diff', from, to, '--', ...pathArgs]
    : ['diff', from, '--', ...pathArgs];
  const result = await gitExec(withDiffFlags(args, ignoreWhitespace, fullContext), patchOptions(options, fullContext));
  return parseFilePatch(path, result.stdout);
}

/**
 * 获取单个文件的原始 patch 文本
 *
 * 供「创建补丁」展示/复制，以及按文件应用改动（cherry-pick）使用。
 *
 * @param path - 文件路径
 * @param from - 起始版本（根提交传空串）
 * @param to - 结束版本（与工作区比较时传空串）
 * @param options - Git 命令选项
 * @returns patch 文本；无差异时为空串
 */
export async function getFilePatch(
  path: string,
  from: string,
  to: string,
  options: GitCommandOptions,
  oldPath?: string
): Promise<string> {
  assertRepoRelativePath(path);
  if (oldPath) assertRepoRelativePath(oldPath);
  if (from) assertSafeRevision(from);
  if (to) assertSafeRevision(to);
  const rawOptions = { ...options, rawOutput: true };

  if (!from) {
    if (!to) return '';
    const result = await gitExec(
      ['show', '--format=', to, '--', ...(oldPath ? [oldPath] : []), path],
      rawOptions
    );
    return result.stdout;
  }

  const pathArgs = oldPath ? [oldPath, path] : [path];
  const args = to
    ? ['diff', from, to, '--', ...pathArgs]
    : ['diff', from, '--', ...pathArgs];
  const result = await gitExec(args, rawOptions);
  return result.stdout;
}

/**
 * 获取两个分支之间的差异文件列表
 * @param from - 源分支
 * @param to - 目标分支
 * @param options - Git 命令选项
 * @returns 差异文件列表
 */
export async function getBranchDiffFiles(
  from: string,
  to: string,
  options: GitCommandOptions,
  ignoreWhitespace = false
): Promise<FileDiff[]> {
  return diffFiles(['diff', `${from}...${to}`], ['diff', `${from}...${to}`], options, ignoreWhitespace);
}
