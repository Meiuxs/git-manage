import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { GitError } from './types.js';
import type { GitCommandOptions } from './types.js';

/**
 * 校验仓库内相对路径
 *
 * 新路由会把这些值直接拼进 `git show <rev>:<path>` 或交给 `git rm`，
 * 因此拒绝绝对路径、`..` 段、以 `-` 开头（会被 git 当成选项）以及 NUL。
 *
 * @param path - 待校验路径
 * @throws Error 路径不合法时抛出
 */
export function assertRepoRelativePath(path: string): void {
  if (!path) {
    throw new Error('文件路径不能为空');
  }
  if (path.startsWith('-')) {
    throw new Error(`文件路径不能以 - 开头: ${path}`);
  }
  if (path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(path)) {
    throw new Error(`文件路径必须是仓库内相对路径: ${path}`);
  }
  if (path.includes('\0') || path.includes('\\')) {
    throw new Error(`文件路径包含非法字符: ${path}`);
  }
  if (path.split('/').includes('..')) {
    throw new Error(`文件路径不能包含 .. 段: ${path}`);
  }
}

/**
 * 校验版本号
 *
 * 版本会作为 git 参数使用；拒绝空白、以 `-` 开头以及 `:`（`rev:path` 的分隔符）。
 *
 * @param revision - 待校验版本
 * @throws Error 版本不合法时抛出
 */
export function assertSafeRevision(revision: string): void {
  if (!revision) {
    throw new Error('版本号不能为空');
  }
  if (revision.startsWith('-') || /[\s\0:]/.test(revision)) {
    throw new Error(`版本号不合法: ${revision}`);
  }
}

/**
 * 读取文件在指定版本下的内容
 *
 * @param path - 文件路径（仓库内相对路径）
 * @param revision - 提交/分支/标签
 * @param options - Git 命令选项
 * @returns 文件内容与是否为二进制
 */
export async function getFileContentAtRevision(
  path: string,
  revision: string,
  options: GitCommandOptions
): Promise<{ content: string; binary: boolean }> {
  assertRepoRelativePath(path);
  assertSafeRevision(revision);

  const result = await gitExec(['show', `${revision}:${path}`], { ...options, rawOutput: true });
  if (result.exitCode !== 0) {
    throw new GitError(`读取 ${revision}:${path} 失败: ${result.stderr}`, result);
  }

  // NUL 是 git 判定二进制文件的主要依据；文本内容不会包含 NUL
  return { content: result.stdout, binary: result.stdout.includes('\0') };
}

/**
 * 用指定版本覆盖工作区/暂存区中的文件
 *
 * 等价 `git checkout <revision> -- <path>`：同时更新 index 与工作区，
 * 兼容最低支持的 git 2.20（该版本没有 `git restore`）。
 *
 * @param path - 文件路径（仓库内相对路径）
 * @param revision - 提交/分支/标签
 * @param options - Git 命令选项
 */
export async function checkoutFileFromRevision(
  path: string,
  revision: string,
  options: GitCommandOptions
): Promise<void> {
  assertRepoRelativePath(path);
  assertSafeRevision(revision);
  await gitExecStrict(['checkout', revision, '--', path], options);
}

/**
 * 判断文件是否存在于指定版本
 *
 * 用于区分「文件在该版本被新增/删除」与普通读取失败：新增文件在父提交里不存在，
 * 回滚时应删除而不是 checkout。
 *
 * @param path - 文件路径（仓库内相对路径）
 * @param revision - 提交/分支/标签
 * @param options - Git 命令选项
 * @returns 存在返回 true
 */
export async function pathExistsAtRevision(
  path: string,
  revision: string,
  options: GitCommandOptions
): Promise<boolean> {
  assertRepoRelativePath(path);
  assertSafeRevision(revision);
  const result = await gitExec(['cat-file', '-e', `${revision}:${path}`], options);
  return result.exitCode === 0;
}

/**
 * 读取提交的第一个父提交
 *
 * 根提交返回空串。用于「与改动前比较」「回滚该提交对文件的修改」等场景。
 *
 * @param hash - 提交哈希
 * @param options - Git 命令选项
 * @returns 父提交哈希；根提交返回空串
 */
export async function getCommitParent(hash: string, options: GitCommandOptions): Promise<string> {
  assertSafeRevision(hash);
  const result = await gitExec(['rev-list', '--parents', '-n', '1', hash], options);
  if (result.exitCode !== 0) {
    throw new GitError(`读取提交父提交失败: ${result.stderr}`, result);
  }
  return result.stdout.split(/\s+/).filter(Boolean)[1] ?? '';
}

/**
 * 删除工作区与暂存区中的文件
 *
 * 根提交新增的文件没有父版本，回滚时只能删除。
 *
 * @param path - 文件路径（仓库内相对路径）
 * @param options - Git 命令选项
 */
export async function removeTrackedFile(
  path: string,
  options: GitCommandOptions
): Promise<void> {
  assertRepoRelativePath(path);
  await gitExecStrict(['rm', '-f', '--', path], options);
}

/**
 * 把 patch 应用到工作区（按文件 cherry-pick 选中改动）
 *
 * `git apply` 不能从 stdin 收补丁（core 的 executor 没有管道），
 * 这里落到系统临时目录，执行完立即删除。
 *
 * @param patch - unified diff 文本
 * @param options - Git 命令选项
 */
export async function applyPatchToWorktree(
  patch: string,
  options: GitCommandOptions
): Promise<void> {
  if (!patch.trim()) {
    throw new Error('补丁内容为空，无法应用');
  }

  const patchPath = join(tmpdir(), `git-manage-${process.pid}-${randomUUID()}.patch`);
  // git apply 要求最后一行以换行结束；调用方传入的 patch 可能已被 trimEnd
  await writeFile(patchPath, patch.endsWith('\n') ? patch : `${patch}\n`, 'utf8');
  try {
    // 关闭空白告警：补丁来自 git 自身输出，不应因行尾空白再失败一次
    await gitExecStrict(['apply', '--whitespace=nowarn', patchPath], options);
  } finally {
    await unlink(patchPath).catch(() => {
      // 临时文件清理失败不影响操作结果
    });
  }
}
