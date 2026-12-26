/**
 * 错误提示工具
 * 统一「操作失败必须让用户看到」的处理：把 git 原始错误归类成可读文案，并通过宿主 toast 展示。
 *
 * 背景：历史上多处 catch 只写 console.error，用户点击后界面毫无反应，误以为「功能坏了」。
 * 凡是由用户动作触发、且用户期待结果的操作，失败一律经 showOperationError 提示。
 */

import type { HostClient } from '@openchamber/sdk';
import { host } from '../host';
import { t } from '../i18n';

/** 操作失败 toast 的展示内容与可复制原文 */
export interface OperationErrorToast {
  /** 面向用户的友好提示（已知错误不暴露原始 stderr） */
  message: string;
  /** 可复制内容：已知错误仅复制原始输出，未知错误复制完整提示 */
  copy: true | { text: string };
}

/**
 * 按错误内容归类 git/远程操作失败原因
 * @param message 原始错误信息
 * @returns 用于提示的文案键；无法归类时返回 null
 */
export function classifyGitError(message: string): string | null {
  const text = message.toLowerCase();
  if (text.includes('untracked working tree files would be overwritten')) return 'op.untrackedWouldBeOverwritten';
  if (text.includes('conflict') || text.includes('merge conflict')) return 'op.conflict';
  if (text.includes('update_in_progress') || text.includes('another branch update is already running')) {
    return 'op.updateInProgress';
  }
  if (
    text.includes('authentication failed')
    || text.includes('could not read username')
    || text.includes('permission denied')
    || text.includes('access denied')
    || text.includes('host key verification failed')
    || text.includes('401')
    || text.includes('403')
  ) return 'op.authFailed';
  if (
    text.includes('could not resolve host')
    || text.includes('connection refused')
    || text.includes('connection timed out')
    || text.includes('network is unreachable')
    || text.includes('failed to connect')
    || text.includes('no route to host')
    || text.includes('operation timed out')
  ) return 'op.unreachable';
  // SSH/传输层错误：连接被对端关闭、无法访问仓库等（避免把整段 stderr 直接甩给用户）
  if (
    text.includes('connection closed')
    || text.includes('connection reset')
    || text.includes('connection aborted')
    || text.includes('could not read from remote repository')
    || text.includes('kex_exchange_identification')
    || text.includes('ssh: connect')
    || text.includes('remote end hung up unexpectedly')
  ) return 'op.remoteAccessFailed';
  if (
    text.includes('does not appear to be a git repository')
    || text.includes('no such remote')
    || text.includes('repository not found')
    || text.includes('repository does not exist')
    || text.includes('returned error: 404')
  ) return 'op.remoteNotFound';
  if (text.includes('rejected') || text.includes('non-fast-forward')) return 'op.rejected';
  return null;
}

/**
 * 将原始错误格式化为友好的 toast 内容
 *
 * 已知错误只展示归类文案，原始输出放入 copy 供排查；未知错误保留兜底前缀与原文。
 * @param message 原始错误信息
 * @param fallbackKey 兜底文案键（如操作失败）
 * @returns 展示文案与可复制原文
 */
export function formatOperationError(message: string, fallbackKey: string): OperationErrorToast {
  const reasonKey = classifyGitError(message);
  if (reasonKey) {
    return {
      message: t(reasonKey),
      copy: { text: message },
    };
  }
  // 兜底只展示可读文案，原始 git/SSH 输出放入 copy，避免把整段 stderr 直接甩给用户
  return {
    message: t(fallbackKey),
    copy: { text: message },
  };
}

/**
 * 归类提交失败原因，返回「原因 + 下一步」文案
 * @param message git 原始错误
 * @returns 面向用户的提交失败说明
 */
export function classifyCommitError(message: string): string {
  const text = message.toLowerCase();
  if (
    text.includes('nothing to commit')
    || text.includes('no changes added to commit')
    || text.includes('nothing added to commit')
  ) {
    return t('workspace.commitNothing');
  }
  if (
    text.includes('please tell me who you are')
    || text.includes('unable to auto-detect email address')
    || text.includes('user.email')
    || text.includes('author identity unknown')
  ) {
    return t('workspace.commitIdentity');
  }
  if (text.includes('index.lock') || (text.includes('unable to create') && text.includes('.lock'))) {
    return t('workspace.commitLocked');
  }
  const reasonKey = classifyGitError(message);
  if (reasonKey) return t(reasonKey);
  return t('workspace.hookFailed');
}

/**
 * 判断普通签出是否因「已跟踪文件有未提交改动」被拦截
 *
 * 这类失败可以改用智能签出携带改动；未跟踪文件会被覆盖的情况不在此列，
 * 因为未跟踪文件没有共同祖先，无法做三方合并。
 * @param message git 原始错误信息
 * @returns 可尝试智能签出返回 true
 */
export function isTrackedDirtyCheckoutError(message: string): boolean {
  const text = message.toLowerCase();
  if (text.includes('untracked working tree files would be overwritten')) return false;
  return text.includes('your local changes to the following files would be overwritten')
    || text.includes('please commit your changes or stash them before you switch branches')
    || text.includes('本地修改将被检出操作覆盖')
    || text.includes('本地修改將被檢出操作覆蓋');
}

/**
 * 归类创建分支失败原因，用于给出可读的简短提示
 * @param message git 原始错误
 * @returns 文案键
 */
export function classifyCreateBranchError(message: string): string {
  const text = message.toLowerCase();
  // 工作区改动会被 checkout 覆盖时 git 拒绝建分支
  if (text.includes('would be overwritten') || text.includes('please commit your changes')) {
    return 'op.branchDirtyWorkingTree';
  }
  if (text.includes('already exists')) return 'op.branchExists';
  if (text.includes('not a valid branch name') || text.includes('invalid branch name')) {
    return 'op.branchInvalidName';
  }
  return 'op.branchCreateGeneric';
}

/**
 * 从任意异常中取出可读文本
 * @param error 异常
 * @returns 错误文本
 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 向用户展示操作失败提示
 * 已知类型给出归类文案，未知类型附带原始错误；两者都保留原文供复制排查
 * @param error 捕获到的异常
 * @param fallbackKey 兜底文案键（如操作名 + 失败）
 * @param logPrefix 日志前缀，便于按模块过滤
 * @param event 日志事件名
 * @param hostClient 宿主客户端；组件已通过参数接收 host 时传它，保证与组件其他提示走同一通道
 */
export function showOperationError(
  error: unknown,
  fallbackKey: string,
  logPrefix: string,
  event: string,
  hostClient: Pick<HostClient, 'toast'> = host,
): void {
  const message = errorText(error);
  console.error(JSON.stringify({ prefix: logPrefix, event, error: message }));

  void hostClient.toast({ kind: 'error', ...formatOperationError(message, fallbackKey), dismiss: true })
    ?.catch((toastErr: unknown) => {
      console.error(JSON.stringify({ prefix: logPrefix, event: `${event}_toast_error`, error: String(toastErr) }));
    });
}
