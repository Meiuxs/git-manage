/**
 * 交互式变基对话框
 *
 * 列出基准之后的线性提交，支持调整顺序与 pick / reword / edit / squash / fixup / drop；
 * 提交后调用 service 执行非交互式 rebase（GIT_SEQUENCE_EDITOR），冲突交由冲突处理流程。
 */

import { html } from '../html';
import { t } from '../i18n';
import { host } from '../host';
import { formatOperationError, errorText } from './errors';
import { registerDialogClose, setupDialogShell, showConfirmDialog } from './dialogs';
import type { RebaseAction, RebaseCommitInfo, RebasePlanEntry, ServiceClient } from '../service';
import { WORKSPACE_REFRESH_EVENT } from '../state';

/** 交互式变基对话框参数 */
export interface InteractiveRebaseOptions {
  service: ServiceClient;
  directory: string;
  /** 基准提交（不含）；null 表示从根提交开始 */
  base: string | null;
  onDone?: () => void | Promise<void>;
}

const ACTIONS: RebaseAction[] = ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'];

const ACTION_LABEL_KEYS: Record<RebaseAction, string> = {
  pick: 'rebase.actionPick',
  reword: 'rebase.actionReword',
  edit: 'rebase.actionEdit',
  squash: 'rebase.actionSquash',
  fixup: 'rebase.actionFixup',
  drop: 'rebase.actionDrop',
};

/**
 * 打开交互式变基对话框
 */
export function showInteractiveRebaseDialog(options: InteractiveRebaseOptions): void {
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-rebase-dialog">
        <div class="gm-dialog-title">${t('rebase.title')}</div>
        <div class="gm-dialog-desc">${t('rebase.description')}</div>
        <div class="gm-rebase-list" data-role="rebase-list">
          <div class="gm-rebase-loading" role="status">${t('rebase.loading')}</div>
        </div>
        <div class="gm-dialog-error" data-role="rebase-error" role="alert" hidden></div>
        <div class="gm-dialog-actions">
          <button type="button" class="oc-sdk-btn oc-sdk-btn-secondary" data-role="rebase-cancel">${t('dialog.cancel')}</button>
          <button type="button" class="oc-sdk-btn oc-sdk-btn-primary" data-role="rebase-apply" disabled>${t('rebase.apply')}</button>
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
  overlay.querySelector('[data-role="rebase-cancel"]')?.addEventListener('click', close);
  overlay.addEventListener('click', event => {
    if (event.target === overlay) close();
  });

  const listEl = overlay.querySelector('[data-role="rebase-list"]') as HTMLElement;
  const errorEl = overlay.querySelector('[data-role="rebase-error"]') as HTMLElement;
  const applyButton = overlay.querySelector('[data-role="rebase-apply"]') as HTMLButtonElement;

  let commits: RebaseCommitInfo[] = [];
  let entries: RebasePlanEntry[] = [];
  let busy = false;

  const syncApply = (): void => {
    applyButton.disabled = busy || entries.length === 0;
  };

  const renderList = (): void => {
    listEl.replaceChildren();
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gm-rebase-empty';
      empty.textContent = t('rebase.empty');
      listEl.appendChild(empty);
      return;
    }
    const subjectByHash = new Map(commits.map(commit => [commit.hash, commit]));
    entries.forEach((entry, index) => {
      const commit = subjectByHash.get(entry.hash);
      const row = document.createElement('div');
      row.className = 'gm-rebase-row';
      row.dataset.hash = entry.hash;
      row.dataset.index = String(index);

      const order = document.createElement('span');
      order.className = 'gm-rebase-order';
      order.textContent = String(index + 1);

      const info = document.createElement('div');
      info.className = 'gm-rebase-info';
      const hashEl = document.createElement('code');
      hashEl.className = 'gm-rebase-hash';
      hashEl.textContent = commit?.shortHash ?? entry.hash.slice(0, 7);
      const subjectEl = document.createElement('span');
      subjectEl.className = 'gm-rebase-subject';
      subjectEl.textContent = commit?.subject ?? '';
      subjectEl.title = commit?.subject ?? '';
      info.append(hashEl, subjectEl);

      const select = document.createElement('select');
      select.className = 'gm-rebase-select';
      select.dataset.role = 'rebase-action';
      select.setAttribute('aria-label', t('rebase.actionLabel'));
      for (const action of ACTIONS) {
        const option = document.createElement('option');
        option.value = action;
        option.textContent = t(ACTION_LABEL_KEYS[action]);
        if (action === entry.action) option.selected = true;
        select.appendChild(option);
      }
      select.addEventListener('change', () => {
        entry.action = select.value as RebaseAction;
        if (entry.action !== 'reword' && entry.message === undefined) {
          entry.message = commit?.subject ?? '';
        }
        syncRewordVisibility();
      });

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'gm-rebase-move';
      up.dataset.role = 'rebase-up';
      up.title = t('rebase.moveUp');
      up.setAttribute('aria-label', t('rebase.moveUp'));
      up.textContent = '↑';
      up.disabled = index === 0;
      up.addEventListener('click', () => {
        if (index <= 0) return;
        const temp = entries[index - 1]!;
        entries[index - 1] = entry;
        entries[index] = temp;
        renderList();
      });

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'gm-rebase-move';
      down.dataset.role = 'rebase-down';
      down.title = t('rebase.moveDown');
      down.setAttribute('aria-label', t('rebase.moveDown'));
      down.textContent = '↓';
      down.disabled = index === entries.length - 1;
      down.addEventListener('click', () => {
        if (index >= entries.length - 1) return;
        const temp = entries[index + 1]!;
        entries[index + 1] = entry;
        entries[index] = temp;
        renderList();
      });

      row.append(order, info, select, up, down);

      if (entry.action === 'reword') {
        const messageRow = document.createElement('div');
        messageRow.className = 'gm-rebase-message';
        messageRow.dataset.role = 'rebase-message-row';
        const input = document.createElement('textarea');
        input.className = 'gm-rebase-message-input';
        input.dataset.role = 'rebase-message';
        input.rows = 2;
        input.placeholder = t('rebase.messagePlaceholder');
        input.setAttribute('aria-label', t('rebase.messageLabel'));
        input.value = entry.message ?? commit?.subject ?? '';
        input.addEventListener('input', () => {
          entry.message = input.value;
        });
        messageRow.appendChild(input);
        row.appendChild(messageRow);
      }
      listEl.appendChild(row);
    });
  };

  /** reword 行内输入框随动作切换显示（保留焦点） */
  const syncRewordVisibility = (): void => {
    renderList();
  };

  applyButton.addEventListener('click', () => {
    if (busy || entries.length === 0) return;
    for (const entry of entries) {
      if (entry.action === 'reword' && !(entry.message ?? '').trim()) {
        errorEl.hidden = false;
        errorEl.textContent = t('rebase.messageRequired');
        return;
      }
    }
    showConfirmDialog(t('rebase.confirmTitle'), () => {
      if (busy || closed) return;
      busy = true;
      errorEl.hidden = true;
      syncApply();
      const planned = entries.map(entry => ({
        hash: entry.hash,
        action: entry.action,
        ...(entry.action === 'reword' ? { message: entry.message ?? '' } : {}),
      }));
      void (async () => {
        try {
          await options.service.executeInteractiveRebase(options.directory, options.base, planned);
          void host.toast({ kind: 'success', message: t('rebase.done') }).catch(() => {});
          window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
          close();
          await options.onDone?.();
        } catch (error) {
          const raw = errorText(error);
          const payload = formatOperationError(raw, 'rebase.failed');
          void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
          window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
          // 冲突时 rebase 会停在中间态：关闭对话框并刷新，让工作区横幅/冲突对话框接管
          close();
          await options.onDone?.();
        }
      })();
    }, true, undefined, { confirmLabel: t('rebase.apply') });
  });

  void (async () => {
    try {
      commits = await options.service.getRebasePlan(options.directory, options.base);
      if (closed) return;
      entries = commits.map(commit => ({ hash: commit.hash, action: 'pick' as RebaseAction }));
      renderList();
      syncApply();
    } catch (error) {
      if (closed) return;
      listEl.replaceChildren();
      const note = document.createElement('div');
      note.className = 'gm-rebase-empty';
      note.textContent = t('rebase.loadFailed');
      listEl.appendChild(note);
      errorEl.hidden = false;
      errorEl.textContent = errorText(error);
    }
  })();
}
