/**
 * 提交列表组件
 * 布局参考 IntelliJ 提交历史区域
 *
 * ┌─────────────────────────────────────────────────────────────┐
 * │ [🔍 文本或哈希] [.*] [Cc] | [分支▼] [用户▼] [日期▼] [路径▼] | [↓] [↻] [⇄] [🔍] [⚙] │
 * │─────────────────────────────────────────────────────────────│
 * │ ● refactor: 使用事件委托重构组件事件绑定    dev  今天 08:06  天火流光 │
 * │ ● fix: 修复 getDirectory 不存在的错误       local  今天 08:01  天火流光 │
 * └─────────────────────────────────────────────────────────────┘
 */

import { html, raw } from '../html';
import {
  getState,
  setState,
  subscribeFields,
  subscribeState,
  CommitInfo,
  PanelState,
} from '../state';
import { ServiceClient } from '../service';
import { t, getLang } from '../i18n';
import { showCommitContextMenu } from './context-menu';
import { showSettingsMenu } from './settings-menu';
import { showGotoDialog, showDateRangeDialog, showPathFilterDialog, showPathTreeDialog, showConfirmDialog } from './dialogs';
import { bindMenuKeyboard } from './menu-keyboard';
import { showDropdownMenu } from './dropdown-menu';
import { showSequenceConflictDialog } from './sequence-conflict';
import type { DropdownMenuItem } from './dropdown-menu';
import { host } from '../host';
import { beginOperation, isOperationActive } from '../operation-status';
import { errorText, formatOperationError, showOperationError } from './errors';
import { getIcon } from '../icons';
import { fetchCommitPage, fetchCommitPageWithRecovery, COMMIT_PAGE_SIZE, toLogQuery, type HistorySearchQuery } from '../commits';
import { hasKnownRef, isStaleRefError, pruneStaleLogBranch, refreshRepositoryRefs } from '../stale-recovery';
import { mountBadge, mountSearchField } from '@openchamber/sdk/ui';
import type {
  BadgeHandle,
  SearchFieldHandle,
} from '@openchamber/sdk/ui';

/** 按钮式触发选择下拉使用的空值选项标识（全部/不过滤） */
const ALL_OPTION_ID = 'all';

/** 提交列表请求代次：并发刷新/加载更多时仅最后一次请求可写入状态 */
let commitRequestSeq = 0;

/** 提交行引用徽标 handle 列表（renderList 重建前与组件 dispose 时统一释放） */
const badgeHandles: BadgeHandle[] = [];

/** 超过该行数启用窗口化渲染（只渲染可视区域附近的行） */
const VIRTUAL_THRESHOLD = 200;
/** 与 .gm-commit-row 高度保持一致（36px） */
const COMMIT_ROW_HEIGHT = 36;
/** 虚拟窗口上下各多渲染的行数 */
const VIRTUAL_OVERSCAN = 8;

export function createCommitListPanel(
  container: HTMLElement,
  service: ServiceClient,
  directory: string,
  onCommitSelect: (commit: CommitInfo) => void
): { dispose: () => void } {
  let disposed = false;
  let listContainer: HTMLElement | null = null;
  let toolbar: HTMLElement | null = null;
  let filterTag: HTMLElement | null = null;
  let unsubscribe: (() => void) | null = null;
  /** displaySettings 按值比较的订阅（settings-menu 原地改对象，引用不变） */
  let unsubscribeDisplay: (() => void) | null = null;
  /** Shift 范围选锚点（组件内 UI 状态，不入全局 store） */
  let lastClickIndex: number | null = null;
  /** 多选提交上下文操作条 */
  let selectionBar: HTMLElement | null = null;
  /** 工具栏过滤入口与「筛选」浮层引用 */
  let filterMenuBtn: HTMLElement | null = null;
  let filterPopover: HTMLElement | null = null;
  let filterPopoverOutside: ((ev: MouseEvent) => void) | null = null;
  let filterPopoverKey: ((ev: KeyboardEvent) => void) | null = null;
  let disposeFilterKeyboard: (() => void) | null = null;
  /** 工具栏过滤按钮引用缓存（toolbar 构建时写入，供激活态刷新复用，避免重复查询 DOM） */
  let filterBtnRefs: {
    filters: HTMLElement | null;
    regex: HTMLElement | null;
    caseSensitive: HTMLElement | null;
    branch: HTMLElement | null;
    user: HTMLElement | null;
    date: HTMLElement | null;
    path: HTMLElement | null;
  } = { filters: null, regex: null, caseSensitive: null, branch: null, user: null, date: null, path: null };
  /** SDK UI Kit 搜索框 handle（提交搜索）：render 重建前与组件 dispose 时统一释放 */
  let searchHandle: SearchFieldHandle | null = null;
  /** 「加载更多」进行中：防重入，并在底部按钮上显示加载文案 */
  let loadingMore = false;
  /** 全历史搜索结果横幅（位于列表上方，独立于 listbox 语义） */
  let historyBanner: HTMLElement | null = null;
  /** 全历史搜索防抖计时器 */
  let historySearchTimer: number | null = null;
  /** 拖拽结束监听（renderList 每次重建时替换，dispose 时移除） */
  let endDragListener: (() => void) | null = null;

  const findCommitFromEvent = (e: Event): CommitInfo | null => {
    const target = e.target as HTMLElement;
    const item = target.closest('[data-hash]');
    if (!item) return null;
    const hash = item.getAttribute('data-hash');
    if (!hash) return null;
    const state = getState();
    return state.filteredCommits.find(c => c.hash === hash) || null;
  };

  /**
   * 拉取远端更新：成功后复用既有刷新逻辑，失败输出结构化错误日志
   */
  
  /**
   * 与本地比较：取当前单选提交的差异写入 state.diffs
   * 无选中提交时输出结构化日志并不发起请求
   */
  
  /**
   * 聚焦工具栏搜索框
   * 搜索框为 Kit mountSearchField，聚焦其内部 .oc-sdk-input
   */
  
  /**
   * 在列表容器内滚动到指定提交行
   * 环境未实现 scrollIntoView（如 jsdom）时降级为按行偏移滚动容器
   * @param hash 提交哈希，空值不处理
   */
  let virtualScrollTimer: number | null = null;

  const scrollToRow = (hash?: string): void => {
    if (!hash) return;
    const scope = listContainer ?? container;
    const target = scope.querySelector<HTMLElement>(`[data-hash="${hash}"]`);
    if (target) {
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'nearest' });
      } else {
        scope.scrollTop = target.offsetTop;
      }
      return;
    }
    // 虚拟窗口下目标行可能尚未渲染：按索引估算滚动位置后重绘
    const state = getState();
    const index = state.filteredCommits.findIndex(c => c.hash === hash);
    if (index < 0 || !listContainer) return;
    const viewport = listContainer.clientHeight || 600;
    const top = index * 36;
    if (top < listContainer.scrollTop) listContainer.scrollTop = top;
    else if (top + 36 > listContainer.scrollTop + viewport) listContainer.scrollTop = top + 36 - viewport;
    renderList();
  };

  /**
   * "跳转到引用"对话框的提交逻辑（返回 true 关闭对话框，false 显示未找到提示）
   * 1. 哈希前缀命中（大小写不敏感）→ 单选该提交并滚动定位
   * 2. 分支名精确命中 → 写入 logBranch 触发既有分支过滤并选中该分支首条提交
   * @param query 去除首尾空白后的查询串
   * @returns 是否命中
   */
  const gotoReference = (query: string): boolean | Promise<boolean> => {
    const state = getState();
    const keyword = query.toLowerCase();

    // 1. 哈希前缀匹配
    const hitCommit = state.allCommits.find(c => c.hash.toLowerCase().startsWith(keyword));
    if (hitCommit) {
      setState(s => {
        s.selectedCommit = hitCommit;
        s.selectedCommits = new Set([hitCommit.hash]);
      });
      onCommitSelect(hitCommit);
      scrollToRow(hitCommit.hash);
      console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'goto_commit', hash: hitCommit.hash }));
      return true;
    }

    // 2. 分支名精确匹配：先按当前已加载提交定位分支 tip，再异步拉取目标分支第一页
    const hitBranch = state.branches.find(b => b.name === query);
    if (hitBranch) {
      setState(s => { s.logBranch = hitBranch.name; });
      const localBranchCommit = hitBranch.commit
        ? state.allCommits.find(c => c.hash.startsWith(hitBranch.commit as string)) ?? null
        : null;
      if (localBranchCommit) {
        setState(s => {
          s.selectedCommit = localBranchCommit;
          s.selectedCommits = new Set([localBranchCommit.hash]);
        });
        onCommitSelect(localBranchCommit);
        scrollToRow(localBranchCommit.hash);
      }
      console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'goto_branch', branchName: hitBranch.name }));
      const paths = getState().filterPaths.length ? [...getState().filterPaths] : undefined;
      const requestId = ++commitRequestSeq;
      void (async () => {
        try {
          const page = await fetchCommitPageWithRecovery(service, directory, { branch: hitBranch.name, paths });
          if (disposed || requestId !== commitRequestSeq) return;
          // 分支在请求期间被外部删除时恢复逻辑会清掉 logBranch，此时不再选中该分支的首条提交
          const branchRecovered = getState().logBranch !== hitBranch.name;
          setState(s => {
            s.allCommits = page.commits;
            s.commitsHasMore = page.hasMore;
            s.commitsError = false;
          });
          filterCommits();
          if (!localBranchCommit && !branchRecovered) {
            const branchCommit = (hitBranch.commit
              ? page.commits.find(c => c.hash.startsWith(hitBranch.commit as string))
              : undefined) ?? page.commits[0] ?? null;
            if (branchCommit) {
              setState(s => {
                s.selectedCommit = branchCommit;
                s.selectedCommits = new Set([branchCommit.hash]);
              });
              onCommitSelect(branchCommit);
              scrollToRow(branchCommit.hash);
            }
          }
        } catch (e) {
          if (!disposed && requestId === commitRequestSeq) {
            setState(s => {
              s.allCommits = [];
              s.filteredCommits = [];
              s.commitsHasMore = false;
              s.commitsError = true;
            });
            showOperationError(e, 'commit.loadListFailed', '[commit-list]', 'goto_branch_load_error');
          }
        }
      })();
      return true;
    }

    // 2.5 引用解析：哈希前缀 / 标签等未加载到当前列表时，交给服务端解析完整哈希后按页查找
    if (typeof service.resolveRevision === 'function') {
      return (async (): Promise<boolean> => {
        let resolved: string | null = null;
        try {
          resolved = await service.resolveRevision(directory, query.trim());
        } catch {
          resolved = null;
        }
        if (resolved) {
          const loadedHit = getState().allCommits.find(c => c.hash === resolved);
          if (loadedHit) {
            setState(s => {
              s.selectedCommit = loadedHit;
              s.selectedCommits = new Set([loadedHit.hash]);
            });
            onCommitSelect(loadedHit);
            scrollToRow(loadedHit.hash);
            return true;
          }
          // 分页向服务器拉取，直到找到目标提交（上限 2000 条，避免超大仓库无限请求）
          const GOTO_MAX_PAGES = 10;
          const GOTO_PAGE_SIZE = 200;
          const branch = getState().logBranch || undefined;
          const paths = getState().filterPaths.length ? [...getState().filterPaths] : undefined;
          let skip = getState().allCommits.length;
          const requestId = ++commitRequestSeq;
          for (let i = 0; i < GOTO_MAX_PAGES; i += 1) {
            const page = await fetchCommitPage(service, directory, {
              branch,
              paths,
              skip,
              pageSize: GOTO_PAGE_SIZE,
            });
            if (disposed || requestId !== commitRequestSeq) return true;
            setState(s => {
              s.allCommits = [...s.allCommits, ...page.commits];
              s.commitsHasMore = page.hasMore;
              s.commitsError = false;
            });
            filterCommits();
            const hit = getState().allCommits.find(c => c.hash === resolved);
            if (hit) {
              setState(s => {
                s.selectedCommit = hit;
                s.selectedCommits = new Set([hit.hash]);
              });
              onCommitSelect(hit);
              scrollToRow(hit.hash);
              console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'goto_commit', hash: hit.hash }));
              return true;
            }
            if (!page.hasMore) break;
            skip += page.commits.length;
          }
        }
        console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'goto_not_found', query }));
        return false;
      })();
    }

    // 3. 未命中
    console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'goto_not_found', query }));
    return false;
  };

  /**
   * 按当前状态刷新工具栏过滤按钮的激活样式（6 个自绘按钮：正则/大小写/分支/用户/日期/路径）
   * 激活/未激活视觉由 __styles__/commit-list.css 的
   * .gm-commit-filter-btn(.gm-commit-filter-btn-active) 承担
   * 映射：btn-regex ← searchRegex；btn-case ← searchCaseSensitive；
   * filter-branch ← logBranch 非空；filter-user ← filterAuthor 非空；
   * btn-filter-date ← filterDateFrom/filterDateTo 任一非空；
   * btn-filter-path ← filterPaths 非空（多选路径数组，空数组 = 不过滤）
   * 触发时机：toolbar 构建后一次 + subscribeFields 订阅回调（仅关注字段变化时执行）
   */
  const updateFilterButtons = (): void => {
    const state = getState();
    const activeFlags: Array<[HTMLElement | null, boolean]> = [
      [filterBtnRefs.regex, state.searchRegex],
      [filterBtnRefs.caseSensitive, state.searchCaseSensitive],
      [filterBtnRefs.branch, !!state.logBranch],
      [filterBtnRefs.user, !!state.filterAuthor],
      [filterBtnRefs.date, !!(state.filterDateFrom || state.filterDateTo)],
      [filterBtnRefs.path, state.filterPaths.length > 0],
    ];
    for (const [btn, active] of activeFlags) {
      if (!btn) continue;
      btn.classList.toggle('gm-commit-filter-btn-active', active);
    }
    // 正则/大小写是 toggle 按钮：同步 aria-pressed，读屏与高亮状态一致
    filterBtnRefs.regex?.setAttribute('aria-pressed', String(state.searchRegex));
    filterBtnRefs.caseSensitive?.setAttribute('aria-pressed', String(state.searchCaseSensitive));

    // 「筛选」入口只统计四个字段过滤器，徽标显示生效数量
    const activeCount = [state.logBranch, state.filterAuthor, state.filterDateFrom || state.filterDateTo, state.filterPaths.length > 0]
      .filter(Boolean).length;
    filterBtnRefs.filters?.classList.toggle('gm-commit-filter-btn-active', activeCount > 0);
    const badge = filterBtnRefs.filters?.querySelector<HTMLElement>('[data-role="filter-count"]');
    if (badge) {
      badge.textContent = activeCount > 0 ? String(activeCount) : '';
      badge.hidden = activeCount === 0;
    }
  };

  /** 关闭「筛选」浮层并移除外部监听（幂等） */
  const closeFilterPopover = (): void => {
    if (!filterPopover) return;
    filterPopover.hidden = true;
    disposeFilterKeyboard?.();
    disposeFilterKeyboard = null;
    filterMenuBtn?.setAttribute('aria-expanded', 'false');
    if (filterPopoverOutside) {
      document.removeEventListener('click', filterPopoverOutside, true);
      filterPopoverOutside = null;
    }
    if (filterPopoverKey) {
      document.removeEventListener('keydown', filterPopoverKey);
      filterPopoverKey = null;
    }
  };

  /** 打开「筛选」浮层：贴着入口按钮定位，空间不足时向上翻转 */
  const openFilterPopover = (): void => {
    if (!filterPopover || !filterMenuBtn) return;
    filterPopover.hidden = false;
    const rect = filterMenuBtn.getBoundingClientRect();
    const width = filterPopover.offsetWidth || 240;
    const height = filterPopover.offsetHeight || 240;
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4));
    const below = rect.bottom + 2;
    const top = below + height > window.innerHeight - 4
      ? Math.max(4, rect.top - height - 2)
      : below;
    filterPopover.style.left = `${left}px`;
    filterPopover.style.top = `${top}px`;
    filterMenuBtn.setAttribute('aria-expanded', 'true');
    disposeFilterKeyboard?.();
    disposeFilterKeyboard = bindMenuKeyboard({
      container: filterPopover,
      itemSelector: '.gm-filter-popover-row',
      onClose: closeFilterPopover,
      // 筛选浮层是组合输入面板（非 menu 语义），不自动抢焦点
      autoFocus: false,
    });

    filterPopoverOutside = (ev: MouseEvent): void => {
      const target = ev.target as Node;
      if (filterPopover?.contains(target) || filterMenuBtn?.contains(target)) return;
      closeFilterPopover();
    };
    filterPopoverKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      closeFilterPopover();
      filterMenuBtn?.focus();
    };
    document.addEventListener('click', filterPopoverOutside, true);
    document.addEventListener('keydown', filterPopoverKey);
  };

  const toggleFilterPopover = (): void => {
    if (!filterPopover) return;
    if (filterPopover.hidden) openFilterPopover();
    else closeFilterPopover();
  };

  /** 清空四个字段过滤（分支/用户/日期/路径）并重新拉取提交 */
  const clearAllFilters = (): void => {
    setState(s => {
      s.logBranch = null;
      s.selectedBranch = null;
      s.filterAuthor = '';
      s.filterDateFrom = '';
      s.filterDateTo = '';
      s.filterPaths = [];
      s.selectedCommits = new Set<string>();
    });
    closeFilterPopover();
    updateFilterButtons();
    updateFilterButtonLabels();
    void refreshCommits(service, directory);
  };

  /** 清空搜索与全部字段过滤（空态「清除筛选」入口） */
  const clearAllListFilters = (): void => {
    const input = toolbar?.querySelector<HTMLInputElement>('.gm-commit-search-slot input');
    if (input && input.value !== '') {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    setState(s => {
      s.commitSearch = '';
      s.logBranch = null;
      s.selectedBranch = null;
      s.filterAuthor = '';
      s.filterDateFrom = '';
      s.filterDateTo = '';
      s.filterPaths = [];
      s.selectedCommits = new Set<string>();
      s.selectedCommit = null;
    });
    updateFilterButtons();
    updateFilterButtonLabels();
    renderFilterTag();
    updateSelectionBar();
    void refreshCommits(service, directory);
  };

  /** 当前是否存在过滤/搜索条件（用于区分「无提交」与「无匹配」空态） */
  const hasActiveListFilters = (): boolean => {
    const state = getState();
    return Boolean(
      state.commitSearch.trim()
      || state.logBranch
      || state.filterAuthor
      || state.filterDateFrom
      || state.filterDateTo
      || state.filterPaths.length > 0,
    );
  };

  /** 打开提交右键菜单（右键、行内 ⋯ 按钮与键盘菜单键共用） */
  const openCommitMenuAt = (commit: CommitInfo, x: number, y: number): void => {
    const state = getState();
    const batch = state.selectedCommits.size > 1 && state.selectedCommits.has(commit.hash)
      ? selectedHashesChronological(state)
      : undefined;
    void service.isWorkingTreeClean(directory)
      .catch(() => false)
      .then((clean) => {
        showCommitContextMenu(
          { clientX: x, clientY: y } as MouseEvent,
          commit,
          service,
          directory,
          batch,
          !clean,
        );
      });
  };

  /** 复制多选提交哈希列表 */
  const copyHashes = async (hashes: string[]): Promise<void> => {
    const text = hashes.join('\n');
    try {
      await host.writeClipboard(text);
    } catch {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        void host.toast({ kind: 'error', message: t('commit.copyFailed') }).catch(() => {});
        return;
      }
    }
    void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
  };

  /** 批量 Cherry-pick（旧→新顺序，遇错中止并刷新） */
  const batchCherryPick = (hashes: string[]): void => {
    showConfirmDialog(t('batch.confirmCherryPick', { n: hashes.length }), async () => {
      if (isOperationActive()) {
        void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
        return;
      }
      const endOperation = beginOperation(t('op.inProgress', { action: t('commit.cherryPick') }));
      let done = 0;
      try {
        for (const hash of hashes) {
          try {
            await service.cherryPick(directory, hash);
            done += 1;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const conflict = message.toLowerCase().includes('conflict')
              || message.toLowerCase().includes('cherry-pick is already in progress');
            if (conflict) {
              await showSequenceConflictDialog(service, directory, 'cherry-pick', () => refreshCommits(service, directory));
              return;
            }
            await refreshCommits(service, directory);
            const payload = formatOperationError(message, 'commit.cherryPickFailed');
            void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
            return;
          }
        }
        await refreshCommits(service, directory);
        console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'batch_cherry_pick_done', count: done }));
        void host.toast({ kind: 'success', message: t('batch.cherryPickDone', { n: done }) }).catch(() => {});
      } finally {
        endOperation();
      }
    });
  };

  /** 批量 Revert（旧→新顺序，遇错中止并刷新） */
  const batchRevert = (hashes: string[]): void => {
    showConfirmDialog(t('batch.confirmRevert', { n: hashes.length }), async () => {
      if (isOperationActive()) {
        void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
        return;
      }
      const endOperation = beginOperation(t('op.inProgress', { action: t('commit.revert') }));
      let done = 0;
      try {
        for (const hash of hashes) {
          try {
            await service.revert(directory, hash);
            done += 1;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const conflict = message.toLowerCase().includes('conflict')
              || message.toLowerCase().includes('revert is already in progress');
            if (conflict) {
              await showSequenceConflictDialog(service, directory, 'revert', () => refreshCommits(service, directory));
              return;
            }
            await refreshCommits(service, directory);
            const payload = formatOperationError(message, 'commit.revertFailed');
            void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
            return;
          }
        }
        await refreshCommits(service, directory);
        void host.toast({ kind: 'success', message: t('batch.revertDone', { n: done }) }).catch(() => {});
      } finally {
        endOperation();
      }
    });
  };

  /** 渲染/刷新多选提交操作条（选中数 > 1 时可见） */
  const updateSelectionBar = (): void => {
    if (!selectionBar) return;
    const state = getState();
    const hashes = selectedHashesChronological(state);
    const show = hashes.length > 1;
    selectionBar.hidden = !show;
    selectionBar.innerHTML = '';
    if (!show) return;
    const bar = html`
      <div class="gm-commit-selection-inner">
        <span class="gm-commit-selection-count">${t('batch.selected', { n: hashes.length })}</span>
        <button type="button" class="gm-commit-selection-btn" data-action="sel-copy">${t('batch.copyHashes')}</button>
        <button type="button" class="gm-commit-selection-btn" data-action="sel-cherry">${t('batch.cherryPickAll', { n: hashes.length })}</button>
        <button type="button" class="gm-commit-selection-btn" data-action="sel-revert">${t('batch.revertAll', { n: hashes.length })}</button>
        <button type="button" class="gm-commit-selection-btn gm-commit-selection-btn--ghost" data-action="sel-clear">${t('filter.clear')}</button>
      </div>
    `;
    bar.querySelector('[data-action="sel-copy"]')?.addEventListener('click', () => { void copyHashes(hashes); });
    bar.querySelector('[data-action="sel-cherry"]')?.addEventListener('click', () => batchCherryPick(hashes));
    bar.querySelector('[data-action="sel-revert"]')?.addEventListener('click', () => batchRevert(hashes));
    bar.querySelector('[data-action="sel-clear"]')?.addEventListener('click', () => {
      setState(s => { s.selectedCommits = new Set<string>(); });
    });
    selectionBar.appendChild(bar);
  };

  /** 仅同步已渲染行的选中态与 aria，不重建列表 DOM（键盘/单击移动选中时保留引用与滚动） */
  const syncSelectionClasses = (): void => {
    if (!listContainer) return;
    const state = getState();
    for (const rowEl of Array.from(listContainer.querySelectorAll<HTMLElement>('[data-hash]'))) {
      const hash = rowEl.getAttribute('data-hash');
      const selected = hash !== null
        && (state.selectedCommits.has(hash) || state.selectedCommit?.hash === hash);
      rowEl.classList.toggle('gm-commit-row-selected', selected);
      rowEl.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
    const active = state.selectedCommit;
    if (active) listContainer.setAttribute('aria-activedescendant', `gm-commit-${active.hash}`);
    else listContainer.removeAttribute('aria-activedescendant');
  };

  /** 同步工具栏 Cherry-pick 按钮可用态：无选中提交时置灰并说明原因 */
  const syncCherryPickAvailability = (): void => {
    const btn = toolbar?.querySelector<HTMLButtonElement>('[data-action="btn-cherry-pick"]');
    if (!btn) return;
    const state = getState();
    const hasSelection = state.selectedCommits.size > 0 || state.selectedCommit !== null;
    btn.disabled = !hasSelection;
    const label = hasSelection ? t('commit.cherryPick') : t('commit.cherryPickNoSelection');
    btn.title = label;
    btn.setAttribute('aria-label', label);
  };

  const render = () => {
    if (disposed) return;
    closeFilterPopover();
    filterPopover = null;
    filterMenuBtn = null;
    container.innerHTML = '';

    // 搜索过滤工具栏 (IntelliJ 完整风格)
    // 分支/用户过滤改为 SDK UI Kit 的 mountSelect（单选下拉）；日期/路径仍为自绘 dropdown-menu。
    // 搜索框改用 Kit mountSearchField。右侧四个图标按钮保持自绘 button+getIcon：
    // mountButton 仅支持文本 label、无图标插槽，图标型按钮用 Kit 会退化为空白，故保留自绘。
    toolbar = html`
      <div class="gm-commit-toolbar">
        <!-- 搜索簇：输入框 + 正则/大小写开关，合成一个连续控件面 -->
        <div class="gm-commit-search-cluster">
          <div data-action="search-box" class="gm-commit-search-slot"></div>
          <button data-action="btn-regex" class="gm-commit-filter-btn gm-commit-filter-btn-mono gm-commit-filter-toggle" title="${t('filter.regex')}" aria-pressed="false">.*</button>
          <button data-action="btn-case" class="gm-commit-filter-btn gm-commit-filter-btn-bold gm-commit-filter-toggle" title="${t('filter.case')}" aria-pressed="false">Cc</button>
        </div>
        <!-- 分支/用户/日期/路径收进「筛选」浮层，工具栏只保留一个入口 -->
        <button type="button" data-action="btn-filters" class="gm-commit-filter-btn gm-commit-filter-btn-menu"
          title="${t('filter.title')}" aria-haspopup="dialog" aria-expanded="false">${t('filter.title')}<span class="gm-filter-count" data-role="filter-count" hidden></span><span class="gm-filter-caret" aria-hidden="true">${getIcon('chevronDown')}</span></button>
        <div class="gm-commit-toolbar-spacer"></div>
        <!-- 右侧角：刷新 / Cherry-pick / 视图选项 / 搜索（自绘图标按钮） -->
        <div class="gm-commit-toolbar-actions">
          <button type="button" data-action="btn-refresh" class="gm-commit-toolbar-btn" title="${t('sidebar.refresh')}" aria-label="${t('sidebar.refresh')}">${getIcon('refresh')}</button>
          <button type="button" data-action="btn-cherry-pick" class="gm-commit-toolbar-btn" title="${t('commit.cherryPick')}" aria-label="${t('commit.cherryPick')}">${getIcon('cherryPick')}</button>
          <button type="button" data-action="btn-settings" class="gm-commit-toolbar-btn" title="${t('settings.title')}" aria-label="${t('settings.title')}">${getIcon('gearSettings')}</button>
          <button type="button" data-action="btn-goto" class="gm-commit-toolbar-btn" title="${t('goto.title')}" aria-label="${t('goto.title')}">${getIcon('search')}</button>
        </div>
      </div>
    `;

    // 挂载搜索框（Kit mountSearchField），重建前先释放旧 handle
    searchHandle?.dispose();
    searchHandle = mountSearchField(toolbar.querySelector<HTMLElement>('[data-action="search-box"]')!, {
      value: getState().commitSearch,
      placeholder: t('commit.searchPlaceholder'),
      onChange: (value) => {
        setState(s => { s.commitSearch = value; });
        // 订阅回调会触发 filterCommits，filterCommits 更新 filteredCommits 后再触发 renderList
      },
    });

    /**
     * Cherry-pick 选中提交到当前分支
     * 多选时按列表由旧到新依次挑选；未选中时提示用户先选择提交
     */
    const handleCherryPick = async (): Promise<void> => {
      const state = getState();
      const hashes = state.selectedCommits.size > 0
        ? selectedHashesChronological(state)
        : (state.selectedCommit ? [state.selectedCommit.hash] : []);
      if (hashes.length === 0) {
        console.error(JSON.stringify({ prefix: '[commit-list]', event: 'cherry_pick_no_selection' }));
        // 兜底提示（按钮已按无选中置灰，正常无法触发）
        void host.toast({ kind: 'error', message: t('commit.cherryPickNoSelection') }).catch((toastErr) => {
          console.error(JSON.stringify({ prefix: '[commit-list]', event: 'cherry_pick_toast_error', error: String(toastErr) }));
        });
        return;
      }
      if (isOperationActive()) {
        void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
        return;
      }
      const endOperation = beginOperation(t('op.inProgress', { action: t('commit.cherryPick') }));
      console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'cherry_pick_start', count: hashes.length, hashes }));
      try {
        for (const hash of hashes) {
          await service.cherryPick(directory, hash);
        }
        await refreshCommits(service, directory);
        console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'cherry_pick_done', count: hashes.length }));
        void host.toast({
          kind: 'success',
          message: hashes.length > 1
            ? t('commit.cherryPickDoneMulti', { n: hashes.length })
            : t('commit.cherryPickDone', { hash: hashes[0]!.slice(0, 7) }),
        }).catch(() => {});
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error(JSON.stringify({
          prefix: '[commit-list]',
          event: 'cherry_pick_error',
          hashes,
          error: message,
        }));
        // 冲突时打开冲突对话框（继续/跳过/放弃），而不是只给一条可关闭的 toast
        if (
          message.toLowerCase().includes('conflict')
          || message.toLowerCase().includes('cherry-pick is already in progress')
        ) {
          await showSequenceConflictDialog(service, directory, 'cherry-pick', () => refreshCommits(service, directory));
          return;
        }
        // 其它失败同样要让用户看到；原始输出放 copy，避免直接展示 git stderr
        const payload = formatOperationError(message, 'commit.cherryPickFailed');
        void host.toast({
          kind: 'error',
          ...payload,
          dismiss: true,
        }).catch((toastErr) => {
          console.error(JSON.stringify({ prefix: '[commit-list]', event: 'cherry_pick_toast_error', error: String(toastErr) }));
        });
      } finally {
        endOperation();
      }
    };

    // 右侧四个图标按钮走事件委托（自绘 button+getIcon），与过滤按钮同一入口
    toolbar.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest('[data-action]');
      if (!target) return;
      const action = target.getAttribute('data-action');
      if (action === 'btn-regex') toggleRegex();
      else if (action === 'btn-case') toggleCase();
      else if (action === 'btn-filters') toggleFilterPopover();
      else if (action === 'btn-filter-clear') clearAllFilters();
      else if (action === 'filter-branch') {
        closeFilterPopover();
        openBranchDropdown(filterMenuBtn ?? (target as HTMLElement));
      } else if (action === 'filter-user') {
        closeFilterPopover();
        openUserDropdown(filterMenuBtn ?? (target as HTMLElement));
      } else if (action === 'btn-filter-date') {
        closeFilterPopover();
        openDateDropdown(filterMenuBtn ?? (target as HTMLElement));
      } else if (action === 'btn-filter-path') {
        closeFilterPopover();
        openPathDropdown(filterMenuBtn ?? (target as HTMLElement));
      }
      else if (action === 'btn-refresh') void refreshCommits(service, directory);
      else if (action === 'btn-cherry-pick') void handleCherryPick();
      else if (action === 'btn-settings') showSettingsMenu(e as MouseEvent);
      else if (action === 'btn-goto') showGotoDialog(gotoReference);
    });

    container.appendChild(toolbar);
    selectionBar = html`<div class="gm-commit-selection-bar" hidden></div>`;
    container.appendChild(selectionBar);
    updateSelectionBar();
    syncCherryPickAvailability();

    // 「筛选」浮层：fixed 定位挂工具栏内（不受工具栏横向滚动裁剪），
    // 四个过滤行沿用原 data-action，行为与内联按钮一致
    filterPopover = html`
      <div class="gm-filter-popover" data-role="filter-popover" role="dialog" aria-label="${t('filter.title')}" hidden>
        <button type="button" data-action="filter-branch" class="gm-filter-popover-row">
          <span class="gm-filter-popover-label">${t('filter.branch')}</span>
          <span class="gm-filter-btn-value"></span>
        </button>
        <button type="button" data-action="filter-user" class="gm-filter-popover-row">
          <span class="gm-filter-popover-label">${t('filter.user')}</span>
          <span class="gm-filter-btn-value"></span>
        </button>
        <button type="button" data-action="btn-filter-date" class="gm-filter-popover-row">
          <span class="gm-filter-popover-label">${t('filter.date')}</span>
          <span class="gm-filter-btn-value" data-role="date-value"></span>
        </button>
        <button type="button" data-action="btn-filter-path" class="gm-filter-popover-row">
          <span class="gm-filter-popover-label">${t('filter.path')}</span>
          <span class="gm-filter-btn-value" data-role="path-value"></span>
        </button>
        <div class="gm-filter-popover-sep"></div>
        <button type="button" data-action="btn-filter-clear" class="gm-filter-popover-row gm-filter-popover-clear">
          ${t('filter.clear')}
        </button>
      </div>
    `;
    toolbar.appendChild(filterPopover);
    filterMenuBtn = toolbar.querySelector<HTMLElement>('[data-action="btn-filters"]');

    // 缓存过滤按钮引用并按当前状态刷新激活样式（后续由订阅驱动）
    filterBtnRefs = {
      filters: filterMenuBtn,
      regex: toolbar.querySelector<HTMLElement>('[data-action="btn-regex"]'),
      caseSensitive: toolbar.querySelector<HTMLElement>('[data-action="btn-case"]'),
      branch: toolbar.querySelector<HTMLElement>('[data-action="filter-branch"]'),
      user: toolbar.querySelector<HTMLElement>('[data-action="filter-user"]'),
      date: toolbar.querySelector<HTMLElement>('[data-action="btn-filter-date"]'),
      path: toolbar.querySelector<HTMLElement>('[data-action="btn-filter-path"]'),
    };
    updateFilterButtons();
    // 分支/用户按钮文案（当前选中值）+ 分支过滤标签单独更新，不随工具栏整体重建
    updateFilterButtonLabels();
    renderFilterTag();

    // 提交列表
    listContainer = html`
      <div tabindex="0" class="gm-commit-list" role="listbox"
        aria-label="${t('workspace.allCommits')}"></div>
    `;

    // 超长提交列表使用窗口化渲染：仅渲染可视区域附近的行，滚动时节流重绘；
    // 同时滚动接近底部时自动加载下一页（底部按钮保留作为兜底）
    listContainer.addEventListener('scroll', () => {
      const el = listContainer;
      if (!el) return;
      const scrollState = getState();
      const nearBottom = el.scrollHeight > el.clientHeight
        && el.scrollTop + el.clientHeight >= el.scrollHeight - COMMIT_ROW_HEIGHT * 2;
      if (
        nearBottom
        && scrollState.commitsHasMore
        && !loadingMore
        && scrollState.filteredCommits.length > 0
      ) {
        void loadMoreCommits();
      }
      if (scrollState.filteredCommits.length <= VIRTUAL_THRESHOLD) return;
      if (virtualScrollTimer !== null) return;
      virtualScrollTimer = window.setTimeout(() => {
        virtualScrollTimer = null;
        if (!disposed) renderList();
      }, 0);
    });

    // 键盘：Ctrl/Cmd+A 全选；↑/↓/Home/End 移动当前提交（对齐 IDEA 列表）
    listContainer.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const all = getState().filteredCommits.map(c => c.hash);
        setState(s => { s.selectedCommits = new Set(all); });
        console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'select_all', count: all.length }));
        return;
      }

      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        const current = getState().selectedCommit;
        if (!current) return;
        const row = listContainer?.querySelector<HTMLElement>(`[data-hash="${current.hash}"]`);
        if (!row) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        openCommitMenuAt(current, rect.left + 16, rect.bottom || rect.top);
        return;
      }

      const navigationKeys = ['ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (e.key === ' ' || e.key === 'Enter') {
        const stateNow = getState();
        const commitsNow = stateNow.filteredCommits;
        const target = stateNow.selectedCommit ?? commitsNow[0] ?? null;
        if (!target) return;
        e.preventDefault();
        if (e.key === ' ') {
          // Space：切换当前提交的多选成员资格
          setState(s => {
            const next = new Set(s.selectedCommits);
            if (next.has(target.hash)) next.delete(target.hash);
            else next.add(target.hash);
            s.selectedCommits = next;
            s.selectedCommit = target;
          });
        } else {
          // Enter：单选当前提交并打开详情
          setState(s => {
            s.selectedCommits = new Set([target.hash]);
            s.selectedCommit = target;
          });
          lastClickIndex = commitsNow.findIndex(c => c.hash === target.hash);
          onCommitSelect(target);
        }
        return;
      }
      if (!navigationKeys.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
      const commits = getState().filteredCommits;
      if (commits.length === 0) return;
      e.preventDefault();

      const currentHash = getState().selectedCommit?.hash;
      const currentIndex = currentHash ? commits.findIndex(c => c.hash === currentHash) : -1;
      let nextIndex: number;
      if (e.key === 'Home') {
        nextIndex = 0;
      } else if (e.key === 'End') {
        nextIndex = commits.length - 1;
      } else if (e.key === 'ArrowUp') {
        nextIndex = currentIndex <= 0 ? 0 : currentIndex - 1;
      } else {
        nextIndex = currentIndex < 0 ? 0 : Math.min(commits.length - 1, currentIndex + 1);
      }

      const commit = commits[nextIndex];
      if (e.shiftKey) {
        // Shift + ↑/↓/Home/End：从锚点扩展到当前项（保持锚点便于继续扩展）
        const anchor = lastClickIndex ?? (currentIndex >= 0 ? currentIndex : nextIndex);
        const start = Math.min(anchor, nextIndex);
        const end = Math.max(anchor, nextIndex);
        const range = commits.slice(start, end + 1).map(c => c.hash);
        setState(s => {
          s.selectedCommits = new Set(range);
          s.selectedCommit = commit;
        });
        lastClickIndex = anchor;
        scrollToRow(commit.hash);
      } else {
        setState(s => {
          s.selectedCommits = new Set([commit.hash]);
          s.selectedCommit = commit;
        });
        lastClickIndex = nextIndex;
        onCommitSelect(commit);
        scrollToRow(commit.hash);
      }
    });

    // 鼠标拖拽连续选中：按下记录锚点，移动时按范围更新选择
    let dragging = false;
    let dragStartIndex = -1;
    listContainer.addEventListener('mousedown', (e) => {
      // 仅左键且点在提交行上时启动拖拽
      if (e.button !== 0) return;
      const commit = findCommitFromEvent(e);
      if (!commit) return;
      const idx = getState().filteredCommits.findIndex(c => c.hash === commit.hash);
      if (idx < 0) return;
      dragging = true;
      dragStartIndex = idx;
      // 聚焦列表以支持 Ctrl+A 等键盘操作
      listContainer?.focus();
    });
    listContainer.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const commit = findCommitFromEvent(e);
      if (!commit) return;
      const idx = getState().filteredCommits.findIndex(c => c.hash === commit.hash);
      if (idx < 0) return;
      const start = Math.min(dragStartIndex, idx);
      const end = Math.max(dragStartIndex, idx);
      const range = getState().filteredCommits.slice(start, end + 1).map(c => c.hash);
      setState(s => {
        // 拖拽期间整体替换选集，保持与鼠标划过的范围一致
        if (s.selectedCommits.size === range.length && range.every(h => s.selectedCommits.has(h))) return;
        s.selectedCommits = new Set(range);
      });
    });
    // 松开鼠标与移出容器都结束拖拽
    const endDrag = () => { dragging = false; dragStartIndex = -1; };
    listContainer.addEventListener('mouseup', endDrag);
    listContainer.addEventListener('mouseleave', endDrag);
    if (endDragListener) window.removeEventListener('mouseup', endDragListener);
    endDragListener = endDrag;
    window.addEventListener('mouseup', endDrag);

    listContainer.addEventListener('mouseenter', (e) => {
      const target = (e.target as HTMLElement).closest('[data-hash]');
      if (target) (target as HTMLElement).classList.add('gm-commit-row-hover');
    }, true);

    listContainer.addEventListener('mouseleave', (e) => {
      const target = (e.target as HTMLElement).closest('[data-hash]');
      if (target) {
        const state = getState();
        const hash = target.getAttribute('data-hash');
        const isSelected = hash !== null &&
          (state.selectedCommits.has(hash) || state.selectedCommit?.hash === hash);
        const row = target as HTMLElement;
        row.classList.remove('gm-commit-row-hover');
        row.classList.toggle('gm-commit-row-selected', isSelected);
      }
    }, true);

    listContainer.addEventListener('click', (e) => {
      // 空态「清除筛选」按钮
      if ((e.target as HTMLElement).closest('[data-action="empty-clear-filters"]')) {
        clearAllListFilters();
        return;
      }
      // 空态「在全部历史中搜索」按钮（当前已加载条数内无匹配时出现）
      if ((e.target as HTMLElement).closest('[data-action="search-all-history"]')) {
        void runHistorySearch();
        return;
      }
      // 底部「加载更多」与错误条「重试」不是提交行，先单独处理
      if ((e.target as HTMLElement).closest('[data-action="load-more"]')) {
        void loadMoreCommits();
        return;
      }
      if ((e.target as HTMLElement).closest('[data-action="retry-commits"]')) {
        void refreshCommits(service, directory);
        return;
      }
      // 行内 ⋯ 菜单按钮：打开同一套提交菜单，不改变选中态
      const menuBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-action="commit-menu"]');
      if (menuBtn) {
        const row = menuBtn.closest<HTMLElement>('[data-hash]');
        const hash = row?.getAttribute('data-hash');
        const commit = hash ? getState().filteredCommits.find(c => c.hash === hash) ?? null : null;
        if (commit) {
          e.stopPropagation();
          const rect = menuBtn.getBoundingClientRect();
          openCommitMenuAt(commit, rect.left, rect.bottom || rect.top);
        }
        return;
      }
      const commit = findCommitFromEvent(e);
      if (!commit) return;
      const state = getState();
      const idx = state.filteredCommits.findIndex(c => c.hash === commit.hash);

      if (e.shiftKey && lastClickIndex !== null && idx >= 0) {
        // Shift 范围选：从锚点到当前行（保持锚点以便继续扩展）
        const start = Math.min(lastClickIndex, idx);
        const end = Math.max(lastClickIndex, idx);
        const range = state.filteredCommits.slice(start, end + 1).map(c => c.hash);
        setState(s => {
          s.selectedCommits = new Set(range);
          s.selectedCommit = commit;
        });
      } else if (e.ctrlKey || e.metaKey) {
        // Ctrl/Cmd 切换单条
        const next = new Set(state.selectedCommits);
        if (next.has(commit.hash)) {
          next.delete(commit.hash);
        } else {
          next.add(commit.hash);
        }
        setState(s => {
          s.selectedCommits = next;
          s.selectedCommit = commit;
        });
        lastClickIndex = idx >= 0 ? idx : null;
      } else {
        // 普通单击：清空多选，仅选中该条
        setState(s => {
          s.selectedCommits = new Set([commit.hash]);
          s.selectedCommit = commit;
        });
        lastClickIndex = idx >= 0 ? idx : null;
      }
      onCommitSelect(commit);
    });

    listContainer.addEventListener('contextmenu', (e) => {
      const commit = findCommitFromEvent(e);
      if (!commit) return;
      e.preventDefault();
      // 先查工作区是否干净，再弹菜单：不干净时编辑信息/删除提交等改写历史的项直接置灰
      // （对齐 IDEA 的禁用策略），避免用户点击后才看到 git 报错。
      openCommitMenuAt(commit, e.clientX, e.clientY);
    });

    historyBanner = html`
      <div class="gm-commit-history-banner" role="status" hidden>
        <span data-role="history-banner-text"></span>
        <button type="button" class="gm-commit-empty-clear" data-action="exit-history-search"></button>
      </div>
    `;
    historyBanner.querySelector('[data-action="exit-history-search"]')?.addEventListener('click', () => {
      exitHistorySearch();
    });
    container.appendChild(historyBanner);
    container.appendChild(listContainer);
    renderList();

    // 订阅状态字段，变化时局部渲染
    if (unsubscribe) unsubscribe();
    unsubscribe = subscribeFields(
      [
        'filteredCommits',
        'allCommits',
        'commitsHasMore',
        'commitsError',
        'branches',
        'logBranch',
        'selectedCommit',
        'selectedCommits',
        'commitSearch',
        'sortMode',
        'filterAuthor',
        'filterDateFrom',
        'filterDateTo',
        // filterPaths 按引用比较即内容变化：所有写入方均为整体替换新数组（从不原地变异），
        // 对话框应用另有深比较守卫阻止"同内容新引用"写入，故引用不同 = 内容确实变化
        'filterPaths',
        'searchRegex',
        'searchCaseSensitive',
        'logOptions',
        'historySearchActive',
        'historySearchCount',
      ],
      (changed) => {
        if (disposed) return;
        console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'sub_changed', changed }));
        // 过滤按钮激活态随关注字段变化刷新（无关字段不进入本回调，不触发重绘）
        updateFilterButtons();
        // 日志选项（排序方式 / 仅第一父 / 隐藏合并）变化：重新向服务端拉取同一列表
        if (changed.includes('logOptions')) {
          if (getState().historySearchActive) scheduleHistorySearch();
          else void refreshCommits(service, directory);
          return;
        }
        // 分支/用户过滤按钮文案（当前选中值）随 state 同步
        if (
          changed.includes('logBranch') ||
          changed.includes('filterAuthor') ||
          changed.includes('filterDateFrom') ||
          changed.includes('filterDateTo') ||
          changed.includes('filterPaths') ||
          changed.includes('branches') ||
          changed.includes('allCommits')
        ) {
          updateFilterButtonLabels();
        }
        if (
          changed.includes('filterAuthor') ||
          changed.includes('filterDateFrom') ||
          changed.includes('filterDateTo')
        ) {
          renderFilterTag();
          if (getState().historySearchActive) scheduleHistorySearch();
        }
        if (changed.includes('selectedCommits') || changed.includes('selectedCommit') || changed.includes('filteredCommits') || changed.includes('logBranch')) {
          updateSelectionBar();
        }
        // 搜索模式开关（外部直接 setState 场景）→ 重算过滤；点击按钮场景由 toggle 显式调用，管道幂等
        if (changed.includes('searchRegex') || changed.includes('searchCaseSensitive')) {
          filterCommits();
          if (getState().historySearchActive) scheduleHistorySearch();
        }
        if (changed.includes('logBranch')) {
          lastClickIndex = null; // 分支过滤切换后锚点失效
        }
        // sortMode / 分支过滤变化时刷新筛选条件标签
        if (changed.includes('logBranch') || changed.includes('sortMode')) {
          renderFilterTag();
        }
        // commitSearch 变化 → 重新计算 filteredCommits（会再次触发订阅，由 filteredCommits 分支渲染列表）
        if (changed.includes('commitSearch')) {
          // 同步 Kit 搜索框内部值：Kit 只在 update 时刷新 data-active，
          // 不同步会导致有输入时清除按钮（X）永不出现，外部清空搜索时输入框残留旧文本
          searchHandle?.update({ value: getState().commitSearch });
          filterCommits();
          // 全历史搜索模式：搜索词变化后重新向服务端查询
          if (getState().historySearchActive) scheduleHistorySearch();
          return;
        }
        // sortMode 变化 → 走完整过滤管道重算（default 恢复原序，其余按模式排序）
        if (changed.includes('sortMode')) {
          console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'sort_changed', sortMode: getState().sortMode }));
          filterCommits();
          return;
        }
        const dataFieldsChanged = changed.includes('filteredCommits')
          || changed.includes('commitsHasMore')
          || changed.includes('commitsError')
          || changed.includes('branches')
          || changed.includes('historySearchActive')
          || changed.includes('historySearchCount');
        const selectionFieldsChanged = changed.includes('selectedCommit') || changed.includes('selectedCommits');
        if (!dataFieldsChanged && selectionFieldsChanged) {
          // 仅选中态变化：只更新行选中 class / aria 与工具栏按钮，不重建列表 DOM
          syncSelectionClasses();
          syncCherryPickAvailability();
          return;
        }
        if (
          changed.includes('filteredCommits') ||
          changed.includes('commitsHasMore') ||
          changed.includes('commitsError') ||
          changed.includes('branches') ||
          changed.includes('selectedCommit') ||
          changed.includes('selectedCommits') ||
          changed.includes('historySearchActive') ||
          changed.includes('historySearchCount')
        ) {
          // 兜底：外部直接写入未排序列表（如 main.ts 数据加载）时按当前排序模式重排一次
          const current = getState();
          if (
            changed.includes('filteredCommits') &&
            current.sortMode !== 'default' &&
            !isSortedCommits(current.filteredCommits, current.sortMode)
          ) {
            console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'sort_realign', sortMode: current.sortMode }));
            setState(s => { s.filteredCommits = sortCommits(s.filteredCommits, s.sortMode); });
            return;
          }
          console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'render_list', count: getState().filteredCommits.length }));
          renderList();
          syncCherryPickAvailability();
        }
      }
    );

    // displaySettings 由 settings-menu 原地修改（引用不变），单独按值订阅
    if (unsubscribeDisplay) unsubscribeDisplay();
    let prevDisplay = { ...getState().displaySettings };
    unsubscribeDisplay = subscribeState(() => {
      const settings = getState().displaySettings;
      // 逐字段比较：displaySettings 可能被整体替换，用引用比较会漏掉原地修改
      const changed = (Object.keys(settings) as Array<keyof typeof settings>)
        .some(k => settings[k] !== prevDisplay[k]);
      if (!changed) return;
      prevDisplay = { ...settings };
      if (disposed) return;
      console.debug(JSON.stringify({ prefix: '[commit-list]', event: 'display_changed', settings: prevDisplay }));
      renderList();
    });
  };

  /**
   * 更新工具栏筛选条件标签：分支/作者/日期/路径以可移除 chip 明示，
   * 排序模式继续使用独立排序标签。
   */
  const renderFilterTag = () => {
    if (!toolbar) return;
    if (filterTag) {
      filterTag.remove();
      filterTag = null;
    }
    const state = getState();
    const hasSort = state.sortMode !== 'default';
    const hasChips = Boolean(
      state.logBranch
      || state.filterAuthor
      || state.filterDateFrom
      || state.filterDateTo
      || state.filterPaths.length > 0,
    );
    if (!hasSort && !hasChips) return;

    /** 排序模式 → 标签文案 i18n key */
    const sortLabelKey: Record<string, string> = {
      'date-asc': 'sort.dateAsc',
      'author-asc': 'sort.authorAsc',
      'message-asc': 'sort.messageAsc',
    };

    const sortTag = hasSort
      ? html`
        <span class="gm-commit-sort-tag">
          <span class="gm-commit-sort-tag-text">${t(sortLabelKey[state.sortMode])}</span>
          <button type="button" data-action="btn-clear-sort" class="gm-commit-sort-tag-close"
            title="${t('filter.clear')}" aria-label="${t('filter.clear')}">${getIcon('close')}</button>
        </span>
      `
      : '';

    const chipDefs: Array<{ action: string; label: string }> = [];
    if (state.logBranch) {
      chipDefs.push({ action: 'chip-branch', label: `${t('filter.branch')}: ${state.logBranch}` });
    }
    if (state.filterAuthor) {
      chipDefs.push({ action: 'chip-author', label: `${t('filter.user')}: ${state.filterAuthor}` });
    }
    if (state.filterDateFrom || state.filterDateTo) {
      chipDefs.push({
        action: 'chip-date',
        label: `${t('filter.date')}: ${state.filterDateFrom || '…'} – ${state.filterDateTo || '…'}`,
      });
    }
    if (state.filterPaths.length > 0) {
      chipDefs.push({ action: 'chip-paths', label: `${t('filter.path')}: ${state.filterPaths.length}` });
    }
    const chips = chipDefs.map(chip => html`
      <button type="button" class="gm-commit-filter-chip" data-action="${chip.action}"
        title="${t('filter.clear')}" aria-label="${`${chip.label} — ${t('filter.clear')}`}">
        <span class="gm-commit-filter-chip-text">${chip.label}</span>
        <span class="gm-commit-filter-chip-close" aria-hidden="true">${getIcon('close')}</span>
      </button>
    `);

    filterTag = html`
      <span class="gm-commit-filter-tag">
        ${chips}
        ${sortTag}
      </span>
    `;
    filterTag.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest('[data-action]');
      if (!target) return;
      const action = target.getAttribute('data-action');
      if (action === 'btn-clear-sort') {
        setState(s => { s.sortMode = 'default'; });
        return;
      }
      if (action === 'chip-branch') {
        setState(s => { s.logBranch = null; s.selectedBranch = null; });
        renderFilterTag();
        updateFilterButtons();
        updateFilterButtonLabels();
        void refreshCommits(service, directory);
      } else if (action === 'chip-author') {
        setState(s => { s.filterAuthor = ''; });
        filterCommits();
      } else if (action === 'chip-date') {
        setState(s => { s.filterDateFrom = ''; s.filterDateTo = ''; });
        filterCommits();
      } else if (action === 'chip-paths') {
        setState(s => { s.filterPaths = []; });
        renderFilterTag();
        updateFilterButtons();
        updateFilterButtonLabels();
        void refreshCommits(service, directory);
      }
    });
    toolbar.appendChild(filterTag);
  };

  /**
   * 构造分支过滤下拉条目（全部 + 分支名，分组信息降级为 hint 前缀）
   * 收藏优先、其余按远程/本地排序，同组内保持原顺序；当前选中项 checked
   */
  const buildBranchItems = (): DropdownMenuItem[] => {
    const state = getState();
    const current = state.logBranch ?? ALL_OPTION_ID;
    const isFav = (b: { isCurrent: boolean; name: string }): boolean =>
      !b.isCurrent && state.favorites.has(b.name);
    const hintOf = (b: { isCurrent: boolean; name: string; isRemote: boolean }): string =>
      isFav(b) ? t('filter.favorites') : b.isRemote ? t('filter.remoteBranches') : t('filter.localBranches');
    const ordered = [...state.branches].sort((a, b) => Number(isFav(b)) - Number(isFav(a)));
    const items: DropdownMenuItem[] = [{ id: ALL_OPTION_ID, label: t('filter.all'), checked: current === ALL_OPTION_ID }];
    for (const b of ordered) {
      items.push({ id: b.name, label: `${b.name} (${hintOf(b)})`, checked: current === b.name });
    }
    return items;
  };

  /**
   * 构造用户（作者）过滤下拉条目（全部 + allCommits 去重排序作者名）；当前选中项 checked
   */
  const buildUserItems = (): DropdownMenuItem[] => {
    const state = getState();
    const current = state.filterAuthor || ALL_OPTION_ID;
    const authors = [...new Set(state.allCommits.map(c => c.authorName))].sort();
    const items: DropdownMenuItem[] = [{ id: ALL_OPTION_ID, label: t('filter.all'), checked: current === ALL_OPTION_ID }];
    for (const name of authors) {
      items.push({ id: name, label: name, checked: current === name });
    }
    return items;
  };

  /**
   * 刷新分支/用户过滤按钮的文案（当前选中值，未选时显示“全部”）
   * 与日期/路径同为自绘 dropdown-menu 触发按钮，文案由当前状态驱动
   */
  const updateFilterButtonLabels = (): void => {
    const state = getState();
    const branchValue = filterBtnRefs.branch?.querySelector('.gm-filter-btn-value');
    const userValue = filterBtnRefs.user?.querySelector('.gm-filter-btn-value');
    if (branchValue) branchValue.textContent = state.logBranch || t('filter.all');
    if (userValue) userValue.textContent = state.filterAuthor || t('filter.all');
    const dateValue = filterBtnRefs.date?.querySelector('[data-role="date-value"]');
    if (dateValue) {
      dateValue.textContent = state.filterDateFrom || state.filterDateTo
        ? [state.filterDateFrom, state.filterDateTo].filter(Boolean).join(' ~ ')
        : t('filter.all');
    }
    const pathValue = filterBtnRefs.path?.querySelector('[data-role="path-value"]');
    if (pathValue) {
      pathValue.textContent = state.filterPaths.length > 0 ? String(state.filterPaths.length) : t('filter.all');
    }
  };

  /**
   * 打开分支过滤下拉菜单（自绘 dropdown-menu，与日期/路径一致）
   * 分组规则复用 branch-panel：收藏 = 非当前分支且在 favorites 中；
   * 本地 = 非远程且非收藏（含当前分支），远程 = 远程且非收藏，以 hint 前缀降级表达。
   * 选中 → setState(logBranch/selectedBranch) 并清空多选后按分支重新拉取提交；
   * 选“全部”（ALL_OPTION_ID）→ 清空分支过滤状态后按全量拉取。
   * @param anchor 触发按钮（再次点击同一按钮由 showDropdownMenu 做 toggle 关闭）
   */
  const openBranchDropdown = (anchor: HTMLElement): void => {
    showDropdownMenu(anchor, buildBranchItems(), (id) => {
      console.debug(JSON.stringify({
        prefix: '[commit-list]',
        event: 'branch_dropdown_select',
        branch: id === ALL_OPTION_ID ? null : id,
      }));
      if (id === ALL_OPTION_ID) {
        setState(s => {
          s.logBranch = null;
          s.selectedBranch = null;
          s.selectedCommits = new Set<string>();
        });
      } else {
        const branch = getState().branches.find(b => b.name === id) ?? null;
        setState(s => {
          s.logBranch = id;
          s.selectedBranch = branch;
          s.selectedCommits = new Set<string>();
        });
      }
      updateFilterButtonLabels();
      // 按新分支重新拉取提交（内部会带 logBranch 调 getLog 并重跑过滤管道）
      void refreshCommits(service, directory);
    });
  };

  /**
   * 打开用户（作者）过滤下拉菜单（自绘 dropdown-menu，与日期/路径一致）
   * 条目 = “全部” + allCommits 中去重排序后的作者名（无提交时仅“全部”）
   * 选中 → setState(filterAuthor) 后立即重跑过滤管道（数据不重新拉取）
   * @param anchor 触发按钮
   */
  const openUserDropdown = (anchor: HTMLElement): void => {
    showDropdownMenu(anchor, buildUserItems(), (id) => {
      const author = id === ALL_OPTION_ID ? '' : id;
      console.debug(JSON.stringify({
        prefix: '[commit-list]',
        event: 'user_dropdown_select',
        author,
      }));
      setState(s => { s.filterAuthor = author; });
      updateFilterButtonLabels();
      filterCommits();
    });
  };

  /**
   * 打开日期过滤下拉菜单
   * 预设 checked 通过 computeDateRange 重算各预设区间后与当前状态全等比较（不反推预设）；
   * 自定义项打开 showDateRangeDialog，回调结果写入状态后重跑过滤
   * @param anchor 触发按钮
   */
  const openDateDropdown = (anchor: HTMLElement): void => {
    const state = getState();
    const now = new Date();
    const presets = ['today', 'thisWeek', 'thisMonth', 'thisYear'] as const;
    /** 预设 → i18n key */
    const presetLabelKey: Record<(typeof presets)[number], string> = {
      today: 'filter.today',
      thisWeek: 'filter.thisWeek',
      thisMonth: 'filter.thisMonth',
      thisYear: 'filter.thisYear',
    };

    const items: DropdownMenuItem[] = [
      {
        id: 'all',
        label: t('filter.all'),
        checked: state.filterDateFrom === '' && state.filterDateTo === '',
      },
    ];
    for (const preset of presets) {
      const range = computeDateRange(preset, now);
      items.push({
        id: preset,
        label: t(presetLabelKey[preset]),
        checked: state.filterDateFrom === range.from && state.filterDateTo === range.to,
      });
    }
    items.push({ id: 'sep-date', label: '', kind: 'separator' });
    items.push({ id: 'custom', label: t('filter.custom') });

    showDropdownMenu(anchor, items, (id) => {
      console.debug(JSON.stringify({
        prefix: '[commit-list]',
        event: 'date_dropdown_select',
        preset: id,
      }));

      // 自定义 → 打开日期范围对话框，应用回调写入状态
      if (id === 'custom') {
        showDateRangeDialog((range) => {
          setState(s => {
            s.filterDateFrom = range.from;
            s.filterDateTo = range.to;
          });
          filterCommits();
        });
        return;
      }

      if (id === 'all') {
        setState(s => {
          s.filterDateFrom = '';
          s.filterDateTo = '';
        });
      } else {
        const range = computeDateRange(
          id as 'today' | 'thisWeek' | 'thisMonth' | 'thisYear',
          new Date(),
        );
        setState(s => {
          s.filterDateFrom = range.from;
          s.filterDateTo = range.to;
        });
      }
      filterCommits();
    });
  };

  /**
   * 打开路径过滤下拉菜单（对齐 IDEA Paths 弹层）
   * 条目顺序："全部"（filterPaths 为空时勾选）→ 每个已选路径一条（勾选，点击移除该条）
   * → 分隔线 → "选择文件夹…"（树勾选对话框）→ "编辑路径…"（多行编辑对话框）
   * 选"全部" → 清空 filterPaths 后按无路径参数重新拉取（空数组时点击同样无害）；
   * 选已选路径条 → 仅从数组移除该条（移除后为空数组同样重新拉取，无 path 参数 = 全量）；
   * 选"选择文件夹…"/"编辑路径…" → 应用结果与打开时快照深比较：相同仅关闭不重复请求，
   * 不同则写入新数组并重新拉取（路径为服务端过滤，不能只重跑本地管道）
   * @param anchor 触发按钮（再次点击同一按钮由 showDropdownMenu 做 toggle 关闭）
   */
  const openPathDropdown = (anchor: HTMLElement): void => {
    const current = getState().filterPaths;
    const items: DropdownMenuItem[] = [
      { id: 'all', label: t('filter.all'), checked: !current.length },
    ];
    // 每个已选路径一个条目：勾选态，点击 = 移除该单条（dropdown-menu 对 checked 条目不拦截选中回调）
    for (const path of current) {
      items.push({ id: `p:${path}`, label: path, checked: true });
    }
    items.push({ id: 'sep-path', label: '', kind: 'separator' });
    items.push({ id: 'pick', label: t('filter.chooseFolder') });
    items.push({ id: 'edit', label: t('filter.editPaths') });

    showDropdownMenu(anchor, items, (id) => {
      if (id === 'all') {
        console.debug(JSON.stringify({
          prefix: '[commit-list]',
          event: 'path_dropdown_select',
          path: [],
        }));
        setState(s => { s.filterPaths = []; });
        // 按无路径过滤重新拉取（路径为服务端过滤，不能只重跑本地管道）
        void refreshCommits(service, directory);
        return;
      }

      // 已选路径条目（p: 前缀）→ 仅移除该条，其余保留
      if (id.startsWith('p:')) {
        const path = id.slice(2);
        const next = getState().filterPaths.filter(p => p !== path);
        console.debug(JSON.stringify({
          prefix: '[commit-list]',
          event: 'path_dropdown_select',
          path: next,
        }));
        setState(s => { s.filterPaths = next; });
        // 剩余数组可能为空：仍走同一次刷新（无路径参数 = 全量）
        void refreshCommits(service, directory);
        return;
      }

      if (id === 'pick' || id === 'edit') {
        // 打开对话框时快照当前数组，应用回调与快照深比较（相同则仅关闭，不重复触发请求）
        const snapshot = [...getState().filterPaths];
        const onApply = (paths: string[]): void => {
          if (samePaths(paths, snapshot)) return;
          console.debug(JSON.stringify({
            prefix: '[commit-list]',
            event: 'path_dropdown_select',
            path: paths,
          }));
          setState(s => { s.filterPaths = [...paths]; });
          void refreshCommits(service, directory);
        };
        if (id === 'pick') {
          showPathTreeDialog(service, directory, snapshot, onApply);
        } else {
          showPathFilterDialog(snapshot, onApply);
        }
      }
    });
  };

  /**
   * 加载下一页提交
   * 服务端按 skip 取下一页，追加到 allCommits 后重新应用客户端过滤
   */
  const loadMoreCommits = async (): Promise<void> => {
    const state = getState();
    if (loadingMore || !state.commitsHasMore) return;
    loadingMore = true;
    const requestId = ++commitRequestSeq;
    const branch = state.logBranch || undefined;
    const paths = state.filterPaths.length ? [...state.filterPaths] : undefined;
    const skip = state.allCommits.length;
    renderList();
    try {
      const page = await fetchCommitPage(service, directory, { branch, paths, skip });
      // 过滤条件已切换或有更新请求时丢弃旧分页，避免旧分支数据追加到新列表
      if (requestId !== commitRequestSeq || (getState().logBranch || undefined) !== branch) return;
      setState(s => {
        s.allCommits = [...s.allCommits, ...page.commits];
        s.commitsHasMore = page.hasMore;
        s.commitsError = false;
      });
      filterCommits();
      console.debug(JSON.stringify({
        prefix: '[commit-list]',
        event: 'load_more_done',
        added: page.commits.length,
        hasMore: page.hasMore,
      }));
    } catch (e) {
      // 加载下一页时分支被外部删除：刷新引用并清掉失效分支过滤后，按第一页重新加载
      if (branch && isStaleRefError(errorText(e))) {
        const refreshed = await refreshRepositoryRefs(service, directory);
        if (requestId === commitRequestSeq && refreshed && !hasKnownRef(branch)) {
          if (getState().logBranch === branch) {
            setState(s => { s.logBranch = null; });
          }
          console.debug(JSON.stringify({
            prefix: '[commit-list]',
            event: 'load_more_stale_branch_recovered',
            branch,
          }));
          await refreshCommits(service, directory);
          return;
        }
      }
      if (requestId === commitRequestSeq) {
        setState(s => { s.commitsError = true; });
        showOperationError(e, 'commit.loadListFailed', '[commit-list]', 'load_more_error');
      }
    } finally {
      loadingMore = false;
      renderList();
    }
  };

  /** 退出全历史搜索模式并回到已加载列表 */
  const exitHistorySearch = (): void => {
    if (historySearchTimer !== null) {
      window.clearTimeout(historySearchTimer);
      historySearchTimer = null;
    }
    if (historyBanner) historyBanner.hidden = true;
    setState(s => {
      s.historySearchActive = false;
      s.historySearchCount = null;
    });
    void refreshCommits(service, directory);
  };

  /** 收集当前搜索与过滤条件为全历史搜索的服务端查询 */
  const buildHistorySearchQuery = (): HistorySearchQuery => {
    const state = getState();
    const query: HistorySearchQuery = {};
    if (state.commitSearch) {
      query.grep = state.commitSearch;
      query.grepMode = state.searchRegex ? 'regex' : 'literal';
      query.grepIgnoreCase = !state.searchCaseSensitive;
    }
    if (state.filterAuthor) query.author = state.filterAuthor;
    if (state.filterDateFrom) query.since = new Date(state.filterDateFrom).toISOString();
    if (state.filterDateTo) query.until = new Date(state.filterDateTo).toISOString();
    return query;
  };

  /** 全历史搜索：服务端按 grep / author / since / until 过滤，最多取 200 条并统计总数 */
  const runHistorySearch = async (): Promise<void> => {
    const state = getState();
    const query = buildHistorySearchQuery();
    const branch = state.logBranch || undefined;
    const paths = state.filterPaths.length ? [...state.filterPaths] : undefined;
    const logQuery = toLogQuery(state.logOptions);
    const requestId = ++commitRequestSeq;
    try {
      const page = await fetchCommitPageWithRecovery(service, directory, {
        branch,
        paths,
        pageSize: COMMIT_PAGE_SIZE * 4,
        query: { log: state.logOptions, search: query },
      });
      if (disposed || requestId !== commitRequestSeq) return;
      // 分支在搜索请求期间被删除并已恢复：计数也改用无分支过滤，避免再次触发过期引用错误
      const activeBranch = getState().logBranch === branch ? branch : undefined;
      let total: number | null = null;
      if (typeof service.getLogCount === 'function') {
        try {
          total = await service.getLogCount(directory, activeBranch, paths, { ...logQuery, ...query });
        } catch {
          total = null;
        }
      }
      if (disposed || requestId !== commitRequestSeq) return;
      const resolvedCount = total ?? page.commits.length;
      setState(s => {
        s.allCommits = page.commits;
        s.commitsHasMore = false;
        s.commitsError = false;
        s.historySearchActive = true;
        s.historySearchCount = resolvedCount;
      });
      filterCommits();
      renderList();
      console.debug(JSON.stringify({
        prefix: '[commit-list]',
        event: 'history_search_done',
        count: page.commits.length,
        total: resolvedCount,
      }));
    } catch (e) {
      if (disposed || requestId !== commitRequestSeq) return;
      showOperationError(e, 'commit.loadListFailed', '[commit-list]', 'history_search_error');
    }
  };

  /** 防抖触发全历史搜索（搜索框输入或日志选项变化时） */
  const scheduleHistorySearch = (): void => {
    if (historySearchTimer !== null) window.clearTimeout(historySearchTimer);
    historySearchTimer = window.setTimeout(() => {
      historySearchTimer = null;
      if (!disposed) void runHistorySearch();
    }, 250);
  };

  const renderList = () => {
    if (disposed || !listContainer) return;
    const state = getState();
    // 清空前先记录滚动位置：清空会让浏览器把 scrollTop 钳到 0，虚拟滚动与刷新会丢失阅读位置
    const previousScrollTop = listContainer.scrollTop;
    // 重建列表前释放上一轮引用徽标 handle，避免节点/监听泄漏
    disposeBadges();
    listContainer.innerHTML = '';

    const commits = state.filteredCommits;
    // 全历史搜索结果横幅（位于 listbox 之外，不污染列表语义）
    if (historyBanner) {
      historyBanner.hidden = !state.historySearchActive;
      if (state.historySearchActive) {
        const textEl = historyBanner.querySelector<HTMLElement>('[data-role="history-banner-text"]');
        const backBtn = historyBanner.querySelector<HTMLButtonElement>('[data-action="exit-history-search"]');
        if (textEl) {
          textEl.textContent = t('commit.historySearchBanner', {
            n: state.historySearchCount ?? commits.length,
          });
        }
        if (backBtn) backBtn.textContent = t('commit.historySearchBack');
      }
    }
    // 加载失败要与「暂无提交」空态区分：错误提示 + 重试，不渲染空态图标文案
    if (state.commitsError) {
      listContainer.appendChild(html`
        <div class="gm-commit-error" role="alert">
          <span class="gm-commit-error-text">${t('commit.loadListFailed')}</span>
          <button type="button" class="gm-commit-error-retry" data-action="retry-commits">${t('workspace.retry')}</button>
        </div>
      `);
      if (commits.length === 0) return;
    }
    if (commits.length === 0) {
      if (hasActiveListFilters()) {
        const hasSearchCondition = Boolean(
          state.commitSearch || state.filterAuthor || state.filterDateFrom || state.filterDateTo,
        );
        const showHistorySearch = state.commitsHasMore && !state.historySearchActive && hasSearchCondition;
        listContainer.innerHTML = `
          <div class="gm-commit-empty" role="status">
            <span class="gm-commit-empty-icon" aria-hidden="true">${getIcon('history').value}</span>
            <span>${t('commit.noMatch')}</span>
            <span class="gm-commit-empty-actions">
              ${showHistorySearch
                ? `<button type="button" class="gm-commit-empty-clear" data-action="search-all-history" title="${t('commit.searchAllHistoryTitle')}">${t('commit.searchAllHistory')}</button>`
                : ''}
              <button type="button" class="gm-commit-empty-clear" data-action="empty-clear-filters">${t('filter.clear')}</button>
            </span>
          </div>`;
      } else {
        listContainer.appendChild(html`
          <div class="gm-commit-empty" role="status">
            <span class="gm-commit-empty-icon" aria-hidden="true">${raw(getIcon('history').value)}</span>
            <span>${t('commit.empty')}</span>
          </div>
        `);
      }
      listContainer.removeAttribute('aria-activedescendant');
      // 过滤后为空但还有下一页时仍允许继续加载
      if (state.commitsHasMore) {
        listContainer.appendChild(html`
          <div class="gm-commit-load-more" data-action="load-more">
            ${loadingMore ? t('commit.loadingMore') : t('commit.loadMore')}
          </div>
        `);
      }
      return;
    }

    // 收集所有分支引用映射：分支数据的 commit 是短哈希，提交为完整哈希。
    // 按短哈希长度分桶，每个提交只做 O(不同短哈希长度数) 次 O(1) 查找，避免 O(commits × branches)
    const bucketsByLength = new Map<number, Map<string, string[]>>();
    const pushRef = (commit: string, name: string): void => {
      if (!commit) return;
      const length = commit.length;
      let bucket = bucketsByLength.get(length);
      if (!bucket) {
        bucket = new Map<string, string[]>();
        bucketsByLength.set(length, bucket);
      }
      const existing = bucket.get(commit) ?? [];
      existing.push(name);
      bucket.set(commit, existing);
    };
    for (const branch of state.branches) pushRef(branch.commit ?? '', branch.name);
    for (const tag of state.tags ?? []) pushRef(tag.commit, `tag:${tag.name}`);
    const bucketEntries = [...bucketsByLength.entries()];

    const useVirtual = commits.length > VIRTUAL_THRESHOLD;
    let start = 0;
    let end = commits.length;
    if (useVirtual) {
      const viewport = listContainer.clientHeight || 600;
      // 使用清空前记录的滚动位置：清空 innerHTML 后浏览器已把 scrollTop 重置为 0
      const scrollTop = previousScrollTop;
      const firstVisible = Math.floor(scrollTop / COMMIT_ROW_HEIGHT);
      const visibleCount = Math.ceil(viewport / COMMIT_ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2;
      start = Math.max(0, firstVisible - VIRTUAL_OVERSCAN);
      end = Math.min(commits.length, start + visibleCount);
      if (start > 0) {
        const topSpacer = document.createElement('div');
        topSpacer.className = 'gm-commit-virtual-spacer';
        topSpacer.style.height = `${start * COMMIT_ROW_HEIGHT}px`;
        listContainer.appendChild(topSpacer);
      }
    }
    for (let index = start; index < end; index += 1) {
      const commit = commits[index]!;
      // 短哈希可能为 7 位或其它长度：按长度截取提交哈希前缀直接查桶
      const branches: string[] = [];
      for (const [length, bucket] of bucketEntries) {
        if (commit.hash.length < length) continue;
        const names = bucket.get(commit.hash.slice(0, length));
        if (names) branches.push(...names);
      }
      const item = createCommitItem(commit, branches, badgeHandles);
      listContainer.appendChild(item);
    }
    if (useVirtual && end < commits.length) {
      const bottomSpacer = document.createElement('div');
      bottomSpacer.className = 'gm-commit-virtual-spacer';
      bottomSpacer.style.height = `${(commits.length - end) * COMMIT_ROW_HEIGHT}px`;
      listContainer.appendChild(bottomSpacer);
    }

    if (state.commitsHasMore) {
      listContainer.appendChild(html`
        <div class="gm-commit-load-more" data-action="load-more">
          ${loadingMore ? t('commit.loadingMore') : t('commit.loadMore')}
        </div>
      `);
    }

    // 列表键盘操作的读屏播报目标：当前选中提交行
    const activeCommit = state.selectedCommit;
    if (activeCommit) {
      listContainer.setAttribute('aria-activedescendant', `gm-commit-${activeCommit.hash}`);
    } else {
      listContainer.removeAttribute('aria-activedescendant');
    }
    // 恢复滚动位置（列表变短时由浏览器自动钳制到可滚动上限）
    if (previousScrollTop > 0) listContainer.scrollTop = previousScrollTop;
  };

  const dispose = () => {
    disposed = true;
    if (virtualScrollTimer !== null) {
      window.clearTimeout(virtualScrollTimer);
      virtualScrollTimer = null;
    }
    if (historySearchTimer !== null) {
      window.clearTimeout(historySearchTimer);
      historySearchTimer = null;
    }
    if (endDragListener) {
      window.removeEventListener('mouseup', endDragListener);
      endDragListener = null;
    }
    // 释放「筛选」浮层的文档级监听
    closeFilterPopover();
    // 释放 SDK UI Kit handle（badge/search），避免监听与节点泄漏
    searchHandle?.dispose();
    searchHandle = null;
    disposeBadges();
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (unsubscribeDisplay) {
      unsubscribeDisplay();
      unsubscribeDisplay = null;
    }
  };

  render();
  return { dispose };
}

/**
 * 清空已挂载的引用徽标 handle（renderList 重建前与 dispose 时调用）
 */
function disposeBadges(): void {
  while (badgeHandles.length > 0) {
    badgeHandles.pop()?.dispose();
  }
}

function createCommitItem(
  commit: CommitInfo,
  branches: string[] = [],
  badgeHandles: BadgeHandle[] = [],
): HTMLElement {
  const state = getState();
  const settings = state.displaySettings;
  // 多选集合成员或单选主提交均高亮
  const isSelected = state.selectedCommits.has(commit.hash) ||
    state.selectedCommit?.hash === commit.hash;

  // 引用徽标（IntelliJ 风格彩色标签，改用 SDK UI Kit mountBadge）
  // 语义对齐 IDEA SimpleRefGroup.buildGroups：
  // - compactReferences：所有引用合并成一组，只渲染该组的首个名字
  // - showTagNames：控制标签是否显示名字（不影响分支）；两者独立生效，与调整顺序无关
  // tone 映射：tag=neutral、本地分支=primary、远程分支=info
  const renderRef = (name: string, isTag: boolean): HTMLElement => {
    const isLocal = !isTag && !name.includes('/') && name !== 'HEAD';
    const tone = isTag ? 'neutral' : isLocal ? 'primary' : 'info';
    // 标签名被隐藏时仍保留标签色块，只是不显示文字（与 IDEA 传入空名一致）
    const label = isTag && !settings.showTagNames ? '' : name;
    const slot = document.createElement('span');
    slot.setAttribute('data-ref', name);
    const badge = mountBadge(slot, { label, tone });
    badgeHandles.push(badge);
    return slot;
  };

  const refs = branches.map(b => ({ name: b, isTag: b.startsWith('tag:') }));
  const branchTags: HTMLElement[] = (() => {
    if (refs.length === 0) return [];
    if (settings.compactReferences) {
      // 紧凑：只显示首个引用（若首个是标签且标签名隐藏，则只留色块）
      const first = refs[0];
      return [renderRef(first.name, first.isTag)];
    }
    return refs.map(r => renderRef(r.name, r.isTag));
  })();
  // 多个引用收进同组：窄列表里整体可收缩裁切，不挤掉日期/作者列；悬停展示全部引用名
  const refsGroup = branchTags.length > 0
    ? html`<span class="gm-commit-refs" title="${refs.map(r => r.name).join(' · ')}">${branchTags}</span>`
    : '';

  // 哈希列 / 日期列 / 作者列按显示设置开关；日期列隐藏时作者列接替右对齐
  // 列内容是本函数拼好的可信 HTML 片段，因此用 raw() 标记；其中的 git 文本已由 escapeText 转义
  const authoredDate = new Date(commit.date);
  const committedDate = commit.commitDate ? new Date(commit.commitDate) : null;
  const shownDate = settings.preferCommitDate && committedDate ? committedDate : authoredDate;
  const dateValue = formatDate(
    settings.preferCommitDate && commit.commitDate ? commit.commitDate : commit.date,
  );
  const authoredAbsolute = formatAbsoluteDate(authoredDate);
  const committedAbsolute = committedDate ? formatAbsoluteDate(committedDate) : '';
  // 悬停补充绝对时间与时区；提交时间与创作时间不同时分别展示
  const dateTitle = committedAbsolute && committedAbsolute !== authoredAbsolute
    ? `${t('commit.authoredDate')}: ${authoredAbsolute}\n${t('commit.committedDate')}: ${committedAbsolute}`
    : (formatAbsoluteDate(shownDate) || dateValue);
  const hashCol = settings.showHash
    ? raw(`<span data-col="hash" class="gm-commit-col-hash" title="${escapeText(commit.hash)}">${escapeText(commit.shortHash)}</span>`)
    : '';
  const dateCol = settings.showDate
    ? raw(`<span data-col="date" class="gm-commit-col-date" title="${escapeText(dateTitle)}">${escapeText(dateValue)}</span>`)
    : '';
  const authorCol = settings.showAuthor
    ? raw(`<span data-col="author" class="gm-commit-col-author ${settings.showDate ? '' : 'gm-commit-col-author-shift'}" title="${escapeText(commit.authorName)}">${escapeText(commit.authorName)}</span>`)
    : '';

  const item = html`
    <div 
      class="gm-commit-row ${isSelected ? 'gm-commit-row-selected' : ''}"
      data-hash="${commit.hash}"
      id="gm-commit-${commit.hash}"
      role="option"
      aria-selected="${isSelected ? 'true' : 'false'}"
      title="${commit.message}"
    >
      <!-- 圆点指示器 -->
      <span class="gm-commit-dot">
        <svg width="10" height="10" viewBox="0 0 10 10"><circle class="gm-commit-dot-mark" cx="5" cy="5" r="4" fill="var(--gm-primary)"/></svg>
      </span>
      <!-- 哈希列 -->
      ${hashCol}
      <!-- 引用在左：referencesOnLeft 开启时标签置于消息之前 -->
      ${settings.referencesOnLeft ? refsGroup : ''}
      <!-- 提交消息 -->
      <span class="gm-commit-msg" title="${commit.message}">${commit.message}</span>
      <!-- 引用在右（默认） -->
      ${settings.referencesOnLeft ? '' : refsGroup}
      <!-- 时间 -->
      ${dateCol}
      <!-- 作者 -->
      ${authorCol}
      <button type="button" class="gm-row-menu-btn gm-commit-menu-btn" data-action="commit-menu"
        title="${t('common.actions')}" aria-label="${t('common.actions')}" tabindex="-1">${getIcon('more')}</button>
    </div>
  `;

  return item;
}

/**
 * 转义拼接到原始 HTML 片段中的普通文本（列内容由本函数拼接，需自行转义）
 * @param str 待转义文本
 * @returns 转义后的安全文本
 */
function escapeText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 按指定排序模式比较两个提交的先后关系
 * @param a 前一个提交
 * @param b 后一个提交
 * @param mode 排序模式
 * @returns 负数 a 在前，正数 b 在前，0 表示顺序无关
 */
function compareCommits(a: CommitInfo, b: CommitInfo, mode: PanelState['sortMode']): number {
  const dateA = new Date(a.date).getTime();
  const dateB = new Date(b.date).getTime();
  if (mode === 'date-asc') {
    return dateA - dateB;
  }
  if (mode === 'author-asc') {
    return a.authorName.localeCompare(b.authorName) || dateB - dateA;
  }
  if (mode === 'message-asc') {
    return a.message.localeCompare(b.message) || dateB - dateA;
  }
  return 0;
}

/**
 * 按排序模式对提交排序（返回新数组，不修改入参）
 * default 模式保持原序
 * @param commits 待排序提交
 * @param mode 排序模式
 * @returns 排序后的新数组
 */
function sortCommits(commits: CommitInfo[], mode: PanelState['sortMode']): CommitInfo[] {
  if (mode === 'default') return [...commits];
  return [...commits].sort((a, b) => compareCommits(a, b, mode));
}

/**
 * 判断提交数组是否已按指定排序模式有序
 * @param commits 待检查提交
 * @param mode 排序模式
 * @returns 有序返回 true
 */
function isSortedCommits(commits: CommitInfo[], mode: PanelState['sortMode']): boolean {
  if (mode === 'default') return true;
  for (let i = 1; i < commits.length; i++) {
    if (compareCommits(commits[i - 1], commits[i], mode) > 0) return false;
  }
  return true;
}

/**
 * 构造搜索匹配函数：每次过滤只编译一次正则，非法正则只记录一次错误并回退字面匹配
 * @param pattern 搜索关键字（原始输入）
 * @param caseSensitive 是否大小写敏感
 * @param regex 是否正则模式
 * @returns 文本匹配函数
 */
function buildSearchMatcher(
  pattern: string,
  caseSensitive: boolean,
  regex: boolean,
): (text: string) => boolean {
  if (regex) {
    try {
      const re = new RegExp(pattern, caseSensitive ? '' : 'i');
      return (text) => re.test(text);
    } catch (e) {
      console.error(JSON.stringify({
        prefix: '[commit-list]',
        event: 'regex_invalid',
        error: String(e),
      }));
      // 回退字面匹配：保留用户输入，不中断过滤管道
    }
  }
  const needle = caseSensitive ? pattern : pattern.toLowerCase();
  return (text) => (caseSensitive ? text : text.toLowerCase()).includes(needle);
}

/**
 * 判断两个路径数组内容是否逐项相同（顺序敏感）
 * 用于路径对话框应用结果与打开时快照的比较：相同则仅关闭不重复触发请求
 * （对话框回调每次返回新数组引用，引用比较会误判为"有变化"，必须按内容深比较）
 * @param a 路径数组 a
 * @param b 路径数组 b
 * @returns 内容完全相同返回 true
 */
function samePaths(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((path, index) => path === b[index]);
}

/**
 * 计算日期预设的起止区间（全部按本地时区构造后转 ISO 字符串）
 * 边界约定：
 * - today：本地今天 00:00:00.000 → 23:59:59.999
 * - thisWeek：本周一 00:00:00.000 → 本周日 23:59:59.999（以周一为一周起点，
 *   getDay() 周日为 0，换算偏移 (day + 6) % 7）
 * - thisMonth：本月 1 日 00:00:00.000 → 月末 23:59:59.999（跨月由 Date 自动归一）
 * - thisYear：1 月 1 日 00:00:00.000 → 12 月 31 日 23:59:59.999
 * @param preset 预设标识
 * @param now 当前时间（注入便于测试固定时钟）
 * @returns { from, to } ISO 字符串区间
 */
function computeDateRange(
  preset: 'today' | 'thisWeek' | 'thisMonth' | 'thisYear',
  now: Date,
): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  let start: Date;
  let end: Date;

  if (preset === 'today') {
    start = new Date(y, m, d, 0, 0, 0, 0);
    end = new Date(y, m, d, 23, 59, 59, 999);
  } else if (preset === 'thisWeek') {
    const offset = (now.getDay() + 6) % 7; // 周一=0 … 周日=6
    start = new Date(y, m, d - offset, 0, 0, 0, 0);
    end = new Date(y, m, d - offset + 6, 23, 59, 59, 999);
  } else if (preset === 'thisMonth') {
    start = new Date(y, m, 1, 0, 0, 0, 0);
    end = new Date(y, m + 1, 0, 23, 59, 59, 999); // 下月 0 号 = 本月末
  } else {
    start = new Date(y, 0, 1, 0, 0, 0, 0);
    end = new Date(y, 11, 31, 23, 59, 59, 999);
  }

  return { from: start.toISOString(), to: end.toISOString() };
}

/**
 * 按当前过滤条件（搜索/作者/日期）与排序模式从 allCommits 重算 filteredCommits
 * 搜索按 searchRegex / searchCaseSensitive 标志走字面或正则匹配；
 * 除组件内部订阅与刷新按钮外，main.ts 的 loadData 刷新场景也复用本函数，
 * 在外部替换 allCommits 后重应用活动过滤，避免刷新时丢失用户过滤条件
 */
export function filterCommits(): void {
  const state = getState();
  let commits = [...state.allCommits];

  if (state.commitSearch) {
    const matcher = buildSearchMatcher(state.commitSearch, state.searchCaseSensitive, state.searchRegex);
    commits = commits.filter(c =>
      matcher(c.message) || matcher(c.shortHash) || matcher(c.authorName)
    );
  }

  if (state.filterAuthor) {
    commits = commits.filter(c => c.authorName === state.filterAuthor);
  }

  if (state.filterDateFrom) {
    commits = commits.filter(c => new Date(c.date) >= new Date(state.filterDateFrom));
  }
  if (state.filterDateTo) {
    commits = commits.filter(c => new Date(c.date) <= new Date(state.filterDateTo));
  }

  // 过滤管道末尾应用排序
  setState(s => { s.filteredCommits = sortCommits(commits, state.sortMode); });
}

export async function refreshCommits(service: ServiceClient, directory: string): Promise<void> {
  // 先按当前引用快照清掉已失效的分支过滤，避免带着已删除分支发起 git log
  pruneStaleLogBranch();
  const state = getState();
  const branch = state.logBranch || undefined;
  // 路径过滤为服务端条件（git log -- path1 path2）：无路径时不传第 3 参，避免多余参数；
  // 传数组副本防止外部后续原地变异已发出的请求参数
  const paths = state.filterPaths.length ? [...state.filterPaths] : undefined;
  // 刷新保留已加载的页数：已「加载更多」的提交不再被刷新打回第一页
  const loadedCount = state.allCommits.length;
  const pageSize = Math.max(COMMIT_PAGE_SIZE, loadedCount);
  const requestId = ++commitRequestSeq;
  try {
    // 竞态期间分支才被删除时，helper 会刷新引用、清过滤并重试一次（保留路径过滤）
    const page = await fetchCommitPageWithRecovery(service, directory, { branch, paths, pageSize });
    if (requestId !== commitRequestSeq) return;
    setState(s => {
      s.allCommits = page.commits;
      s.commitsHasMore = page.hasMore;
      s.commitsError = false;
      // 普通刷新（分支/路径/手动刷新）退出全历史搜索模式
      s.historySearchActive = false;
      s.historySearchCount = null;
    });
    filterCommits();
  } catch (e) {
    if (requestId === commitRequestSeq) {
      setState(s => { s.commitsError = true; });
      showOperationError(e, 'commit.loadListFailed', '[commit-list]', 'refresh_commits_error');
    }
  }
}

/**
 * 按提交时间顺序（旧→新）返回当前多选提交哈希：
 * 使用服务端返回的全量时间序 allCommits，不受当前展示排序影响
 * @param state 面板状态
 * @returns 旧→新排序的选中哈希
 */
function selectedHashesChronological(state: PanelState): string[] {
  return state.allCommits
    .filter(c => state.selectedCommits.has(c.hash))
    .map(c => c.hash)
    .reverse();
}

/**
 * 切换搜索的正则表达式模式
 * 状态翻转 → 重跑过滤管道 → 输出结构化调试日志
 */
function toggleRegex(): void {
  setState(s => { s.searchRegex = !s.searchRegex; });
  filterCommits();
  console.debug(JSON.stringify({
    prefix: '[commit-list]',
    event: 'search_regex_toggled',
    value: getState().searchRegex,
  }));
}

/**
 * 切换搜索的大小写敏感开关
 * 状态翻转 → 重跑过滤管道 → 输出结构化调试日志
 */
function toggleCase(): void {
  setState(s => { s.searchCaseSensitive = !s.searchCaseSensitive; });
  filterCommits();
  console.debug(JSON.stringify({
    prefix: '[commit-list]',
    event: 'search_case_toggled',
    value: getState().searchCaseSensitive,
  }));
}

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffMin < 1) return t('time.justNow');
  if (diffMin < 60) return t('time.minutesAgo', { n: diffMin });
  if (diffHour < 24) return t('time.hoursAgo', { n: diffHour });
  if (diffDay < 7) return t('time.daysAgo', { n: diffDay });

  return date.toLocaleDateString(getLang());
}

/**
 * 绝对时间 + 时区（用于提交日期悬停 title）
 * @param date 日期对象
 * @returns 本地化的完整日期时间；非法日期返回空字符串
 */
function formatAbsoluteDate(date: Date): string {
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(getLang(), {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return date.toLocaleString(getLang());
  }
}
