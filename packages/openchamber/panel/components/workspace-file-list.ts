/**
 * 工作区单侧文件列表（未暂存 / 已暂存）
 *
 * 复用 `buildFileTree` 的目录树构建，但行渲染独立实现：
 * - 未跟踪文件没有行数统计，不能显示 `+0 -0`
 * - 行内需要「暂存/取消暂存」按钮与「另一侧也有改动」提示
 * - 支持树状 / 平铺列表两种展示方式（默认树状）
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import type { FileDiff, WorkspaceFileEntry, WorkspaceSection } from '../state';
import { buildFileTree, type FileTreeNode, type FileTreeDir } from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { treeCaret } from './tree-caret';

/** 工作区树行距列表边缘的起始缩进与每层增量（与分支面板 16px/层一致） */
const TREE_BASE_INDENT = 10;
const TREE_INDENT_STEP = 16;

/** 工作区文件列表展示方式 */
export type WorkspaceFileListMode = 'tree' | 'flat';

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
  onSelect: (path: string) => void;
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
  dispose: () => void;
}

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
 * 合并只有单个子目录的连续路径（类似 VS Code 紧凑文件夹）
 * @param node 目录节点
 * @returns 尾部目录（折叠状态与子节点归属）与合并后的显示名
 */
function compactDir(node: FileTreeDir): { tail: FileTreeDir; label: string } {
  let tail = node;
  const parts = [node.name];
  while (tail.children.length === 1 && tail.children[0]!.kind === 'dir') {
    tail = tail.children[0]!;
    parts.push(tail.name);
  }
  return { tail, label: parts.join('/') };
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
  let listElement: HTMLElement | null = null;
  let entryByPath = new Map<string, WorkspaceFileEntry>();
  /** 本次渲染中路径 → option 元素 id（供 listbox 的 aria-activedescendant 使用） */
  let rowIdByPath = new Map<string, string>();
  /** option 元素 id 序号（每次渲染重置，保证唯一且可预测） */
  let rowSeq = 0;
  /** 上次渲染的内容指纹：轮询状态未变化时跳过重建，保留焦点与滚动 */
  let lastKey = '';

  /** 内容指纹（只含影响渲染的字段） */
  const fingerprint = (): string => JSON.stringify({
    section: options.section,
    selectedPath: options.selectedPath,
    busy: options.busy,
    viewMode: options.viewMode ?? 'tree',
    emptyMessage: options.emptyMessage === undefined ? 'default' : options.emptyMessage,
    entries: options.entries.map(entry => [
      entry.path,
      entry.oldPath ?? '',
      entry.status,
      entry.additions ?? null,
      entry.deletions ?? null,
    ]),
    other: [...options.otherSidePaths].sort(),
  });

  const titleKey = (): string => (
    options.section === 'staged' ? 'workspace.staged' : 'workspace.unstaged'
  );

  const actionLabel = (): string => (
    options.section === 'staged' ? t('workspace.unstage') : t('workspace.stage')
  );

  /** 渲染单行文件 */
  const renderRow = (diff: FileDiff, name: string, depth: number): HTMLElement => {
    const entry = entryByPath.get(diff.path);
    const baseLabel = getStatusLabel(diff);
    const statusClass = getStatusClass(baseLabel);
    // 未跟踪/冲突要显示专门文案，普通 A/M 会让人误判
    const statusText = entry?.status === 'conflicted'
      ? t('workspace.conflictBadge')
      : entry?.status === 'untracked'
        ? t('workspace.untracked')
        : baseLabel;
    const selected = options.selectedPath === diff.path;
    const hasStats = entry?.additions !== undefined;
    const otherSide = options.otherSidePaths.has(diff.path);
    const title = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
    const label = actionLabel();

    const rowId = `gm-ws-${options.section}-${rowSeq++}`;
    rowIdByPath.set(diff.path, rowId);
    const canDiscard = options.section === 'unstaged'
      && entry?.status !== 'conflicted'
      && typeof options.onDiscard === 'function';
    const discardLabel = t('workspace.discard');

    const row = html`
      <div class="gm-workspace-file gm-file-diff-item${selected ? ' gm-file-diff-item-selected' : ''}"
        id="${rowId}" data-path="${diff.path}" role="option" aria-selected="${selected ? 'true' : 'false'}"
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
        <button type="button" class="gm-workspace-file-action" data-action="toggle"
          tabindex="-1" title="${label}" aria-label="${label}"
          ${options.busy ? 'disabled' : ''}>${options.section === 'staged' ? '−' : '+'}</button>
        <button type="button" class="gm-row-menu-btn gm-workspace-row-menu-btn" data-action="row-menu"
          title="${t('common.actions')}" aria-label="${t('common.actions')}" tabindex="-1">${getIcon('more')}</button>
      </div>
    `;

    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('button')) return;
      options.onSelect(diff.path);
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

  /** 递归渲染目录树；只有一个子目录的连续路径合并成一行（如 .agents/skills） */
  const renderNodes = (nodes: FileTreeNode[], depth: number, parent: HTMLElement): void => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        const { tail, label } = compactDir(node);
        const isCollapsed = collapsedDirs.has(tail.path);
        const toggleDir = (): void => {
          if (collapsedDirs.has(tail.path)) collapsedDirs.delete(tail.path);
          else collapsedDirs.add(tail.path);
          render();
        };
        const dirRow = html`
          <div class="gm-workspace-dir" data-dir-path="${tail.path}" role="button" tabindex="0"
            aria-expanded="${isCollapsed ? 'false' : 'true'}" title="${tail.path}"
            style="padding-left: ${TREE_BASE_INDENT + depth * TREE_INDENT_STEP}px">
            ${treeCaret(!isCollapsed)}
            <span class="gm-group-icon" aria-hidden="true">${getIcon('folder')}</span>
            <span class="gm-workspace-dir-name">${label}</span>
            <span class="gm-workspace-dir-count">${node.fileCount}</span>
          </div>
        `;
        dirRow.addEventListener('click', toggleDir);
        dirRow.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggleDir();
          } else if (event.key === 'ArrowLeft' && !isCollapsed) {
            event.preventDefault();
            toggleDir();
          } else if (event.key === 'ArrowRight' && isCollapsed) {
            event.preventDefault();
            toggleDir();
          }
        });
        parent.appendChild(dirRow);
        if (!isCollapsed) renderNodes(tail.children, depth + 1, parent);
        continue;
      }
      parent.appendChild(renderRow(node.diff, node.name, depth));
    }
  };

  /** 平铺渲染所有文件（展示完整路径，不显示目录行） */
  const renderFlatNodes = (nodes: FileTreeNode[], parent: HTMLElement): void => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        renderFlatNodes(node.children, parent);
        continue;
      }
      parent.appendChild(renderRow(node.diff, node.path, 0));
    }
  };

  /** 渲染整块（标题 + 列表） */
  const render = (): void => {
    if (disposed) return;
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const hadFocus = listElement !== null && listElement.contains(document.activeElement);
    const focusedDirPath = hadFocus ? activeElement?.getAttribute('data-dir-path') ?? null : null;
    const focusedView = activeElement?.getAttribute('data-view') ?? null;
    const currentView: WorkspaceFileListMode = options.viewMode ?? 'tree';
    // 重建列表前记住滚动位置，选中/暂存/折叠/轮询更新后不跳回顶部
    const previousScrollTop = listElement?.scrollTop ?? 0;
    const previousScrollLeft = listElement?.scrollLeft ?? 0;
    container.innerHTML = '';
    entryByPath = new Map(options.entries.map(entry => [entry.path, entry]));
    rowIdByPath = new Map();
    rowSeq = 0;

    const header = html`
      <div class="gm-workspace-section-header">
        <span class="gm-workspace-section-title">${t(titleKey())}
          <span class="gm-workspace-section-count">${options.entries.length}</span>
        </span>
        ${options.entries.length > 0 ? html`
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
          ${options.busy || options.entries.length === 0 ? 'disabled' : ''}>
          ${t(options.section === 'staged' ? 'workspace.unstageAll' : 'workspace.stageAll')}
        </button>
      </div>
    `;
    header.querySelector('[data-action="all"]')?.addEventListener('click', () => options.onAll());
    header.querySelectorAll<HTMLButtonElement>('.gm-file-diff-viewbtn[data-view]').forEach((button) => {
      button.addEventListener('click', () => {
        const next: WorkspaceFileListMode = button.getAttribute('data-view') === 'flat' ? 'flat' : 'tree';
        if (next === currentView) return;
        options.onViewModeChange?.(next);
      });
    });
    container.appendChild(header);

    listElement = html`
      <div class="gm-workspace-section-list" role="listbox" tabindex="0" aria-label="${t(titleKey())}"></div>
    `;

    if (options.entries.length === 0) {
      if (options.emptyMessage !== null) {
        const empty = document.createElement('div');
        empty.className = 'gm-workspace-empty';
        empty.textContent = options.emptyMessage ?? t('workspace.cleanBody');
        listElement.appendChild(empty);
      }
    } else {
      const tree = buildFileTree(options.entries.map(toDiffLike));
      if (currentView === 'flat') renderFlatNodes(tree, listElement);
      else renderNodes(tree, 0, listElement);
    }

    const selectPath = (path: string): void => {
      options.onSelect(path);
      // onSelect 会触发重绘，滚动到重建后列表里的同一行
      const currentRows = Array.from(listElement?.querySelectorAll<HTMLElement>('[data-path]') ?? []);
      const target = currentRows.find(row => row.getAttribute('data-path') === path);
      target?.scrollIntoView?.({ block: 'nearest' });
    };
    const selectedOrDefaultPath = (rows: HTMLElement[]): string | null => {
      if (options.selectedPath) {
        const selectedRow = rows.find(row => row.getAttribute('data-path') === options.selectedPath);
        if (selectedRow) return options.selectedPath;
      }
      return rows[0]?.getAttribute('data-path') ?? null;
    };

    listElement.addEventListener('keydown', (event) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        if (!options.selectedPath) return;
        const row = Array.from(listElement?.querySelectorAll<HTMLElement>('[data-path]') ?? [])
          .find(el => el.getAttribute('data-path') === options.selectedPath);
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
        const rows = Array.from(listElement?.querySelectorAll<HTMLElement>('[data-path]') ?? []);
        if (rows.length === 0) return;
        event.preventDefault();
        const current = options.selectedPath
          ? rows.findIndex(row => row.getAttribute('data-path') === options.selectedPath)
          : -1;
        let next: number;
        if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = rows.length - 1;
        else if (event.key === 'ArrowUp') next = current <= 0 ? 0 : current - 1;
        else next = current < 0 ? 0 : Math.min(rows.length - 1, current + 1);
        const path = rows[next]?.getAttribute('data-path');
        if (path) selectPath(path);
        return;
      }
      if (fromButton) return;
      const rows = Array.from(listElement?.querySelectorAll<HTMLElement>('[data-path]') ?? []);
      if (rows.length === 0) return;
      if (event.key === ' ' || event.key === 'Spacebar') {
        // Space 切换当前行的暂存/取消暂存
        const path = selectedOrDefaultPath(rows);
        if (!path || options.busy) return;
        event.preventDefault();
        options.onAction(path);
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

    if (options.selectedPath) {
      const activeId = rowIdByPath.get(options.selectedPath);
      if (activeId) listElement.setAttribute('aria-activedescendant', activeId);
    }
    container.appendChild(listElement);
    listElement.scrollTop = previousScrollTop;
    listElement.scrollLeft = previousScrollLeft;
    if (focusedView) {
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
  lastKey = fingerprint();

  return {
    update: (next: Partial<WorkspaceFileListOptions>) => {
      options = { ...options, ...next };
      const key = fingerprint();
      if (key === lastKey) return;
      lastKey = key;
      render();
    },
    dispose: () => {
      disposed = true;
      container.innerHTML = '';
    },
  };
}
