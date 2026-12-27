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
  /** 面向用户的友好提示（不直接暴露原始 stderr） */
  message: string;
  /** 可复制完整原始错误日志，供用户排查 */
  copy: true | { text: string };
}

/**
 * 判断错误是否为「分支已在其它 worktree 中检出」
 * Git 禁止同一分支在多个 worktree 同时检出
 */
export function isWorktreeInUseError(message: string): boolean {
  return /already used by worktree|already checked out at/i.test(message);
}

/**
 * 从 Git 报错中提取占用该分支的 worktree 路径
 */
export function extractWorktreePath(message: string): string | null {
  const match = message.match(/already (?:used by worktree|checked out) at\s+(?:'([^']+)'|"([^"]+)"|([^\r\n]+))/i);
  const path = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  return path || null;
}

/**
 * 按错误内容归类 git/远程操作失败原因
 * @param message 原始错误信息
 * @returns 用于提示的文案键；无法归类时返回 null
 */
export function classifyGitError(message: string): string | null {
  const text = message.toLowerCase();

  // 工作区/未跟踪文件冲突（先于通用冲突判断）
  if (text.includes('untracked working tree files would be overwritten')) return 'op.untrackedWouldBeOverwritten';
  if (
    text.includes('your local changes to the following files would be overwritten')
    || text.includes('please commit your changes or stash them before you switch branches')
    || text.includes('本地修改将被检出操作覆盖')
    || text.includes('本地修改將被檢出操作覆蓋')
  ) return 'op.localChangesOverwritten';

  // 继续/放弃/跳过进行中操作时的状态类错误（先于通用冲突判断，给出更具体的下一步）
  if (text.includes('没有进行中的')) return 'op.operationNotInProgress';
  if (text.includes('文件不在冲突状态')) return 'op.fileNotConflicted';
  if (
    text.includes('because you have unmerged files')
    || text.includes('exiting because of an unresolved conflict')
    || text.includes('you must edit all merge conflicts')
    || text.includes('fix them up in the work tree')
  ) return 'op.resolveConflictsFirst';
  if (text.includes('is now empty, possibly due to conflict resolution')) return 'op.sequenceEmptyCommit';
  if (text.includes('does not have our version') || text.includes('does not have their version')) {
    return 'op.fileNotConflicted';
  }

  // 冲突 / 进行中操作
  if (text.includes('conflict') || text.includes('merge conflict')) return 'op.conflict';
  if (
    text.includes('you need to resolve your current index first')
    || text.includes('unmerged files')
    || text.includes('still merging')
    || text.includes('you have not concluded your merge')
    || text.includes('merge_head exists')
  ) return 'op.resolveConflictsFirst';

  if (
    text.includes('update_in_progress')
    || text.includes('another branch update is already running')
    || text.includes('operation is already running')
  ) {
    return 'op.updateInProgress';
  }

  // 锁文件 / 并发 Git 进程
  if (
    text.includes('index.lock')
    || (text.includes('unable to create') && text.includes('.lock'))
    || text.includes('cannot lock ref')
    || text.includes('another git process seems to be running')
    || text.includes('lock file exists')
  ) return 'op.gitLocked';

  // 提交者身份未配置
  if (
    text.includes('author identity unknown')
    || text.includes('please tell me who you are')
    || text.includes('unable to auto-detect email address')
    || text.includes('empty ident name')
    || text.includes('committer identity unknown')
  ) return 'op.identityMissing';

  // 无改动可提交
  if (text.includes('nothing to commit') || text.includes('no changes added to commit')) {
    return 'op.nothingToCommit';
  }

  // Git 钩子拒绝（pre-commit / commit-msg / pre-push 等）
  if (
    text.includes('hook declined')
    || text.includes('pre-commit hook')
    || text.includes('commit-msg hook')
    || text.includes('pre-push hook')
    || text.includes('pre-rebase hook')
    || text.includes('husky')
  ) return 'op.hookFailed';

  // 认证
  if (
    text.includes('authentication failed')
    || text.includes('could not read username')
    || text.includes('permission denied (publickey')
    || text.includes('access denied')
    || text.includes('host key verification failed')
    // 只把带边界的 HTTP 401/403 视为认证失败，避免路径里含 401/403（如 403.html）被误判
    || /returned error:\s*(?:401|403)\b/.test(text)
    || /\b(?:401|403)\s+(?:unauthorized|forbidden)\b/.test(text)
    || /\b(?:status(?:\s+code)?|http(?:\/[\d.]+)?)\s*:?\s*(?:401|403)\b/.test(text)
  ) return 'op.authFailed';

  // SSL 证书
  if (
    text.includes('ssl certificate problem')
    || text.includes('certificate verify failed')
    || text.includes('server certificate verification failed')
  ) return 'op.sslFailed';

  // SSH/传输层错误（先于通用不可达判断，避免 "unable to access ... Connection reset" 被误判）
  if (
    text.includes('connection closed')
    || text.includes('connection reset')
    || text.includes('connection aborted')
    || text.includes('could not read from remote repository')
    || text.includes('kex_exchange_identification')
    || text.includes('remote end hung up unexpectedly')
    || text.includes('rpc failed')
    || text.includes('early eof')
    || text.includes('protocol error')
  ) return 'op.remoteAccessFailed';

  // 网络不可达
  if (
    text.includes('could not resolve host')
    || text.includes('could not resolve proxy')
    || text.includes('connection refused')
    || text.includes('connection timed out')
    || text.includes('network is unreachable')
    || text.includes('failed to connect')
    || text.includes('no route to host')
    || text.includes('operation timed out')
    || text.includes('ssh: connect')
    || text.includes('unable to access')
  ) return 'op.unreachable';

  // 远程仓库不存在
  if (
    text.includes('does not appear to be a git repository')
    || text.includes('no such remote')
    || text.includes('repository not found')
    || text.includes('repository does not exist')
    || text.includes('returned error: 404')
  ) return 'op.remoteNotFound';

  // 非 Git 仓库
  if (text.includes('not a git repository')) return 'op.notGitRepo';

  // 上游 / 分离 HEAD
  if (
    text.includes('has no upstream branch')
    || text.includes('no upstream configured')
    || text.includes('set-upstream')
    || text.includes('no tracking information for the current branch')
  ) return 'op.noUpstream';
  if (
    text.includes('not currently on a branch')
    || text.includes('detached head')
  ) return 'op.detachedHead';

  // 分支删除保护
  if (text.includes('not fully merged')) return 'op.branchNotMerged';
  if (
    (text.includes('cannot delete branch') && (text.includes('checked out') || text.includes('worktree')))
    || text.includes('is currently checked out')
    || text.includes('is already used by worktree')
  ) return 'op.branchInUse';

  // 标签/分支重名
  if (/tag\s+['"][^'"]+['"]\s+already exists/.test(text) || /tag .+ already exists/.test(text)) {
    return 'op.tagExists';
  }
  if (/a branch named .+ already exists/.test(text) || /branch .+ already exists/.test(text)) {
    return 'op.branchExists';
  }

  // 磁盘 / 权限 / 文件缺失
  if (text.includes('no space left on device') || text.includes('enospc')) return 'op.diskFull';
  if (text.includes('git: command not found') || text.includes("'git' is not recognized")) return 'op.gitNotFound';
  if (
    text.includes('permission denied')
    || text.includes('eacces')
    || text.includes('eperm')
    || text.includes('operation not permitted')
    || text.includes('access is denied')
  ) return 'op.permissionDenied';
  if (
    text.includes('no such file or directory')
    || text.includes('cannot stat')
    || text.includes('path does not exist')
  ) return 'op.fileNotFound';

  // 仓库对象损坏 / 引用不存在
  if (
    text.includes('bad object')
    || text.includes('corrupt')
    || text.includes('invalid object')
    || text.includes('loose object')
    || text.includes('object file')
  ) return 'op.repositoryCorrupt';
  if (
    text.includes('did not match any file(s) known to git')
    || text.includes('unknown revision')
    || text.includes('not a valid object name')
    || text.includes('no such branch')
    || text.includes('no such ref')
    || text.includes('invalid reference')
    || text.includes('bad revision')
    || text.includes('ambiguous argument')
    || text.includes("couldn't find remote ref")
    || (text.includes('pathspec') && text.includes('did not match'))
  ) return 'op.refNotFound';

  // 非快进 / 历史不相关 / 推送被拒
  if (
    text.includes('not possible to fast-forward')
    || text.includes('refusing to merge unrelated histories')
  ) return 'op.notFastForward';
  if (text.includes('rejected')) return 'op.rejected';
  if (text.includes('non-fast-forward')) return 'op.notFastForward';
  return null;
}

/**
 * 将原始错误格式化为友好的 toast 内容
 *
 * 已知错误只展示归类文案；未知错误展示兜底文案；两种情况下 copy 都保存完整原始日志，
 * 便于用户通过 toast 的复制按钮排查问题。
 * @param message 原始错误信息
 * @param fallbackKey 兜底文案键（如操作失败）
 * @returns 展示文案与可复制原文
 */
export function formatOperationError(message: string, fallbackKey: string): OperationErrorToast {
  if (isWorktreeInUseError(message)) {
    const worktreePath = extractWorktreePath(message);
    return {
      message: worktreePath
        ? t('op.branchInWorktree', { path: worktreePath })
        : t('op.branchInWorktreeNoPath'),
      copy: { text: message },
    };
  }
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
