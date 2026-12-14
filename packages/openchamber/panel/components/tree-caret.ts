/**
 * 树分组折叠箭头（chevron）
 *
 * 统一分支分组、文件夹分组与 Worktrees 分组的箭头样式：
 * 向右的 chevron 在展开时旋转 90° 朝下，替代旧版 ▼/▶ 文本箭头。
 */

import { raw, type RawHtml } from '../html';

/**
 * 生成折叠箭头 HTML
 * @param expanded 分组是否展开
 * @returns 已标记为可信的箭头片段
 */
export function treeCaret(expanded: boolean): RawHtml {
  return raw(
    `<span class="gm-tree-caret${expanded ? ' gm-tree-caret-open' : ''}" aria-hidden="true">`
    + '<svg viewBox="0 0 16 16" width="12" height="12" focusable="false">'
    + '<path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" '
    + 'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path>'
    + '</svg></span>',
  );
}
