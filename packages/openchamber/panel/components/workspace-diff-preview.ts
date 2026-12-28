/**
 * 工作区差异预览（右栏）
 *
 * 与历史视图的 `file-diff.ts` 分开：数据来自 `state.workspace`，
 * 复用 `diff-lines` 的行渲染、`diff-layout-toggle` 的并排/统一切换与 `file-status` 的状态样式。
 * 提供放大按钮：由父级打开本地更改差异大窗口，在笔记本宽度下全屏分析差异；
 * 未选中、加载中、二进制、截断与无差异分别给出提示态。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import { getState, setState, subscribeFields, type FileDiff, type WorkspaceEntryRef } from '../state';
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import {
  createDiffOptionsControl,
  defaultDiffLayout,
  type DiffOptionsControlHandle,
} from './diff-layout-toggle';
import { createFilePathElement } from './file-path';
import { getStatusClass, type FileStatusLabel } from './file-status';
import { canEditSource } from './file-diff-actions';
import { createDiffSearchController } from './diff-search';
import { createDiffSymbolControl } from './symbol-outline';
import { createDiffChangeNav, type DiffChangeStepResult } from './diff-changes';
import { createDiffFileNav } from './diff-file-nav';

/** 未选中时的统计合计（可选）：已知增删行数合计；存在未知统计的未跟踪文件时 unknown=true */
export interface WorkspaceDiffEmptyStats {
  additions: number;
  deletions: number;
  unknown?: boolean;
}

/** 预览更新入参 */
export interface WorkspaceDiffPreviewUpdate {
  /** 当前选中的工作区条目；null 表示未选中 */
  selection: WorkspaceEntryRef | null;
  /** 已拼好的路径标签（重命名时形如 `old → new`） */
  pathLabel: string | null;
  /** 状态展示文案（可能是本地化文案，如「未跟踪」/「冲突」） */
  statusLabel: string | null;
  /** 状态语义类型（A/D/M/R/C），用于着色；不传时按 statusLabel 的字母字符推断 */
  statusKind?: FileStatusLabel | null;
  /** 所在侧标签（已暂存/未暂存/未跟踪），由调用方翻译好传入 */
  sectionLabel: string | null;
  diff: FileDiff | null;
  loading: boolean;
  /** 差异加载失败（显示错误提示与重试，而不是「无差异」） */
  error?: boolean;
  /** 错误态点击重试 */
  onRetry?: () => void;
  /** 复制当前文件路径 */
  onCopyPath?: () => void;
  /** 编辑当前源文件（宿主 files 能力不可用时不传） */
  onEditSource?: () => void;
  /** 在差异内容区右键当前文件（标题栏按钮/输入控件除外） */
  onContextMenu?: (event: MouseEvent, diff: FileDiff) => void;
  /** 可选：未选中时展示的统计合计；不传则不显示 */
  emptyStats?: WorkspaceDiffEmptyStats | null;
  /** 上一个/下一个文件（文件间快捷跳转） */
  onPrevFile?: () => void;
  onNextFile?: () => void;
  /** 文件级步进器位置（← 当前/总数 files →），由父级按完整文件顺序计算 */
  filePosition?: { current: number; total: number } | null;
  /** 点击 ↑/↓ 更改按钮时的完整步进处理（跨文件跳转由父级接管）；不传时仅在当前文件内跳转 */
  onChangeStep?: (delta: number) => void;
  /** 放大当前差异到独立大窗口 */
  onExpand?: () => void;
  /** 逐行/按块暂存模式（null 表示当前文件不可逐行暂存） */
  stageMode?: 'stage' | 'unstage' | null;
  /** 暂存/取消暂存单行（FileDiff.lines 扁平下标） */
  onStageLine?: (lineIndex: number) => void;
  /** 暂存/取消暂存整个 hunk */
  onStageHunk?: (hunkIndex: number) => void;
}

/** 预览句柄 */
export interface WorkspaceDiffPreviewHandle {
  update: (next: WorkspaceDiffPreviewUpdate) => void;
  /**
   * 在当前文件的差异中跳到上一处/下一处更改（不跨文件）
   * @param delta 正数向后 / 负数向前
   * @param reset 是否先清除当前选中变更块（跨文件落点/回绕时传 true）
   * @returns 移动结果；到达文件内首/尾返回 after-end / before-start，由调用方决定跨文件
   */
  navigateChange: (delta: number, reset?: boolean) => DiffChangeStepResult;
  dispose: () => void;
}

/** 状态语义到主题类的映射（无显式类型时按状态字符推断，未知按修改处理） */
function statusClassOf(kind: FileStatusLabel | null | undefined, label: string): string {
  const resolved = kind
    ?? (label === 'A' || label === 'D' || label === 'M' || label === 'R' || label === 'C'
      ? label as FileStatusLabel
      : null);
  return getStatusClass(resolved ?? 'M');
}

/** 未选中/提示态的消息元素 */
function messageElement(text: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'gm-workspace-diff-message gm-file-diff-empty';
  el.textContent = text;
  return el;
}

/** 两次更新的选中项是否相同 */
function sameSelection(a: WorkspaceEntryRef | null, b: WorkspaceEntryRef | null): boolean {
  if (!a || !b) return a === b;
  return a.path === b.path && a.section === b.section;
}

/** 两次更新的统计合计是否相同 */
function sameStats(a: WorkspaceDiffEmptyStats | null | undefined, b: WorkspaceDiffEmptyStats | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.additions === b.additions
    && a.deletions === b.deletions
    && Boolean(a.unknown) === Boolean(b.unknown);
}

/** 入参是否与当前状态等价（用于跳过轮询导致的重复重绘，保留滚动位置与展开状态） */
function samePreviewState(a: WorkspaceDiffPreviewUpdate, b: WorkspaceDiffPreviewUpdate): boolean {
  return sameSelection(a.selection, b.selection)
    && a.pathLabel === b.pathLabel
    && a.statusLabel === b.statusLabel
    && (a.statusKind ?? null) === (b.statusKind ?? null)
    && a.sectionLabel === b.sectionLabel
    && a.diff === b.diff
    && a.loading === b.loading
    && Boolean(a.error) === Boolean(b.error)
    && Boolean(a.onRetry) === Boolean(b.onRetry)
    && Boolean(a.onCopyPath) === Boolean(b.onCopyPath)
    && Boolean(a.onEditSource) === Boolean(b.onEditSource)
    && Boolean(a.onContextMenu) === Boolean(b.onContextMenu)
    && Boolean(a.onPrevFile) === Boolean(b.onPrevFile)
    && Boolean(a.onNextFile) === Boolean(b.onNextFile)
    && (a.filePosition?.current ?? -1) === (b.filePosition?.current ?? -1)
    && (a.filePosition?.total ?? 0) === (b.filePosition?.total ?? 0)
    && Boolean(a.onChangeStep) === Boolean(b.onChangeStep)
    && Boolean(a.onExpand) === Boolean(b.onExpand)
    && (a.stageMode ?? null) === (b.stageMode ?? null)
    && Boolean(a.onStageLine) === Boolean(b.onStageLine)
    && Boolean(a.onStageHunk) === Boolean(b.onStageHunk)
    && sameStats(a.emptyStats, b.emptyStats);
}

/**
 * 创建工作区差异预览
 * @param container 挂载容器
 * @returns 句柄（update / dispose）
 */
export function createWorkspaceDiffPreview(container: HTMLElement): WorkspaceDiffPreviewHandle {
  let disposed = false;
  let state: WorkspaceDiffPreviewUpdate = {
    selection: null,
    pathLabel: null,
    statusLabel: null,
    statusKind: null,
    sectionLabel: null,
    diff: null,
    loading: false,
    error: false,
    onRetry: undefined,
    onCopyPath: undefined,
    onEditSource: undefined,
    onContextMenu: undefined,
    onExpand: undefined,
    stageMode: null,
    onStageLine: undefined,
    onStageHunk: undefined,
    emptyStats: null,
  };
  /** 布局在本实例内保持（切换文件不重置）；宽度未知（隐藏/无布局环境）时保持并排 */
  let layout: DiffLayout = container.clientWidth > 0
    ? defaultDiffLayout(container.clientWidth)
    : 'split';
  /** 用户手动切换过布局后，不再随容器宽度自动调整 */
  let layoutPinned = false;
  /** 当前差异内容容器（布局切换时只重绘它，保留标题栏与按钮焦点） */
  let contentEl: HTMLElement | null = null;
  /** 是否已经渲染过（首次 update 必须渲染，即使入参与默认空态相同） */
  let hasRendered = false;
  /** 文件内更改块导航（与文件级上一个/下一个分开） */
  const changeNav = createDiffChangeNav({
    getContent: () => contentEl,
    onStep: (delta) => {
      if (state.onChangeStep) state.onChangeStep(delta);
      else changeNav.navigate(delta);
    },
  });
  /** 文件级步进器（← 1/2 files →） */
  const fileNav = createDiffFileNav({
    onPrev: () => state.onPrevFile?.(),
    onNext: () => state.onNextFile?.(),
  });

  /** 渲染差异内容区（标题栏之下的部分） */
  const renderDiffBodyContent = (): void => {
    if (disposed || !contentEl) return;
    const { diff, loading, error } = state;
    contentEl.classList.remove('gm-split-diff', 'gm-split-diff-single');
    contentEl.innerHTML = '';

    if (loading) {
      const loadingEl = document.createElement('div');
      loadingEl.className = 'gm-workspace-diff-loading';
      loadingEl.setAttribute('role', 'status');
      loadingEl.textContent = t('compare.loading');
      contentEl.appendChild(loadingEl);
      return;
    }
    if (error) {
      const errorEl = document.createElement('div');
      errorEl.className = 'gm-workspace-diff-error';
      errorEl.setAttribute('role', 'alert');
      const message = document.createElement('span');
      message.textContent = t('workspace.diffLoadFailed');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'gm-workspace-diff-retry';
      retry.textContent = t('workspace.retry');
      retry.addEventListener('click', () => state.onRetry?.());
      errorEl.append(message, retry);
      contentEl.appendChild(errorEl);
      return;
    }
    if (diff?.binary) {
      contentEl.appendChild(messageElement(t('workspace.binary')));
      return;
    }
    if (diff?.truncated) {
      contentEl.appendChild(messageElement(t('workspace.truncated')));
      return;
    }
    if (!diff || diff.lines.length === 0) {
      contentEl.appendChild(messageElement(t('file.noDiff')));
      return;
    }
    renderDiffLines(contentEl, diff.lines, {
      layout,
      collapseContext: !getState().diffFullContext,
      search: search.renderOptions(),
      stage: state.stageMode && state.onStageLine && state.onStageHunk
        ? {
            mode: state.stageMode,
            onLine: state.onStageLine,
            onHunk: state.onStageHunk,
          }
        : null,
    });
    if (search.isOpen()) search.refresh(false);
  };

  /** 重绘差异内容区，并同步文件内更改导航的锚点、计数与高亮 */
  const renderDiffBody = (resetChangeSelection = false): void => {
    renderDiffBodyContent();
    changeNav.refresh(resetChangeSelection);
  };

  /** 差异内查找控制器（状态在实例内保持，布局/选项重绘后仍可继续导航） */
  const search = createDiffSearchController({
    getLines: () => state.diff?.lines ?? [],
    getContent: () => contentEl,
    rerender: () => renderDiffBody(),
  });

  /** 符号跳转控件（从当前差异行提取函数/类型） */
  const symbolControl = createDiffSymbolControl({
    getPath: () => state.selection?.path ?? null,
    getLines: () => state.diff?.lines ?? [],
    getContent: () => contentEl,
  });

  /**
   * 显示选项控件在实例生命周期内复用同一节点：
   * 重绘标题栏（如切换忽略空白触发重新加载）时只是重新挂载，
   * 已打开的下拉菜单保持打开，可连续切换换行/忽略空白等选项。
   */
  const optionsControl: DiffOptionsControlHandle = createDiffOptionsControl({
    getState: () => ({
      layout,
      wrapLines: getState().diffWrapLines,
      ignoreWhitespace: getState().diffIgnoreWhitespace,
      fullContext: getState().diffFullContext,
    }),
    onLayoutChange: (next) => {
      layout = next;
      layoutPinned = true;
      const scrollTop = contentEl?.scrollTop ?? 0;
      const scrollLeft = contentEl?.scrollLeft ?? 0;
      renderDiffBody();
      if (contentEl) {
        contentEl.scrollTop = scrollTop;
        contentEl.scrollLeft = scrollLeft;
        syncSplitScroll(contentEl);
        changeNav.refresh();
      }
    },
    onWrapLinesChange: (next) => {
      setState(st => { st.diffWrapLines = next; });
    },
    onIgnoreWhitespaceChange: (next) => {
      setState(st => { st.diffIgnoreWhitespace = next; });
    },
    onFullContextChange: (next) => {
      setState(st => { st.diffFullContext = next; });
    },
  });

  /** 未选中时的提示态（含可选的已知统计合计） */
  const renderEmptyState = (): HTMLElement => {
    const stats = state.emptyStats;
    const empty = html`
      <div class="gm-file-diff-empty gm-workspace-diff-empty">
        <span class="gm-file-diff-empty-mark" aria-hidden="true">${getIcon('changes')}</span>
        <span>${t('workspace.selectFile')}</span>
        ${stats
          ? html`
            <span class="gm-file-diff-empty-hint gm-workspace-diff-total">
              <span class="gm-file-diff-additions">+${stats.additions}</span>
              <span class="gm-file-diff-deletions">-${stats.deletions}</span>
              ${stats.unknown ? html`<span class="gm-workspace-diff-unknown">+?</span>` : ''}
            </span>
          `
          : ''}
      </div>
    `;
    return empty;
  };

  /** 整块重绘：标题 + 工具条 + 内容 */
  const render = (resetChangeSelection = false): void => {
    if (disposed) return;
    container.innerHTML = '';
    contentEl = null;

    const root = html`<div class="gm-workspace-diff-preview gm-file-diff-preview"></div>`;
    container.appendChild(root);
    const { selection, pathLabel, statusLabel, statusKind, sectionLabel, diff, loading } = state;
    if (!selection) {
      optionsControl.dispose();
      root.appendChild(renderEmptyState());
      changeNav.refresh(true);
      return;
    }

    // 只有真正渲染逐行差异时才显示布局/换行工具，避免在提示态上出现无效控件
    const hasLineContent = !loading
      && !state.error
      && diff !== null
      && !diff.binary
      && !diff.truncated
      && diff.lines.length > 0;
    // 加载中保留已打开的选项菜单（如切换忽略空白触发的刷新）；其余无内容态关闭残留浮层
    if (!hasLineContent && !loading) optionsControl.dispose();

    const label = pathLabel ?? selection.path;

    const title = html`<div class="gm-file-diff-preview-title"></div>`;
    title.addEventListener('dblclick', (event) => {
      if ((event.target as HTMLElement).closest('button, input, select, textarea')) return;
      state.onExpand?.();
    });
    if (statusLabel) {
      title.appendChild(html`
        <span class="gm-file-diff-status ${statusClassOf(statusKind, statusLabel)}" title="${statusLabel}">${statusLabel}</span>
      `);
    }
    const previewPath = createFilePathElement(label, {
      className: 'gm-file-diff-preview-path',
      raw: label.includes(' → '),
    });
    previewPath.title = label;
    title.appendChild(previewPath);
    if (sectionLabel) {
      title.appendChild(html`<span class="gm-workspace-diff-section">${sectionLabel}</span>`);
    }
    if (diff && !diff.binary && !diff.truncated) {
      title.appendChild(html`
        <span class="gm-file-diff-preview-stats" aria-hidden="true">
          <span class="gm-file-diff-additions">+${diff.additions}</span>
          <span class="gm-file-diff-deletions">-${diff.deletions}</span>
        </span>
      `);
    }
    // 标题第二行只保留一组操作区（左侧放所在侧标签）：
    // 更改跳转 / 复制 / 编辑 / 文件步进器 / 内容工具同组靠右，避免多组各自定位到同一网格单元造成重叠
    const actions = html`<span class="gm-file-diff-preview-actions"></span>`;
    actions.appendChild(changeNav.element);
    if (state.onCopyPath) {
      const copyButton = html`
        <button type="button" class="gm-file-diff-iconbtn" data-action="copy-path"
          title="${t('workspace.copyPath')}" aria-label="${t('workspace.copyPath')}">${getIcon('copy')}</button>
      `;
      copyButton.addEventListener('click', () => state.onCopyPath?.());
      actions.appendChild(copyButton);
    }
    if (state.onEditSource && diff && canEditSource(diff)) {
      const editButton = html`
        <button type="button" class="gm-file-diff-iconbtn" data-action="edit-source"
          title="${t('file.editSource')}" aria-label="${t('file.editSource')}">${getIcon('editSource')}</button>
      `;
      editButton.addEventListener('click', () => state.onEditSource?.());
      actions.appendChild(editButton);
    }
    if (state.onPrevFile || state.onNextFile) {
      actions.appendChild(fileNav.element);
    }
    const hasFileNav = Boolean(state.onPrevFile || state.onNextFile);
    fileNav.update(
      hasFileNav ? state.filePosition?.current ?? -1 : -1,
      hasFileNav ? state.filePosition?.total ?? 0 : 0,
    );
    if (hasLineContent) {
      const searchButton = html`
        <button type="button" class="gm-file-diff-iconbtn" data-action="search-diff"
          title="${t('file.searchInDiff')}" aria-label="${t('file.searchInDiff')}">${getIcon('search')}</button>
      `;
      searchButton.addEventListener('click', () => search.open());
      actions.appendChild(searchButton);
      actions.appendChild(symbolControl.element);
      // 显示选项收进图标菜单：并排/统一、自动换行、忽略空白、完整文件
      actions.appendChild(optionsControl.element);
    }
    if (state.onExpand) {
      const expandButton = html`
        <button type="button" class="gm-file-diff-expand gm-file-diff-expand--labeled" data-action="expand"
          title="${t('file.expand')}" aria-label="${t('file.expand')}">${getIcon('expandWindow')}<span class="gm-file-diff-expand-label">${t('file.expand')}</span></button>
      `;
      expandButton.addEventListener('click', () => state.onExpand?.());
      actions.appendChild(expandButton);
    }
    if (actions.childElementCount > 0) title.appendChild(actions);

    root.appendChild(title);
    root.appendChild(search.element);

    contentEl = html`
      <div class="gm-file-diff-content gm-workspace-diff-content${getState().diffWrapLines ? ' gm-wrap-lines' : ''}"
        data-role="diff-content" tabindex="-1"></div>
    `;
    root.appendChild(contentEl);
    renderDiffBody(resetChangeSelection);
  };

  /**
   * 容器宽度变化：未手动锁定布局时按容器实际宽度自动切换；
   * 隐藏页签（clientWidth=0）保持当前布局，等可见后 ResizeObserver 再纠正
   */
  const onContainerResize = (): void => {
    if (disposed) return;
    const content = contentEl;
    if (layoutPinned || container.clientWidth <= 0) return;
    const next = defaultDiffLayout(container.clientWidth);
    if (next === layout) return;
    layout = next;
    const scrollTop = content?.scrollTop ?? 0;
    const scrollLeft = content?.scrollLeft ?? 0;
    renderDiffBody();
    if (contentEl) {
      contentEl.scrollTop = scrollTop;
      contentEl.scrollLeft = scrollLeft;
      syncSplitScroll(contentEl);
      changeNav.refresh();
    }
  };

  window.addEventListener('resize', onContainerResize);
  // 换行等显示状态全局共享：其他视图切换后同步当前内容
  const unsubscribeWrap = subscribeFields(['diffWrapLines'], () => {
    if (disposed || !contentEl) return;
    contentEl.classList.toggle('gm-wrap-lines', getState().diffWrapLines);
    syncSplitScroll(contentEl);
  });
  // 右侧详情栏可拖动改变宽度，且初始渲染时容器可能仍处于隐藏页签
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => onContainerResize())
    : null;
  resizeObserver?.observe(container);

  /** 预览区内的 Ctrl/Cmd+F 聚焦差异查找，阻止全局「筛选当前视图」抢占 */
  const onPreviewKeyDown = (event: KeyboardEvent): void => {
    if (disposed) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.key.toLowerCase() !== 'f') return;
    if (!state.selection || container.closest('[hidden]')) return;
    event.preventDefault();
    event.stopPropagation();
    search.open();
  };
  const onPreviewPointerDown = (event: PointerEvent): void => {
    if (disposed || !contentEl) return;
    const target = event.target as HTMLElement | null;
    if (!target || !contentEl.contains(target)) return;
    if (target.closest('button, input, select, textarea, a')) return;
    contentEl.focus({ preventScroll: true });
  };
  const onPreviewContextMenu = (event: MouseEvent): void => {
    if (disposed || !state.onContextMenu || !state.diff) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a')) return;
    event.preventDefault();
    state.onContextMenu(event, state.diff);
  };
  container.addEventListener('keydown', onPreviewKeyDown);
  container.addEventListener('pointerdown', onPreviewPointerDown);
  container.addEventListener('contextmenu', onPreviewContextMenu);

  return {
    update: (next: WorkspaceDiffPreviewUpdate): void => {
      if (disposed) return;
      // 轮询会周期性地用相同入参调用 update；等价时跳过重绘，避免滚动条/展开的折叠区/焦点被重置
      if (hasRendered && samePreviewState(state, next)) return;
      const previousSelection = state.selection;
      const selectionChanged = !hasRendered || !sameSelection(previousSelection, next.selection);
      const scrollTop = contentEl?.scrollTop ?? 0;
      const scrollLeft = contentEl?.scrollLeft ?? 0;
      state = { ...next };
      hasRendered = true;
      render(selectionChanged);
      // 同一文件内容刷新（如轮询静默更新）时保留阅读位置；切换文件则回到顶部
      if (contentEl && sameSelection(previousSelection, state.selection)) {
        contentEl.scrollTop = scrollTop;
        contentEl.scrollLeft = scrollLeft;
        syncSplitScroll(contentEl);
        changeNav.refresh();
      }
      // 首次拿到真实内容时，容器可能刚变成可见：按当前宽度校正一次默认布局
      if (container.clientWidth > 0) onContainerResize();
    },
    navigateChange: (delta: number, reset = false): DiffChangeStepResult => {
      if (reset) changeNav.refresh(true);
      return changeNav.navigate(delta);
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('resize', onContainerResize);
      unsubscribeWrap();
      resizeObserver?.disconnect();
      container.removeEventListener('keydown', onPreviewKeyDown);
      container.removeEventListener('pointerdown', onPreviewPointerDown);
      container.removeEventListener('contextmenu', onPreviewContextMenu);
      optionsControl.dispose();
      symbolControl.dispose();
      changeNav.dispose();
      search.dispose();
      contentEl = null;
      container.innerHTML = '';
    },
  };
}
