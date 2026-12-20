/**
 * Webview 请求处理器
 * 把 webview 发来的请求映射到 core 的 git 能力。
 * 本层只负责参数校验与调用，错误统一返回给 webview 由界面提示。
 */

import {
  addWorktree,
  checkout,
  checkoutNew,
  clearGitCommandLogs,
  createBranch,
  deleteBranch,
  deleteRemoteBranch,
  fetch,
  findMyBranches,
  getBranches,
  getGitCommandLogs,
  listTrackedFiles,
  listWorktrees,
  pruneWorktrees,
  removeWorktree,
  getCommitDetail,
  getCommitFileDiffs,
  getCommitLog,
  getStatus,
  pull,
  push,
  renameBranch,
  uncommitHead,
} from '@git-manage/core';
import { cherryPickCommit, revertCommit } from '../git-ops';
import type { RequestMethod, RequestParams } from './protocol';
import { debug, trace } from '../logger';

/**
 * 面板所需的本地存储
 * 收藏分支等数据与 git 仓库无关，存到扩展的 workspaceState，不写进仓库
 */
export interface WebviewStore {
  /** 读取收藏分支 */
  getFavorites(): string[];
  /** 保存收藏分支 */
  setFavorites(names: string[]): void;
}

/**
 * 处理一次请求
 * @param method 方法名
 * @param params 参数
 * @param root 仓库根目录
 * @returns 方法返回值
 */
export async function handleRequest(
  method: RequestMethod,
  params: RequestParams,
  root: string,
  store: WebviewStore,
): Promise<unknown> {
  const cwd = root;
  // 记录请求入口与参数，排查「操作无效」时首先看这里
  debug('handler', 'request', { method, params, root });

  return trace('handler', method, async () => {
  switch (method) {
    case 'getBranches':
      return getBranches(cwd);

    case 'getCommitLog': {
      // 路径过滤交给 git，避免只过滤已加载的少量提交
      // limit 为 0 或未指定时取全量（core 在不传 maxCount 时不会加 --max-count）
      const requested = optionalNonNegativeInt(params.limit, 'limit');
      // 未传或显式传 0 时使用安全默认值，避免一次拉取全量历史
      const limit = requested === undefined || requested === 0 ? DEFAULT_COMMIT_LOG_LIMIT : requested;
      const skip = optionalNonNegativeInt(params.skip, 'skip') ?? 0;
      if (limit > MAX_COMMIT_LOG_LIMIT) {
        throw new Error(`limit 超过上限：最多 ${MAX_COMMIT_LOG_LIMIT} 条，请使用分页加载`);
      }
      const branch = optionalString(params.branch, 'branch');
      const paths = optionalStringArray(params.paths, 'paths');
      return getCommitLog(cwd, limit, branch, paths, skip);
    }

    case 'getCommitDetail':
      return getCommitDetail(cwd, required(params.hash, 'hash'));

    case 'getCommitDiffs':
      return getCommitFileDiffs(cwd, required(params.hash, 'hash'));

    case 'getStatus':
      return getStatus({ cwd });

    case 'checkoutBranch':
      return checkout(required(params.branch, 'branch'), { cwd });

    case 'createBranch': {
      const name = required(params.name, 'name');
      return params.checkoutAfter === false
        ? createBranch(name, { cwd })
        : checkoutNew(name, { cwd });
    }

    case 'deleteBranch':
      return deleteBranch(required(params.name, 'name'), { cwd }, params.force === true);

    case 'deleteRemoteBranch':
      return deleteRemoteBranch(
        required(params.remote, 'remote'),
        required(params.name, 'name'),
        { cwd },
      );

    case 'renameBranch':
      return renameBranch(
        required(params.name, 'name'),
        required(params.newName, 'newName'),
        { cwd },
      );

    case 'cherryPick':
      return cherryPickCommit(required(params.hash, 'hash'), cwd);

    case 'revert':
      return revertCommit(required(params.hash, 'hash'), cwd);

    case 'undoCommit':
      return uncommitHead(required(params.hash, 'hash'), { cwd });

    case 'fetch':
      return fetch({ cwd });

    case 'pull':
      return pull({ cwd });

    case 'push':
      return push({ cwd });

    case 'getFavorites':
      return store.getFavorites();

    case 'saveFavorites': {
      const favorites = params.favorites === undefined
        ? []
        : optionalStringArray(params.favorites, 'favorites') ?? [];
      return store.setFavorites(favorites);
    }

    case 'getMyBranches':
      return findMyBranches({ cwd });

    case 'listFiles':
      // 路径树选择需要完整的已跟踪文件列表
      return listTrackedFiles(root);

    case 'getCommandLogs':
      return getGitCommandLogs(optionalNonNegativeInt(params.since, 'since') ?? 0);

    case 'clearCommandLogs':
      return clearGitCommandLogs();

    case 'listWorktrees':
      return listWorktrees({ cwd });

    case 'addWorktree':
      return addWorktree(
        required(params.path, 'path'),
        required(params.branchName, 'branchName'),
        false,
        undefined,
        { cwd },
      );

    case 'removeWorktree':
      return removeWorktree(required(params.path, 'path'), params.force === true, { cwd });

    case 'pruneWorktrees':
      return pruneWorktrees({ cwd });

    default: {
      // 穷尽检查：新增方法未实现时在编译期报错
      const never: never = method;
      throw new Error(`未实现的方法：${String(never)}`);
    }
  }
  });
}

/** 单次 getCommitLog 请求上限：防止一次性拉取超大历史撑爆内存/超时 */
const MAX_COMMIT_LOG_LIMIT = 5000;
/** 未指定 limit 时的默认条数 */
const DEFAULT_COMMIT_LOG_LIMIT = 200;

/**
 * 校验必填参数
 * @param value 参数值
 * @param field 字段名
 * @returns 参数值
 */
function required(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`缺少参数：${field}`);
  }
  return value;
}

/**
 * 可选字符串参数校验：未提供返回 undefined，类型不符抛出可读错误
 * @param value 原始参数
 * @param field 字段名
 * @returns 字符串或 undefined
 */
function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`参数类型错误：${field}`);
  return value;
}

/**
 * 可选非负整数参数校验
 * @param value 原始参数
 * @param field 字段名
 * @returns 整数或 undefined
 */
function optionalNonNegativeInt(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`参数类型错误：${field}`);
  }
  return value;
}

/**
 * 可选字符串数组参数校验（不能含非字符串项）
 * @param value 原始参数
 * @param field 字段名
 * @returns 字符串数组或 undefined
 */
function optionalStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`参数类型错误：${field}`);
  }
  return value as string[];
}
