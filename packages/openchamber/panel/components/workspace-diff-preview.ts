/**
 * 工作区差异预览（右栏）
 *
 * 与历史视图的 `file-diff.ts` 分开：数据来自 `state.workspace`，
 * 复用 `diff-lines` 的行渲染、`diff-layout-toggle` 的并排/统一切换与 `file-status` 的状态样式。
 * 不提供放大按钮；未选中、加载中、二进制、截断与无差异分别给出提示态。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import { getState, setState, type FileDiff, type WorkspaceEntryRef } from '../state';
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import {
  createDiffLayoutToggle,
  defaultDiffLayout,
  type DiffLayoutToggleHandle,
} from './diff-layout-toggle';
import { getStatusClass, type FileStatusLabel } from './file-status';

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
  /** 可选：未选中时展示的统计合计；不传则不显示 */
  emptyStats?: WorkspaceDiffEmptyStats | null;
  /** 上一个/下一个文件（文件间快捷跳转） */
  onPrevFile?: () => void;
  onNextFile?: () => void;
}

/** 预览句柄 */
export interface WorkspaceDiffPreviewHandle {
  update: (next: WorkspaceDiffPreviewUpdate) => void;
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
    && Boolean(a.onPrevFile) === Boolean(b.onPrevFile)
    && Boolean(a.onNextFile) === Boolean(b.onNextFile)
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
    emptyStats: null,
  };
  /** 布局在本实例内保持（切换文件不重置）；宽度未知（隐藏/无布局环境）时保持并排 */
  let layout: DiffLayout = container.clientWidth > 0
    ? defaultDiffLayout(container.clientWidth)
    : 'split';
  /** 用户手动切换过布局后，不再随容器宽度自动调整 */
  let layoutPinned = false;
  /** 当前标题栏里的布局切换控件（自动切换时同步按下态） */
  let layoutToggleHandle: DiffLayoutToggleHandle | null = null;
  /** 是否自动换行长行（默认开启） */
  let wrapLines = true;
  /** 当前差异内容容器（布局切换时只重绘它，保留标题栏与按钮焦点） */
  let contentEl: HTMLElement | null = null;
  /** 当前换行按钮 */
  let wrapButton: HTMLButtonElement | null = null;
  /** 是否已经渲染过（首次 update 必须渲染，即使入参与默认空态相同） */
  let hasRendered = false;

  /** 渲染差异内容区（标题栏之下的部分） */
  const renderDiffBody = (): void => {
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
    renderDiffLines(contentEl, diff.lines, { layout });
  };

  /** 未选中时的提示态（含可选的已知统计合计） */
  const renderEmptyState = (): HTMLElement => {
    const stats = state.emptyStats;
    const empty = html`
      <div class="gm-file-diff-empty gm-workspace-diff-empty">
        <span class="gm-file-diff-empty-mark" aria-hidden="true">±</span>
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
  const render = (): void => {
    if (disposed) return;
    container.innerHTML = '';
    contentEl = null;
    wrapButton = null;

    const root = html`<div class="gm-workspace-diff-preview gm-file-diff-preview"></div>`;
    container.appendChild(root);

    layoutToggleHandle = null;
    const { selection, pathLabel, statusLabel, statusKind, sectionLabel, diff, loading } = state;
    if (!selection) {
      root.appendChild(renderEmptyState());
      return;
    }

    // 只有真正渲染逐行差异时才显示布局/换行工具，避免在提示态上出现无效控件
    const hasLineContent = !loading
      && !state.error
      && diff !== null
      && !diff.binary
      && !diff.truncated
      && diff.lines.length > 0;

    const label = pathLabel ?? selection.path;

    const title = html`<div class="gm-file-diff-preview-title"></div>`;
    if (statusLabel) {
      title.appendChild(html`
        <span class="gm-file-diff-status ${statusClassOf(statusKind, statusLabel)}" title="${statusLabel}">${statusLabel}</span>
      `);
    }
    title.appendChild(html`
      <span class="gm-file-diff-preview-path" title="${label}">${label}</span>
    `);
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

    // 文件级快捷操作：复制路径 / 编辑源文件（右键菜单的可见入口）
    const fileActions = html`<span class="gm-file-diff-preview-actions gm-file-diff-preview-file-actions"></span>`;
    if (state.onCopyPath) {
      const copyButton = html`
        <button type="button" class="gm-file-diff-iconbtn" data-action="copy-path"
          title="${t('workspace.copyPath')}" aria-label="${t('workspace.copyPath')}">${getIcon('copy')}</button>
      `;
      copyButton.addEventListener('click', () => state.onCopyPath?.());
      fileActions.appendChild(copyButton);
    }
    if (state.onEditSource) {
      const editButton = html`
        <button type="button" class="gm-file-diff-iconbtn" data-action="edit-source"
          title="${t('file.editSource')}" aria-label="${t('file.editSource')}">${getIcon('editSource')}</button>
      `;
      editButton.addEventListener('click', () => state.onEditSource?.());
      fileActions.appendChild(editButton);
    }
    if (fileActions.childElementCount > 0) title.appendChild(fileActions);

    const actions = html`<span class="gm-file-diff-preview-actions"></span>`;
    if (state.onPrevFile || state.onNextFile) {
      const prevBtn = html`
        <button type="button" class="gm-file-diff-wrap" data-action="prev-file"
          ${state.onPrevFile ? '' : 'disabled'}
          title="${t('file.prevFile')}" aria-label="${t('file.prevFile')}">↑</button>
      `;
      const nextBtn = html`
        <button type="button" class="gm-file-diff-wrap" data-action="next-file"
          ${state.onNextFile ? '' : 'disabled'}
          title="${t('file.nextFile')}" aria-label="${t('file.nextFile')}">↓</button>
      `;
      prevBtn.addEventListener('click', () => {
        if (state.onPrevFile) state.onPrevFile();
      });
      nextBtn.addEventListener('click', () => {
        if (state.onNextFile) state.onNextFile();
      });
      actions.appendChild(prevBtn);
      actions.appendChild(nextBtn);
    }
    if (hasLineContent) {
      const layoutToggle = createDiffLayoutToggle(layout, (next) => {
        layout = next;
        layoutPinned = true;
        const scrollTop = contentEl?.scrollTop ?? 0;
        const scrollLeft = contentEl?.scrollLeft ?? 0;
        renderDiffBody();
        if (contentEl) {
          contentEl.scrollTop = scrollTop;
          contentEl.scrollLeft = scrollLeft;
          syncSplitScroll(contentEl);
        }
      });
      layoutToggleHandle = layoutToggle;
      actions.appendChild(layoutToggle.element);

      const wrap = html`
        <button type="button" class="gm-file-diff-wrap" data-action="wrap"
          aria-pressed="${wrapLines ? 'true' : 'false'}" title="${t('file.wrapLines')}">
          ${t('file.wrapLines')}
        </button>
      `;
      wrap.addEventListener('click', () => {
        wrapLines = !wrapLines;
        contentEl?.classList.toggle('gm-wrap-lines', wrapLines);
        if (contentEl) syncSplitScroll(contentEl);
        wrapButton?.setAttribute('aria-pressed', wrapLines ? 'true' : 'false');
      });
      wrapButton = wrap instanceof HTMLButtonElement ? wrap : null;
      actions.appendChild(wrap);

      const wsToggle = html`
        <button type="button" class="gm-file-diff-wrap" data-action="ignore-whitespace"
          aria-pressed="${getState().diffIgnoreWhitespace ? 'true' : 'false'}"
          title="${t('file.ignoreWhitespace')}">${t('file.ignoreWhitespace')}</button>
      `;
      wsToggle.addEventListener('click', () => {
        setState(st => { st.diffIgnoreWhitespace = !st.diffIgnoreWhitespace; });
        wsToggle.setAttribute('aria-pressed', getState().diffIgnoreWhitespace ? 'true' : 'false');
      });
      actions.appendChild(wsToggle);
    }
    if (actions.childElementCount > 0) title.appendChild(actions);

    root.appendChild(title);

    contentEl = html`
      <div class="gm-file-diff-content gm-workspace-diff-content${wrapLines ? ' gm-wrap-lines' : ''}"
        data-role="diff-content"></div>
    `;
    root.appendChild(contentEl);
    renderDiffBody();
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
    layoutToggleHandle?.update(next);
    const scrollTop = content?.scrollTop ?? 0;
    const scrollLeft = content?.scrollLeft ?? 0;
    renderDiffBody();
    if (contentEl) {
      contentEl.scrollTop = scrollTop;
      contentEl.scrollLeft = scrollLeft;
      syncSplitScroll(contentEl);
    }
  };

  window.addEventListener('resize', onContainerResize);
  // 右侧详情栏可拖动改变宽度，且初始渲染时容器可能仍处于隐藏页签
  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => onContainerResize())
    : null;
  resizeObserver?.observe(container);

  return {
    update: (next: WorkspaceDiffPreviewUpdate): void => {
      if (disposed) return;
      // 轮询会周期性地用相同入参调用 update；等价时跳过重绘，避免滚动条/展开的折叠区/焦点被重置
      if (hasRendered && samePreviewState(state, next)) return;
      const previousSelection = state.selection;
      const scrollTop = contentEl?.scrollTop ?? 0;
      const scrollLeft = contentEl?.scrollLeft ?? 0;
      state = { ...next };
      hasRendered = true;
      render();
      // 同一文件内容刷新（如轮询静默更新）时保留阅读位置；切换文件则回到顶部
      if (contentEl && sameSelection(previousSelection, state.selection)) {
        contentEl.scrollTop = scrollTop;
        contentEl.scrollLeft = scrollLeft;
        syncSplitScroll(contentEl);
      }
      // 首次拿到真实内容时，容器可能刚变成可见：按当前宽度校正一次默认布局
      if (container.clientWidth > 0) onContainerResize();
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('resize', onContainerResize);
      resizeObserver?.disconnect();
      contentEl = null;
      wrapButton = null;
      layoutToggleHandle = null;
      container.innerHTML = '';
    },
  };
}
