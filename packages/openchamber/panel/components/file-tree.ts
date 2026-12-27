/**
 * 变更文件目录树
 *
 * 把扁平的 FileDiff[] 按 `/` 拆成目录树，供窄侧栏与大窗口共用。
 * 目录默认展开，折叠状态由调用方持有（Set<dirPath>），避免重绘后丢失。
 */

import { html } from '../html';
import type { FileDiff } from '../state';
import { getStatusClass, getStatusLabel } from './file-status';

/** 目录节点 */
export interface FileTreeDir {
  kind: 'dir';
  name: string;
  path: string;
  children: FileTreeNode[];
  additions: number;
  deletions: number;
  fileCount: number;
}

/** 文件节点 */
export interface FileTreeFile {
  kind: 'file';
  name: string;
  path: string;
  diff: FileDiff;
}

/** 树节点 */
export type FileTreeNode = FileTreeDir | FileTreeFile;

/** 按名称排序（目录在前，文件在后；大小写/数字更符合资源管理器习惯） */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * 合并只有单个子目录的连续路径（类似 VS Code 紧凑文件夹）
 * 避免包名很深时每一层目录都占一行，长路径只需要一行就能折叠/展开
 * @param node - 起始目录节点
 * @returns 末尾目录节点与合并后的显示路径
 */
export function compactDir(node: FileTreeDir): { tail: FileTreeDir; label: string } {
  let tail = node;
  const parts = [node.name];
  while (tail.children.length === 1 && tail.children[0]!.kind === 'dir') {
    tail = tail.children[0]!;
    parts.push(tail.name);
  }
  return { tail, label: parts.join('/') };
}

/**
 * 把文件差异列表构建成目录树
 * @param diffs - 扁平的文件差异列表
 * @returns 根层节点
 */
export function buildFileTree(diffs: FileDiff[]): FileTreeNode[] {
  interface MutableDir {
    name: string;
    path: string;
    dirs: Map<string, MutableDir>;
    files: FileTreeFile[];
  }

  const root: MutableDir = { name: '', path: '', dirs: new Map(), files: [] };

  for (const diff of diffs) {
    const segments = diff.path.split('/').filter(Boolean);
    if (segments.length === 0) continue;

    let current = root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const name = segments[i]!;
      const path = current.path ? `${current.path}/${name}` : name;
      let next = current.dirs.get(name);
      if (!next) {
        next = { name, path, dirs: new Map(), files: [] };
        current.dirs.set(name, next);
      }
      current = next;
    }

    const name = segments[segments.length - 1]!;
    current.files.push({ kind: 'file', name, path: diff.path, diff });
  }

  /**
   * 递归转换并汇总目录统计
   * @param dir - 可变目录
   * @returns 节点列表
   */
  const convert = (dir: MutableDir): FileTreeNode[] => {
    const dirs: FileTreeDir[] = Array.from(dir.dirs.values())
      .sort((a, b) => collator.compare(a.name, b.name))
      .map((child) => {
        const children = convert(child);
        return {
          kind: 'dir',
          name: child.name,
          path: child.path,
          children,
          additions: sumStat(children, 'additions'),
          deletions: sumStat(children, 'deletions'),
          fileCount: countFiles(children),
        };
      });

    const files = dir.files.sort((a, b) => collator.compare(a.name, b.name));
    return [...dirs, ...files];
  };

  return convert(root);
}

/**
 * 汇总子树的某个统计值
 * @param nodes - 子树
 * @param field - 统计字段
 * @returns 合计
 */
function sumStat(nodes: FileTreeNode[], field: 'additions' | 'deletions'): number {
  let total = 0;
  for (const node of nodes) {
    total += node.kind === 'file' ? node.diff[field] : node[field];
  }
  return total;
}

/**
 * 统计子树中的文件数
 * @param nodes - 子树
 * @returns 文件数
 */
function countFiles(nodes: FileTreeNode[]): number {
  let total = 0;
  for (const node of nodes) {
    total += node.kind === 'file' ? 1 : node.fileCount;
  }
  return total;
}

/** 目录树渲染回调 */
export interface FileTreeRenderOptions {
  /** 当前选中文件路径（旧接口：无 selectedKey 时使用） */
  selectedPath?: string | null;
  /** 当前选中项的唯一标识（优先于 selectedPath，用于同名文件分属两侧） */
  selectedKey?: string | null;
  /** 已折叠的目录路径（默认全部展开） */
  collapsedDirs: Set<string>;
  /** 点击目录时切换折叠 */
  onToggleDir: (dirPath: string) => void;
  /** 点击文件 */
  onSelectFile: (diff: FileDiff, element: HTMLElement) => void;
  /** 右键文件 */
  onContextMenuFile?: (event: MouseEvent, diff: FileDiff) => void;
  /** 文件行额外 class（大窗口用于区分样式作用域） */
  fileClass?: string;
}

/**
 * 渲染文件目录树
 * @param diffs - 文件差异列表
 * @param options - 交互回调与状态
 * @returns 树容器
 */
export function renderFileTree(
  diffs: FileDiff[],
  options: FileTreeRenderOptions,
): HTMLElement {
  const container = document.createElement('div');
  container.className = 'gm-file-tree';
  container.setAttribute('role', 'tree');

  const nodes = buildFileTree(diffs);
  for (const node of nodes) {
    container.appendChild(renderNode(node, 0, options));
  }
  return container;
}

/**
 * 渲染单个节点
 * @param node - 树节点
 * @param depth - 层级（控制缩进）
 * @param options - 交互回调与状态
 * @returns 节点元素
 */
function renderNode(
  node: FileTreeNode,
  depth: number,
  options: FileTreeRenderOptions,
): HTMLElement {
  if (node.kind === 'file') {
    const statusLabel = getStatusLabel(node.diff);
    const statusClass = getStatusClass(statusLabel);
    const key = node.diff.id ?? node.path;
    const selected = options.selectedKey !== undefined
      ? options.selectedKey === key
      : options.selectedPath === node.path;
    const row = html`
      <div
        class="gm-file-diff-item gm-file-tree-file${options.fileClass ? ` ${options.fileClass}` : ''}${selected ? ' gm-file-diff-item-selected' : ''}"
        data-path="${node.path}"
        data-key="${key}"
        title="${node.diff.oldPath ? `${node.diff.oldPath} → ${node.path}` : node.path}"
        role="treeitem"
        aria-selected="${selected ? 'true' : 'false'}"
        style="padding-left: ${6 + depth * 16}px"
      >
        <span class="gm-file-diff-status ${statusClass}">${statusLabel}</span>
        <span class="gm-file-diff-path">${node.name}${node.diff.listSuffix ?? ''}</span>
        ${node.diff.additions > 0
          ? html`<span class="gm-file-diff-additions">+${node.diff.additions}</span>`
          : ''}
        ${node.diff.deletions > 0
          ? html`<span class="gm-file-diff-deletions">-${node.diff.deletions}</span>`
          : ''}
      </div>
    `;

    row.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onSelectFile(node.diff, row);
    });
    if (options.onContextMenuFile) {
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        options.onContextMenuFile!(event, node.diff);
      });
    }
    return row;
  }

  const { tail, label } = compactDir(node);
  const collapsed = options.collapsedDirs.has(tail.path);
  const row = html`
    <div
      class="gm-file-diff-item gm-file-tree-dir"
      data-dir-path="${tail.path}"
      title="${tail.path}"
      role="treeitem"
      aria-expanded="${collapsed ? 'false' : 'true'}"
      style="padding-left: ${6 + depth * 16}px"
    >
      <span class="gm-file-tree-caret${collapsed ? '' : ' gm-file-tree-caret-open'}" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="12" height="12" focusable="false">
          <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path>
        </svg>
      </span>
      <svg class="gm-file-tree-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <path d="M1.5 4.5a1 1 0 0 1 1-1h3l1.5 2h6.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"></path>
      </svg>
      <span class="gm-file-tree-name">${label}</span>
      <span class="gm-file-tree-stats" aria-hidden="true">
        ${node.additions > 0 ? html`<span class="gm-file-diff-additions">+${node.additions}</span>` : ''}
        ${node.deletions > 0 ? html`<span class="gm-file-diff-deletions">-${node.deletions}</span>` : ''}
      </span>
    </div>
  `;

  row.addEventListener('click', (event) => {
    event.stopPropagation();
    options.onToggleDir(tail.path);
  });

  const wrapper = document.createElement('div');
  wrapper.className = 'gm-file-tree-branch';
  wrapper.appendChild(row);

  if (!collapsed) {
    for (const child of tail.children) {
      wrapper.appendChild(renderNode(child, depth + 1, options));
    }
  }
  return wrapper;
}
