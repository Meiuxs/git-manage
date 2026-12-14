/**
 * 差异布局切换（并排 / 统一）
 * 侧栏预览、大窗口与分支比较视图共用，保证三处交互与视觉一致。
 */

import { html } from '../html';
import { t } from '../i18n';
import type { DiffLayout } from './diff-lines';

/** 布局切换控制器 */
export interface DiffLayoutToggleHandle {
  /** 切换控件根元素 */
  element: HTMLElement;
  /** 同步按下态（窗口尺寸变化自动切换布局时使用） */
  update: (layout: DiffLayout) => void;
}

/** 默认并排所需的最小宽度（每侧至少约 230px） */
const MIN_SPLIT_WIDTH = 460;

/**
 * 推断默认差异布局：可用宽度不足以放下两列时退回统一视图
 * @param availableWidth 差异区可用宽度，默认取窗口宽度
 * @param minSplitWidth 并排所需的最小宽度
 * @returns 默认布局
 */
export function defaultDiffLayout(
  availableWidth = window.innerWidth,
  minSplitWidth = MIN_SPLIT_WIDTH,
): DiffLayout {
  return availableWidth < minSplitWidth ? 'unified' : 'split';
}

/**
 * 创建并排/统一布局切换控件
 * @param current 当前布局
 * @param onChange 用户切换布局时的回调
 * @returns 切换控件
 */
export function createDiffLayoutToggle(
  current: DiffLayout,
  onChange: (layout: DiffLayout) => void,
): DiffLayoutToggleHandle {
  const element = html`
    <span class="gm-diff-layout-toggle" role="group" aria-label="${t('file.diffLayout')}">
      <button type="button" class="gm-file-diff-viewbtn gm-diff-layout-btn" data-layout="split"
        aria-pressed="${current === 'split' ? 'true' : 'false'}"
        title="${t('file.sideBySide')}">${t('file.sideBySide')}</button>
      <button type="button" class="gm-file-diff-viewbtn gm-diff-layout-btn" data-layout="unified"
        aria-pressed="${current === 'unified' ? 'true' : 'false'}"
        title="${t('file.unified')}">${t('file.unified')}</button>
    </span>
  `;

  const update = (layout: DiffLayout): void => {
    element.querySelectorAll<HTMLElement>('[data-layout]').forEach((button) => {
      button.setAttribute('aria-pressed', button.getAttribute('data-layout') === layout ? 'true' : 'false');
    });
  };

  element.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-layout]');
    if (!button) return;
    const layout = button.getAttribute('data-layout');
    if (layout !== 'split' && layout !== 'unified') return;
    update(layout);
    onChange(layout);
  });

  return { element, update };
}
