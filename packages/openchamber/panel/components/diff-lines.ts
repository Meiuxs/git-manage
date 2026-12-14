/**
 * 差异行渲染
 * 侧栏内联预览、大窗口与分支比较视图共用同一套行 DOM 与语法高亮。
 *
 * 支持两种布局：
 * - unified：IntelliJ 风格的单列统一差异（旧/新行号并列在左侧）
 * - split：GitLab 风格的并排差异（左侧旧版本、右侧新版本，按行配对）
 */

import { html } from '../html';
import type { DiffLine } from '../state';
import { tokenize } from '../syntax';
import { t } from '../i18n';

/** 折叠未变更区块时，变更点前后保留的上下文行数 */
const CONTEXT_LINES = 3;

/** 并排列中行号列的宽度（与 styles.css 的 .gm-split-diff 保持一致） */
const SPLIT_NUM_WIDTH = 44;

/** 等待测量列宽的并排容器（合并同一轮内的多次请求） */
const pendingSplitMeasure = new Set<HTMLElement>();
let splitMeasureScheduled = false;

/** 差异布局 */
export type DiffLayout = 'unified' | 'split';

/** 并排差异的一行：左右两侧可以各自缺失 */
export interface SplitDiffRow {
  /** 上下文行（两侧共用同一行）或变更行 */
  kind: 'context' | 'change';
  /** 左侧（旧版本）行 */
  left?: DiffLine;
  /** 右侧（新版本）行 */
  right?: DiffLine;
}

/** 差异渲染选项 */
export interface RenderDiffOptions {
  /** 渲染布局，默认统一视图 */
  layout?: DiffLayout;
}

/**
 * 把一行 diff 文本按语法高亮切成带 gm-syntax-* class 的 span 序列
 * @param content 行文本
 * @returns DocumentFragment，含多个 <span class="gm-syntax-xxx">
 */
function highlightContent(content: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const token of tokenize(content)) {
    const span = document.createElement('span');
    span.className = token.kind === 'plain' ? 'gm-syntax-plain' : `gm-syntax-${token.kind}`;
    span.textContent = token.text;
    frag.appendChild(span);
  }
  return frag;
}

/**
 * 计算两行的公共前缀/后缀长度，用于行内差异高亮
 * @param left 旧行内容
 * @param right 新行内容
 * @returns 前缀与后缀长度
 */
function commonEdges(left: string, right: string): { prefix: number; suffix: number } {
  // 按码点比较，避免把 emoji 等代理对从中间切开
  const leftChars = Array.from(left);
  const rightChars = Array.from(right);
  const maxPrefix = Math.min(leftChars.length, rightChars.length);
  let prefix = 0;
  while (prefix < maxPrefix && leftChars[prefix] === rightChars[prefix]) prefix += 1;

  const maxSuffix = Math.min(leftChars.length, rightChars.length) - prefix;
  let suffix = 0;
  while (
    suffix < maxSuffix
    && leftChars[leftChars.length - 1 - suffix] === rightChars[rightChars.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  // 换算回字符串下标，供 slice 使用
  return {
    prefix: leftChars.slice(0, prefix).join('').length,
    suffix: leftChars.slice(leftChars.length - suffix).join('').length,
  };
}

/**
 * 把行内容追加到目标节点；有可配对的另一侧时只给差异片段加行内高亮
 * @param target 目标节点
 * @param content 当前行内容
 * @param counterpart 另一侧配对行的内容（没有配对时为空）
 * @param emphasisClass 差异片段的高亮 class
 */
function appendHighlighted(
  target: HTMLElement,
  content: string,
  counterpart: string | undefined,
  emphasisClass: string,
): void {
  if (counterpart === undefined || counterpart === content) {
    target.appendChild(highlightContent(content));
    return;
  }

  const { prefix, suffix } = commonEdges(content, counterpart);
  const middleEnd = content.length - suffix;

  target.appendChild(highlightContent(content.slice(0, prefix)));
  if (middleEnd > prefix) {
    const mark = document.createElement('span');
    mark.className = `gm-split-word ${emphasisClass}`;
    mark.appendChild(highlightContent(content.slice(prefix, middleEnd)));
    target.appendChild(mark);
  }
  target.appendChild(highlightContent(content.slice(middleEnd)));
}

/**
 * 渲染单行差异（统一视图）
 * @param line 差异行
 * @returns 差异行元素
 */
function createDiffLine(line: DiffLine): HTMLElement {
  let lineClass = 'gm-diff-line gm-diff-line-context';
  let prefix = ' ';

  if (line.type === 'add') {
    lineClass = 'gm-diff-line gm-diff-line-add';
    prefix = '+';
  } else if (line.type === 'delete') {
    lineClass = 'gm-diff-line gm-diff-line-delete';
    prefix = '-';
  }

  const lineNum = line.newLine !== undefined ? String(line.newLine) : ' ';
  const oldNum = line.oldLine !== undefined ? String(line.oldLine) : ' ';

  const el = html`
    <div class="${lineClass}">
      <span class="gm-diff-line-num">${oldNum}</span>
      <span class="gm-diff-line-num">${lineNum}</span>
      <span class="gm-diff-line-prefix">${prefix}</span>
      <span class="gm-diff-line-content"></span>
    </div>
  `;
  // 语法高亮：content 按 token 拆成 span 序列，颜色走 --gm-syntax-* 变量
  el.querySelector('.gm-diff-line-content')!.appendChild(highlightContent(line.content));
  return el;
}

/**
 * 把统一差异序列转换成并排行
 *
 * git 的 patch 在一个变更块内先列删除行再列新增行，按下标配对即可得到
 * GitLab 风格的左右对照；一侧多出的行在另一侧留空。
 *
 * @param lines 统一差异行
 * @returns 并排差异行
 */
export function buildSplitRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    if (line.type === 'context') {
      rows.push({ kind: 'context', left: line, right: line });
      index += 1;
      continue;
    }

    const deletions: DiffLine[] = [];
    const additions: DiffLine[] = [];
    while (index < lines.length && lines[index]!.type !== 'context') {
      const next = lines[index]!;
      if (next.type === 'delete') deletions.push(next);
      else additions.push(next);
      index += 1;
    }

    const count = Math.max(deletions.length, additions.length);
    for (let i = 0; i < count; i += 1) {
      rows.push({ kind: 'change', left: deletions[i], right: additions[i] });
    }
  }

  return rows;
}

/** 并排单元格类型 class */
function cellClass(line: DiffLine | undefined): string {
  if (!line) return 'gm-split-cell-empty';
  return `gm-split-cell-${line.type}`;
}

/**
 * 创建并排差异的行号单元格
 * @param line 该侧的行（缺失时渲染空占位）
 * @param side 左/右
 * @returns 行号元素
 */
function createSplitNumber(line: DiffLine | undefined, side: 'left' | 'right'): HTMLElement {
  const el = document.createElement('span');
  el.className = `gm-split-num gm-split-num-${side} ${cellClass(line)}`;
  if (line) {
    const num = side === 'left' ? line.oldLine : line.newLine;
    el.textContent = num !== undefined ? String(num) : '';
  }
  return el;
}

/**
 * 创建并排差异的内容单元格
 * @param line 该侧的行（缺失时渲染空占位）
 * @param side 左/右
 * @param counterpart 另一侧配对行（用于行内差异高亮）
 * @returns 内容元素
 */
function createSplitContent(
  line: DiffLine | undefined,
  side: 'left' | 'right',
  counterpart?: DiffLine,
): HTMLElement {
  const el = document.createElement('span');
  el.className = `gm-split-content gm-split-content-${side} ${cellClass(line)}`;
  if (!line) return el;

  const prefix = document.createElement('span');
  prefix.className = 'gm-split-prefix';
  prefix.textContent = line.type === 'add' ? '+' : line.type === 'delete' ? '-' : '';
  el.appendChild(prefix);

  const code = document.createElement('span');
  code.className = 'gm-split-code';
  appendHighlighted(
    code,
    line.content,
    counterpart?.content,
    line.type === 'add' ? 'gm-split-word-add' : 'gm-split-word-delete',
  );
  el.appendChild(code);
  return el;
}

/**
 * 创建并排差异的一行
 * @param row 并排差异行
 * @returns 行元素（CSS 使用 display: contents 参与网格布局）
 */
function createSplitRow(row: SplitDiffRow): HTMLElement {
  const el = document.createElement('div');
  el.className = `gm-split-row gm-split-row-${row.kind}`;

  const leftCounterpart = row.left?.type === 'delete' && row.right?.type === 'add'
    ? row.right
    : undefined;
  const rightCounterpart = row.right?.type === 'add' && row.left?.type === 'delete'
    ? row.left
    : undefined;

  el.append(
    createSplitNumber(row.left, 'left'),
    createSplitContent(row.left, 'left', leftCounterpart),
    createSplitNumber(row.right, 'right'),
    createSplitContent(row.right, 'right', rightCounterpart),
  );
  return el;
}

/**
 * 创建并排差异的旧/新版本表头
 * @returns 表头元素
 */
function createSplitHead(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'gm-split-head';
  for (const [side, label] of [
    ['left', t('file.oldVersion')],
    ['right', t('file.newVersion')],
  ] as const) {
    const span = document.createElement('span');
    span.className = `gm-split-head-side gm-split-head-${side}`;
    span.textContent = label;
    el.appendChild(span);
  }
  return el;
}

/** 折叠入口：外层元素 + 可点击按钮（并排时按钮包在跨列行里） */
interface CollapsedGap {
  element: HTMLElement;
  button: HTMLElement;
}

/**
 * 渲染差异项，并把长段未变更区间折叠成「展开 N 行」
 * @param target 目标容器
 * @param items 差异行或并排行
 * @param isContext 判断是否为未变更项
 * @param renderItem 渲染单个项
 * @param createGap 创建折叠入口
 */
function renderCollapsed<T>(
  target: HTMLElement,
  items: T[],
  isContext: (item: T) => boolean,
  renderItem: (item: T) => HTMLElement,
  createGap: (hidden: number) => CollapsedGap,
): void {
  let index = 0;
  while (index < items.length) {
    const item = items[index]!;
    if (!isContext(item)) {
      target.appendChild(renderItem(item));
      index += 1;
      continue;
    }

    let end = index;
    while (end < items.length && isContext(items[end]!)) end += 1;
    const run = end - index;
    if (run <= CONTEXT_LINES * 2 + 1) {
      for (let k = index; k < end; k += 1) {
        target.appendChild(renderItem(items[k]!));
      }
    } else {
      for (let k = index; k < index + CONTEXT_LINES; k += 1) {
        target.appendChild(renderItem(items[k]!));
      }
      const hiddenItems = items.slice(index + CONTEXT_LINES, end - CONTEXT_LINES);
      const gap = createGap(hiddenItems.length);
      gap.button.addEventListener('click', () => {
        const fragment = document.createDocumentFragment();
        for (const hidden of hiddenItems) fragment.appendChild(renderItem(hidden));
        gap.element.replaceWith(fragment);
        // 展开后可能出现更长的行，重新计算两侧列宽
        refreshSplitColumnWidths(target);
      });
      target.appendChild(gap.element);
      for (let k = end - CONTEXT_LINES; k < end; k += 1) {
        target.appendChild(renderItem(items[k]!));
      }
    }
    index = end;
  }
}

/**
 * 让并排视图每一侧至少占容器一半
 *
 * 不折行时两列按各自 max-content 撑开，短行一侧可能只有几十像素，
 * 长行一侧又会把另一侧挤出视口。这里把每列宽度提升到「容器一半」与
 * 「该侧内容宽」的较大值：左右两栏始终同时可见，更长的内容由整个
 * 内容区横向滚动到达。
 *
 * @param target 并排容器
 */
function syncSplitColumnWidths(target: HTMLElement): void {
  // 每次从自然列宽重新测量，避免沿用旧变量导致测到已固定的宽度
  target.style.removeProperty('--gm-split-col-left');
  target.style.removeProperty('--gm-split-col-right');
  if (!target.isConnected || target.clientWidth <= 0) return;

  const headLeft = target.querySelector<HTMLElement>('.gm-split-head-left');
  const headRight = target.querySelector<HTMLElement>('.gm-split-head-right');
  if (!headLeft || !headRight) return;

  const left = headLeft.getBoundingClientRect().width - SPLIT_NUM_WIDTH;
  const right = headRight.getBoundingClientRect().width - SPLIT_NUM_WIDTH;
  if (left <= 0 || right <= 0) return;

  const half = Math.floor((target.clientWidth - SPLIT_NUM_WIDTH * 2) / 2);
  target.style.setProperty('--gm-split-col-left', `${Math.ceil(Math.max(left, half))}px`);
  target.style.setProperty('--gm-split-col-right', `${Math.ceil(Math.max(right, half))}px`);
}

/**
 * 排队重新计算两侧列宽
 *
 * 渲染时容器可能还没插入文档（宽度为 0），用微任务等 DOM 挂载后再测；
 * 同一轮内的多次请求合并成一次。容器宽度变化（窗口/分栏拖动）时
 * 也由各视图调用，避免沿用旧宽度。
 *
 * @param target 目标容器
 */
export function refreshSplitColumnWidths(target: HTMLElement): void {
  if (!target.classList.contains('gm-split-diff')) return;
  pendingSplitMeasure.add(target);
  if (splitMeasureScheduled) return;
  splitMeasureScheduled = true;
  queueMicrotask(() => {
    splitMeasureScheduled = false;
    for (const element of pendingSplitMeasure) syncSplitColumnWidths(element);
    pendingSplitMeasure.clear();
  });
}

/**
 * 渲染统一视图
 * @param target 目标容器
 * @param lines 差异行
 */
function renderUnifiedLines(target: HTMLElement, lines: DiffLine[]): void {
  renderCollapsed(
    target,
    lines,
    line => line.type === 'context',
    line => createDiffLine(line),
    (hidden) => {
      const button = html`
        <button type="button" class="gm-diff-gap">${t('file.expandLines', { n: hidden })}</button>
      `;
      return { element: button, button };
    },
  );
}

/**
 * 渲染并排视图
 * @param target 目标容器
 * @param lines 差异行
 */
function renderSplitLines(target: HTMLElement, lines: DiffLine[]): void {
  target.classList.add('gm-split-diff');
  target.appendChild(createSplitHead());
  renderCollapsed(
    target,
    buildSplitRows(lines),
    row => row.kind === 'context',
    row => createSplitRow(row),
    (hidden) => {
      const element = html`
        <div class="gm-split-gap-row">
          <button type="button" class="gm-diff-gap">${t('file.expandLines', { n: hidden })}</button>
        </div>
      `;
      return { element, button: element.querySelector('button')! };
    },
  );
  refreshSplitColumnWidths(target);
}

/**
 * 渲染差异行
 *
 * 未变更的长区间折叠成「展开 N 行」，只保留变更点前后各 CONTEXT_LINES 行，
 * 避免大 diff 一次性铺满 DOM。
 *
 * @param target 目标容器
 * @param lines 差异行
 * @param options 渲染选项（布局）
 */
export function renderDiffLines(
  target: HTMLElement,
  lines: DiffLine[],
  options: RenderDiffOptions = {},
): void {
  target.innerHTML = '';
  target.classList.remove('gm-split-diff');
  target.style.removeProperty('--gm-split-col-left');
  target.style.removeProperty('--gm-split-col-right');
  if (lines.length === 0) return;

  if (options.layout === 'split') {
    renderSplitLines(target, lines);
    return;
  }
  renderUnifiedLines(target, lines);
}
