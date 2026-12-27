/**
 * 分支比较视图
 * 对齐 IntelliJ IDEA 的 Compare Branches：
 * - 顶部两个分支选择器，可任选两个分支比较（默认使用调用方传入的分支）
 * - 左侧上下两个提交列表：上方为 A 独有提交，下方为 B 独有提交
 * - 右侧显示选中提交的详情与变更文件
 *
 * ┌──────────────────────────────────────────────────────────┐
 * │ [⇄] [A ▼] 与 [B ▼] 比较                              [×] │
 * │──────────────────────────────────┬───────────────────────│
 * │ A 独有的提交 (N)                 │ 提交详情              │
 * │ ● abc1234 feat: xxx              │ 哈希 / 作者 / 日期    │
 * │──────────────────────────────────│ 变更文件              │
 * │ B 独有的提交 (M)                 │ ● file.ts +12 -3      │
 * │ ● def5678 fix: yyy                 │                       │
 * └──────────────────────────────────┴───────────────────────│
 */

import { html } from '../html';
import { getState, setState, subscribeFields, CommitInfo, FileDiff, Branch } from '../state';
import { ServiceClient } from '../service';
import { t, getLang } from '../i18n';
import { formatOperationError } from './errors';
import { getIcon } from '../icons';
import { showDropdownMenu } from './dropdown-menu';
import { renderDiffLines, syncSplitScroll, type DiffLayout } from './diff-lines';
import { createDiffLayoutToggle, createDiffOptionsControl, defaultDiffLayout } from './diff-layout-toggle';
import { createDiffSearchController, type DiffSearchController } from './diff-search';
import { getStatusClass, getStatusLabel } from './file-status';
import { setupDialogShell, focusFirstDialogControl, type DialogShellHandle } from './dialogs';
import { bindResizer, type ResizerHandle } from './resizer';
import { isTopmostOverlay } from './overlay-stack';
import { host } from '../host';

/** 视图关闭时的清理句柄 */
export interface CompareViewHandle {
  /** 关闭视图并释放资源（幂等） */
  dispose: () => void;
}

/**
 * 渲染内联错误文案并附「复制」按钮（复制完整原始错误日志）
 * @param raw 原始错误文本
 * @param fallbackKey 兜底文案键
 * @param className 错误容器类名
 */
function createCompareError(raw: string, fallbackKey: string, className: string): HTMLElement {
  const box = document.createElement('div');
  box.className = className;
  const text = document.createElement('span');
  text.textContent = formatOperationError(raw, fallbackKey).message;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'gm-compare-error-copy';
  copy.textContent = t('detail.copy');
  copy.title = t('detail.copy');
  copy.addEventListener('click', (event) => {
    event.stopPropagation();
    void Promise.resolve()
      .then(() => host.writeClipboard(raw))
      .then(() => { copy.textContent = t('detail.copied'); })
      .catch(() => {
        try {
          void navigator.clipboard.writeText(raw).then(() => { copy.textContent = t('detail.copied'); }).catch(() => {});
        } catch { /* ignore */ }
      });
  });
  box.append(text, ' ', copy);
  return box;
}

/** 比较视图覆盖层元素 id（单例，重复打开时先关闭旧的） */
const OVERLAY_ID = 'git-compare-branches';
/** 左右分栏默认占比 */
const DEFAULT_SPLIT_RATIO = 0.56;
/** 比较对话框最大宽度（与 styles.css 的 .gm-compare-dialog 保持一致） */
const DIALOG_MAX_WIDTH = 1080;

/**
 * 估算右侧详情区可用宽度
 *
 * 对话框宽度取 min(1080, 96vw)，右侧占比为 1 - 分栏比例，再扣掉分隔条。
 * 用估算值而不是 window.innerWidth * 0.44：宽窗口下对话框有上限，
 * 直接按窗口算会高估详情区宽度。
 */
function estimateDetailWidth(): number {
  const dialogWidth = Math.min(DIALOG_MAX_WIDTH, window.innerWidth * 0.96);
  return dialogWidth * (1 - DEFAULT_SPLIT_RATIO) - 8;
}

/**
 * 格式化提交时间：7 天内显示相对时间，其余按当前语言显示日期
 * @param date 提交时间（ISO 字符串）
 * @returns 展示用时间文案
 */
function formatDate(date: string): string {
  const d = new Date(date);
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffMin < 1) return t('time.justNow');
  if (diffMin < 60) return t('time.minutesAgo', { n: diffMin });
  if (Math.floor(diffMin / 60) < 24) return t('time.hoursAgo', { n: Math.floor(diffMin / 60) });
  if (Math.floor(diffMin / 1440) < 7) return t('time.daysAgo', { n: Math.floor(diffMin / 1440) });
  return d.toLocaleDateString(getLang());
}

/**
 * 渲染单个提交列表区域
 * @param commits 提交列表
 * @param emptyText 空列表提示
 * @param onCommitClick 点击提交行的回调
 * @returns 列表 DOM 元素
 */
function renderCommitList(
  commits: CommitInfo[],
  emptyText: string,
  onCommitClick: (commit: CommitInfo) => void,
): HTMLElement {
  const list = document.createElement('div');
  list.className = 'gm-compare-list';

  if (commits.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'gm-compare-empty';
    empty.textContent = emptyText;
    list.appendChild(empty);
    return list;
  }

  for (const commit of commits) {
    const row = document.createElement('div');
    row.dataset.hash = commit.hash;
    row.className = 'gm-compare-row';

    const dot = document.createElement('span');
    dot.className = 'gm-compare-dot';
    dot.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="currentColor"/></svg>';
    row.appendChild(dot);

    const hashEl = document.createElement('span');
    hashEl.className = 'gm-compare-hash';
    hashEl.textContent = commit.shortHash;
    row.appendChild(hashEl);

    const msgEl = document.createElement('span');
    msgEl.className = 'gm-compare-msg';
    msgEl.textContent = commit.message;
    msgEl.title = commit.message;
    row.appendChild(msgEl);

    const dateEl = document.createElement('span');
    dateEl.className = 'gm-compare-date';
    dateEl.textContent = formatDate(commit.date);
    row.appendChild(dateEl);

    const authorEl = document.createElement('span');
    authorEl.className = 'gm-compare-author';
    authorEl.textContent = commit.authorName;
    row.appendChild(authorEl);

    row.addEventListener('mouseenter', () => { row.classList.add('gm-compare-row-hover'); });
    row.addEventListener('mouseleave', () => { row.classList.remove('gm-compare-row-hover'); });
    row.addEventListener('click', () => onCommitClick(commit));

    list.appendChild(row);
  }

  return list;
}

/**
 * 打开分支比较视图
 * 左侧列出两个分支各自独有的提交，右侧展示选中提交的详情与变更文件
 * 重复打开时先关闭上一个视图
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param branches 可选分支列表（供两个选择器使用）
 * @param initialLeft 左侧分支初始值
 * @param initialRight 右侧分支初始值
 * @returns 视图句柄
 */
export function showCompareBranchesView(
  service: ServiceClient,
  directory: string,
  branches: Branch[],
  initialLeft: string,
  initialRight: string,
): CompareViewHandle {
  // 重复打开时先走上一实例的 close，移除它注册的 document 级监听
  const previous = document.getElementById(OVERLAY_ID) as
    | (HTMLElement & { __close?: () => void })
    | null;
  previous?.__close?.();
  previous?.remove();

  let closed = false;
  /** 当前比较的左/右分支 */
  let leftBranch = initialLeft;
  let rightBranch = initialRight;
  /** 当前选中的提交（详情请求按它去重，避免竞态覆盖） */
  let selectedHash: string | null = null;
  /** 当前展开的文件路径（布局切换时保留展开状态） */
  let expandedPath: string | null = null;
  /** 最近一次渲染的详情数据：布局切换时就地重绘，不重新请求 */
  let rendered: { commit: CommitInfo; detail: CommitInfo | null; diffs: FileDiff[] } | null = null;
  /** 当前选中提交（忽略空白变化时重新加载详情） */
  let selectedCommit: CommitInfo | null = null;
  /** 完整文件模式按提交/文件/忽略空白缓存懒加载结果 */
  const fullDiffCache = new Map<string, FileDiff>();
  const fullDiffPending = new Set<string>();
  let fullDiffSeq = 0;
  /** 差异内查找控制器（仅作用于当前展开的文件差异） */
  let search: DiffSearchController | null = null;
  /** 左右分栏占比（每个视图实例独立，打开时复位） */
  let splitRatio = DEFAULT_SPLIT_RATIO;
  /** 差异布局：并排（默认）/ 统一；详情区过窄时默认统一 */
  let compareLayout: DiffLayout = defaultDiffLayout(estimateDetailWidth(), 420);
  /** 用户手动切换过布局后，不再随窗口宽度自动调整 */
  let layoutPinned = false;
  const layoutToggle = createDiffLayoutToggle(compareLayout, (next) => {
    compareLayout = next;
    layoutPinned = true;
    console.debug(JSON.stringify({ prefix: '[compare]', event: 'layout_toggle', layout: compareLayout }));
    rerenderExpandedDiff();
  });

  const overlay = html`
    <div id="${OVERLAY_ID}" class="gm-compare-overlay">
      <div class="gm-compare-dialog">
        <!-- 标题栏 + 分支选择 -->
        <div class="gm-compare-toolbar">
          <span class="gm-compare-icon">${getIcon('compareBranch')}</span>
          <button id="compare-left-btn" class="gm-compare-branch-btn"></button>
          <span class="gm-compare-with">${t('compare.with')}</span>
          <button id="compare-right-btn" class="gm-compare-branch-btn"></button>
          <span id="compare-summary" class="gm-compare-summary"></span>
          <span class="gm-compare-spacer"></span>
          <button type="button" id="compare-search-btn" class="gm-file-diff-iconbtn" data-action="search-diff"
            title="${t('file.searchInDiff')}" aria-label="${t('file.searchInDiff')}" hidden>${getIcon('search')}</button>
          <span id="compare-options-host"></span>
          ${layoutToggle.element}
          <button type="button" id="compare-close" title="${t('sidebar.close')}"
            aria-label="${t('sidebar.close')}" class="gm-compare-close">×</button>
        </div>

        <div class="gm-compare-body">
          <!-- 左：两个提交列表 -->
          <div class="gm-compare-columns">
            <div class="gm-compare-section-header">
              <span id="compare-left-title" class="gm-compare-section-title"></span>
              <span id="compare-left-count" class="gm-compare-section-count">…</span>
            </div>
            <div id="compare-left-list" class="gm-compare-left-list">
              <div class="gm-compare-empty">${t('compare.loading')}</div>
            </div>

            <div class="gm-compare-section-header">
              <span id="compare-right-title" class="gm-compare-section-title"></span>
              <span id="compare-right-count" class="gm-compare-section-count">…</span>
            </div>
            <div id="compare-right-list" class="gm-compare-right-list">
              <div class="gm-compare-empty">${t('compare.loading')}</div>
            </div>
          </div>

          <!-- 可拖动的左右分栏分隔条 -->
          <div id="compare-resizer" class="gm-compare-resizer" role="separator" aria-orientation="vertical"
            tabindex="0" aria-label="${t('compare.resizePanel')}" title="${t('compare.resizePanel')}"></div>

          <!-- 右：选中提交的详情 + 变更文件 + 具体 diff -->
          <div class="gm-compare-detail-container">
            <div id="compare-detail" class="gm-compare-detail" tabindex="-1">
              <div class="gm-compare-detail-empty">${t('commit.noSelection')}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  overlay.setAttribute('aria-label', t('sidebar.compareBranch'));
  document.body.appendChild(overlay);
  const dialogShell: DialogShellHandle = setupDialogShell(overlay);

  const leftListEl = overlay.querySelector('#compare-left-list') as HTMLElement;
  const rightListEl = overlay.querySelector('#compare-right-list') as HTMLElement;
  const leftCountEl = overlay.querySelector('#compare-left-count') as HTMLElement;
  const rightCountEl = overlay.querySelector('#compare-right-count') as HTMLElement;
  const leftTitleEl = overlay.querySelector('#compare-left-title') as HTMLElement;
  const rightTitleEl = overlay.querySelector('#compare-right-title') as HTMLElement;
  const leftBtn = overlay.querySelector('#compare-left-btn') as HTMLButtonElement;
  const rightBtn = overlay.querySelector('#compare-right-btn') as HTMLButtonElement;
  const detailEl = overlay.querySelector('#compare-detail') as HTMLElement;
  const summaryEl = overlay.querySelector('#compare-summary') as HTMLElement;
  const columnsEl = overlay.querySelector('.gm-compare-columns') as HTMLElement;
  const bodyEl = overlay.querySelector('.gm-compare-body') as HTMLElement;
  const resizerEl = overlay.querySelector('#compare-resizer') as HTMLElement;
  const detailContainerEl = overlay.querySelector('.gm-compare-detail-container') as HTMLElement;
  const searchButton = overlay.querySelector('#compare-search-btn') as HTMLButtonElement;

  /** 把左右分栏比例写到内联宽度 */
  const applySplitRatio = (): void => {
    columnsEl.style.width = `${(splitRatio * 100).toFixed(1)}%`;
  };
  applySplitRatio();

  /**
   * 详情区可用宽度变化时自动切换默认布局
   * 用户手动选过布局（layoutPinned）后不再干预。
   */
  const onWindowResize = (): void => {
    if (layoutPinned) return;
    const width = detailEl.clientWidth > 0 ? detailEl.clientWidth : estimateDetailWidth();
    const next = defaultDiffLayout(width, 420);
    if (next === compareLayout) return;
    compareLayout = next;
    layoutToggle.update(next);
    rerenderExpandedDiff();
  };
  window.addEventListener('resize', onWindowResize);

  // 左右分栏拖动：双击复位，键盘 ←/→ 每次 2%
  let resizeStartRatio = splitRatio;
  let resizerHandle: ResizerHandle | null = null;
  resizerHandle = bindResizer(resizerEl, {
    axis: 'x',
    activeClass: 'gm-resizing-h',
    min: 32,
    max: 74,
    getValue: () => splitRatio * 100,
    keyStep: () => (bodyEl.getBoundingClientRect().width || 1) * 0.02,
    onStart: () => {
      resizeStartRatio = splitRatio;
    },
    onDrag: (delta) => {
      const width = bodyEl.getBoundingClientRect().width || 1;
      splitRatio = Math.min(0.74, Math.max(0.32, resizeStartRatio + delta / width));
      applySplitRatio();
      // 分栏改宽会改变详情区可用宽度，用户未手动锁定布局时跟随切换
      onWindowResize();
    },
    onReset: () => {
      splitRatio = DEFAULT_SPLIT_RATIO;
      applySplitRatio();
    },
  });

  /** 关闭视图并释放资源（幂等） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    window.removeEventListener('resize', onWindowResize);
    resizerHandle?.dispose();
    unsubscribeState();
    optionsControl.dispose();
    search?.dispose();
    document.body.classList.remove('gm-resizing-h');
    document.removeEventListener('keydown', onKeydown);
    dialogShell.dispose();
    overlay.remove();
  };
  (overlay as HTMLElement & { __close?: () => void }).__close = close;

  /** Escape 键关闭 */
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    // 上层还有对话框时，Escape 只交给最上层处理
    if (!isTopmostOverlay(overlay)) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKeydown);

  const closeButton = overlay.querySelector<HTMLElement>('#compare-close');
  closeButton?.addEventListener('click', close);
  focusFirstDialogControl(overlay, closeButton);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  /** 完整文件缓存键：提交 / 文件 / 忽略空白任一变化都需重新加载 */
  const fullDiffKey = (commit: CommitInfo, diff: FileDiff): string =>
    `${commit.hash}|${diff.path}|${getState().diffIgnoreWhitespace ? 'w' : ''}`;

  /** 当前状态下文件应展示的差异：完整文件开启且已加载时优先使用完整上下文 */
  const displayDiff = (diff: FileDiff): FileDiff => {
    if (!rendered || !getState().diffFullContext) return diff;
    return fullDiffCache.get(fullDiffKey(rendered.commit, diff)) ?? diff;
  };

  /** 当前展开的文件差异（含完整文件缓存） */
  const expandedDiff = (): FileDiff | null => {
    if (!rendered || expandedPath === null) return null;
    const diff = rendered.diffs.find(item => item.path === expandedPath);
    return diff ? displayDiff(diff) : null;
  };

  /** 当前展开的差异内容容器 */
  const activeDiffContent = (): HTMLElement | null => {
    if (expandedPath === null) return null;
    return Array.from(detailEl.querySelectorAll<HTMLElement>('[data-compare-diff]'))
      .find(el => el.dataset.compareDiff === expandedPath) ?? null;
  };

  /** 同步搜索按钮显隐：仅当前展开文件有逐行内容时可搜索 */
  const updateSearchButton = (): void => {
    const diff = expandedDiff();
    searchButton.hidden = !diff || (diff.lines?.length ?? 0) === 0;
  };

  /**
   * 按需懒加载当前展开文件的完整上下文差异
   * 先展示已有差异，加载完成后原地重绘并保持滚动位置
   */
  const ensureFullDiff = (commit: CommitInfo, diff: FileDiff): void => {
    if (closed || !getState().diffFullContext) return;
    if (typeof service.getFileDiff !== 'function') return;
    const key = fullDiffKey(commit, diff);
    if (fullDiffCache.has(key) || fullDiffPending.has(key)) return;
    fullDiffPending.add(key);
    const seq = ++fullDiffSeq;
    const ignoreWs = getState().diffIgnoreWhitespace;
    const commitHash = commit.hash;
    const path = diff.path;
    void service.getFileDiff(
      directory,
      diff.path,
      commit.parents?.[0] ?? '',
      commit.hash,
      diff.oldPath,
      ignoreWs,
      true,
    ).then((full) => {
      fullDiffPending.delete(key);
      if (closed || seq !== fullDiffSeq || selectedHash !== commitHash) return;
      if (getState().diffIgnoreWhitespace !== ignoreWs) return;
      fullDiffCache.set(key, { ...diff, ...full });
      if (expandedPath === path && rendered?.commit.hash === commitHash) {
        rerenderExpandedDiff();
        updateSearchButton();
      }
    }).catch((error) => {
      fullDiffPending.delete(key);
      if (closed || seq !== fullDiffSeq || selectedHash !== commitHash) return;
      console.error(JSON.stringify({
        prefix: '[compare]',
        event: 'full_context_error',
        hash: commitHash,
        path,
        error: String(error),
      }));
      void host.toast({ kind: 'error', message: t('file.fullContextLoadFailed') }).catch(() => {});
      if (expandedPath === path && rendered?.commit.hash === commitHash) {
        rerenderExpandedDiff();
      }
    });
  };

  /**
   * 填充文件展开区（按当前布局渲染，布局切换时复用）
   * @param content 展开区容器
   * @param diff 文件差异
   */
  const fillFileContent = (content: HTMLElement, diff: FileDiff): void => {
    content.classList.toggle('gm-wrap-lines', getState().diffWrapLines);
    content.innerHTML = '';
    const display = displayDiff(diff);
    if (!display.lines || display.lines.length === 0) {
      const noDiff = document.createElement('div');
      noDiff.className = 'gm-compare-no-diff';
      noDiff.textContent = t('file.noDiff');
      content.appendChild(noDiff);
      return;
    }
    renderDiffLines(content, display.lines, {
      layout: compareLayout,
      collapseContext: !getState().diffFullContext,
      search: search?.renderOptions() ?? null,
    });
    if (search?.isOpen()) search.refresh(false);
  };

  /**
   * 按当前布局重绘已展开的文件差异
   *
   * 只替换展开区内容，保留详情滚动位置与布局按钮焦点；
   * 详情正在加载（DOM 中还没有展开区）时什么也不做，避免用旧数据覆盖加载态。
   */
  const rerenderExpandedDiff = (): void => {
    if (!rendered || expandedPath === null) return;
    const content = activeDiffContent();
    const diff = rendered.diffs.find(item => item.path === expandedPath);
    if (!content || !diff) return;
    const scrollTop = content.scrollTop;
    const scrollLeft = content.scrollLeft;
    fillFileContent(content, diff);
    content.scrollTop = scrollTop;
    content.scrollLeft = scrollLeft;
    syncSplitScroll(content);
  };

  /** 差异内查找：搜索当前展开文件的逐行差异 */
  search = createDiffSearchController({
    getLines: () => expandedDiff()?.lines ?? [],
    getContent: () => activeDiffContent(),
    rerender: () => rerenderExpandedDiff(),
  });
  detailContainerEl.insertBefore(search.element, detailEl);

  /** 显示选项菜单：与内联预览/工作区预览/大窗口共享布局、换行、忽略空白与完整文件 */
  const optionsControl = createDiffOptionsControl({
    getState: () => ({
      layout: compareLayout,
      wrapLines: getState().diffWrapLines,
      ignoreWhitespace: getState().diffIgnoreWhitespace,
      fullContext: getState().diffFullContext,
    }),
    onLayoutChange: (next) => {
      compareLayout = next;
      layoutPinned = true;
      layoutToggle.update(next);
      console.debug(JSON.stringify({ prefix: '[compare]', event: 'layout_toggle', layout: compareLayout }));
      rerenderExpandedDiff();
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
  overlay.querySelector('#compare-options-host')?.appendChild(optionsControl.element);

  /** 比较视图内 Ctrl/Cmd+F 打开当前展开差异的查找条，避免被全局筛选快捷键抢占 */
  overlay.addEventListener('keydown', (event) => {
    if (closed) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.key.toLowerCase() !== 'f') return;
    const diff = expandedDiff();
    if (!diff || (diff.lines?.length ?? 0) === 0) return;
    event.preventDefault();
    event.stopPropagation();
    search?.open();
  });
  searchButton.addEventListener('click', () => { search?.open(); });
  // 点击差异正文或详情空白区域时把焦点留在对话框内，保证 Ctrl/Cmd+F 仍命中比较视图
  detailEl.addEventListener('pointerdown', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('button, input, select, textarea, a, [role="button"]')) return;
    const focusTarget = target.closest<HTMLElement>('.gm-compare-file-content') ?? detailEl;
    focusTarget.focus({ preventScroll: true });
  });

  /**
   * 渲染提交详情与变更文件到右侧面板
   * 点击文件行会在其下方展开该文件的具体改动（逐行 diff）
   * @param commit 提交
   * @param detail 提交详情（可为空）
   * @param diffs 变更文件列表
   */
  const renderDetail = (commit: CommitInfo, detail: CommitInfo | null, diffs: FileDiff[]): void => {
    detailEl.innerHTML = '';
    updateSearchButton();

    const head = document.createElement('div');
    head.className = 'gm-compare-detail-head';
    const msg = document.createElement('div');
    msg.className = 'gm-compare-detail-msg';
    msg.textContent = commit.message;
    head.appendChild(msg);

    const rows: Array<[string, string]> = [
      [t('detail.hash'), commit.hash],
      [t('detail.author'), `${commit.authorName} <${commit.authorEmail}>`],
      [t('detail.date'), new Date(commit.date).toLocaleString(getLang())],
    ];
    for (const [label, value] of rows) {
      const row = document.createElement('div');
      row.className = 'gm-compare-detail-row';
      const labelEl = document.createElement('span');
      labelEl.className = 'gm-compare-detail-label';
      labelEl.textContent = label;
      const valueEl = document.createElement('span');
      valueEl.className = 'gm-compare-detail-value';
      valueEl.textContent = value;
      row.append(labelEl, valueEl);
      head.appendChild(row);
    }
    detailEl.appendChild(head);

    if (expandedPath !== null && !diffs.some(item => item.path === expandedPath)) {
      expandedPath = null;
      if (search?.isOpen()) search.close();
    }

    // 变更文件列表
    const fileTitle = document.createElement('div');
    fileTitle.className = 'gm-compare-file-title';
    fileTitle.textContent = `${t('file.changedFiles')} (${diffs.length})`;
    detailEl.appendChild(fileTitle);

    if (diffs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gm-compare-empty-hint';
      empty.textContent = t('file.noChanges');
      detailEl.appendChild(empty);
      return;
    }

    for (const diff of diffs) {
      const row = document.createElement('div');
      row.dataset.comparePath = diff.path;
      row.className = 'gm-compare-file-row';

      const caret = document.createElement('span');
      caret.className = 'gm-compare-caret';
      caret.textContent = expandedPath === diff.path ? '▾' : '▸';
      row.appendChild(caret);

      const statusLabel = getStatusLabel(diff);
      const statusEl = document.createElement('span');
      statusEl.className = `gm-file-diff-status ${getStatusClass(statusLabel)}`;
      statusEl.textContent = statusLabel;
      statusEl.title = statusLabel;
      row.appendChild(statusEl);

      const pathEl = document.createElement('span');
      pathEl.className = 'gm-compare-file-path';
      pathEl.textContent = diff.path;
      pathEl.title = diff.path;
      row.appendChild(pathEl);

      const addEl = document.createElement('span');
      addEl.className = 'gm-compare-additions';
      addEl.textContent = `+${diff.additions}`;
      row.appendChild(addEl);

      const delEl = document.createElement('span');
      delEl.className = 'gm-compare-deletions';
      delEl.textContent = `-${diff.deletions}`;
      row.appendChild(delEl);

      // 文件展开区：点击文件行切换展开，逐行渲染该文件改动
      const content = document.createElement('div');
      content.dataset.compareDiff = diff.path;
      content.className = 'gm-compare-file-content';
      content.tabIndex = -1;

      const expanded = expandedPath === diff.path;
      if (expanded) {
        fillFileContent(content, diff);
        row.classList.add('gm-compare-row-selected');
      }
      content.classList.toggle('gm-compare-file-content-active', expanded);
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-expanded', expanded ? 'true' : 'false');

      /** 展开/收起该文件的差异 */
      const toggleRow = (): void => {
        const willExpand = expandedPath !== diff.path;
        // 同一时间只允许展开一个文件：先收起其它已展开行，保持布局与 aria 一致
        if (willExpand) {
          detailEl.querySelectorAll<HTMLElement>('.gm-compare-file-content-active').forEach((el) => {
            if (el === content) return;
            el.classList.remove('gm-compare-file-content-active');
            el.innerHTML = '';
          });
          detailEl.querySelectorAll<HTMLElement>('[data-compare-path]').forEach((el) => {
            if (el === row) return;
            el.classList.remove('gm-compare-row-selected');
            el.setAttribute('aria-expanded', 'false');
            const otherCaret = el.querySelector('.gm-compare-caret');
            if (otherCaret) otherCaret.textContent = '▸';
          });
        }

        expandedPath = willExpand ? diff.path : null;
        caret.textContent = willExpand ? '▾' : '▸';
        row.classList.toggle('gm-compare-row-selected', willExpand);
        row.setAttribute('aria-expanded', willExpand ? 'true' : 'false');
        content.classList.toggle('gm-compare-file-content-active', willExpand);

        if (!willExpand && search?.isOpen()) search.close();
        if (willExpand) {
          fillFileContent(content, diff);
          if (rendered) ensureFullDiff(rendered.commit, diff);
        } else {
          content.innerHTML = '';
        }
        updateSearchButton();
      };

      row.addEventListener('click', toggleRow);
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleRow();
      });

      const wrapper = document.createElement('div');
      wrapper.append(row, content);
      detailEl.appendChild(wrapper);
    }

    // detail 字段（父提交等）存在时补充展示，便于定位提交关系
    if (detail && Array.isArray((detail as unknown as { parents?: string[] }).parents)) {
      const parents = (detail as unknown as { parents?: string[] }).parents ?? [];
      if (parents.length > 0) {
        const parentsTitle = document.createElement('div');
        parentsTitle.className = 'gm-compare-parents-title';
        parentsTitle.textContent = 'parents';
        detailEl.appendChild(parentsTitle);
        const parentsEl = document.createElement('div');
        parentsEl.className = 'gm-compare-parents';
        parentsEl.textContent = parents.join(', ');
        detailEl.appendChild(parentsEl);
      }
    }
  };

  /**
   * 加载并展示某个提交的详情与变更文件
   * 请求返回时若已切换到其他提交则丢弃结果，避免竞态
   * @param commit 目标提交
   * @param loadOptions.keepExpanded 重新加载同一提交（如切换忽略空白）时保留展开文件
   */
  const loadCommitInto = async (
    commit: CommitInfo,
    loadOptions: { keepExpanded?: boolean } = {},
  ): Promise<void> => {
    const keepExpanded = loadOptions.keepExpanded === true;
    selectedHash = commit.hash;
    selectedCommit = commit;
    // 切换提交时收起上一个提交的展开文件，并丢弃旧渲染结果
    if (!keepExpanded) {
      expandedPath = null;
      if (search?.isOpen()) search.close();
    }
    rendered = null;
    updateSearchButton();
    detailEl.innerHTML = `<div class="gm-compare-error">${t('compare.loading')}</div>`;
    try {
      // core 的 git-commit-detail 已同时计算并返回 diffs，直接复用，省掉一次重复的差异计算
      const ignoreWs = getState().diffIgnoreWhitespace;
      const detail = ignoreWs
        ? await service.getCommitDetail(directory, commit.hash, true)
        : await service.getCommitDetail(directory, commit.hash);
      const diffs = detail?.diffs ?? [];
      if (closed || selectedHash !== commit.hash) return;
      rendered = { commit, detail, diffs };
      renderDetail(commit, detail, diffs);
      if (expandedPath !== null) {
        const expanded = diffs.find(item => item.path === expandedPath);
        if (expanded) ensureFullDiff(commit, expanded);
      }
    } catch (e) {
      if (closed || selectedHash !== commit.hash) return;
      console.error(JSON.stringify({
        prefix: '[compare]',
        event: 'commit_detail_error',
        hash: commit.hash,
        error: String(e),
      }));
      if (search?.isOpen()) search.close();
      expandedPath = null;
      detailEl.innerHTML = '';
      detailEl.appendChild(createCompareError(String(e), 'compare.loadFailed', 'gm-compare-error'));
      updateSearchButton();
    }
  };

  /**
   * 用提交列表替换某个区域的占位内容
   * @param target 目标容器
   * @param countEl 计数展示元素
   * @param commits 提交列表
   */
  const fill = (target: HTMLElement, countEl: HTMLElement, commits: CommitInfo[]): void => {
    target.innerHTML = '';
    countEl.textContent = `(${commits.length})`;
    target.appendChild(renderCommitList(commits, t('compare.empty'), (commit) => {
      void loadCommitInto(commit);
    }));
  };

  /** 加载请求序号：快速切换分支时丢弃过期响应 */
  let loadSeq = 0;

  /** 清空提交详情与展开区，避免切换分支/同分支时残留旧数据 */
  const clearDetail = (): void => {
    selectedHash = null;
    selectedCommit = null;
    expandedPath = null;
    rendered = null;
    if (search?.isOpen()) search.close();
    fullDiffCache.clear();
    fullDiffPending.clear();
    fullDiffSeq += 1;
    detailEl.innerHTML = '';
    updateSearchButton();
  };

  /** 拉取两个方向的提交并渲染 */
  const load = async (): Promise<void> => {
    const requestId = ++loadSeq;
    clearDetail();
    leftBtn.textContent = leftBranch;
    rightBtn.textContent = rightBranch;
    leftTitleEl.textContent = t('compare.branchOnly', { branch: leftBranch });
    rightTitleEl.textContent = t('compare.branchOnly', { branch: rightBranch });

    console.debug(JSON.stringify({
      prefix: '[compare]',
      event: 'load_start',
      left: leftBranch,
      right: rightBranch,
    }));

    leftListEl.innerHTML = `<div class="gm-compare-empty">${t('compare.loading')}</div>`;
    rightListEl.innerHTML = `<div class="gm-compare-empty">${t('compare.loading')}</div>`;
    leftCountEl.textContent = '…';
    rightCountEl.textContent = '…';
    summaryEl.textContent = '';

    const leftSnapshot = leftBranch;
    const rightSnapshot = rightBranch;
    try {
      // 左侧：right..left（left 独有）；右侧：left..right（right 独有）
      const [onlyLeft, onlyRight] = await Promise.all([
        service.getLog(directory, `${rightSnapshot}..${leftSnapshot}`),
        service.getLog(directory, `${leftSnapshot}..${rightSnapshot}`),
      ]);
      if (closed || requestId !== loadSeq) return;
      fill(leftListEl, leftCountEl, onlyLeft);
      fill(rightListEl, rightCountEl, onlyRight);
      summaryEl.textContent = onlyLeft.length === 0 && onlyRight.length === 0
        ? t('compare.identical')
        : '';
      console.debug(JSON.stringify({
        prefix: '[compare]',
        event: 'load_done',
        left: leftBranch,
        right: rightBranch,
        leftCount: onlyLeft.length,
        rightCount: onlyRight.length,
      }));
    } catch (e) {
      console.error(JSON.stringify({
        prefix: '[compare]',
        event: 'load_error',
        left: leftBranch,
        right: rightBranch,
        error: String(e),
      }));
      if (closed || requestId !== loadSeq) return;
      for (const [target, countEl] of [[leftListEl, leftCountEl], [rightListEl, rightCountEl]] as const) {
        target.innerHTML = '';
        countEl.textContent = '';
        target.appendChild(createCompareError(String(e), 'compare.loadFailed', 'gm-compare-error-center'));
      }
    }
  };

  /**
   * 打开分支选择下拉菜单
   * @param e 触发事件（定位菜单）
   * @param side 要修改的一侧
   */
  const openBranchPicker = (e: MouseEvent, side: 'left' | 'right'): void => {
    const anchor = (side === 'left' ? leftBtn : rightBtn);
    const currentName = side === 'left' ? leftBranch : rightBranch;
    const items = branches.map(b => ({
      id: b.name,
      label: b.name,
      checked: b.name === currentName,
    }));
    showDropdownMenu(anchor, items, (id) => {
      if (side === 'left') leftBranch = id;
      else rightBranch = id;
      if (leftBranch === rightBranch) {
        // 两侧相同时不做比较，清理旧比较结果并提示重新选择
        loadSeq += 1;
        clearDetail();
        leftListEl.innerHTML = '';
        rightListEl.innerHTML = '';
        leftCountEl.textContent = '';
        rightCountEl.textContent = '';
        summaryEl.textContent = t('compare.sameBranch');
        leftBtn.textContent = leftBranch;
        rightBtn.textContent = rightBranch;
        return;
      }
      void load();
    });
    // 事件参数仅用于记录，菜单定位由锚点元素决定
    void e;
  };

  leftBtn.addEventListener('click', (e) => { openBranchPicker(e, 'left'); });
  rightBtn.addEventListener('click', (e) => { openBranchPicker(e, 'right'); });

  /** 全局显示状态变化：换行、完整文件、忽略空白同步到比较视图 */
  const unsubscribeState = subscribeFields(
    ['diffWrapLines', 'diffFullContext', 'diffIgnoreWhitespace'],
    (changed) => {
      if (closed) return;
      if (changed.includes('diffWrapLines')) {
        const content = activeDiffContent();
        content?.classList.toggle('gm-wrap-lines', getState().diffWrapLines);
        if (content) syncSplitScroll(content);
      }
      if (changed.includes('diffFullContext')) {
        rerenderExpandedDiff();
        if (getState().diffFullContext && rendered) {
          const diff = rendered.diffs.find(item => item.path === expandedPath);
          if (diff) ensureFullDiff(rendered.commit, diff);
        }
      }
      if (changed.includes('diffIgnoreWhitespace')) {
        fullDiffCache.clear();
        fullDiffPending.clear();
        fullDiffSeq += 1;
        if (selectedCommit) void loadCommitInto(selectedCommit, { keepExpanded: true });
      }
    },
  );

  void load();

  return { dispose: close };
}
