/**
 * SVG 图标定义
 *
 * 统一图标规范：16×16 网格、1.5px 描边、圆头圆角、currentColor 继承颜色。
 * 仅收藏星（favorite）等表示「已激活」的状态图标使用实心填充，
 * 其余图标一律使用同一套线性描边，避免线宽、端点与填充风格混杂。
 * 所有 SVG 均为装饰性（aria-hidden + focusable="false"），语义由按钮文案/aria-label 承担。
 */

import { raw, type RawHtml } from './html';

/** 图标类型定义 */
export interface Icon {
  svg: string;
  width?: number;
  height?: number;
}

/** 线性图标根属性：统一网格、描边宽度、端点与圆角 */
const LINE_ROOT = [
  'width="16"',
  'height="16"',
  'viewBox="0 0 16 16"',
  'fill="none"',
  'stroke="currentColor"',
  'stroke-width="1.5"',
  'stroke-linecap="round"',
  'stroke-linejoin="round"',
  'xmlns="http://www.w3.org/2000/svg"',
  'aria-hidden="true"',
  'focusable="false"',
].join(' ');

/** 把统一的线性图标路径包装为完整 SVG */
function lineIcon(body: string): Icon {
  return { svg: `<svg ${LINE_ROOT}>${body}</svg>` };
}

/** 分支主干 + 分叉节点（全仓通用的分支语义图标） */
const BRANCH_BODY = [
  '<circle cx="4.5" cy="3.5" r="1.75"/>',
  '<circle cx="4.5" cy="12.5" r="1.75"/>',
  '<circle cx="11.5" cy="4.5" r="1.75"/>',
  '<path d="M4.5 5.25v5.5"/>',
  '<path d="M11.5 6.25c0 2.6-2 3.9-5.25 3.9H4.5"/>',
].join('');

/** 双向交换箭头（与当前分支比较） */
const COMPARE_BODY = [
  '<path d="M3.25 5.25h9.5M10 2.5l2.75 2.75L10 8"/>',
  '<path d="M12.75 10.75h-9.5M6 8l-2.75 2.75L6 13.5"/>',
].join('');

/** 垃圾桶（删除分支 / 丢弃本地更改） */
const TRASH_BODY = [
  '<path d="M2.75 4.25h10.5"/>',
  '<path d="M6 4.25V2.9c0-.36.29-.65.65-.65h2.7c.36 0 .65.29.65.65v1.35"/>',
  '<path d="M4.5 4.25l.6 8.15c.04.5.45.88.95.88h3.9c.5 0 .91-.38.95-.88l.6-8.15"/>',
  '<path d="M6.5 6.75v3.75M9.5 6.75v3.75"/>',
].join('');

/** 齿轮（设置）：八齿轮廓 + 中心圆 */
const GEAR_BODY = [
  '<path d="M14.24 7.11 14.24 8.89 12.42 9.28 12.03 10.22 13.04 11.78 11.78 13.04 10.22 12.03 9.28 12.42 8.89 14.24 7.11 14.24 6.72 12.42 5.78 12.03 4.22 13.04 2.96 11.78 3.97 10.22 3.58 9.28 1.76 8.89 1.76 7.11 3.58 6.72 3.97 5.78 2.96 4.22 4.22 2.96 5.78 3.97 6.72 3.58 7.11 1.76 8.89 1.76 9.28 3.58 10.22 3.97 11.78 2.96 13.04 4.22 12.03 5.78 12.42 6.72Z"/>',
  '<circle cx="8" cy="8" r="2.15"/>',
].join('');

/** 图标集合 */
export const ICONS: Record<string, Icon> = {
  // 隐藏分支面板 (←)：分支面板展开时显示，点击可收起
  hideBranches: lineIcon('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
  // 显示分支面板 (>)：分支面板隐藏时显示，点击可展开
  showBranches: lineIcon('<path d="M6 3.5 10.5 8 6 12.5"/>'),
  // 折叠箭头（树形行）
  chevronRight: lineIcon('<path d="M6 3.5 10.5 8 6 12.5"/>'),
  chevronDown: lineIcon('<path d="M4 6.25 8 10.25 12 6.25"/>'),
  // 删除所选分支（垃圾桶）
  deleteBranch: lineIcon(TRASH_BODY),
  // 与当前分支比较（双向交换箭头）
  compareBranch: lineIcon(COMPARE_BODY),
  // 新建分支（分支 + 加号）
  newBranch: lineIcon([
    '<circle cx="4.5" cy="4" r="1.5"/>',
    '<circle cx="4.5" cy="12" r="1.5"/>',
    '<path d="M4.5 5.5v5"/>',
    '<path d="M4.5 9.75c0-1.75 1.35-2.75 3.2-2.75h1.3"/>',
    '<path d="M12 3v5M9.5 5.5h5"/>',
  ].join('')),
  // 签出分支（进入分支 / 切换）
  checkout: lineIcon([
    '<path d="M9.25 3h2.25c.69 0 1.25.56 1.25 1.25v7.5c0 .69-.56 1.25-1.25 1.25H9.25"/>',
    '<path d="M3 8h7.5M7.75 5.25 10.5 8l-2.75 2.75"/>',
  ].join('')),
  // 删除分支 (trash)
  delete: lineIcon(TRASH_BODY),
  // 更新所选（与签出共用进入/切换语义）
  updateSelected: lineIcon([
    '<path d="M9.25 3h2.25c.69 0 1.25.56 1.25 1.25v7.5c0 .69-.56 1.25-1.25 1.25H9.25"/>',
    '<path d="M3 8h7.5M7.75 5.25 10.5 8l-2.75 2.75"/>',
  ].join('')),
  // 刷新 (单环箭头)
  refresh: lineIcon([
    '<path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.72"/>',
    '<path d="M13.25 2.75v3h-3"/>',
  ].join('')),
  // 收藏（已收藏实心星）
  favorite: lineIcon(
    '<path fill="currentColor" stroke="none" d="M8 1.9l1.87 3.79 4.18.61-3.03 2.95.72 4.16L8 11.45l-3.74 1.96.72-4.16L1.95 6.3l4.18-.61L8 1.9Z"/>',
  ),
  // 未收藏（描边星）
  favoriteOutline: lineIcon(
    '<path d="M8 2.1l1.8 3.64 4.02.59-2.91 2.83.69 4L8 11.28l-3.6 1.88.69-4-2.91-2.83 4.02-.59L8 2.1Z"/>',
  ),
  // 用户 / 我的分支
  user: lineIcon([
    '<circle cx="8" cy="5.25" r="2.5"/>',
    '<path d="M2.75 13.25c.6-2.4 2.5-3.75 5.25-3.75s4.65 1.35 5.25 3.75"/>',
  ].join('')),
  // 贮藏（档案盒）
  stash: lineIcon([
    '<rect x="2.25" y="2.75" width="11.5" height="3" rx="1"/>',
    '<path d="M3.25 5.75v6.1c0 .74.6 1.35 1.35 1.35h6.8c.75 0 1.35-.6 1.35-1.35v-6.1"/>',
    '<path d="M6.25 8.5h3.5"/>',
  ].join('')),
  // 设置（齿轮）
  settings: lineIcon(GEAR_BODY),
  // 暂停 / 继续自动刷新（线性媒体控制）
  pause: lineIcon([
    '<rect x="4.5" y="3" width="2" height="10" rx="1"/>',
    '<rect x="9.5" y="3" width="2" height="10" rx="1"/>',
  ].join('')),
  play: lineIcon('<path d="M5.5 3.75 12 8l-6.5 4.25V3.75Z"/>'),
  // 全部展开 / 折叠全部
  expandAll: lineIcon('<path d="M4.5 5.25 8 1.75l3.5 3.5M4.5 10.75 8 14.25l3.5-3.5"/>'),
  collapseAll: lineIcon('<path d="M4.5 2.25 8 5.75l3.5-3.5M4.5 13.75 8 10.25l3.5 3.5"/>'),
  // Cherry-pick（两个提交节点 + 挑拣箭头）
  cherryPick: lineIcon([
    '<circle cx="4.5" cy="11.25" r="1.75"/>',
    '<circle cx="11.5" cy="11.25" r="1.75"/>',
    '<path d="M4.5 9.5V7.25c0-1.8 1.45-3.25 3.25-3.25h2.25"/>',
    '<path d="M8.75 2.5 10.5 4 8.75 5.5"/>',
  ].join('')),
  // 获取远程更新（云 + 下载箭头）
  fetch: lineIcon([
    '<path d="M4.75 12h6.65a2.7 2.7 0 0 0 .4-5.38 4.15 4.15 0 0 0-7.8-1.2A3.25 3.25 0 0 0 4.75 12Z"/>',
    '<path d="M8 7.1v3.3M6.5 8.9 8 10.4l1.5-1.5"/>',
  ].join('')),
  // 在日志中定位所选分支（定位准星）
  locate: lineIcon([
    '<circle cx="8" cy="8" r="4.5"/>',
    '<path d="M8 1.75v2.5M8 11.75v2.5M1.75 8h2.5M11.75 8h2.5"/>',
    '<circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none"/>',
  ].join('')),
  // 排序（升序/降序双箭头）
  sort: lineIcon([
    '<path d="M4 2.75v10.5M1.75 11 4 13.25 6.25 11"/>',
    '<path d="M12 13.25V2.75M9.75 5 12 2.75 14.25 5"/>',
  ].join('')),
  // 远程（地球）
  remote: lineIcon([
    '<circle cx="8" cy="8" r="5.5"/>',
    '<path d="M2.5 8h11"/>',
    '<path d="M8 2.5c1.6 1.6 2.4 3.4 2.4 5.5S9.6 12.9 8 13.5c-1.6-1.6-2.4-3.4-2.4-5.5S6.4 4.1 8 2.5Z"/>',
  ].join('')),
  // Pull（下载到本地）
  pull: lineIcon('<path d="M8 2.75v8.5M4.75 8.25 8 11.5l3.25-3.25M2.5 13.5h11"/>'),
  // Push（上传到远端）
  push: lineIcon('<path d="M8 11.25v-8.5M4.75 5.5 8 2.25l3.25 3.25M2.5 13.5h11"/>'),
  // 关闭（统一网格）
  close: lineIcon('<path d="M4 4l8 8M12 4l-8 8"/>'),
  // 更多选项（三个圆点；填充仅用于几何点）
  more: lineIcon(
    '<circle cx="8" cy="3.5" r="1.15" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none"/><circle cx="8" cy="12.5" r="1.15" fill="currentColor" stroke="none"/>',
  ),
  // 正则（.* 的字形化表达）
  regex: lineIcon([
    '<circle cx="3.5" cy="11" r="1" fill="currentColor" stroke="none"/>',
    '<path d="M8.5 4.25v5.5M6.1 5.6l4.8 2.8M10.9 5.6l-4.8 2.8"/>',
    '<circle cx="12.5" cy="11" r="1" fill="currentColor" stroke="none"/>',
  ].join('')),
  // 符号跳转（代码大括号 + 定位箭头）
  symbols: lineIcon([
    '<path d="M5.5 2.5C4.1 2.5 3.5 3.1 3.5 4.5v1.7c0 .9-.5 1.5-1.5 1.8 1 .3 1.5.9 1.5 1.8v1.7c0 1.4.6 2 2 2"/>',
    '<path d="M10.5 2.5c1.4 0 2 .6 2 2v1.7c0 .9.5 1.5 1.5 1.8-1 .3-1.5.9-1.5 1.8v1.7c0 1.4-.6 2-2 2"/>',
    '<path d="M6.2 8h3.2M8.1 6.4 9.7 8 8.1 9.6"/>',
  ].join('')),
  // 搜索（放大镜）
  search: lineIcon('<circle cx="7" cy="7" r="4.5"/><path d="M10.35 10.35 13.75 13.75"/>'),
  // 当前分支 / 完成（对勾）
  currentBranch: lineIcon('<path d="M3.25 8.25 6.5 11.5 12.75 4.5"/>'),
  check: lineIcon('<path d="M3.25 8.25 6.5 11.5 12.75 4.5"/>'),
  // 未推送 / 未拉取（小箭头）
  unpushed: lineIcon('<path d="M8 13V3M4.5 6.5 8 3l3.5 3.5"/>'),
  unpulled: lineIcon('<path d="M8 3v10M4.5 9.5 8 13l3.5-3.5"/>'),
  // 本地 / 远程分支（统一分支语义）
  localBranch: lineIcon(BRANCH_BODY),
  remoteBranch: lineIcon(BRANCH_BODY),
  // 标签
  tag: lineIcon([
    '<path d="M2.75 3.25v4.1l5.9 5.9a1.6 1.6 0 0 0 2.26 0l1.84-1.84a1.6 1.6 0 0 0 0-2.26l-5.9-5.9H2.75Z"/>',
    '<circle cx="5.5" cy="6" r="0.9" fill="currentColor" stroke="none"/>',
  ].join('')),
  // 文件夹
  folder: lineIcon(
    '<path d="M2.25 4.5c0-.7.56-1.25 1.25-1.25h2.85c.38 0 .75.17 1 .47l.7.88h4.45c.69 0 1.25.56 1.25 1.25v5.4c0 .69-.56 1.25-1.25 1.25h-9c-.69 0-1.25-.56-1.25-1.25V4.5Z"/>',
  ),
  // 加载中（旋转射线）
  loading: {
    svg: `<svg ${LINE_ROOT}><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4"><animateTransform attributeName="transform" type="rotate" from="0 8 8" to="360 8 8" dur="1s" repeatCount="indefinite"/></path></svg>`,
  },
  // 下载
  download: lineIcon('<path d="M8 2.75v8.5M4.75 8.25 8 11.5l3.25-3.25M2.5 13.5h11"/>'),
  // 对比
  compare: lineIcon(COMPARE_BODY),
  // 分支（统一分支节点线稿）
  branchIcon: lineIcon(BRANCH_BODY),
  // 合并（分支汇合）
  merge: lineIcon([
    '<circle cx="4" cy="3.5" r="1.5"/>',
    '<circle cx="4" cy="12.5" r="1.5"/>',
    '<circle cx="12" cy="12.5" r="1.5"/>',
    '<path d="M4 5v6"/>',
    '<path d="M4 8.75c0-1.65 1.35-2.75 3-2.75h1.5a3.5 3.5 0 0 1 3.5 3.5v1.25"/>',
  ].join('')),
  // 完成/干净（圆环对勾）
  checkCircle: lineIcon(
    '<circle cx="8" cy="8" r="5.75"/><path d="M5.15 8.15 7.1 10.1l3.75-4.2"/>',
  ),
  // 编辑源文件（铅笔）
  editSource: lineIcon([
    '<path d="M10.95 2.9a1.55 1.55 0 0 1 2.2 2.2L6 12.25l-3.25.9.9-3.25 7.3-7Z"/>',
    '<path d="M9.5 4.35l2.15 2.15"/>',
  ].join('')),
  // 复制（双层圆角方框）
  copy: lineIcon([
    '<rect x="5.25" y="5.25" width="8.25" height="8.25" rx="1.5"/>',
    '<path d="M10.75 5.25V3.5c0-.83-.67-1.5-1.5-1.5H3.5c-.83 0-1.5.67-1.5 1.5v5.75c0 .83.67 1.5 1.5 1.5h1.75"/>',
  ].join('')),
  // 本地更改（文档 + 改动行）
  changes: lineIcon([
    '<path d="M4.25 2.25h5.15l3.35 3.35v7.15c0 .83-.67 1.5-1.5 1.5h-7c-.83 0-1.5-.67-1.5-1.5v-9c0-.83.67-1.5 1.5-1.5Z"/>',
    '<path d="M9.4 2.25v3.35h3.35"/>',
    '<path d="M5.75 8.5h4.5M5.75 11h2.75"/>',
  ].join('')),
  // 提交历史（带回转箭头的时钟）
  history: lineIcon([
    '<path d="M2.5 8a5.5 5.5 0 1 0 1.7-3.98L2.5 5.75"/>',
    '<path d="M2.5 2.75v3h3"/>',
    '<path d="M8 5.25V8l1.9 1.25"/>',
  ].join('')),
  // 图形 (graph)
  graph: lineIcon([
    '<circle cx="4" cy="4" r="1.75"/>',
    '<circle cx="4" cy="12" r="1.75"/>',
    '<circle cx="12" cy="8" r="1.75"/>',
    '<path d="M4 5.75v4.5M5.6 4.9h1.8c1.2 0 1.9.8 2.6 1.9l.4.7M5.6 11.1h1.8c1.2 0 1.9-.8 2.6-1.9l.4-.7"/>',
  ].join('')),
  // 设置齿轮 (gearSettings)
  gearSettings: lineIcon(GEAR_BODY),
  // 跳转到引用
  goToRef: lineIcon('<path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5"/>'),
  // 返回箭头（回到会话项目）
  returnArrow: lineIcon([
    '<path d="M6.75 3.25 3 7l3.75 3.75"/>',
    '<path d="M3 7h6.25A3.75 3.75 0 0 1 13 10.75v1.5"/>',
  ].join('')),
  // 新增（文件行暂存 / 新建贮藏）
  plus: lineIcon('<path d="M8 3.25v9.5M3.25 8h9.5"/>'),
  // 移除（文件行取消暂存）
  minus: lineIcon('<path d="M3.25 8h9.5"/>'),
  // 锁定（worktree 锁定标记）
  lock: lineIcon([
    '<rect x="3.25" y="7" width="9.5" height="6.75" rx="1.5"/>',
    '<path d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7"/>',
    '<path d="M8 10v1.35"/>',
  ].join('')),
  // 帮助（圆圈问号）
  help: lineIcon([
    '<circle cx="8" cy="8" r="5.75"/>',
    '<path d="M6.2 6.15a1.9 1.9 0 1 1 2.85 1.65c-.7.42-.95.8-.95 1.55"/>',
    '<path d="M8 11.45v.01"/>',
  ].join('')),
  // 文件内/列表导航箭头
  arrowUp: lineIcon('<path d="M8 13V3M3.75 7.25 8 3l4.25 4.25"/>'),
  arrowDown: lineIcon('<path d="M8 3v10M3.75 8.75 8 13l4.25-4.25"/>'),
  arrowLeft: lineIcon('<path d="M13 8H3M7.25 3.75 3 8l4.25 4.25"/>'),
  arrowRight: lineIcon('<path d="M3 8h10M8.75 3.75 13 8l-4.25 4.25"/>'),
  // 差异大窗口放大 / 还原
  expandWindow: lineIcon([
    '<path d="M10 2.25h3.75V6M13.75 2.25 9.5 6.5"/>',
    '<path d="M6 13.75H2.25V10M2.25 13.75 6.5 9.5"/>',
  ].join('')),
  restoreWindow: lineIcon([
    '<path d="M2.75 9.5h4v4M2.75 13.25 6.75 9.2"/>',
    '<path d="M13.25 6.5h-4v-4M13.25 2.75 9.25 6.8"/>',
  ].join('')),
};

/**
 * 获取图标 HTML 字符串（已标记为可信，供 html 模板原样插入）
 */
export function getIcon(name: string): RawHtml {
  return raw(ICONS[name]?.svg ?? '');
}

/**
 * 创建图标元素
 */
export function createIconElement(name: string): HTMLElement {
  const icon = ICONS[name];
  if (!icon) {
    const span = document.createElement('span');
    span.textContent = '?';
    return span;
  }

  const div = document.createElement('div');
  div.innerHTML = icon.svg;
  div.style.display = 'inline-flex';
  div.style.alignItems = 'center';
  div.style.justifyContent = 'center';

  const svg = div.firstElementChild as SVGElement;
  if (svg) {
    svg.style.width = `${icon.width ?? 16}px`;
    svg.style.height = `${icon.height ?? 16}px`;
  }

  return div;
}
