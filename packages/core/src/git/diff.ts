import { gitExec } from './executor.js';
import { parsePatchSections } from './paths.js';
import type { GitCommandOptions, FileDiff, DiffLine } from './types.js';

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
  oldLineNum: number
): DiffLine {
  return {
    type: lineType,
    content: line.substring(1),
    newLine: lineType !== 'delete' ? newLineNum : undefined,
    oldLine: lineType !== 'add' ? oldLineNum : undefined,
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

  for (const line of diffOutput.split('\n')) {
    // 解析 hunk 头部
    if (line.startsWith('@@')) {
      const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldLineNum = parseInt(match[1], 10) - 1;
        newLineNum = parseInt(match[2], 10) - 1;
      }
      continue;
    }

    // 跳过文件名信息
    if (line.startsWith('diff --git') || line.startsWith('index ') || 
        line.startsWith('---') || line.startsWith('+++')) {
      continue;
    }

    if (line.startsWith('+')) {
      newLineNum++;
      lines.push(parseDiffLine(line, 'add', newLineNum, oldLineNum));
    } else if (line.startsWith('-')) {
      oldLineNum++;
      lines.push(parseDiffLine(line, 'delete', newLineNum, oldLineNum));
    } else if (line.startsWith(' ') || line === '') {
      newLineNum++;
      oldLineNum++;
      lines.push(parseDiffLine(line, 'context', newLineNum, oldLineNum));
    }
  }

  return lines;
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
function toFileDiffs(output: string, stats: DiffFileStat[]): FileDiff[] {
  return parsePatchSections(output).map((section, index) => {
    const lines = parseUnifiedDiff(section.body);
    return {
      // 路径以 --numstat -z 的结果为准：`diff --git` 头部在路径含空格时
      // 是 `a/a b.txt b/a b.txt`，无法无歧义地切出两段
      path: stats[index]?.path ?? section.path,
      additions: lines.filter((line) => line.type === 'add').length,
      deletions: lines.filter((line) => line.type === 'delete').length,
      lines,
    };
  });
}

/** `--numstat -z` 解析结果：一个文件的路径与增删行数 */
interface DiffFileStat {
  /** 仓库内相对路径 */
  path: string;
  /** 新增行数（二进制文件为 0） */
  additions: number;
  /** 删除行数（二进制文件为 0） */
  deletions: number;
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
function parseNumstat(output: string): DiffFileStat[] {
  const tokens = output.split('\0');
  const stats: DiffFileStat[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token) continue;

    const matched = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(token);
    if (!matched) continue;

    const additions = matched[1] === '-' ? 0 : Number(matched[1]);
    const deletions = matched[2] === '-' ? 0 : Number(matched[2]);
    let path = matched[3]!;

    if (path === '') {
      // 重命名：后面两个片段依次是旧路径、新路径
      path = tokens[i + 2] ?? '';
      i += 2;
    }

    if (path) stats.push({ path, additions, deletions });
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
  options: GitCommandOptions
): Promise<DiffFileStat[]> {
  const result = await gitExec([...args, '--numstat', '-z'], options);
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
  options: GitCommandOptions
): Promise<FileDiff[]> {
  const [patch, stats] = await Promise.all([
    gitExec(patchArgs, options),
    getDiffFileStats(statsArgs, options),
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
export async function getFileDiff(path: string, options: GitCommandOptions): Promise<FileDiff> {
  // 用数组传参：路径含空格时字符串形式会被 gitExec 按空白拆成多个 pathspec
  const result = await gitExec(['diff', '--', path], options);
  
  const lines = parseUnifiedDiff(result.stdout);
  const additions = lines.filter(l => l.type === 'add').length;
  const deletions = lines.filter(l => l.type === 'delete').length;

  return {
    path,
    additions,
    deletions,
    lines,
  };
}

/**
 * 获取暂存区差异
 * @param options - Git 命令选项
 * @returns 文件差异列表
 */
export async function getStagedDiff(options: GitCommandOptions): Promise<FileDiff[]> {
  return diffFiles(['diff', '--cached'], ['diff', '--cached'], options);
}

/**
 * 获取工作区差异
 * @param options - Git 命令选项
 * @returns 文件差异列表
 */
export async function getWorkingDiff(options: GitCommandOptions): Promise<FileDiff[]> {
  return diffFiles(['diff'], ['diff'], options);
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
  options: GitCommandOptions
): Promise<FileDiff[]> {
  // 根提交没有父提交：`diff '' <hash>` 会退化成「工作区 vs 提交」，改用 show 取补丁
  if (!from) {
    if (!to) return [];
    return diffFiles(
      ['show', '--format=', '--patch', to],
      ['show', '--format=', to],
      options
    );
  }

  // to 为空表示与工作区比较（`git diff <commit>`），不能把空串当参数传给 git
  const args = to ? ['diff', from, to] : ['diff', from];
  return diffFiles(args, args, options);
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
  options: GitCommandOptions
): Promise<FileDiff> {
  const result = await gitExec(['diff', commit, '--', path], options);
  
  const lines = parseUnifiedDiff(result.stdout);
  const additions = lines.filter(l => l.type === 'add').length;
  const deletions = lines.filter(l => l.type === 'delete').length;

  return {
    path,
    additions,
    deletions,
    lines,
  };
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
  options: GitCommandOptions
): Promise<FileDiff[]> {
  return diffFiles(['diff', `${from}...${to}`], ['diff', `${from}...${to}`], options);
}
