/**
 * 自绘菜单的键盘导航
 *
 * 统一实现 OpenChamber 的菜单键盘契约：
 * - ↑/↓ 与 Ctrl+P / Ctrl+N 在可选项之间移动
 * - Home / End 跳到首项 / 末项
 * - Enter / Space 激活当前项（复用菜单自己的 click 处理）
 * - Escape 关闭菜单
 *
 * 监听挂在 document 捕获阶段：菜单是 fixed 浮层，焦点通常仍在触发按钮上，
 * 依赖元素焦点收不到方向键；捕获阶段同时可以阻止底下列表跟着滚动。
 */

export type MenuKeyboardOptions = {
  /** 菜单容器 */
  container: HTMLElement;
  /** 可选项选择器（分组标题、分隔线不应命中） */
  itemSelector: string;
  /** 额外的禁用判定（默认不排除） */
  isDisabled?: (item: HTMLElement) => boolean;
  /** Escape 关闭菜单 */
  onClose: () => void;
  /** Escape 的专用关闭回调（菜单需要区分关闭原因时使用） */
  onEscape?: () => void;
};

/** 高亮当前键盘选中项 */
export const MENU_ACTIVE_CLASS = 'gm-menu-active';

/**
 * 给菜单挂上键盘导航
 * @param options 菜单容器、可选项选择器与关闭回调
 * @returns 清理函数（关闭菜单时务必调用，避免 document 监听泄漏）
 */
export function bindMenuKeyboard({
  container,
  itemSelector,
  isDisabled,
  onClose,
  onEscape,
}: MenuKeyboardOptions): () => void {
  let activeIndex = -1;

  const items = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>(itemSelector))
    .filter((item) => item.isConnected && !(isDisabled?.(item) ?? false));

  const setActive = (index: number): void => {
    const list = items();
    if (list.length === 0) return;
    const next = Math.max(0, Math.min(list.length - 1, index));
    list.forEach((item, i) => item.classList.toggle(MENU_ACTIVE_CLASS, i === next));
    activeIndex = next;
    const active = list[next];
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  };

  const handler = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    const list = items();
    if (list.length === 0) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      (onEscape ?? onClose)();
      return;
    }

    // 焦点在输入控件内时不要劫持 Home/End/方向键/空格/Enter
    const target = event.target as HTMLElement | null;
    const tagName = target?.tagName?.toLowerCase();
    if (
      tagName === 'input'
      || tagName === 'textarea'
      || tagName === 'select'
      || target?.isContentEditable === true
    ) {
      return;
    }

    const isDown = event.key === 'ArrowDown' || (event.ctrlKey && event.key.toLowerCase() === 'n');
    const isUp = event.key === 'ArrowUp' || (event.ctrlKey && event.key.toLowerCase() === 'p');

    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      setActive(event.key === 'Home' ? 0 : list.length - 1);
      return;
    }

    if (isDown || isUp) {
      event.preventDefault();
      event.stopPropagation();
      if (activeIndex < 0) setActive(isDown ? 0 : list.length - 1);
      else setActive(activeIndex + (isDown ? 1 : -1));
      return;
    }

    if ((event.key === 'Enter' || event.key === ' ') && activeIndex >= 0) {
      event.preventDefault();
      event.stopPropagation();
      list[activeIndex]?.click();
    }
  };

  document.addEventListener('keydown', handler, true);

  return () => {
    document.removeEventListener('keydown', handler, true);
    for (const item of items()) item.classList.remove(MENU_ACTIVE_CLASS);
  };
}
