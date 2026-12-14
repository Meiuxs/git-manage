/**
 * 文件差异组件 - IntelliJ 风格
 *
 * 右侧检查器的「变更文件」页签：
 * - 文件列表支持树状/扁平两种视图（本次会话内记忆）
 * - 点击文件在下方内联预览差异，可拖动分隔条调整高度
 * - 右键文件打开真实可用的 Git 操作菜单
 * - ⤢ 打开大窗口，在同一棵文件树上浏览全部差异（空间不足时的入口）
 */

import { html } from '../html';
import { getState, subscribeFields, FileDiff } from '../state';
import { ServiceClient } from '../service';
import { showFileContextMenu } from './file-context-menu';
import { showFileDiffWindow } from './file-diff-window';
import { t } from '../i18n';
import { renderDiffLines } from './diff-lines';
import { createFileDiffRow } from './file-row';
import { renderFileTree } from './file-tree';

/** 变更文件列表默认占差异区的比例（拖动分隔条后保持本次会话内生效） */
const DEFAULT_LIST_RATIO = 0.34;
let listRatio = DEFAULT_LIST_RATIO;
/** 差异行是否自动换行（长行不再被横向截断） */
let wrapLines = false;
/** 文件列表视图：树状（默认）/ 扁平，本次会话内记忆 */
type FileListView = 'tree' | 'flat';
let listView: FileListView = 'tree';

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
  /** 已折叠的目录（默认全部展开；只在本次面板实例内有效） */
  const collapsedDirs = new Set<string>();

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

  /** 同步列表中所有条目的选中色 */
  const updateSelectionClasses = (): void => {
    listContainer?.querySelectorAll('[data-path]').forEach(el => {
      const item = el as HTMLElement;
      const active = item.getAttribute('data-path') === selectedPath;
      item.classList.toggle('gm-file-diff-item-selected', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  };

  /** 选中文件并渲染内联差异 */
  const selectFile = (path: string): void => {
    selectedPath = path;
    const diff = getState().diffs.find(d => d.path === path) || null;
    renderPreview(diff);
    updateSelectionClasses();
  };

  /** 打开大窗口（树状对比 + 完整差异区域） */
  const openWindow = (): void => {
    const state = getState();
    if (state.diffs.length === 0) return;
    const commit = state.selectedCommit;
    showFileDiffWindow({
      title: commit
        ? `${t('file.changedFiles')} · ${commit.hash.slice(0, 7)}`
        : t('file.changedFiles'),
      diffs: state.diffs,
      selectedPath: selectedPath ?? state.diffs[0]?.path ?? null,
      service,
      directory,
      commitHash: commit?.hash ?? null,
      baseHash: commit?.parents[0] ?? null,
      onShowDiff: (path) => selectFile(path),
      // 大窗口内右键复用同一菜单；「显示差异」在大窗口内选中，同时同步侧栏预览
      onFileContextMenu: (event, diff, select) => {
        showFileContextMenu(event, diff, service, directory, {
          commitHash: commit?.hash ?? null,
          baseHash: commit?.parents[0] ?? null,
          diffs: state.diffs,
          onShowDiff: select,
        });
      },
    });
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

    const pathLabel = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
    const title = html`
      <div class="gm-file-diff-preview-title">
        <span class="gm-file-diff-preview-path" title="${pathLabel}">${pathLabel}</span>
        <span class="gm-file-diff-preview-stats" aria-hidden="true">
          <span class="gm-file-diff-additions">+${diff.additions}</span>
          <span class="gm-file-diff-deletions">-${diff.deletions}</span>
        </span>
        <button type="button" class="gm-file-diff-expand" data-action="expand"
          aria-label="${t('file.expand')}" title="${t('file.expand')}">⤢</button>
        <button type="button" class="gm-file-diff-wrap" data-action="wrap"
          aria-pressed="${wrapLines ? 'true' : 'false'}" title="${t('file.wrapLines')}">
          ${t('file.wrapLines')}
        </button>
      </div>
    `;
    title.querySelector('[data-action="expand"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      openWindow();
    });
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

  /** 打开文件右键菜单（传入当前提交上下文与内联选中回调） */
  const openFileMenu = (event: MouseEvent, diff: FileDiff): void => {
    const commit = getState().selectedCommit;
    showFileContextMenu(event, diff, service, directory, {
      commitHash: commit?.hash ?? null,
      baseHash: commit?.parents[0] ?? null,
      diffs: getState().diffs,
      onShowDiff: () => selectFile(diff.path),
    });
  };

  /** 更新视图切换按钮的按下态 */
  const updateViewButtons = (): void => {
    titleEl?.querySelectorAll<HTMLElement>('[data-view]').forEach((btn) => {
      const active = btn.getAttribute('data-view') === listView;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };

  const render = () => {
    if (disposed) return;
    container.innerHTML = '';

    // 标题 + 视图工具
    const state = getState();
    titleEl = html`
      <div class="gm-file-diff-title">
        <span class="gm-file-diff-title-label">
          ${t('file.changedFiles')} <span class="gm-file-diff-title-count">${state.diffs.length}</span>
        </span>
        <span class="gm-file-diff-title-stats">
          <span class="gm-file-diff-additions" data-role="additions">+0</span>
          <span class="gm-file-diff-deletions" data-role="deletions">-0</span>
        </span>
        <span class="gm-file-diff-title-actions">
          <button type="button" class="gm-file-diff-viewbtn" data-view="tree"
            aria-pressed="${listView === 'tree' ? 'true' : 'false'}"
            title="${t('file.treeView')}">${t('file.treeView')}</button>
          <button type="button" class="gm-file-diff-viewbtn" data-view="flat"
            aria-pressed="${listView === 'flat' ? 'true' : 'false'}"
            title="${t('file.flatView')}">${t('file.flatView')}</button>
          <button type="button" class="gm-file-diff-expand" data-action="expand-window"
            aria-label="${t('file.expand')}" title="${t('file.expand')}">⤢</button>
        </span>
      </div>
    `;
    titleEl.querySelector('[data-view="tree"]')?.addEventListener('click', () => {
      listView = 'tree';
      updateViewButtons();
      renderFileList();
      updateSelectionClasses();
    });
    titleEl.querySelector('[data-view="flat"]')?.addEventListener('click', () => {
      listView = 'flat';
      updateViewButtons();
      renderFileList();
      updateSelectionClasses();
    });
    titleEl.querySelector('[data-action="expand-window"]')?.addEventListener('click', openWindow);
    container.appendChild(titleEl);

    // 文件列表 + 预览 (上下分割)
    const splitArea = html`
      <div class="gm-file-diff-split"></div>
    `;

    // 文件列表
    listContainer = html`
      <div class="gm-file-diff-list" role="listbox" tabindex="0"
        aria-label="${t('file.changedFiles')}"></div>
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
      // 目录行：切换折叠（树状视图）
      const dirRow = (e.target as HTMLElement).closest<HTMLElement>('[data-dir-path]');
      if (dirRow) {
        const dirPath = dirRow.getAttribute('data-dir-path');
        if (!dirPath) return;
        if (collapsedDirs.has(dirPath)) collapsedDirs.delete(dirPath);
        else collapsedDirs.add(dirPath);
        renderFileList();
        updateSelectionClasses();
        return;
      }

      const path = findPathFromEvent(e);
      if (path) {
        selectFile(path);
        // 点击后把焦点留在列表上，方便继续用 ↑/↓ 浏览
        listContainer?.focus();
      }
    });

    // 键盘选择文件：↑/↓/Home/End 在可见行之间移动并即时预览
    listContainer.addEventListener('keydown', (e) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      const rows = Array.from(listContainer?.querySelectorAll<HTMLElement>('[data-path]') ?? []);
      if (rows.length === 0) return;
      e.preventDefault();

      const current = selectedPath
        ? rows.findIndex(row => row.getAttribute('data-path') === selectedPath)
        : -1;
      let next: number;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = rows.length - 1;
      else if (e.key === 'ArrowUp') next = current <= 0 ? 0 : current - 1;
      else next = current < 0 ? 0 : Math.min(rows.length - 1, current + 1);

      const row = rows[next]!;
      const path = row.getAttribute('data-path');
      if (path) {
        selectFile(path);
        row.scrollIntoView?.({ block: 'nearest' });
      }
    });

    listContainer.addEventListener('contextmenu', (e) => {
      const path = findPathFromEvent(e);
      if (path) {
        e.preventDefault();
        const diff = getState().diffs.find(d => d.path === path);
        if (diff) openFileMenu(e, diff);
      }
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
    updateViewButtons();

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

    if (listView === 'tree') {
      listContainer.appendChild(renderFileTree(state.diffs, {
        selectedPath,
        collapsedDirs,
        onToggleDir: (dirPath) => {
          if (collapsedDirs.has(dirPath)) collapsedDirs.delete(dirPath);
          else collapsedDirs.add(dirPath);
          renderFileList();
          updateSelectionClasses();
        },
        onSelectFile: (diff) => selectFile(diff.path),
        onContextMenuFile: (event, diff) => {
          event.preventDefault();
          openFileMenu(event, diff);
        },
        fileClass: 'gm-file-diff-tree-row',
      }));
      return;
    }

    for (const diff of state.diffs) {
      listContainer.appendChild(createFileDiffRow(diff, {
        selected: diff.path === selectedPath,
        onClick: (event) => {
          event.stopPropagation();
          selectFile(diff.path);
        },
        onContextMenu: (event) => {
          event.preventDefault();
          event.stopPropagation();
          openFileMenu(event, diff);
        },
      }));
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
