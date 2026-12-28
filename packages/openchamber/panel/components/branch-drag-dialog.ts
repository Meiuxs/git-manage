/**
 * 分支拖拽操作选择对话框
 *
 * 把分支 A 拖到分支 B 上时询问执行 Merge 还是 Rebase，并说明将涉及的分支切换。
 */

import { html } from '../html';
import { t } from '../i18n';
import { registerDialogClose, setupDialogShell } from './dialogs';

/** 拖拽选择结果 */
export type BranchDropAction = 'merge' | 'rebase';

/** 拖拽对话框参数 */
export interface BranchDropDialogOptions {
  source: string;
  target: string;
  onChoose: (action: BranchDropAction) => void | Promise<void>;
}

/**
 * 显示分支拖拽操作选择对话框
 */
export function showBranchDropDialog(options: BranchDropDialogOptions): void {
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w420">
        <div class="gm-dialog-title">${t('branchDrop.title')}</div>
        <div class="gm-dialog-desc">${t('branchDrop.description', { source: options.source, target: options.target })}</div>
        <div class="gm-dialog-note">${t('branchDrop.mergeHint', { source: options.source, target: options.target })}</div>
        <div class="gm-dialog-note">${t('branchDrop.rebaseHint', { source: options.source, target: options.target })}</div>
        <div class="gm-dialog-actions">
          <button type="button" class="oc-sdk-btn oc-sdk-btn-secondary" data-role="branch-drop-cancel">${t('dialog.cancel')}</button>
          <button type="button" class="oc-sdk-btn oc-sdk-btn-secondary" data-role="branch-drop-rebase">${t('branchDrop.rebase')}</button>
          <button type="button" class="oc-sdk-btn oc-sdk-btn-primary" data-role="branch-drop-merge">${t('branchDrop.merge')}</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: ReturnType<typeof setupDialogShell> | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    overlay.remove();
  };
  untrack = registerDialogClose(close);
  shell = setupDialogShell(overlay, { onEscape: close });
  overlay.querySelector('[data-role="branch-drop-cancel"]')?.addEventListener('click', close);
  overlay.addEventListener('click', event => {
    if (event.target === overlay) close();
  });
  const choose = (action: BranchDropAction): void => {
    const run = options.onChoose(action);
    close();
    void Promise.resolve(run).catch(() => {});
  };
  overlay.querySelector('[data-role="branch-drop-merge"]')?.addEventListener('click', () => choose('merge'));
  overlay.querySelector('[data-role="branch-drop-rebase"]')?.addEventListener('click', () => choose('rebase'));
  overlay.querySelector<HTMLButtonElement>('[data-role="branch-drop-merge"]')?.focus();
}
