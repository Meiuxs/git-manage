import { gitExec, gitExecStrict } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import { splitNul } from './paths.js';
import type { GitCommandOptions, FileChange, FileStatus, StatusResult } from './types.js';

/**
 * 解析文件状态码
 * @param indexStatus - 暂存区状态
 * @param worktreeStatus - 工作区状态
 * @param path - 文件路径
 * @returns 文件状态
 */
function parseFileStatus(indexStatus: string, worktreeStatus: string): FileStatus {
  // 冲突必须最先判定：AA/DD/AU/UA/DU/UD 等组合同时含 A/D/U，
  // 若先按新增/删除分支处理会被误判成普通增删
  const unmerged =
    indexStatus === 'U' ||
    worktreeStatus === 'U' ||
    (indexStatus === 'A' && worktreeStatus === 'A') ||
    (indexStatus === 'D' && worktreeStatus === 'D');
  if (unmerged) return 'conflicted';

  // 重命名或复制
  if (indexStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'R' || worktreeStatus === 'C') {
    return 'renamed';
  }

  // 已删除
  if (indexStatus === 'D' || worktreeStatus === 'D') return 'deleted';

  // 新添加
  if (indexStatus === 'A' || worktreeStatus === '?') return 'added';

  // 已修改
  if (indexStatus === 'M' || worktreeStatus === 'M') return 'modified';

  return 'modified';
}

/**
 * 获取工作区状态
 * @param options - Git 命令选项
 * @returns 状态结果
 */
export async function getStatus(options: GitCommandOptions): Promise<StatusResult> {
  const currentBranch = await getCurrentBranchName(options);
  
  // -z：NUL 分隔且不做 C 风格转义，含空格/中文/引号的文件名可原样拿到
  const result = await gitExec(['status', '--porcelain=v1', '-z'], options);
  
  if (result.exitCode !== 0) {
    return {
      currentBranch,
      changes: [],
      hasChanges: false,
      hasUnstagedChanges: false,
      hasStagedChanges: false,
    };
  }

  const changes: FileChange[] = [];
  let hasUnstagedChanges = false;
  let hasStagedChanges = false;

  const entries = splitNul(result.stdout);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (!entry.trim()) continue;

    const indexStatus = entry[0]!;
    const worktreeStatus = entry[1]!;
    const path = entry.slice(3);

    // 跳过空行
    if (!path) continue;

    // 重命名/复制：`R  <新路径>` 之后紧跟一项 `<旧路径>`，读取后跳过它避免被当成独立文件
    let oldPath: string | undefined;
    if (
      indexStatus === 'R' || indexStatus === 'C' ||
      worktreeStatus === 'R' || worktreeStatus === 'C'
    ) {
      oldPath = entries[i + 1] || undefined;
      i += 1;
    }

    const staged = indexStatus !== ' ' && indexStatus !== '?';
    const status = parseFileStatus(indexStatus, worktreeStatus);

    if (staged) hasStagedChanges = true;
    if (worktreeStatus !== ' ' && worktreeStatus !== '?') hasUnstagedChanges = true;

    changes.push({
      path,
      status,
      staged,
      ...(oldPath ? { oldPath } : {}),
    });
  }

  return {
    currentBranch,
    changes,
    hasChanges: changes.length > 0,
    hasUnstagedChanges,
    hasStagedChanges,
  };
}

/**
 * 获取当前分支名称
 * @param options - Git 命令选项
 * @returns 分支名称
 */
async function getCurrentBranchName(options: GitCommandOptions): Promise<string> {
  return resolveCurrentBranch(options);
}

/** 把路径转换为字面量 pathspec，避免 `[ ] * ?` 被 git 当成通配符 */
function literalPathspecs(paths: string[]): string[] {
  return paths.map((path) => `:(literal)${path}`);
}

/**
 * 暂存文件
 * @param paths - 文件路径列表
 * @param options - Git 命令选项
 */
export async function add(paths: string[], options: GitCommandOptions): Promise<void> {
  if (paths.length === 0) return;
  // 数组传参保留路径边界 + 字面量 pathspec：含空格/通配符的路径按原样匹配
  await gitExecStrict(['add', '--', ...literalPathspecs(paths)], options);
}

/**
 * 暂存所有更改
 * @param options - Git 命令选项
 */
export async function addAll(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('add -A', options);
}

/**
 * 是否已有 HEAD（空仓库为 false）
 * @param options - Git 命令选项
 * @returns 已有 HEAD 返回 true
 */
async function hasHead(options: GitCommandOptions): Promise<boolean> {
  const result = await gitExec(['rev-parse', '--verify', '--quiet', 'HEAD'], options);
  return result.exitCode === 0;
}

/**
 * 取消暂存文件
 *
 * 最低兼容 git 2.20（没有 `git restore`）：有 HEAD 时 `reset HEAD --`，
 * 空仓库没有 HEAD，回退为 `rm --cached -r --` 把路径从索引移除。
 * @param paths - 文件路径列表
 * @param options - Git 命令选项
 */
export async function unstage(paths: string[], options: GitCommandOptions): Promise<void> {
  if (paths.length === 0) return;
  if (await hasHead(options)) {
    await gitExecStrict(['reset', 'HEAD', '--', ...literalPathspecs(paths)], options);
  } else {
    await gitExecStrict(['rm', '--cached', '-r', '--', ...literalPathspecs(paths)], options);
  }
}

/**
 * 取消暂存所有更改
 *
 * 空仓库没有 HEAD，回退为 `rm --cached -r -- .` 把索引清空。
 * @param options - Git 命令选项
 */
export async function unstageAll(options: GitCommandOptions): Promise<void> {
  if (await hasHead(options)) {
    await gitExecStrict(['reset', 'HEAD'], options);
  } else {
    await gitExecStrict(['rm', '--cached', '-r', '--', '.'], options);
  }
}

/**
 * 丢弃工作区更改
 * @param path - 文件路径
 * @param options - Git 命令选项
 */
export async function discard(path: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['checkout', '--', `:(literal)${path}`], options);
}

/**
 * 丢弃所有工作区更改
 * @param options - Git 命令选项
 */
export async function discardAll(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('checkout -- .', options);
}

/**
 * 丢弃工作区改动：已跟踪文件恢复到索引版本，未跟踪文件删除
 *
 * 路径分类以实时 `git status --porcelain=v1 -z -uall` 为准，避免客户端状态过期误删：
 * 只对当前确实处于未跟踪状态的路径执行 `git clean -f`（不加 `-d`/`-x`），
 * 只对工作区仍有改动的已跟踪路径执行 `git checkout --`；已不存在或无改动的路径视为成功。
 *
 * @param paths - 文件路径列表
 * @param options - Git 命令选项
 */
export async function discardFiles(paths: string[], options: GitCommandOptions): Promise<void> {
  if (paths.length === 0) return;
  const status = await gitExec(['status', '--porcelain=v1', '-z', '-uall'], options);
  const wanted = new Set(paths);
  const tracked = new Set<string>();
  const untracked = new Set<string>();
  const tokens = status.stdout.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]!;
    if (!entry.trim()) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const path = entry.slice(3);
    if (!path) continue;
    // 重命名/复制条目后面紧跟旧路径，跳过它避免被当成独立文件
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i += 1;
    if (!wanted.has(path)) continue;
    if (x === '?' && y === '?') untracked.add(path);
    else if (y !== ' ') tracked.add(path);
  }
  // 用字面量 pathspec：文件名里的 [ ] * ? 不能被当成通配符，否则丢弃一个文件会误删同目录其它文件
  if (tracked.size > 0) {
    await gitExecStrict(['checkout', '--', ...[...tracked].map(path => `:(literal)${path}`)], options);
  }
  if (untracked.size > 0) {
    await gitExecStrict(['clean', '-f', '--', ...[...untracked].map(path => `:(literal)${path}`)], options);
  }
}

/** 创建提交的输入 */
export interface CreateCommitInput {
  /** 提交标题（必填，trim 后为空则拒绝） */
  subject: string;
  /** 提交正文（可选） */
  body?: string;
  /** 是否改写最近一次提交 */
  amend?: boolean;
}

/**
 * 创建提交并返回新提交哈希
 * @param input - 提交信息与 amend 标志
 * @param options - Git 命令选项
 * @returns 新提交的完整哈希
 */
export async function createCommit(input: CreateCommitInput, options: GitCommandOptions): Promise<string> {
  const subject = input.subject.trim();
  if (!subject) throw new Error('提交信息不能为空');
  const args = ['commit', '-m', subject];
  const body = input.body?.trim();
  if (body) args.push('-m', body);
  if (input.amend) args.push('--amend');
  await gitExecStrict(args, options);
  const head = await gitExec(['rev-parse', 'HEAD'], options);
  return head.stdout.trim();
}

/**
 * 暂存更改到 stash
 * @param options - Git 命令选项
 * @param message - stash 消息（可选）
 */
export async function stash(options: GitCommandOptions, message?: string): Promise<void> {
  // 参数数组传参，避免消息含空格/引号时被空白拆分破坏语义
  await gitExecStrict(message ? ['stash', 'push', '-m', message] : ['stash', 'push'], options);
}

/**
 * 恢复最近的 stash
 * @param options - Git 命令选项
 */
export async function stashPop(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('stash pop', options);
}

/**
 * 查看 stash 列表
 * @param options - Git 命令选项
 * @returns stash 列表
 */
export async function stashList(options: GitCommandOptions): Promise<string[]> {
  const result = await gitExec('stash list', options);
  return result.stdout ? result.stdout.split('\n').filter(Boolean) : [];
}

/**
 * 删除最近的 stash
 * @param options - Git 命令选项
 */
export async function stashDrop(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('stash drop', options);
}

/**
 * 提交暂存的更改
 * @param message - 提交信息（可含空格与引号）
 * @param options - Git 命令选项
 */
export async function commit(message: string, options: GitCommandOptions): Promise<void> {
  // 参数数组传参：字符串拼接 + 空白拆分会把带空格消息拆坏并把引号写进 message
  await gitExecStrict(['commit', '-m', message], options);
}

/**
 * 修改最近的提交信息
 * @param message - 新的提交信息（可含空格与引号）
 * @param options - Git 命令选项
 */
export async function amendCommit(message: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['commit', '--amend', '-m', message], options);
}

/**
 * 获取文件内容
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件内容
 */
export async function getFileContent(path: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['show', `HEAD:${path}`], options);
  return result.stdout;
}
