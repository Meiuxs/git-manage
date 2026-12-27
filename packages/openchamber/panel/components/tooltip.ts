/**
 * 共享 tooltip 原语
 *
 * 以文档级事件委托接管带 `data-tooltip` 或原生 `title` 的元素：
 * - 悬停延迟显示；键盘聚焦（focus-visible 目标）立即显示；
 * - 原生 title 仅作降级：显示期间临时移除，离开 / 失焦后恢复，避免双重提示；
 * - 显示时挂 `role="tooltip"` 与 `aria-describedby`，读屏可读；
 * - 跟随 `--gm-popup-*` 主题令牌，位置按视口自动上下 / 左右翻转。
 *
 * 元素自身无需逐个绑定监听，动态渲染的菜单、列表与对话框同样生效。
 */

/** tooltip 节点 id（aria-describedby 关联目标） */
export const GM_TOOLTIP_ID = 'gm-tooltip';

/** 悬停延迟（毫秒）：避免扫过界面时闪烁 */
const HOVER_DELAY_MS = 320;

/** 导出供测试与外部文档引用 */
export const GM_TOOLTIP_HOVER_DELAY_MS = HOVER_DELAY_MS;

let tooltipEl: HTMLElement | null = null;
let visibleAnchor: HTMLElement | null = null;
/** 显示期间保存的可恢复属性（title / aria-describedby） */
let savedAttrs: { title: string | null; describedby: string | null } | null = null;
let pendingTimer: number | null = null;
let pendingAnchor: HTMLElement | null = null;
let refCount = 0;
let listenersAttached = false;

/** 取元素当前提示文本：data-tooltip 优先，其次原生 title */
function tooltipTextOf(el: HTMLElement): string {
  const explicit = el.dataset.tooltip;
  if (explicit !== undefined) return explicit.trim();
  return (el.getAttribute('title') ?? '').trim();
}

/** 兼容 jsdom 等未实现布局的环境 */
function boxSize(el: HTMLElement, axis: 'width' | 'height'): number {
  const rect = el.getBoundingClientRect();
  if (axis === 'width') return rect.width || el.offsetWidth || 0;
  return rect.height || el.offsetHeight || 0;
}

/** 确保 tooltip 节点存在并挂在 body 上 */
function ensureTooltip(): HTMLElement {
  if (tooltipEl && tooltipEl.isConnected) return tooltipEl;
  const existing = document.getElementById(GM_TOOLTIP_ID);
  if (existing) {
    tooltipEl = existing;
    return existing;
  }
  const el = document.createElement('div');
  el.id = GM_TOOLTIP_ID;
  el.className = 'gm-tooltip';
  el.setAttribute('role', 'tooltip');
  el.hidden = true;
  document.body.appendChild(el);
  tooltipEl = el;
  return el;
}

/** 按锚点位置定位 tooltip（视口边缘自动翻转） */
function positionTooltip(anchor: HTMLElement, el: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const width = boxSize(el, 'width');
  const height = boxSize(el, 'height');
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const gap = 6;
  const margin = 8;

  let left = rect.left + rect.width / 2 - width / 2;
  if (width > 0) left = Math.max(margin, Math.min(vw - width - margin, left));
  let top = rect.bottom + gap;
  if (height > 0 && top + height > vh - margin) {
    top = Math.max(margin, rect.top - height - gap);
  }
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

/** 立即显示 tooltip（保存并临时移除原生 title） */
function showNow(anchor: HTMLElement, text: string): void {
  const el = ensureTooltip();
  // 同一锚点已显示：只更新位置，避免重复保存属性
  if (visibleAnchor === anchor) {
    el.textContent = text;
    positionTooltip(anchor, el);
    return;
  }
  if (visibleAnchor) hideTooltip();
  const explicit = anchor.dataset.tooltip?.trim();
  const useTitle = !explicit;
  const titleAttr = useTitle ? anchor.getAttribute('title') : null;
  if (useTitle && titleAttr !== null) anchor.removeAttribute('title');
  const prevDescribed = anchor.getAttribute('aria-describedby');
  const tokens = prevDescribed ? prevDescribed.split(/\s+/).filter(Boolean) : [];
  if (!tokens.includes(GM_TOOLTIP_ID)) tokens.push(GM_TOOLTIP_ID);
  anchor.setAttribute('aria-describedby', tokens.join(' '));
  savedAttrs = { title: titleAttr, describedby: prevDescribed };
  visibleAnchor = anchor;
  el.textContent = text;
  el.hidden = false;
  el.dataset.visible = 'true';
  positionTooltip(anchor, el);
}

/** 隐藏 tooltip 并恢复锚点原有属性（幂等） */
export function hideTooltip(): void {
  if (pendingTimer !== null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingAnchor = null;
  const anchor = visibleAnchor;
  if (!anchor) {
    if (tooltipEl) {
      tooltipEl.hidden = true;
      delete tooltipEl.dataset.visible;
      tooltipEl.textContent = '';
    }
    return;
  }
  if (savedAttrs) {
    if (anchor.isConnected) {
      if (savedAttrs.title !== null) anchor.setAttribute('title', savedAttrs.title);
      if (savedAttrs.describedby === null) anchor.removeAttribute('aria-describedby');
      else anchor.setAttribute('aria-describedby', savedAttrs.describedby);
    }
    savedAttrs = null;
  }
  visibleAnchor = null;
  if (tooltipEl) {
    tooltipEl.hidden = true;
    delete tooltipEl.dataset.visible;
    tooltipEl.textContent = '';
  }
}

/** 悬停延迟显示 */
function scheduleShow(anchor: HTMLElement, text: string): void {
  if (pendingTimer !== null) window.clearTimeout(pendingTimer);
  pendingAnchor = anchor;
  pendingTimer = window.setTimeout(() => {
    pendingTimer = null;
    pendingAnchor = null;
    if (anchor.isConnected) showNow(anchor, text);
  }, HOVER_DELAY_MS);
}

/** 找到最近的提示源（data-tooltip 或 title） */
function findAnchor(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>('[data-tooltip], [title]');
}

const onPointerOver = (event: PointerEvent): void => {
  const anchor = findAnchor(event.target);
  if (!anchor) return;
  if (anchor === visibleAnchor || anchor === pendingAnchor) return;
  const text = tooltipTextOf(anchor);
  if (!text) return;
  scheduleShow(anchor, text);
};

const onPointerOut = (event: PointerEvent): void => {
  const related = event.relatedTarget as Node | null;
  if (pendingAnchor) {
    const relatedInPending = related instanceof Node && pendingAnchor.contains(related);
    const targetInPending = event.target instanceof Node && pendingAnchor.contains(event.target);
    if (targetInPending && !relatedInPending) {
      if (pendingTimer !== null) window.clearTimeout(pendingTimer);
      pendingTimer = null;
      pendingAnchor = null;
    }
  }
  if (!visibleAnchor) return;
  const relatedInVisible = related instanceof Node && visibleAnchor.contains(related);
  const targetInVisible = event.target instanceof Node && visibleAnchor.contains(event.target);
  if (targetInVisible && !relatedInVisible) hideTooltip();
};

const onFocusIn = (event: FocusEvent): void => {
  const anchor = findAnchor(event.target);
  if (!anchor) return;
  const text = tooltipTextOf(anchor);
  if (!text) return;
  showNow(anchor, text);
};

const onFocusOut = (event: FocusEvent): void => {
  if (!visibleAnchor) return;
  if (event.target instanceof Node && visibleAnchor.contains(event.target)) hideTooltip();
};

const onKeyDown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') hideTooltip();
};

const onPointerDown = (): void => {
  hideTooltip();
};

const onScrollOrResize = (): void => {
  hideTooltip();
};

/** 挂载文档级委托监听（幂等，按引用计数清理） */
export function initGlobalTooltips(): () => void {
  refCount += 1;
  if (!listenersAttached) {
    listenersAttached = true;
    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerout', onPointerOut, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0 && listenersAttached) {
      listenersAttached = false;
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerout', onPointerOut, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      hideTooltip();
    }
  };
}
