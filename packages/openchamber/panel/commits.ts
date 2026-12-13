/**
 * 提交历史分页
 * 面板一次只取一页提交，底部「加载更多」按 skip 继续取，
 * 搜索/作者/日期过滤仍作用在已加载的集合上。
 */

import type { CommitInfo } from './state';
import type { ServiceClient } from './service';

/** 每页提交条数 */
export const COMMIT_PAGE_SIZE = 50;

/** 一页提交及是否还有下一页 */
export interface CommitPage {
  commits: CommitInfo[];
  hasMore: boolean;
}

/**
 * 拉取一页提交历史
 * @param service - service 客户端
 * @param directory - 仓库目录
 * @param options.branch - 分支过滤（可选）
 * @param options.paths - 路径过滤（可选，服务端 pathspec）
 * @param options.skip - 跳过条数（分页用，默认 0）
 * @param options.pageSize - 每页条数（默认 COMMIT_PAGE_SIZE）
 * @returns 本页提交与是否还有下一页
 */
export async function fetchCommitPage(
  service: ServiceClient,
  directory: string,
  options: { branch?: string; paths?: string[]; skip?: number; pageSize?: number } = {},
): Promise<CommitPage> {
  const pageSize = options.pageSize ?? COMMIT_PAGE_SIZE;
  const skip = options.skip ?? 0;
  // 多取一条判断是否还有下一页，避免为了 hasMore 再发一次请求
  const raw = await service.getLog(directory, options.branch, options.paths, pageSize + 1, skip);
  return {
    commits: raw.slice(0, pageSize),
    hasMore: raw.length > pageSize,
  };
}
