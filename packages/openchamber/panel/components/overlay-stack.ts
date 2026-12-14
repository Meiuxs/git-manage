/**
 * 覆盖层栈判断
 *
 * 大窗口 / 文本查看器 / 历史 / 通用对话框都可能叠在一起（例如补丁查看器里再打开
 * 「另存为」输入框）。它们都在 document 上监听 Escape，若不判断谁是顶层，
 * 按一次 Escape 会把底下的窗口一起关掉，留下孤立的输入框。
 */

/** 参与栈判断的覆盖层选择器（按 DOM 顺序即打开顺序） */
const OVERLAY_SELECTOR = [
  '.gm-dialog-overlay',
  '.gm-textview-overlay',
  '.gm-filediff-overlay',
  '.gm-compare-overlay',
].join(', ');

/**
 * 判断指定覆盖层是否为当前最上层
 * @param overlay 当前覆盖层元素
 * @returns 是最上层（或没有其他覆盖层）时返回 true
 */
export function isTopmostOverlay(overlay: HTMLElement): boolean {
  const overlays = document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR);
  return overlays.length === 0 || overlays[overlays.length - 1] === overlay;
}
