/**
 * 工作区单侧文件列表（未暂存 / 已暂存）
 *
 * 复用 `buildFileTree` 的目录树构建，但行渲染独立实现：
 * - 未跟踪文件没有行数统计，不能显示 `+0 -0`
 * - 行内需要「暂存/取消暂存」按钮与「另一侧也有改动」提示
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import type { FileDiff, WorkspaceFileEntry, WorkspaceSection } from '../state';
import { buildFileTree, type FileTreeNode } from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { treeCaret } from './tree-caret';

/** 工作区树行距列表边缘的起始缩进与每层增量（与分支面板 16px/层一致） */
const TREE_BASE_INDENT = 10;
const TREE_INDENT_STEP = 16;

/** 列表选项 */
export interface WorkspaceFileListOptions {
  section: WorkspaceSection;
  entries: WorkspaceFileEntry[];
  selectedPath: string | null;
  busy: boolean;
  /** 空列表时显示的文案：undefined 用默认的「工作区是干净的」，null 表示不显示（如仅一侧为空） */
  emptyMessage?: string | null;
  /** 另一侧列表里也存在的路径（用于 MM 提示） */
  otherSidePaths: Set<string>;
  onSelect: (path: string) => void;
  onAction: (path: string) => void;
  onAll: () => void;
  onContextMenu: (event: MouseEvent, path: string) => void;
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
  /** 上次渲染的内容指纹：轮询状态未变化时跳过重建，保留焦点与滚动 */
  let lastKey = '';

  /** 内容指纹（只含影响渲染的字段） */
  const fingerprint = (): string => JSON.stringify({
    section: options.section,
    selectedPath: options.selectedPath,
    busy: options.busy,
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

    const row = html`
      <div class="gm-workspace-file gm-file-diff-item${selected ? ' gm-file-diff-item-selected' : ''}"
        data-path="${diff.path}" role="option" aria-selected="${selected ? 'true' : 'false'}"
        style="padding-left: ${TREE_BASE_INDENT + depth * TREE_INDENT_STEP}px" title="${title}">
        <span class="gm-file-diff-status ${statusClass}">${statusText}</span>
        <span class="gm-file-diff-path">${name}</span>
        ${hasStats
          ? html`<span class="gm-file-diff-additions">+${entry?.additions ?? 0}</span><span class="gm-file-diff-deletions">-${entry?.deletions ?? 0}</span>`
          : ''}
        ${otherSide ? html`<span class="gm-workspace-both" title="${t('workspace.bothSides')}">•</span>` : ''}
        <button type="button" class="gm-workspace-file-action" data-action="toggle"
          title="${label}" aria-label="${label}" ${options.busy ? 'disabled' : ''}>${options.section === 'staged' ? '−' : '+'}</button>
      </div>
    `;

    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('[data-action="toggle"]')) return;
      options.onSelect(diff.path);
    });
    row.querySelector('[data-action="toggle"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onAction(diff.path);
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      options.onContextMenu(event, diff.path);
    });
    return row;
  };

  /** 递归渲染目录树 */
  const renderNodes = (nodes: FileTreeNode[], depth: number, parent: HTMLElement): void => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        const isCollapsed = collapsedDirs.has(node.path);
        const toggleDir = (): void => {
          if (collapsedDirs.has(node.path)) collapsedDirs.delete(node.path);
          else collapsedDirs.add(node.path);
          render();
        };
        const dirRow = html`
          <div class="gm-workspace-dir" data-dir-path="${node.path}" role="button" tabindex="0"
            aria-expanded="${isCollapsed ? 'false' : 'true'}"
            style="padding-left: ${TREE_BASE_INDENT + depth * TREE_INDENT_STEP}px">
            ${treeCaret(!isCollapsed)}
            <span class="gm-group-icon" aria-hidden="true">${getIcon('folder')}</span>
            <span class="gm-workspace-dir-name">${node.name}</span>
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
        if (!isCollapsed) renderNodes(node.children, depth + 1, parent);
        continue;
      }
      parent.appendChild(renderRow(node.diff, node.name, depth));
    }
  };

  /** 渲染整块（标题 + 列表） */
  const render = (): void => {
    if (disposed) return;
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const hadFocus = listElement !== null && listElement.contains(document.activeElement);
    const focusedDirPath = hadFocus ? activeElement?.getAttribute('data-dir-path') ?? null : null;
    // 重建列表前记住滚动位置，选中/暂存/折叠/轮询更新后不跳回顶部
    const previousScrollTop = listElement?.scrollTop ?? 0;
    const previousScrollLeft = listElement?.scrollLeft ?? 0;
    container.innerHTML = '';
    entryByPath = new Map(options.entries.map(entry => [entry.path, entry]));

    const header = html`
      <div class="gm-workspace-section-header">
        <span class="gm-workspace-section-title">${t(titleKey())}
          <span class="gm-workspace-section-count">${options.entries.length}</span>
        </span>
        <button type="button" class="gm-workspace-all" data-action="all"
          ${options.busy || options.entries.length === 0 ? 'disabled' : ''}>
          ${t(options.section === 'staged' ? 'workspace.unstageAll' : 'workspace.stageAll')}
        </button>
      </div>
    `;
    header.querySelector('[data-action="all"]')?.addEventListener('click', () => options.onAll());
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
      renderNodes(buildFileTree(options.entries.map(toDiffLike)), 0, listElement);
    }

    listElement.addEventListener('keydown', (event) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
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
      if (path) {
        options.onSelect(path);
        // onSelect 会触发重绘，滚动到重建后列表里的同一行
        const currentRows = Array.from(listElement?.querySelectorAll<HTMLElement>('[data-path]') ?? []);
        const target = currentRows.find(row => row.getAttribute('data-path') === path);
        target?.scrollIntoView?.({ block: 'nearest' });
      }
    });

    container.appendChild(listElement);
    listElement.scrollTop = previousScrollTop;
    listElement.scrollLeft = previousScrollLeft;
    if (hadFocus) {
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
