/**
 * 差异文件内的更改块（hunk）导航
 *
 * 同一个文件的多处修改会由上下文行分隔成多个变更块（连续的新增/删除行）。
 * 这里集中提供：
 * - computeDiffChanges / indexDiffChanges：按差异行计算变更块，并在渲染时给行打标记
 * - createDiffChangeNav：文件内 ↑/↓ 步进按钮与当前选中变更块高亮
 *
 * 对齐 IntelliJ IDEA / VS Code 的差异查看器：文件内跳转用上一处/下一处（F7 / Shift+F7），
 * 文件之间由独立的 ← 1/2 files → 步进器负责（Alt+↑/↓），两者互不混淆。
 * 到达文件内最后一处/第一处后由调用方接管跨文件跳转（见 navigate 返回值与 onStep）。
 * 当前项由显式选择维护（点击按钮、快捷键或内容重绘后仍然有效），不会因为手动滚动回退，
 * 避免文件末尾变更块无法滚到中线时计数与高亮产生歧义。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import type { DiffLine } from '../state';

/** 变更块在差异行数组中的范围（end 不含） */
export interface DiffChangeBlock {
  /** 变更块首行下标 */
  start: number;
  /** 变更块末行下标（不含） */
  end: number;
}

/** 渲染时写入单行的变更块标记 */
export interface DiffChangeMarker {
  /** 变更块下标（0 起） */
  index: number;
  /** 是否为变更块首行 */
  start: boolean;
}

/** 单步文件内更改导航结果 */
export type DiffChangeStepResult =
  /** 已移动到文件内相邻的变更块 */
  | 'moved'
  /** 已在最后一处，继续向后（调用方可切到下一个文件的第一个变更块） */
  | 'after-end'
  /** 已在第一处，继续向前（调用方可切到上一个文件的最后一个变更块） */
  | 'before-start'
  /** 没有差异内容或没有可导航的变更块 */
  | 'none';

/** 变更块首行标记属性（滚动锚点） */
const CHANGE_START_ATTRIBUTE = 'data-diff-change-start';
/** 变更行所属变更块属性（当前高亮按它整块切换） */
const CHANGE_ATTRIBUTE = 'data-diff-change';
/** 当前变更块高亮 class */
const CURRENT_CLASS = 'gm-diff-change-current';

/**
 * 计算差异行中的变更块
 * @param lines 差异行
 * @returns 按出现顺序排列的变更块
 */
export function computeDiffChanges(lines: DiffLine[]): DiffChangeBlock[] {
  const blocks: DiffChangeBlock[] = [];
  let start = -1;
  for (let index = 0; index <= lines.length; index += 1) {
    const changed = index < lines.length && lines[index]!.type !== 'context';
    if (changed) {
      if (start < 0) start = index;
    } else if (start >= 0) {
      blocks.push({ start, end: index });
      start = -1;
    }
  }
  return blocks;
}

/**
 * 建立差异行到变更块标记的映射
 * @param lines 差异行
 * @returns 变更行 → 所属变更块标记（上下文行不在映射中）
 */
export function indexDiffChanges(lines: DiffLine[]): Map<DiffLine, DiffChangeMarker> {
  const markers = new Map<DiffLine, DiffChangeMarker>();
  computeDiffChanges(lines).forEach((block, index) => {
    for (let lineIndex = block.start; lineIndex < block.end; lineIndex += 1) {
      const line = lines[lineIndex];
      if (line) markers.set(line, { index, start: lineIndex === block.start });
    }
  });
  return markers;
}

/**
 * 把变更块标记写入渲染后的行元素
 * @param element 统一视图行或并排行
 * @param marker 该行所属的变更块标记（上下文行传 undefined）
 */
export function markDiffChangeRow(element: HTMLElement, marker: DiffChangeMarker | undefined): void {
  if (!marker) return;
  element.setAttribute(CHANGE_ATTRIBUTE, String(marker.index));
  if (marker.start) element.setAttribute(CHANGE_START_ATTRIBUTE, '');
}

/** 滚动锚点 → 有布局盒子的元素（并排行 display: contents 没有盒子，用首个单元格测量与滚动） */
function scrollBoxOf(anchor: HTMLElement): HTMLElement {
  if (anchor.classList.contains('gm-split-row') && anchor.firstElementChild instanceof HTMLElement) {
    return anchor.firstElementChild;
  }
  return anchor;
}

/** 文件内更改导航控件配置 */
export interface DiffChangeNavOptions {
  /** 当前差异内容容器（重绘/切换文件后可能更换） */
  getContent: () => HTMLElement | null;
  /**
   * 自定义 ↑/↓ 按钮的步进处理（用于跨文件跳转）
   * 不传时按钮只在当前文件内调用 navigate；传入时由调用方完成文件内/跨文件逻辑。
   */
  onStep?: (delta: number) => void;
}

/** 文件内更改导航控件句柄 */
export interface DiffChangeNavHandle {
  /** 步进器节点（↑ 上一处更改 / ↓ 下一处更改） */
  element: HTMLElement;
  /**
   * 跳到上一处/下一处更改（循环）
   * @param delta 负数为上一处，正数为下一处
   * @returns 文件内移动结果；到达最后一处/第一处时返回 after-end / before-start，由调用方决定是否跨文件
   */
  navigate: (delta: number) => DiffChangeStepResult;
  /**
   * 内容重绘、布局变化后刷新锚点、计数与当前项
   * @param reset 是否清除当前项（切换文件/选择变化时传 true）
   */
  refresh: (reset?: boolean) => void;
  /** 释放高亮与节点 */
  dispose: () => void;
}

/**
 * 创建文件内更改导航步进器
 * @param options 内容容器读取回调
 * @returns 控件句柄
 */
export function createDiffChangeNav(options: DiffChangeNavOptions): DiffChangeNavHandle {
  let disposed = false;
  /** 当前已渲染的变更块首行（按 DOM 顺序，截断后不存在的块不参与导航） */
  let anchors: HTMLElement[] = [];
  /** 当前选中的变更块下标；-1 表示尚未选中任何变更块 */
  let activeIndex = -1;
  /** 最近一次同步的内容容器（用于 dispose 时清理高亮） */
  let lastContent: HTMLElement | null = null;

  const element = html`
    <span class="gm-diff-change-nav" role="group" aria-label="${t('file.changeNavigation')}" hidden>
      <button type="button" class="gm-file-diff-wrap" data-action="prev-change"
        title="${t('file.prevChange')} (Shift+F7)" aria-label="${t('file.prevChange')}">${getIcon('arrowUp')}</button>
      <button type="button" class="gm-file-diff-wrap" data-action="next-change"
        title="${t('file.nextChange')} (F7)" aria-label="${t('file.nextChange')}">${getIcon('arrowDown')}</button>
    </span>
  `;
  const prevBtn = element.querySelector<HTMLButtonElement>('[data-action="prev-change"]')!;
  const nextBtn = element.querySelector<HTMLButtonElement>('[data-action="next-change"]')!;

  /** 同步显隐、禁用态与当前变更块高亮 */
  const updateUi = (): void => {
    const total = anchors.length;
    element.hidden = total === 0;
    prevBtn.disabled = total === 0;
    nextBtn.disabled = total === 0;
    const content = options.getContent() ?? lastContent;
    if (!content) return;
    content.querySelectorAll<HTMLElement>(`.${CURRENT_CLASS}`).forEach((row) => {
      row.classList.remove(CURRENT_CLASS);
    });
    if (activeIndex >= 0) {
      content.querySelectorAll<HTMLElement>(`[${CHANGE_ATTRIBUTE}="${activeIndex}"]`).forEach((row) => {
        row.classList.add(CURRENT_CLASS);
      });
    }
  };

  /** 重新读取 DOM 中的变更块首行并刷新界面 */
  const refresh = (reset = false): void => {
    if (disposed) return;
    const content = options.getContent();
    lastContent = content;
    anchors = content ? Array.from(content.querySelectorAll<HTMLElement>(`[${CHANGE_START_ATTRIBUTE}]`)) : [];
    if (reset || activeIndex >= anchors.length) activeIndex = -1;
    updateUi();
  };

  /** 跳到上一处/下一处更改；不自动回绕，到达首尾时报告边界 */
  const navigate = (delta: number): DiffChangeStepResult => {
    if (disposed || delta === 0) return 'none';
    const content = options.getContent();
    if (!content) {
      lastContent = null;
      anchors = [];
      activeIndex = -1;
      updateUi();
      return 'none';
    }
    lastContent = content;
    anchors = Array.from(content.querySelectorAll<HTMLElement>(`[${CHANGE_START_ATTRIBUTE}]`));
    if (anchors.length === 0) {
      activeIndex = -1;
      updateUi();
      return 'none';
    }
    if (activeIndex >= anchors.length) activeIndex = -1;
    let target: number;
    if (delta > 0) {
      if (activeIndex < 0) target = 0;
      else if (activeIndex + 1 >= anchors.length) return 'after-end';
      else target = activeIndex + 1;
    } else {
      if (activeIndex < 0) target = anchors.length - 1;
      else if (activeIndex - 1 < 0) return 'before-start';
      else target = activeIndex - 1;
    }
    activeIndex = target;
    updateUi();
    scrollBoxOf(anchors[target]!).scrollIntoView?.({ block: 'center', inline: 'nearest' });
    return 'moved';
  };

  prevBtn.addEventListener('click', () => {
    if (options.onStep) options.onStep(-1);
    else navigate(-1);
  });
  nextBtn.addEventListener('click', () => {
    if (options.onStep) options.onStep(1);
    else navigate(1);
  });

  return {
    element,
    navigate,
    refresh,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      lastContent?.querySelectorAll<HTMLElement>(`.${CURRENT_CLASS}`).forEach((row) => {
        row.classList.remove(CURRENT_CLASS);
      });
      lastContent = null;
      anchors = [];
      element.remove();
    },
  };
}
