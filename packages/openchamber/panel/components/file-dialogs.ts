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
import { getIcon } from '../icons';
import { detectLanguage, highlightLines, languageLabel, type LanguageId } from '../syntax';
import { showOperationError } from './errors';
import { isTopmostOverlay } from './overlay-stack';

/** 超过该字符数不再逐 token 高亮，避免大文件编辑卡顿 */
const MAX_HIGHLIGHT_CHARS = 300_000;

/** 文本查看/编辑对话框参数 */
export interface TextDialogOptions {
  /** 标题 */
  title: string;
  /** 副标题（通常是文件路径） */
  subtitle?: string;
  /** 初始内容 */
  content: string;
  /** 源文件路径（用于自动识别语法高亮语言） */
  path?: string;
  /** 显式指定语言（优先于 path 自动识别） */
  language?: LanguageId;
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
  const language: LanguageId = options.language
    ?? detectLanguage(options.path ?? options.subtitle ?? '', options.content);
  const languageName = language === 'plaintext' ? '' : languageLabel(language);
  const overlay = html`
    <div id="${TEXT_DIALOG_ID}" class="gm-textview-overlay">
      <div class="gm-textview-dialog" role="dialog" aria-modal="true" aria-label="${options.title}"
        data-language="${language}">
        <div class="gm-textview-toolbar">
          <span class="gm-textview-title">${options.title}</span>
          <span class="gm-textview-subtitle" title="${options.subtitle ?? ''}">${options.subtitle ?? ''}</span>
          ${languageName ? html`<span class="gm-textview-lang">${languageName}</span>` : ''}
          <span class="gm-textview-spacer"></span>
          ${options.onSaveAs
            ? html`<button type="button" class="gm-file-diff-wrap" data-action="save-as">${t('file.saveAs')}</button>`
            : ''}
          <button type="button" class="gm-file-diff-wrap" data-action="copy">${t('file.copy')}</button>
          <button type="button" class="gm-filediff-close" data-action="close"
            aria-label="${t('sidebar.close')}" title="${t('sidebar.close')}">${getIcon('close')}</button>
        </div>
        ${options.truncated ? html`<div class="gm-textview-notice">${t('file.contentTruncated')}</div>` : ''}
        ${options.note ? html`<div class="gm-textview-notice">${options.note}</div>` : ''}
        <div class="gm-textview-editor">
          <pre class="gm-textview-gutter" data-role="gutter" aria-hidden="true"></pre>
          <div class="gm-textview-code">
            <pre class="gm-textview-highlight" data-role="highlight" aria-hidden="true"><code></code></pre>
            <textarea class="gm-textview-area" data-role="content" spellcheck="false" wrap="off"
              autocomplete="off" autocapitalize="off" ${readOnly ? 'readonly' : ''}></textarea>
          </div>
        </div>
        <div class="gm-textview-actions">
          <span class="gm-textview-spacer"></span>
          <button type="button" class="gm-file-diff-wrap" data-action="cancel">${t('dialog.cancel')}</button>
          ${readOnly ? '' : html`<button type="button" class="gm-textview-save" data-action="save">${t('file.save')}</button>`}
        </div>
      </div>
    </div>
  `;

  const area = overlay.querySelector('[data-role="content"]') as HTMLTextAreaElement;
  const gutter = overlay.querySelector('[data-role="gutter"]') as HTMLElement;
  const highlight = overlay.querySelector('[data-role="highlight"]') as HTMLElement;
  const highlightCode = highlight.querySelector('code') as HTMLElement;
  area.value = options.content;

  /** 高亮层与输入框同步滚动，保证光标、行号与彩色文本始终对齐 */
  const syncScroll = (): void => {
    highlight.scrollTop = area.scrollTop;
    highlight.scrollLeft = area.scrollLeft;
    gutter.scrollTop = area.scrollTop;
  };

  let highlightFrame = 0;

  /** 重新生成行号与彩色高亮层（不触碰输入框内容） */
  const renderHighlight = (): void => {
    const text = area.value;
    const lines = text.split('\n');
    gutter.textContent = lines.map((_, index) => String(index + 1)).join('\n');
    const digits = String(lines.length).length;
    gutter.style.width = `calc(${digits}ch + 24px)`;

    highlightCode.textContent = '';
    const fragment = document.createDocumentFragment();
    if (text.length > MAX_HIGHLIGHT_CHARS) {
      // 超大文件退回普通文本渲染，避免逐 token 造成输入卡顿
      fragment.appendChild(document.createTextNode(`${text}​`));
    } else {
      const rows = highlightLines(lines, language);
      rows.forEach((tokens, lineIndex) => {
        if (lineIndex > 0) fragment.appendChild(document.createTextNode('\n'));
        for (const token of tokens) {
          if (token.kind === 'plain') {
            fragment.appendChild(document.createTextNode(token.text));
          } else {
            const span = document.createElement('span');
            span.className = `gm-syntax-${token.kind}`;
            span.textContent = token.text;
            fragment.appendChild(span);
          }
        }
      });
      // 结尾零宽字符确保以换行结束时的最后一个空行也有行高
      fragment.appendChild(document.createTextNode('​'));
    }
    highlightCode.appendChild(fragment);
    syncScroll();
  };

  /** 输入时在下一帧合并重绘高亮，避免连续输入反复重建 DOM */
  const scheduleHighlight = (): void => {
    if (highlightFrame) return;
    if (typeof requestAnimationFrame !== 'function') {
      renderHighlight();
      return;
    }
    highlightFrame = requestAnimationFrame(() => {
      highlightFrame = 0;
      if (overlay.isConnected) renderHighlight();
    });
  };

  const close = (): void => {
    document.removeEventListener('keydown', onKeydown);
    area.removeEventListener('scroll', syncScroll);
    area.removeEventListener('input', scheduleHighlight);
    if (highlightFrame && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(highlightFrame);
    }
    highlightFrame = 0;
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
  area.addEventListener('scroll', syncScroll);
  area.addEventListener('input', scheduleHighlight);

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
  renderHighlight();
  area.focus();
  // 光标置于开头，长文件从第一行开始阅读
  area.setSelectionRange(0, 0);
  area.scrollTop = 0;
  area.scrollLeft = 0;
  syncScroll();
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
        <div class="gm-textview-toolbar gm-history-toolbar">
          <span class="gm-textview-title">${t('file.historyTitle')}</span>
          <span class="gm-history-rev" title="${t('file.revisionLabel')}: ${options.revision}">${options.revision.slice(0, 7)}</span>
          <span class="gm-textview-subtitle gm-history-path" title="${options.path}">${options.path}</span>
          <span class="gm-textview-spacer"></span>
          <span class="gm-history-count">${t('file.historyCount', { n: options.commits.length })}</span>
          <button type="button" class="gm-filediff-close" data-action="close"
            aria-label="${t('sidebar.close')}" title="${t('sidebar.close')}">${getIcon('close')}</button>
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
    list.innerHTML = `
      <div class="gm-file-diff-empty">
        <span class="gm-file-diff-empty-mark" aria-hidden="true">${getIcon('history').value}</span>
        <span>${t('file.historyEmpty')}</span>
        <span class="gm-file-diff-empty-hint">${t('file.historyEmptyHint')}</span>
      </div>`;
  } else {
    for (const commit of options.commits) {
      const row = document.createElement('div');
      row.className = 'gm-history-row';
      row.setAttribute('role', 'listitem');

      const hash = document.createElement('span');
      hash.className = 'gm-history-hash';
      hash.textContent = commit.shortHash;
      hash.title = commit.hash;

      const message = document.createElement('span');
      message.className = 'gm-history-message';
      message.textContent = commit.message;
      message.title = commit.message;

      const author = document.createElement('span');
      author.className = 'gm-history-author';
      author.textContent = commit.authorName;
      author.title = commit.authorEmail
        ? `${commit.authorName} <${commit.authorEmail}>`
        : commit.authorName;

      const date = document.createElement('span');
      date.className = 'gm-history-date';
      date.textContent = formatDateShort(commit.date);
      date.title = formatDate(commit.date);

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'gm-history-copy';
      copy.innerHTML = getIcon('copy').value;
      copy.setAttribute('aria-label', `${t('commit.copyRevision')}: ${commit.shortHash}`);
      copy.title = `${t('commit.copyRevision')}: ${commit.shortHash}`;
      copy.addEventListener('click', () => { void copyCommitHash(commit.hash, copy); });

      row.append(hash, message, author, date, copy);
      list.appendChild(row);
    }
  }

  document.body.appendChild(overlay);
}

/**
 * 复制提交完整哈希，按钮短暂切换为对勾反馈
 * @param hash 完整提交哈希
 * @param button 触发的复制按钮
 */
async function copyCommitHash(hash: string, button: HTMLButtonElement): Promise<void> {
  try {
    await host.writeClipboard(hash);
    void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
    button.classList.add('is-copied');
    button.innerHTML = getIcon('checkCircle').value;
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.classList.remove('is-copied');
      button.innerHTML = getIcon('copy').value;
    }, 1200);
  } catch (error) {
    showOperationError(error, 'commit.copyFailed', '[file-dialogs]', 'copy_file_history_hash_error');
  }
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

/**
 * 格式化列表中的紧凑日期（完整时间放在 title 中）
 * @param date ISO 时间字符串
 * @returns 本地化日期（不含时间）
 */
function formatDateShort(date: string): string {
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString(getLang());
}
