/**
 * 工作区单侧文件列表（未暂存 / 已暂存）
 *
 * 复用 `buildFileTree` 的目录树构建，但行渲染独立实现：
 * - 未跟踪文件没有行数统计，不能显示 `+0 -0`
 * - 行内需要「暂存/取消暂存」按钮与「另一侧也有改动」提示
 * - 支持树状 / 平铺列表两种展示方式（默认树状）
 * - 支持按路径/状态筛选、大量行窗口化渲染与局部选中态更新
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import type { FileDiff, WorkspaceFileEntry, WorkspaceSection } from '../state';
import { buildFileTree, compactDir, type FileTreeDir, type FileTreeNode } from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { treeCaret } from './tree-caret';

/** 工作区树行距列表边缘的起始缩进与每层增量（与分支面板 16px/层一致） */
const TREE_BASE_INDENT = 10;
const TREE_INDENT_STEP = 16;
/** 超过该可见行数启用窗口化渲染，避免数千文件一次性创建 DOM */
const VIRTUAL_THRESHOLD = 200;
/** 虚拟窗口上下各多渲染的行数 */
const VIRTUAL_OVERSCAN = 8;
/** 窗口化渲染的固定行高（与 styles.css 的 --gm-workspace-virtual-row-h 保持一致） */
const VIRTUAL_ROW_HEIGHT = 32;
/** 列表超过该数量才常驻显示筛选框，小列表保持紧凑 */
const FILTER_VISIBLE_THRESHOLD = 12;

/** 空多选集合（避免每次 update 创建新 Set 造成无谓重绘） */
const EMPTY_PATHS: ReadonlySet<string> = new Set<string>();

/** 工作区文件列表展示方式 */
export type WorkspaceFileListMode = 'tree' | 'flat';

/** 行点击携带的修饰键（Ctrl/Cmd/Shift 多选） */
export interface WorkspaceFileListSelectionModifiers {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

/** 列表选项 */
export interface WorkspaceFileListOptions {
  section: WorkspaceSection;
  entries: WorkspaceFileEntry[];
  selectedPath: string | null;
  busy: boolean;
  /** 树状（默认）或平铺列表 */
  viewMode?: WorkspaceFileListMode;
  /** 空列表时显示的文案：undefined 用默认的「工作区是干净的」，null 表示不显示（如仅一侧为空） */
  emptyMessage?: string | null;
  /** 另一侧列表里也存在的路径（用于 MM 提示） */
  otherSidePaths: Set<string>;
  /** 多选中的路径集合（Ctrl/Cmd/Shift 多选批量操作） */
  multiSelectedPaths?: ReadonlySet<string>;
  /** 分区标题折叠状态（受控；不传则不显示折叠入口） */
  collapsed?: boolean;
  /** 分区折叠状态变化（由父级持有状态并回传 collapsed） */
  onCollapsedChange?: (collapsed: boolean) => void;
  onSelect: (path: string, modifiers?: WorkspaceFileListSelectionModifiers) => void;
  onAction: (path: string) => void;
  onAll: () => void;
  onContextMenu: (event: MouseEvent, path: string) => void;
  /** 切换展示方式（由父级同步到其他列表） */
  onViewModeChange?: (mode: WorkspaceFileListMode) => void;
  /** 丢弃文件改动（未暂存侧行内按钮 / Delete 快捷键；确认由父级负责） */
  onDiscard?: (path: string) => void;
}

/** 列表句柄 */
export interface WorkspaceFileListHandle {
  update: (next: Partial<WorkspaceFileListOptions>) => void;
  /** 聚焦文件筛选框；小列表也临时显示筛选行，保证 Ctrl/Cmd+F 永远有落点 */
  focusFilter: () => void;
  dispose: () => void;
}

/** 扁平化后的可见行（目录 + 文件，顺序即树/列表显示顺序） */
type FlatRow =
  | {
      kind: 'dir';
      node: FileTreeDir;
      tail: FileTreeDir;
      label: string;
      depth: number;
      collapsed: boolean;
    }
  | {
      kind: 'file';
      diff: FileDiff;
      name: string;
      depth: number;
    };

let listInstanceSeq = 0;

/**
 * 把工作区条目映射成文件树需要的 FileDiff 形状
 * @param entry 工作区条目
 * @returns 仅用于渲染状态与统计的最小差异对象
 */
function toDiffLike(entry: WorkspaceFileEntry): FileDiff {
  return {
    path: entry.path,
    oldPath: entry.oldPath,
    status: entry.status as FileDiff['status'],
    additions: entry.additions ?? 0,
    deletions: entry.deletions ?? 0,
    lines: [],
  };
}

/**
 * 创建工作区文件列表
 * @param container 挂载容器
 * @param initial 初始选项
 * @returns 句柄
 */
export function createWorkspaceFileList(
  container: HTMLElement,
  initial: WorkspaceFileListOptions,
): WorkspaceFileListHandle {
  let options = { ...initial };
  let disposed = false;
  const collapsedDirs = new Set<string>();
  const instanceId = `gm-ws-${initial.section}-${(listInstanceSeq += 1)}`;
  const listId = `${instanceId}-list`;
  let listElement: HTMLElement | null = null;
  let rowHost: HTMLElement | null = null;
  let topSpacer: HTMLElement | null = null;
  let bottomSpacer: HTMLElement | null = null;
  let entryByPath = new Map<string, WorkspaceFileEntry>();
  /** 本次渲染中路径 → option 元素 id（供 listbox 的 aria-activedescendant 使用） */
  let rowIdByPath = new Map<string, string>();
  /** option 元素 id 序号（每次渲染重置，保证唯一且可预测） */
  let rowSeq = 0;
  /** 当前筛选词（仅影响列表，不进入父级状态） */
  let query = '';
  /** 用户通过快捷键主动聚焦筛选时，小列表也显示筛选行 */
  let forceFilterVisible = false;
  /** 上次渲染的结构指纹（不含选中态）：只有结构变化才重建 DOM */
  let lastStructureKey = '';
  /** 上次渲染的选中态指纹 */
  let lastSelectionKey = '';
  /** 当前可见行（虚拟滚动与键盘导航共用） */
  let flatRows: FlatRow[] = [];
  let virtualMode = false;
  let virtualScrollTimer: number | null = null;
  let resetScrollOnNextRender = false;

  /**
   * 结构指纹（只含影响行/标题结构的字段，不含 selectedPath 与多选集合）
   * 选中态变化走局部 class 更新，避免重建整棵 DOM 与丢失焦点
   */
  const structureKey = (): string => JSON.stringify({
    section: options.section,
    busy: options.busy,
    viewMode: options.viewMode ?? 'tree',
    emptyMessage: options.emptyMessage === undefined ? 'default' : options.emptyMessage,
    collapsed: Boolean(options.collapsed),
    entries: options.entries.map(entry => [
      entry.path,
      entry.oldPath ?? '',
      entry.status,
      entry.additions ?? null,
      entry.deletions ?? null,
      entry.binary ?? false,
    ]),
    other: [...options.otherSidePaths].sort(),
  });

  /** 选中态指纹（当前行 + 多选集合） */
  const selectionKey = (): string => JSON.stringify({
    selected: options.selectedPath ?? null,
    multi: [...(options.multiSelectedPaths ?? EMPTY_PATHS)].sort(),
  });

  const titleKey = (): string => (
    options.section === 'staged' ? 'workspace.staged' : 'workspace.unstaged'
  );

  const actionLabel = (): string => (
    options.section === 'staged' ? t('workspace.unstage') : t('workspace.stage')
  );

  /** 计算条目的状态展示文案（筛选与行渲染共用） */
  const statusTextOf = (entry: WorkspaceFileEntry): string => {
    if (entry.status === 'conflicted') return t('workspace.conflictBadge');
    if (entry.status === 'untracked') return t('workspace.untracked');
    return getStatusLabel(toDiffLike(entry));
  };

  /** 筛选：按路径、旧路径、状态原文/展示文案与状态字母匹配 */
  const matchesQuery = (entry: WorkspaceFileEntry): boolean => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return [
      entry.path,
      entry.oldPath ?? '',
      entry.status,
      statusTextOf(entry),
      getStatusLabel(toDiffLike(entry)),
    ].join('\n').toLowerCase().includes(needle);
  };

  /** 渲染单行文件 */
  const renderRow = (diff: FileDiff, name: string, depth: number): HTMLElement => {
    const entry = entryByPath.get(diff.path);
    const baseLabel = getStatusLabel(diff);
    const statusClass = getStatusClass(baseLabel);
    // 未跟踪/冲突要显示专门文案，普通 A/M 会让人误判
    const statusText = entry ? statusTextOf(entry) : baseLabel;
    const selected = options.selectedPath === diff.path;
    const multiSelected = Boolean(options.multiSelectedPaths?.has(diff.path));
    const hasStats = entry?.additions !== undefined;
    const otherSide = options.otherSidePaths.has(diff.path);
    const title = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
    const label = actionLabel();

    const rowId = `${instanceId}-row-${rowSeq++}`;
    rowIdByPath.set(diff.path, rowId);
    const canDiscard = options.section === 'unstaged'
      && entry?.status !== 'conflicted'
      && typeof options.onDiscard === 'function';
    const discardLabel = t('workspace.discard');

    const row = html`
      <div class="gm-workspace-file gm-file-diff-item${selected ? ' gm-file-diff-item-selected' : ''}${multiSelected && !selected ? ' gm-workspace-file--multi' : ''}"
        id="${rowId}" data-path="${diff.path}" role="option" aria-selected="${selected || multiSelected ? 'true' : 'false'}"
        draggable="true"
        style="padding-left: ${TREE_BASE_INDENT + depth * TREE_INDENT_STEP}px" title="${title}">
        <span class="gm-file-diff-status ${statusClass}">${statusText}</span>
        <span class="gm-file-diff-path">${name}</span>
        ${hasStats
          ? [
              (entry?.additions ?? 0) > 0
                ? html`<span class="gm-file-diff-additions">+${entry?.additions ?? 0}</span>`
                : '',
              (entry?.deletions ?? 0) > 0
                ? html`<span class="gm-file-diff-deletions">-${entry?.deletions ?? 0}</span>`
                : '',
            ]
          : ''}
        ${otherSide ? html`<span class="gm-workspace-both" title="${t('workspace.bothSides')}">•</span>` : ''}
        ${canDiscard
          ? html`<button type="button" class="gm-workspace-file-action gm-workspace-file-discard" data-action="discard"
              tabindex="-1" title="${discardLabel}" aria-label="${discardLabel}"
              ${options.busy ? 'disabled' : ''}>${getIcon('delete')}</button>`
          : ''}
        <button type="button" class="gm-workspace-file-action gm-workspace-file-toggle" data-action="toggle"
          tabindex="-1" title="${label}" aria-label="${label}"
          ${options.busy ? 'disabled' : ''}>${getIcon(options.section === 'staged' ? 'minus' : 'plus')}</button>
        <button type="button" class="gm-row-menu-btn gm-workspace-row-menu-btn" data-action="row-menu"
          title="${t('common.actions')}" aria-label="${t('common.actions')}" tabindex="-1">${getIcon('more')}</button>
      </div>
    `;

    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('button')) return;
      options.onSelect(diff.path, {
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      });
    });
    row.querySelector('[data-action="discard"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onDiscard?.(diff.path);
    });
    row.querySelector('[data-action="toggle"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onAction(diff.path);
    });
    row.querySelector('[data-action="row-menu"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      const button = event.currentTarget as HTMLElement;
      const rect = button.getBoundingClientRect();
      const synthetic = {
        clientX: rect.left,
        clientY: rect.bottom || rect.top,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as unknown as MouseEvent;
      options.onContextMenu(synthetic, diff.path);
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      options.onContextMenu(event, diff.path);
    });
    return row;
  };

  /** 渲染目录行 */
  const renderDirRow = (rowData: Extract<FlatRow, { kind: 'dir' }>): HTMLElement => {
    const { tail, label, depth, collapsed } = rowData;
    const toggleDir = (): void => {
      if (collapsedDirs.has(tail.path)) collapsedDirs.delete(tail.path);
      else collapsedDirs.add(tail.path);
      render();
    };
    const dirRow = html`
      <div class="gm-workspace-dir" data-dir-path="${tail.path}" role="button" tabindex="0"
        aria-expanded="${collapsed ? 'false' : 'true'}" title="${tail.path}"
        style="padding-left: ${TREE_BASE_INDENT + depth * TREE_INDENT_STEP}px">
        ${treeCaret(!collapsed)}
        <span class="gm-group-icon" aria-hidden="true">${getIcon('folder')}</span>
        <span class="gm-workspace-dir-name">${label}</span>
        <span class="gm-workspace-dir-stats" aria-hidden="true">
          ${rowData.tail.additions > 0
            ? html`<span class="gm-file-diff-additions">+${rowData.tail.additions}</span>`
            : ''}
          ${rowData.tail.deletions > 0
            ? html`<span class="gm-file-diff-deletions">-${rowData.tail.deletions}</span>`
            : ''}
        </span>
        <span class="gm-workspace-dir-count">${rowData.tail.fileCount}</span>
      </div>
    `;
    dirRow.addEventListener('click', toggleDir);
    dirRow.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggleDir();
      } else if (event.key === 'ArrowLeft' && !collapsed) {
        event.preventDefault();
        toggleDir();
      } else if (event.key === 'ArrowRight' && collapsed) {
        event.preventDefault();
        toggleDir();
      }
    });
    return dirRow;
  };

  /** 把树节点按当前折叠状态扁平化为可见行 */
  const collectFlatRows = (nodes: FileTreeNode[], depth: number, out: FlatRow[]): void => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        const { tail, label } = compactDir(node);
        const isCollapsed = collapsedDirs.has(tail.path);
        out.push({ kind: 'dir', node, tail, label, depth, collapsed: isCollapsed });
        if (!isCollapsed) collectFlatRows(tail.children, depth + 1, out);
      } else {
        out.push({ kind: 'file', diff: node.diff, name: node.name, depth });
      }
    }
  };

  /** 平铺模式：忽略目录展开状态，列出全部文件并显示完整路径 */
  const collectFlatFileRows = (nodes: FileTreeNode[], out: FlatRow[]): void => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        collectFlatFileRows(node.children, out);
      } else {
        out.push({ kind: 'file', diff: node.diff, name: node.diff.path, depth: 0 });
      }
    }
  };

  /** 该树中所有可折叠目录（合并后的路径），用于“全部折叠” */
  const collectCompactDirPaths = (nodes: FileTreeNode[], out: Set<string>): void => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        const { tail } = compactDir(node);
        out.add(tail.path);
        collectCompactDirPaths(tail.children, out);
      }
    }
  };

  /** 根据 FlatRow 创建 DOM 行 */
  const createFlatRow = (rowData: FlatRow): HTMLElement => {
    if (rowData.kind === 'dir') return renderDirRow(rowData);
    return renderRow(rowData.diff, rowData.name, rowData.depth);
  };

  /** 更新选中态 class 与 aria-activedescendant（不重建 DOM） */
  const applySelectionAttributes = (): void => {
    if (!listElement) return;
    const multi = options.multiSelectedPaths ?? EMPTY_PATHS;
    listElement.querySelectorAll<HTMLElement>('[data-path]').forEach((row) => {
      const path = row.getAttribute('data-path') ?? '';
      const active = options.selectedPath === path;
      const selected = active || multi.has(path);
      row.classList.toggle('gm-file-diff-item-selected', active);
      row.classList.toggle('gm-workspace-file--multi', multi.has(path) && !active);
      row.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
    const activeRow = options.selectedPath
      ? Array.from(listElement.querySelectorAll<HTMLElement>('[data-path]'))
        .find(row => row.getAttribute('data-path') === options.selectedPath) ?? null
      : null;
    if (activeRow) listElement.setAttribute('aria-activedescendant', activeRow.id);
    else listElement.removeAttribute('aria-activedescendant');
  };

  /** 滚动到虚拟列表中的指定行并重建窗口 */
  const scrollVirtualToIndex = (index: number): void => {
    if (!listElement || !virtualMode) return;
    const viewport = listElement.clientHeight || VIRTUAL_ROW_HEIGHT * 20;
    const rowTop = index * VIRTUAL_ROW_HEIGHT;
    const rowBottom = rowTop + VIRTUAL_ROW_HEIGHT;
    if (rowTop < listElement.scrollTop) {
      listElement.scrollTop = rowTop;
    } else if (rowBottom > listElement.scrollTop + viewport) {
      listElement.scrollTop = Math.max(0, rowBottom - viewport);
    }
    renderVirtualWindow();
  };

  /** 重新计算虚拟窗口并只替换可视区行 */
  const renderVirtualWindow = (): void => {
    if (!listElement || !virtualMode || !rowHost) return;
    virtualScrollTimer = null;
    const total = flatRows.length;
    const viewport = listElement.clientHeight || VIRTUAL_ROW_HEIGHT * 20;
    const first = Math.max(0, Math.floor(listElement.scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
    const visibleCount = Math.ceil(viewport / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2;
    const last = Math.min(total, first + visibleCount);
    const focusedDir = document.activeElement instanceof HTMLElement && rowHost.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-dir-path')
      : null;
    rowHost.innerHTML = '';
    if (topSpacer) topSpacer.style.height = `${first * VIRTUAL_ROW_HEIGHT}px`;
    if (bottomSpacer) bottomSpacer.style.height = `${Math.max(0, total - last) * VIRTUAL_ROW_HEIGHT}px`;
    rowSeq = 0;
    rowIdByPath = new Map();
    for (let i = first; i < last; i += 1) {
      rowHost.appendChild(createFlatRow(flatRows[i]!));
    }
    applySelectionAttributes();
    if (focusedDir) {
      Array.from(rowHost.querySelectorAll<HTMLElement>('[data-dir-path]'))
        .find(row => row.getAttribute('data-dir-path') === focusedDir)
        ?.focus({ preventScroll: true });
    }
  };

  /** 选择指定路径后确保其行可见并更新 aria-activedescendant */
  const revealSelectedRow = (): void => {
    if (!listElement || !options.selectedPath) return;
    let row = Array.from(listElement.querySelectorAll<HTMLElement>('[data-path]'))
      .find(item => item.getAttribute('data-path') === options.selectedPath);
    if (!row && virtualMode) {
      const index = flatRows.findIndex(item => item.kind === 'file' && item.diff.path === options.selectedPath);
      if (index >= 0) {
        scrollVirtualToIndex(index);
        row = Array.from(listElement.querySelectorAll<HTMLElement>('[data-path]'))
          .find(item => item.getAttribute('data-path') === options.selectedPath);
      }
    }
    applySelectionAttributes();
    row?.scrollIntoView?.({ block: 'nearest' });
  };

  /** 渲染筛选与目录展开/折叠操作行 */
  const renderFilterRow = (allNodes: FileTreeNode[], shownCount: number): HTMLElement | null => {
    const show = options.entries.length >= FILTER_VISIBLE_THRESHOLD
      || query.trim() !== ''
      || forceFilterVisible;
    if (!show) return null;
    const hasDirs = allNodes.some(node => node.kind === 'dir');
    const filterRow = html`
      <div class="gm-workspace-filter-row">
        <input type="search" class="gm-workspace-filter" data-role="filter"
          placeholder="${t('workspace.filterPlaceholder')}" aria-label="${t('workspace.filterPlaceholder')}"
          value="${query}" />
        ${query.trim() !== ''
          ? html`<button type="button" class="gm-workspace-filter-clear" data-action="clear-filter"
              title="${t('filter.clear')}" aria-label="${t('filter.clear')}">${t('filter.clear')}</button>`
          : ''}
        ${hasDirs && (options.viewMode ?? 'tree') === 'tree'
          ? html`
            <span class="gm-workspace-dir-controls">
              <button type="button" class="gm-workspace-dir-control" data-action="expand-all-dirs"
                title="${t('sidebar.expandAll')}" aria-label="${t('sidebar.expandAll')}">${getIcon('expandAll')}</button>
              <button type="button" class="gm-workspace-dir-control" data-action="collapse-all-dirs"
                title="${t('sidebar.collapseAll')}" aria-label="${t('sidebar.collapseAll')}">${getIcon('collapseAll')}</button>
            </span>`
          : ''}
      </div>
    `;
    const input = filterRow.querySelector<HTMLInputElement>('[data-role="filter"]');
    input?.addEventListener('input', () => {
      if (!input) return;
      query = input.value;
      resetScrollOnNextRender = true;
      render();
    });
    filterRow.querySelector('[data-action="clear-filter"]')?.addEventListener('click', () => {
      query = '';
      resetScrollOnNextRender = true;
      render();
      const nextInput = container.querySelector<HTMLInputElement>('[data-role="filter"]');
      if (nextInput) nextInput.focus({ preventScroll: true });
      else listElement?.focus({ preventScroll: true });
    });
    filterRow.querySelector('[data-action="expand-all-dirs"]')?.addEventListener('click', () => {
      collapsedDirs.clear();
      resetScrollOnNextRender = true;
      render();
    });
    filterRow.querySelector('[data-action="collapse-all-dirs"]')?.addEventListener('click', () => {
      const allDirs = new Set<string>();
      collectCompactDirPaths(allNodes, allDirs);
      for (const path of allDirs) collapsedDirs.add(path);
      resetScrollOnNextRender = true;
      render();
    });
    void shownCount;
    return filterRow;
  };

  /** 渲染整块（标题 + 筛选 + 列表） */
  const render = (): void => {
    if (disposed) return;
    if (virtualScrollTimer !== null) {
      window.clearTimeout(virtualScrollTimer);
      virtualScrollTimer = null;
    }
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const hadFocus = activeElement !== null && container.contains(activeElement);
    const focusedFilter = hadFocus && activeElement instanceof HTMLInputElement
      && activeElement.getAttribute('data-role') === 'filter'
      ? activeElement
      : null;
    const filterSelectionStart = focusedFilter?.selectionStart ?? null;
    const filterSelectionEnd = focusedFilter?.selectionEnd ?? null;
    const focusedDirPath = hadFocus ? activeElement?.getAttribute('data-dir-path') ?? null : null;
    const focusedView = activeElement?.getAttribute('data-view') ?? null;
    const currentView: WorkspaceFileListMode = options.viewMode ?? 'tree';
    const collapsed = Boolean(options.collapsed && options.onCollapsedChange);
    // 重建列表前记住滚动位置，选中/暂存/折叠/轮询更新后不跳回顶部
    const previousScrollTop = resetScrollOnNextRender ? 0 : listElement?.scrollTop ?? 0;
    const previousScrollLeft = resetScrollOnNextRender ? 0 : listElement?.scrollLeft ?? 0;
    resetScrollOnNextRender = false;
    container.innerHTML = '';
    entryByPath = new Map(options.entries.map(entry => [entry.path, entry]));
    rowIdByPath = new Map();
    rowSeq = 0;
    rowHost = null;
    topSpacer = null;
    bottomSpacer = null;
    listElement = null;
    virtualMode = false;
    flatRows = [];

    const filteredEntries = options.entries.filter(matchesQuery);
    const shownCount = filteredEntries.length;
    const totalCount = options.entries.length;
    const countText = query.trim() !== '' && shownCount !== totalCount
      ? `${shownCount}/${totalCount}`
      : String(totalCount);

    const header = html`
      <div class="gm-workspace-section-header">
        <span class="gm-workspace-section-title">
          ${options.onCollapsedChange
            ? html`<button type="button" class="gm-workspace-section-toggle" data-action="toggle-section"
                aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="${listId}"
                title="${t(titleKey())}" aria-label="${t(titleKey())}">${treeCaret(!collapsed)}</button>`
            : ''}
          <span>${t(titleKey())}</span>
          <span class="gm-workspace-section-count">${countText}</span>
        </span>
        ${totalCount > 0 ? html`
          <span class="gm-workspace-viewgroup" role="group" aria-label="${t('settings.groupView')}">
            <button type="button" class="gm-file-diff-viewbtn" data-view="tree"
              aria-pressed="${currentView === 'tree' ? 'true' : 'false'}"
              title="${t('file.treeView')}">${t('file.treeView')}</button>
            <button type="button" class="gm-file-diff-viewbtn" data-view="flat"
              aria-pressed="${currentView === 'flat' ? 'true' : 'false'}"
              title="${t('file.flatView')}">${t('file.flatView')}</button>
          </span>
        ` : ''}
        <button type="button" class="gm-workspace-all" data-action="all"
          ${options.busy || totalCount === 0 ? 'disabled' : ''}>
          ${t(options.section === 'staged' ? 'workspace.unstageAll' : 'workspace.stageAll')}
        </button>
      </div>
    `;
    header.querySelector('[data-action="all"]')?.addEventListener('click', () => options.onAll());
    header.querySelector('[data-action="toggle-section"]')?.addEventListener('click', () => {
      options.onCollapsedChange?.(!collapsed);
    });
    header.querySelectorAll<HTMLButtonElement>('.gm-file-diff-viewbtn[data-view]').forEach((button) => {
      button.addEventListener('click', () => {
        const next: WorkspaceFileListMode = button.getAttribute('data-view') === 'flat' ? 'flat' : 'tree';
        if (next === currentView) return;
        options.onViewModeChange?.(next);
      });
    });
    container.appendChild(header);
    if (collapsed) {
      lastSelectionKey = selectionKey();
      return;
    }

    const tree = totalCount > 0 ? buildFileTree(filteredEntries.map(toDiffLike)) : [];
    const filterRow = renderFilterRow(tree, shownCount);
    if (filterRow) container.appendChild(filterRow);

    listElement = html`
      <div class="gm-workspace-section-list" id="${listId}" role="listbox" aria-multiselectable="true"
        tabindex="0" aria-label="${t(titleKey())}"></div>
    `;

    if (totalCount === 0) {
      if (options.emptyMessage !== null) {
        const empty = document.createElement('div');
        empty.className = 'gm-workspace-empty';
        empty.textContent = options.emptyMessage ?? t('workspace.cleanBody');
        listElement.appendChild(empty);
      }
    } else if (filteredEntries.length === 0) {
      const noMatch = html`
        <div class="gm-workspace-empty gm-workspace-empty--nomatch" role="status">
          <span>${t('workspace.filterNoMatch')}</span>
          <button type="button" class="gm-workspace-filter-clear" data-action="clear-filter">
            ${t('filter.clear')}
          </button>
        </div>
      `;
      noMatch.querySelector('[data-action="clear-filter"]')?.addEventListener('click', () => {
        query = '';
        resetScrollOnNextRender = true;
        render();
        const nextInput = container.querySelector<HTMLInputElement>('[data-role="filter"]');
        if (nextInput) nextInput.focus({ preventScroll: true });
        else listElement?.focus({ preventScroll: true });
      });
      listElement.appendChild(noMatch);
    } else {
      if (currentView === 'flat') collectFlatFileRows(tree, flatRows);
      else collectFlatRows(tree, 0, flatRows);
      virtualMode = flatRows.length > VIRTUAL_THRESHOLD;
      if (virtualMode) {
        listElement.classList.add('gm-workspace-section-list--virtual');
        topSpacer = document.createElement('div');
        topSpacer.className = 'gm-workspace-virtual-spacer';
        rowHost = document.createElement('div');
        rowHost.className = 'gm-workspace-virtual-rows';
        bottomSpacer = document.createElement('div');
        bottomSpacer.className = 'gm-workspace-virtual-spacer';
        listElement.append(topSpacer, rowHost, bottomSpacer);
        listElement.addEventListener('scroll', () => {
          if (!virtualMode || virtualScrollTimer !== null) return;
          virtualScrollTimer = window.setTimeout(() => {
            if (!disposed) renderVirtualWindow();
          }, 0);
        });
        renderVirtualWindow();
      } else {
        for (const rowData of flatRows) listElement.appendChild(createFlatRow(rowData));
      }
    }

    const visibleFilePaths = (): string[] => flatRows
      .filter((row): row is Extract<FlatRow, { kind: 'file' }> => row.kind === 'file')
      .map(row => row.diff.path);

    const selectPath = (path: string): void => {
      options.onSelect(path);
    };
    const selectedOrDefaultPath = (paths: string[]): string | null => {
      if (options.selectedPath && paths.includes(options.selectedPath)) return options.selectedPath;
      return paths[0] ?? null;
    };

    listElement.addEventListener('keydown', (event) => {
      const rows = visibleFilePaths();
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        if (!options.selectedPath) return;
        let row = Array.from(listElement?.querySelectorAll<HTMLElement>('[data-path]') ?? [])
          .find(el => el.getAttribute('data-path') === options.selectedPath);
        if (!row && virtualMode) {
          revealSelectedRow();
          row = Array.from(listElement?.querySelectorAll<HTMLElement>('[data-path]') ?? [])
            .find(el => el.getAttribute('data-path') === options.selectedPath);
        }
        if (!row) return;
        event.preventDefault();
        const rect = row.getBoundingClientRect();
        const synthetic = {
          clientX: rect.left + 12,
          clientY: rect.bottom || rect.top,
          preventDefault: () => {},
          stopPropagation: () => {},
        } as unknown as MouseEvent;
        options.onContextMenu(synthetic, options.selectedPath);
        return;
      }
      const target = event.target as HTMLElement | null;
      const fromButton = Boolean(target?.closest('button'));
      const navKeys = ['ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (navKeys.includes(event.key) && !fromButton) {
        if (rows.length === 0) return;
        event.preventDefault();
        const current = options.selectedPath ? rows.indexOf(options.selectedPath) : -1;
        let next: number;
        if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = rows.length - 1;
        else if (event.key === 'ArrowUp') next = current <= 0 ? 0 : current - 1;
        else next = current < 0 ? 0 : Math.min(rows.length - 1, current + 1);
        const path = rows[next];
        if (path) selectPath(path);
        return;
      }
      if (fromButton) return;
      if (rows.length === 0) return;
      if (event.key === ' ' || event.key === 'Spacebar') {
        // Space 切换当前行的暂存/取消暂存；Ctrl/Cmd+Space 切换多选
        const path = selectedOrDefaultPath(rows);
        if (!path || options.busy) return;
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) {
          options.onSelect(path, { ctrlKey: event.ctrlKey, metaKey: event.metaKey });
        } else {
          options.onAction(path);
        }
        return;
      }
      if (event.key === 'Enter') {
        const path = selectedOrDefaultPath(rows);
        if (!path) return;
        event.preventDefault();
        selectPath(path);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (options.section !== 'unstaged' || options.busy || !options.onDiscard) return;
        const path = selectedOrDefaultPath(rows);
        const entry = path ? entryByPath.get(path) : null;
        if (!path || entry?.status === 'conflicted') return;
        event.preventDefault();
        options.onDiscard(path);
      }
    });

    container.appendChild(listElement);
    listElement.scrollTop = previousScrollTop;
    listElement.scrollLeft = previousScrollLeft;
    applySelectionAttributes();
    if (focusedFilter) {
      const nextFilter = container.querySelector<HTMLInputElement>('[data-role="filter"]');
      if (nextFilter) {
        nextFilter.focus({ preventScroll: true });
        if (filterSelectionStart !== null && filterSelectionEnd !== null) {
          try {
            nextFilter.setSelectionRange(filterSelectionStart, filterSelectionEnd);
          } catch {
            // 某些输入类型不支持 setSelectionRange，忽略即可
          }
        }
      } else {
        listElement.focus({ preventScroll: true });
      }
    } else if (focusedView) {
      container
        .querySelector<HTMLElement>(`.gm-file-diff-viewbtn[data-view="${focusedView}"]`)
        ?.focus({ preventScroll: true });
    } else if (hadFocus) {
      const restoredDir = focusedDirPath
        ? Array.from(listElement.querySelectorAll<HTMLElement>('[data-dir-path]'))
          .find(el => el.getAttribute('data-dir-path') === focusedDirPath)
        : null;
      (restoredDir ?? listElement).focus({ preventScroll: true });
    }
  };

  render();
  lastStructureKey = structureKey();
  lastSelectionKey = selectionKey();

  return {
    update: (next: Partial<WorkspaceFileListOptions>) => {
      options = { ...options, ...next };
      const nextStructure = structureKey();
      const nextSelection = selectionKey();
      if (nextStructure !== lastStructureKey) {
        lastStructureKey = nextStructure;
        lastSelectionKey = nextSelection;
        render();
        return;
      }
      if (nextSelection !== lastSelectionKey) {
        lastSelectionKey = nextSelection;
        revealSelectedRow();
      }
    },
    focusFilter: () => {
      const focus = (): boolean => {
        const input = container.querySelector<HTMLInputElement>('[data-role="filter"]');
        if (!input) return false;
        input.focus({ preventScroll: true });
        input.select();
        return true;
      };
      if (focus()) return;
      forceFilterVisible = true;
      resetScrollOnNextRender = true;
      render();
      focus();
    },
    dispose: () => {
      disposed = true;
      if (virtualScrollTimer !== null) {
        window.clearTimeout(virtualScrollTimer);
        virtualScrollTimer = null;
      }
      container.innerHTML = '';
    },
  };
}
