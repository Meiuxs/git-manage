/**
 * 变更文件差异大窗口
 *
 * 右侧检查器只有 320–480px，树状对比和逐行差异都施展不开。
 * 这里提供一个接近全屏的覆盖层：左侧文件树（可切扁平）、右侧完整差异。
 * 由「变更文件」标题栏的 ⤢、文件右键「新窗口显示差异」以及比较操作打开。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { getState, setState, subscribeFields, NAV_DIFF_FILE_EVENT, type FileDiff } from '../state';
import type { ServiceClient } from '../service';
import { t } from '../i18n';
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import {
  createDiffOptionsControl,
  defaultDiffLayout,
  type DiffOptionsControlHandle,
} from './diff-layout-toggle';
import { createFileDiffRow } from './file-row';
import { renderFileTree } from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { isTopmostOverlay } from './overlay-stack';
import { bindResizer, type ResizerHandle } from './resizer';
import { copyDiffPath, editDiffSource, canEditSource } from './file-diff-actions';

/** 大窗口覆盖层 id（单例，重复打开先关闭旧的） */
const OVERLAY_ID = 'git-file-diff-window';
/** 左侧文件区默认宽度 */
const DEFAULT_SIDE_WIDTH = 320;

/** 列表项唯一标识：本地工作区同名文件可能分属未暂存/已暂存两侧 */
function diffKeyOf(diff: FileDiff): string {
  return diff.id ?? diff.path;
}

/** 大窗口打开参数 */
export interface FileDiffWindowOptions {
  /** 标题（通常是「变更文件」或比较说明） */
  title: string;
  /** 要浏览的文件差异 */
  diffs: FileDiff[];
  /** 初始选中的文件路径 */
  selectedPath?: string | null;
  /** 初始选中的列表唯一标识（优先于 selectedPath，用于同名文件分属两侧） */
  selectedKey?: string | null;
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
  /** 在大窗口中点击「显示差异」或切换选中时同步侧栏选中（可选） */
  onShowDiff?: (path: string, diff: FileDiff) => void;
  /** 是否允许通过宿主 files 能力编辑源文件（默认允许） */
  allowHostFiles?: boolean;
  /**
   * 可选：读取实时差异列表（内联预览打开时传入）
   * 忽略空白切换后由主流程刷新 state.diffs，大窗口随订阅同步
   */
  getDiffs?: () => FileDiff[];
  /** 可选：按忽略空白开关重新加载差异（无 getDiffs 时使用，如比较视图） */
  reloadDiffs?: (ignoreWhitespace: boolean) => Promise<FileDiff[]>;
  /**
   * 可选：按需加载单个文件的完整差异（本地工作区用，初始 diffs 只有元数据）
   * 提供时切换文件/忽略空白变化会异步拉取，并展示加载中/失败可重试
   */
  loadDiff?: (diff: FileDiff) => Promise<FileDiff>;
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
  const allowHostFiles = options.allowHostFiles !== false;
  /** 当前展示的差异列表（getDiffs 提供时随状态同步） */
  let diffs: FileDiff[] = options.getDiffs?.() ?? options.diffs;
  /** 差异布局：并排（默认）/ 统一；预览区过窄时默认统一 */
  let windowLayout: DiffLayout = defaultDiffLayout(window.innerWidth - DEFAULT_SIDE_WIDTH - 40, 420);
  /** 用户手动切换过布局后，不再随窗口宽度自动调整 */
  let layoutPinned = false;
  /** 左侧文件区宽度（本窗口内保持） */
  let sideWidth = DEFAULT_SIDE_WIDTH;
  let selectedKey: string | null = options.selectedKey
    ?? (options.selectedPath
      ? (() => {
          const match = diffs.find(item => item.path === options.selectedPath);
          return match ? diffKeyOf(match) : null;
        })()
      : null)
    ?? (diffs[0] ? diffKeyOf(diffs[0]) : null);
  /** 按需加载后的当前文件完整差异（仅 loadDiff 模式使用） */
  let loadedDiff: FileDiff | null = null;
  let loadingDiff = false;
  let diffError = false;
  let diffSeq = 0;
  let query = '';
  const collapsedDirs = new Set<string>();
  /** 显示选项菜单句柄 */
  let optionsControl: DiffOptionsControlHandle | null = null;
  /** 异步重载请求序号：旧响应晚到时丢弃 */
  let reloadSeq = 0;

  /** 当前选中的元数据条目 */
  const currentDiff = (): FileDiff | null => (
    diffs.find(item => diffKeyOf(item) === selectedKey) ?? null
  );

  /** 视图按钮的按下态（与内联预览共享同一全局视图模式） */
  const pressed = (view: 'tree' | 'flat'): string => (getState().diffViewMode === view ? 'true' : 'false');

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
            <div class="gm-filediff-preview-title gm-file-diff-preview-title">
              <span class="gm-file-diff-status" data-role="preview-status"></span>
              <span class="gm-file-diff-preview-path" data-role="preview-path"></span>
              <span class="gm-file-diff-preview-stats" data-role="preview-stats"></span>
              <span class="gm-file-diff-preview-actions" data-role="preview-actions">
                <button type="button" class="gm-file-diff-iconbtn" data-action="copy-path"
                  title="${t('workspace.copyPath')}" aria-label="${t('workspace.copyPath')}">${getIcon('copy')}</button>
                <button type="button" class="gm-file-diff-iconbtn" data-action="edit-source"
                  title="${t('file.editSource')}" aria-label="${t('file.editSource')}">${getIcon('editSource')}</button>
                <button type="button" class="gm-file-diff-wrap" data-action="prev-file"
                  title="${t('file.prevFile')}" aria-label="${t('file.prevFile')}">↑</button>
                <button type="button" class="gm-file-diff-wrap" data-action="next-file"
                  title="${t('file.nextFile')}" aria-label="${t('file.nextFile')}">↓</button>
              </span>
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
  const editSourceBtn = overlay.querySelector<HTMLButtonElement>('[data-action="edit-source"]');
  const windowStatsEl = overlay.querySelector('[data-role="stats"]') as HTMLElement;
  const filterEl = overlay.querySelector('[data-role="filter"]') as HTMLInputElement;

  sideEl.style.width = `${sideWidth}px`;
  /** 同步窗口标题栏总统计 */
  const updateWindowStats = (): void => {
    const totalAdditions = diffs.reduce((sum, diff) => sum + diff.additions, 0);
    const totalDeletions = diffs.reduce((sum, diff) => sum + diff.deletions, 0);
    windowStatsEl.textContent = `${diffs.length} · +${totalAdditions} -${totalDeletions}`;
  };
  updateWindowStats();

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
    renderContent();
  };
  window.addEventListener('resize', onWindowResize);

  /** 关闭窗口（幂等） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener(NAV_DIFF_FILE_EVENT, onNavFile);
    unsubscribeState();
    optionsControl?.dispose();
    optionsControl = null;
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
    if (!needle) return diffs;
    return diffs.filter(diff => (
      diff.path.toLowerCase().includes(needle)
      || (diff.oldPath?.toLowerCase().includes(needle) ?? false)
    ));
  };

  /** 同步列表中所有条目的选中色 */
  const updateSelectionClasses = (): void => {
    listEl.querySelectorAll('[data-key]').forEach(el => {
      el.classList.toggle('gm-file-diff-item-selected', el.getAttribute('data-key') === selectedKey);
    });
  };

  /** 当前用于渲染差异内容的完整数据（懒加载模式取加载结果，否则直接用列表条目） */
  const displayDiff = (): FileDiff | null => (
    options.loadDiff ? loadedDiff : currentDiff()
  );

  /**
   * 重绘差异内容（不触碰标题栏与工具栏）
   * 布局/换行切换时复用，保留内容滚动位置。
   */
  const renderContent = (): void => {
    const meta = currentDiff();
    if (!meta) {
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.selectDiff')}</div>`;
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      return;
    }
    if (options.loadDiff && loadingDiff) {
      contentEl.innerHTML = '';
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      const loadingEl = document.createElement('div');
      loadingEl.className = 'gm-workspace-diff-loading';
      loadingEl.setAttribute('role', 'status');
      loadingEl.textContent = t('compare.loading');
      contentEl.appendChild(loadingEl);
      return;
    }
    if (options.loadDiff && diffError) {
      contentEl.innerHTML = '';
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      const errorEl = document.createElement('div');
      errorEl.className = 'gm-workspace-diff-error';
      errorEl.setAttribute('role', 'alert');
      const message = document.createElement('span');
      message.textContent = t('workspace.diffLoadFailed');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'gm-workspace-diff-retry';
      retry.textContent = t('workspace.retry');
      retry.addEventListener('click', () => { void loadSelectedDiff(); });
      errorEl.append(message, retry);
      contentEl.appendChild(errorEl);
      return;
    }
    const diff = displayDiff();
    if (!diff) {
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.selectDiff')}</div>`;
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      return;
    }
    if (diff.binary || meta.binary) {
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('workspace.binary')}</div>`;
      return;
    }
    if (diff.truncated) {
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('workspace.truncated')}</div>`;
      return;
    }

    const scrollTop = contentEl.scrollTop;
    const scrollLeft = contentEl.scrollLeft;
    contentEl.innerHTML = '';
    contentEl.classList.toggle('gm-wrap-lines', getState().diffWrapLines);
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

  /** 按需加载当前选中文件的完整差异（仅 loadDiff 模式） */
  async function loadSelectedDiff(): Promise<void> {
    const meta = currentDiff();
    const seq = ++diffSeq;
    if (!meta || !options.loadDiff) {
      loadedDiff = meta;
      loadingDiff = false;
      diffError = false;
      renderPreview();
      return;
    }
    loadingDiff = true;
    diffError = false;
    loadedDiff = null;
    renderPreview();
    try {
      const full = await options.loadDiff(meta);
      if (closed || seq !== diffSeq) return;
      loadedDiff = { ...meta, ...full };
      loadingDiff = false;
      renderPreview();
    } catch (error) {
      if (closed || seq !== diffSeq) return;
      console.error(JSON.stringify({ prefix: '[file-diff-window]', event: 'diff_error', error: String(error) }));
      loadingDiff = false;
      diffError = true;
      renderPreview();
    }
  }

  const renderPreview = (): void => {
    const meta = currentDiff();
    const display = displayDiff();
    // 二进制/已删除文件不显示编辑入口，切换文件或加载完成后同步显隐
    if (editSourceBtn) {
      editSourceBtn.hidden = !meta || !canEditSource({
        binary: meta.binary === true || display?.binary === true,
        status: meta.status,
      });
    }
    if (!meta) {
      previewStatusEl.textContent = '';
      previewStatusEl.className = 'gm-file-diff-status';
      previewStatusEl.removeAttribute('title');
      pathEl.textContent = '';
      pathEl.removeAttribute('title');
      previewStatsEl.textContent = '';
    } else {
      const statusLabel = getStatusLabel(meta);
      previewStatusEl.textContent = statusLabel;
      previewStatusEl.className = `gm-file-diff-status ${getStatusClass(statusLabel)}`;
      previewStatusEl.title = statusLabel;

      const label = meta.oldPath ? `${meta.oldPath} → ${meta.path}` : meta.path;
      pathEl.textContent = label;
      pathEl.title = label;
      previewStatsEl.innerHTML = '';
      const add = document.createElement('span');
      add.className = 'gm-file-diff-additions';
      add.textContent = `+${display?.additions ?? meta.additions}`;
      const del = document.createElement('span');
      del.className = 'gm-file-diff-deletions';
      del.textContent = `-${display?.deletions ?? meta.deletions}`;
      previewStatsEl.append(add, del);
    }
    renderContent();
  };

  /** 按列表唯一标识选中文件并刷新预览 */
  const selectKey = (key: string): void => {
    if (key === selectedKey) {
      const current = currentDiff();
      if (current) options.onShowDiff?.(current.path, current);
      return;
    }
    selectedKey = key;
    loadedDiff = null;
    diffError = false;
    const diff = currentDiff();
    if (diff) {
      renderPreview();
      void loadSelectedDiff();
      options.onShowDiff?.(diff.path, diff);
    } else {
      void loadSelectedDiff();
    }
    updateSelectionClasses();
    // 用属性比较查找当前行，避免把含引号/方括号的路径拼进选择器
    const row = Array.from(listEl.querySelectorAll<HTMLElement>('[data-key]'))
      .find(el => el.getAttribute('data-key') === key);
    row?.scrollIntoView?.({ block: 'nearest' });
  };

  /** 兼容旧选择接口：按路径或唯一标识选中 */
  const select = (pathOrKey: string): void => {
    const target = diffs.find(item => diffKeyOf(item) === pathOrKey)
      ?? diffs.find(item => item.path === pathOrKey);
    if (target) selectKey(diffKeyOf(target));
  };

  const renderList = (): void => {
    const visible = visibleDiffs();
    listEl.innerHTML = '';
    if (visible.length === 0) {
      listEl.innerHTML = `<div class="gm-file-diff-empty">${t('file.noChanges')}</div>`;
      return;
    }

    if (getState().diffViewMode === 'tree') {
      listEl.appendChild(renderFileTree(visible, {
        selectedKey,
        collapsedDirs,
        onToggleDir: (dirPath) => {
          if (collapsedDirs.has(dirPath)) collapsedDirs.delete(dirPath);
          else collapsedDirs.add(dirPath);
          renderList();
          updateSelectionClasses();
        },
        onSelectFile: (diff) => selectKey(diffKeyOf(diff)),
        onContextMenuFile: (event, diff) => {
          event.preventDefault();
          options.onFileContextMenu?.(event, diff, () => selectKey(diffKeyOf(diff)));
        },
        fileClass: 'gm-file-diff-tree-row',
      }));
      return;
    }

    for (const diff of visible) {
      const key = diffKeyOf(diff);
      listEl.appendChild(createFileDiffRow(diff, {
        selected: key === selectedKey,
        key,
        onClick: (event) => {
          event.stopPropagation();
          selectKey(key);
        },
        onContextMenu: (event) => {
          event.preventDefault();
          event.stopPropagation();
          options.onFileContextMenu?.(event, diff, () => selectKey(key));
        },
      }));
    }
  };

  const updateViewButtons = (): void => {
    const viewMode = getState().diffViewMode;
    overlay.querySelectorAll<HTMLElement>('[data-view]').forEach((button) => {
      button.setAttribute('aria-pressed', button.getAttribute('data-view') === viewMode ? 'true' : 'false');
    });
  };

  overlay.querySelector('[data-view="tree"]')?.addEventListener('click', () => {
    setState(s => { s.diffViewMode = 'tree'; });
  });
  overlay.querySelector('[data-view="flat"]')?.addEventListener('click', () => {
    setState(s => { s.diffViewMode = 'flat'; });
  });

  /** 跳到上/下一个文件（过滤后的可见列表内循环） */
  const navigateFile = (delta: number): void => {
    const visible = visibleDiffs();
    if (visible.length === 0) return;
    const current = selectedKey ? visible.findIndex(item => diffKeyOf(item) === selectedKey) : -1;
    const next = current < 0
      ? (delta > 0 ? 0 : visible.length - 1)
      : (current + delta + visible.length) % visible.length;
    const diff = visible[next];
    if (diff) selectKey(diffKeyOf(diff));
  };

  const onNavFile = (event: Event): void => {
    if (closed) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta !== 0) navigateFile(delta > 0 ? 1 : -1);
  };
  window.addEventListener(NAV_DIFF_FILE_EVENT, onNavFile);

  overlay.querySelector('[data-action="prev-file"]')?.addEventListener('click', () => navigateFile(-1));
  overlay.querySelector('[data-action="next-file"]')?.addEventListener('click', () => navigateFile(1));
  overlay.querySelector('[data-action="copy-path"]')?.addEventListener('click', () => {
    const diff = currentDiff();
    if (diff) void copyDiffPath(diff.path);
  });
  overlay.querySelector('[data-action="edit-source"]')?.addEventListener('click', () => {
    const diff = currentDiff();
    const display = displayDiff();
    if (diff && canEditSource({ binary: diff.binary === true || display?.binary === true, status: diff.status })) {
      void editDiffSource(diff.path, allowHostFiles);
    }
  });

  // 显示选项图标菜单：并排/统一、自动换行、忽略空白（与内联预览一致）
  const viewOptions = createDiffOptionsControl({
    getState: () => ({
      layout: windowLayout,
      wrapLines: getState().diffWrapLines,
      ignoreWhitespace: getState().diffIgnoreWhitespace,
    }),
    onLayoutChange: (next) => {
      windowLayout = next;
      layoutPinned = true;
      console.debug(JSON.stringify({ prefix: '[file-diff-window]', event: 'layout_toggle', layout: windowLayout }));
      // 只重绘差异内容，保留工具栏按钮焦点与内容滚动位置
      renderContent();
    },
    onWrapLinesChange: (next) => {
      setState(st => { st.diffWrapLines = next; });
    },
    onIgnoreWhitespaceChange: (next) => {
      setState(st => { st.diffIgnoreWhitespace = next; });
    },
  });
  optionsControl = viewOptions;
  overlay.querySelector('[data-role="preview-actions"]')?.appendChild(viewOptions.element);

  /** 差异列表刷新后同步统计、列表与预览 */
  const applyDiffs = (next: FileDiff[]): void => {
    const previous = currentDiff();
    const previousKey = selectedKey;
    diffs = next;
    if (!selectedKey || !diffs.some(item => diffKeyOf(item) === selectedKey)) {
      // 优先沿用同路径（如暂存动作把文件从一侧移到另一侧），再退回首个文件
      const replacement = previous ? diffs.find(item => item.path === previous.path) : null;
      const target = replacement ?? diffs[0] ?? null;
      selectedKey = target ? diffKeyOf(target) : null;
    }
    const keyChanged = selectedKey !== previousKey;
    updateWindowStats();
    renderList();
    updateSelectionClasses();
    if (keyChanged) {
      loadedDiff = null;
      diffError = false;
      void loadSelectedDiff();
    } else {
      renderPreview();
    }
  };

  /** 全局显示状态变化：换行/列表视图/工作区同步，差异列表 / 忽略空白按数据源同步 */
  const unsubscribeState = subscribeFields(['diffWrapLines', 'diffs', 'diffIgnoreWhitespace', 'diffViewMode', 'workspace'], (changed) => {
    if (closed) return;
    if (changed.includes('diffViewMode')) {
      updateViewButtons();
      renderList();
      updateSelectionClasses();
    }
    if (changed.includes('diffWrapLines')) {
      contentEl.classList.toggle('gm-wrap-lines', getState().diffWrapLines);
      syncSplitScroll(contentEl);
    }
    if ((changed.includes('diffs') || changed.includes('workspace')) && options.getDiffs) {
      const next = options.getDiffs();
      if (next !== diffs) applyDiffs(next);
    }
    if (changed.includes('diffIgnoreWhitespace')) {
      if (options.loadDiff) {
        void loadSelectedDiff();
      } else if (!options.getDiffs && options.reloadDiffs) {
        const seq = ++reloadSeq;
        options.reloadDiffs(getState().diffIgnoreWhitespace).then((next) => {
          if (closed || seq !== reloadSeq) return;
          applyDiffs(next);
        }).catch((error) => {
          console.error(JSON.stringify({ prefix: '[file-diff-window]', event: 'reload_failed', error: String(error) }));
        });
      }
    }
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
  void loadSelectedDiff();
  updateViewButtons();
  overlay.setAttribute('tabindex', '-1');
  overlay.focus?.();

  return { close, select };
}
