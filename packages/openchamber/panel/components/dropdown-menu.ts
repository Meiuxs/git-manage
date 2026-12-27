/**
 * 工具栏通用下拉菜单组件
 * 供提交列表工具栏的 4 个过滤按钮（分支/用户/日期/路径）复用
 *
 * 定位、样式与关闭机制沿用 settings-menu：
 * - fixed 定位挂 body、浮层主题走 __styles__/dropdown-menu.css 的 .gm-* 类与 --gm-* 变量、小字号、圆角
 * - 点击外部关闭（延迟注册，避免打开菜单的那次点击立即关闭）
 * - 模块级单例引用，保证多实例互斥（新弹出时关闭已有菜单）
 * 在此之上补充：锚点 toggle（再次点击同一按钮关闭）、Escape 关闭、
 * 视口底部空间不足时向上翻转。
 */

import { bindMenuKeyboard } from './menu-keyboard';
import { getIcon } from '../icons';

/** 下拉菜单条目 */
export interface DropdownMenuItem {
  /** 选择回调携带的标识（分组标题/分隔线可为占位值） */
  id: string;
  /** 显示文案（渲染必须用 textContent，用户数据可能含 < 等字符，防注入） */
  label: string;
  /** item=可选项（默认）；group=分组标题（不可点）；separator=分隔线 */
  kind?: 'item' | 'group' | 'separator';
  /** 显示选中标记 ✓（当前生效值） */
  checked?: boolean;
  /** 置灰不可点 */
  disabled?: boolean;
  /** 危险操作（删除/移除等），用错误色标记 */
  danger?: boolean;
  /** 行提示（title/悬停说明，禁用项用于说明不可用原因） */
  title?: string;
}

/** 已打开的下拉菜单实例（携带清理所需的全部引用） */
interface DropdownMenuInstance {
  /** 菜单容器 */
  menu: HTMLElement;
  /** 触发菜单的锚点元素 */
  anchor: HTMLElement;
  /** 关闭状态标记（保证关闭函数幂等） */
  closed: boolean;
  /** 外部点击关闭监听延迟注册的计时器句柄 */
  outsideTimer: ReturnType<typeof setTimeout> | null;
  /** 点击菜单外部关闭的监听 */
  onOutsideClick: (ev: MouseEvent) => void;
  /** Escape 键关闭的监听 */
  onKeydown: (ev: KeyboardEvent) => void;
  /** 键盘导航清理函数（关闭时释放 document 监听） */
  disposeKeyboard: (() => void) | null;
  /** 任意原因关闭后的回调（用于同步 aria-expanded 等触发按钮状态） */
  onClose: (() => void) | null;
}

/** 菜单弹出位置选项 */
export interface DropdownMenuOptions {
  /**
   * 指针位置（视口坐标）：传入时按鼠标位置弹出并夹取进视口（右键菜单语义），
   * 不传则贴在锚点元素下方/上方（按钮下拉语义）
   */
  point?: { x: number; y: number };
  /** 菜单关闭后的回调（任意关闭原因触发一次，可用于重置 aria-expanded） */
  onClose?: () => void;
  /**
   * 选中条目后保持菜单打开（多选 / 连续切换场景）
   * 需要刷新勾选态时同时提供 getItems
   */
  keepOpen?: boolean;
  /** 保持打开时，每次选中后重新计算条目列表并原地刷新（同步 ✓ 勾选态与选中高亮） */
  getItems?: () => DropdownMenuItem[];
}

/** 菜单与锚点之间的垂直间隙（px） */
const ANCHOR_GAP = 2;

/** 视口边缘保留的最小边距（px） */
const VIEWPORT_MARGIN = 4;

/** 当前打开的下拉菜单（模块级单例：同一时刻只允许一个，保证互斥） */
let current: DropdownMenuInstance | null = null;

/**
 * 输出 [dropdown] 前缀的 JSON 调试日志
 * @param event 事件名（open/close/select）
 * @param detail 附加字段
 */
function logDropdown(event: string, detail: Record<string, unknown> = {}): void {
  console.debug('[dropdown]', JSON.stringify({ event, ...detail }));
}

/**
 * 关闭指定下拉菜单实例（幂等：重复调用无副作用）
 * @param instance 菜单实例
 * @param reason 关闭原因（写入调试日志：toggle/outside/escape/select/replace/api）
 */
function closeMenu(instance: DropdownMenuInstance, reason: string): void {
  if (instance.closed) return;
  instance.closed = true;

  if (instance.outsideTimer !== null) {
    clearTimeout(instance.outsideTimer);
    instance.outsideTimer = null;
  }
  document.removeEventListener('click', instance.onOutsideClick);
  document.removeEventListener('keydown', instance.onKeydown);
  instance.disposeKeyboard?.();
  instance.disposeKeyboard = null;
  const anchor = instance.anchor;
  if (anchor.isConnected) anchor.setAttribute('aria-expanded', 'false');
  instance.menu.remove();

  if (current === instance) current = null;
  instance.onClose?.();
  // APG：选中 / Esc / toggle 关闭后把焦点还给触发元素
  if ((reason === 'select' || reason === 'escape' || reason === 'toggle') && anchor.isConnected) {
    anchor.focus({ preventScroll: true });
  }
  logDropdown('close', { reason });
}

/**
 * 创建单个菜单行
 * @param item 菜单条目
 * @returns 行元素（separator 为横线、group 为弱化标题、item 为勾号槽+文案）
 */
function createRow(item: DropdownMenuItem): HTMLElement {
  const kind = item.kind ?? 'item';
  const row = document.createElement('div');
  row.dataset.kind = kind;
  row.dataset.id = item.id;

  // 分隔线：横线样式（与 settings-menu 一致）
  if (kind === 'separator') {
    row.className = 'gm-dropdown-sep';
    row.setAttribute('role', 'separator');
    return row;
  }

  // 分组标题：弱化样式、默认光标，不参与点击与悬停高亮
  if (kind === 'group') {
    row.className = 'gm-dropdown-row gm-dropdown-group';
    row.setAttribute('role', 'presentation');
    row.textContent = item.label;
    return row;
  }

  // 可选项：勾号槽 + 文案（布局与 settings-menu 的开关项一致）
  row.className = item.disabled
    ? 'gm-dropdown-row gm-dropdown-item gm-dropdown-item-disabled'
    : 'gm-dropdown-row gm-dropdown-item';
  if (item.danger) row.classList.add('gm-dropdown-item-danger');
  const isCheckboxItem = item.checked !== undefined;
  row.setAttribute('role', isCheckboxItem ? 'menuitemcheckbox' : 'menuitem');
  if (isCheckboxItem) row.setAttribute('aria-checked', item.checked ? 'true' : 'false');
  if (item.disabled) {
    row.dataset.disabled = 'true';
    row.setAttribute('aria-disabled', 'true');
  }
  if (item.title) row.title = item.title;

  const check = document.createElement('span');
  check.className = 'git-dropdown-check gm-dropdown-check';
  check.setAttribute('aria-hidden', 'true');
  check.innerHTML = item.checked ? getIcon('check').value : '';

  // textContent 赋值保证 label 中的 HTML 字符不被解析（防注入）
  const label = document.createElement('span');
  label.textContent = item.label;

  row.appendChild(check);
  row.appendChild(label);
  return row;
}

/**
 * 计算菜单定位
 * - 传 point：按指针位置弹出，右侧/底部越界时向内夹取进视口（右键菜单）
 * - 不传 point：锚点下方左对齐，视口底部空间不足时向上翻转（下拉菜单）
 * 需先把菜单挂到文档中再调用，以便测量宽高
 * @param anchor 锚点元素（无 point 时用于定位）
 * @param menu 菜单容器
 * @param point 可选的指针位置（视口坐标）
 * @returns left/top 坐标与是否向上翻转
 */
function computePosition(
  anchor: HTMLElement,
  menu: HTMLElement,
  point?: { x: number; y: number },
): { left: number; top: number; flipped: boolean } {
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;

  if (point) {
    // 指针弹出：夹取进视口，避免贴边时菜单被裁掉
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(point.x, window.innerWidth - width - VIEWPORT_MARGIN),
    );
    const top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(point.y, window.innerHeight - height - VIEWPORT_MARGIN),
    );
    return { left, top, flipped: false };
  }

  const rect = anchor.getBoundingClientRect();

  // 左对齐锚点；右侧越界时向左收进视口
  const left = Math.max(0, Math.min(rect.left, window.innerWidth - width - VIEWPORT_MARGIN));

  const spaceBelow = window.innerHeight - rect.bottom;
  const flipped = spaceBelow < height + ANCHOR_GAP && rect.top >= height + ANCHOR_GAP;
  const top = flipped
    ? rect.top - ANCHOR_GAP - height // 翻转到锚点上方
    : rect.bottom + ANCHOR_GAP; // 默认锚点下方

  return { left, top, flipped };
}

/**
 * 判断行是否为可交互的可选项（非 disabled 的 item）
 * @param row 行元素（可为 null）
 * @returns 是否可交互
 */
function isSelectableRow(row: HTMLElement | null): boolean {
  return (
    row !== null &&
    row.parentElement !== null &&
    row.dataset.kind === 'item' &&
    row.dataset.disabled !== 'true'
  );
}

/**
 * 在锚点元素下方弹出下拉菜单（或按指针位置弹出右键菜单）
 * 关闭时机：选中 item 后、点击菜单外部、再次点击同一锚点（toggle，仅锚点模式）、
 * Escape 键、调用返回的关闭函数；新弹出菜单会先关闭已有菜单（互斥）
 * @param anchor 触发按钮（再次点击同一按钮 = 关闭，toggle 语义）
 * @param items 菜单条目列表
 * @param onSelect 选中 item 时回调（仅 kind='item' 且非 disabled 时触发，携带其 id）
 * @param options 定位选项：传 point 表示按鼠标位置弹出（不触发锚点 toggle）
 * @returns 关闭函数（幂等，重复调用无副作用）
 */
export function showDropdownMenu(
  anchor: HTMLElement,
  items: DropdownMenuItem[],
  onSelect: (id: string) => void,
  options: DropdownMenuOptions = {},
): () => void {
  // toggle 语义：同一锚点重复调用 = 关闭当前菜单；指针模式每次右键都应按新位置重开
  if (!options.point && current && current.anchor === anchor) {
    const instance = current;
    closeMenu(instance, 'toggle');
    return () => closeMenu(instance, 'api');
  }

  // 多实例互斥：弹出新菜单前先关闭已有菜单
  if (current) closeMenu(current, 'replace');

  const menu = document.createElement('div');
  menu.id = 'git-dropdown-menu';
  // 主题/几何样式统一在 __styles__/dropdown-menu.css 的 .gm-dropdown-menu 里；
  // 内联只保留运行时定位坐标（left/top 由 computePosition 计算）
  menu.className = 'gm-dropdown-menu gm-menu';
  menu.setAttribute('role', 'menu');
  // 触发器 ARIA：告诉读屏这是弹出菜单，并在打开期间标记展开态
  anchor.setAttribute('aria-haspopup', 'menu');
  anchor.setAttribute('aria-expanded', 'true');

  /** 按条目列表重绘菜单行（保持打开时刷新勾选态用） */
  const renderRows = (rows: DropdownMenuItem[]): void => {
    menu.innerHTML = '';
    for (const item of rows) {
      menu.appendChild(createRow(item));
    }
  };
  renderRows(items);

  document.body.appendChild(menu);

  // 先挂载再测量，计算锚点定位或指针定位
  const pos = computePosition(anchor, menu, options.point);
  menu.style.left = `${pos.left}px`;
  menu.style.top = `${pos.top}px`;

  const instance: DropdownMenuInstance = {
    menu,
    anchor,
    closed: false,
    outsideTimer: null,
    onOutsideClick: () => {},
    onKeydown: () => {},
    disposeKeyboard: null,
    onClose: options.onClose ?? null,
  };

  instance.disposeKeyboard = bindMenuKeyboard({
    container: menu,
    itemSelector: '.gm-dropdown-item',
    isDisabled: (item) => item.dataset.disabled === 'true',
    onClose: () => closeMenu(instance, 'keyboard'),
    onEscape: () => closeMenu(instance, 'escape'),
  });

  instance.onOutsideClick = (ev: MouseEvent): void => {
    if (!menu.isConnected) {
      // 菜单已被移除：仅自清理，避免残留监听误关新菜单
      document.removeEventListener('click', instance.onOutsideClick);
      return;
    }
    if (!menu.contains(ev.target as Node)) {
      closeMenu(instance, 'outside');
    }
  };

  instance.onKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') closeMenu(instance, 'escape');
  };

  // 点击条目：事件委托（与 settings-menu 一致）
  menu.addEventListener('click', (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (!target || target.parentElement !== menu) return;
    if (target.dataset.kind !== 'item') return; // group/separator 不可点
    if (target.dataset.disabled === 'true') return; // 置灰项不可点

    const id = target.dataset.id ?? '';
    // 保持打开时菜单行会被原地重绘，原点击目标脱离 DOM 后会被“点击外部关闭”监听误判，
    // 因此仅在该模式下阻止冒泡到 document
    if (options.keepOpen) ev.stopPropagation();
    logDropdown('select', { id });
    onSelect(id);
    if (instance.closed) return;
    if (options.keepOpen) {
      if (options.getItems) {
        renderRows(options.getItems());
        // 锚点暂时脱离 DOM（如视图重绘中）时保持原坐标，避免按零矩形错误定位
        if (anchor.isConnected) {
          const next = computePosition(anchor, menu, options.point);
          menu.style.left = `${next.left}px`;
          menu.style.top = `${next.top}px`;
        }
      }
      return;
    }
    closeMenu(instance, 'select');
  });

  // 悬停高亮：仅未禁用的可选项响应（分组标题与分隔线无 hover）
  menu.addEventListener('mouseenter', (ev) => {
    const target = (ev.target as HTMLElement).closest('div') as HTMLElement | null;
    if (target && target.parentElement === menu && isSelectableRow(target)) {
      target.classList.add('gm-dropdown-item-hover');
    }
  }, true);

  menu.addEventListener('mouseleave', (ev) => {
    const target = (ev.target as HTMLElement).closest('div') as HTMLElement | null;
    if (target && target.parentElement === menu && isSelectableRow(target)) {
      target.classList.remove('gm-dropdown-item-hover');
    }
  }, true);

  // 点击菜单外部关闭；延迟注册避免打开菜单的那次点击立即关闭
  instance.outsideTimer = setTimeout(() => {
    instance.outsideTimer = null;
    document.addEventListener('click', instance.onOutsideClick);
  }, 0);

  // Escape 关闭（keydown 不会被打开菜单的 click 触发，可同步注册）
  document.addEventListener('keydown', instance.onKeydown);

  current = instance;
  logDropdown('open', { anchor: anchor.id || anchor.tagName, count: items.length });

  return () => closeMenu(instance, 'api');
}
