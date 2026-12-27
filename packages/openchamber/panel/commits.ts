/**
 * 提交历史分页
 * 面板一次只取一页提交，底部「加载更多」按 skip 继续取，
 * 作者 / 日期过滤在普通列表上仍作用在已加载的集合上；
 * 「在全部历史中搜索」把这些条件改为服务端过滤（grep / author / since / until）。
 * 日志选项（排序 / 仅第一父 / 隐藏合并）随每一次请求下发，分页、分支 / 路径过滤与搜索口径一致。
 */

import { getState } from './state';
import type { CommitInfo, LogDisplayOptions } from './state';
import type { LogQueryOptions, ServiceClient } from './service';

/** 每页提交条数 */
export const COMMIT_PAGE_SIZE = 50;

/** 一页提交及是否还有下一页 */
export interface CommitPage {
  commits: CommitInfo[];
  hasMore: boolean;
}

/** 全历史搜索条件（服务端过滤字段） */
export type HistorySearchQuery = Pick<
  LogQueryOptions,
  'grep' | 'grepMode' | 'grepIgnoreCase' | 'author' | 'since' | 'until'
>;

/** 拉取提交历史时使用的查询条件 */
export interface CommitQuery {
  /** 日志选项（排序 / 仅第一父 / 隐藏合并）；缺省沿用面板当前状态里的日志选项 */
  log?: LogDisplayOptions;
  /** 全历史搜索条件；缺省不带（普通列表） */
  search?: HistorySearchQuery;
}

/** 把日志显示选项转成服务端查询字段（三项总是显式下发，便于断言与排障） */
export function toLogQuery(log: LogDisplayOptions): LogQueryOptions {
  return {
    order: log.order,
    firstParent: log.firstParent,
    noMerges: log.noMerges,
  };
}

/** 面板当前状态下的默认查询：沿用日志选项、不带全历史搜索条件 */
export function currentCommitQuery(): CommitQuery {
  return { log: getState().logOptions };
}

/**
 * 拉取一页提交历史
 * @param service - service 客户端
 * @param directory - 仓库目录
 * @param options.branch - 分支过滤（可选）
 * @param options.paths - 路径过滤（可选，服务端 pathspec）
 * @param options.skip - 跳过条数（分页用，默认 0）
 * @param options.pageSize - 每页条数（默认 COMMIT_PAGE_SIZE）
 * @param options.query - 查询条件（可选；缺省沿用面板当前的日志选项，不带全历史搜索条件）
 * @returns 本页提交与是否还有下一页
 */
export async function fetchCommitPage(
  service: ServiceClient,
  directory: string,
  options: {
    branch?: string;
    paths?: string[];
    skip?: number;
    pageSize?: number;
    query?: CommitQuery;
  } = {},
): Promise<CommitPage> {
  const pageSize = options.pageSize ?? COMMIT_PAGE_SIZE;
  const skip = options.skip ?? 0;
  // 未显式传入时沿用面板当前的日志选项：分页、分支 / 路径过滤、刷新与全历史搜索都带同一组选项
  const query: CommitQuery = options.query ?? currentCommitQuery();
  const raw = await service.getLog(directory, options.branch, options.paths, pageSize + 1, skip, {
    ...toLogQuery(query.log ?? getState().logOptions),
    ...(query.search ?? {}),
  });
  return {
    commits: raw.slice(0, pageSize),
    hasMore: raw.length > pageSize,
  };
}
