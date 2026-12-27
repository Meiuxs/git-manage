/**
 * Service 调用封装
 * 封装与 OpenChamber service 的通信
 */

// SDK 实际导出的宿主类型是 HostClient（含 serviceRequest 方法），不存在 Host 导出
import type { HostClient } from "@openchamber/sdk";
import type {
  Branch,
  CommitInfo,
  FileDiff,
  GitStatusResult,
  WorkspaceDiffSection,
  WorkspaceStatus,
} from "./state";

/** 更新模式：auto 按 git 配置解析 */
export type UpdateMode = 'auto' | 'merge' | 'rebase';

/** 实际执行的更新方式 */
export type ResolvedUpdateMethod = 'merge' | 'rebase';

/** 分支更新失败原因（与 core 对齐） */
export type BranchUpdateReason =
  | 'no-upstream'
  | 'no-branch'
  | 'fetch-failed'
  | 'upstream-missing'
  | 'not-ready'
  | 'conflict'
  | 'diverged'
  | 'local-changes'
  | 'worktree-missing'
  | 'failed';

/** 单个分支的更新结果（与 core BranchUpdateResultItem 对齐） */
export interface BranchUpdateResultItem {
  branch: string;
  status: 'updated' | 'up-to-date' | 'failed';
  location: 'current' | 'worktree' | 'ref';
  method: ResolvedUpdateMethod;
  worktreePath?: string;
  reason?: BranchUpdateReason;
  message?: string;
  conflicts?: string[];
}

/** 批量更新报告 */
export interface BranchUpdateReport {
  results: BranchUpdateResultItem[];
}

/** service 调用结果 */
export interface ServiceResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

/** 分支上游跟踪信息 */
export interface BranchUpstream {
  remote: string;
  branch: string;
}

/** git 命令日志条目（与 core 的 GitCommandLog 对齐） */
export interface GitCommandLogEntry {
  /** 自增序号 */
  id: number;
  /** 执行时刻（毫秒时间戳） */
  startedAt: number;
  /** 耗时（毫秒） */
  durationMs: number;
  /** 完整命令文本（含 git 前缀） */
  command: string;
  /** 工作目录 */
  cwd: string;
  /** 退出码 */
  exitCode: number;
  /** 是否成功 */
  ok: boolean;
  /** 标准输出 */
  stdout: string;
  /** 标准错误 */
  stderr: string;
}

/**
 * 删除分支响应（携带还原所需数据）
 * kind 按删除路由判定：local=本地分支删除，remote=push --delete 远程删除
 */
export interface DeleteBranchResult {
  success: true;
  kind: 'local' | 'remote';
  tip: string;
  upstream: BranchUpstream | null;
  canDeleteTracking: boolean;
}

/** 智能签出响应 */
export interface SmartCheckoutResult {
  success: true;
  /** 恢复未提交改动后产生合并冲突的文件路径 */
  conflicts: string[];
  /** 是否暂存并恢复了已跟踪文件的未提交改动 */
  stashed: boolean;
  /** 存在冲突或恢复失败时保留在 stash 栈中的提交哈希 */
  stashRef?: string;
}

/** 创建 service 客户端 */
export function createServiceClient(host: HostClient) {
  /**
   * 通用 service 调用
   */
  async function serviceCall<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const result = await host.serviceRequest({
      method: 'POST',
      path: `/${path}`,
      body: JSON.stringify(body),
    });

    if (result.status !== 200) {
      throw new Error(result.body);
    }

    try {
      return JSON.parse(result.body) as T;
    } catch {
      throw new Error(`解析响应失败: ${result.body}`);
    }
  }

  /**
   * 带错误处理的 service 调用
   */
  async function safeServiceCall<T>(
    path: string, 
    body: Record<string, unknown>
  ): Promise<ServiceResult<T>> {
    try {
      const data = await serviceCall<T>(path, body);
      return { success: true, data };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error(`[git-manager] ${path} 调用失败:`, error);
      return { success: false, error };
    }
  }

  /** 长耗时任务轮询间隔 */
  const JOB_POLL_INTERVAL_MS = 800;
  /** 长耗时任务最长等待时间，与 service 进程内超时保持一致 */
  const JOB_TIMEOUT_MS = 10 * 60 * 1000;

  /** 轮询等待的延时不阻塞面板其他请求 */
  const delay = (ms: number): Promise<void> => new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

  /**
   * 启动 service 侧后台任务并等待完成
   * 宿主对普通 service 调用的超时是 20 秒，fetch/pull/push/rebase 在慢网络或大仓库上
   * 会超过该限制；这些操作改为立即返回任务 id，再轮询状态
   * @param path - 任务路由（不含前导斜杠）
   * @param body - 任务参数
   * @returns 任务完成时的 result（service 未返回 result 时为 undefined）
   */
  async function runJob<T = void>(path: string, body: Record<string, unknown>): Promise<T | undefined> {
    const started = await host.serviceRequest({
      method: 'POST',
      path: `/${path}`,
      body: JSON.stringify(body),
    });
    if (started.status !== 202) {
      throw new Error(started.body);
    }

    let jobId: string;
    try {
      jobId = (JSON.parse(started.body) as { jobId: string }).jobId;
    } catch {
      throw new Error(`解析任务响应失败: ${started.body}`);
    }

    const deadline = Date.now() + JOB_TIMEOUT_MS;
    for (;;) {
      const poll = await host.serviceRequest({
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId }),
      });
      if (poll.status !== 200) {
        throw new Error(poll.body);
      }
      let status: { state: 'running' | 'done' | 'failed'; error?: string; result?: T };
      try {
        status = JSON.parse(poll.body) as typeof status;
      } catch {
        throw new Error(`解析任务状态失败: ${poll.body}`);
      }
      if (status.state === 'done') return status.result;
      if (status.state === 'failed') {
        throw new Error(status.error || `git ${path} 执行失败`);
      }
      if (Date.now() >= deadline) break;
      await delay(JOB_POLL_INTERVAL_MS);
    }
    throw new Error(`git ${path} 等待超时`);
  }

  // ── 分支相关 API ──

  /** 获取「我的分支」（独有提交全部由当前作者创作的分支） */
  async function getMyBranches(directory: string) {
    return serviceCall<string[]>('git-my-branches', { directory });
  }

  /** 获取分支列表 */
  async function getBranches(directory: string): Promise<Branch[]> {
    return serviceCall<Branch[]>('git-branches', { directory });
  }

  /** 切换分支（不改动 stash；工作区改动由 Git 自行携带或拦截） */
  async function checkoutBranch(directory: string, branch: string) {
    await serviceCall('git-checkout', { directory, branch });
  }

  /** 智能签出分支：携带未提交改动切换，可能产生冲突并保留 stash */
  async function smartCheckoutBranch(directory: string, branch: string): Promise<SmartCheckoutResult> {
    return serviceCall<SmartCheckoutResult>('git-checkout-smart', { directory, branch });
  }

  /** 合并分支 */
  async function mergeBranch(directory: string, branch: string) {
    return serviceCall('git-merge', { directory, branch });
  }

  /** 放弃当前合并（回滚 merge 状态到合并前） */
  async function abortMerge(directory: string) {
    return serviceCall('git-merge-abort', { directory });
  }

  /** 继续合并（解决冲突并暂存后） */
  async function continueMerge(directory: string) {
    return serviceCall('git-merge-continue', { directory });
  }

  /**
   * 删除分支
   * @param directory - 仓库目录
   * @param branch - 分支名称
   * @param force - 是否强制删除（true 跳过合并预检；不传时 JSON.stringify 会丢弃该键）
   * @returns 删除结果，含还原所需数据（kind/tip/upstream/canDeleteTracking）
   */
  async function deleteBranch(
    directory: string,
    branch: string,
    force?: boolean
  ): Promise<DeleteBranchResult> {
    return serviceCall<DeleteBranchResult>('git-delete-branch', { directory, branch, force });
  }

  /**
   * 还原已删除的本地分支（按删除前捕获的 tip 重建，可选恢复 upstream）
   * @param directory - 仓库目录
   * @param branch - 分支名称
   * @param tip - 删除前的分支 tip（提交哈希）
   * @param upstream - 上游分支（可选；省略或为空时请求体不带 upstream 键）
   */
  async function restoreBranch(
    directory: string,
    branch: string,
    tip: string,
    upstream?: BranchUpstream | null
  ): Promise<{ success: boolean }> {
    return serviceCall<{ success: boolean }>('git-restore-branch', {
      directory,
      branch,
      tip,
      // undefined/null 不携带该键，与"省略 upstream"语义一致
      ...(upstream ? { upstream } : {}),
    });
  }

  /**
   * 删除远程分支
   * @param directory - 仓库目录
   * @param remote - 远程仓库名称（如 origin）
   * @param branch - 远程分支名称（远程名首段之后的剩余部分）
   */
  async function deleteRemoteBranch(
    directory: string,
    remote: string,
    branch: string
  ): Promise<{ success: boolean }> {
    return serviceCall<{ success: boolean }>('git-delete-remote-branch', { directory, remote, branch });
  }

  /**
   * 创建并切换到新分支
   * @param startPoint 起点提交（可选）：右键选中提交时基于该提交创建，省略则基于当前 HEAD
   */
  async function checkoutNewBranch(directory: string, name: string, startPoint?: string) {
    return serviceCall('git-checkout-new', { directory, name, startPoint });
  }

  /**
   * 创建新分支(仅创建，不切换)
   * @param startPoint 起点提交（可选）：选中提交时基于该提交建分支，省略则基于当前 HEAD
   */
  async function createNewBranch(directory: string, name: string, startPoint?: string) {
    return serviceCall('git-create-branch', { directory, name, startPoint });
  }

  /** 调试日志：上报事件到 service 落盘排查链路，失败静默不影响业务 */
  async function debugLog(event: string, data: Record<string, unknown> = {}): Promise<void> {
    try {
      await serviceCall('git-debug-log', { event, data });
    } catch {
      // 日志通道失败静默
    }
  }

  /** 重命名分支 */
  async function renameBranch(directory: string, oldName: string, newName: string) {
    return serviceCall('git-rename-branch', { directory, oldName, newName });
  }

  /** 列出仓库标签 */
  async function getTags(directory: string): Promise<Array<{ name: string; commit: string }>> {
    return serviceCall<Array<{ name: string; commit: string }>>('git-tags', { directory });
  }

  /** 在指定提交上创建标签 */
  async function createTag(directory: string, name: string, hash: string) {
    return serviceCall('git-tag-create', { directory, name, hash });
  }

  /** 删除标签 */
  async function deleteTag(directory: string, name: string) {
    return serviceCall('git-tag-delete', { directory, name });
  }

  /** 检出标签（分离 HEAD） */
  async function checkoutTag(directory: string, name: string) {
    return serviceCall('git-tag-checkout', { directory, name });
  }

  /** 变基到指定分支 */
  async function rebaseBranch(directory: string, branch: string) {
    await runJob('git-rebase', { directory, branch });
  }

  /** 中止变基 */
  async function rebaseAbort(directory: string) {
    return serviceCall('git-rebase-abort', { directory });
  }

  /** 继续变基 */
  async function rebaseContinue(directory: string) {
    await runJob('git-rebase-continue', { directory });
  }

  /**
   * 更新本地分支（fetch 后 merge/rebase；其它 worktree 与未检出分支仅 fast-forward）
   * @param directory 仓库目录
   * @param branches 本地分支名列表
   * @param mode 更新模式，auto 按 git 配置解析
   */
  async function updateBranches(
    directory: string,
    branches: string[],
    mode: UpdateMode = 'auto',
  ): Promise<BranchUpdateReport> {
    const report = await runJob<BranchUpdateReport>('git-update-branch', { directory, branches, mode });
    return report ?? { results: [] };
  }

  /**
   * 将远程分支以 merge/rebase 方式拉取到当前分支
   * @param directory 仓库目录
   * @param remote 远程名
   * @param branch 远程分支名（不含远程名前缀）
   * @param mode merge 或 rebase
   */
  async function pullIntoCurrent(
    directory: string,
    remote: string,
    branch: string,
    mode: ResolvedUpdateMethod,
  ): Promise<BranchUpdateReport> {
    const report = await runJob<BranchUpdateReport>('git-pull-into-current', {
      directory,
      remote,
      branch,
      mode,
    });
    return report ?? { results: [] };
  }

  /** Cherry-pick */
  async function cherryPick(directory: string, hash: string) {
    return serviceCall('git-cherry-pick', { directory, hash });
  }

  // ── 暂存操作 API ──

  /** 暂存更改 */
  async function stash(directory: string) {
    return serviceCall('git-stash-now', { directory });
  }

  // ── 远程操作 API ──

  /** 从远程获取最新引用（fetch origin --prune） */
  async function fetch(directory: string) {
    await runJob('git-fetch', { directory });
  }

  /** 拉取远程分支 */
  async function pull(directory: string) {
    await runJob('git-pull', { directory });
  }

  /** 推送到远程 */
  async function push(
    directory: string,
    options: { remote?: string; branch?: string; localBranch?: string; setUpstream?: boolean } = {},
  ): Promise<void> {
    await runJob('git-push', { directory, ...options });
  }

  /** 强制推送到远程 */
  async function forcePush(directory: string) {
    await runJob('git-force-push', { directory });
  }

  // ── 提交相关 API ──

  /**
   * 获取提交日志
   * @param directory - 仓库目录
   * @param branch - 分支名称（可选）
   * @param paths - 路径过滤（可选，多选时为 pathspec 数组，按并集过滤；
   *   不传时 JSON.stringify 会丢弃该键，请求体不含 path）
   * @param limit - 单页条数（不传由 service 使用默认值 50）
   * @param skip - 跳过的条数（分页用，默认 0）
   */
  async function getLog(directory: string, branch?: string, paths?: string[], limit?: number, skip?: number) {
    return serviceCall<{ hash: string; shortHash: string; message: string; authorName: string; authorEmail: string; date: string; parents: string[] }[]>(
      'git-log',
      { directory, branch, path: paths, limit, skip }
    );
  }

  /** 获取仓库已跟踪文件列表（IDEA 风格路径多选的数据源） */
  async function listFiles(directory: string) {
    return serviceCall<string[]>(
      'git-files',
      { directory }
    );
  }

  /** 获取提交详情（core 同时返回 diffs，面板直接复用，不再额外请求 git-commit-diffs） */
  async function getCommitDetail(directory: string, hash: string, ignoreWhitespace = false) {
    return serviceCall<CommitInfo & { diffs?: FileDiff[] }>('git-commit-detail', {
      directory,
      hash,
      ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
    });
  }

  /** 获取提交差异 */
  async function getCommitDiffs(directory: string, hash: string, ignoreWhitespace = false) {
    return serviceCall<FileDiff[]>('git-commit-diffs', {
      directory,
      hash,
      ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
    });
  }

  /** 与本地（工作区）比较差异：比较指定提交与当前工作区的差异 */
  async function diffVsLocal(directory: string, hash: string, ignoreWhitespace = false): Promise<FileDiff[]> {
    return serviceCall<FileDiff[]>('git-diff-vs-local', {
      directory,
      hash,
      ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
    });
  }

  /**
   * 获取单个文件的差异
   * @param directory - 仓库目录
   * @param path - 文件路径（仓库内相对路径）
   * @param from - 起始版本（父提交；根提交传空串）
   * @param to - 结束版本（传空串表示与工作区比较）
   * @param oldPath - 重命名/复制前的路径（可选，用于正确识别 rename）
   */
  async function getFileDiff(
    directory: string,
    path: string,
    from: string,
    to: string,
    oldPath?: string,
    ignoreWhitespace = false,
    fullContext = false,
  ): Promise<FileDiff> {
    return serviceCall<FileDiff>('git-file-diff', {
      directory,
      path,
      from,
      to,
      ...(oldPath ? { oldPath } : {}),
      ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
      ...(fullContext ? { fullContext: true } : {}),
    });
  }

  /**
   * 读取文件在指定版本下的内容
   * @param directory - 仓库目录
   * @param path - 文件路径
   * @param revision - 提交/分支/标签
   */
  async function getFileContent(
    directory: string,
    path: string,
    revision: string,
  ): Promise<{ content: string; binary: boolean; truncated: boolean }> {
    return serviceCall('git-file-content', { directory, path, revision });
  }

  /**
   * 读取文件截止到指定版本的提交历史
   * @param directory - 仓库目录
   * @param path - 文件路径
   * @param revision - 截止版本
   * @param limit - 条数上限
   */
  async function getFileHistory(
    directory: string,
    path: string,
    revision: string,
    limit = 50,
  ): Promise<CommitInfo[]> {
    return serviceCall<CommitInfo[]>('git-file-history', { directory, path, revision, limit });
  }

  /**
   * 获取单个文件的 patch 文本
   * @param directory - 仓库目录
   * @param path - 文件路径
   * @param from - 起始版本
   * @param to - 结束版本
   * @param oldPath - 重命名前的路径（可选）
   */
  async function getFilePatch(
    directory: string,
    path: string,
    from: string,
    to: string,
    oldPath?: string,
  ): Promise<{ patch: string }> {
    return serviceCall<{ patch: string }>('git-file-patch', {
      directory,
      path,
      from,
      to,
      ...(oldPath ? { oldPath } : {}),
    });
  }

  /**
   * 用指定版本覆盖工作区/暂存区中的文件
   * @param directory - 仓库目录
   * @param path - 文件路径
   * @param revision - 版本
   */
  async function checkoutFile(directory: string, path: string, revision: string) {
    return serviceCall<{ success: boolean }>('git-file-checkout', { directory, path, revision });
  }

  /**
   * 回滚指定提交对该文件的修改（还原本地工作区，不改写历史）
   * @param directory - 仓库目录
   * @param path - 文件路径
   * @param hash - 提交哈希
   * @param oldPath - 重命名前的路径（可选）
   */
  async function revertFile(
    directory: string,
    path: string,
    hash: string,
    oldPath?: string,
  ) {
    return serviceCall<{ success: boolean }>('git-file-revert', {
      directory,
      path,
      hash,
      ...(oldPath ? { oldPath } : {}),
    });
  }

  /**
   * 按文件摘取提交改动到工作区
   * @param directory - 仓库目录
   * @param path - 文件路径
   * @param hash - 提交哈希
   * @param oldPath - 重命名前的路径（可选）
   */
  async function applyFileChanges(
    directory: string,
    path: string,
    hash: string,
    oldPath?: string,
  ) {
    return serviceCall<{ success: boolean }>('git-file-apply', {
      directory,
      path,
      hash,
      ...(oldPath ? { oldPath } : {}),
    });
  }

  /** 获取分支比较差异 */
  async function getBranchDiff(directory: string, from: string, to: string, ignoreWhitespace = false) {
    return serviceCall('git-branch-diff', {
      directory,
      from,
      to,
      ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
    });
  }

  /**
   * 查询提交的可编辑信息（是否 HEAD、是否合并提交）
   * @param directory 仓库目录
   * @param hash 提交哈希
   */
  async function getCommitEditInfo(directory: string, hash: string) {
    return serviceCall<{ isHead: boolean; isMerge: boolean }>('git-commit-edit-info', { directory, hash });
  }

  /**
   * 修改提交信息
   * @param directory 仓库目录
   * @param hash 提交哈希
   * @param message 新提交信息
   */
  async function rewordCommit(directory: string, hash: string, message: string) {
    return serviceCall('git-reword-commit', { directory, hash, message });
  }

  /**
   * 删除提交
   * @param directory 仓库目录
   * @param hash 提交哈希
   */
  async function dropCommit(directory: string, hash: string) {
    return serviceCall('git-drop-commit', { directory, hash });
  }

  /**
   * 推送当前分支至指定提交
   * @param directory 仓库目录
   * @param hash 提交哈希
   * @param branch 当前分支名
   */
  async function pushUpTo(directory: string, hash: string, branch: string) {
    return serviceCall<{ success: boolean; ref: string }>('git-push-up-to', { directory, hash, branch });
  }

  /**
   * 列出 worktree
   * @param directory 仓库目录
   */
  async function listWorktrees(directory: string) {
    return serviceCall<Array<{
      path: string;
      head: string;
      branch: string | null;
      bare: boolean;
      detached: boolean;
      locked: string | null;
      isMain: boolean;
    }>>('git-worktree-list', { directory });
  }

  /**
   * 创建 worktree
   * @param directory 仓库目录
   * @param path 目标路径
   * @param branch 分支名
   * @param createBranch 是否新建分支
   * @param startPoint 新建分支的起点
   */
  async function addWorktree(
    directory: string,
    path: string,
    branch: string,
    createBranch: boolean,
    startPoint?: string,
  ) {
    return serviceCall('git-worktree-add', { directory, path, branch, createBranch, startPoint });
  }

  /**
   * 移除 worktree
   * @param directory 仓库目录
   * @param path worktree 路径
   * @param force 是否强制移除
   */
  async function removeWorktree(directory: string, path: string, force: boolean) {
    return serviceCall('git-worktree-remove', { directory, path, force });
  }

  /**
   * 清理失效的 worktree 记录
   * @param directory 仓库目录
   */
  async function pruneWorktrees(directory: string) {
    return serviceCall('git-worktree-prune', { directory });
  }

  /**
   * 获取 git 命令日志（增量）
   * @param directory 仓库目录；传空则返回全部仓库的日志
   * @param since 只返回 id 大于该值的记录
   */
  async function getCommandLogs(directory: string, since: number): Promise<GitCommandLogEntry[]> {
    return serviceCall<GitCommandLogEntry[]>('git-command-logs', { directory, since });
  }

  /** 清空 git 命令日志 */
  async function clearCommandLogs(directory: string) {
    return serviceCall('git-command-logs-clear', { directory });
  }

  /** 重置分支 */
  async function reset(directory: string, hash: string, mode: 'soft' | 'mixed' | 'hard') {
    return serviceCall('git-reset', { directory, hash, mode });
  }

  /** 回滚提交 */
  async function revert(directory: string, hash: string) {
    return serviceCall('git-revert', { directory, hash });
  }

  /** 撤销提交 */
  async function undoCommit(directory: string, hash: string) {
    return serviceCall('git-undo-commit', { directory, hash });
  }

  // ── 状态相关 API ──

  /**
   * 检查工作区是否干净（有未提交改动时返回 false）
   * @param directory 仓库目录
   */
  async function isWorkingTreeClean(directory: string) {
    return serviceCall<boolean>('git-working-tree-clean', { directory });
  }

  /** 获取 Git 状态 */
  async function getStatus(directory: string) {
    return serviceCall<GitStatusResult>('git-status', { directory });
  }

  // ── 工作区（本地更改）相关 API ──

  /** 获取工作区状态快照（已暂存/未暂存列表、分支与 upstream 信息） */
  async function getWorkspaceStatus(directory: string): Promise<WorkspaceStatus> {
    return serviceCall<WorkspaceStatus>('git-workspace-status', { directory });
  }

  /**
   * 获取工作区单文件差异
   * @param directory - 仓库目录
   * @param path - 文件路径（仓库内相对路径）
   * @param section - 差异所在侧：staged / unstaged / untracked
   */
  async function getWorkspaceDiff(
    directory: string,
    path: string,
    section: WorkspaceDiffSection,
    oldPath?: string,
    ignoreWhitespace = false,
    fullContext = false,
  ): Promise<FileDiff> {
    // oldPath 只在重命名条目上传，避免改变普通请求体形状与多余校验
    const body: Record<string, unknown> = oldPath
      ? { directory, path, section, oldPath }
      : { directory, path, section };
    if (ignoreWhitespace) body.ignoreWhitespace = true;
    if (fullContext) body.fullContext = true;
    return serviceCall<FileDiff>('git-workspace-diff', body);
  }

  /** 暂存文件，返回操作后的最新工作区状态 */
  async function stageFiles(
    directory: string,
    paths: string[],
  ): Promise<{ success: true; status: WorkspaceStatus }> {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-stage', { directory, paths });
  }

  /** 取消暂存文件，返回操作后的最新工作区状态 */
  async function unstageFiles(
    directory: string,
    paths: string[],
  ): Promise<{ success: true; status: WorkspaceStatus }> {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-unstage', { directory, paths });
  }

  /** 丢弃文件改动（未跟踪文件为删除），返回操作后的最新工作区状态 */
  async function discardFiles(
    directory: string,
    paths: string[],
  ): Promise<{ success: true; status: WorkspaceStatus }> {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-discard', { directory, paths });
  }

  /** 暂存全部（走 git add -A，避免数千路径拼命令行） */
  async function stageAll(directory: string): Promise<{ success: true; status: WorkspaceStatus }> {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-stage', { directory, all: true });
  }

  /** 取消暂存全部（走 unstageAll，空仓库自动回退，且能正确处理 staged rename） */
  async function unstageAll(directory: string): Promise<{ success: true; status: WorkspaceStatus }> {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-unstage', { directory, all: true });
  }

  /** 创建提交（后台任务），成功时返回新提交哈希 */
  async function createCommit(
    directory: string,
    input: { subject: string; body?: string; amend?: boolean },
  ): Promise<{ hash: string } | undefined> {
    return runJob<{ hash: string }>('git-commit', { directory, ...input });
  }

  // ── 收藏相关 API ──

  /**
   * 读取旧版本写在仓库 .git 下的收藏（仅用于迁移）
   * 新版本收藏保存在扩展存储里，不再写仓库元数据
   */
  async function getLegacyFavorites(directory: string) {
    return serviceCall<string[]>('git-favorites-get', { directory });
  }

  // ── 仓库信息 API ──

  /**
   * 获取仓库变更标识（service 侧 fs.watch 监听 .git 变化的序号）
   * 序号变化说明外部执行了分支/标签/工作区等 git 操作
   */
  async function getRepoChangeId(directory: string): Promise<{ id: string | null }> {
    return serviceCall<{ id: string | null }>('git-change-id', { directory });
  }

  /** 检查是否是 Git 仓库 */
  async function isGitRepository(directory: string) {
    return serviceCall<boolean>('git-is-repo', { directory });
  }

  /**
   * 批量检查目录是否是可操作的 Git 工作区
   * bare 仓库、缺失目录与普通目录都返回 false
   */
  async function checkGitRepos(directories: string[]) {
    return serviceCall<Record<string, boolean>>('git-check-repos', { directories });
  }

  return {
    serviceCall,
    safeServiceCall,
    getBranches,
    getMyBranches,
    checkoutBranch,
    smartCheckoutBranch,
    mergeBranch,
    abortMerge,
    continueMerge,
    deleteBranch,
    restoreBranch,
    deleteRemoteBranch,
    checkoutNewBranch,
    createNewBranch,
    debugLog,
    renameBranch,
    getTags,
    createTag,
    deleteTag,
    checkoutTag,
    rebaseBranch,
    rebaseAbort,
    rebaseContinue,
    updateBranches,
    pullIntoCurrent,
    cherryPick,
    stash,
    fetch,
    pull,
    push,
    forcePush,
    getLog,
    listFiles,
    getCommitDetail,
    getCommitDiffs,
    diffVsLocal,
    getFileDiff,
    getFileContent,
    getFileHistory,
    getFilePatch,
    checkoutFile,
    revertFile,
    applyFileChanges,
    getBranchDiff,
    reset,
    listWorktrees,
    addWorktree,
    removeWorktree,
    pruneWorktrees,
    getCommandLogs,
    clearCommandLogs,
    revert,
    undoCommit,
    getCommitEditInfo,
    rewordCommit,
    dropCommit,
    pushUpTo,
    getStatus,
    isWorkingTreeClean,
    getWorkspaceStatus,
    getWorkspaceDiff,
    stageFiles,
    unstageFiles,
    discardFiles,
    stageAll,
    unstageAll,
    createCommit,
    getLegacyFavorites,
    getRepoChangeId,
    isGitRepository,
    checkGitRepos,
  };
}

/** 服务客户端类型 */
export type ServiceClient = ReturnType<typeof createServiceClient>;
