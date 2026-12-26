/**
 * 全局 Git 操作状态（跨组件共享）
 *
 * 右键菜单的 checkout/merge/rebase/push 等长操作与提交/更新共用：
 * - 顶部进度条与 aria-live 状态文案读取同一状态；
 * - 执行期间阻止其它写操作重复进入（菜单动作、更新、删除等）。
 */

/** 操作状态快照 */
export interface OperationStatus {
  /** 是否有写操作进行中 */
  busy: boolean;
  /** 当前展示的进行中文案（已翻译；无操作时为 null） */
  label: string | null;
}

let activeCount = 0;
let currentLabel: string | null = null;
const listeners = new Set<(status: OperationStatus) => void>();

/** 通知全部订阅者当前状态 */
function emit(): void {
  const snapshot: OperationStatus = { busy: activeCount > 0, label: currentLabel };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // 订阅者异常不应阻断操作流程
    }
  }
}

/**
 * 开始一个写操作：返回幂等的结束函数
 * @param label 进行中展示的文案（调用方已翻译）
 * @returns 结束本次操作的回调
 */
export function beginOperation(label: string): () => void {
  activeCount += 1;
  currentLabel = label;
  emit();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeCount = Math.max(0, activeCount - 1);
    if (activeCount === 0) currentLabel = null;
    emit();
  };
}

/** 当前是否有写操作进行中 */
export function isOperationActive(): boolean {
  return activeCount > 0;
}

/**
 * 订阅操作状态变化
 * @param listener 状态回调
 * @returns 取消订阅函数
 */
export function subscribeOperation(listener: (status: OperationStatus) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
