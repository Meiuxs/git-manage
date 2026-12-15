/**
 * 变更文件相关的只读/可编辑文本对话框与文件历史列表
 *
 * 沙箱 iframe 里不能依赖 window.prompt / 系统编辑器，所以：
 * - 「打开仓库版本」在面板内用只读文本查看器展示
 * - 「编辑源文件」用可编辑文本域 + 宿主 writeFile 保存
 * - 「创建补丁」把 patch 放进同一查看器，可复制
 * - 「此处为止的历史」用轻量列表展示该文件的提交
 */

import { html } from '../html';
import { t, getLang } from '../i18n';
import type { CommitInfo } from '../state';
import { host } from '../host';
import { showOperationError } from './errors';
import { isTopmostOverlay } from './overlay-stack';

/** 文本查看/编辑对话框参数 */
export interface TextDialogOptions {
  /** 标题 */
  title: string;
  /** 副标题（通常是文件路径） */
  subtitle?: string;
  /** 初始内容 */
  content: string;
  /** 只读模式 */
  readOnly?: boolean;
  /** 内容是否被截断 */
  truncated?: boolean;
  /** 额外提示（例如手动切到其他项目时禁止另存为） */
  note?: string;
  /** 保存回调（只读模式忽略）；抛错时对话框保留并提示 */
  onSave?: (content: string) => Promise<void>;
  /** 另存为回调（可选，例如把补丁保存到项目内文件） */
  onSaveAs?: (content: string) => void;
}

/** 当前打开的文本对话框 id（单例） */
const TEXT_DIALOG_ID = 'git-file-text-dialog';

/**
 * 打开文本查看/编辑对话框
 * @param options 对话框参数
 */
export function showTextDialog(options: TextDialogOptions): void {
  const previous = document.getElementById(TEXT_DIALOG_ID) as
    | (HTMLElement & { __close?: () => void })
    | null;
  previous?.__close?.();
  previous?.remove();

  const readOnly = options.readOnly === true;
  const overlay = html`
    <div id="${TEXT_DIALOG_ID}" class="gm-textview-overlay">
      <div class="gm-textview-dialog" role="dialog" aria-modal="true" aria-label="${options.title}">
        <div class="gm-textview-toolbar">
          <span class="gm-textview-title">${options.title}</span>
          <span class="gm-textview-subtitle" title="${options.subtitle ?? ''}">${options.subtitle ?? ''}</span>
          <span class="gm-textview-spacer"></span>
          ${options.onSaveAs
            ? html`<button type="button" class="gm-file-diff-wrap" data-action="save-as">${t('file.saveAs')}</button>`
            : ''}
          <button type="button" class="gm-file-diff-wrap" data-action="copy">${t('file.copy')}</button>
          <button type="button" class="gm-filediff-close" data-action="close"
            aria-label="${t('sidebar.close')}" title="${t('sidebar.close')}">×</button>
        </div>
        ${options.truncated ? html`<div class="gm-textview-notice">${t('file.contentTruncated')}</div>` : ''}
        ${options.note ? html`<div class="gm-textview-notice">${options.note}</div>` : ''}
        <textarea class="gm-textview-area" data-role="content" spellcheck="false"
          ${readOnly ? 'readonly' : ''}></textarea>
        <div class="gm-textview-actions">
          <span class="gm-textview-spacer"></span>
          <button type="button" class="gm-file-diff-wrap" data-action="cancel">${t('dialog.cancel')}</button>
          ${readOnly ? '' : html`<button type="button" class="gm-textview-save" data-action="save">${t('file.save')}</button>`}
        </div>
      </div>
    </div>
  `;

  const area = overlay.querySelector('[data-role="content"]') as HTMLTextAreaElement;
  area.value = options.content;

  const close = (): void => {
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
  };
  (overlay as HTMLElement & { __close?: () => void }).__close = close;

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (!isTopmostOverlay(overlay)) return;
      event.stopPropagation();
      close();
    }
    if (!readOnly && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    }
  };
  document.addEventListener('keydown', onKeydown);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector('[data-action="close"]')?.addEventListener('click', close);
  overlay.querySelector('[data-action="cancel"]')?.addEventListener('click', close);

  overlay.querySelector('[data-action="copy"]')?.addEventListener('click', async () => {
    try {
      await host.writeClipboard(area.value);
      void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
    } catch (error) {
      // 剪贴板在沙箱里可能不可用；提示原因而不是静默失败
      showOperationError(error, 'commit.copyFailed', '[file-dialogs]', 'copy_file_text_error');
    }
  });

  overlay.querySelector('[data-action="save-as"]')?.addEventListener('click', () => {
    options.onSaveAs?.(area.value);
  });

  const save = async (): Promise<void> => {
    if (readOnly || !options.onSave) return;
    const saveButton = overlay.querySelector('[data-action="save"]') as HTMLButtonElement | null;
    if (saveButton) saveButton.disabled = true;
    try {
      await options.onSave(area.value);
      void host.toast({ kind: 'success', message: t('file.saveDone') }).catch(() => {});
      close();
    } catch (error) {
      showOperationError(error, 'file.saveFailed', '[file-dialogs]', 'save_file_error');
    } finally {
      if (saveButton) saveButton.disabled = false;
    }
  };
  overlay.querySelector('[data-action="save"]')?.addEventListener('click', () => { void save(); });

  document.body.appendChild(overlay);
  area.focus();
  // 光标置于开头，长文件从第一行开始阅读
  area.setSelectionRange(0, 0);
  area.scrollTop = 0;
}

/** 文件历史对话框参数 */
export interface FileHistoryDialogOptions {
  /** 文件路径 */
  path: string;
  /** 截止版本（短哈希即可） */
  revision: string;
  /** 提交列表（新→旧） */
  commits: CommitInfo[];
}

/** 当前打开的历史对话框 id（单例） */
const HISTORY_DIALOG_ID = 'git-file-history-dialog';

/**
 * 打开文件历史对话框
 * @param options 对话框参数
 */
export function showFileHistoryDialog(options: FileHistoryDialogOptions): void {
  const previous = document.getElementById(HISTORY_DIALOG_ID) as
    | (HTMLElement & { __close?: () => void })
    | null;
  previous?.__close?.();
  previous?.remove();

  const overlay = html`
    <div id="${HISTORY_DIALOG_ID}" class="gm-textview-overlay">
      <div class="gm-textview-dialog gm-history-dialog" role="dialog" aria-modal="true"
        aria-label="${t('file.historyTitle')}">
        <div class="gm-textview-toolbar">
          <span class="gm-textview-title">${t('file.historyTitle')}</span>
          <span class="gm-textview-subtitle" title="${options.path}">${options.path} @ ${options.revision.slice(0, 7)}</span>
          <span class="gm-textview-spacer"></span>
          <button type="button" class="gm-filediff-close" data-action="close"
            aria-label="${t('sidebar.close')}" title="${t('sidebar.close')}">×</button>
        </div>
        <div class="gm-history-list" role="list"></div>
      </div>
    </div>
  `;

  const close = (): void => {
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
  };
  (overlay as HTMLElement & { __close?: () => void }).__close = close;
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (!isTopmostOverlay(overlay)) return;
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeydown);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector('[data-action="close"]')?.addEventListener('click', close);

  const list = overlay.querySelector('.gm-history-list') as HTMLElement;
  if (options.commits.length === 0) {
    list.innerHTML = `<div class="gm-file-diff-empty">${t('file.historyEmpty')}</div>`;
  } else {
    for (const commit of options.commits) {
      const row = document.createElement('div');
      row.className = 'gm-history-row';
      row.setAttribute('role', 'listitem');

      const hash = document.createElement('span');
      hash.className = 'gm-history-hash';
      hash.textContent = commit.shortHash;

      const message = document.createElement('span');
      message.className = 'gm-history-message';
      message.textContent = commit.message;
      message.title = commit.message;

      const meta = document.createElement('span');
      meta.className = 'gm-history-meta';
      meta.textContent = `${commit.authorName} · ${formatDate(commit.date)}`;

      row.append(hash, message, meta);
      list.appendChild(row);
    }
  }

  document.body.appendChild(overlay);
}

/**
 * 格式化提交时间
 * @param date ISO 时间字符串
 * @returns 本地化日期
 */
function formatDate(date: string): string {
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleString(getLang());
}
