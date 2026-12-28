/**
 * 推送 / 获取远程选项对话框
 *
 * 支持目标远程/分支选择、推送标签、prune、dry-run、设置 upstream；
 * 强推使用 --force-with-lease 并在执行前二次确认与说明。
 */

import { html, raw } from '../html';
import { t } from '../i18n';
import { host } from '../host';
import {
  mountButton,
  mountCheckbox,
  mountSelect,
  mountTextField,
  type ButtonHandle,
  type CheckboxHandle,
  type SelectHandle,
  type TextFieldHandle,
} from '@openchamber/sdk/ui';
import { formatOperationError, errorText } from './errors';
import { registerDialogClose, setupDialogShell, focusFirstDialogControl } from './dialogs';
import { showConfirmDialog } from './dialogs';
import type { ServiceClient } from '../service';
import { setState, WORKSPACE_REFRESH_EVENT } from '../state';

/** 推送对话框入参 */
export interface PushDialogOptions {
  service: ServiceClient;
  directory: string;
  remotes: string[];
  currentBranch: string | null;
  defaultRemote?: string | null;
  onDone?: () => void | Promise<void>;
}

/** 获取对话框入参 */
export interface FetchDialogOptions {
  service: ServiceClient;
  directory: string;
  remotes: string[];
  currentBranch: string | null;
  onDone?: () => void | Promise<void>;
}

/** 通用模态壳与句柄清理 */
function createDialogShell(titleKey: string, bodyHtml: string): {
  kit: Array<{ dispose: () => void }>;
  close: () => void;
  overlay: HTMLElement;
  shell: ReturnType<typeof setupDialogShell>;
} {
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w420">
        <div class="gm-dialog-title">${t(titleKey)}</div>
        ${raw(bodyHtml)}
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const kit: Array<{ dispose: () => void }> = [];
  let shell: ReturnType<typeof setupDialogShell> | null = setupDialogShell(overlay, { onEscape: () => close() });
  let closed = false;
  let untrack: (() => void) | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    for (const handle of kit.reverse()) {
      try { handle.dispose(); } catch { /* ignore */ }
    }
    overlay.remove();
  };
  untrack = registerDialogClose(close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  return { kit, close, overlay, shell: shell! };
}

/**
 * 推送选项对话框
 */
export function showPushDialog(options: PushDialogOptions): void {
  const { service, directory } = options;
  const remotes = options.remotes.length > 0 ? options.remotes : ['origin'];
  const remoteDefault = options.defaultRemote && remotes.includes(options.defaultRemote)
    ? options.defaultRemote
    : (remotes.includes('origin') ? 'origin' : remotes[0]!);
  const current = options.currentBranch ?? '';
  let remote = remoteDefault;
  let localBranch = current;
  let targetBranch = current;
  let setUpstream = !current;
  let tagsAll = false;
  let dryRun = false;
  let forceWithLease = false;

  const { kit, close, overlay } = createDialogShell(
    'push.dialogTitle',
    `
      <div class="gm-dialog-desc">${t('push.description')}</div>
      <div class="gm-dialog-label">${t('push.remote')}</div>
      <div data-role="push-remote" class="gm-dialog-slot"></div>
      <div class="gm-dialog-label">${t('push.localBranch')}</div>
      <div data-role="push-local" class="gm-dialog-slot"></div>
      <div class="gm-dialog-label">${t('push.targetBranch')}</div>
      <div data-role="push-target" class="gm-dialog-slot"></div>
      <div class="gm-dialog-options">
        <div data-role="push-upstream" class="gm-dialog-slot"></div>
        <div data-role="push-tags" class="gm-dialog-slot"></div>
        <div data-role="push-dry" class="gm-dialog-slot"></div>
        <div data-role="push-force" class="gm-dialog-slot"></div>
      </div>
      <div class="gm-dialog-note" data-role="push-force-note" hidden>${t('push.forceWithLeaseHint')}</div>
      <div class="gm-dialog-error" data-role="push-error" role="alert" hidden></div>
      <div class="gm-dialog-actions">
        <div data-role="push-cancel" class="gm-dialog-slot"></div>
        <div data-role="push-ok" class="gm-dialog-slot"></div>
      </div>
    `,
  );

  const remoteSelect: SelectHandle = mountSelect(
    overlay.querySelector('[data-role="push-remote"]')!,
    {
      value: remote,
      options: remotes.map(name => ({ id: name, label: name })),
      onChange: (id) => { remote = id; },
    },
  );
  kit.push(remoteSelect);

  const localField: TextFieldHandle = mountTextField(
    overlay.querySelector('[data-role="push-local"]')!,
    {
      value: localBranch,
      placeholder: t('push.localBranchPlaceholder'),
      onChange: (value) => { localBranch = value; },
    },
  );
  kit.push(localField);

  const targetField: TextFieldHandle = mountTextField(
    overlay.querySelector('[data-role="push-target"]')!,
    {
      value: targetBranch,
      placeholder: t('push.targetBranchPlaceholder'),
      onChange: (value) => { targetBranch = value; },
    },
  );
  kit.push(targetField);

  const check = (selector: string, props: { label: string; checked: boolean; description?: string; onChange: (v: boolean) => void }): CheckboxHandle => {
    const handle = mountCheckbox(overlay.querySelector(selector)!, props);
    kit.push(handle);
    return handle;
  };
  check('[data-role="push-upstream"]', {
    label: t('push.setUpstream'),
    checked: setUpstream,
    onChange: (value) => { setUpstream = value; },
  });
  check('[data-role="push-tags"]', {
    label: t('push.tagsAll'),
    description: t('push.tagsAllHint'),
    checked: tagsAll,
    onChange: (value) => { tagsAll = value; },
  });
  check('[data-role="push-dry"]', {
    label: t('push.dryRun'),
    checked: dryRun,
    onChange: (value) => { dryRun = value; },
  });
  const forceNote = overlay.querySelector('[data-role="push-force-note"]') as HTMLElement;
  check('[data-role="push-force"]', {
    label: t('push.forceWithLease'),
    checked: forceWithLease,
    onChange: (value) => {
      forceWithLease = value;
      forceNote.hidden = !value;
    },
  });

  const errorEl = overlay.querySelector('[data-role="push-error"]') as HTMLElement;
  let busy = false;
  let okButton: ButtonHandle;
  const runPush = async (): Promise<void> => {
    if (busy) return;
    const local = localBranch.trim();
    const target = targetBranch.trim();
    if (!local && !tagsAll) {
      errorEl.hidden = false;
      errorEl.textContent = t('push.branchRequired');
      localField.update({ error: t('push.branchRequired') });
      return;
    }
    busy = true;
    okButton.update({ loading: true, disabled: true });
    errorEl.hidden = true;
    try {
      await service.push(directory, {
        remote,
        ...(local ? { localBranch: local, branch: target || local } : {}),
        ...(setUpstream ? { setUpstream: true } : {}),
        ...(tagsAll ? { tags: true } : {}),
        ...(dryRun ? { dryRun: true } : {}),
        ...(forceWithLease ? { forceWithLease: true } : {}),
      });
      void host.toast({
        kind: 'success',
        message: t(dryRun ? 'push.dryRunDone' : 'push.done'),
      }).catch(() => {});
      window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
      close();
      await options.onDone?.();
    } catch (error) {
      const raw = errorText(error);
      const payload = formatOperationError(raw, 'push.failed');
      errorEl.hidden = false;
      errorEl.textContent = payload.message;
      void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
      busy = false;
      if (overlay.isConnected) okButton.update({ loading: false, disabled: false });
    }
  };

  okButton = mountButton(overlay.querySelector('[data-role="push-ok"]')!, {
    label: t('push.action'),
    variant: 'default',
    onClick: () => {
      if (forceWithLease) {
        showConfirmDialog(t('push.confirmForce'), () => { void runPush(); }, true, undefined, {
          confirmLabel: t('push.action'),
        });
      } else {
        void runPush();
      }
    },
  });
  kit.push(okButton);
  const cancelButton = mountButton(overlay.querySelector('[data-role="push-cancel"]')!, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  kit.push(cancelButton);
  focusFirstDialogControl(overlay, overlay.querySelector<HTMLInputElement>('[data-role="push-local"] input'));
}

/**
 * 获取远程选项对话框
 */
export function showFetchDialog(options: FetchDialogOptions): void {
  const { service, directory } = options;
  const remotes = options.remotes.length > 0 ? options.remotes : ['origin'];
  const defaultRemote = remotes.includes('origin') ? 'origin' : remotes[0]!;
  let remote = defaultRemote;
  let branch = '';
  let prune = true;
  let tags = false;
  let all = false;
  let dryRun = false;

  const { kit, close, overlay } = createDialogShell(
    'fetch.dialogTitle',
    `
      <div class="gm-dialog-desc">${t('fetch.description')}</div>
      <div class="gm-dialog-label">${t('fetch.remote')}</div>
      <div data-role="fetch-remote" class="gm-dialog-slot"></div>
      <div class="gm-dialog-label">${t('fetch.branch')}</div>
      <div data-role="fetch-branch" class="gm-dialog-slot"></div>
      <div class="gm-dialog-options">
        <div data-role="fetch-all" class="gm-dialog-slot"></div>
        <div data-role="fetch-prune" class="gm-dialog-slot"></div>
        <div data-role="fetch-tags" class="gm-dialog-slot"></div>
        <div data-role="fetch-dry" class="gm-dialog-slot"></div>
      </div>
      <div class="gm-dialog-error" data-role="fetch-error" role="alert" hidden></div>
      <div class="gm-dialog-actions">
        <div data-role="fetch-cancel" class="gm-dialog-slot"></div>
        <div data-role="fetch-ok" class="gm-dialog-slot"></div>
      </div>
    `,
  );

  const remoteSelect = mountSelect(overlay.querySelector('[data-role="fetch-remote"]')!, {
    value: remote,
    options: remotes.map(name => ({ id: name, label: name })),
    disabled: all,
    onChange: (id) => { remote = id; },
  });
  kit.push(remoteSelect);
  const branchField = mountTextField(overlay.querySelector('[data-role="fetch-branch"]')!, {
    value: branch,
    placeholder: t('fetch.branchPlaceholder'),
    disabled: all,
    onChange: (value) => { branch = value; },
  });
  kit.push(branchField);
  const check = (selector: string, props: { label: string; checked: boolean; description?: string; onChange: (v: boolean) => void }): CheckboxHandle => {
    const handle = mountCheckbox(overlay.querySelector(selector)!, props);
    kit.push(handle);
    return handle;
  };
  check('[data-role="fetch-all"]', {
    label: t('fetch.allRemotes'),
    checked: all,
    onChange: (value) => {
      all = value;
      remoteSelect.update({ disabled: value });
      branchField.update({ disabled: value });
    },
  });
  check('[data-role="fetch-prune"]', {
    label: t('fetch.prune'),
    description: t('fetch.pruneHint'),
    checked: prune,
    onChange: (value) => { prune = value; },
  });
  check('[data-role="fetch-tags"]', {
    label: t('fetch.tags'),
    checked: tags,
    onChange: (value) => { tags = value; },
  });
  check('[data-role="fetch-dry"]', {
    label: t('fetch.dryRun'),
    checked: dryRun,
    onChange: (value) => { dryRun = value; },
  });

  const errorEl = overlay.querySelector('[data-role="fetch-error"]') as HTMLElement;
  let busy = false;
  let okButton: ButtonHandle;
  const runFetch = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    okButton.update({ loading: true, disabled: true });
    errorEl.hidden = true;
    try {
      await service.fetch(directory, {
        ...(all ? { all: true } : { remote, ...(branch.trim() ? { branch: branch.trim() } : {}) }),
        prune,
        ...(tags ? { tags: true } : {}),
        ...(dryRun ? { dryRun: true } : {}),
      });
      void host.toast({
        kind: 'success',
        message: t(dryRun ? 'fetch.dryRunDone' : 'fetch.done'),
      }).catch(() => {});
      setState(s => { if (!dryRun) s.lastFetchAt = Date.now(); });
      window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
      close();
      await options.onDone?.();
    } catch (error) {
      const raw = errorText(error);
      const payload = formatOperationError(raw, 'fetch.failed');
      errorEl.hidden = false;
      errorEl.textContent = payload.message;
      void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
      busy = false;
      if (overlay.isConnected) okButton.update({ loading: false, disabled: false });
    }
  };
  okButton = mountButton(overlay.querySelector('[data-role="fetch-ok"]')!, {
    label: t('fetch.action'),
    variant: 'default',
    onClick: () => { void runFetch(); },
  });
  kit.push(okButton);
  const cancelButton = mountButton(overlay.querySelector('[data-role="fetch-cancel"]')!, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  kit.push(cancelButton);
  focusFirstDialogControl(overlay, overlay.querySelector<HTMLInputElement>('[data-role="fetch-branch"] input'));
}
