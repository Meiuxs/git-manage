/**
 * 差异文件级导航（← 1/2 files →）
 *
 * 对齐 IntelliJ IDEA 差异查看器的工具栏模型：
 * - 文件内上一处/下一处更改使用 ↑/↓（见 diff-changes.ts 与 F7 / Shift+F7）
 * - 文件之间切换使用独立的「← 当前/总数 files →」步进器（Alt+↑/↓）
 *
 * 只负责渲染控件与同步计数/禁用态，具体循环切换逻辑由各视图传入回调。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';

/** 文件级导航控件句柄 */
export interface DiffFileNavHandle {
  /** 步进器节点（← / 计数 / →） */
  element: HTMLElement;
  /**
   * 同步当前位置与文件总数
   * @param current 当前文件下标（0 起；-1 表示当前选中的文件不在可见列表内）
   * @param total 可见文件总数（0 时隐藏整个步进器）
   */
  update: (current: number, total: number) => void;
}

/** 文件级导航控件配置 */
export interface DiffFileNavOptions {
  /** 切换到上一个文件 */
  onPrev: () => void;
  /** 切换到下一个文件 */
  onNext: () => void;
}

/**
 * 创建文件级导航步进器
 * @param options 上一个/下一个文件回调
 * @returns 控件句柄
 */
export function createDiffFileNav(options: DiffFileNavOptions): DiffFileNavHandle {
  const element = html`
    <span class="gm-diff-file-nav" role="group" aria-label="${t('file.fileNavigation')}" hidden>
      <button type="button" class="gm-file-diff-wrap" data-action="prev-file"
        title="${t('file.prevFile')}" aria-label="${t('file.prevFile')}">${getIcon('arrowLeft')}</button>
      <span class="gm-diff-file-count" data-role="file-count" aria-live="polite">0/0</span>
      <button type="button" class="gm-file-diff-wrap" data-action="next-file"
        title="${t('file.nextFile')}" aria-label="${t('file.nextFile')}">${getIcon('arrowRight')}</button>
    </span>
  `;
  const prevBtn = element.querySelector<HTMLButtonElement>('[data-action="prev-file"]')!;
  const nextBtn = element.querySelector<HTMLButtonElement>('[data-action="next-file"]')!;
  const countEl = element.querySelector<HTMLElement>('[data-role="file-count"]')!;

  /** 刷新计数与禁用态：没有文件时隐藏，仅剩一个文件且已选中时两个箭头禁用 */
  const update = (current: number, total: number): void => {
    const safeTotal = Math.max(0, total);
    const resolvedCurrent = current >= 0 && current < safeTotal ? current : -1;
    element.hidden = safeTotal === 0;
    const disabled = safeTotal === 0 || (safeTotal === 1 && resolvedCurrent >= 0);
    prevBtn.disabled = disabled;
    nextBtn.disabled = disabled;
    countEl.textContent = t('file.filePosition', {
      current: resolvedCurrent >= 0 ? resolvedCurrent + 1 : '–',
      total: safeTotal,
    });
  };

  prevBtn.addEventListener('click', () => options.onPrev());
  nextBtn.addEventListener('click', () => options.onNext());
  update(-1, 0);

  return { element, update };
}
