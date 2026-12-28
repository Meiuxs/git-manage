/**
 * @git-manage/core
 * Git 管理核心逻辑库
 */

// Git 命令执行
export {
  gitExec,
  gitExecStrict,
  isRepository,
  getRepositoryRoot,
  getGitCommandLogs,
  clearGitCommandLogs,
} from './git/executor.js';
export type { GitCommandLog } from './git/executor.js';

// 版本与环境（用于启动时校验 git 是否满足最低版本，兼容 UOS 自带 2.20.1）
export {
  MIN_GIT_VERSION,
  parseGitVersion,
  compareGitVersion,
  isGitVersionAtLeast,
  getGitVersion,
} from './git/version.js';
export type { GitVersion } from './git/version.js';
export { resolveCurrentBranch } from './git/current-branch.js';

// 分支管理
export {
  listBranches,
  getCurrentBranch,
  createBranch,
  deleteBranch,
  localBranchExists,
  isBranchMerged,
  deleteRemoteBranch,
  getBranchTip,
  getBranchUpstream,
  hasOtherLocalBranchTracking,
  setBranchUpstream,
  renameBranch,
  checkout,
  checkoutNew,
  merge,
  rebase,
  rebaseAbort,
  rebaseContinue,
  getBranchDiff,
  getCurrentAuthor,
  findMyBranches,
} from './git/branches.js';

// 智能签出（携带未提交改动切换分支）
export { checkoutSmart } from './git/smart-checkout.js';

// 标签管理
export { listTags, createTag, deleteTag, checkoutTag } from './git/tags.js';
export type { TagInfo } from './git/tags.js';

// 贮藏（stash）管理：按索引应用 / 弹出 / 删除，支持 --index 与未跟踪文件。
// staging.ts 的旧 stashPop / stashDrop 只操作最近一条且已占用同名导出，这里以 *At 别名导出。
export {
  listStashes,
  stashCreate,
  stashApply,
  stashPop as stashPopAt,
  stashDrop as stashDropAt,
  getStashFiles,
  stashRef,
  parseStashLine,
  parseNameStatusZ,
} from './git/stash.js';
export type { StashCreateInput, StashCreateResult, StashApplyInput, StashFileEntry } from './git/stash.js';

// worktree 管理
export {
  listWorktrees,
  addWorktree,
  removeWorktree,
  pruneWorktrees,
  worktreePathExists,
} from './git/worktree.js';
export type { WorktreeInfo } from './git/worktree.js';

// 提交改写（编辑信息 / 删除提交 / 推送至指定提交）
export {
  isHeadCommit,
  isMergeCommit,
  isWorkingTreeClean,
  uncommitHead,
  rewordCommit,
  dropCommit,
  pushUpToCommit,
  resetToCommit,
  cherryPickCommit,
  revertCommit,
} from './git/commit-edit.js';

// 暂存区管理
export {
  getStatus,
  add,
  addAll,
  unstage,
  unstageAll,
  discard,
  discardAll,
  discardFiles,
  createCommit,
  stash,
  stashPop,
  stashList,
  stashDrop,
  commit,
  amendCommit,
  getFileContent,
} from './git/staging.js';
export type { CreateCommitInput } from './git/staging.js';

// 工作区（本地更改）
export { getWorkspaceStatus, getWorkspaceFileDiff, MAX_NUMSTAT_FILES } from './git/workspace.js';

// 差异比较
export {
  getFileDiff,
  getStagedDiff,
  getWorkingDiff,
  getCommitDiff,
  getFileDiffAtCommit,
  getFileDiffBetween,
  getFilePatch,
  getBranchDiffFiles,
  getStagedFileDiff,
  parseNumstat,
} from './git/diff.js';
export type { NumstatEntry } from './git/diff.js';

// 单文件操作（内容读取 / 按版本覆盖 / 按文件应用补丁）
export {
  getFileContentAtRevision,
  checkoutFileFromRevision,
  pathExistsAtRevision,
  getCommitParent,
  removeTrackedFile,
  applyPatchToWorktree,
  assertRepoRelativePath,
  assertSafeRevision,
} from './git/file-ops.js';

// 日志历史
export {
  getLog,
  getFileHistory,
  getFileHistoryUpTo,
  showCommit,
  getBlame,
  getCommitRange,
  getGraphLog,
  buildLogArgs,
  escapeLogPattern,
  toGitDate,
  countLog,
  resolveRevision,
} from './git/log.js';

// 文件列表
export { listTrackedFiles } from './git/files.js';

// 远程仓库
export {
  listRemotes,
  addRemote,
  removeRemote,
  renameRemote,
  getRemoteUrl,
  setRemoteUrl,
  getRemoteInfo,
  fetch,
  pull,
  push,
  forcePush,
  fetchWithOptions,
  pushWithOptions,
  getBranchSyncStatuses,
  getLastFetchAt,
  resolveCurrentRemote,
  setUpstream,
} from './git/remote.js';
export type { FetchOptions, PushOptions, BranchSyncStatus } from './git/remote.js';

// 冲突解决
export {
  getConflicts,
  resolveWithCurrent,
  resolveWithIncoming,
  markResolved,
  abortMerge,
  continueMerge,
  abortRebase,
  continueRebase,
  getConflictContent,
  getOursContent,
  getTheirsContent,
  isMerging,
  isRebasing,
  getOperationState,
  getOperationProgress,
  continueOperation,
  abortOperation,
  skipOperation,
  isSequenceOperation,
  getConflictDiff,
} from './git/conflict.js';

// 冲突三方内容与合并结果写回（三方合并编辑器）
export { getConflictSides, resolveConflictWithContent } from './git/conflict-sides.js';
export type { ConflictSides } from './git/conflict-sides.js';

// 逐行 / 按块暂存
export {
  parsePatchHunks,
  buildPartialPatch,
  getPartialPatch,
  applyPartialStage,
} from './git/staging-patch.js';
export type {
  PartialStageSection,
  PartialStageSelection,
  ParsedPatch,
  ParsedPatchHunk,
} from './git/staging-patch.js';

// 交互式变基
export { getRebasePlan, executeInteractiveRebase } from './git/interactive-rebase.js';
export type { RebaseAction, RebaseCommit, RebasePlanEntry } from './git/interactive-rebase.js';

// 分支更新（对齐 IDEA Update Branch / Pull into Current）
export {
  resolveBranchUpdateMethod,
  updateBranches,
  pullRemoteIntoCurrent,
} from './git/update.js';
export type {
  UpdateMode,
  ResolvedUpdateMethod,
  UpdateMethodSource,
  BranchUpdateStatus,
  BranchUpdateLocation,
  BranchUpdateReason,
  BranchUpdateResultItem,
  BranchUpdateReport,
  UpdateBranchesOptions,
} from './git/update.js';

// 类型定义
export type {
  OperationState,
  SequenceOperation,
  OperationProgress,
  ConflictDiff,
  ConflictDiffSide,
  GitResult,
  GitCommandOptions,
  Branch,
  FileStatus,
  FileChange,
  StatusResult,
  DiffLine,
  FileDiff,
  Commit,
  CommitDetail,
  BlameLine,
  Remote,
  Conflict,
  LogOptions,
  LogOrder,
  LogGrepMode,
  WorkspaceSection,
  WorkspaceDiffSection,
  WorkspaceFileEntry,
  WorkspaceStatus,
  SmartCheckoutResult,
  StashInfo,
} from './git/types.js';

export { GitError } from './git/types.js';

// ---- 便捷封装函数 ----

import { listBranches as _listBranches } from './git/branches.js';
import { getLog as _getLog, showCommit as _showCommit } from './git/log.js';
import { getCommitDiff as _getCommitDiff } from './git/diff.js';
import { getCommitParent as _getCommitParent } from './git/file-ops.js';
import type { Branch, Commit, CommitDetail, FileDiff } from './git/types.js';

/**
 * 获取所有分支（本地+远程）
 * @param cwd - 工作目录
 * @returns 分支列表
 */
export async function getBranches(cwd: string): Promise<Branch[]> {
  return _listBranches({ cwd });
}

/**
 * 获取提交历史
 * @param cwd - 工作目录
 * @param limit - 最大返回数量（默认 50）
 * @param branch - 分支名称（可选，按分支过滤日志）
 * @param path - 路径过滤（可选，单个路径或多个路径；多个路径为并集语义，
 *   仅返回触碰任一路径的提交）
 * @param skip - 跳过最近的若干条提交（分页用，默认 0）
 * @returns 提交列表
 */
export async function getCommitLog(cwd: string, limit: number = 50, branch?: string, path?: string | string[], skip: number = 0): Promise<Commit[]> {
  return _getLog({ maxCount: limit, skip, branch, path }, { cwd });
}

/**
 * 获取单个提交详情
 * @param cwd - 工作目录
 * @param commitHash - 提交哈希
 * @returns 提交详情
 */
export async function getCommitDetail(
  cwd: string,
  commitHash: string,
  ignoreWhitespace = false,
): Promise<CommitDetail | null> {
  return _showCommit(commitHash, { cwd }, ignoreWhitespace);
}

/**
 * 获取提交差异（基于提交哈希）
 * @param cwd - 工作目录
 * @param commitHash - 提交哈希
 * @returns 文件差异列表
 */
export async function getCommitFileDiffs(
  cwd: string,
  commitHash: string,
  ignoreWhitespace = false,
): Promise<FileDiff[]> {
  // 只取第一父提交（1 次 rev-list），再跑一次 diff（patch + numstat）：
  // 不再调用带 diffs 的 showCommit，避免整份提交差异被重复计算与解析
  const parent = await _getCommitParent(commitHash, { cwd }).catch(() => '');
  // 根提交没有父提交：传空串让 getCommitDiff 走 `git show`，否则变更文件永远是空的
  return _getCommitDiff(parent, commitHash, { cwd }, ignoreWhitespace);
}
