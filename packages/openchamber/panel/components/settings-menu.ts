/**
 * 显示设置菜单
 * 以勾选菜单形式切换提交列表的显示列（作者/日期/哈希）、显示项，
 * 以及图选项（排序方式 / 仅第一父 / 隐藏合并提交）
 * 图选项随每次 git log 请求下发：这里只改状态，由提交列表订阅 logOptions 后按新选项重新拉取
 * 样式与交互参考右键菜单 context-menu：fixed 定位、外部点击关闭、悬停高亮
 */

import { getState, setState, PanelState, createInitialState, LogDisplayOptions } from '../state';
import { defaultLogOptions } from '../state';
import { t } from '../i18n';
import { getIcon } from '../icons';
import { bindMenuKeyboard } from './menu-keyboard';

/** displaySettings 可切换的字段键 */
type DisplaySettingKey = keyof PanelState['displaySettings'];

/** 日志选项（图选项）可切换的字段键 */
export type LogOptionKey = 'sortTopo' | 'firstParent' | 'noMerges';

/** 本地更改显示选项键 */
export type WorkspaceOptionKey = 'ignoreUntrackedFiles';

/** 设置菜单项定义 */
interface SettingsItem {
  /** 状态字段键 */
  key: DisplaySettingKey;
  /** i18n 文案键 */
  labelKey: string;
}

/** 图选项菜单项定义 */
interface LogOptionItem {
  /** 日志选项字段键（sortTopo 表达排序方式是否为拓扑顺序） */
  key: LogOptionKey;
  /** i18n 文案键 */
  labelKey: string;
}

/**
 * 菜单项列表（顺序对齐 IDEA PresentationSettings）
 * 平铺展示，不分「视图/图」标题——IDEA 该菜单本身只有分隔线
 */
const SETTINGS_ITEMS: readonly SettingsItem[] = [
  // 表头列开关（对应 IDEA Toggle Columns）
  { key: 'showAuthor', labelKey: 'settings.showAuthor' },
  { key: 'showDate', labelKey: 'settings.showDate' },
  { key: 'showHash', labelKey: 'settings.showHash' },
  // 表格与提交图显示项
  { key: 'showTagNames', labelKey: 'settings.showTagNames' },
  { key: 'compactReferences', labelKey: 'settings.compactReferences' },
  { key: 'preferCommitDate', labelKey: 'settings.preferCommitDate' },
  { key: 'referencesOnLeft', labelKey: 'settings.referencesOnLeft' },
];

/**
 * 图选项（对应 IDEA 的 Sort By / First Parent / No Merges）
 * 排序只有「提交日期（默认）」与「拓扑顺序」两种，用单个勾选项表达拓扑顺序是否开启；
 * 这些选项改变的是 git log 的查询本身，切换后由提交列表重新拉取
 */
const LOG_OPTION_ITEMS: readonly LogOptionItem[] = [
  { key: 'sortTopo', labelKey: 'settings.sortTopo' },
  { key: 'firstParent', labelKey: 'settings.firstParent' },
  { key: 'noMerges', labelKey: 'settings.noMerges' },
];

/** 本地更改选项（工作区视图过滤） */
const WORKSPACE_OPTION_ITEMS: readonly { key: WorkspaceOptionKey; labelKey: string }[] = [
  { key: 'ignoreUntrackedFiles', labelKey: 'settings.ignoreUntrackedFiles' },
];

/** 判断某个图选项当前是否开启 */
export function isLogOptionChecked(options: LogDisplayOptions, key: LogOptionKey): boolean {
  if (key === 'sortTopo') return options.order === 'topo';
  return options[key];
}

/** 切换一个图选项（返回新对象，不原地修改状态） */
export function toggleLogOption(options: LogDisplayOptions, key: LogOptionKey): LogDisplayOptions {
  switch (key) {
    case 'sortTopo':
      return { ...options, order: options.order === 'topo' ? 'date' : 'topo' };
    case 'firstParent':
      return { ...options, firstParent: !options.firstParent };
    case 'noMerges':
      return { ...options, noMerges: !options.noMerges };
  }
}

/** 当前生效的外部点击关闭监听（保证同时只挂一个） */
let closeHandler: ((ev: MouseEvent) => void) | null = null;
/** 当前菜单的键盘导航清理函数 */
let disposeKeyboard: (() => void) | null = null;
/** 打开设置菜单的触发按钮（关闭时同步 aria-expanded） */
let settingsTrigger: HTMLElement | null = null;

/** 移除外部点击关闭监听 */
function removeCloseHandler(): void {
  if (!closeHandler) return;
  document.removeEventListener('click', closeHandler);
  closeHandler = null;
}

/** 隐藏显示设置菜单（无菜单时安全） */
export function hideSettingsMenu(): void {
  disposeKeyboard?.();
  disposeKeyboard = null;
  removeCloseHandler();
  if (settingsTrigger?.isConnected) settingsTrigger.setAttribute('aria-expanded', 'false');
  settingsTrigger = null;
  const existing = document.getElementById('git-settings-menu');
  if (existing) existing.remove();
}

/**
 * 把菜单内所有勾选指示同步为当前状态
 * @param menu 设置菜单容器
 */
function syncChecks(menu: HTMLElement): void {
  const state = getState();
  for (const item of SETTINGS_ITEMS) {
    const row = menu.querySelector<HTMLElement>(`[data-key="${item.key}"]`);
    const checked = state.displaySettings[item.key];
    setChecked(row, checked);
  }
  for (const item of LOG_OPTION_ITEMS) {
    const row = menu.querySelector<HTMLElement>(`[data-log-key="${item.key}"]`);
    setChecked(row, isLogOptionChecked(state.logOptions, item.key));
  }
  for (const item of WORKSPACE_OPTION_ITEMS) {
    const row = menu.querySelector<HTMLElement>(`[data-workspace-key="${item.key}"]`);
    setChecked(row, state.ignoreUntrackedFiles);
  }
}

/**
 * 同步一行的勾号与 aria-checked（勾号给视力用户，aria-checked 给读屏）
 * @param row 菜单行（缺失时安全跳过）
 * @param checked 是否勾选
 */
function setChecked(row: HTMLElement | null, checked: boolean): void {
  if (!row) return;
  const check = row.querySelector<HTMLElement>('.git-settings-check');
  if (check) {
    check.setAttribute('aria-hidden', 'true');
    check.innerHTML = checked ? getIcon('check').value : '';
  }
  row.setAttribute('aria-checked', checked ? 'true' : 'false');
}

/**
 * 创建一个勾选式菜单行
 * @param attrs 行上的 data-* 属性（data-key 显示设置 / data-log-key 图选项）
 * @param label 文案
 * @returns 行元素
 */
function createToggleRow(attrs: Record<string, string>, label: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'gm-settings-item';
  // menuitemcheckbox：读屏按「可勾选菜单项」播报，勾选态由 aria-checked 同步
  el.setAttribute('role', 'menuitemcheckbox');
  el.setAttribute('aria-checked', 'false');
  for (const [name, value] of Object.entries(attrs)) {
    el.setAttribute(name, value);
  }

  const check = document.createElement('span');
  check.className = 'git-settings-check gm-settings-check';

  const labelEl = document.createElement('span');
  labelEl.textContent = label;

  el.appendChild(check);
  el.appendChild(labelEl);
  return el;
}

/**
 * 显示设置勾选菜单
 * 点击菜单项仅切换状态并刷新勾号，菜单保持打开以便连续切换
 * @param e 触发菜单的鼠标事件（用于确定菜单坐标）
 */
export function showSettingsMenu(e: MouseEvent): void {
  // 先隐藏再创建，保证重复打开只有一个菜单
  hideSettingsMenu();

  const menu = document.createElement('div');
  menu.id = 'git-settings-menu';
  // 主题/几何样式统一在 __styles__/settings-menu.css 的 .gm-settings-menu 里；
  // 内联只保留运行时定位坐标（指针位置）
  menu.className = 'gm-settings-menu gm-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', t('settings.title'));
  // 记录触发按钮并同步展开态（主面板触发的点击事件 target 为按钮本身或其内部节点）
  const trigger = e.target instanceof Element ? e.target.closest<HTMLElement>('button, [role="button"]') : null;
  if (trigger) {
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'true');
    settingsTrigger = trigger;
  }
  menu.style.left = `${e.clientX}px`;
  menu.style.top = `${e.clientY}px`;

  // 标题
  const title = document.createElement('div');
  title.className = 'gm-settings-title';
  title.setAttribute('role', 'presentation');
  title.textContent = t('settings.title');
  menu.appendChild(title);

  // 标题与选项之间的分隔线
  const separator = document.createElement('div');
  separator.className = 'gm-settings-sep';
  separator.setAttribute('role', 'separator');
  menu.appendChild(separator);

  // 平铺渲染：与 IDEA 一致，仅在「列开关」与「显示项」之间加分隔线
  for (const [index, item] of SETTINGS_ITEMS.entries()) {
    // 前三项为表头列开关，之后为表格/图显示项，中间插分隔线
    if (index === 3) {
      const midSep = document.createElement('div');
      midSep.className = 'gm-settings-sep';
      midSep.setAttribute('role', 'separator');
      menu.appendChild(midSep);
    }
    menu.appendChild(createToggleRow({ 'data-key': item.key }, t(item.labelKey)));
  }

  // 图选项：显示项之后单独一组（分隔线隔开），用 data-log-key 与显示设置项区分
  const graphSep = document.createElement('div');
  graphSep.className = 'gm-settings-sep';
  graphSep.setAttribute('role', 'separator');
  menu.appendChild(graphSep);
  for (const item of LOG_OPTION_ITEMS) {
    menu.appendChild(createToggleRow({ 'data-log-key': item.key }, t(item.labelKey)));
  }

  // 本地更改：独立分组（分隔线隔开），不影响提交列表
  const workspaceSep = document.createElement('div');
  workspaceSep.className = 'gm-settings-sep';
  workspaceSep.setAttribute('role', 'separator');
  menu.appendChild(workspaceSep);
  for (const item of WORKSPACE_OPTION_ITEMS) {
    menu.appendChild(createToggleRow({ 'data-workspace-key': item.key }, t(item.labelKey)));
  }

  const resetSep = document.createElement('div');
  resetSep.className = 'gm-settings-sep';
  resetSep.setAttribute('role', 'separator');
  menu.appendChild(resetSep);
  const resetItem = document.createElement('div');
  resetItem.className = 'gm-settings-item gm-settings-item-reset';
  resetItem.dataset.action = 'reset-defaults';
  resetItem.setAttribute('role', 'menuitem');
  resetItem.textContent = t('settings.resetDefaults');
  menu.appendChild(resetItem);

  syncChecks(menu);
  document.body.appendChild(menu);

  disposeKeyboard = bindMenuKeyboard({
    container: menu,
    itemSelector: '.gm-settings-item',
    onClose: hideSettingsMenu,
  });

  // 悬停高亮（仅开关项，标题与分隔线不响应）
  menu.addEventListener('mouseenter', (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu && isInteractiveRow(target)) {
      target.classList.add('gm-settings-item-hover');
    }
  }, true);

  menu.addEventListener('mouseleave', (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu && isInteractiveRow(target)) {
      target.classList.remove('gm-settings-item-hover');
    }
  }, true);

  // 点击开关项：切换状态并刷新勾号，菜单保持打开
  menu.addEventListener('click', (ev) => {
    const target = (ev.target as HTMLElement).closest('div') as HTMLElement | null;
    if (!target || target.parentElement !== menu) return;
    if (target.dataset.action === 'reset-defaults') {
      setState(s => {
        s.displaySettings = { ...createInitialState().displaySettings };
        s.sortMode = 'default';
        s.logOptions = defaultLogOptions();
        s.ignoreUntrackedFiles = false;
      });
      syncChecks(menu);
      return;
    }
    const workspaceKey = target.dataset.workspaceKey as WorkspaceOptionKey | undefined;
    if (workspaceKey === 'ignoreUntrackedFiles') {
      setState(s => {
        s.ignoreUntrackedFiles = !s.ignoreUntrackedFiles;
      });
      syncChecks(menu);
      return;
    }
    const logKey = target.dataset.logKey as LogOptionKey | undefined;
    if (logKey) {
      setState(s => {
        s.logOptions = toggleLogOption(s.logOptions, logKey);
      });
      syncChecks(menu);
      return;
    }
    const key = target.dataset.key as DisplaySettingKey | undefined;
    if (!key) return;
    setState(s => {
      s.displaySettings[key] = !s.displaySettings[key];
    });
    syncChecks(menu);
  });

  // 点击菜单外部关闭；延迟注册避免触发菜单的那次点击立即关闭菜单
  const handler = (ev: MouseEvent): void => {
    if (!menu.isConnected) {
      // 旧菜单已被替换：仅自清理，避免残留监听误关新菜单
      document.removeEventListener('click', handler);
      return;
    }
    if (!menu.contains(ev.target as Node)) {
      hideSettingsMenu();
    }
  };
  closeHandler = handler;
  setTimeout(() => document.addEventListener('click', handler), 0);
}

/** 判断菜单直接子元素是否为可交互行（显示设置项 / 图选项 / 恢复默认） */
function isInteractiveRow(target: HTMLElement): boolean {
  return Boolean(target.dataset.key || target.dataset.logKey || target.dataset.workspaceKey || target.dataset.action);
}
