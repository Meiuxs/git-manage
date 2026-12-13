/**
 * 文件差异组件 - IntelliJ 风格
 */

import { html } from '../html';
import { getState, subscribeFields, FileDiff, DiffLine } from '../state';
import { ServiceClient } from '../service';
import { showFileContextMenu } from './file-context-menu';
import { t } from '../i18n';
import { tokenize } from '../syntax';

/** 变更文件列表默认占差异区的比例（拖动分隔条后保持本次会话内生效） */
const DEFAULT_LIST_RATIO = 0.34;
let listRatio = DEFAULT_LIST_RATIO;
/** 差异行是否自动换行（长行不再被横向截断） */
let wrapLines = false;
/** 折叠未变更区块时，变更点前后保留的上下文行数 */
const CONTEXT_LINES = 3;

export function createFileDiffPanel(
  container: HTMLElement,
  service: ServiceClient,
  directory: string
): { dispose: () => void } {
  let disposed = false;
  let listContainer: HTMLElement | null = null;
  let previewContainer: HTMLElement | null = null;
  let selectedPath: string | null = null;
  let unsubscribe: (() => void) | null = null;
  let titleEl: HTMLElement | null = null;

  /** 把列表比例写到内联 flex-basis（布局由 CSS 兜底默认值） */
  const applyListRatio = (): void => {
    if (!listContainer) return;
    listContainer.style.flexBasis = `${(listRatio * 100).toFixed(1)}%`;
  };

  const setListRatio = (next: number): void => {
    listRatio = Math.min(0.7, Math.max(0.15, next));
    applyListRatio();
  };

  /**
   * 列表/差异分隔条：拖动调整高度，双击复位；
   * 键盘 ↑/↓ 每次 4%，Home 回到默认比例。
   */
  const bindResizer = (split: HTMLElement, handle: HTMLElement): void => {
    let dragging = false;
    let startRatio = listRatio;
    let startY = 0;
    let height = 1;

    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      startRatio = listRatio;
      startY = event.clientY;
      height = split.getBoundingClientRect().height || 1;
      handle.setPointerCapture?.(event.pointerId);
      document.body.classList.add('gm-resizing-v');
    });
    handle.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      setListRatio(startRatio + (event.clientY - startY) / height);
    });
    const stop = (event: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      handle.releasePointerCapture?.(event.pointerId);
      document.body.classList.remove('gm-resizing-v');
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    handle.addEventListener('dblclick', () => setListRatio(DEFAULT_LIST_RATIO));
    handle.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setListRatio(listRatio - 0.04);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setListRatio(listRatio + 0.04);
      } else if (event.key === 'Home') {
        event.preventDefault();
        setListRatio(DEFAULT_LIST_RATIO);
      }
    });
  };

  const findPathFromEvent = (e: Event): string | null => {
    const target = e.target as HTMLElement;
    const item = target.closest('[data-path]');
    if (!item) return null;
    return item.getAttribute('data-path');
  };

  const renderPreview = (diff: FileDiff | null) => {
    if (!previewContainer) return;
    previewContainer.innerHTML = '';

    if (!diff) {
      previewContainer.innerHTML = `
        <div class="gm-file-diff-empty">
          <span class="gm-file-diff-empty-mark" aria-hidden="true">±</span>
          <span>${t('file.selectDiff')}</span>
          <span class="gm-file-diff-empty-hint">${t('file.selectDiffHint')}</span>
        </div>`;
      return;
    }

    const diffContent = html`
      <div class="gm-file-diff-content ${wrapLines ? 'gm-wrap-lines' : ''}"></div>
    `;

    const title = html`
      <div class="gm-file-diff-preview-title">
        <span class="gm-file-diff-preview-path" title="${diff.path}">${diff.path}</span>
        <span class="gm-file-diff-preview-stats" aria-hidden="true">
          <span class="gm-file-diff-additions">+${diff.additions}</span>
          <span class="gm-file-diff-deletions">-${diff.deletions}</span>
        </span>
        <button type="button" class="gm-file-diff-wrap" data-action="wrap"
          aria-pressed="${wrapLines ? 'true' : 'false'}" title="${t('file.wrapLines')}">
          ${t('file.wrapLines')}
        </button>
      </div>
    `;
    title.querySelector('[data-action="wrap"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      wrapLines = !wrapLines;
      diffContent.classList.toggle('gm-wrap-lines', wrapLines);
      title.querySelector('[data-action="wrap"]')?.setAttribute('aria-pressed', wrapLines ? 'true' : 'false');
      console.debug(JSON.stringify({ prefix: '[file-diff]', event: 'wrap_toggle', wrapLines }));
    });
    previewContainer.appendChild(title);

    if (diff.lines && diff.lines.length > 0) {
      renderDiffLines(diffContent, diff.lines);
    } else {
      diffContent.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.noDiff')}</div>`;
    }

    previewContainer.appendChild(diffContent);
  };

  /**
   * 渲染差异行：未变更的长区间折叠成「展开 N 行」，
   * 只保留变更点前后各 CONTEXT_LINES 行，避免大 diff 一次性铺满 DOM。
   */
  const renderDiffLines = (target: HTMLElement, lines: DiffLine[]): void => {
    target.innerHTML = '';
    let index = 0;
    while (index < lines.length) {
      if (lines[index].type !== 'context') {
        target.appendChild(createDiffLine(lines[index]));
        index += 1;
        continue;
      }

      let end = index;
      while (end < lines.length && lines[end].type === 'context') end += 1;
      const run = end - index;
      if (run <= CONTEXT_LINES * 2 + 1) {
        for (let k = index; k < end; k += 1) target.appendChild(createDiffLine(lines[k]));
      } else {
        for (let k = index; k < index + CONTEXT_LINES; k += 1) target.appendChild(createDiffLine(lines[k]));
        const hidden = run - CONTEXT_LINES * 2;
        const gapStart = index + CONTEXT_LINES;
        const gapEnd = end - CONTEXT_LINES;
        const gap = html`
          <button type="button" class="gm-diff-gap">${t('file.expandLines', { n: hidden })}</button>
        `;
        gap.addEventListener('click', () => {
          const fragment = document.createDocumentFragment();
          for (let k = gapStart; k < gapEnd; k += 1) {
            fragment.appendChild(createDiffLine(lines[k]));
          }
          gap.replaceWith(fragment);
        });
        target.appendChild(gap);
        for (let k = end - CONTEXT_LINES; k < end; k += 1) target.appendChild(createDiffLine(lines[k]));
      }
      index = end;
    }
  };

  /** 选中某个文件：更新预览与列表选中态（点击与键盘共用） */
  const selectFile = (path: string): void => {
    selectedPath = path;
    const diff = getState().diffs.find(d => d.path === path) || null;
    renderPreview(diff);
    listContainer?.querySelectorAll('[data-path]').forEach(el => {
      const item = el as HTMLElement;
      const active = item.getAttribute('data-path') === path;
      item.classList.toggle('gm-file-diff-item-selected', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  };

  const render = () => {
    if (disposed) return;
    container.innerHTML = '';

    // 标题
    const state = getState();
    titleEl = html`
      <div class="gm-file-diff-title">
        ${t('file.changedFiles')} <span class="gm-file-diff-title-count">${state.diffs.length}</span>
        <span class="gm-file-diff-title-stats">
          <span class="gm-file-diff-additions" data-role="additions">+0</span>
          <span class="gm-file-diff-deletions" data-role="deletions">-0</span>
        </span>
      </div>
    `;
    container.appendChild(titleEl);

    // 文件列表 + 预览 (上下分割)
    const splitArea = html`
      <div class="gm-file-diff-split"></div>
    `;

    // 文件列表
    listContainer = html`
      <div class="gm-file-diff-list" role="listbox" tabindex="0" aria-label="${t('file.changedFiles')}"></div>
    `;

    listContainer.addEventListener('mouseenter', (e) => {
      const target = (e.target as HTMLElement).closest('[data-path]');
      if (target) (target as HTMLElement).classList.add('gm-file-diff-item-hover');
    }, true);

    listContainer.addEventListener('mouseleave', (e) => {
      const target = (e.target as HTMLElement).closest('[data-path]');
      if (target) {
        const el = target as HTMLElement;
        el.classList.remove('gm-file-diff-item-hover');
        el.classList.toggle('gm-file-diff-item-selected', el.getAttribute('data-path') === selectedPath);
      }
    }, true);

    listContainer.addEventListener('click', (e) => {
      const path = findPathFromEvent(e);
      if (path) {
        selectFile(path);
        // 点击后把焦点留在列表上，方便继续用 ↑/↓ 浏览
        listContainer?.focus();
      }
    });

    listContainer.addEventListener('contextmenu', (e) => {
      const path = findPathFromEvent(e);
      if (path) {
        e.preventDefault();
        const diff = getState().diffs.find(d => d.path === path);
        if (diff) showFileContextMenu(e, diff, service, directory);
      }
    });

    // 键盘选择文件：↑/↓/Home/End 移动并即时预览
    listContainer.addEventListener('keydown', (e) => {
      const diffs = getState().diffs;
      if (diffs.length === 0) return;
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();

      const current = selectedPath ? diffs.findIndex(d => d.path === selectedPath) : -1;
      let next: number;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = diffs.length - 1;
      else if (e.key === 'ArrowUp') next = current <= 0 ? 0 : current - 1;
      else next = current < 0 ? 0 : Math.min(diffs.length - 1, current + 1);

      const target = diffs[next];
      selectFile(target.path);
      const row = Array.from(listContainer?.querySelectorAll<HTMLElement>('[data-path]') ?? [])
        .find(el => el.getAttribute('data-path') === target.path);
      if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
    });

    splitArea.appendChild(listContainer);

    // 列表与差异之间的分隔条
    const resizer = html`
      <div class="gm-file-diff-resizer" role="separator" aria-orientation="horizontal"
        tabindex="0" aria-label="${t('file.resizeList')}" title="${t('file.resizeList')}"></div>
    `;
    bindResizer(splitArea, resizer);
    splitArea.appendChild(resizer);

    // 差异预览
    previewContainer = html`
      <div class="gm-file-diff-preview"></div>
    `;
    splitArea.appendChild(previewContainer);

    container.appendChild(splitArea);

    // 渲染文件列表
    renderFileList();
    applyListRatio();
    updateTitleCount();

    renderPreview(null);

    // 订阅 diffs，变化时局部更新标题计数 + 文件列表
    if (unsubscribe) unsubscribe();
    unsubscribe = subscribeFields(['diffs'], () => {
      if (disposed) return;
      updateTitleCount();
      selectedPath = null;
      renderFileList();
      renderPreview(null);
    });
  };

  const updateTitleCount = () => {
    if (!titleEl) return;
    const diffs = getState().diffs;
    const countSpan = titleEl.querySelector('.gm-file-diff-title-count');
    if (countSpan) countSpan.textContent = String(diffs.length);
    const additions = diffs.reduce((sum, diff) => sum + diff.additions, 0);
    const deletions = diffs.reduce((sum, diff) => sum + diff.deletions, 0);
    const addEl = titleEl.querySelector('[data-role="additions"]');
    const delEl = titleEl.querySelector('[data-role="deletions"]');
    if (addEl) addEl.textContent = `+${additions}`;
    if (delEl) delEl.textContent = `-${deletions}`;
    const statsEl = titleEl.querySelector('[data-role="additions"]')?.parentElement as HTMLElement | null;
    if (statsEl) statsEl.style.display = diffs.length === 0 ? 'none' : '';
  };

  const renderFileList = () => {
    if (!listContainer) return;
    const state = getState();
    listContainer.innerHTML = '';
    if (state.diffs.length === 0) {
      listContainer.innerHTML = `<div class="gm-file-diff-empty">${t('file.noChanges')}</div>`;
      return;
    }
    for (const diff of state.diffs) {
      listContainer.appendChild(createFileDiffItem(diff));
    }
  };

  const dispose = () => {
    disposed = true;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
  render();
  return { dispose };
}

/**
 * 渲染单行差异（比较视图等处复用）
 * @param line 差异行
 * @returns 差异行元素
 */
/**
 * 把一行 diff 文本按语法高亮切成带 gm-syntax-* class 的 span 序列。
 * tokeniser 见 syntax.ts；颜色由 styles.css 的 .gm-syntax-* 规则读 --gm-syntax-* 变量上色。
 * @param content 行文本
 * @returns DocumentFragment，含多个 <span class="gm-syntax-xxx">
 */
function highlightContent(content: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const token of tokenize(content)) {
    const span = document.createElement('span');
    span.className = token.kind === 'plain' ? 'gm-syntax-plain' : `gm-syntax-${token.kind}`;
    span.textContent = token.text;
    frag.appendChild(span);
  }
  return frag;
}

export function createDiffLine(line: DiffLine): HTMLElement {
  let lineClass = 'gm-diff-line gm-diff-line-context';
  let prefix = ' ';

  if (line.type === 'add') {
    lineClass = 'gm-diff-line gm-diff-line-add';
    prefix = '+';
  } else if (line.type === 'delete') {
    lineClass = 'gm-diff-line gm-diff-line-delete';
    prefix = '-';
  }

  const lineNum = line.newLine !== undefined ? String(line.newLine) : ' ';
  const oldNum = line.oldLine !== undefined ? String(line.oldLine) : ' ';

  const el = html`
    <div class="${lineClass}">
      <span class="gm-diff-line-num">${oldNum}</span>
      <span class="gm-diff-line-num">${lineNum}</span>
      <span class="gm-diff-line-prefix">${prefix}</span>
      <span class="gm-diff-line-content"></span>
    </div>
  `;
  // 语法高亮：content 按 token 拆成 span 序列，颜色走 --gm-syntax-* 变量
  el.querySelector('.gm-diff-line-content')!.appendChild(highlightContent(line.content));
  return el;
}

function createFileDiffItem(diff: FileDiff): HTMLElement {
  const statusLabel = getStatusLabel(diff.path);
  const statusClass = getStatusClass(statusLabel);

  return html`
    <div 
      class="gm-file-diff-item"
      data-path="${diff.path}"
      role="option"
      aria-selected="false"
      title="${diff.path}"
    >
      <span class="gm-file-diff-status ${statusClass}">${statusLabel}</span>
      <span class="gm-file-diff-path">${diff.path}</span>
      <span class="gm-file-diff-additions">+${diff.additions}</span>
      <span class="gm-file-diff-deletions">-${diff.deletions}</span>
    </div>
  `;
}

function getStatusLabel(path: string): string {
  if (path.includes('.new.') || path.includes('.added.')) return 'A';
  if (path.includes('.deleted.') || path.includes('.removed.')) return 'D';
  if (path.includes('.modified.') || path.includes('.changed.')) return 'M';
  if (path.includes('.renamed.')) return 'R';
  return 'M';
}

function getStatusClass(label: string): string {
  switch (label) {
    case 'A': return 'gm-file-diff-status-add';
    case 'D': return 'gm-file-diff-status-del';
    case 'M': return 'gm-file-diff-status-mod';
    case 'R': return 'gm-file-diff-status-ren';
    default: return 'gm-file-diff-status-mod';
  }
}
