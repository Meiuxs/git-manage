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
import { getState, setState, subscribeFields, NAV_DIFF_FILE_EVENT, FileDiff } from '../state';
import { ServiceClient } from '../service';
import { showFileContextMenu } from './file-context-menu';
import { showFileDiffWindow } from './file-diff-window';
import { t } from '../i18n';
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import {
  createDiffLayoutToggle,
  defaultDiffLayout,
  type DiffLayoutToggleHandle,
} from './diff-layout-toggle';
import { createFileDiffRow } from './file-row';
import { renderFileTree } from './file-tree';
import { getStatusClass, getStatusLabel } from './file-status';
import { bindResizer, type ResizerHandle } from './resizer';
import { host } from '../host';
import { showTextDialog } from './file-dialogs';

/** 变更文件列表默认占差异区的比例 */
const DEFAULT_LIST_RATIO = 0.34;
/** 文件列表视图：树状（默认）/ 扁平 */
type FileListView = 'tree' | 'flat';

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
  /** 差异行是否自动换行（默认开启；关闭后长行不再折行） */
  let wrapLines = true;
  /** 差异布局：并排（默认）/ 统一；侧栏过窄时默认统一（宽度未知时保持并排） */
  let diffLayout: DiffLayout = container.clientWidth > 0
    ? defaultDiffLayout(container.clientWidth)
    : 'split';
  /** 用户手动切换过布局后，不再随窗口宽度自动调整 */
  let layoutPinned = false;
  /** 文件列表视图：树状（默认）/ 扁平 */
  let listView: FileListView = 'tree';
  /** 分隔条句柄（dispose 时释放） */
  let resizerHandle: ResizerHandle | null = null;
  /** 当前预览的布局按钮句柄（自动切换时同步 aria-pressed） */
  let layoutToggleHandle: DiffLayoutToggleHandle | null = null;
  let listContainer: HTMLElement | null = null;
  let previewContainer: HTMLElement | null = null;
  let selectedPath: string | null = null;
  let unsubscribe: (() => void) | null = null;
  let titleEl: HTMLElement | null = null;
  let splitAreaEl: HTMLElement | null = null;
  let standbyEl: HTMLElement | null = null;
  /** 已折叠的目录（默认全部展开；只在本次面板实例内有效） */
  const collapsedDirs = new Set<string>();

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
    const diff = getState().diffs.find(d => d.path === path) || null;
    renderPreview(diff);
    updateSelectionClasses();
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
    renderPreview(diff);
    updateSelectionClasses();
    const row = Array.from(listContainer?.querySelectorAll<HTMLElement>('[data-path]') ?? [])
      .find(el => el.getAttribute('data-path') === diff.path);
    row?.scrollIntoView?.({ block: 'nearest' });
  };

  const onNavFile = (event: Event): void => {
    if (disposed || container.closest('[hidden]')) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta !== 0) navigateFile(delta > 0 ? 1 : -1);
  };
  window.addEventListener(NAV_DIFF_FILE_EVENT, onNavFile);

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
      onShowDiff: (path) => selectFile(path),
      // 大窗口内右键复用同一菜单；「显示差异」在大窗口内选中，同时同步侧栏预览
      onFileContextMenu: (event, diff, select) => {
        showFileContextMenu(event, diff, service, directory, {
          commitHash: commit?.hash ?? null,
          baseHash: commit?.parents[0] ?? null,
          diffs: state.diffs,
          onShowDiff: select,
          allowHostFiles,
        });
      },
    });
  };

  /** 复制文件路径（历史视图预览头部入口） */
  const copyFilePath = async (path: string): Promise<void> => {
    try {
      await host.writeClipboard(path);
    } catch {
      try {
        await navigator.clipboard.writeText(path);
      } catch {
        void host.toast({ kind: 'error', message: t('workspace.copyFailed') }).catch(() => {});
        return;
      }
    }
    void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
  };

  /** 编辑源文件（历史视图预览头部入口；非会话项目禁用） */
  const editFilePath = async (path: string): Promise<void> => {
    if (!allowHostFiles) {
      void host.toast({ kind: 'info', message: t('project.editSourceSessionOnly') }).catch(() => {});
      return;
    }
    try {
      const file = await host.readFile(path);
      showTextDialog({
        title: t('file.editSource'),
        subtitle: path,
        path,
        content: file.content,
        onSave: async (next) => { await host.writeFile(path, next); },
      });
    } catch (error) {
      void host.toast({
        kind: 'error',
        message: t('file.editFailed'),
        copy: { text: error instanceof Error ? error.message : String(error) },
        dismiss: true,
      }).catch(() => {});
    }
  };

  const renderPreview = (diff: FileDiff | null) => {
    if (!previewContainer) return;
    previewContainer.innerHTML = '';

    if (!diff) {
      previewContainer.innerHTML = `
        <div class="gm-file-diff-empty">
          <span class="gm-file-diff-empty-mark" aria-hidden="true">±</span>
          <span>${t('file.selectDiff')}</span>
          <span class="gm-file-diff-empty-hint">${t('file.selectDiffHint')}</span>
        </div>`;
      return;
    }

    const diffContent = html`
      <div class="gm-file-diff-content ${wrapLines ? 'gm-wrap-lines' : ''}"></div>
    `;

    const pathLabel = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
    const statusLabel = getStatusLabel(diff);
    const statusClass = getStatusClass(statusLabel);
    const layoutToggle = createDiffLayoutToggle(diffLayout, (next) => {
      diffLayout = next;
      layoutPinned = true;
      console.debug(JSON.stringify({ prefix: '[file-diff]', event: 'layout_toggle', layout: diffLayout }));
      // 只重绘差异内容，不重建标题栏：保留布局按钮焦点与滚动位置
      if (diff.lines && diff.lines.length > 0) {
        const scrollTop = diffContent.scrollTop;
        const scrollLeft = diffContent.scrollLeft;
        renderDiffLines(diffContent, diff.lines, { layout: diffLayout });
        diffContent.scrollTop = scrollTop;
        diffContent.scrollLeft = scrollLeft;
        syncSplitScroll(diffContent);
      }
    });
    layoutToggleHandle = layoutToggle;
    const title = html`
      <div class="gm-file-diff-preview-title">
        <span class="gm-file-diff-status ${statusClass}" title="${statusLabel}">${statusLabel}</span>
        <span class="gm-file-diff-preview-path" title="${pathLabel}">${pathLabel}</span>
        <span class="gm-file-diff-preview-stats" aria-hidden="true">
          <span class="gm-file-diff-additions">+${diff.additions}</span>
          <span class="gm-file-diff-deletions">-${diff.deletions}</span>
        </span>
        <span class="gm-file-diff-preview-actions">
          <button type="button" class="gm-file-diff-iconbtn" data-action="copy-path"
            title="${t('workspace.copyPath')}" aria-label="${t('workspace.copyPath')}">${getIcon('copy')}</button>
          <button type="button" class="gm-file-diff-iconbtn" data-action="edit-source"
            title="${t('file.editSource')}" aria-label="${t('file.editSource')}">${getIcon('editSource')}</button>
          <button type="button" class="gm-file-diff-wrap" data-action="prev-file"
            title="${t('file.prevFile')}" aria-label="${t('file.prevFile')}">↑</button>
          <button type="button" class="gm-file-diff-wrap" data-action="next-file"
            title="${t('file.nextFile')}" aria-label="${t('file.nextFile')}">↓</button>
          ${layoutToggle.element}
          <button type="button" class="gm-file-diff-wrap" data-action="wrap"
            aria-pressed="${wrapLines ? 'true' : 'false'}" title="${t('file.wrapLines')}">
            ${t('file.wrapLines')}
          </button>
          <button type="button" class="gm-file-diff-wrap" data-action="ignore-whitespace"
            aria-pressed="${getState().diffIgnoreWhitespace ? 'true' : 'false'}"
            title="${t('file.ignoreWhitespace')}">${t('file.ignoreWhitespace')}</button>
          <button type="button" class="gm-file-diff-expand" data-action="expand"
            aria-label="${t('file.expand')}" title="${t('file.expand')}">⤢</button>
        </span>
      </div>
    `;
    title.querySelector('[data-action="expand"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      openWindow();
    });
    title.querySelector('[data-action="copy-path"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      void copyFilePath(diff.path);
    });
    title.querySelector('[data-action="edit-source"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      void editFilePath(diff.path);
    });
    title.querySelector('[data-action="prev-file"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      navigateFile(-1);
    });
    title.querySelector('[data-action="next-file"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      navigateFile(1);
    });
    title.querySelector('[data-action="ignore-whitespace"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      setState(st => { st.diffIgnoreWhitespace = !st.diffIgnoreWhitespace; });
      title.querySelector('[data-action="ignore-whitespace"]')
        ?.setAttribute('aria-pressed', getState().diffIgnoreWhitespace ? 'true' : 'false');
    });
    title.querySelector('[data-action="wrap"]')?.addEventListener('click', (event) => {
      event.stopPropagation();
      wrapLines = !wrapLines;
      diffContent.classList.toggle('gm-wrap-lines', wrapLines);
      syncSplitScroll(diffContent);
      title.querySelector('[data-action="wrap"]')?.setAttribute('aria-pressed', wrapLines ? 'true' : 'false');
      console.debug(JSON.stringify({ prefix: '[file-diff]', event: 'wrap_toggle', wrapLines }));
    });
    previewContainer.appendChild(title);

    if (diff.lines && diff.lines.length > 0) {
      renderDiffLines(diffContent, diff.lines, { layout: diffLayout });
    } else {
      diffContent.innerHTML = `<div class="gm-file-diff-empty-inline">${t('file.noDiff')}</div>`;
    }

    previewContainer.appendChild(diffContent);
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
    if (diff.lines && diff.lines.length > 0) {
      renderDiffLines(content, diff.lines, { layout: diffLayout });
    }
    content.scrollTop = scrollTop;
    content.scrollLeft = scrollLeft;
    syncSplitScroll(content);
  };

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
    titleEl = html`
      <div class="gm-file-diff-title">
        <span class="gm-file-diff-title-label">
          ${t('file.changedFiles')} <span class="gm-file-diff-title-count">${state.diffs.length}</span>
        </span>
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
            aria-label="${t('file.expand')}" title="${t('file.expand')}">⤢</button>
        </span>
      </div>
    `;
    titleEl.querySelector('[data-view="tree"]')?.addEventListener('click', () => {
      listView = 'tree';
      updateViewButtons();
      renderFileList();
      updateSelectionClasses();
    });
    titleEl.querySelector('[data-view="flat"]')?.addEventListener('click', () => {
      listView = 'flat';
      updateViewButtons();
      renderFileList();
      updateSelectionClasses();
    });
    titleEl.querySelector('[data-action="expand-window"]')?.addEventListener('click', openWindow);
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

    // 键盘选择文件：↑/↓/Home/End 在可见行之间移动并即时预览
    listContainer.addEventListener('keydown', (e) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      const rows = Array.from(listContainer?.querySelectorAll<HTMLElement>('[data-path]') ?? []);
      if (rows.length === 0) return;
      e.preventDefault();

      const current = selectedPath
        ? rows.findIndex(row => row.getAttribute('data-path') === selectedPath)
        : -1;
      let next: number;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = rows.length - 1;
      else if (e.key === 'ArrowUp') next = current <= 0 ? 0 : current - 1;
      else next = current < 0 ? 0 : Math.min(rows.length - 1, current + 1);

      const row = rows[next]!;
      const path = row.getAttribute('data-path');
      if (path) {
        selectFile(path);
        row.scrollIntoView?.({ block: 'nearest' });
      }
    });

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
    unsubscribe = subscribeFields(['diffs', 'selectedCommit'], (changed) => {
      if (disposed) return;
      if (changed.includes('diffs')) {
        updateTitleCount();
        renderFileList();
        const diffs = getState().diffs;
        const current = selectedPath ? diffs.find(d => d.path === selectedPath) : null;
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
    listContainer.innerHTML = '';
    if (state.diffs.length === 0) {
      listContainer.innerHTML = `<div class="gm-file-diff-empty">${t('file.noChanges')}</div>`;
      return;
    }

    if (listView === 'tree') {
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
      return;
    }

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
  };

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
    layoutToggleHandle?.update(next);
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
    resizeObserver?.disconnect();
    resizerHandle?.dispose();
    resizerHandle = null;
    document.body.classList.remove('gm-resizing-v');
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
  render();
  return { dispose };
}
