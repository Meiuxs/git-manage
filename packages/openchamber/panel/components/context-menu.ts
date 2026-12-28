/**
 * 右键菜单组件
 * 显示分支操作菜单
 */

import { html } from '../html';
import { getState, setState, Branch, CommitInfo, WORKSPACE_REFRESH_EVENT } from '../state';
import { t } from '../i18n';
import { host } from '../host';
import {
  ServiceClient,
  DeleteBranchResult,
  BranchUpdateReport,
  BranchUpdateResultItem,
  ResolvedUpdateMethod,
} from '../service';
import { showRenameDialog, showDeleteBranchDialog, parseDeleteBranchError, showRewordCommitDialog, showConfirmDialog, showCreateBranchDialog, showMergeConflictDialog, showPromptDialog, showResetDialog } from './dialogs';
import { showBranchDeletedNotify } from './notify';
import { classifyGitError, formatOperationError, isTrackedDirtyCheckoutError, showOperationError } from './errors';
import { deleteBranches, resolveDeleteTargets } from './batch-delete';
import { refreshCommits } from './commit-list';
import { saveFavorites as saveFavoritesToStorage } from '../favorites';
import { bindMenuKeyboard } from './menu-keyboard';
import { beginOperation, isOperationActive } from '../operation-status';
import { applyRefSnapshot, ensureFreshRefs, isStaleRefError, refreshRepositoryRefs } from '../stale-recovery';
import { showSequenceConflictDialog } from './sequence-conflict';
import { showThreeWayMergeDialog } from './three-way-merge';
import { showInteractiveRebaseDialog } from './interactive-rebase';
/** 隐藏右键菜单 */
let disposeKeyboard: (() => void) | null = null;
/** 释放菜单外点击监听（含未触发的延时注册） */
let disposeOutsideClick: (() => void) | null = null;

export function hideContextMenu(): void {
  disposeKeyboard?.();
  disposeKeyboard = null;
  disposeOutsideClick?.();
  disposeOutsideClick = null;
  const existing = document.getElementById('git-context-menu');
  if (existing) existing.remove();
}

/**
 * 注册菜单外点击关闭，并在 hideContextMenu 时统一清理，避免监听器泄漏
 * @param menu 菜单根节点
 */
function bindOutsideClick(menu: HTMLElement): void {
  disposeOutsideClick?.();
  let timer: number | undefined;
  const closeHandler = (ev: MouseEvent) => {
    if (!menu.contains(ev.target as Node)) {
      hideContextMenu();
    }
  };
  timer = window.setTimeout(() => {
    timer = undefined;
    document.addEventListener('click', closeHandler);
  }, 0);
  disposeOutsideClick = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    document.removeEventListener('click', closeHandler);
  };
}

/**
 * 删除分支成功后的统一处理（对齐 IDEA GitDeleteBranchOperation）：
 * ① 发删除通知卡片（还原 / 删除跟踪动作闭包在此构造）
 * ② 刷新分支列表并清理选中态（刷新失败仅记日志——删除成功事实优先）
 * ③ 输出成功日志
 * @param res service.deleteBranch 成功响应（含还原所需的 kind/tip/upstream/canDeleteTracking）
 * @param branch 被删除的分支
 * @param service 服务客户端（刷新与还原/删跟踪回调共用）
 * @param directory 仓库目录
 */
async function onBranchDeleted(
  res: DeleteBranchResult,
  branch: Branch,
  service: ServiceClient,
  directory: string,
): Promise<void> {
  // 删除时是否命中选中分支：还原回调据此恢复 selectedBranch
  const wasSelected = getState().selectedBranch?.name === branch.name;

  showBranchDeletedNotify({
    branchName: branch.name,
    // 仅本地分支提供"还原"：按删除前捕获的 tip（与 upstream）重建分支
    onRestore: res.kind === 'local'
      ? async () => {
          await service.restoreBranch(directory, branch.name, res.tip, res.upstream);
          // 刷新失败仅日志：回调 resolve 以 restoreBranch 成功为准（通知卡片正常关闭）
          try {
            const branches = await service.getBranches(directory);
            setState(s => {
              s.branches = branches;
              // 因删除而清空的选中分支：还原成功后恢复选中
              if (wasSelected) s.selectedBranch = branches.find(b => b.name === branch.name) ?? null;
            });
          } catch (refreshErr) {
            console.error(JSON.stringify({
              prefix: '[context-menu]',
              event: 'branch_restore_refresh_error',
              branch: branch.name,
              error: String(refreshErr),
            }));
          }
          // 还原成功提示（IDEA：删除跟踪成功无额外提示）
          void host.toast({ kind: 'success', message: t('branch.restoreSuccess', { name: branch.name }) })
            .catch((toastErr) => {
              console.error(JSON.stringify({ prefix: '[context-menu]', event: 'branch_restore_toast_error', error: String(toastErr) }));
            });
        }
      : undefined,
    // 本地分支且服务端允许删跟踪分支、有 upstream 时提供"删除跟踪的分支"
    onDeleteTracking: res.kind === 'local' && res.canDeleteTracking && res.upstream
      ? async () => {
          await service.deleteRemoteBranch(directory, res.upstream!.remote, res.upstream!.branch);
          // 刷新失败仅日志：通知卡片正常关闭
          try {
            const branches = await service.getBranches(directory);
            setState(s => { s.branches = branches; });
          } catch (refreshErr) {
            console.error(JSON.stringify({
              prefix: '[context-menu]',
              event: 'branch_delete_tracking_refresh_error',
              branch: branch.name,
              error: String(refreshErr),
            }));
          }
        }
      : undefined,
  });

  // 删除后刷新：失败只记日志不回抛（已删成功的事实优先，不显示删除失败）
  try {
    const branches = await service.getBranches(directory);
    setState(s => {
      s.branches = branches;
      // 删除的是选中分支时清空选中态
      if (s.selectedBranch?.name === branch.name) s.selectedBranch = null;
    });
  } catch (refreshErr) {
    console.error(JSON.stringify({
      prefix: '[context-menu]',
      event: 'branch_delete_refresh_error',
      branch: branch.name,
      error: String(refreshErr),
    }));
  }

  console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'branch_delete_success', branch: branch.name, kind: res.kind }));
}

/**
 * 删除分支统一入口（IDEA DeleteBranchAction 语义）：
 * 无确认直接删除，服务端返回 NOT_MERGED 时弹强制删除对话框，其余错误 toast 提示
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param branch 目标分支
 * @returns 是否删除成功；未合并时返回 false（强制删除交由对话框异步完成），批量场景据此汇总
 */
export async function performBranchDelete(
  service: ServiceClient,
  directory: string,
  branch: Branch,
  options: {
    deferUnmergedDialog?: boolean;
    /** 批量删除时抑制单条撤销通知，由调用方展示统一汇总与整批撤销 */
    suppressNotify?: boolean;
    /** 删除成功回调（批量删除收集还原所需结果） */
    onDeleted?: (res: DeleteBranchResult, branch: Branch) => void;
  } = {},
): Promise<boolean> {
  console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'branch_delete_start', branch: branch.name }));
  try {
    // 对齐 IDEA：无确认直接删除，仅服务端返回 NOT_MERGED 时才弹强制删除对话框
    const res = await service.deleteBranch(directory, branch.name);
    if (options.suppressNotify) {
      // 批量场景：不弹单条通知；只清理选中态（还原与汇总由调用方统一处理）
      if (getState().selectedBranch?.name === branch.name) {
        setState(s => { s.selectedBranch = null; });
      }
    } else {
      await onBranchDeleted(res, branch, service, directory);
    }
    options.onDeleted?.(res, branch);
    return true;
  } catch (e) {
    const { code, message } = parseDeleteBranchError(e);
    console.debug(JSON.stringify({
      prefix: '[context-menu]',
      event: 'branch_delete_failed',
      branch: branch.name,
      code: code ?? null,
    }));
    if (code === 'NOT_MERGED') {
      // IDEA 未合并语义：仅此时打开强制删除对话框（打开即 force 模式）
      // 批量删除中延迟由调用方汇总提示，避免叠出多个全屏对话框后立即报部分失败
      if (!options.deferUnmergedDialog) {
        showDeleteBranchDialog(branch.name, async (force) => {
          const forceRes = await service.deleteBranch(directory, branch.name, force);
          await onBranchDeleted(forceRes, branch, service, directory);
        });
      }
    } else if (code === 'NOT_FOUND') {
      void host.toast({ kind: 'error', message: t('branch.notFound', { name: branch.name }) })
        .catch((toastErr) => {
          console.error(JSON.stringify({ prefix: '[context-menu]', event: 'branch_delete_toast_error', error: String(toastErr) }));
        });
    } else {
      // GIT_ERROR / 非 JSON（网络层等）：已知 git 错误转友好文案，原始输出保留在复制内容
      const payload = formatOperationError(message, 'branch.deleteFailed');
      void host.toast({ kind: 'error', ...payload, dismiss: true })
        .catch((toastErr) => {
          console.error(JSON.stringify({ prefix: '[context-menu]', event: 'branch_delete_toast_error', error: String(toastErr) }));
        });
    }
    return false;
  }
}

/** 菜单项类型 */
interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  /** 禁用态（仅展示，不可点击执行） */
  disabled?: boolean;
  /** 悬停说明（禁用原因、worktree 位置等） */
  title?: string;
  action: () => void | Promise<void>;
}

interface MenuSeparator {
  type: 'separator';
}

/** 更新目标解析结果 */
export type UpdateTargetsResult =
  /** 有可更新的本地分支（本地且配置了 upstream） */
  | { kind: 'ok'; targets: Branch[] }
  /** 没有可作用的本地分支（例如多选全是远程分支） */
  | { kind: 'none'; targets: [] }
  /** 本地分支未配置 upstream，更新动作不可用 */
  | { kind: 'no-upstream'; targets: [] };

/**
 * 解析分支「更新」动作的作用目标
 *
 * 有多选时以选中的分支为候选，否则作用于右键的分支；
 * 只保留本地且配置了 upstream 的分支，全部不满足时禁用动作。
 * @param branches 当前分支列表
 * @param branch 右键点击的分支
 * @param selectedBranches 多选分支名集合
 * @returns 解析结果
 */
export function resolveUpdateTargets(
  branches: Branch[],
  branch: Branch,
  selectedBranches: Set<string>,
): UpdateTargetsResult {
  const candidates: Branch[] = selectedBranches.size > 0
    ? [...selectedBranches]
        .map((name) => branches.find((b) => b.name === name))
        .filter((b): b is Branch => b != null)
    : [branches.find((b) => b.name === branch.name) ?? branch];

  const localCandidates = candidates.filter((b) => !b.isRemote);
  if (localCandidates.length === 0) {
    return { kind: candidates.length > 0 ? 'no-upstream' : 'none', targets: [] };
  }
  const targets = localCandidates.filter((b) => !!b.upstream);
  if (targets.length > 0) {
    return { kind: 'ok', targets };
  }
  return { kind: 'no-upstream', targets: [] };
}

/**
 * 从远程分支全名中拆分远程名与分支名（兼容远程名含 `/`）
 * @param branch 分支对象
 * @returns 远程名与远程分支名；非远程或格式异常返回 null
 */
function splitRemoteBranch(branch: Branch): { remote: string; branch: string } | null {
  if (!branch.isRemote) return null;
  if (branch.remote && branch.name.startsWith(`${branch.remote}/`) && branch.name.length > branch.remote.length + 1) {
    return { remote: branch.remote, branch: branch.name.slice(branch.remote.length + 1) };
  }
  const separator = branch.name.indexOf('/');
  if (separator <= 0 || separator === branch.name.length - 1) return null;
  return { remote: branch.name.slice(0, separator), branch: branch.name.slice(separator + 1) };
}

/** 显示右键菜单 */
/**
 * 统一执行分支/提交类操作：成功刷新并提示，失败分类提示
 * 供右键菜单复用，避免每个动作各自实现（历史上多处只写 console 导致「点击无反应」）
 * @param options 执行参数
 */
async function runGitAction(options: {
  /** 服务客户端 */
  service: ServiceClient;
  /** 仓库目录 */
  directory: string;
  /** 日志与提示中使用的动作名 */
  action: string;
  /** 实际执行体 */
  run: () => Promise<void>;
  /** 成功提示文案（已含参数）；省略时不弹成功 toast */
  successMessage?: string;
  /** 是否刷新分支列表（签出/删除/新建等需要） */
  refreshBranches?: boolean;
  /** 是否刷新提交列表（提交类操作需要） */
  refreshCommits?: boolean;
  /** 自定义错误处理：返回 true 表示已处理，不再弹通用失败提示 */
  handleError?: (message: string) => boolean | Promise<boolean>;
}): Promise<void> {
  const { service, directory, action, run, successMessage } = options;
  if (isOperationActive() || getState().fetching) {
    void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
    return;
  }
  const label = t(OPERATION_LABEL_KEY[action] ?? 'op.failed');
  const endOperation = beginOperation(t('op.inProgress', { action: label }));
  console.debug(JSON.stringify({ prefix: '[context-menu]', event: `${action}_start` }));
  try {
    await ensureFreshRefs(service, directory);
    await run();
    // 刷新：任一步失败只记录日志，不影响「操作成功」这一事实
    if (options.refreshBranches) {
      try {
        const branches = await service.getBranches(directory);
        // 走统一快照清理，避免操作后残留已不存在的 selectedBranch/logBranch
        applyRefSnapshot(branches, null);
      } catch (e) {
        console.error(JSON.stringify({ prefix: '[context-menu]', event: `${action}_refresh_branches_error`, error: String(e) }));
      }
    }
    if (options.refreshCommits) {
      await reloadCommits(service, directory);
    }
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: `${action}_done` }));
    if (successMessage) {
      void host.toast({ kind: 'success', message: successMessage }).catch(() => {});
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ prefix: '[context-menu]', event: `${action}_error`, error: message }));
    if (isStaleRefError(message)) {
      await refreshRepositoryRefs(service, directory);
      console.warn(JSON.stringify({ prefix: '[context-menu]', event: `${action}_stale_ref_recovered` }));
      void host.toast({
        kind: 'error',
        message: t('op.staleRefsRefreshed'),
        copy: { text: message },
        dismiss: true,
      }).catch(() => {});
      return;
    }
    if (await options.handleError?.(message)) return;
    // 已知类型只展示归类文案；原始错误保留在复制内容中，避免直接甩给用户
    const payload = formatOperationError(message, 'op.failed');
    void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
  } finally {
    endOperation();
  }
}

/** 动作名 → 进行中文案 key（复用既有动作文案） */
const OPERATION_LABEL_KEY: Record<string, string> = {
  'checkout': 'branch.checkout',
  'smart-checkout': 'op.smartCheckout',
  'merge': 'branch.merge',
  'rebase': 'branch.rebase',
  'push': 'branch.push',
  'pull': 'branch.pull',
  'update': 'branch.update',
  'pull-into-current': 'branch.pull',
  'cherry-pick': 'commit.cherryPick',
  'revert': 'commit.revert',
  'push-up-to': 'commit.pushUpTo',
  'uncommit': 'commit.uncommit',
  'drop': 'commit.dropCommit',
  'reword': 'commit.reword',
  'reset': 'dialog.reset',
};

/**
 * 弹出智能签出确认框；确认后携带未提交改动切换分支
 * @param branch 目标分支
 * @param service 服务客户端
 * @param directory 仓库目录
 */
function promptSmartCheckout(
  branch: Branch,
  service: ServiceClient,
  directory: string,
): void {
  showConfirmDialog(
    t('op.smartCheckoutConfirm', { name: branch.name }),
    () => runGitAction({
      service,
      directory,
      action: 'smart-checkout',
      refreshBranches: true,
      refreshCommits: true,
      run: async () => {
        const result = await service.smartCheckoutBranch(directory, branch.name);
        window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
        if (result.conflicts.length > 0) {
          const shown = result.conflicts.slice(0, 5).join(', ');
          const more = result.conflicts.length > 5 ? ` (+${result.conflicts.length - 5})` : '';
          void host.toast({
            kind: 'error',
            message: t('op.smartCheckoutConflict', {
              name: branch.name,
              count: result.conflicts.length,
              files: `${shown}${more}`,
              stash: (result.stashRef ?? '').slice(0, 8),
            }),
            copy: true,
            dismiss: true,
          }).catch(() => {});
        } else {
          void host.toast({
            kind: 'success',
            message: t('op.checkoutDone', { name: branch.name }),
          }).catch(() => {});
        }
      },
    }),
    false,
    undefined,
    { confirmLabel: t('op.smartCheckout'), cancelLabel: t('dialog.cancel') },
  );
}

/**
 * 分支行内动作：签出分支（复用右键菜单同一套逻辑：远程分支创建追踪分支、脏工作区走智能签出）
 */
export function performBranchCheckout(branch: Branch, service: ServiceClient, directory: string): void {
  const remoteParts = splitRemoteBranch(branch);
  const remoteLocalName = branch.isRemote
    ? (remoteParts?.branch ?? branch.name.slice(branch.name.indexOf('/') + 1))
    : branch.name;
  void runGitAction({
    service, directory, action: 'checkout', refreshBranches: true, refreshCommits: true,
    successMessage: t('op.checkoutDone', { name: remoteLocalName }),
    run: async () => {
      if (branch.isRemote) {
        await service.checkoutNewBranch(directory, remoteLocalName, branch.name);
      } else {
        await service.checkoutBranch(directory, branch.name);
      }
      window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
    },
    handleError: (message) => {
      if (branch.isRemote || !isTrackedDirtyCheckoutError(message)) return false;
      promptSmartCheckout(branch, service, directory);
      return true;
    },
  });
}

/**
 * 分支行内动作：合并到当前分支（冲突时弹冲突对话框）
 */
export function performBranchMerge(branch: Branch, service: ServiceClient, directory: string): void {
  void runGitAction({
    service, directory, action: 'merge', refreshBranches: true, refreshCommits: true,
    successMessage: t('op.mergeDone', { name: branch.name }),
    run: async () => { await service.mergeBranch(directory, branch.name); },
    handleError: (message) => handleConflictFailure(service, directory, message, 'merge'),
  });
}

export function showContextMenu(
  e: MouseEvent,
  branch: Branch,
  service: ServiceClient,
  directory: string
): void {
  hideContextMenu();

  const state = getState();

  const menu = document.createElement("div");
  menu.id = "git-context-menu";
  // 主题/几何样式统一在 __styles__/context-menu.css 的 .gm-ctx-* 类里；
  // 内联只保留运行时定位坐标（指针位置）
  menu.className = "gm-ctx-menu gm-menu";
  menu.setAttribute('role', 'menu');
  menu.style.left = `${e.clientX}px`;
  menu.style.top = `${e.clientY}px`;

  // 删除目标：多选时作用于全部选中分支；未多选时就是右键的这个分支。
  // 参数语义与侧栏删除按钮一致：selectedBranches 非空时以多选为准
  const deleteTargets = resolveDeleteTargets(
    getState().branches,
    branch,
    getState().selectedBranches,
  );

  // 远程分支前缀拆分：远程名本身可能含 `/`，优先用核心返回的 remote 字段
  const remoteParts = splitRemoteBranch(branch);
  // 更新目标：多选时作用于全部选中的本地分支；未多选时为右键分支
  const updateTargets = resolveUpdateTargets(state.branches, branch, state.selectedBranches);
  const currentBranch = state.branches.find((b) => b.isCurrent)?.name;

  const items: (MenuItem | MenuSeparator)[] = [
    {
      label: t('branch.checkout'),
      action: () => performBranchCheckout(branch, service, directory),
    },
    {
      label: t('branch.rename'),
      disabled: branch.isRemote,
      action: () => showRenameDialog(branch, service, directory),
    },
    {
      label: t('branch.merge'),
      action: () => performBranchMerge(branch, service, directory),
    },
    {
      label: t('branch.rebase'),
      action: () => runGitAction({
        service, directory, action: 'rebase', refreshBranches: true, refreshCommits: true,
        successMessage: t('op.rebaseDone', { name: branch.name }),
        run: async () => { await service.rebaseBranch(directory, branch.name); },
        handleError: (message) => handleConflictFailure(service, directory, message, 'rebase'),
      }),
    },
    { type: "separator" },
  ];

  if (branch.isRemote) {
    // 远程分支：Pull into <current> using Merge/Rebase
    const currentLabel = currentBranch ?? 'HEAD';
    const canPull = !!currentBranch && currentBranch !== 'HEAD' && !state.updatingBranches && !!remoteParts;
    const detachedTitle = !currentBranch || currentBranch === 'HEAD'
      ? t('branch.updateDetached')
      : undefined;
    const pullMethods: [ResolvedUpdateMethod, string][] = [
      ['merge', t('branch.pullIntoCurrentMerge', { current: currentLabel })],
      ['rebase', t('branch.pullIntoCurrentRebase', { current: currentLabel })],
    ];
    for (const [method, label] of pullMethods) {
      items.push({
        label,
        disabled: !canPull,
        ...(detachedTitle ? { title: detachedTitle } : {}),
        action: () => {
          if (!remoteParts || !canPull) return;
          return runPullIntoCurrent(service, directory, remoteParts.remote, remoteParts.branch, method);
        },
      });
    }
  } else {
    // 本地分支：Update Branch（支持多选批量；其它 worktree 与未检出分支按 fast-forward）
    const updateLabel = updateTargets.kind === 'ok' && updateTargets.targets.length > 1
      ? t('branch.updateSelected', { n: updateTargets.targets.length })
      : t('branch.update');
    const onlyTarget = updateTargets.kind === 'ok' && updateTargets.targets.length === 1
      ? updateTargets.targets[0]
      : undefined;
    const updateTitle = updateTargets.kind !== 'ok'
      ? t('branch.updateNoUpstream')
      : onlyTarget && !onlyTarget.isCurrent && onlyTarget.worktreePath
        ? t('branch.updateInWorktree', { path: onlyTarget.worktreePath })
        : undefined;
    items.push({
      label: updateLabel,
      disabled: state.updatingBranches || updateTargets.kind !== 'ok',
      ...(updateTitle ? { title: updateTitle } : {}),
      action: () => {
        if (updateTargets.kind !== 'ok') return;
        return runBranchUpdate(service, directory, updateTargets.targets.map((b) => b.name));
      },
    });
  }

  items.push(
    {
      label: t('branch.push'),
      action: () => runGitAction({
        service, directory, action: 'push', refreshBranches: true,
        successMessage: t('op.pushDone'),
        run: async () => { await service.push(directory); },
      }),
    },
    { type: "separator" },
    {
      label: state.favorites.has(branch.name) ? t('branch.unfavorite') : t('branch.favorite'),
      action: async () => {
        const previous = getState().favorites;
        const next = new Set(previous);
        if (next.has(branch.name)) {
          next.delete(branch.name);
        } else {
          next.add(branch.name);
        }
        setState(s => { s.favorites = next; });
        try {
          await saveFavoritesToStorage(host, directory, [...next]);
        } catch (e) {
          // 保存失败需回滚本地状态，否则界面显示已收藏但实际未落盘
          setState(s => { s.favorites = previous; });
          showOperationError(e, 'branch.favoriteSaveFailed', '[context-menu]', 'save_favorites_error');
        }
      },
    },
    { type: "separator" },
    {
      label: t('branch.delete'),
      danger: true,
      // IDEA DeleteBranchAction：多选时批量删除全部选中分支，含当前分支/远程分支时整体禁用
      disabled: deleteTargets.kind === 'current' || deleteTargets.kind === 'remote',
      action: async () => {
        if (deleteTargets.kind !== 'ok') return;
        const runDelete = async (): Promise<void> => {
          await deleteBranches(service, host, directory, deleteTargets.targets);
          // 删除后清空多选集合，避免下次操作仍指向已删除分支
          setState(s => { s.selectedBranches = new Set<string>(); });
        };
        if (deleteTargets.targets.length > 1) {
          showConfirmDialog(
            t('branch.batchDeleteConfirm', { n: deleteTargets.targets.length }),
            runDelete,
            true,
            undefined,
            { confirmLabel: t('branch.delete') },
          );
          return;
        }
        await runDelete();
      },
    },
  );

  /**
   * 按文案在菜单项列表中查找对应项（分隔线无文案不会命中）
   * @param label 菜单项文案
   * @returns 命中的菜单项；未命中返回 undefined
   */
  const findItemByLabel = (label: string | null): MenuItem | undefined =>
    items.find(i => !("type" in i) && (i as MenuItem).label === label) as MenuItem | undefined;

  for (const item of items) {
    if ("type" in item && item.type === "separator") {
      const sep = document.createElement("div");
      sep.className = "gm-ctx-sep";
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);
      continue;
    }

    const menuItem = item as MenuItem;
    const el = document.createElement("div");
    el.textContent = menuItem.label;
    el.className = menuItem.disabled
      ? "gm-ctx-item gm-ctx-item-disabled"
      : menuItem.danger
        ? "gm-ctx-item gm-ctx-item-danger"
        : "gm-ctx-item";
    el.setAttribute('role', 'menuitem');
    if (menuItem.disabled) el.setAttribute('aria-disabled', 'true');
    if (menuItem.title) el.title = menuItem.title;

    menu.appendChild(el);
  }

  // 事件委托：悬停效果和点击（禁用项跳过高亮且不执行动作）
  menu.addEventListener('mouseenter', (e) => {
    const target = (e.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu && !findItemByLabel(target.textContent)?.disabled) {
      target.classList.add('gm-ctx-item-hover');
    }
  }, true);

  menu.addEventListener('mouseleave', (e) => {
    const target = (e.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu) {
      target.classList.remove('gm-ctx-item-hover');
    }
  }, true);

  menu.addEventListener('click', async (e) => {
    const target = (e.target as HTMLElement).closest('div');
    if (!target || target.parentElement !== menu) return;

    const item = findItemByLabel(target.textContent);
    // 禁用项（如当前分支的删除）点击不执行动作、不关闭菜单
    if (!item || item.disabled) return;
    hideContextMenu();
    await item.action();
  });

  document.body.appendChild(menu);

  disposeKeyboard = bindMenuKeyboard({
    container: menu,
    itemSelector: '.gm-ctx-item',
    isDisabled: (item) => item.classList.contains('gm-ctx-item-disabled'),
    onClose: hideContextMenu,
  });
  bindOutsideClick(menu);
}

/** 显示提交右键菜单 @param batchHashes 多选批量操作的提交哈希（旧→新）；为 undefined 时显示单提交菜单 */
export function showCommitContextMenu(
  e: MouseEvent,
  commit: CommitInfo,
  service: ServiceClient,
  directory: string,
  batchHashes?: string[],
  /**
   * 工作区是否有未提交改动（由调用方预先查询）
   * 改写历史的动作（编辑信息/删除提交）在此为 true 时置灰，
   * 与 IDEA 一致：不可用时菜单项直接禁用而非点击后报错
   */
  dirtyWorkingTree = false,
): void {
  hideContextMenu();

  const isBatch = !!batchHashes && batchHashes.length > 1;

  const items: (MenuItem | MenuSeparator)[] = isBatch
    ? buildBatchCommitItems(batchHashes!, service, directory)
    : buildSingleCommitItems(commit, service, directory, dirtyWorkingTree);

  /**
   * 按文案在菜单项列表中查找对应项（分隔线无文案不会命中）
   * @param label 菜单项文案
   * @returns 命中的菜单项；未命中返回 undefined
   */
  const findItemByLabel = (label: string | null): MenuItem | undefined =>
    items.find(i => !("type" in i) && (i as MenuItem).label === label) as MenuItem | undefined;

  const menu = html`
    <div id="git-context-menu" class="gm-ctx-menu gm-ctx-menu-wide gm-menu" role="menu" style="
      left: ${e.clientX}px;
      top: ${e.clientY}px;
    "></div>
  `;

  for (const item of items) {
    if ("type" in item && item.type === "separator") {
      const sep = document.createElement("div");
      sep.className = "gm-ctx-sep";
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);
      continue;
    }

    const menuItem = item as MenuItem;
    const el = document.createElement("div");
    el.textContent = menuItem.label;
    el.className = menuItem.disabled
      ? "gm-ctx-item gm-ctx-item-disabled"
      : menuItem.danger
        ? "gm-ctx-item gm-ctx-item-danger"
        : "gm-ctx-item";
    el.setAttribute('role', 'menuitem');
    if (menuItem.disabled) el.setAttribute('aria-disabled', 'true');
    if (menuItem.title) el.title = menuItem.title;

    menu.appendChild(el);
  }

  menu.addEventListener('mouseenter', (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu && !findItemByLabel(target.textContent)?.disabled) {
      target.classList.add('gm-ctx-item-hover');
    }
  }, true);

  menu.addEventListener('mouseleave', (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu) {
      target.classList.remove('gm-ctx-item-hover');
    }
  }, true);

  menu.addEventListener('click', async (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (!target || target.parentElement !== menu) return;

    const item = findItemByLabel(target.textContent);
    // 禁用项（如批量菜单的"已选中"标题）点击不执行动作、不关闭菜单
    if (!item || item.disabled) return;
    hideContextMenu();
    await item.action();
  });

  document.body.appendChild(menu);

  disposeKeyboard = bindMenuKeyboard({
    container: menu,
    itemSelector: '.gm-ctx-item',
    isDisabled: (item) => item.classList.contains('gm-ctx-item-disabled'),
    onClose: hideContextMenu,
  });
  bindOutsideClick(menu);
}

/** 单提交右键菜单项 */
/**
 * 重新拉取提交列表并写入状态
 * 不直接依赖 commit-list 的 refreshCommits：两者互相导入会形成循环依赖，
 * 这里只做数据刷新，界面由 commit-list 的既有订阅驱动重渲染
 * @param service 服务客户端
 * @param directory 仓库目录
 */
async function reloadCommits(service: ServiceClient, directory: string): Promise<void> {
  try {
    // 先刷新分支快照清理失效 logBranch，再拉提交，避免 Promise.all 竞态把已删除分支传给 git log
    const branches = await service.getBranches(directory).catch((e: unknown) => {
      console.error(JSON.stringify({ prefix: '[context-menu]', event: 'branches_reload_error', error: String(e) }));
      return null;
    });
    if (branches) applyRefSnapshot(branches, null);
    await refreshCommits(service, directory);
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'commits_reloaded', count: getState().allCommits.length }));
  } catch (e) {
    console.error(JSON.stringify({ prefix: '[context-menu]', event: 'commits_reload_error', error: String(e) }));
  }
}

/**
 * 判断操作失败是否由合并冲突引起
 * 兼容英文/中文 git 输出，以及「已有未合并文件」导致 pull 被拦截的情况
 * @param message git 原始错误信息
 * @returns 是合并冲突错误返回 true
 */
export function isMergeConflictFailure(message: string): boolean {
  const text = message.toLowerCase();
  return text.includes('conflict')
    || text.includes('unmerged')
    || text.includes('未合并')
    || text.includes('冲突');
}

/**
 * 从 git 错误输出中兜底解析冲突文件路径（工作区状态读取失败时使用）
 * @param message git 原始错误信息
 * @returns 冲突文件路径列表
 */
function parseConflictPaths(message: string): string[] {
  const paths = new Set<string>();
  for (const raw of message.split(/\r?\n/)) {
    const line = raw.trim();
    const matched = /^(?:error:\s*)?CONFLICT \([^)]*\):\s*(?:Merge conflict in\s+)?(.+)$/.exec(line)
      ?? /^(?:(?:error|hint):\s*)?(?:Merge conflict in|冲突于)\s+(.+)$/.exec(line);
    const file = matched?.[1]?.trim();
    if (file) paths.add(file);
  }
  return [...paths];
}

/**
 * 刷新分支、提交与工作区视图（分支更新/冲突操作后统一调用）
 * @param service 服务客户端
 * @param directory 仓库目录
 */
async function refreshAfterBranchUpdate(service: ServiceClient, directory: string): Promise<void> {
  await reloadCommits(service, directory);
  window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
}

/**
 * 按冲突模式打开冲突对话框，并接线放弃/继续回调
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param mode 当前操作模式
 * @param conflicts 冲突文件列表
 */
export function showConflictDialog(
  service: ServiceClient,
  directory: string,
  mode: ResolvedUpdateMethod,
  conflicts: string[],
): void {
  showMergeConflictDialog({
    conflicts,
    mode,
    onAbort: async () => {
      if (mode === 'rebase') await service.rebaseAbort(directory);
      else await service.abortMerge(directory);
      await refreshAfterBranchUpdate(service, directory);
    },
    onOpenFile: (path) => {
      window.dispatchEvent(new CustomEvent('gm:open-workspace-file', { detail: { path } }));
    },
    onResolve: async (path, action) => {
      await service.resolveConflict(directory, path, action);
      await refreshAfterBranchUpdate(service, directory);
    },
    onOpenMergeEditor: (path) => {
      showThreeWayMergeDialog({
        service,
        directory,
        path,
        onResolved: async () => {
          await refreshAfterBranchUpdate(service, directory);
        },
      });
    },
    ...(mode === 'rebase'
      ? {
          onContinue: async () => {
            try {
              await service.rebaseContinue(directory);
            } catch (e) {
              await refreshAfterBranchUpdate(service, directory);
              throw e;
            }
            await refreshAfterBranchUpdate(service, directory);
          },
        }
      : {}),
  });
}

/**
 * 将更新失败项转成用户可读文案
 * @param item 更新失败项
 * @returns toast 内容：message 展示结构化原因 + 可识别的友好原因，copy 保留原始输出
 */
function failureToastPayload(item: BranchUpdateResultItem): {
  message: string;
  copy?: true | { text: string };
} {
  const base = t(`update.reason.${item.reason ?? 'failed'}`, {
    name: item.branch,
    path: item.worktreePath ?? '',
  });
  // fetch 失败/通用失败常带 git/SSH 原始 stderr：识别后只追加友好原因，原文放 copy 排查
  const classified = item.message && (item.reason === 'fetch-failed' || item.reason === 'failed')
    ? classifyGitError(item.message)
    : null;
  const message = classified ? `${base}: ${t(classified)}` : base;
  return item.message ? { message, copy: { text: item.message } } : { message };
}

/**
 * 展示分支更新报告：成功/汇总 toast、冲突弹窗、失败详情可复制
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param report 更新报告
 */
async function presentUpdateReport(
  service: ServiceClient,
  directory: string,
  report: BranchUpdateReport,
): Promise<void> {
  const results = report.results ?? [];
  if (results.length === 0) return;

  const conflict = results.find((r) => r.reason === 'conflict');
  const others = results.filter((r) => r.reason !== 'conflict');

  if (others.length > 0) {
    if (results.length === 1) {
      const item = others[0]!;
      if (item.status === 'updated') {
        const message = item.location === 'worktree' && item.worktreePath
          ? t('op.updateWorktreeDone', { name: item.branch, path: item.worktreePath })
          : t('op.updateDone', { name: item.branch });
        void host.toast({ kind: 'success', message }).catch(() => {});
      } else if (item.status === 'up-to-date') {
        void host.toast({ kind: 'success', message: t('op.updateUpToDate', { name: item.branch }) }).catch(() => {});
      } else {
        const payload = failureToastPayload(item);
        void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
      }
    } else {
      const failed = others.filter((r) => r.status === 'failed');
      if (failed.length === 0) {
        void host.toast({ kind: 'success', message: t('op.updateBatchDone', { n: others.length }) }).catch(() => {});
      } else {
        const payloads = failed.map(failureToastPayload);
        const copyText = failed
          .map((item, index) => item.message ? `[${item.branch}]\n${item.message}` : payloads[index]!.message)
          .join('\n');
        void host.toast({
          kind: 'error',
          message: `${t('op.updateBatchPartial', { ok: others.length - failed.length, failed: failed.length })}\n${payloads.map((p) => p.message).join('\n')}`,
          copy: { text: copyText },
          dismiss: true,
        }).catch(() => {});
      }
    }
  }

  if (conflict) {
    const mode: ResolvedUpdateMethod = conflict.method === 'rebase' ? 'rebase' : 'merge';
    const conflicts = conflict.conflicts && conflict.conflicts.length > 0
      ? conflict.conflicts
      : parseConflictPaths(conflict.message ?? '');
    showConflictDialog(service, directory, mode, conflicts);
  }
}

/**
 * 执行分支更新（右键 Update Branch / 多选批量）
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param branches 目标本地分支名列表
 */
async function runBranchUpdate(
  service: ServiceClient,
  directory: string,
  branches: string[],
): Promise<void> {
  if (getState().updatingBranches) return;
  if (isOperationActive() || getState().fetching) {
    void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
    return;
  }
  setState((s) => { s.updatingBranches = true; });
  const endOperation = beginOperation(t('op.inProgress', { action: t('branch.update') }));
  console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'branch_update_start', branches }));
  try {
    const report = await service.updateBranches(directory, branches, 'auto');
    await refreshAfterBranchUpdate(service, directory);
    await presentUpdateReport(service, directory, report);
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'branch_update_done', count: report.results.length }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ prefix: '[context-menu]', event: 'branch_update_error', error: message }));
    const payload = formatOperationError(message, 'op.failed');
    void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
  } finally {
    setState((s) => { s.updatingBranches = false; });
    endOperation();
  }
}

/**
 * 将远程分支 Pull into 当前分支（merge/rebase）
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param remote 远程名
 * @param branch 远程分支名
 * @param mode 合并或变基
 */
async function runPullIntoCurrent(
  service: ServiceClient,
  directory: string,
  remote: string,
  branch: string,
  mode: ResolvedUpdateMethod,
): Promise<void> {
  if (getState().updatingBranches) return;
  if (isOperationActive() || getState().fetching) {
    void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
    return;
  }
  setState((s) => { s.updatingBranches = true; });
  const endOperation = beginOperation(t('op.inProgress', { action: t('branch.pull') }));
  console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'pull_into_current_start', remote, branch, mode }));
  try {
    const report = await service.pullIntoCurrent(directory, remote, branch, mode);
    await refreshAfterBranchUpdate(service, directory);
    await presentUpdateReport(service, directory, report);
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'pull_into_current_done', mode }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ prefix: '[context-menu]', event: 'pull_into_current_error', error: message }));
    const payload = formatOperationError(message, 'op.failed');
    void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
  } finally {
    setState((s) => { s.updatingBranches = false; });
    endOperation();
  }
}

/**
 * 合并/变基/拉取冲突的统一处理：根据仓库当前操作状态或触发动作判断 merge/rebase
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param message git 原始错误信息
 * @param fallbackMode 无法判断仓库状态时的兜底模式
 * @returns 已处理（确认为冲突错误）返回 true，交回通用错误提示返回 false
 */
async function handleConflictFailure(
  service: ServiceClient,
  directory: string,
  message: string,
  fallbackMode: ResolvedUpdateMethod,
): Promise<boolean> {
  if (!isMergeConflictFailure(message)) return false;

  let conflicts: string[] = [];
  let mode: ResolvedUpdateMethod = fallbackMode;
  try {
    const status = await service.getWorkspaceStatus(directory);
    conflicts = status.conflicted;
    if (status.operation === 'merge' || status.operation === 'rebase') {
      mode = status.operation;
    }
  } catch (e) {
    console.error(JSON.stringify({ prefix: '[context-menu]', event: 'conflict_status_error', error: String(e) }));
  }
  if (conflicts.length === 0) conflicts = parseConflictPaths(message);

  await refreshAfterBranchUpdate(service, directory);
  showConflictDialog(service, directory, mode, conflicts);
  return true;
}

/**
 * 复制文本到剪贴板
 * 沙箱 iframe 中 navigator.clipboard 常不可用（不安全上下文 / 无用户激活），
 * 故优先走宿主提供的剪贴板通道，失败再回退到浏览器 API 与 execCommand
 * @param text 待复制文本
 * @param label 日志与提示中使用的用途描述
 * @returns 是否复制成功
 */
async function copyToClipboard(text: string, label: string): Promise<boolean> {
  // 1. 宿主通道（沙箱环境唯一可靠方式）
  try {
    await host.writeClipboard(text);
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'clipboard_copied', label, via: 'host' }));
    void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
    return true;
  } catch (e) {
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'clipboard_host_failed', label, error: String(e) }));
  }

  // 2. 浏览器 Clipboard API
  try {
    await navigator.clipboard.writeText(text);
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'clipboard_copied', label, via: 'navigator' }));
    void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
    return true;
  } catch (e) {
    console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'clipboard_navigator_failed', label, error: String(e) }));
  }

  // 3. 兜底：隐藏 textarea + execCommand
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (ok) {
      console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'clipboard_copied', label, via: 'execCommand' }));
      void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
      return true;
    }
  } catch (e) {
    console.error(JSON.stringify({ prefix: '[context-menu]', event: 'clipboard_exec_failed', label, error: String(e) }));
  }

  console.error(JSON.stringify({ prefix: '[context-menu]', event: 'clipboard_failed', label }));
  void host.toast({ kind: 'error', message: t('commit.copyFailed') }).catch(() => {});
  return false;
}

/**
 * 判断提交是否为当前分支的最新提交
 * 撤销提交只对 HEAD 有效，其余情况应置灰而非点击后失败
 * @param commit 提交
 * @returns 是 HEAD 返回 true
 */
function isCurrentHead(commit: CommitInfo): boolean {
  const current = getState().branches.find(b => b.isCurrent);
  if (!current?.commit) return false;
  return commit.hash.startsWith(current.commit);
}

/**
 * 提交类写操作统一防重入与全局进行中状态
 * @param actionKey 进行中提示使用的动作文案键
 * @param run 实际写操作
 */
async function runCommitGuarded(actionKey: string, run: () => Promise<void>): Promise<void> {
  if (isOperationActive() || getState().fetching) {
    void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
    return;
  }
  const endOperation = beginOperation(t('op.inProgress', { action: t(actionKey) }));
  try {
    await run();
  } finally {
    endOperation();
  }
}

function buildSingleCommitItems(
  commit: CommitInfo,
  service: ServiceClient,
  directory: string,
  dirtyWorkingTree = false,
): (MenuItem | MenuSeparator)[] {
  return [
    {
      label: t('commit.copyRevision'),
      action: () => { void copyToClipboard(commit.hash, 'revision'); },
    },
    { type: "separator" },
    {
      label: t('commit.cherryPick'),
      action: () => runCommitGuarded('commit.cherryPick', async () => {
        console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'cherry_pick_start', hash: commit.hash }));
        try {
          await service.cherryPick(directory, commit.hash);
          // 成功后刷新提交列表，让用户看到 pick 出的新提交
          await reloadCommits(service, directory);
          console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'cherry_pick_done', hash: commit.hash }));
          void host.toast({ kind: 'success', message: t('commit.cherryPickDone', { hash: commit.shortHash }) })
            .catch(() => {});
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(JSON.stringify({
            prefix: '[context-menu]',
            event: 'cherry_pick_error',
            hash: commit.hash,
            error: message,
          }));
          // cherry-pick 冲突时 git 会留下 CHERRY_PICK_HEAD：打开冲突对话框提供继续/跳过/放弃
          const conflict = message.toLowerCase().includes('conflict')
            || message.toLowerCase().includes('cherry-pick is already in progress');
          if (conflict) {
            await showSequenceConflictDialog(service, directory, 'cherry-pick', () => reloadCommits(service, directory));
            return;
          }
          const payload = formatOperationError(message, 'commit.cherryPickFailed');
          void host.toast({
            kind: 'error',
            ...payload,
            dismiss: true,
          }).catch(() => {});
        }
      }),
    },
    {
      label: t('commit.compareLocal'),
      action: async () => {
        try {
          const diffs = await service.diffVsLocal(directory, commit.hash);
          setState(s => {
            s.diffs = diffs;
            s.diffsSource = { kind: 'local', hash: commit.hash };
          });
          // 切到「变更文件」页签，保证比较结果立即可见（页签可能停留在提交详情）
          document.querySelector<HTMLElement>('[data-tab="changes"]')?.click();
          hideContextMenu();
        } catch (err) {
          // 回归：此前只写 console，用户点「与本地比较」后界面毫无变化
          showOperationError(err, 'compare.loadFailed', '[context-menu]', 'compare_local_error');
        }
      },
    },
    { type: "separator" },
    {
      label: t('commit.reset'),
      action: () => {
        // 统一走 dialogs.ts 的带壳版本：含 hard 模式二次确认、焦点陷阱与本地化按钮
        showResetDialog(commit.hash, service, directory, () => reloadCommits(service, directory));
      },
    },
    {
      label: t('commit.revert'),
      action: () => runCommitGuarded('commit.revert', async () => {
        console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'revert_start', hash: commit.hash }));
        try {
          await service.revert(directory, commit.hash);
          // 成功后刷新列表：revert 会新增一条反向提交，不刷新则界面看不到变化
          await reloadCommits(service, directory);
          console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'revert_done', hash: commit.hash }));
          void host.toast({ kind: 'success', message: t('commit.revertDone', { hash: commit.shortHash }) })
            .catch(() => {});
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(JSON.stringify({
            prefix: '[context-menu]',
            event: 'revert_error',
            hash: commit.hash,
            error: message,
          }));
          // 冲突时 git 会留下 REVERT_HEAD：打开冲突对话框提供继续/放弃
          const conflict = message.toLowerCase().includes('conflict')
            || message.toLowerCase().includes('revert is already in progress');
          if (conflict) {
            await showSequenceConflictDialog(service, directory, 'revert', () => reloadCommits(service, directory));
            return;
          }
          const payload = formatOperationError(message, 'commit.revertFailed');
          void host.toast({
            kind: 'error',
            ...payload,
            dismiss: true,
          }).catch(() => {});
        }
      }),
    },
    { type: "separator" },
    {
      // 撤销提交：仅选中当前分支最新提交时可用（对齐 IDEA Uncommit 的置灰规则）
      // 非 HEAD 提交点了会失败，故直接禁用，避免用户误以为成功
      label: t('commit.uncommit'),
      disabled: !isCurrentHead(commit),
      action: () => runCommitGuarded('commit.uncommit', async () => {
        try {
          await service.undoCommit(directory, commit.hash);
          await reloadCommits(service, directory);
          void host.toast({ kind: 'success', message: t('commit.uncommitDone', { hash: commit.shortHash }) }).catch(() => {});
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(JSON.stringify({ prefix: '[context-menu]', event: 'uncommit_error', hash: commit.hash, error: message }));
          const payload = formatOperationError(message, 'commit.uncommitFailed');
          void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
        }
      }),
    },
    {
      label: t('commit.reword'),
      // 工作区不干净时置灰（菜单打开即判定，对齐 IDEA 禁用不可用项的做法）
      disabled: dirtyWorkingTree,
      action: () => {
        showRewordCommitDialog(commit.message, (message) => runCommitGuarded('commit.reword', async () => {
          await service.rewordCommit(directory, commit.hash, message);
          await reloadCommits(service, directory);
          void host.toast({ kind: 'success', message: t('commit.rewordDone') }).catch(() => {});
        }));
      },
    },
    {
      label: t('commit.interactiveRebase'),
      disabled: dirtyWorkingTree,
      action: () => {
        const base = commit.parents[0] ?? null;
        showInteractiveRebaseDialog({
          service,
          directory,
          base,
          onDone: async () => {
            await reloadCommits(service, directory);
            window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
          },
        });
      },
    },
    {
      label: t('commit.dropCommit'),
      danger: true,
      disabled: dirtyWorkingTree,
      action: () => {
        // 沙箱中 window.confirm 不可用，改用扩展自身对话框
        showConfirmDialog(t('commit.dropConfirm', { hash: commit.shortHash }), () => runCommitGuarded('commit.dropCommit', async () => {
          try {
            await service.dropCommit(directory, commit.hash);
            await reloadCommits(service, directory);
            void host.toast({ kind: 'success', message: t('commit.dropDone', { hash: commit.shortHash }) }).catch(() => {});
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.error(JSON.stringify({ prefix: '[context-menu]', event: 'drop_commit_error', hash: commit.hash, error: message }));
            const payload = formatOperationError(message, 'commit.dropFailed');
            void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
          }
        }), true);
      },
    },
    { type: "separator" },
    {
      // 推送此前所有提交：把当前分支推到远端（含所选提交）
      label: t('commit.pushUpTo'),
      action: async () => {
        const branch = getState().branches.find(b => b.isCurrent)?.name
          ?? getState().branches.find(b => !b.isRemote && b.commit === commit.hash)?.name;
        if (!branch) {
          void host.toast({ kind: 'error', message: t('commit.pushNoBranch') }).catch(() => {});
          return;
        }
        try {
          const res = await service.pushUpTo(directory, commit.hash, branch);
          void host.toast({ kind: 'success', message: t('commit.pushUpToDone', { ref: res.ref }) }).catch(() => {});
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(JSON.stringify({ prefix: '[context-menu]', event: 'push_up_to_error', hash: commit.hash, error: message }));
          // git 的非快进拒绝需提示先拉取
          const rejected = message.toLowerCase().includes('rejected') || message.toLowerCase().includes('non-fast-forward');
          const payload = rejected
            ? { message: t('commit.pushUpToRejected'), copy: { text: message } }
            : formatOperationError(message, 'commit.pushUpToFailed');
          void host.toast({
            kind: 'error',
            ...payload,
            dismiss: true,
          }).catch(() => {});
        }
      },
    },
    { type: "separator" },
    {
      label: t('commit.newBranch'),
      action: () => {
        // 与侧栏新建分支共用同一对话框，差异仅标题、起点说明与创建后的提交列表刷新
        showCreateBranchDialog({
          service,
          directory,
          startPoint: commit.hash,
          startPointLabel: t('dialog.basedOn', { info: `${commit.shortHash} - ${commit.message}` }),
          titleKey: 'dialog.branchFromCommit',
          entry: 'context-menu',
          onCreated: () => reloadCommits(service, directory),
        });
      },
    },
    {
      label: t('commit.newTag'),
      action: () => {
        showPromptDialog(
          t('commit.newTag'),
          [{ label: t('dialog.tagName'), placeholder: t('dialog.tagNamePlaceholder') }],
          async (values) => {
            const name = values[0]?.trim() ?? '';
            if (!name) return;
            try {
              await service.createTag(directory, name, commit.hash);
              const tags = await service.getTags(directory).catch(() => getState().tags);
              setState(s => { s.tags = tags; });
              void host.toast({ kind: 'success', message: t('commit.newTagDone', { name }) }).catch(() => {});
              await reloadCommits(service, directory);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              console.error(JSON.stringify({ prefix: '[context-menu]', event: 'new_tag_error', hash: commit.hash, error: message }));
              const payload = formatOperationError(message, 'commit.newTagFailed');
              void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
            }
          },
        );
      },
    },
  ];
}

/** 多选批量右键菜单项 @param hashes 选中提交哈希（旧→新） */
function buildBatchCommitItems(
  hashes: string[],
  service: ServiceClient,
  directory: string
): (MenuItem | MenuSeparator)[] {
  return [
    {
      label: t('batch.selected', { n: hashes.length }),
      disabled: true,
      action: () => {},
    },
    { type: "separator" },
    {
      label: t('batch.copyHashes'),
      action: async () => {
        await copyToClipboard(hashes.join('\n'), 'hash-list');
      },
    },
    {
      label: t('batch.cherryPickAll', { n: hashes.length }),
      action: () => {
        showConfirmDialog(t('batch.confirmCherryPick', { n: hashes.length }), () => runCommitGuarded('commit.cherryPick', async () => {
        console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'batch_cherry_pick_start', count: hashes.length }));
        let done = 0;
        for (const hash of hashes) {
          try {
            await service.cherryPick(directory, hash);
            done += 1;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.error(JSON.stringify({
              prefix: '[context-menu]',
              event: 'batch_cherry_pick_error',
              hash,
              done,
              total: hashes.length,
              error: message,
            }));
            // 中断：提示已完成数量与失败原因，并刷新已生效的部分
            await reloadCommits(service, directory);
            const conflict = message.toLowerCase().includes('conflict')
              || message.toLowerCase().includes('cherry-pick is already in progress');
            if (conflict) {
              await showSequenceConflictDialog(service, directory, 'cherry-pick', () => reloadCommits(service, directory));
              return;
            }
            const payload = formatOperationError(message, 'commit.cherryPickFailed');
            void host.toast({
              kind: 'error',
              ...payload,
              dismiss: true,
            }).catch(() => {});
            return;
          }
        }
        await reloadCommits(service, directory);
        console.debug(JSON.stringify({ prefix: '[context-menu]', event: 'batch_cherry_pick_done', count: done }));
        void host.toast({ kind: 'success', message: t('batch.cherryPickDone', { n: done }) }).catch(() => {});
        }));
      },
    },
    {
      label: t('batch.revertAll', { n: hashes.length }),
      action: () => {
        showConfirmDialog(t('batch.confirmRevert', { n: hashes.length }), () => runCommitGuarded('commit.revert', async () => {
          let done = 0;
          for (const hash of hashes) {
            try {
              await service.revert(directory, hash);
              done += 1;
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              console.error(JSON.stringify({
                prefix: '[context-menu]',
                event: 'batch_revert_error',
                hash,
                done,
                total: hashes.length,
                error: message,
              }));
              // 中断：刷新已生效部分并提示原因
              await reloadCommits(service, directory);
              const conflict = message.toLowerCase().includes('conflict')
                || message.toLowerCase().includes('revert is already in progress');
              if (conflict) {
                await showSequenceConflictDialog(service, directory, 'revert', () => reloadCommits(service, directory));
                return;
              }
              const payload = formatOperationError(message, 'commit.revertFailed');
              void host.toast({
                kind: 'error',
                ...payload,
                dismiss: true,
              }).catch(() => {});
              return;
            }
          }
          await reloadCommits(service, directory);
          void host.toast({ kind: 'success', message: t('batch.revertDone', { n: done }) }).catch(() => {});
        }));
      },
    },
  ];
}

/**
 * 标签右键菜单：检出（分离 HEAD）、复制标签名、删除
 * @param e 右键事件
 * @param tag 标签信息
 * @param service 服务客户端
 * @param directory 仓库目录
 */
export function showTagContextMenu(
  e: MouseEvent,
  tag: { name: string; commit: string },
  service: ServiceClient,
  directory: string,
): void {
  hideContextMenu();
  const menu = html`
    <div id="git-context-menu" class="gm-ctx-menu gm-menu" role="menu" style="left: ${e.clientX}px; top: ${e.clientY}px;"></div>
  `;
  const addItem = (label: string, action: () => void | Promise<void>, danger = false): void => {
    const el = document.createElement('div');
    el.textContent = label;
    el.className = danger ? 'gm-ctx-item gm-ctx-item-danger' : 'gm-ctx-item';
    el.setAttribute('role', 'menuitem');
    menu.appendChild(el);
    el.addEventListener('click', () => {
      hideContextMenu();
      void action();
    });
  };
  const refreshRefs = async (): Promise<void> => {
    const branches = await service.getBranches(directory).catch(() => getState().branches);
    const tags = await service.getTags(directory).catch(() => getState().tags);
    setState(s => { s.branches = branches; s.tags = tags; });
  };
  addItem(t('tag.checkout'), async () => {
    try {
      await service.checkoutTag(directory, tag.name);
      await refreshRefs();
      await reloadCommits(service, directory);
      void host.toast({ kind: 'success', message: t('op.checkoutDone', { name: tag.name }) }).catch(() => {});
    } catch (err) {
      showOperationError(err, 'op.failed', '[context-menu]', 'tag_checkout_error');
    }
  });
  addItem(t('tag.copyName'), async () => {
    try {
      await host.writeClipboard(tag.name);
    } catch {
      void host.toast({ kind: 'error', message: t('workspace.copyFailed') }).catch(() => {});
    }
  });
  addItem(t('tag.delete'), () => {
    showConfirmDialog(t('tag.deleteConfirm', { name: tag.name }), async () => {
      try {
        await service.deleteTag(directory, tag.name);
        await refreshRefs();
        await reloadCommits(service, directory);
        void host.toast({ kind: 'success', message: t('tag.deleteDone', { name: tag.name }) }).catch(() => {});
      } catch (err) {
        showOperationError(err, 'op.failed', '[context-menu]', 'tag_delete_error');
      }
    }, true);
  }, true);
  document.body.appendChild(menu);
  disposeKeyboard = bindMenuKeyboard({
    container: menu,
    itemSelector: '.gm-ctx-item',
    onClose: hideContextMenu,
  });
  bindOutsideClick(menu);
}
