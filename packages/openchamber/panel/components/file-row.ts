/**
 * 扁平模式下的单行文件条目
 * 侧栏列表与差异大窗口共用，避免两处状态标记/统计渲染不一致。
 */

import { html } from '../html';
import type { FileDiff } from '../state';
import { createFilePathElement } from './file-path';
import { getStatusClass, getStatusLabel } from './file-status';

/** 文件行渲染选项 */
export interface FileDiffRowOptions {
  /** 展示名称（默认文件名 + 弱化目录路径） */
  name?: string;
  /** 是否选中 */
  selected?: boolean;
  /** 左侧缩进（px） */
  indent?: number;
  /** 列表唯一标识（默认 path，用于同名文件分属两侧） */
  key?: string;
  /** 附加 class */
  className?: string;
  /** 点击文件 */
  onClick?: (event: MouseEvent) => void;
  /** 右键文件 */
  onContextMenu?: (event: MouseEvent) => void;
}

/**
 * 创建文件差异行
 * @param diff - 文件差异
 * @param options - 展示与交互选项
 * @returns 行元素
 */
export function createFileDiffRow(diff: FileDiff, options: FileDiffRowOptions = {}): HTMLElement {
  const statusLabel = getStatusLabel(diff);
  const statusClass = getStatusClass(statusLabel);
  const pathElement = options.name
    ? createFilePathElement(options.name, { raw: true })
    : createFilePathElement(diff.path, { suffix: diff.listSuffix });
  const title = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
  const extraClass = options.className ? ` ${options.className}` : '';
  const selectedClass = options.selected ? ' gm-file-diff-item-selected' : '';
  const indentStyle = options.indent ? `padding-left: ${options.indent}px` : '';
  const row = html`
    <div
      class="gm-file-diff-item gm-file-diff-row${extraClass}${selectedClass}"
      data-path="${diff.path}"
      data-key="${options.key ?? diff.path}"
      title="${title}"
      role="option"
      aria-selected="${options.selected ? 'true' : 'false'}"
      style="${indentStyle}"
    >
      ${pathElement}
      <span class="gm-file-diff-status ${statusClass}">${statusLabel}</span>
    </div>
  `;

  if (options.onClick) {
    row.addEventListener('click', options.onClick);
  }
  if (options.onContextMenu) {
    row.addEventListener('contextmenu', options.onContextMenu);
  }
  return row;
}
