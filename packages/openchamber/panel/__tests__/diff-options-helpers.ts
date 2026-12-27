/**
 * 差异显示选项菜单测试辅助
 * 打开 [data-action="diff-options"] 图标按钮的下拉菜单，按条目 id 读取勾选态或点击切换。
 */
import { expect } from 'vitest';

/** 打开选项菜单并返回菜单根节点；菜单已打开时复用当前菜单 */
function openMenu(scope: ParentNode): { trigger: HTMLButtonElement; menu: HTMLElement } {
  const trigger = scope.querySelector('[data-action="diff-options"]') as HTMLButtonElement | null;
  expect(trigger).not.toBeNull();
  if (!document.getElementById('git-dropdown-menu')) trigger!.click();
  const menu = document.getElementById('git-dropdown-menu');
  expect(menu).not.toBeNull();
  return { trigger: trigger!, menu: menu! };
}

/** 在已打开的菜单中查找条目 */
function menuItem(menu: HTMLElement, id: string): HTMLElement {
  const item = menu.querySelector(`.gm-dropdown-item[data-id="${id}"]`) as HTMLElement | null;
  expect(item).not.toBeNull();
  return item!;
}

/**
 * 打开菜单并点击指定选项
 * @param options.keepOpen 为 true 时保留已打开的菜单（用于验证连续切换）；默认在点击后关闭菜单
 */
export function selectDiffOption(
  scope: ParentNode,
  id: string,
  options: { keepOpen?: boolean } = {},
): void {
  const { trigger, menu } = openMenu(scope);
  menuItem(menu, id).click();
  if (!options.keepOpen && document.getElementById('git-dropdown-menu')) {
    // 选项菜单选中后默认保持打开，测试不连续操作时通过再次点击触发按钮关闭
    trigger.click();
  }
}

/** 打开菜单读取某选项的勾选态，随后关闭菜单 */
export function diffOptionChecked(scope: ParentNode, id: string): boolean {
  const { trigger, menu } = openMenu(scope);
  const check = menuItem(menu, id).querySelector('.gm-dropdown-check');
  const checked = !!check && check.querySelector('svg') !== null && check.textContent === '';
  if (document.getElementById('git-dropdown-menu')) trigger.click();
  expect(document.getElementById('git-dropdown-menu')).toBeNull();
  return checked;
}
