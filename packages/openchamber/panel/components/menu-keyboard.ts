/**
 * 自绘菜单的键盘导航（对齐 WAI-ARIA APG Menu 模式）
 *
 * 统一实现 OpenChamber 的菜单键盘契约：
 * - 打开时焦点移入首个可用项（roving focus），容器 role="menu" 时补齐
 *   menuitem / tabindex / aria-disabled 语义；
 * - ↑/↓ 与 Ctrl+P / Ctrl+N 在可选项之间移动并同步真实焦点
 * - Home / End 跳到首项 / 末项
 * - Enter / Space 激活当前项（复用菜单自己的 click 处理）
 * - Escape 关闭菜单（交给调用方处理焦点归还）
 * - Tab / Shift+Tab 关闭菜单并把焦点还给打开前的元素
 *
 * 监听挂在 document 捕获阶段：菜单是 fixed 浮层，依赖元素焦点收不到方向键；
 * 捕获阶段同时可以阻止底下列表跟着滚动。
 */

export type MenuKeyboardOptions = {
  /** 菜单容器 */
  container: HTMLElement;
  /** 可选项选择器（分组标题、分隔线不应命中） */
  itemSelector: string;
  /** 额外的禁用判定（默认不排除） */
  isDisabled?: (item: HTMLElement) => boolean;
  /** Escape / 关闭菜单 */
  onClose: () => void;
  /** Escape 的专用关闭回调（菜单需要区分关闭原因时使用） */
  onEscape?: () => void;
  /** 打开后是否自动把焦点移入首个可用项（默认 true；非菜单浮层可关闭） */
  autoFocus?: boolean;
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
  autoFocus = true,
}: MenuKeyboardOptions): () => void {
  /** 打开菜单前的焦点元素：Tab 关闭时归还焦点 */
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let activeIndex = -1;

  const allItems = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>(itemSelector))
    .filter((item) => item.isConnected);
  const items = (): HTMLElement[] => allItems()
    .filter((item) => !(isDisabled?.(item) ?? false));

  // 菜单型容器（role=menu）补全 APG 语义：项可聚焦、禁用项可被读屏识别
  const isMenu = container.getAttribute('role') === 'menu';
  if (isMenu) {
    for (const item of allItems()) {
      if (!item.hasAttribute('role')) item.setAttribute('role', 'menuitem');
      if (item.tagName !== 'BUTTON' && !item.hasAttribute('tabindex')) item.setAttribute('tabindex', '-1');
      if (isDisabled?.(item)) item.setAttribute('aria-disabled', 'true');
    }
  }

  const setActive = (index: number, focus = false): void => {
    const list = items();
    if (list.length === 0) return;
    const next = Math.max(0, Math.min(list.length - 1, index));
    for (const item of allItems()) item.classList.remove(MENU_ACTIVE_CLASS);
    list.forEach((item, i) => item.classList.toggle(MENU_ACTIVE_CLASS, i === next));
    activeIndex = next;
    const active = list[next];
    if (!active) return;
    if (focus) active.focus({ preventScroll: true });
    if (typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  };

  // 打开后焦点移入首个可用项（APG：菜单打开时焦点在第一项）
  if (autoFocus) {
    const first = items()[0];
    if (first) setActive(0, true);
  }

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

    if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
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
      setActive(event.key === 'Home' ? 0 : list.length - 1, true);
      return;
    }

    if (isDown || isUp) {
      event.preventDefault();
      event.stopPropagation();
      if (activeIndex < 0) setActive(isDown ? 0 : list.length - 1, true);
      else setActive(activeIndex + (isDown ? 1 : -1), true);
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      const focused = target instanceof Element ? target.closest<HTMLElement>(itemSelector) : null;
      const targetItem = activeIndex >= 0
        ? list[activeIndex]
        : (focused && list.includes(focused) ? focused : null);
      if (!targetItem) return;
      event.preventDefault();
      event.stopPropagation();
      targetItem.click();
    }
  };

  document.addEventListener('keydown', handler, true);

  return () => {
    document.removeEventListener('keydown', handler, true);
    for (const item of items()) item.classList.remove(MENU_ACTIVE_CLASS);
  };
}
