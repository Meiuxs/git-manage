/**
 * 变更文件差异大窗口
 *
 * 右侧检查器只有 320–480px，树状对比和逐行差异都施展不开。
 * 这里提供一个接近全屏的覆盖层：左侧文件树（可切扁平）、右侧完整差异。
 * 由「变更文件」标题栏的 ⤢、文件右键「新窗口显示差异」以及比较操作打开。
 */

import { html } from '../html';
import type { FileDiff } from '../state';
import type { ServiceClient } from '../service';
import { t } from '../i18n';
import { createDiffLine } from './diff-lines';
import { createFileDiffRow } from './file-row';
import { renderFileTree } from './file-tree';
import { isTopmostOverlay } from './overlay-stack';

/** 大窗口覆盖层 id（单例，重复打开先关闭旧的） */
const OVERLAY_ID = 'git-file-diff-window';
/** 视图模式：树状（默认）/ 扁平，本次会话内记忆 */
let windowView: 'tree' | 'flat' = 'tree';
/** 差异行是否自动换行 */
let windowWrapLines = false;
/** 左侧文件区宽度（拖动后本次会话内保持） */
let sideWidth = 320;

/** 大窗口打开参数 */
export interface FileDiffWindowOptions {
  /** 标题（通常是「变更文件」或比较说明） */
  title: string;
  /** 要浏览的文件差异 */
  diffs: FileDiff[];
  /** 初始选中的文件路径 */
  selectedPath?: string | null;
  /** 服务客户端（目前仅传输给右键菜单使用） */
  service: ServiceClient;
  /** 仓库目录 */
  directory: string;
  /** 当前提交哈希（提供给右键菜单的版本相关动作） */
  commitHash?: string | null;
  /** 当前提交的父提交哈希 */
  baseHash?: string | null;
  /** 内部右键文件时打开菜单；select 用于「显示差异」回到本窗口选中 */
  onFileContextMenu?: (event: MouseEvent, diff: FileDiff, select: () => void) => void;
  /** 在大窗口中点击「显示差异」时同步侧栏选中（可选） */
  onShowDiff?: (path: string) => void;
}

/** 大窗口句柄 */
export interface FileDiffWindowHandle {
  /** 关闭窗口（幂等） */
  close: () => void;
  /** 选中指定文件 */
  select: (path: string) => void;
}

/**
 * 打开变更文件差异大窗口
 * @param options 打开参数
 * @returns 窗口句柄
 */
export function showFileDiffWindow(options: FileDiffWindowOptions): FileDiffWindowHandle {
  // 重复打开时先走上一实例的 close，移除它注册的 document 级监听
  const previous = document.getElementById(OVERLAY_ID) as
    | (HTMLElement & { __close?: () => void })
    | null;
  previous?.__close?.();
  previous?.remove();

  let closed = false;
  let selectedPath = options.selectedPath ?? options.diffs[0]?.path ?? null;
  let query = '';
  const collapsedDirs = new Set<string>();

  const overlay = html`
    <div id="${OVERLAY_ID}" class="gm-filediff-overlay">
      <div class="gm-filediff-dialog" role="dialog" aria-modal="true" aria-label="${options.title}">
        <div class="gm-filediff-toolbar">
          <span class="gm-filediff-window-title">${options.title}</span>
          <span class="gm-filediff-window-stats" data-role="stats"></span>
          <span class="gm-filediff-toolbar-spacer"></span>
          <span class="gm-filediff-viewgroup">
            <button type="button" class="gm-file-diff-viewbtn" data-view="tree"
              aria-pressed="${windowView === 'tree' ? 'true' : 'false'}"
              title="${t('file.treeView')}">${t('file.treeView')}</button>
            <button type="button" class="gm-file-diff-viewbtn" data-view="flat"
              aria-pressed="${windowView === 'flat' ? 'true' : 'false'}"
              title="${t('file.flatView')}">${t('file.flatView')}</button>
          </span>
          <button type="button" class="gm-file-diff-wrap" data-action="wrap"
            aria-pressed="${windowWrapLines ? 'true' : 'false'}"
            title="${t('file.wrapLines')}">${t('file.wrapLines')}</button>
          <button type="button" class="gm-filediff-close" data-action="close"
            aria-label="${t('sidebar.close')}" title="${t('sidebar.close')}">×</button>
        </div>
        <div class="gm-filediff-body">
          <div class="gm-filediff-side">
            <div class="gm-filediff-side-head">
              <input type="search" class="gm-filediff-filter" data-role="filter"
                placeholder="${t('file.filterPlaceholder')}" aria-label="${t('file.filterPlaceholder')}" />
            </div>
            <div class="gm-filediff-window-list" role="tree"></div>
          </div>
          <div class="gm-filediff-side-resizer" role="separator" aria-orientation="vertical"
            tabindex="0" aria-label="${t('file.resizeList')}" title="${t('file.resizeList')}"></div>
          <div class="gm-filediff-window-preview">
            <div class="gm-filediff-preview-title">
              <span class="gm-file-diff-preview-path" data-role="preview-path"></span>
              <span class="gm-file-diff-preview-stats" data-role="preview-stats"></span>
            </div>
            <div class="gm-file-diff-content gm-filediff-window-content" data-role="content"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  const sideEl = overlay.querySelector('.gm-filediff-side') as HTMLElement;
  const listEl = overlay.querySelector('.gm-filediff-window-list') as HTMLElement;
  const contentEl = overlay.querySelector('[data-role="content"]') as HTMLElement;
  const pathEl = overlay.querySelector('[data-role="preview-path"]') as HTMLElement;
  const previewStatsEl = overlay.querySelector('[data-role="preview-stats"]') as HTMLElement;
  const windowStatsEl = overlay.querySelector('[data-role="stats"]') as HTMLElement;
  const filterEl = overlay.querySelector('[data-role="filter"]') as HTMLInputElement;

  sideEl.style.width = `${sideWidth}px`;
  const totalAdditions = options.diffs.reduce((sum, diff) => sum + diff.additions, 0);
  const totalDeletions = options.diffs.reduce((sum, diff) => sum + diff.deletions, 0);
  windowStatsEl.textContent = `${options.diffs.length} · +${totalAdditions} -${totalDeletions}`;

  /** 关闭窗口（幂等） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
  };
  (overlay as HTMLElement & { __close?: () => void }).__close = close;

  /** Escape 关闭 */
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      // 上层还有对话框（如另存为/确认）时，Escape 只交给最上层处理
      if (!isTopmostOverlay(overlay)) return;
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeydown);

  overlay.querySelector('[data-action="close"]')?.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });

  /** 当前过滤后的差异列表 */
  const visibleDiffs = (): FileDiff[] => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options.diffs;
    return options.diffs.filter(diff => (
      diff.path.toLowerCase().includes(needle)
      || (diff.oldPath?.toLowerCase().includes(needle) ?? false)
    ));
  };

  /** 同步列表中所有条目的选中色 */
  const updateSelectionClasses = (): void => {
    listEl.querySelectorAll('[data-path]').forEach(el => {
      el.classList.toggle('gm-file-diff-item-selected', el.getAttribute('data-path') === selectedPath);
    });
  };

  const renderPreview = (): void => {
    const diff = options.diffs.find(item => item.path === selectedPath) ?? null;
    if (!diff) {
      pathEl.textContent = '';
      pathEl.removeAttribute('title');
      previewStatsEl.textContent = '';
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.selectDiff')}</div>`;
      return;
    }

    const label = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
    pathEl.textContent = label;
    pathEl.title = label;
    previewStatsEl.innerHTML = '';
    const add = document.createElement('span');
    add.className = 'gm-file-diff-additions';
    add.textContent = `+${diff.additions}`;
    const del = document.createElement('span');
    del.className = 'gm-file-diff-deletions';
    del.textContent = `-${diff.deletions}`;
    previewStatsEl.append(add, del);

    contentEl.innerHTML = '';
    contentEl.classList.toggle('gm-wrap-lines', windowWrapLines);
    if (diff.lines.length === 0) {
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.noDiff')}</div>`;
      return;
    }
    for (const line of diff.lines) {
      contentEl.appendChild(createDiffLine(line));
    }
  };

  /** 选中文件并刷新预览 */
  const select = (path: string): void => {
    selectedPath = path;
    renderPreview();
    updateSelectionClasses();
    options.onShowDiff?.(path);
    // 用属性比较查找当前行，避免把含引号/方括号的路径拼进选择器
    const row = Array.from(listEl.querySelectorAll<HTMLElement>('[data-path]'))
      .find(el => el.getAttribute('data-path') === path);
    row?.scrollIntoView?.({ block: 'nearest' });
  };

  const renderList = (): void => {
    const diffs = visibleDiffs();
    listEl.innerHTML = '';
    if (diffs.length === 0) {
      listEl.innerHTML = `<div class="gm-file-diff-empty">${t('file.noChanges')}</div>`;
      return;
    }

    if (windowView === 'tree') {
      listEl.appendChild(renderFileTree(diffs, {
        selectedPath,
        collapsedDirs,
        onToggleDir: (dirPath) => {
          if (collapsedDirs.has(dirPath)) collapsedDirs.delete(dirPath);
          else collapsedDirs.add(dirPath);
          renderList();
          updateSelectionClasses();
        },
        onSelectFile: (diff) => select(diff.path),
        onContextMenuFile: (event, diff) => {
          event.preventDefault();
          options.onFileContextMenu?.(event, diff, () => select(diff.path));
        },
        fileClass: 'gm-file-diff-tree-row',
      }));
      return;
    }

    for (const diff of diffs) {
      listEl.appendChild(createFileDiffRow(diff, {
        selected: diff.path === selectedPath,
        onClick: (event) => {
          event.stopPropagation();
          select(diff.path);
        },
        onContextMenu: (event) => {
          event.preventDefault();
          event.stopPropagation();
          options.onFileContextMenu?.(event, diff, () => select(diff.path));
        },
      }));
    }
  };

  const updateViewButtons = (): void => {
    overlay.querySelectorAll<HTMLElement>('[data-view]').forEach((button) => {
      button.setAttribute('aria-pressed', button.getAttribute('data-view') === windowView ? 'true' : 'false');
    });
  };

  overlay.querySelector('[data-view="tree"]')?.addEventListener('click', () => {
    windowView = 'tree';
    updateViewButtons();
    renderList();
    updateSelectionClasses();
  });
  overlay.querySelector('[data-view="flat"]')?.addEventListener('click', () => {
    windowView = 'flat';
    updateViewButtons();
    renderList();
    updateSelectionClasses();
  });

  overlay.querySelector('[data-action="wrap"]')?.addEventListener('click', (event) => {
    windowWrapLines = !windowWrapLines;
    const button = event.currentTarget as HTMLElement;
    button.setAttribute('aria-pressed', windowWrapLines ? 'true' : 'false');
    contentEl.classList.toggle('gm-wrap-lines', windowWrapLines);
  });

  filterEl.addEventListener('input', () => {
    query = filterEl.value;
    renderList();
    updateSelectionClasses();
  });

  // 左侧宽度拖动（双击复位）
  const resizer = overlay.querySelector('.gm-filediff-side-resizer') as HTMLElement;
  let dragging = false;
  let startX = 0;
  let startWidth = sideWidth;
  resizer.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    startX = event.clientX;
    startWidth = sideWidth;
    resizer.setPointerCapture?.(event.pointerId);
    document.body.classList.add('gm-resizing-h');
  });
  resizer.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    sideWidth = Math.min(600, Math.max(220, startWidth + event.clientX - startX));
    sideEl.style.width = `${sideWidth}px`;
  });
  const stopDrag = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    resizer.releasePointerCapture?.(event.pointerId);
    document.body.classList.remove('gm-resizing-h');
  };
  resizer.addEventListener('pointerup', stopDrag);
  resizer.addEventListener('pointercancel', stopDrag);
  resizer.addEventListener('dblclick', () => {
    sideWidth = 320;
    sideEl.style.width = `${sideWidth}px`;
  });
  resizer.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      sideWidth = Math.max(220, sideWidth - 16);
      sideEl.style.width = `${sideWidth}px`;
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      sideWidth = Math.min(600, sideWidth + 16);
      sideEl.style.width = `${sideWidth}px`;
    }
  });

  document.body.appendChild(overlay);
  renderList();
  renderPreview();
  updateViewButtons();
  overlay.setAttribute('tabindex', '-1');
  overlay.focus?.();

  return { close, select };
}
