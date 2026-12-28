/**
 * 推送失败恢复动作
 *
 * 把「推送被拒绝」「当前分支没有 upstream」从纯错误提示升级为可操作的通知卡片：
 * - 被拒绝：拉取并合并 / 拉取并变基 / 强制推送（--force-with-lease，需二次确认）
 * - 无 upstream：推送并设置 upstream
 * 动作成功 / 失败都复用 notify 卡片的关闭与错误处理。
 */

import type { ServiceClient } from '../service';
import { getState, WORKSPACE_REFRESH_EVENT } from '../state';
import { t } from '../i18n';
import { host } from '../host';
import { classifyGitError } from './errors';
import { showActionNotify, type NotifyAction } from './notify';
import { showConfirmDialog } from './dialogs';

/** 推送失败可恢复类型 */
export type PushFailureKind = 'rejected' | 'no-upstream';

/**
 * 判断推送失败是否属于可恢复类型
 * @param raw 原始错误信息
 * @returns rejected / no-upstream；其他错误返回 null
 */
export function classifyPushFailure(raw: string): PushFailureKind | null {
  const text = raw.toLowerCase();
  if (
    text.includes('rejected')
    || text.includes('non-fast-forward')
    || text.includes('fetch first')
    || text.includes('failed to push some refs')
    || text.includes('updates were rejected')
  ) {
    return 'rejected';
  }
  if (
    text.includes('has no upstream branch')
    || text.includes('no upstream configured')
    || text.includes('set-upstream')
    || text.includes('no tracking information for the current branch')
    || classifyGitError(raw) === 'op.noUpstream'
  ) {
    return 'no-upstream';
  }
  return null;
}

/** 当前分支名（分离 HEAD 或未知时返回 null） */
function currentBranchName(): string | null {
  const state = getState();
  const current = state.branches.find(b => b.isCurrent);
  if (current?.name && current.name !== 'HEAD') return current.name;
  const wsBranch = state.workspace.status?.currentBranch;
  return wsBranch && wsBranch !== 'HEAD' ? wsBranch : null;
}

/** 默认远程：优先 origin，其次第一个远程，再退回远程分支所属远程 */
function defaultRemoteName(): string | null {
  const state = getState();
  const remotes = state.workspace.status?.remotes ?? [];
  if (remotes.includes('origin')) return 'origin';
  if (remotes.length > 0) return remotes[0] ?? null;
  const remoteBranch = state.branches.find(b => b.isRemote && b.remote);
  return remoteBranch?.remote ?? null;
}

/** 推送失败恢复选项 */
export interface PushFailureRecoveryOptions {
  service: ServiceClient;
  directory: string;
  /** 原始错误信息 */
  rawError: string;
  /** 恢复动作完成后的刷新回调（刷新分支、提交、工作区） */
  onDone: () => Promise<void> | void;
}

/**
 * 尝试用动作通知卡片承载推送失败恢复
 * @param options 服务、仓库与刷新回调
 * @returns 已展示恢复通知返回 true；非可恢复错误返回 false（调用方走原错误提示）
 */
export function handlePushFailureRecovery(options: PushFailureRecoveryOptions): boolean {
  const kind = classifyPushFailure(options.rawError);
  if (!kind) return false;
  const { service, directory, onDone } = options;
  const finish = async (): Promise<void> => {
    await onDone();
    window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
  };

  if (kind === 'no-upstream') {
    const branch = currentBranchName();
    const remote = defaultRemoteName();
    if (!branch || !remote) return false;
    const target = `${remote}/${branch}`;
    const actions: NotifyAction[] = [
      {
        label: t('workspace.pushSetUpstream'),
        kind: 'pushSetUpstream',
        run: async () => {
          await service.push(directory, { remote, branch, setUpstream: true });
          void host.toast({
            kind: 'success',
            message: t('workspace.pushSuccess', { upstream: target }),
          }).catch(() => {});
          await finish();
        },
      },
    ];
    showActionNotify({
      id: 'git-push-recovery-notify',
      message: t('workspace.noUpstreamBody', { target }),
      actions,
      eventPrefix: 'push_recovery',
      fallbackMessageKey: 'workspace.pushFailed',
    });
    return true;
  }

  // rejected：拉取并合并 / 拉取并变基 / 强制推送（force-with-lease + 确认）
  const branch = currentBranchName();
  const actions: NotifyAction[] = [
    {
      label: t('branch.pull'),
      kind: 'pull',
      run: async () => {
        await service.pull(directory);
        void host.toast({ kind: 'success', message: t('op.pullDone') }).catch(() => {});
        await finish();
      },
    },
  ];
  if (branch) {
    actions.push({
      label: t('workspace.pullRebase'),
      kind: 'pullRebase',
      run: async () => {
        const report = await service.updateBranches(directory, [branch], 'rebase');
        const item = report.results?.find(r => r.branch === branch);
        if (item?.status === 'failed') {
          throw new Error(item.message || item.reason || t('op.failed'));
        }
        void host.toast({ kind: 'success', message: t('op.pullDone') }).catch(() => {});
        await finish();
      },
    });
  }
  actions.push({
    label: t('workspace.forcePush'),
    kind: 'forcePush',
    run: () => new Promise<void>((resolve, reject) => {
      showConfirmDialog(
        t('workspace.forcePushConfirm'),
        async () => {
          try {
            await service.forcePush(directory);
            void host.toast({ kind: 'success', message: t('op.pushDone') }).catch(() => {});
            await finish();
            resolve();
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
        true,
        () => resolve(),
      );
    }),
  });
  showActionNotify({
    id: 'git-push-recovery-notify',
    message: t('workspace.pushRejected'),
    actions,
    eventPrefix: 'push_recovery',
    fallbackMessageKey: 'workspace.pushFailed',
  });
  return true;
}
