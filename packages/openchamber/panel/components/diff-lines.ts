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

/** 单行超过该长度时跳过高亮与行内差异计算，避免创建海量 DOM/字符数组 */
const MAX_HIGHLIGHT_LINE_LENGTH = 2000;

/** 单次渲染最多生成的差异行 DOM 数，超出后截断并提示 */
const MAX_RENDERED_DIFF_LINES = 4000;

/** 点击「展开 N 行」时单次最多渲染的隐藏行数 */
const MAX_EXPANDED_GAP_LINES = 1000;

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
  if (content.length > MAX_HIGHLIGHT_LINE_LENGTH) {
    const span = document.createElement('span');
    span.className = 'gm-syntax-plain';
    span.textContent = content;
    frag.appendChild(span);
    return frag;
  }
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
  if (left.length > MAX_HIGHLIGHT_LINE_LENGTH || right.length > MAX_HIGHLIGHT_LINE_LENGTH) {
    return { prefix: 0, suffix: 0 };
  }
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
  // 内层负责横向平移；外层固定宽度并裁切，避免长行滑动时盖住行前缀
  const codeInner = document.createElement('span');
  codeInner.className = 'gm-split-code-inner';
  appendHighlighted(
    codeInner,
    line.content,
    counterpart?.content,
    line.type === 'add' ? 'gm-split-word-add' : 'gm-split-word-delete',
  );
  code.appendChild(codeInner);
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
  createNotice: () => HTMLElement,
): void {
  let remaining = MAX_RENDERED_DIFF_LINES;
  let truncated = false;
  const emit = (item: T): boolean => {
    if (remaining <= 0) {
      truncated = true;
      return false;
    }
    target.appendChild(renderItem(item));
    remaining -= 1;
    return true;
  };

  let index = 0;
  while (index < items.length) {
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const item = items[index]!;
    if (!isContext(item)) {
      if (!emit(item)) break;
      index += 1;
      continue;
    }

    let end = index;
    while (end < items.length && isContext(items[end]!)) end += 1;
    const run = end - index;
    if (run <= CONTEXT_LINES * 2 + 1) {
      let complete = true;
      for (let k = index; k < end; k += 1) {
        if (!emit(items[k]!)) {
          complete = false;
          break;
        }
      }
      if (!complete) break;
    } else {
      let complete = true;
      for (let k = index; k < index + CONTEXT_LINES; k += 1) {
        if (!emit(items[k]!)) {
          complete = false;
          break;
        }
      }
      if (!complete) break;
      const hiddenItems = items.slice(index + CONTEXT_LINES, end - CONTEXT_LINES);
      const gap = createGap(hiddenItems.length);
      gap.button.addEventListener('click', () => {
        const fragment = document.createDocumentFragment();
        const limit = Math.min(hiddenItems.length, MAX_EXPANDED_GAP_LINES);
        for (let i = 0; i < limit; i += 1) {
          fragment.appendChild(renderItem(hiddenItems[i]!));
        }
        if (hiddenItems.length > limit) fragment.appendChild(createNotice());
        gap.element.replaceWith(fragment);
      });
      target.appendChild(gap.element);
      for (let k = end - CONTEXT_LINES; k < end; k += 1) {
        if (!emit(items[k]!)) {
          complete = false;
          break;
        }
      }
      if (!complete) break;
    }
    index = end;
  }
  if (truncated) target.appendChild(createNotice());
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
    () => html`<div class="gm-diff-gap">${t('file.contentTruncated')}</div>`,
  );
}

/**
 * 渲染单侧并排视图（纯新增 / 纯删除）
 *
 * 另一侧没有任何变更行时，保留空白的原始/修改后栏只会浪费一半宽度，
 * 这里只渲染实际有内容的一侧并铺满整个区域。
 *
 * @param stage 并排网格舞台
 * @param lines 差异行
 * @param side 保留的一侧
 */
function renderSingleSideSplit(stage: HTMLElement, lines: DiffLine[], side: 'left' | 'right'): void {
  const head = document.createElement('div');
  head.className = 'gm-split-head';
  const label = document.createElement('span');
  label.className = `gm-split-head-side gm-split-head-single gm-split-head-${side}`;
  label.textContent = t(side === 'left' ? 'file.oldVersion' : 'file.newVersion');
  head.appendChild(label);
  stage.appendChild(head);

  renderCollapsed(
    stage,
    lines,
    line => line.type === 'context',
    (line) => {
      const row = document.createElement('div');
      row.className = `gm-split-row gm-split-row-${line.type === 'context' ? 'context' : 'change'}`;
      row.append(createSplitNumber(line, side), createSplitContent(line, side));
      return row;
    },
    (hidden) => {
      const element = html`
        <div class="gm-split-gap-row">
          <button type="button" class="gm-diff-gap">${t('file.expandLines', { n: hidden })}</button>
        </div>
      `;
      return { element, button: element.querySelector('button')! };
    },
    () => html`
      <div class="gm-split-gap-row">
        <div class="gm-diff-gap">${t('file.contentTruncated')}</div>
      </div>
    `,
  );
}

/**
 * 判断码点是否为等宽字体下占两列的全角字符（CJK、全角标点、emoji 等）
 * @param code Unicode 码点
 * @returns 是否占两列
 */
function isWideCodePoint(code: number): boolean {
  return code >= 0x1100 && (
    code <= 0x115f
    || code === 0x2329
    || code === 0x232a
    || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
    || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe10 && code <= 0xfe19)
    || (code >= 0xfe30 && code <= 0xfe6f)
    || (code >= 0xff00 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6)
    || (code >= 0x1f300 && code <= 0x1faff)
    || (code >= 0x20000 && code <= 0x3fffd)
  );
}

/**
 * 估算一行文本在等宽字体中的显示列数
 *
 * 用于计算并排差异横向滚动所需的最大内容宽度：不折行时两栏保持等分，
 * 长行由内容区横向滚动平移查看，避免按 DOM 实测带来的异步布局问题。
 *
 * @param content 行文本
 * @returns 显示列数（ch）
 */
function lineDisplayColumns(content: string): number {
  let column = 0;
  for (const char of content) {
    if (char === '\t') {
      column += 8 - (column % 8);
      continue;
    }
    const code = char.codePointAt(0) ?? 0;
    column += isWideCodePoint(code) ? 2 : 1;
  }
  return column;
}

/**
 * 并排视图把最长行宽度交给 CSS 变量，供横向滚动范围计算
 * @param target 并排容器
 * @param lines 差异行
 */
function applySplitLongestLine(target: HTMLElement, lines: DiffLine[]): void {
  let longest = 0;
  for (const line of lines) {
    longest = Math.max(longest, lineDisplayColumns(line.content));
  }
  target.style.setProperty('--gm-split-longest-line', `${longest}ch`);
}

/**
 * 把并排差异的横向滚动偏移同步到 CSS 变量
 *
 * 行号、前缀与行底色保持不动，只平移代码文本，左右两栏始终同屏可见。
 * @param target 差异内容容器
 */
export function syncSplitScroll(target: HTMLElement): void {
  target.style.setProperty('--gm-split-scroll-x', `${Math.max(0, target.scrollLeft)}px`);
}

/** 已绑定滚动监听的差异容器（重复渲染不重复绑定） */
const splitScrollBound = new WeakSet<HTMLElement>();

/** 确保容器滚动时同步横向偏移（仅并排布局需要） */
function ensureSplitScrollSync(target: HTMLElement): void {
  if (splitScrollBound.has(target)) return;
  splitScrollBound.add(target);
  target.addEventListener('scroll', () => {
    if (target.classList.contains('gm-split-diff')) syncSplitScroll(target);
  });
}

/**
 * 渲染并排视图
 * @param target 目标容器
 * @param lines 差异行
 */
function renderSplitLines(target: HTMLElement, lines: DiffLine[]): void {
  target.classList.add('gm-split-diff');
  applySplitLongestLine(target, lines);

  // 网格放在 sticky 舞台里：横向滚动时两栏保持贴在视口内，只平移代码文本
  const stage = document.createElement('div');
  stage.className = 'gm-split-stage';
  target.appendChild(stage);

  const hasDeletions = lines.some(line => line.type === 'delete');
  const hasAdditions = lines.some(line => line.type === 'add');
  if (!hasDeletions && hasAdditions) {
    target.classList.add('gm-split-diff-single');
    renderSingleSideSplit(stage, lines, 'right');
    return;
  }
  if (!hasAdditions && hasDeletions) {
    target.classList.add('gm-split-diff-single');
    renderSingleSideSplit(stage, lines, 'left');
    return;
  }

  stage.appendChild(createSplitHead());
  renderCollapsed(
    stage,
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
    () => html`
      <div class="gm-split-gap-row">
        <div class="gm-diff-gap">${t('file.contentTruncated')}</div>
      </div>
    `,
  );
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
  target.classList.remove('gm-split-diff', 'gm-split-diff-single');
  target.style.removeProperty('--gm-split-longest-line');
  target.style.removeProperty('--gm-split-scroll-x');
  ensureSplitScrollSync(target);
  if (lines.length === 0) return;

  if (options.layout === 'split') {
    renderSplitLines(target, lines);
    return;
  }
  renderUnifiedLines(target, lines);
}
