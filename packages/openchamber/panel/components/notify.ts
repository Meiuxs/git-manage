/**
 * 面板内动作通知卡片
 *
 * 对齐 IDEA 通知交互：正文 + 动作按钮（还原 / 删除跟踪 / 撤销提交等），
 * 默认 15 秒自动过期（悬停或键盘焦点在内暂停计时），同一时刻仅保留一条，
 * 动作失败保留卡片可重试。动作使用原生 button，可 Tab 聚焦、Enter/Space 触发。
 */

import { t } from '../i18n';
import { host } from '../host';
import { formatOperationError } from './errors';

/** 通知自动过期时长（悬停/聚焦时暂停计时） */
const NOTIFY_TTL_MS = 15000;

/** 单个动作定义 */
export interface NotifyAction {
  /** 按钮文案 */
  label: string;
  /** 动作标识（日志与错误文案选择） */
  kind: string;
  /** 执行动作；resolve 关闭卡片，reject 保留并提示 */
  run: () => Promise<void>;
}

/** 通用通知参数 */
interface NotifyOptions {
  /** 卡片 DOM id（测试与同刻单条管理使用） */
  id: string;
  /** 通知正文 */
  message: string;
  /** 动作列表（按顺序横排） */
  actions: NotifyAction[];
  /** 日志事件前缀标识 */
  eventPrefix: string;
  /** 动作失败时的兜底文案键映射 */
  fallbackKeyOf: (kind: string) => string;
  /** 附加到结构化日志的上下文字段（如 branch/hash） */
  logDetail?: Record<string, unknown>;
}

/** 通用动作通知参数 */
export interface ActionNotifyOptions {
  /** 卡片 DOM id（测试与同刻单条管理使用） */
  id: string;
  /** 通知正文 */
  message: string;
  /** 动作按钮列表 */
  actions: NotifyAction[];
  /** 日志事件前缀 */
  eventPrefix: string;
  /** 动作失败时的兜底文案键（缺省 op.failed） */
  fallbackMessageKey?: string;
}

/**
 * 显示通用动作通知卡片（错误恢复动作、重试入口等复用）
 * @param options 卡片 id、正文、动作与失败兜底键
 */
export function showActionNotify(options: ActionNotifyOptions): void {
  showNotify({
    id: options.id,
    message: options.message,
    actions: options.actions,
    eventPrefix: options.eventPrefix,
    fallbackKeyOf: () => options.fallbackMessageKey ?? 'op.failed',
  });
}

/** 分支删除通知（对齐 IDEA GitDeleteBranchOperation 通知：正文 + 还原/删除跟踪的分支动作） */
export interface BranchDeletedNotifyOptions {
  branchName: string;
  /** 本地分支提供"还原"动作（远程分支不传 → 仅正文无动作） */
  onRestore?: () => Promise<void>;
  /** 服务端 canDeleteTracking 且有 upstream 时提供（context-menu 据此传入） */
  onDeleteTracking?: () => Promise<void>;
}

/** 批量删除分支通知参数 */
export interface BatchBranchesDeletedNotifyOptions {
  /** 被删除分支数量 */
  count: number;
  /** 还原全部被删除分支 */
  onRestore?: () => Promise<void>;
}

/** 提交成功通知参数 */
export interface CommitNotifyOptions {
  /** 短哈希（展示用） */
  hash: string;
  /** 撤销该提交 */
  onUndo: () => Promise<void>;
}

/** 当前展示中的通知关闭函数（同刻仅一条：新的 show 先关闭旧卡片） */
let currentClose: (() => void) | null = null;

/**
 * 显示通用动作通知卡片
 * @param options 卡片 id、正文、动作与失败兜底键
 */
function showNotify(options: NotifyOptions): void {
  // 同刻仅一条：先关闭旧卡片（旧 close 幂等且自清理 currentClose）
  currentClose?.();

  const card = document.createElement('div');
  card.id = options.id;
  card.className = 'gm-notify';
  card.setAttribute('role', 'status');

  const message = document.createElement('div');
  message.textContent = options.message;
  card.appendChild(message);

  /** 剩余存活毫秒数（悬停/聚焦暂停时据此扣减并恢复计时） */
  let remaining = NOTIFY_TTL_MS;
  /** 本轮计时启动时刻 */
  let startedAt = 0;
  /** 自动过期计时器句柄（null 表示未在计时） */
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  /** 关闭通知：清理计时器与 DOM（幂等，重复调用无副作用） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (currentClose === close) currentClose = null;
    card.remove();
    console.debug(JSON.stringify({
      prefix: '[notify]',
      event: `${options.eventPrefix}_close`,
      ...(options.logDetail ?? {}),
    }));
  };
  currentClose = close;

  /** 启动（或恢复）自动过期计时 */
  const startTimer = (): void => {
    if (closed || timer !== null) return;
    startedAt = Date.now();
    timer = setTimeout(() => {
      timer = null;
      console.debug(JSON.stringify({
        prefix: '[notify]',
        event: `${options.eventPrefix}_expire`,
        ...(options.logDetail ?? {}),
      }));
      close();
    }, remaining);
  };

  /** 暂停计时：扣减已消耗时长后释放句柄 */
  const pauseTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
  };

  if (options.actions.length > 0) {
    const row = document.createElement('div');
    row.className = 'gm-notify-actions';
    for (const action of options.actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      button.className = 'gm-notify-link';
      /** 动作执行中（防重复点击哨兵） */
      let busy = false;

      button.addEventListener('mouseenter', () => {
        button.classList.add('gm-notify-link-hover');
      });
      button.addEventListener('mouseleave', () => {
        button.classList.remove('gm-notify-link-hover');
      });

      button.addEventListener('click', () => {
        if (busy || closed) return;
        busy = true;
        // 运行时状态：执行中禁点 + 降透明度
        button.style.opacity = '0.6';
        button.style.pointerEvents = 'none';
        void (async () => {
          try {
            await action.run();
            console.debug(JSON.stringify({
              prefix: '[notify]',
              event: `${options.eventPrefix}_action_success`,
              action: action.kind,
              ...(options.logDetail ?? {}),
            }));
            close();
          } catch (err) {
            // 失败不 expire：toast 提示 + 卡片保留 + 按钮恢复可点
            busy = false;
            button.style.opacity = '';
            button.style.pointerEvents = '';
            const raw = err instanceof Error ? err.message : String(err);
            const fallbackKey = options.fallbackKeyOf(action.kind);
            console.error(JSON.stringify({
              prefix: '[notify]',
              event: `${options.eventPrefix}_action_error`,
              action: action.kind,
              error: raw,
              ...(options.logDetail ?? {}),
            }));
            const payload = formatOperationError(raw, fallbackKey);
            void host.toast({ kind: 'error', ...payload, dismiss: true })
              .catch((toastErr) => {
                console.error(JSON.stringify({ prefix: '[notify]', event: 'notify_toast_error', error: String(toastErr) }));
              });
          }
        })();
      });

      row.appendChild(button);
    }
    card.appendChild(row);
  }

  // 悬停/键盘焦点停留在卡片内时暂停过期计时，离开后恢复
  card.addEventListener('mouseenter', pauseTimer);
  card.addEventListener('mouseleave', startTimer);
  card.addEventListener('focusin', pauseTimer);
  card.addEventListener('focusout', (event) => {
    const next = (event as FocusEvent).relatedTarget;
    if (next instanceof Node && card.contains(next)) return;
    startTimer();
  });

  document.body.appendChild(card);
  startTimer();
  console.debug(JSON.stringify({
    prefix: '[notify]',
    event: `${options.eventPrefix}_show`,
    actions: options.actions.map(a => a.kind),
    ...(options.logDetail ?? {}),
  }));
}

/**
 * 显示分支删除通知卡片
 * @param options 通知内容与可选动作回调
 */
export function showBranchDeletedNotify(options: BranchDeletedNotifyOptions): void {
  const actions: NotifyAction[] = [];
  if (options.onRestore) {
    actions.push({ label: t('branch.restore'), kind: 'restore', run: options.onRestore });
  }
  if (options.onDeleteTracking) {
    actions.push({ label: t('branch.deleteTracking'), kind: 'deleteTracking', run: options.onDeleteTracking });
  }
  showNotify({
    id: 'git-branch-deleted-notify',
    message: t('branch.notifyDeleted', { name: options.branchName }),
    actions,
    eventPrefix: 'branch_notify',
    logDetail: { branch: options.branchName },
    fallbackKeyOf: (kind) => (
      kind === 'restore' ? 'branch.restoreFailed' : 'branch.deleteTrackingFailed'
    ),
  });
}

/**
 * 批量删除分支通知卡片（一次撤销全部）
 * @param options 数量与还原回调
 */
export function showBatchBranchesDeletedNotify(options: BatchBranchesDeletedNotifyOptions): void {
  const actions: NotifyAction[] = [];
  if (options.onRestore) {
    actions.push({ label: t('branch.restore'), kind: 'restoreAll', run: options.onRestore });
  }
  showNotify({
    id: 'git-branch-deleted-notify',
    message: t('branch.batchDeleteDone', { n: options.count }),
    actions,
    eventPrefix: 'branch_batch_notify',
    logDetail: { count: options.count },
    fallbackKeyOf: () => 'branch.restoreFailed',
  });
}

/**
 * 提交成功通知卡片（附带撤销提交动作）
 * @param options 短哈希与撤销回调
 */
export function showCommitNotify(options: CommitNotifyOptions): void {
  showNotify({
    id: 'git-commit-notify',
    message: t('workspace.commitSuccess', { hash: options.hash }),
    actions: [{ label: t('commit.uncommit'), kind: 'uncommit', run: options.onUndo }],
    eventPrefix: 'commit_notify',
    logDetail: { hash: options.hash },
    fallbackKeyOf: () => 'commit.uncommitFailed',
  });
}
