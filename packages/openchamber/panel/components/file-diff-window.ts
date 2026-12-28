/**
 * 变更文件差异大窗口
 *
 * 右侧检查器只有 320–480px，树状对比和逐行差异都施展不开。
 * 这里提供一个接近全屏的覆盖层：左侧文件树（可切扁平）、右侧完整差异。
 * 由「变更文件」标题栏的 ⤢、文件右键「新窗口显示差异」以及比较操作打开。
 *
 * 大窗口与内联预览共用键盘模型：
 * - 焦点停留在列表容器上，方向键/Home/End 切换当前项，←/→ 折叠或展开目录
 * - Enter/Space 激活，Shift+F10/ContextMenu 打开右键菜单
 * - role=tree / listbox 随视图模式切换，aria-activedescendant 指向当前项
 */

import { html } from '../html';
import { getIcon } from '../icons';
import {
  getState,
  setState,
  subscribeFields,
  NAV_DIFF_FILE_EVENT,
  NAV_DIFF_CHANGE_EVENT,
  type FileDiff,
} from '../state';
import type { ServiceClient } from '../service';
import { t } from '../i18n';
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import {
  createDiffOptionsControl,
  defaultDiffLayout,
  type DiffOptionsControlHandle,
} from './diff-layout-toggle';
import { createFileDiffRow } from './file-row';
import { fillFilePathElement } from './file-path';
import {
  renderFileTree,
  flattenFileTree,
  createFileTreeRow,
  effectiveFileListViewMode,
  type FlatFileTreeRow,
} from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { bindResizer, type ResizerHandle } from './resizer';
import { copyDiffPath, editDiffSource, canEditSource } from './file-diff-actions';
import {
  createFileListKeyboard,
  type FileListItem,
  type FileListKeyboardHandle,
} from './file-list-keyboard';
import { setupDialogShell, showShortcutsDialog, type DialogShellHandle } from './dialogs';
import { host } from '../host';
import { createDiffSearchController, type DiffSearchController } from './diff-search';
import { createDiffSymbolControl, type DiffSymbolControlHandle } from './symbol-outline';
import { createDiffChangeNav, type DiffChangeNavHandle } from './diff-changes';
import { createDiffFileNav, type DiffFileNavHandle } from './diff-file-nav';

/** 大窗口覆盖层 id（单例，重复打开先关闭旧的） */
const OVERLAY_ID = 'git-file-diff-window';
/** 左侧文件区默认宽度 */
const DEFAULT_SIDE_WIDTH = 320;
/** 超过该可见项数量启用窗口化渲染 */
const VIRTUAL_THRESHOLD = 200;
/** 虚拟窗口上下各多渲染的行数 */
const VIRTUAL_OVERSCAN = 8;
/** 虚拟列表固定行高（与 styles.css 的 --gm-filediff-virtual-row-h 保持一致） */
const VIRTUAL_ROW_HEIGHT = 32;

/** 列表项唯一标识：本地工作区同名文件可能分属未暂存/已暂存两侧 */
function diffKeyOf(diff: FileDiff): string {
  return diff.id ?? diff.path;
}

/** 复制文本到剪贴板并给出结果反馈（错误详情复制用） */
async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await host.writeClipboard(text);
  } catch {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      void host.toast({ kind: 'error', message: t('commit.copyFailed') }).catch(() => {});
      return;
    }
  }
  void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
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
   * 提供时切换文件/忽略空白/完整文件变化会异步拉取，并展示加载中/失败可重试
   */
  loadDiff?: (diff: FileDiff) => Promise<FileDiff>;
  /**
   * 可选：完整文件模式下懒加载单文件的完整上下文差异（历史/比较窗口用，
   * 初始 diffs 已含仅差异内容）
   */
  loadFullContext?: (diff: FileDiff) => Promise<FileDiff>;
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
  let diffErrorDetail = '';
  let diffSeq = 0;
  /** 完整文件模式懒加载结果（历史/比较窗口用） */
  let fullDiff: { key: string; diff: FileDiff } | null = null;
  let fullDiffSeq = 0;
  let fullDiffPendingKey: string | null = null;
  /** 差异内查找控制器与符号跳转控件 */
  let search: DiffSearchController | null = null;
  let symbolControl: DiffSymbolControlHandle | null = null;
  /** 文件内更改块导航 */
  let changeNav: DiffChangeNavHandle | null = null;
  /** 文件级导航（← 1/2 files →） */
  let fileNav: DiffFileNavHandle | null = null;
  let query = '';
  /** 工作区侧筛选：all / unstaged / staged / untracked */
  let sideFilter: 'all' | 'unstaged' | 'staged' | 'untracked' = 'all';
  const collapsedDirs = new Set<string>();
  /** 显示选项菜单句柄 */
  let optionsControl: DiffOptionsControlHandle | null = null;
  /** 异步重载请求序号：旧响应晚到时丢弃 */
  let reloadSeq = 0;
  let maximized = false;
  let dialogShell: DialogShellHandle | null = null;
  let keyboard: FileListKeyboardHandle | null = null;
  /** 虚拟列表状态 */
  let virtualMode = false;
  let virtualRowsHost: HTMLElement | null = null;
  let virtualTopSpacer: HTMLElement | null = null;
  let virtualBottomSpacer: HTMLElement | null = null;
  let virtualScrollTimer: number | null = null;
  let currentItems: FileListItem[] = [];
  let currentTreeRows: FlatFileTreeRow[] = [];
  let currentVisibleDiffs: FileDiff[] = [];
  /** 当前活动项（目录时仅保留 id，具体 depth/collapsed 以 currentItems 为准） */
  let activeItem: FileListItem | null = null;
  /** 最近一次渲染到预览区的文件标识（用于切换文件时重置更改步进器） */
  let changeFileKey: string | null = null;
  /** 当前选中文件的按需加载 Promise（跨文件更改跳转等待加载完成后再落点） */
  let selectedLoadPromise: Promise<void> = Promise.resolve();
  /** 跨文件更改跳转序号：新的跳转或用户切换文件使旧遍历失效 */
  let changeTravelSeq = 0;

  /** 当前选中的元数据条目 */
  const currentDiff = (): FileDiff | null => (
    diffs.find(item => diffKeyOf(item) === selectedKey) ?? null
  );

  /** 视图按钮的按下态（与内联预览共享同一全局视图模式，auto 按文件集合推导） */
  const pressed = (view: 'tree' | 'flat'): string => (
    effectiveFileListViewMode(getState().diffViewMode, diffs.map(item => item.path)) === view ? 'true' : 'false'
  );

  const overlay = html`
    <div id="${OVERLAY_ID}" class="gm-filediff-overlay" aria-label="${options.title}">
      <div class="gm-filediff-dialog">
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
          <button type="button" class="gm-filediff-close gm-filediff-maximize" data-action="toggle-maximize"
            aria-pressed="false" title="${t('file.maximize')}" aria-label="${t('file.maximize')}">${getIcon('expandWindow')}</button>
          <button type="button" class="gm-filediff-close" data-action="shortcuts"
            title="${t('shortcuts.title')}" aria-label="${t('shortcuts.title')}">${getIcon('help')}</button>
          <button type="button" class="gm-filediff-close" data-action="close"
            aria-label="${t('sidebar.close')}" title="${t('sidebar.close')}">${getIcon('close')}</button>
        </div>
        <div class="gm-filediff-body">
          <div class="gm-filediff-side">
            <div class="gm-filediff-side-head">
              <div class="gm-filediff-filter-row">
                <input type="search" class="gm-filediff-filter" data-role="filter"
                  placeholder="${t('file.filterPlaceholder')}" aria-label="${t('file.filterPlaceholder')}" />
                <select class="gm-filediff-side-filter" data-role="side-filter" aria-label="${t('filter.title')}" hidden>
                  <option value="all">${t('filter.all')}</option>
                  <option value="unstaged">${t('workspace.unstaged')}</option>
                  <option value="staged">${t('workspace.staged')}</option>
                  <option value="untracked">${t('workspace.untracked')}</option>
                </select>
              </div>
            </div>
            <div class="gm-filediff-window-list" id="gm-filediff-window-list" role="tree" tabindex="0"
              aria-label="${t('file.changedFiles')}"></div>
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
                <button type="button" class="gm-file-diff-iconbtn" data-action="search-diff"
                  title="${t('file.searchInDiff')}" aria-label="${t('file.searchInDiff')}">${getIcon('search')}</button>
              </span>
            </div>
            <div class="gm-file-diff-content gm-filediff-window-content" data-role="content" tabindex="-1"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  const dialogEl = overlay.querySelector('.gm-filediff-dialog') as HTMLElement;
  const toolbarEl = overlay.querySelector('.gm-filediff-toolbar') as HTMLElement;
  const sideEl = overlay.querySelector('.gm-filediff-side') as HTMLElement;
  const listEl = overlay.querySelector('.gm-filediff-window-list') as HTMLElement;
  const contentEl = overlay.querySelector('[data-role="content"]') as HTMLElement;
  const pathEl = overlay.querySelector('[data-role="preview-path"]') as HTMLElement;
  const previewStatsEl = overlay.querySelector('[data-role="preview-stats"]') as HTMLElement;
  const previewStatusEl = overlay.querySelector('[data-role="preview-status"]') as HTMLElement;
  const editSourceBtn = overlay.querySelector<HTMLButtonElement>('[data-action="edit-source"]');
  const windowStatsEl = overlay.querySelector('[data-role="stats"]') as HTMLElement;
  const filterEl = overlay.querySelector('[data-role="filter"]') as HTMLInputElement;
  const sideFilterEl = overlay.querySelector('[data-role="side-filter"]') as HTMLSelectElement;
  const maximizeBtn = overlay.querySelector<HTMLButtonElement>('[data-action="toggle-maximize"]');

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
    if (virtualScrollTimer !== null) {
      window.clearTimeout(virtualScrollTimer);
      virtualScrollTimer = null;
    }
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener(NAV_DIFF_FILE_EVENT, onNavFile);
    window.removeEventListener(NAV_DIFF_CHANGE_EVENT, onNavChange);
    unsubscribeState();
    optionsControl?.dispose();
    optionsControl = null;
    symbolControl?.dispose();
    symbolControl = null;
    changeNav?.dispose();
    changeNav = null;
    search?.dispose();
    search = null;
    resizerHandle?.dispose();
    dialogShell?.dispose();
    dialogShell = null;
    document.body.classList.remove('gm-resizing-h');
    overlay.remove();
  };
  (overlay as HTMLElement & { __close?: () => void }).__close = close;

  overlay.querySelector('[data-action="close"]')?.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector('[data-action="shortcuts"]')?.addEventListener('click', () => {
    showShortcutsDialog();
  });
  maximizeBtn?.addEventListener('click', () => {
    toggleMaximized();
  });
  toolbarEl.addEventListener('dblclick', (event) => {
    if ((event.target as HTMLElement).closest('button, input, select, textarea')) return;
    toggleMaximized();
  });

  /** 最大化/还原大窗口（双击标题栏或工具栏按钮） */
  function toggleMaximized(): void {
    maximized = !maximized;
    dialogEl.classList.toggle('gm-filediff-dialog--maximized', maximized);
    if (maximizeBtn) {
      const label = t(maximized ? 'file.restoreWindow' : 'file.maximize');
      maximizeBtn.setAttribute('aria-pressed', maximized ? 'true' : 'false');
      maximizeBtn.title = label;
      maximizeBtn.setAttribute('aria-label', label);
      maximizeBtn.innerHTML = getIcon(maximized ? 'restoreWindow' : 'expandWindow').value;
    }
  }

  /** 当前过滤后的差异列表（路径 + 所在侧/未跟踪筛选） */
  const visibleDiffs = (): FileDiff[] => {
    const needle = query.trim().toLowerCase();
    return diffs.filter((diff) => {
      if (needle) {
        const pathMatch = diff.path.toLowerCase().includes(needle)
          || (diff.oldPath?.toLowerCase().includes(needle) ?? false);
        if (!pathMatch) return false;
      }
      if (sideFilter === 'all') return true;
      if (sideFilter === 'untracked') return diff.status === 'untracked';
      const id = diff.id ?? '';
      return sideFilter === 'staged' ? id.startsWith('staged:') : id.startsWith('unstaged:');
    });
  };
  /** 同步文件级步进器计数（跟随过滤后的可见列表） */
  const updateFileNav = (visible: FileDiff[] = visibleDiffs()): void => {
    if (!fileNav) return;
    const current = selectedKey ? visible.findIndex(item => diffKeyOf(item) === selectedKey) : -1;
    fileNav.update(current, visible.length);
  };

  /** 是否包含工作区两侧标识（决定是否显示侧筛选下拉） */
  const hasWorkspaceSides = (): boolean => diffs.some((diff) => (
    diff.id?.startsWith('staged:') || diff.id?.startsWith('unstaged:')
  ));

  /** 当前可见树行（树状模式）或文件行（扁平模式） */
  const buildCurrentRows = (visible: FileDiff[]): FlatFileTreeRow[] => {
    if (effectiveFileListViewMode(getState().diffViewMode, visible.map(diff => diff.path)) === 'tree') {
      return flattenFileTree(visible, collapsedDirs);
    }
    return visible.map(diff => ({ kind: 'file', node: { kind: 'file', name: diff.path, path: diff.path, diff }, diff, depth: 0 }));
  };

  const itemFromTreeRow = (row: FlatFileTreeRow): FileListItem => (
    row.kind === 'file'
      ? { id: `file:${diffKeyOf(row.diff)}`, kind: 'file', key: diffKeyOf(row.diff), depth: row.depth }
      : { id: `dir:${row.tail.path}`, kind: 'dir', dirPath: row.tail.path, depth: row.depth, collapsed: row.collapsed }
  );

  /** 同步列表中所有条目的选中色与 aria-selected */
  const updateSelectionClasses = (): void => {
    listEl.querySelectorAll('[data-key]').forEach((el) => {
      const row = el as HTMLElement;
      const active = row.getAttribute('data-key') === selectedKey;
      row.classList.toggle('gm-file-diff-item-selected', active);
      row.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  };

  /** 清除完整文件懒加载缓存并让在途请求失效 */
  const resetFullDiff = (): void => {
    fullDiffSeq += 1;
    fullDiff = null;
    fullDiffPendingKey = null;
  };

  /** 当前用于渲染差异内容的完整数据（懒加载模式取加载结果，否则按完整文件缓存回退） */
  const displayDiff = (): FileDiff | null => {
    if (options.loadDiff) return loadedDiff;
    const meta = currentDiff();
    if (!meta) return null;
    if (getState().diffFullContext && fullDiff && fullDiff.key === selectedKey) return fullDiff.diff;
    return meta;
  };

  /** 差异内查找控制器（在大窗口内按 Ctrl/Cmd+F 打开） */
  search = createDiffSearchController({
    getLines: () => displayDiff()?.lines ?? [],
    getContent: () => contentEl,
    rerender: () => renderContent(),
  });
  contentEl.parentElement?.insertBefore(search.element, contentEl);

  /**
   * 重绘差异内容（不触碰标题栏与工具栏）
   * 布局/换行切换时复用，保留内容滚动位置。
   */
  const renderContent = (): void => {
    const resetChangeSelection = changeFileKey !== selectedKey;
    changeFileKey = selectedKey;
    const meta = currentDiff();
    if (!meta) {
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.selectDiff')}</div>`;
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      changeNav?.refresh(resetChangeSelection);
      return;
    }
    if (options.loadDiff && loadingDiff) {
      contentEl.innerHTML = '';
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      const loadingEl = document.createElement('div');
      loadingEl.className = 'gm-workspace-diff-loading';
      loadingEl.setAttribute('role', 'status');
      loadingEl.textContent = t('compare.loading');
      const skeleton = document.createElement('div');
      skeleton.className = 'gm-file-diff-skeleton';
      skeleton.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 4; i += 1) {
        const bar = document.createElement('span');
        bar.className = 'gm-file-diff-skeleton-bar';
        skeleton.appendChild(bar);
      }
      contentEl.append(loadingEl, skeleton);
      changeNav?.refresh(resetChangeSelection);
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
      if (diffErrorDetail) {
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'gm-workspace-diff-retry';
        copy.textContent = t('file.copyErrorLog');
        copy.addEventListener('click', () => { void copyTextToClipboard(diffErrorDetail); });
        errorEl.append(copy);
      }
      contentEl.appendChild(errorEl);
      changeNav?.refresh(resetChangeSelection);
      return;
    }
    const diff = displayDiff();
    if (!diff) {
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.selectDiff')}</div>`;
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      changeNav?.refresh(resetChangeSelection);
      return;
    }
    if (diff.binary || meta.binary) {
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('workspace.binary')}</div>`;
      changeNav?.refresh(resetChangeSelection);
      return;
    }
    if (diff.truncated) {
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('workspace.truncated')}</div>`;
      changeNav?.refresh(resetChangeSelection);
      return;
    }

    const scrollTop = contentEl.scrollTop;
    const scrollLeft = contentEl.scrollLeft;
    contentEl.innerHTML = '';
    contentEl.classList.toggle('gm-wrap-lines', getState().diffWrapLines);
    if (diff.lines.length === 0) {
      contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
      contentEl.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.noDiff')}</div>`;
      changeNav?.refresh(resetChangeSelection);
      return;
    }
    renderDiffLines(contentEl, diff.lines, {
      layout: windowLayout,
      collapseContext: !getState().diffFullContext,
      search: search?.renderOptions() ?? null,
    });
    contentEl.scrollTop = scrollTop;
    contentEl.scrollLeft = scrollLeft;
    syncSplitScroll(contentEl);
    changeNav?.refresh(resetChangeSelection);
    if (search?.isOpen()) search.refresh(false);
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
    diffErrorDetail = '';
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
      diffErrorDetail = error instanceof Error ? error.message : String(error);
      renderPreview();
    }
  }

  /** 完整文件模式下懒加载当前文件完整上下文差异（历史/比较窗口用） */
  async function loadFullSelectedDiff(): Promise<void> {
    const meta = currentDiff();
    const key = selectedKey;
    if (closed || !meta || !key || !options.loadFullContext || !getState().diffFullContext) {
      if (!getState().diffFullContext) resetFullDiff();
      return;
    }
    if (fullDiff?.key === key || fullDiffPendingKey === key) return;
    const seq = ++fullDiffSeq;
    fullDiffPendingKey = key;
    try {
      const full = await options.loadFullContext(meta);
      if (closed || seq !== fullDiffSeq || selectedKey !== key) return;
      fullDiff = { key, diff: { ...meta, ...full } };
      fullDiffPendingKey = null;
      renderPreview();
      search?.refresh(false);
    } catch (error) {
      if (closed || seq !== fullDiffSeq) return;
      fullDiffPendingKey = null;
      console.error(JSON.stringify({ prefix: '[file-diff-window]', event: 'full_context_error', error: String(error) }));
      void host.toast({ kind: 'error', message: t('file.fullContextLoadFailed') }).catch(() => {});
      renderPreview();
    }
  }

  const renderPreview = (): void => {
    const meta = currentDiff();
    const display = displayDiff();
    updateFileNav();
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
      fillFilePathElement(pathEl, meta.path, { suffix: meta.listSuffix });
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

  /** 查找当前渲染的项对应 DOM 行 */
  const rowElementOf = (item: FileListItem): HTMLElement | null => {
    if (item.kind === 'file' && item.key !== undefined) {
      return Array.from(listEl.querySelectorAll<HTMLElement>('[data-key]'))
        .find(el => el.getAttribute('data-key') === item.key) ?? null;
    }
    if (item.kind === 'dir' && item.dirPath !== undefined) {
      return Array.from(listEl.querySelectorAll<HTMLElement>('[data-dir-path]'))
        .find(el => el.getAttribute('data-dir-path') === item.dirPath) ?? null;
    }
    return null;
  };

  /** 当前活动项（以最新可见项为准；无活动项时回退到选中文件或首项） */
  const getActiveItem = (): FileListItem | null => {
    if (activeItem) {
      const found = currentItems.find(item => item.id === activeItem!.id);
      if (found) return found;
    }
    if (selectedKey) {
      const selected = currentItems.find(item => item.kind === 'file' && item.key === selectedKey);
      if (selected) return selected;
    }
    return currentItems[0] ?? null;
  };

  /** 让当前活动项滚动到可视区；虚拟列表按索引重算窗口 */
  const scrollActiveIntoView = (): void => {
    const active = getActiveItem();
    if (!active) return;
    const index = currentItems.findIndex(item => item.id === active.id);
    if (index < 0) return;
    if (virtualMode) {
      const viewport = listEl.clientHeight || VIRTUAL_ROW_HEIGHT * 20;
      const rowTop = index * VIRTUAL_ROW_HEIGHT;
      const rowBottom = rowTop + VIRTUAL_ROW_HEIGHT;
      if (rowTop < listEl.scrollTop) {
        listEl.scrollTop = rowTop;
        renderVirtualWindow();
      } else if (rowBottom > listEl.scrollTop + viewport) {
        listEl.scrollTop = Math.max(0, rowBottom - viewport);
        renderVirtualWindow();
      }
      keyboard?.sync();
      return;
    }
    rowElementOf(active)?.scrollIntoView?.({ block: 'nearest' });
    keyboard?.sync();
  };

  /** 按列表唯一标识选中文件并刷新预览 */
  const selectKey = (key: string): void => {
    activeItem = { id: `file:${key}`, kind: 'file', key, depth: 0 };
    if (key === selectedKey) {
      const current = currentDiff();
      if (current) options.onShowDiff?.(current.path, current);
      updateSelectionClasses();
      scrollActiveIntoView();
      return;
    }
    selectedKey = key;
    loadedDiff = null;
    diffError = false;
    resetFullDiff();
    const diff = currentDiff();
    if (diff) {
      renderPreview();
      selectedLoadPromise = loadSelectedDiff();
      if (!options.loadDiff && options.loadFullContext && getState().diffFullContext) {
        void loadFullSelectedDiff();
      }
      options.onShowDiff?.(diff.path, diff);
    } else {
      selectedLoadPromise = loadSelectedDiff();
    }
    updateSelectionClasses();
    scrollActiveIntoView();
  };

  /** 兼容旧选择接口：按路径或唯一标识选中 */
  const select = (pathOrKey: string): void => {
    const target = diffs.find(item => diffKeyOf(item) === pathOrKey)
      ?? diffs.find(item => item.path === pathOrKey);
    if (target) selectKey(diffKeyOf(target));
  };

  /** 树状模式下创建单个文件树行 */
  const treeRenderOptions = (): Parameters<typeof createFileTreeRow>[1] => ({
    selectedKey,
    collapsedDirs,
    onToggleDir: (dirPath) => {
      activeItem = { id: `dir:${dirPath}`, kind: 'dir', dirPath, depth: 0 };
      if (collapsedDirs.has(dirPath)) collapsedDirs.delete(dirPath);
      else collapsedDirs.add(dirPath);
      renderList();
    },
    onSelectFile: (diff) => {
      const key = diffKeyOf(diff);
      activeItem = { id: `file:${key}`, kind: 'file', key, depth: 0 };
      selectKey(key);
    },
    onContextMenuFile: (event, diff) => {
      event.preventDefault();
      options.onFileContextMenu?.(event, diff, () => selectKey(diffKeyOf(diff)));
    },
    fileClass: 'gm-file-diff-tree-row',
  });

  /** 创建扁平模式文件行 */
  const createFlatRow = (diff: FileDiff): HTMLElement => {
    const key = diffKeyOf(diff);
    return createFileDiffRow(diff, {
      selected: key === selectedKey,
      key,
      onClick: (event) => {
        event.stopPropagation();
        activeItem = { id: `file:${key}`, kind: 'file', key, depth: 0 };
        selectKey(key);
      },
      onContextMenu: (event) => {
        event.preventDefault();
        event.stopPropagation();
        options.onFileContextMenu?.(event, diff, () => {
          activeItem = { id: `file:${key}`, kind: 'file', key, depth: 0 };
          selectKey(key);
        });
      },
    });
  };

  /** 重新计算虚拟窗口并只渲染可视区域行 */
  const renderVirtualWindow = (): void => {
    if (!listEl || !virtualMode || !virtualRowsHost) return;
    virtualScrollTimer = null;
    const total = currentItems.length;
    const viewport = listEl.clientHeight || VIRTUAL_ROW_HEIGHT * 20;
    const first = Math.max(0, Math.floor(listEl.scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
    const visibleCount = Math.ceil(viewport / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2;
    const last = Math.min(total, first + visibleCount);
    virtualRowsHost.innerHTML = '';
    if (virtualTopSpacer) virtualTopSpacer.style.height = `${first * VIRTUAL_ROW_HEIGHT}px`;
    if (virtualBottomSpacer) virtualBottomSpacer.style.height = `${Math.max(0, total - last) * VIRTUAL_ROW_HEIGHT}px`;
    const treeMode = effectiveFileListViewMode(
      getState().diffViewMode,
      currentVisibleDiffs.map(diff => diff.path),
    ) === 'tree';
    for (let i = first; i < last; i += 1) {
      if (treeMode) {
        const rowData = currentTreeRows[i];
        if (rowData) virtualRowsHost.appendChild(createFileTreeRow(rowData, treeRenderOptions()));
      } else {
        const diff = currentVisibleDiffs[i];
        if (diff) virtualRowsHost.appendChild(createFlatRow(diff));
      }
    }
    keyboard?.sync();
  };

  const renderList = (): void => {
    if (virtualScrollTimer !== null) {
      window.clearTimeout(virtualScrollTimer);
      virtualScrollTimer = null;
    }
    const visible = visibleDiffs();
    updateFileNav(visible);
    currentVisibleDiffs = visible;
    const treeMode = effectiveFileListViewMode(
      getState().diffViewMode,
      visible.map(diff => diff.path),
    ) === 'tree';
    currentTreeRows = buildCurrentRows(visible);
    currentItems = treeMode
      ? currentTreeRows.map(itemFromTreeRow)
      : visible.map(diff => ({ id: `file:${diffKeyOf(diff)}`, kind: 'file', key: diffKeyOf(diff), depth: 0 }));
    listEl.setAttribute('role', treeMode ? 'tree' : 'listbox');
    listEl.setAttribute('aria-label', t('file.changedFiles'));
    sideFilterEl.hidden = !hasWorkspaceSides();
    sideFilterEl.value = sideFilter;
    listEl.innerHTML = '';
    virtualMode = false;
    virtualRowsHost = null;
    virtualTopSpacer = null;
    virtualBottomSpacer = null;

    if (currentItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gm-file-diff-empty';
      if (diffs.length === 0) {
        empty.textContent = t('file.noChanges');
      } else {
        const message = document.createElement('span');
        message.textContent = t('search.noMatch');
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'gm-workspace-filter-clear';
        clear.textContent = t('filter.clear');
        clear.addEventListener('click', () => {
          query = '';
          sideFilter = 'all';
          filterEl.value = '';
          sideFilterEl.value = 'all';
          renderList();
          filterEl.focus({ preventScroll: true });
        });
        empty.append(message, clear);
      }
      listEl.appendChild(empty);
      keyboard?.sync();
      return;
    }

    if (currentItems.length > VIRTUAL_THRESHOLD) {
      virtualMode = true;
      listEl.classList.add('gm-filediff-window-list--virtual');
      virtualTopSpacer = document.createElement('div');
      virtualTopSpacer.className = 'gm-file-diff-virtual-spacer';
      virtualRowsHost = document.createElement('div');
      virtualRowsHost.className = 'gm-file-diff-virtual-rows';
      virtualBottomSpacer = document.createElement('div');
      virtualBottomSpacer.className = 'gm-file-diff-virtual-spacer';
      listEl.append(virtualTopSpacer, virtualRowsHost, virtualBottomSpacer);
      renderVirtualWindow();
    } else if (treeMode) {
      listEl.classList.remove('gm-filediff-window-list--virtual');
      listEl.appendChild(renderFileTree(visible, treeRenderOptions()));
    } else {
      listEl.classList.remove('gm-filediff-window-list--virtual');
      for (const diff of visible) listEl.appendChild(createFlatRow(diff));
    }
    updateSelectionClasses();
    updateViewButtons();
    keyboard?.sync();
    // 初次渲染/过滤后确保当前选中文件在窗口内可见
    scrollActiveIntoView();
  };

  const updateViewButtons = (): void => {
    const viewMode = effectiveFileListViewMode(
      getState().diffViewMode,
      visibleDiffs().map(diff => diff.path),
    );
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
  fileNav = createDiffFileNav({
    onPrev: () => navigateFile(-1),
    onNext: () => navigateFile(1),
  });

  const onNavFile = (event: Event): void => {
    if (closed) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta !== 0) navigateFile(delta > 0 ? 1 : -1);
  };
  window.addEventListener(NAV_DIFF_FILE_EVENT, onNavFile);

  /**
   * 按可见文件顺序循环查找下一个有更改块的文件
   * 懒加载文件等待加载完成后再落到第一处/最后一处；加载期间用户切换文件则放弃本次遍历
   */
  const travelChanges = async (step: 1 | -1, seq: number, visible: FileDiff[]): Promise<void> => {
    const total = visible.length;
    const startIndex = selectedKey ? visible.findIndex(item => diffKeyOf(item) === selectedKey) : -1;
    for (let offset = 1; offset <= total; offset += 1) {
      if (closed || seq !== changeTravelSeq) return;
      const index = step > 0
        ? (startIndex < 0 ? offset - 1 : (startIndex + offset) % total)
        : (startIndex < 0 ? total - offset : ((startIndex - offset) % total + total) % total);
      const candidate = visible[index];
      if (!candidate) continue;
      const key = diffKeyOf(candidate);
      selectKey(key);
      const load = selectedLoadPromise;
      await load;
      if (closed || seq !== changeTravelSeq) return;
      if (selectedKey !== key) return;
      // 绕回当前文件时 selectKey 可能不重绘，这里显式重置选中项后落到首/末处
      changeNav?.refresh(true);
      if (changeNav?.navigate(step) === 'moved') return;
    }
  };

  /**
   * 文件内上一处/下一处更改
   * 到达当前文件首/尾（或当前文件没有可跳转的更改块）时，切到相邻文件并落到其首/末处。
   */
  const navigateChange = (delta: number): boolean => {
    if (closed || delta === 0) return false;
    const step: 1 | -1 = delta > 0 ? 1 : -1;
    changeTravelSeq += 1;
    const seq = changeTravelSeq;
    const result = changeNav?.navigate(step);
    if (result === 'moved') return true;
    // 正在加载当前文件：先消费按键，等加载完成后再继续，避免误判成没有更改
    if (options.loadDiff && loadingDiff) return true;
    const visible = visibleDiffs();
    if (visible.length === 0) return false;
    void travelChanges(step, seq, visible);
    return true;
  };

  const onNavChange = (event: Event): void => {
    if (closed) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta === 0) return;
    // 只有确实发生跳转才拦截浏览器默认行为
    if (navigateChange(delta)) event.preventDefault();
  };
  window.addEventListener(NAV_DIFF_CHANGE_EVENT, onNavChange);

  overlay.querySelector('[data-action="search-diff"]')?.addEventListener('click', () => search?.open());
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
  // 差异内容区右键同样打开当前文件的菜单（与左侧列表、内联预览一致）
  overlay.querySelector<HTMLElement>('.gm-filediff-window-preview')?.addEventListener('contextmenu', (event) => {
    if (closed || !options.onFileContextMenu) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a')) return;
    const diff = displayDiff() ?? currentDiff();
    if (!diff) return;
    event.preventDefault();
    options.onFileContextMenu(event, diff, () => selectKey(diffKeyOf(diff)));
  });

  // 显示选项图标菜单：并排/统一、自动换行、忽略空白（与内联预览一致）
  const viewOptions = createDiffOptionsControl({
    getState: () => ({
      layout: windowLayout,
      wrapLines: getState().diffWrapLines,
      ignoreWhitespace: getState().diffIgnoreWhitespace,
      fullContext: getState().diffFullContext,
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
    onFullContextChange: (next) => {
      setState(st => { st.diffFullContext = next; });
    },
  });
  optionsControl = viewOptions;
  symbolControl = createDiffSymbolControl({
    getPath: () => currentDiff()?.path ?? null,
    getLines: () => displayDiff()?.lines ?? [],
    getContent: () => contentEl,
  });
  changeNav = createDiffChangeNav({
    getContent: () => contentEl,
    onStep: (delta) => { navigateChange(delta); },
  });
  const actionsHost = overlay.querySelector('[data-role="preview-actions"]');
  if (actionsHost) {
    actionsHost.prepend(changeNav.element);
    const searchBtn = actionsHost.querySelector('[data-action="search-diff"]');
    if (searchBtn && fileNav) actionsHost.insertBefore(fileNav.element, searchBtn);
    actionsHost.append(symbolControl.element, viewOptions.element);
  }

  /** 差异列表刷新后同步统计、列表与预览 */
  const applyDiffs = (next: FileDiff[]): void => {
    const previousDiff = currentDiff();
    const previousKey = selectedKey;
    diffs = next;
    if (!selectedKey || !diffs.some(item => diffKeyOf(item) === selectedKey)) {
      // 优先沿用同路径（如暂存动作把文件从一侧移到另一侧），再退回首个文件
      const replacement = previousDiff ? diffs.find(item => item.path === previousDiff.path) : null;
      const target = replacement ?? diffs[0] ?? null;
      selectedKey = target ? diffKeyOf(target) : null;
    }
    const keyChanged = selectedKey !== previousKey;
    if (activeItem) {
      const stillExists = currentItems.some(item => item.id === activeItem!.id);
      if (!stillExists) activeItem = null;
    }
    updateWindowStats();
    renderList();
    updateSelectionClasses();
    if (keyChanged) {
      loadedDiff = null;
      diffError = false;
      resetFullDiff();
      selectedLoadPromise = loadSelectedDiff();
      if (!options.loadDiff && options.loadFullContext && getState().diffFullContext) {
        void loadFullSelectedDiff();
      }
    } else {
      renderPreview();
      if (!options.loadDiff && options.loadFullContext && getState().diffFullContext && fullDiff?.key !== selectedKey) {
        void loadFullSelectedDiff();
      }
    }
  };

  // 全局显示状态变化：换行/列表视图/工作区同步，差异列表 / 忽略空白按数据源同步
  const unsubscribeState = subscribeFields(['diffWrapLines', 'diffs', 'diffIgnoreWhitespace', 'diffFullContext', 'diffViewMode', 'workspace'], (changed) => {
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
        selectedLoadPromise = loadSelectedDiff();
      } else {
        if (options.loadFullContext) {
          resetFullDiff();
          if (getState().diffFullContext) void loadFullSelectedDiff();
        }
        if (!options.getDiffs && options.reloadDiffs) {
          const seq = ++reloadSeq;
          options.reloadDiffs(getState().diffIgnoreWhitespace).then((next) => {
            if (closed || seq !== reloadSeq) return;
            applyDiffs(next);
          }).catch((error) => {
            console.error(JSON.stringify({ prefix: '[file-diff-window]', event: 'reload_failed', error: String(error) }));
          });
        }
      }
    }
    if (changed.includes('diffFullContext')) {
      if (options.loadDiff) {
        selectedLoadPromise = loadSelectedDiff();
      } else if (options.loadFullContext) {
        resetFullDiff();
        if (getState().diffFullContext) {
          void loadFullSelectedDiff();
        } else {
          renderPreview();
          search?.refresh(false);
        }
      }
    }
  });

  filterEl.addEventListener('input', () => {
    query = filterEl.value;
    renderList();
    updateSelectionClasses();
  });
  sideFilterEl.addEventListener('change', () => {
    const value = sideFilterEl.value;
    sideFilter = value === 'unstaged' || value === 'staged' || value === 'untracked' ? value : 'all';
    renderList();
    updateSelectionClasses();
  });

  // 左侧列表虚拟滚动：节流后重绘窗口
  listEl.addEventListener('scroll', () => {
    if (!virtualMode || virtualScrollTimer !== null) return;
    virtualScrollTimer = window.setTimeout(() => {
      if (!closed) renderVirtualWindow();
    }, 0);
  });

  // 统一键盘控制器：树状/扁平、内联/大窗口行为一致
  keyboard = createFileListKeyboard({
    list: listEl,
    getItems: () => currentItems,
    getActive: () => getActiveItem(),
    setActive: (item) => { activeItem = item; },
    onSelectFile: (item) => {
      if (item.key !== undefined) selectKey(item.key);
    },
    onToggleDir: (item) => {
      if (item.dirPath === undefined) return;
      activeItem = item;
      if (collapsedDirs.has(item.dirPath)) collapsedDirs.delete(item.dirPath);
      else collapsedDirs.add(item.dirPath);
      renderList();
    },
    onContextMenu: (event, item) => {
      if (item.key === undefined) return;
      const diff = diffs.find(entry => diffKeyOf(entry) === item.key);
      if (diff) options.onFileContextMenu?.(event, diff, () => selectKey(item.key!));
    },
    getRowElement: rowElementOf,
    onActiveChange: () => scrollActiveIntoView(),
  });
  listEl.addEventListener('keydown', (event) => keyboard?.onKeydown(event));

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
  dialogShell = setupDialogShell(overlay, { onEscape: close });
  /** 窗口内 Ctrl/Cmd+F 打开差异查找，阻止全局筛选焦点抢占 */
  overlay.addEventListener('keydown', (event) => {
    if (closed) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.key.toLowerCase() !== 'f') return;
    event.preventDefault();
    event.stopPropagation();
    search?.open();
  });
  contentEl.addEventListener('pointerdown', (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a')) return;
    contentEl.focus({ preventScroll: true });
  });
  renderList();
  selectedLoadPromise = loadSelectedDiff();
  if (!options.loadDiff && options.loadFullContext && getState().diffFullContext) {
    void loadFullSelectedDiff();
  }
  updateViewButtons();
  listEl.focus({ preventScroll: true });

  return { close, select };
}
