import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { splitNul } from './paths.js';
import type { GitCommandOptions, Conflict, OperationState } from './types.js';

/**
 * 获取冲突文件列表
 * @param options - Git 命令选项
 * @returns 冲突文件列表
 */
export async function getConflicts(options: GitCommandOptions): Promise<Conflict[]> {
  // -z：冲突文件名含空格/中文时不会被转义或拆行
  const result = await gitExec(['diff', '--name-only', '--diff-filter=U', '-z'], options);

  if (!result.stdout) {
    return [];
  }

  const conflicts: Conflict[] = [];

  for (const path of splitNul(result.stdout)) {
    if (!path.trim()) continue;

    // 简单判断冲突类型
    const type = await detectConflictType(path, options);

    conflicts.push({
      path,
      type,
    });
  }

  return conflicts;
}

/**
 * 检测冲突类型
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 冲突类型
 */
async function detectConflictType(
  path: string,
  options: GitCommandOptions
): Promise<Conflict['type']> {
  const result = await gitExec(['status', '--porcelain', '--', path], options);
  
  if (!result.stdout) return 'both-modified';

  const status = result.stdout.substring(0, 2);
  
  if (status === 'UU') return 'both-modified';
  if (status === 'AA') return 'both-added';
  if (status === 'DU') return 'deleted-by-us';
  if (status === 'UD') return 'deleted-by-them';
  
  return 'both-modified';
}

/**
 * 解决冲突（使用当前版本）
 * @param path - 文件路径
 * @param options - Git 命令选项
 */
export async function resolveWithCurrent(path: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['checkout', '--ours', '--', path], options);
  await gitExecStrict(['add', '--', path], options);
}

/**
 * 解决冲突（使用传入版本）
 * @param path - 文件路径
 * @param options - Git 命令选项
 */
export async function resolveWithIncoming(path: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['checkout', '--theirs', '--', path], options);
  await gitExecStrict(['add', '--', path], options);
}

/**
 * 标记冲突已解决
 * @param path - 文件路径
 * @param options - Git 命令选项
 */
export async function markResolved(path: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['add', '--', path], options);
}

/**
 * 中止合并/变基
 * @param options - Git 命令选项
 */
export async function abortMerge(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('merge --abort', options);
}

/**
 * 继续合并（解决所有冲突后）
 * @param options - Git 命令选项
 */
export async function continueMerge(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('merge --continue', options);
}

/**
 * 中止变基
 * @param options - Git 命令选项
 */
export async function abortRebase(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('rebase --abort', options);
}

/**
 * 继续变基（解决所有冲突后）
 * @param options - Git 命令选项
 */
export async function continueRebase(options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['rebase', '--continue'], nonInteractiveRebaseOptions(options));
}

/**
 * 为变基续跑补充非交互编辑器环境，避免面板/服务进程中没有 TTY 时卡在提交信息编辑
 * @param options Git 命令选项
 * @returns 合并了编辑器环境变量的选项
 */
function nonInteractiveRebaseOptions(options: GitCommandOptions): GitCommandOptions {
  return {
    ...options,
    env: {
      ...options.env,
      GIT_EDITOR: 'true',
      GIT_SEQUENCE_EDITOR: 'true',
    },
  };
}

/**
 * 获取冲突文件内容（包含冲突标记）
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件内容
 */
export async function getConflictContent(path: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['show', `:2:${path}`], options);
  return result.stdout;
}

/**
 * 获取当前分支的冲突文件内容
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件内容
 */
export async function getOursContent(path: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['show', `:2:${path}`], options);
  return result.stdout;
}

/**
 * 获取传入分支的冲突文件内容
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件内容
 */
export async function getTheirsContent(path: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['show', `:3:${path}`], options);
  return result.stdout;
}

/**
 * 解析仓库 git 目录（兼容普通仓库与 linked worktree）
 *
 * 用一次 `rev-parse --git-dir` 拿到目录后直接检查状态文件，
 * 替代逐项 `rev-parse --verify MERGE_HEAD` / `--git-path rebase-*` 的多次串行 spawn。
 * @param options Git 命令选项
 * @returns 绝对路径；非仓库或失败返回 null
 */
async function resolveGitDir(options: GitCommandOptions): Promise<string | null> {
  const result = await gitExec(['rev-parse', '--git-dir'], options);
  if (result.exitCode !== 0) return null;
  const raw = result.stdout.trim();
  if (!raw) return null;
  return resolve(options.cwd, raw);
}

/**
 * 检查是否处于合并状态
 * @param options - Git 命令选项
 * @returns 是否处于冲突状态
 */
export async function isMerging(options: GitCommandOptions): Promise<boolean> {
  const gitDir = await resolveGitDir(options);
  return gitDir !== null && existsSync(join(gitDir, 'MERGE_HEAD'));
}

/**
 * 检查是否处于变基状态
 *
 * 不仅检查 REBASE_HEAD：变基刚起步、停在 `edit` 或冲突前可能还没有 REBASE_HEAD，
 * 但 rebase-merge / rebase-apply 目录已经存在；这两个路径同样兼容 linked worktree。
 * @param options Git 命令选项
 * @returns 是否处于变基状态
 */
export async function isRebasing(options: GitCommandOptions): Promise<boolean> {
  // 变基完成后 Git 可能残留 REBASE_HEAD（如 Windows 上的 Git for Windows），
  // 因此只以 rebase-merge / rebase-apply 状态目录作为进行中的判据
  const gitDir = await resolveGitDir(options);
  if (!gitDir) return false;
  return existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'));
}

/**
 * 读取当前进行中的合并/变基状态
 * @param options - Git 命令选项
 * @returns 'merge' / 'rebase'，无进行中操作返回 null
 */
export async function getOperationState(options: GitCommandOptions): Promise<OperationState> {
  const gitDir = await resolveGitDir(options);
  if (!gitDir) return null;
  if (existsSync(join(gitDir, 'MERGE_HEAD'))) return 'merge';
  if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) return 'rebase';
  return null;
}
