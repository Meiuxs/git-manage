/**
 * 文件差异组件 - IntelliJ 风格
 *
 * 右侧检查器的「变更文件」页签：
 * - 文件列表支持树状/扁平两种视图（本面板实例内记忆）
 * - 点击文件在下方内联预览差异，可拖动分隔条调整高度
 * - 右键文件打开真实可用的 Git 操作菜单
 * - ⤢ 打开大窗口，在同一棵文件树上浏览全部差异（空间不足时的入口）
 */

import { html } from '../html';
import { getIcon } from '../icons';
import {
  getState,
  setState,
  subscribeFields,
  NAV_DIFF_FILE_EVENT,
  NAV_DIFF_CHANGE_EVENT,
  FileDiff,
} from '../state';
import { ServiceClient } from '../service';
import { showFileContextMenu } from './file-context-menu';
import { showFileDiffWindow } from './file-diff-window';
import { t } from '../i18n';
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import {
  createDiffOptionsControl,
  defaultDiffLayout,
  type DiffOptionsControlHandle,
} from './diff-layout-toggle';
import { createFileDiffRow } from './file-row';
import { createFilePathElement } from './file-path';
import { renderFileTree, flattenFileTree, effectiveFileListViewMode } from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { bindResizer, type ResizerHandle } from './resizer';
import { copyDiffPath, editDiffSource, canEditSource } from './file-diff-actions';
import { host } from '../host';
import { createDiffSearchController, type DiffSearchController } from './diff-search';
import { createDiffSymbolControl, type DiffSymbolControlHandle } from './symbol-outline';
import {
  createFileListKeyboard,
  type FileListItem,
  type FileListKeyboardHandle,
} from './file-list-keyboard';
import { computeDiffChanges, createDiffChangeNav, type DiffChangeNavHandle } from './diff-changes';
import { createDiffFileNav } from './diff-file-nav';

/** 变更文件列表默认占差异区的比例 */
const DEFAULT_LIST_RATIO = 0.34;

export function createFileDiffPanel(
  container: HTMLElement,
  service: ServiceClient,
  directory: string,
  options: { allowHostFiles?: boolean } = {},
): { dispose: () => void } {
  let disposed = false;
  const allowHostFiles = options.allowHostFiles !== false;
  /** 列表占差异区的比例（本面板实例内保持） */
  let listRatio = DEFAULT_LIST_RATIO;
  /** 差异布局：并排（默认）/ 统一；侧栏过窄时默认统一（宽度未知时保持并排） */
  let diffLayout: DiffLayout = container.clientWidth > 0
    ? defaultDiffLayout(container.clientWidth)
    : 'split';
  /** 用户手动切换过布局后，不再随窗口宽度自动调整 */
  let layoutPinned = false;
  /** 分隔条句柄（dispose 时释放） */
  let resizerHandle: ResizerHandle | null = null;
  let listContainer: HTMLElement | null = null;
  let previewContainer: HTMLElement | null = null;
  let selectedPath: string | null = null;
  /** 完整文件模式懒加载缓存与并发序号 */
  let fullDiffCache: { key: string; diff: FileDiff } | null = null;
  let fullDiffSeq = 0;
  let fullDiffPendingKey: string | null = null;
  /** 差异内查找与符号跳转 */
  let search: DiffSearchController | null = null;
  let symbolControl: DiffSymbolControlHandle | null = null;
  /** 文件内更改块导航（与文件级切换分开） */
  let changeNav: DiffChangeNavHandle | null = null;
  /** 列表键盘活动项（目录/文件） */
  let activeItem: FileListItem | null = null;
  let fileKeyboard: FileListKeyboardHandle | null = null;
  let currentListItems: FileListItem[] = [];
  let unsubscribe: (() => void) | null = null;
  let titleEl: HTMLElement | null = null;
  let splitAreaEl: HTMLElement | null = null;
  let standbyEl: HTMLElement | null = null;
  /** 已折叠的目录（默认全部展开；只在本次面板实例内有效） */
  const collapsedDirs = new Set<string>();

  /**
   * 显示选项控件在面板实例内复用同一节点：
   * 差异重载重绘标题栏时保留该节点，已打开的下拉菜单不会因刷新被关闭，
   * 可连续切换并排/统一、换行与忽略空白。
   */
  const optionsControl: DiffOptionsControlHandle = createDiffOptionsControl({
    getState: () => ({
      layout: diffLayout,
      wrapLines: getState().diffWrapLines,
      ignoreWhitespace: getState().diffIgnoreWhitespace,
      fullContext: getState().diffFullContext,
    }),
    onLayoutChange: (next) => {
      diffLayout = next;
      layoutPinned = true;
      console.debug(JSON.stringify({ prefix: '[file-diff]', event: 'layout_toggle', layout: diffLayout }));
      // 只重绘差异内容，不重建标题栏：保留滚动位置与查找高亮状态
      rerenderActiveDiffContent();
    },
    onWrapLinesChange: (next) => {
      setState(st => { st.diffWrapLines = next; });
      console.debug(JSON.stringify({ prefix: '[file-diff]', event: 'wrap_toggle', wrapLines: next }));
    },
    onIgnoreWhitespaceChange: (next) => {
      setState(st => { st.diffIgnoreWhitespace = next; });
    },
    onFullContextChange: (next) => {
      setState(st => { st.diffFullContext = next; });
    },
  });

  /** 当前选中的差异条目 */
  const selectedDiff = (): FileDiff | null => (
    selectedPath ? getState().diffs.find(d => d.path === selectedPath) ?? null : null
  );

  /** 完整文件缓存键：路径/重命名/提交/忽略空白任一变化都需重新加载 */
  const fullDiffKey = (diff: FileDiff): string => {
    const state = getState();
    const commit = state.selectedCommit;
    return [
      diff.path,
      diff.oldPath ?? '',
      commit?.hash ?? '',
      commit?.parents[0] ?? '',
      state.diffIgnoreWhitespace ? 'w' : '',
    ].join('|');
  };

  const resetFullDiff = (): void => {
    fullDiffSeq += 1;
    fullDiffCache = null;
    fullDiffPendingKey = null;
  };

  const fullDiffFor = (diff: FileDiff): FileDiff | null => {
    if (!getState().diffFullContext || !fullDiffCache) return null;
    return fullDiffCache.key === fullDiffKey(diff) ? fullDiffCache.diff : null;
  };

  const shownDiffOf = (diff: FileDiff): FileDiff => fullDiffFor(diff) ?? diff;

  /** 把列表比例写到内联 flex-basis（布局由 CSS 兜底默认值） */
  const applyListRatio = (): void => {
    if (!listContainer) return;
    listContainer.style.flexBasis = `${(listRatio * 100).toFixed(1)}%`;
  };

  const setListRatio = (next: number): void => {
    listRatio = Math.min(0.7, Math.max(0.15, next));
    applyListRatio();
  };

  const findPathFromEvent = (e: Event): string | null => {
    const target = e.target as HTMLElement;
    const item = target.closest('[data-path]');
    if (!item) return null;
    return item.getAttribute('data-path');
  };

  /** 同步列表中所有条目的选中色 */
  const updateSelectionClasses = (): void => {
    listContainer?.querySelectorAll('[data-path]').forEach(el => {
      const item = el as HTMLElement;
      const active = item.getAttribute('data-path') === selectedPath;
      item.classList.toggle('gm-file-diff-item-selected', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  };

  /** 选中文件并渲染内联差异 */
  const selectFile = (path: string): void => {
    selectedPath = path;
    activeItem = { id: `file:${path}`, kind: 'file', key: path, depth: 0 };
    const diff = getState().diffs.find(d => d.path === path) || null;
    renderPreview(diff);
    updateSelectionClasses();
    fileKeyboard?.sync();
  };

  /** 跳到上/下一个变更文件（循环），同步列表滚动 */
  const navigateFile = (delta: number): void => {
    const diffs = getState().diffs;
    if (diffs.length === 0) return;
    const current = selectedPath ? diffs.findIndex(d => d.path === selectedPath) : -1;
    const next = current < 0
      ? (delta > 0 ? 0 : diffs.length - 1)
      : (current + delta + diffs.length) % diffs.length;
    const diff = diffs[next];
    if (!diff) return;
    selectedPath = diff.path;
    activeItem = { id: `file:${diff.path}`, kind: 'file', key: diff.path, depth: 0 };
    renderPreview(diff);
    updateSelectionClasses();
    fileKeyboard?.sync();
    const row = Array.from(listContainer?.querySelectorAll<HTMLElement>('[data-path]') ?? [])
      .find(el => el.getAttribute('data-path') === diff.path);
    row?.scrollIntoView?.({ block: 'nearest' });
  };
  /** 文件级步进器（← 1/2 files →）：与文件内 ↑/↓ 更改跳转分开 */
  const fileNav = createDiffFileNav({
    onPrev: () => navigateFile(-1),
    onNext: () => navigateFile(1),
  });
  /** 同步文件级当前位置与总数 */
  const updateFileNav = (): void => {
    const diffs = getState().diffs;
    const current = selectedPath ? diffs.findIndex(d => d.path === selectedPath) : -1;
    fileNav.update(current, diffs.length);
  };

  const onNavFile = (event: Event): void => {
    // 大窗口打开时由大窗口接管文件切换，避免底层预览同步前进两格
    if (disposed || container.closest('[hidden]') || document.getElementById('git-file-diff-window')) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta !== 0) navigateFile(delta > 0 ? 1 : -1);
  };
  window.addEventListener(NAV_DIFF_FILE_EVENT, onNavFile);

  /**
   * 文件内上一处/下一处更改
   * 到达当前文件首/尾（或当前文件没有可跳转的更改块）时，按文件顺序循环查找相邻的有更改文件，
   * 切过去并落到该文件第一处（向后）或最后一处（向前），对齐 IDEA 的「到达最后一处后进入下一个文件」。
   */
  const navigateChange = (delta: number): boolean => {
    const step: 1 | -1 = delta > 0 ? 1 : -1;
    const result = changeNav?.navigate(step);
    if (result === 'moved') return true;
    const diffs = getState().diffs;
    if (diffs.length === 0) return false;
    const current = selectedPath ? diffs.findIndex(d => d.path === selectedPath) : -1;
    for (let offset = 1; offset <= diffs.length; offset += 1) {
      const index = step > 0
        ? (current < 0 ? offset - 1 : (current + offset) % diffs.length)
        : (current < 0 ? diffs.length - offset : ((current - offset) % diffs.length + diffs.length) % diffs.length);
      const target = diffs[index];
      if (!target) continue;
      // 跳过没有逐行更改的文件（二进制、空差异等），避免停在无法继续跳转的文件
      if (computeDiffChanges(target.lines ?? []).length === 0) continue;
      selectFile(target.path);
      if (changeNav?.navigate(step) === 'moved') return true;
    }
    return false;
  };

  const onNavChange = (event: Event): void => {
    // 大窗口/分支比较浮层打开时由其接管或忽略，避免同时滚动底层预览
    if (
      disposed
      || container.closest('[hidden]')
      || document.getElementById('git-file-diff-window')
      || document.getElementById('git-compare-branches')
    ) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta === 0) return;
    // 只有确实发生跳转才拦截浏览器默认行为（如 Firefox 的 F7 光标浏览）
    if (navigateChange(delta)) event.preventDefault();
  };
  window.addEventListener(NAV_DIFF_CHANGE_EVENT, onNavChange);

  /** 打开大窗口（树状对比 + 完整差异区域） */
  const openWindow = (): void => {
    const state = getState();
    if (state.diffs.length === 0) return;
    const commit = state.selectedCommit;
    showFileDiffWindow({
      title: commit
        ? `${t('file.changedFiles')} · ${commit.hash.slice(0, 7)}`
        : t('file.changedFiles'),
      diffs: state.diffs,
      selectedPath: selectedPath ?? state.diffs[0]?.path ?? null,
      service,
      directory,
      commitHash: commit?.hash ?? null,
      baseHash: commit?.parents[0] ?? null,
      allowHostFiles,
      // 大窗口跟随侧栏当前差异列表：忽略空白切换后由主流程刷新 state.diffs
      getDiffs: () => getState().diffs,
      loadFullContext: async (diff) => {
        const commit = getState().selectedCommit;
        if (!commit) throw new Error('missing commit');
        return service.getFileDiff(
          directory,
          diff.path,
          commit.parents[0] ?? '',
          commit.hash,
          diff.oldPath,
          getState().diffIgnoreWhitespace,
          true,
        );
      },
      onShowDiff: (path) => selectFile(path),
      // 大窗口内右键复用同一菜单；「显示差异」在大窗口内选中，同时同步侧栏预览
      onFileContextMenu: (event, diff, select) => {
        showFileContextMenu(event, diff, service, directory, {
          commitHash: commit?.hash ?? null,
          baseHash: commit?.parents[0] ?? null,
          diffs: getState().diffs,
          onShowDiff: select,
          allowHostFiles,
        });
      },
    });
  };

  /** 查找条只在打开时挂载，避免无查找需求时占用预览 DOM 结构 */
  const attachSearchBar = (): void => {
    if (!search || !previewContainer) return;
    if (previewContainer.contains(search.element)) return;
    const content = previewContainer.querySelector<HTMLElement>('.gm-file-diff-content');
    if (content && content.parentElement === previewContainer) {
      previewContainer.insertBefore(search.element, content);
    } else {
      previewContainer.appendChild(search.element);
    }
  };

  const detachSearchBar = (): void => {
    if (search && search.element.parentElement === previewContainer) {
      search.element.remove();
    }
  };

  const openSearch = (): void => {
    attachSearchBar();
    search?.open();
  };

  const renderPreview = (diff: FileDiff | null) => {
    if (!previewContainer) return;
    previewContainer.innerHTML = '';
    updateFileNav();

    if (!diff) {
      optionsControl.dispose();
      previewContainer.innerHTML = `
        <div class="gm-file-diff-empty">
          <span class="gm-file-diff-empty-mark" aria-hidden="true">${getIcon('changes').value}</span>
          <span>${t('file.selectDiff')}</span>
          <span class="gm-file-diff-empty-hint">${t('file.selectDiffHint')}</span>
        </div>`;
      changeNav?.refresh(true);
      if (search?.isOpen()) attachSearchBar();
      return;
    }

    const shown = shownDiffOf(diff);
    const shownLines = shown.lines ?? [];
    const diffContent = html`
      <div class="gm-file-diff-content ${getState().diffWrapLines ? 'gm-wrap-lines' : ''}" tabindex="-1"></div>
    `;

    const pathLabel = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
    const statusLabel = getStatusLabel(diff);
    const statusClass = getStatusClass(statusLabel);
    const previewPath = createFilePathElement(diff.path, {
      className: 'gm-file-diff-preview-path',
      suffix: diff.listSuffix,
    });
    previewPath.title = pathLabel;
    const title = html`
      <div class="gm-file-diff-preview-title">
        <span class="gm-file-diff-status ${statusClass}" title="${statusLabel}">${statusLabel}</span>
        ${previewPath}
        <span class="gm-file-diff-preview-stats" aria-hidden="true">
          <span class="gm-file-diff-additions">+${diff.additions}</span>
          <span class="gm-file-diff-deletions">-${diff.deletions}</span>
        </span>
        <span class="gm-file-diff-preview-actions">
          ${changeNav?.element}
          <button type="button" class="gm-file-diff-iconbtn" data-action="copy-path"
            title="${t('workspace.copyPath')}" aria-label="${t('workspace.copyPath')}">${getIcon('copy')}</button>
          ${canEditSource(diff)
            ? html`<button type="button" class="gm-file-diff-iconbtn" data-action="edit-source"
                title="${t('file.editSource')}" aria-label="${t('file.editSource')}">${getIcon('editSource')}</button>`
            : ''}
          ${fileNav.element}
          ${shownLines.length > 0
            ? html`<button type="button" class="gm-file-diff-iconbtn" data-action="search-diff"
                title="${t('file.searchInDiff')}" aria-label="${t('file.searchInDiff')}">${getIcon('search')}</button>`
            : ''}
          ${optionsControl.element}
          <button type="button" class="gm-file-diff-expand gm-file-diff-expand--labeled" data-action="expand"
            aria-label="${t('file.expand')}" title="${t('file.expand')}">${getIcon('expandWindow')}<span class="gm-file-diff-expand-label">${t('file.expand')}</span></button>
        </span>
      </div>
    `;
    title.querySelector('[data-action="expand"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      openWindow();
    });
    title.querySelector('[data-action="copy-path"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      void copyDiffPath(diff.path);
    });
    title.querySelector('[data-action="edit-source"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      void editDiffSource(diff.path, allowHostFiles);
    });
    title.querySelector('[data-action="search-diff"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      openSearch();
    });
    if (shownLines.length > 0 && symbolControl) {
      const actions = title.querySelector('.gm-file-diff-preview-actions');
      actions?.insertBefore(symbolControl.element, optionsControl.element);
    }
    // 与工作区预览一致：双击标题栏快速打开差异大窗口
    title.addEventListener('dblclick', (event) => {
      if ((event.target as HTMLElement).closest('button, input, select, textarea')) return;
      openWindow();
    });
    previewContainer.appendChild(title);
    if (search?.isOpen()) attachSearchBar();

    if (shownLines.length > 0) {
      renderDiffLines(diffContent, shownLines, {
        layout: diffLayout,
        collapseContext: !getState().diffFullContext,
        search: search?.renderOptions() ?? null,
      });
    } else {
      diffContent.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.noDiff')}</div>`;
    }

    previewContainer.appendChild(diffContent);
    // 重建预览时清除上一文件的当前项，避免沿用陈旧的选中变更块
    changeNav?.refresh(true);
    if (search?.isOpen()) search.refresh(false);
    ensureFullDiff(diff);
  };

  /**
   * 只重绘当前预览的差异内容，保留滚动位置
   *
   * 自动布局切换（窗口/侧栏宽度变化）走这里，避免重建标题栏导致焦点丢失。
   */
  const rerenderPreviewContent = (diff: FileDiff): void => {
    const content = previewContainer?.querySelector<HTMLElement>('.gm-file-diff-content');
    if (!content) {
      renderPreview(diff);
      return;
    }
    const scrollTop = content.scrollTop;
    const scrollLeft = content.scrollLeft;
    const shownLines = shownDiffOf(diff).lines ?? [];
    if (shownLines.length > 0) {
      renderDiffLines(content, shownLines, {
        layout: diffLayout,
        collapseContext: !getState().diffFullContext,
        search: search?.renderOptions() ?? null,
      });
    } else {
      content.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.noDiff')}</div>`;
    }
    content.scrollTop = scrollTop;
    content.scrollLeft = scrollLeft;
    syncSplitScroll(content);
    changeNav?.refresh();
    if (search?.isOpen()) search.refresh(false);
  };

  /** 重绘当前选中预览内容（查找关闭/选项切换时使用，保留标题栏与查找条） */
  const rerenderActiveDiffContent = (): void => {
    const diff = selectedDiff();
    if (!diff) return;
    rerenderPreviewContent(diff);
  };

  /**
   * 完整文件模式下懒加载当前文件完整上下文差异
   * 先展示已有仅差异内容，加载完成后原地重绘并保持滚动位置
   */
  function ensureFullDiff(diff: FileDiff): void {
    if (disposed) return;
    if (!getState().diffFullContext) {
      resetFullDiff();
      return;
    }
    const commit = getState().selectedCommit;
    if (!commit) return;
    const key = fullDiffKey(diff);
    if (fullDiffCache?.key === key || fullDiffPendingKey === key) return;
    const seq = ++fullDiffSeq;
    fullDiffPendingKey = key;
    service.getFileDiff(
      directory,
      diff.path,
      commit.parents[0] ?? '',
      commit.hash,
      diff.oldPath,
      getState().diffIgnoreWhitespace,
      true,
    ).then((full) => {
      if (disposed || seq !== fullDiffSeq || fullDiffPendingKey !== key) return;
      fullDiffPendingKey = null;
      fullDiffCache = { key, diff: { ...diff, ...full } };
      const current = selectedDiff();
      if (current && fullDiffKey(current) === key) {
        rerenderPreviewContent(current);
      }
    }).catch((error) => {
      if (disposed || seq !== fullDiffSeq || fullDiffPendingKey !== key) return;
      fullDiffPendingKey = null;
      console.error(JSON.stringify({ prefix: '[file-diff]', event: 'full_context_error', error: String(error) }));
      void host.toast({ kind: 'error', message: t('file.fullContextLoadFailed') }).catch(() => {});
    });
  }

  search = createDiffSearchController({
    getLines: () => {
      const diff = selectedDiff();
      return diff ? shownDiffOf(diff).lines ?? [] : [];
    },
    getContent: () => previewContainer?.querySelector<HTMLElement>('.gm-file-diff-content') ?? null,
    rerender: () => rerenderActiveDiffContent(),
    onClose: () => detachSearchBar(),
  });

  symbolControl = createDiffSymbolControl({
    getPath: () => selectedPath,
    getLines: () => {
      const diff = selectedDiff();
      return diff ? shownDiffOf(diff).lines ?? [] : [];
    },
    getContent: () => previewContainer?.querySelector<HTMLElement>('.gm-file-diff-content') ?? null,
  });

  changeNav = createDiffChangeNav({
    getContent: () => previewContainer?.querySelector<HTMLElement>('.gm-file-diff-content') ?? null,
    onStep: (delta) => { navigateChange(delta); },
  });

  /** 打开文件右键菜单（传入当前提交上下文与内联选中回调） */
  const openFileMenu = (event: MouseEvent, diff: FileDiff): void => {
    const commit = getState().selectedCommit;
    showFileContextMenu(event, diff, service, directory, {
      commitHash: commit?.hash ?? null,
      baseHash: commit?.parents[0] ?? null,
      diffs: getState().diffs,
      onShowDiff: (path) => selectFile(path),
      allowHostFiles,
    });
  };

  /** 是否处于「未选提交」的待命态（历史视图初始状态） */
  const isStandby = (): boolean => {
    const state = getState();
    return state.selectedCommit === null && state.diffs.length === 0;
  };

  /** 待命态整块显示引导，隐藏标题栏与文件列表 */
  const updateStandby = (): void => {
    if (!standbyEl) return;
    const standby = isStandby();
    standbyEl.hidden = !standby;
    if (titleEl) titleEl.hidden = standby;
    if (splitAreaEl) splitAreaEl.hidden = standby;
  };

  /** 更新视图切换按钮的按下态 */
  const updateViewButtons = (): void => {
    const state = getState();
    const listView = effectiveFileListViewMode(state.diffViewMode, state.diffs.map(diff => diff.path));
    titleEl?.querySelectorAll<HTMLElement>('[data-view]').forEach((btn) => {
      const active = btn.getAttribute('data-view') === listView;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };

  const render = () => {
    if (disposed) return;
    container.innerHTML = '';

    // 标题 + 视图工具
    const state = getState();
    const listView = effectiveFileListViewMode(state.diffViewMode, state.diffs.map(diff => diff.path));
    titleEl = html`
      <div class="gm-file-diff-title">
        <span class="gm-file-diff-title-label">
          ${t('file.changedFiles')} <span class="gm-file-diff-title-count">${state.diffs.length}</span>
        </span>
        ${state.diffsSource
          ? html`
            <span class="gm-file-diff-source">
              <span class="gm-file-diff-source-text">${t('commit.compareLocal')} · ${state.diffsSource.hash.slice(0, 7)}</span>
              <button type="button" class="gm-file-diff-source-close" data-action="clear-diffs-source"
                title="${t('filter.clear')}" aria-label="${t('filter.clear')}">${getIcon('close')}</button>
            </span>
          `
          : ''}
        <span class="gm-file-diff-title-stats">
          <span class="gm-file-diff-additions" data-role="additions">+0</span>
          <span class="gm-file-diff-deletions" data-role="deletions">-0</span>
        </span>
        <span class="gm-file-diff-title-actions">
          <button type="button" class="gm-file-diff-viewbtn" data-view="tree"
            aria-pressed="${listView === 'tree' ? 'true' : 'false'}"
            title="${t('file.treeView')}">${t('file.treeView')}</button>
          <button type="button" class="gm-file-diff-viewbtn" data-view="flat"
            aria-pressed="${listView === 'flat' ? 'true' : 'false'}"
            title="${t('file.flatView')}">${t('file.flatView')}</button>
          <button type="button" class="gm-file-diff-expand" data-action="expand-window"
            aria-label="${t('file.expand')}" title="${t('file.expand')}">${getIcon('expandWindow')}</button>
        </span>
      </div>
    `;
    titleEl.querySelector('[data-view="tree"]')?.addEventListener('click', () => {
      setState(s => { s.diffViewMode = 'tree'; });
    });
    titleEl.querySelector('[data-view="flat"]')?.addEventListener('click', () => {
      setState(s => { s.diffViewMode = 'flat'; });
    });
    titleEl.querySelector('[data-action="expand-window"]')?.addEventListener('click', openWindow);
    titleEl.querySelector('[data-action="clear-diffs-source"]')?.addEventListener('click', () => {
      setState(s => { s.diffsSource = null; });
      window.dispatchEvent(new CustomEvent('gm:clear-diffs-source'));
    });
    container.appendChild(titleEl);

    // 文件列表 + 预览 (上下分割)
    const splitArea = html`
      <div class="gm-file-diff-split"></div>
    `;

    // 文件列表
    listContainer = html`
      <div class="gm-file-diff-list" role="listbox" tabindex="0"
        aria-label="${t('file.changedFiles')}"></div>
    `;

    listContainer.addEventListener('mouseenter', (e) => {
      const target = (e.target as HTMLElement).closest('[data-path]');
      if (target) (target as HTMLElement).classList.add('gm-file-diff-item-hover');
    }, true);

    listContainer.addEventListener('mouseleave', (e) => {
      const target = (e.target as HTMLElement).closest('[data-path]');
      if (target) {
        const el = target as HTMLElement;
        el.classList.remove('gm-file-diff-item-hover');
        el.classList.toggle('gm-file-diff-item-selected', el.getAttribute('data-path') === selectedPath);
      }
    }, true);

    listContainer.addEventListener('click', (e) => {
      // 目录行：切换折叠（树状视图）
      const dirRow = (e.target as HTMLElement).closest<HTMLElement>('[data-dir-path]');
      if (dirRow) {
        const dirPath = dirRow.getAttribute('data-dir-path');
        if (!dirPath) return;
        activeItem = { id: `dir:${dirPath}`, kind: 'dir', dirPath, depth: 0 };
        if (collapsedDirs.has(dirPath)) collapsedDirs.delete(dirPath);
        else collapsedDirs.add(dirPath);
        renderFileList();
        updateSelectionClasses();
        return;
      }

      const path = findPathFromEvent(e);
      if (path) {
        selectFile(path);
        // 点击后把焦点留在列表上，方便继续用 ↑/↓ 浏览
        listContainer?.focus();
      }
    });

    // 统一键盘控制器：树状/扁平共用 ↑/↓/Home/End/←/→/Enter/Space/Shift+F10
    const list = listContainer;
    fileKeyboard = createFileListKeyboard({
      list,
      getItems: () => currentListItems,
      getActive: () => {
        if (activeItem) {
          const found = currentListItems.find(item => item.id === activeItem!.id);
          if (found) return found;
        }
        if (selectedPath) {
          const selected = currentListItems.find(item => item.kind === 'file' && item.key === selectedPath);
          if (selected) return selected;
        }
        return currentListItems[0] ?? null;
      },
      setActive: (item) => { activeItem = item; },
      onSelectFile: (item) => {
        if (item.key) selectFile(item.key);
      },
      onToggleDir: (item) => {
        if (item.dirPath === undefined) return;
        activeItem = item;
        if (collapsedDirs.has(item.dirPath)) collapsedDirs.delete(item.dirPath);
        else collapsedDirs.add(item.dirPath);
        renderFileList();
        updateSelectionClasses();
      },
      onContextMenu: (event, item) => {
        if (item.key === undefined) return;
        const diff = getState().diffs.find(entry => entry.path === item.key);
        if (diff) openFileMenu(event, diff);
      },
      getRowElement: (item) => {
        if (item.kind === 'file' && item.key !== undefined) {
          return Array.from(list.querySelectorAll<HTMLElement>('[data-path]'))
            .find(el => el.getAttribute('data-path') === item.key) ?? null;
        }
        if (item.kind === 'dir' && item.dirPath !== undefined) {
          return Array.from(list.querySelectorAll<HTMLElement>('[data-dir-path]'))
            .find(el => el.getAttribute('data-dir-path') === item.dirPath) ?? null;
        }
        return null;
      },
      onActiveChange: () => {
        const active = activeItem
          ? currentListItems.find(item => item.id === activeItem!.id)
          : null;
        if (!active) return;
        const row = active.kind === 'file'
          ? Array.from(list.querySelectorAll<HTMLElement>('[data-path]'))
            .find(el => el.getAttribute('data-path') === active.key)
          : Array.from(list.querySelectorAll<HTMLElement>('[data-dir-path]'))
            .find(el => el.getAttribute('data-dir-path') === active.dirPath);
        row?.scrollIntoView?.({ block: 'nearest' });
      },
    });
    list.addEventListener('keydown', (event) => fileKeyboard?.onKeydown(event));

    listContainer.addEventListener('contextmenu', (e) => {
      const path = findPathFromEvent(e);
      if (path) {
        e.preventDefault();
        const diff = getState().diffs.find(d => d.path === path);
        if (diff) openFileMenu(e, diff);
      }
    });

    splitArea.appendChild(listContainer);

    // 列表与差异之间的分隔条
    const resizer = html`
      <div class="gm-file-diff-resizer" role="separator" aria-orientation="horizontal"
        tabindex="0" aria-label="${t('file.resizeList')}" title="${t('file.resizeList')}"></div>
    `;
    let resizeStartRatio = listRatio;
    resizerHandle?.dispose();
    resizerHandle = bindResizer(resizer, {
      axis: 'y',
      activeClass: 'gm-resizing-v',
      min: 15,
      max: 70,
      getValue: () => listRatio * 100,
      keyStep: () => (splitArea.getBoundingClientRect().height || 1) * 0.04,
      onStart: () => {
        resizeStartRatio = listRatio;
      },
      onDrag: (delta) => {
        const height = splitArea.getBoundingClientRect().height || 1;
        setListRatio(resizeStartRatio + delta / height);
      },
      onReset: () => setListRatio(DEFAULT_LIST_RATIO),
    });
    splitArea.appendChild(resizer);

    // 差异预览
    previewContainer = html`
      <div class="gm-file-diff-preview"></div>
    `;
    splitArea.appendChild(previewContainer);

    container.appendChild(splitArea);
    splitAreaEl = splitArea;

    // 未选提交时的待命态：与「提交详情」页签空态使用同一套视觉
    standbyEl = html`
      <div class="gm-file-diff-standby" hidden>
        <span class="gm-detail-empty-icon" aria-hidden="true">${getIcon('history')}</span>
        <span class="gm-detail-empty-title">${t('commit.noSelection')}</span>
        <span class="gm-detail-empty-hint">${t('commit.noSelectionHint')}</span>
      </div>
    `;
    container.appendChild(standbyEl);

    // 渲染文件列表
    renderFileList();
    applyListRatio();
    updateTitleCount();
    updateViewButtons();

    renderPreview(null);
    updateStandby();

    // 订阅 diffs / selectedCommit，变化时局部更新标题计数 + 文件列表 + 待命态
    if (unsubscribe) unsubscribe();
    unsubscribe = subscribeFields(['diffs', 'selectedCommit', 'diffWrapLines', 'diffViewMode', 'diffFullContext', 'diffIgnoreWhitespace', 'diffsSource'], (changed) => {
      if (disposed) return;
      // 「与本地比较」来源标识变化时重建标题行（含来源标签与清除按钮）
      if (changed.includes('diffsSource') && !changed.includes('diffs')) {
        render();
        return;
      }
      if (changed.includes('diffViewMode')) {
        updateViewButtons();
        renderFileList();
        updateSelectionClasses();
      }
      if (changed.includes('diffWrapLines')) {
        const content = previewContainer?.querySelector<HTMLElement>('.gm-file-diff-content');
        if (content) {
          content.classList.toggle('gm-wrap-lines', getState().diffWrapLines);
          syncSplitScroll(content);
        }
      }
      if (changed.includes('diffIgnoreWhitespace')) {
        resetFullDiff();
      }
      if (changed.includes('diffFullContext') && !changed.includes('diffs')) {
        const current = selectedDiff();
        if (current) {
          renderPreview(current);
          updateSelectionClasses();
        }
      }
      if (changed.includes('diffs')) {
        updateTitleCount();
        renderFileList();
        updateViewButtons();
        const current = selectedDiff();
        if (current) {
          renderPreview(current);
          updateSelectionClasses();
        } else {
          selectedPath = null;
          renderPreview(null);
        }
      }
      updateStandby();
    });
  };

  const updateTitleCount = () => {
    if (!titleEl) return;
    const diffs = getState().diffs;
    const countSpan = titleEl.querySelector('.gm-file-diff-title-count');
    if (countSpan) countSpan.textContent = String(diffs.length);
    const additions = diffs.reduce((sum, diff) => sum + diff.additions, 0);
    const deletions = diffs.reduce((sum, diff) => sum + diff.deletions, 0);
    const addEl = titleEl.querySelector('[data-role="additions"]');
    const delEl = titleEl.querySelector('[data-role="deletions"]');
    if (addEl) addEl.textContent = `+${additions}`;
    if (delEl) delEl.textContent = `-${deletions}`;
    const statsEl = titleEl.querySelector('[data-role="additions"]')?.parentElement as HTMLElement | null;
    if (statsEl) statsEl.style.display = diffs.length === 0 ? 'none' : '';
  };

  const renderFileList = () => {
    if (!listContainer) return;
    const state = getState();
    const viewMode = effectiveFileListViewMode(state.diffViewMode, state.diffs.map(diff => diff.path));
    listContainer.setAttribute('role', viewMode === 'tree' ? 'tree' : 'listbox');
    listContainer.setAttribute('aria-label', t('file.changedFiles'));
    listContainer.innerHTML = '';
    if (state.diffs.length === 0) {
      currentListItems = [];
      listContainer.innerHTML = `<div class="gm-file-diff-empty">${t('file.noChanges')}</div>`;
      fileKeyboard?.sync();
      return;
    }

    if (viewMode === 'tree') {
      currentListItems = flattenFileTree(state.diffs, collapsedDirs).map(row => (
        row.kind === 'file'
          ? { id: `file:${row.diff.id ?? row.diff.path}`, kind: 'file' as const, key: row.diff.id ?? row.diff.path, depth: row.depth }
          : { id: `dir:${row.tail.path}`, kind: 'dir' as const, dirPath: row.tail.path, depth: row.depth, collapsed: row.collapsed }
      ));
      listContainer.appendChild(renderFileTree(state.diffs, {
        selectedPath,
        collapsedDirs,
        onToggleDir: (dirPath) => {
          if (collapsedDirs.has(dirPath)) collapsedDirs.delete(dirPath);
          else collapsedDirs.add(dirPath);
          renderFileList();
          updateSelectionClasses();
        },
        onSelectFile: (diff) => selectFile(diff.path),
        onContextMenuFile: (event, diff) => {
          event.preventDefault();
          openFileMenu(event, diff);
        },
        fileClass: 'gm-file-diff-tree-row',
      }));
      fileKeyboard?.sync();
      return;
    }

    currentListItems = state.diffs.map(diff => ({
      id: `file:${diff.id ?? diff.path}`,
      kind: 'file' as const,
      key: diff.id ?? diff.path,
      depth: 0,
    }));
    for (const diff of state.diffs) {
      listContainer.appendChild(createFileDiffRow(diff, {
        selected: diff.path === selectedPath,
        onClick: (event) => {
          event.stopPropagation();
          selectFile(diff.path);
        },
        onContextMenu: (event) => {
          event.preventDefault();
          event.stopPropagation();
          openFileMenu(event, diff);
        },
      }));
    }
    fileKeyboard?.sync();
  };

  /** 内联差异区 Ctrl/Cmd+F 查找差异内容；点击内容让容器可聚焦 */
  const onPreviewKeyDown = (event: KeyboardEvent): void => {
    if (disposed) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.key.toLowerCase() !== 'f') return;
    if (!selectedPath || container.closest('[hidden]')) return;
    const target = event.target as HTMLElement | null;
    if (!previewContainer || !target || !previewContainer.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    openSearch();
  };
  const onPreviewPointerDown = (event: PointerEvent): void => {
    if (disposed) return;
    const target = event.target as HTMLElement | null;
    const content = previewContainer?.querySelector<HTMLElement>('.gm-file-diff-content');
    if (!content || !target || !content.contains(target)) return;
    if (target.closest('button, input, select, textarea, a')) return;
    content.focus({ preventScroll: true });
  };
  /** 内联预览内容区右键：与列表行、大窗口一致打开当前文件菜单 */
  const onPreviewContextMenu = (event: MouseEvent): void => {
    if (disposed || !previewContainer) return;
    const target = event.target as HTMLElement | null;
    if (!target || !previewContainer.contains(target)) return;
    if (target.closest('button, input, select, textarea, a')) return;
    const diff = selectedDiff();
    if (!diff) return;
    event.preventDefault();
    openFileMenu(event, diff);
  };
  container.addEventListener('keydown', onPreviewKeyDown);
  container.addEventListener('pointerdown', onPreviewPointerDown);
  container.addEventListener('contextmenu', onPreviewContextMenu);

  /**
   * 窗口宽度变化时自动切换默认布局
   * 用户手动选过布局（layoutPinned）后不再干预。
   */
  const onWindowResize = (): void => {
    if (layoutPinned) return;
    // 隐藏页签里 clientWidth 为 0，此时保持当前布局，等 ResizeObserver 在可见后纠正
    if (container.clientWidth <= 0) return;
    const next = defaultDiffLayout(container.clientWidth);
    if (next === diffLayout) return;
    diffLayout = next;
    const diff = selectedPath ? getState().diffs.find(item => item.path === selectedPath) ?? null : null;
    if (diff) rerenderPreviewContent(diff);
  };
  window.addEventListener('resize', onWindowResize);
  // 侧栏宽度也可能因详情栏拖动而改变，能观测时一并响应
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => onWindowResize())
    : null;
  resizeObserver?.observe(container);

  const dispose = () => {
    disposed = true;
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener(NAV_DIFF_FILE_EVENT, onNavFile);
    window.removeEventListener(NAV_DIFF_CHANGE_EVENT, onNavChange);
    resizeObserver?.disconnect();
    container.removeEventListener('keydown', onPreviewKeyDown);
    container.removeEventListener('pointerdown', onPreviewPointerDown);
    container.removeEventListener('contextmenu', onPreviewContextMenu);
    resizerHandle?.dispose();
    resizerHandle = null;
    optionsControl.dispose();
    symbolControl?.dispose();
    symbolControl = null;
    changeNav?.dispose();
    changeNav = null;
    search?.dispose();
    search = null;
    document.body.classList.remove('gm-resizing-v');
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
  render();
  return { dispose };
}
