/**
 * 树分组折叠箭头（chevron）
 *
 * 统一分支分组、文件夹分组与 Worktrees 分组的箭头样式：
 * 向右的 chevron 在展开时旋转 90° 朝下，替代旧版 ▼/▶ 文本箭头。
 */

import { raw, type RawHtml } from '../html';
import { getIcon } from '../icons';

/**
 * 生成折叠箭头 HTML（复用统一图标集，避免与其余 chevron 线宽/端点漂移）
 * @param expanded 分组是否展开
 * @returns 已标记为可信的箭头片段
 */
export function treeCaret(expanded: boolean): RawHtml {
  return raw(
    `<span class="gm-tree-caret${expanded ? ' gm-tree-caret-open' : ''}" aria-hidden="true">`
    + `${getIcon('chevronRight').value}</span>`,
  );
}
