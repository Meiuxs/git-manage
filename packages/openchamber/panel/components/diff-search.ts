/**
 * 差异内容查找（Ctrl/Cmd+F）
 *
 * 在统一/并排差异行上做文本或正则匹配，支持命中计数、上一个/下一个、
 * 大小写敏感与高亮当前命中。搜索状态由各差异视图（内联预览 / 工作区预览 /
 * 大窗口）持有，组件只负责查找条 DOM 与命中导航。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import type { DiffLine } from '../state';

/** 单次搜索最多收集的命中数，避免超长文件/宽泛正则拖慢界面 */
const MAX_DIFF_SEARCH_MATCHES = 2000;

/** 查找条件 */
export interface DiffSearchQuery {
  /** 查找文本（正则模式下为表达式） */
  query: string;
  /** 大小写敏感 */
  caseSensitive: boolean;
  /** 正则表达式模式 */
  regex: boolean;
}

/** 查找状态（含当前命中下标） */
export interface DiffSearchState extends DiffSearchQuery {
  /** 当前命中在全部命中中的下标（0 起） */
  activeIndex: number;
}

/** 单条命中（按行下标 + 字符区间） */
export interface DiffSearchMatch {
  /** 在传入 lines 数组中的行下标 */
  lineIndex: number;
  /** 命中起始字符偏移（含） */
  start: number;
  /** 命中结束字符偏移（不含） */
  end: number;
}

/** 查找结果 */
export interface DiffSearchResult {
  /** 按行顺序排列的命中 */
  matches: DiffSearchMatch[];
  /** 正则表达式非法时为 true（此时无命中，不抛错） */
  invalid: boolean;
}

/** 渲染差异行时传入的查找选项 */
export interface DiffSearchRenderOptions extends DiffSearchQuery {
  /** 当前高亮的命中下标 */
  activeIndex: number;
}

/** 单行上的命中区间（携带全局下标，用于标记当前命中） */
export interface DiffSearchLineMatch {
  start: number;
  end: number;
  index: number;
}

/**
 * 在差异行中查找文本
 * @param lines 差异行
 * @param query 查找条件
 * @returns 命中列表与正则是否非法
 */
export function computeDiffMatches(lines: DiffLine[], query: DiffSearchQuery): DiffSearchResult {
  if (!query.query) return { matches: [], invalid: false };
  let pattern: RegExp;
  try {
    const source = query.regex
      ? query.query
      : query.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = new RegExp(source, query.caseSensitive ? 'g' : 'gi');
  } catch {
    return { matches: [], invalid: true };
  }

  const matches: DiffSearchMatch[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    if (matches.length >= MAX_DIFF_SEARCH_MATCHES) break;
    const content = lines[lineIndex]!.content;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        if (pattern.lastIndex > content.length) break;
        continue;
      }
      matches.push({ lineIndex, start: match.index, end: match.index + match[0].length });
      if (matches.length >= MAX_DIFF_SEARCH_MATCHES) break;
    }
  }
  return { matches, invalid: false };
}

/**
 * 按 DiffLine 对象归并命中区间（并排行左右两侧共享同一行对象）
 * @param lines 差异行
 * @param matches 命中列表
 * @returns 每行对应的命中区间
 */
export function indexMatchesByLine(
  lines: DiffLine[],
  matches: DiffSearchMatch[],
): Map<DiffLine, DiffSearchLineMatch[]> {
  const map = new Map<DiffLine, DiffSearchLineMatch[]>();
  matches.forEach((match, index) => {
    const line = lines[match.lineIndex];
    if (!line) return;
    const list = map.get(line);
    const entry = { start: match.start, end: match.end, index };
    if (list) list.push(entry);
    else map.set(line, [entry]);
  });
  return map;
}

/** 查找条回调与依赖 */
export interface DiffSearchControllerOptions {
  /** 读取当前展示的差异行 */
  getLines: () => DiffLine[];
  /** 读取当前差异内容容器（滚动到命中） */
  getContent: () => HTMLElement | null;
  /** 高亮条件变化时重绘差异内容 */
  rerender: () => void;
  /** 关闭查找条回调（可选，用于归还焦点等） */
  onClose?: () => void;
}

/** 查找条控制器 */
export interface DiffSearchController {
  /** 查找条 DOM（由调用方挂到预览容器内） */
  element: HTMLElement;
  /** 打开并聚焦查找输入框 */
  open: () => void;
  /** 关闭查找条并清除高亮 */
  close: () => void;
  /** 是否打开 */
  isOpen: () => boolean;
  /** 当前查找状态 */
  state: () => DiffSearchState;
  /** 渲染差异行时应传入的查找选项（未打开/空查询返回 null） */
  renderOptions: () => DiffSearchRenderOptions | null;
  /**
   * 重新计算命中并同步计数/当前命中高亮
   * @param scroll 是否把当前命中滚动到可视区
   */
  refresh: (scroll?: boolean) => void;
  /** 释放监听与状态 */
  dispose: () => void;
}

/**
 * 创建差异查找条控制器
 * @param options 行数据读取与重绘回调
 * @returns 控制器句柄
 */
export function createDiffSearchController(options: DiffSearchControllerOptions): DiffSearchController {
  let open = false;
  let disposed = false;
  let total = 0;
  let invalid = false;
  let focusReturn: HTMLElement | null = null;
  const searchState: DiffSearchState = {
    query: '',
    caseSensitive: false,
    regex: false,
    activeIndex: 0,
  };

  const element = html`
    <div class="gm-diff-search-bar" role="search" aria-label="${t('file.searchInDiff')}" hidden>
      <span class="gm-diff-search-icon" aria-hidden="true">${getIcon('search')}</span>
      <input type="search" class="gm-diff-search-input" data-role="search-input"
        placeholder="${t('file.searchPlaceholder')}" aria-label="${t('file.searchPlaceholder')}"
        spellcheck="false" autocomplete="off" />
      <button type="button" class="gm-diff-search-toggle" data-role="search-case"
        aria-pressed="false" title="${t('file.searchCaseSensitive')}"
        aria-label="${t('file.searchCaseSensitive')}">Aa</button>
      <button type="button" class="gm-diff-search-toggle" data-role="search-regex"
        aria-pressed="false" title="${t('file.searchRegex')}"
        aria-label="${t('file.searchRegex')}">.*</button>
      <span class="gm-diff-search-count" data-role="search-count" aria-live="polite">0/0</span>
      <button type="button" class="gm-diff-search-btn" data-role="search-prev"
        title="${t('file.searchPrev')}" aria-label="${t('file.searchPrev')}">${getIcon('arrowUp')}</button>
      <button type="button" class="gm-diff-search-btn" data-role="search-next"
        title="${t('file.searchNext')}" aria-label="${t('file.searchNext')}">${getIcon('arrowDown')}</button>
      <button type="button" class="gm-diff-search-btn" data-role="search-close"
        title="${t('file.searchClose')}" aria-label="${t('file.searchClose')}">${getIcon('close')}</button>
    </div>
  `;
  const input = element.querySelector<HTMLInputElement>('[data-role="search-input"]')!;
  const caseBtn = element.querySelector<HTMLButtonElement>('[data-role="search-case"]')!;
  const regexBtn = element.querySelector<HTMLButtonElement>('[data-role="search-regex"]')!;
  const countEl = element.querySelector<HTMLElement>('[data-role="search-count"]')!;
  const prevBtn = element.querySelector<HTMLButtonElement>('[data-role="search-prev"]')!;
  const nextBtn = element.querySelector<HTMLButtonElement>('[data-role="search-next"]')!;
  const closeBtn = element.querySelector<HTMLButtonElement>('[data-role="search-close"]')!;

  /** 刷新计数与非法正则提示 */
  const updateCount = (): void => {
    countEl.textContent = `${total > 0 ? searchState.activeIndex + 1 : 0}/${total}`;
    input.classList.toggle('gm-diff-search-input--invalid', invalid);
    prevBtn.disabled = total === 0;
    nextBtn.disabled = total === 0;
  };

  /** 刷新命中高亮并可选滚动到当前命中 */
  const refresh = (scroll = false): void => {
    if (disposed) return;
    if (!open || searchState.query.length === 0) {
      total = 0;
      invalid = false;
      searchState.activeIndex = 0;
      updateCount();
      return;
    }
    const result = computeDiffMatches(options.getLines(), searchState);
    total = result.matches.length;
    invalid = result.invalid;
    if (total === 0) {
      searchState.activeIndex = 0;
    } else if (searchState.activeIndex >= total) {
      searchState.activeIndex = 0;
    } else if (searchState.activeIndex < 0) {
      searchState.activeIndex = total - 1;
    }
    updateCount();
    const content = options.getContent();
    if (!content) return;
    let activeElement: HTMLElement | null = null;
    content.querySelectorAll<HTMLElement>('[data-diff-match-index]').forEach((el) => {
      const active = Number(el.getAttribute('data-diff-match-index')) === searchState.activeIndex;
      el.classList.toggle('gm-diff-search-hit-active', active);
      if (active && !activeElement) activeElement = el;
    });
    if (scroll && activeElement) {
      (activeElement as HTMLElement).scrollIntoView?.({ block: 'center', inline: 'nearest' });
    }
  };

  /** 查询条件变化：回到第一个命中并重绘高亮 */
  const applyQueryChange = (): void => {
    searchState.activeIndex = 0;
    options.rerender();
    refresh(true);
  };

  /** 切换到上/下一个命中 */
  const step = (delta: number): void => {
    if (total <= 0) return;
    searchState.activeIndex = (searchState.activeIndex + delta + total) % total;
    refresh(true);
  };

  const openBar = (): void => {
    if (disposed || open) {
      input.focus();
      input.select();
      return;
    }
    focusReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open = true;
    element.hidden = false;
    input.focus();
    input.select();
    if (searchState.query.length > 0) {
      options.rerender();
      refresh(true);
    } else {
      refresh(false);
    }
  };

  const closeBar = (): void => {
    if (!open) return;
    open = false;
    element.hidden = true;
    total = 0;
    invalid = false;
    searchState.activeIndex = 0;
    input.classList.remove('gm-diff-search-input--invalid');
    updateCount();
    options.rerender();
    options.onClose?.();
    if (focusReturn && focusReturn.isConnected) {
      focusReturn.focus({ preventScroll: true });
    }
    focusReturn = null;
  };

  input.addEventListener('input', () => {
    searchState.query = input.value;
    applyQueryChange();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      step(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeBar();
    }
  });
  // 按钮获得焦点时按 Esc 同样只关闭查找条，不关闭大窗口/触发其他 Esc 动作
  element.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeBar();
    }
  });
  caseBtn.addEventListener('click', () => {
    searchState.caseSensitive = !searchState.caseSensitive;
    caseBtn.setAttribute('aria-pressed', searchState.caseSensitive ? 'true' : 'false');
    applyQueryChange();
  });
  regexBtn.addEventListener('click', () => {
    searchState.regex = !searchState.regex;
    regexBtn.setAttribute('aria-pressed', searchState.regex ? 'true' : 'false');
    applyQueryChange();
  });
  prevBtn.addEventListener('click', () => step(-1));
  nextBtn.addEventListener('click', () => step(1));
  closeBtn.addEventListener('click', () => closeBar());

  return {
    element,
    open: openBar,
    close: closeBar,
    isOpen: () => open,
    state: () => ({ ...searchState }),
    renderOptions: () => (open && searchState.query.length > 0 ? { ...searchState } : null),
    refresh,
    dispose: () => {
      disposed = true;
      element.remove();
    },
  };
}
