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
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import { createDiffLayoutToggle, defaultDiffLayout } from './diff-layout-toggle';
import { createFileDiffRow } from './file-row';
import { renderFileTree } from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { isTopmostOverlay } from './overlay-stack';
import { bindResizer, type ResizerHandle } from './resizer';

/** 大窗口覆盖层 id（单例，重复打开先关闭旧的） */
const OVERLAY_ID = 'git-file-diff-window';
/** 左侧文件区默认宽度 */
const DEFAULT_SIDE_WIDTH = 320;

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
  /** 视图模式：树状（默认）/ 扁平 */
  let windowView: 'tree' | 'flat' = 'tree';
  /** 差异行是否自动换行（默认开启） */
  let windowWrapLines = true;
  /** 差异布局：并排（默认）/ 统一；预览区过窄时默认统一 */
  let windowLayout: DiffLayout = defaultDiffLayout(window.innerWidth - DEFAULT_SIDE_WIDTH - 40, 420);
  /** 用户手动切换过布局后，不再随窗口宽度自动调整 */
  let layoutPinned = false;
  /** 左侧文件区宽度（本窗口内保持） */
  let sideWidth = DEFAULT_SIDE_WIDTH;
  let selectedPath = options.selectedPath ?? options.diffs[0]?.path ?? null;
  let query = '';
  const collapsedDirs = new Set<string>();
  const layoutToggle = createDiffLayoutToggle(windowLayout, (next) => {
    windowLayout = next;
    layoutPinned = true;
    console.debug(JSON.stringify({ prefix: '[file-diff-window]', event: 'layout_toggle', layout: windowLayout }));
    // 只重绘差异内容，保留工具栏按钮焦点与内容滚动位置
    renderContent();
  });

  /** 视图按钮的按下态（在函数内比较，避免 TS 把局部状态收窄成单一字面量） */
  const pressed = (view: 'tree' | 'flat'): string => (windowView === view ? 'true' : 'false');

  const overlay = html`
    <div id="${OVERLAY_ID}" class="gm-filediff-overlay">
      <div class="gm-filediff-dialog" role="dialog" aria-modal="true" aria-label="${options.title}">
        <div class="gm-filediff-toolbar">
          <span class="gm-filediff-window-title">${options.title}</span>
          <span class="gm-filediff-window-stats" data-role="stats"></span>
          <span class="gm-filediff-toolbar-spacer"></span>
          <span class="gm-filediff-viewgroup">
            <button type="button" class="gm-file-diff-viewbtn" data-view="tree"
              aria-pressed="${pressed('tree')}"
              title="${t('file.treeView')}">${t('file.treeView')}</button>
            <button type="button" class="gm-file-diff-viewbtn" data-view="flat"
              aria-pressed="${pressed('flat')}"
              title="${t('file.flatView')}">${t('file.flatView')}</button>
          </span>
          <span class="gm-filediff-toolbar-divider" aria-hidden="true"></span>
          ${layoutToggle.element}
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
            tabindex="0" aria-label="${t('file.resizeSidebar')}" title="${t('file.resizeSidebar')}"></div>
          <div class="gm-filediff-window-preview">
            <div class="gm-filediff-preview-title">
              <span class="gm-file-diff-status" data-role="preview-status"></span>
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
  const previewStatusEl = overlay.querySelector('[data-role="preview-status"]') as HTMLElement;
  const windowStatsEl = overlay.querySelector('[data-role="stats"]') as HTMLElement;
  const filterEl = overlay.querySelector('[data-role="filter"]') as HTMLInputElement;

  sideEl.style.width = `${sideWidth}px`;
  const totalAdditions = options.diffs.reduce((sum, diff) => sum + diff.additions, 0);
  const totalDeletions = options.diffs.reduce((sum, diff) => sum + diff.deletions, 0);
  windowStatsEl.textContent = `${options.diffs.length} · +${totalAdditions} -${totalDeletions}`;

  /**
   * 窗口宽度变化时自动切换默认布局
   * 用户手动选过布局（layoutPinned）后不再干预。
   */
  const onWindowResize = (): void => {
    if (layoutPinned) return;
    const width = contentEl.clientWidth > 0
      ? contentEl.clientWidth
      : window.innerWidth - sideWidth - 40;
    const next = defaultDiffLayout(width, 420);
    if (next === windowLayout) return;
    windowLayout = next;
    layoutToggle.update(next);
    renderContent();
  };
  window.addEventListener('resize', onWindowResize);

  /** 关闭窗口（幂等） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    window.removeEventListener('resize', onWindowResize);
    resizerHandle?.dispose();
    document.body.classList.remove('gm-resizing-h');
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

  /**
   * 重绘差异内容（不触碰标题栏与工具栏）
   * 布局/换行切换时复用，保留内容滚动位置。
   */
  const renderContent = (): void => {
    const diff = options.diffs.find(item => item.path === selectedPath) ?? null;
    if (!diff) {
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.selectDiff')}</div>`;
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      return;
    }

    const scrollTop = contentEl.scrollTop;
    const scrollLeft = contentEl.scrollLeft;
    contentEl.innerHTML = '';
    contentEl.classList.toggle('gm-wrap-lines', windowWrapLines);
    if (diff.lines.length === 0) {
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.noDiff')}</div>`;
      return;
    }
    renderDiffLines(contentEl, diff.lines, { layout: windowLayout });
    contentEl.scrollTop = scrollTop;
    contentEl.scrollLeft = scrollLeft;
    syncSplitScroll(contentEl);
  };

  const renderPreview = (): void => {
    const diff = options.diffs.find(item => item.path === selectedPath) ?? null;
    if (!diff) {
      previewStatusEl.textContent = '';
      previewStatusEl.className = 'gm-file-diff-status';
      previewStatusEl.removeAttribute('title');
      pathEl.textContent = '';
      pathEl.removeAttribute('title');
      previewStatsEl.textContent = '';
    } else {
      const statusLabel = getStatusLabel(diff);
      previewStatusEl.textContent = statusLabel;
      previewStatusEl.className = `gm-file-diff-status ${getStatusClass(statusLabel)}`;
      previewStatusEl.title = statusLabel;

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
    }
    renderContent();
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
    syncSplitScroll(contentEl);
  });

  filterEl.addEventListener('input', () => {
    query = filterEl.value;
    renderList();
    updateSelectionClasses();
  });

  // 左侧宽度拖动（双击复位）
  const resizer = overlay.querySelector('.gm-filediff-side-resizer') as HTMLElement;
  let resizeStartWidth = sideWidth;
  const applySideWidth = (): void => {
    sideEl.style.width = `${sideWidth}px`;
  };
  let resizerHandle: ResizerHandle | null = null;
  resizerHandle = bindResizer(resizer, {
    axis: 'x',
    activeClass: 'gm-resizing-h',
    min: 220,
    max: 600,
    getValue: () => sideWidth,
    onStart: () => {
      resizeStartWidth = sideWidth;
    },
    onDrag: (delta) => {
      sideWidth = Math.min(600, Math.max(220, resizeStartWidth + delta));
      applySideWidth();
      // 侧栏改宽会改变预览可用宽度，用户未手动锁定布局时跟随切换
      onWindowResize();
    },
    onReset: () => {
      sideWidth = DEFAULT_SIDE_WIDTH;
      applySideWidth();
    },
  });

  document.body.appendChild(overlay);
  renderList();
  renderPreview();
  updateViewButtons();
  overlay.setAttribute('tabindex', '-1');
  overlay.focus?.();

  return { close, select };
}
