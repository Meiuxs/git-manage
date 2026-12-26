/**
 * 外部 Git 操作后的引用刷新与过期错误恢复
 *
 * 面板状态可能落后于真实仓库（例如在终端删除了分支/移除了 worktree）。
 * 这里集中处理：清理失效选中项、刷新分支/标签、广播 worktree 刷新事件，
 * 并识别 git 的「引用不存在」类错误，避免只展示原始 pathspec 报错。
 */

import { getState, setState, WORKTREES_REFRESH_EVENT, type Branch } from './state';
import type { ServiceClient } from './service';

/** 距上次刷新超过该时长后，执行写操作前先刷新引用 */
const STALE_THRESHOLD_MS = 60_000;

/**
 * 判断错误是否属于「本地引用/分支已过期或不存在」
 * @param message git 原始错误文本
 * @returns 是否需要自动刷新引用
 */
export function isStaleRefError(message: string): boolean {
  const text = message.toLowerCase();
  return [
    'did not match any file(s) known to git',
    'unknown revision or path not in the working tree',
    'not a valid object name',
    'no such branch',
    'no such ref',
    'invalid reference',
    'unknown revision',
    'no such remote ref',
  ].some(pattern => text.includes(pattern))
    || (text.includes('pathspec') && text.includes('did not match'));
}

/**
 * 把最新分支/标签快照写入状态，并清理已经失效的选中项
 * @param branches 最新分支列表
 * @param tags 最新标签列表；null 表示本次未获取
 */
export function applyRefSnapshot(
  branches: Branch[],
  tags: Array<{ name: string; commit: string }> | null,
): void {
  setState(s => {
    s.branches = branches;
    if (tags) s.tags = tags;
    if (s.selectedBranch && !branches.some(b => b.name === s.selectedBranch!.name)) {
      s.selectedBranch = null;
    }
    if (s.selectedBranches.size > 0) {
      const next = new Set([...s.selectedBranches].filter(name => branches.some(b => b.name === name)));
      if (next.size !== s.selectedBranches.size) s.selectedBranches = next;
    }
    const tagList = tags ?? s.tags ?? [];
    if (
      s.logBranch
      && !branches.some(b => b.name === s.logBranch)
      && !tagList.some(tg => tg.name === s.logBranch)
    ) {
      s.logBranch = null;
    }
    s.branchesError = false;
    s.lastRefreshedAt = Date.now();
  });
}

/**
 * 重新拉取分支与标签并更新状态，同时广播 worktree 刷新事件
 * @param service 服务客户端
 * @param directory 仓库目录
 * @returns 是否刷新成功
 */
export async function refreshRepositoryRefs(
  service: ServiceClient,
  directory: string,
): Promise<boolean> {
  try {
    const branches = await service.getBranches(directory);
    let tags: Array<{ name: string; commit: string }> | null = null;
    if (typeof service.getTags === 'function') {
      tags = await service.getTags(directory).catch(() => null);
    }
    applyRefSnapshot(branches, tags);
    window.dispatchEvent(new Event(WORKTREES_REFRESH_EVENT));
    return true;
  } catch {
    return false;
  }
}

/**
 * 写操作前保护：上次刷新已超过阈值时先刷新引用，降低基于旧列表操作的概率
 * @param service 服务客户端
 * @param directory 仓库目录
 */
export async function ensureFreshRefs(
  service: ServiceClient,
  directory: string,
): Promise<void> {
  const last = getState().lastRefreshedAt;
  if (!last) return;
  if (Date.now() - last < STALE_THRESHOLD_MS) return;
  await refreshRepositoryRefs(service, directory);
}
