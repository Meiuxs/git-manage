/**
 * 差异行渲染
 * 侧栏内联预览、大窗口与分支比较视图共用同一套行 DOM 与语法高亮。
 */

import { html } from '../html';
import type { DiffLine } from '../state';
import { tokenize } from '../syntax';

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
