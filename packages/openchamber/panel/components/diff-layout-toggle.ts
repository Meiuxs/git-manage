/**
 * 差异布局切换（并排 / 统一）
 * 侧栏预览、大窗口与分支比较视图共用，保证三处交互与视觉一致。
 */

import { html } from '../html';
import { t } from '../i18n';
import { getIcon } from '../icons';
import { showDropdownMenu, type DropdownMenuItem } from './dropdown-menu';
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

/** 差异显示选项当前值（布局 + 换行 + 忽略空白 + 完整文件） */
export interface DiffViewOptions {
  layout: DiffLayout;
  wrapLines: boolean;
  ignoreWhitespace: boolean;
  fullContext: boolean;
}

/** 差异显示选项菜单配置 */
export interface DiffOptionsControlOptions {
  /** 打开菜单时读取当前状态，用于生成勾选项 */
  getState: () => DiffViewOptions;
  /** 切换并排 / 统一布局 */
  onLayoutChange: (layout: DiffLayout) => void;
  /** 切换自动换行 */
  onWrapLinesChange: (wrapLines: boolean) => void;
  /** 切换忽略空白 */
  onIgnoreWhitespaceChange: (ignoreWhitespace: boolean) => void;
  /** 切换仅差异 / 完整文件 */
  onFullContextChange: (fullContext: boolean) => void;
}

/** 差异显示选项菜单句柄 */
export interface DiffOptionsControlHandle {
  /** 触发下拉菜单的图标按钮 */
  element: HTMLButtonElement;
  /** 关闭已打开的菜单（组件销毁时调用，避免残留浮层） */
  dispose: () => void;
}

/**
 * 创建差异显示选项图标按钮 + 下拉菜单
 * 把并排/统一、自动换行、忽略空白收进一个图标菜单，避免文字按钮挤占窄栏空间；
 * 内联预览、大窗口与工作区预览共用同一控件，保证三处交互与选项一致。
 * @param options 状态读取与切换回调
 * @returns 控件句柄
 */
export function createDiffOptionsControl(options: DiffOptionsControlOptions): DiffOptionsControlHandle {
  const element = html`
    <button type="button" class="gm-file-diff-iconbtn gm-diff-options-btn" data-action="diff-options"
      aria-haspopup="menu" aria-expanded="false"
      aria-label="${t('file.diffOptions')}" title="${t('file.diffOptions')}">${getIcon('more')}</button>
  ` as HTMLButtonElement;

  let closeMenu: (() => void) | null = null;

  /** 按当前状态生成菜单条目（打开时与切换后刷新勾选态复用） */
  const buildItems = (): DropdownMenuItem[] => {
    const current = options.getState();
    return [
      { id: 'layout-group', kind: 'group', label: t('file.diffLayout') },
      { id: 'layout-split', label: t('file.sideBySide'), checked: current.layout === 'split' },
      { id: 'layout-unified', label: t('file.unified'), checked: current.layout === 'unified' },
      { id: 'sep', kind: 'separator', label: '' },
      { id: 'wrap', label: t('file.wrapLines'), checked: current.wrapLines },
      { id: 'ignore', label: t('file.ignoreWhitespace'), checked: current.ignoreWhitespace },
      { id: 'sep-context', kind: 'separator', label: '' },
      { id: 'full-context', label: t('file.fullContext'), checked: current.fullContext },
    ];
  };

  element.addEventListener('click', (event) => {
    event.stopPropagation();
    element.setAttribute('aria-expanded', 'true');
    closeMenu = showDropdownMenu(element, buildItems(), (id) => {
      const current = options.getState();
      if (id === 'layout-split' || id === 'layout-unified') {
        options.onLayoutChange(id === 'layout-split' ? 'split' : 'unified');
      } else if (id === 'wrap') {
        options.onWrapLinesChange(!current.wrapLines);
      } else if (id === 'ignore') {
        options.onIgnoreWhitespaceChange(!current.ignoreWhitespace);
      } else if (id === 'full-context') {
        options.onFullContextChange(!current.fullContext);
      }
    }, {
      // 显示选项可连续切换（如同时开关换行与忽略空白），选中后保持菜单打开并刷新 ✓
      keepOpen: true,
      getItems: buildItems,
      onClose: () => {
        element.setAttribute('aria-expanded', 'false');
      },
    });
  });

  return {
    element,
    dispose: () => {
      closeMenu?.();
      closeMenu = null;
    },
  };
}
