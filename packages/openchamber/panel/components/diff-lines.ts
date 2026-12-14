/**
 * 差异行渲染
 * 侧栏内联预览、大窗口与分支比较视图共用同一套行 DOM 与语法高亮。
 */

import { html } from '../html';
import type { DiffLine } from '../state';
import { tokenize } from '../syntax';
import { t } from '../i18n';

/** 折叠未变更区块时，变更点前后保留的上下文行数 */
const CONTEXT_LINES = 3;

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
 * 渲染单行差异
 * @param line 差异行
 * @returns 差异行元素
 */
export function createDiffLine(line: DiffLine): HTMLElement {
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
 * 渲染差异行：未变更的长区间折叠成「展开 N 行」，
 * 只保留变更点前后各 CONTEXT_LINES 行，避免大 diff 一次性铺满 DOM。
 *
 * @param target 目标容器
 * @param lines 差异行
 */
export function renderDiffLines(target: HTMLElement, lines: DiffLine[]): void {
  target.innerHTML = '';
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line) break;
    if (line.type !== 'context') {
      target.appendChild(createDiffLine(line));
      index += 1;
      continue;
    }

    let end = index;
    while (end < lines.length && lines[end]?.type === 'context') end += 1;
    const run = end - index;
    if (run <= CONTEXT_LINES * 2 + 1) {
      for (let k = index; k < end; k += 1) {
        target.appendChild(createDiffLine(lines[k]!));
      }
    } else {
      for (let k = index; k < index + CONTEXT_LINES; k += 1) {
        target.appendChild(createDiffLine(lines[k]!));
      }
      const hidden = run - CONTEXT_LINES * 2;
      const gapStart = index + CONTEXT_LINES;
      const gapEnd = end - CONTEXT_LINES;
      const gap = html`
        <button type="button" class="gm-diff-gap">${t('file.expandLines', { n: hidden })}</button>
      `;
      gap.addEventListener('click', () => {
        const fragment = document.createDocumentFragment();
        for (let k = gapStart; k < gapEnd; k += 1) {
          fragment.appendChild(createDiffLine(lines[k]!));
        }
        gap.replaceWith(fragment);
      });
      target.appendChild(gap);
      for (let k = end - CONTEXT_LINES; k < end; k += 1) {
        target.appendChild(createDiffLine(lines[k]!));
      }
    }
    index = end;
  }
}
