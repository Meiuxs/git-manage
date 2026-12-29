/**
 * 分支面板组件
 * 交互参考 IntelliJ 分支面板
 * 支持树状分组结构
 */

import { html, raw } from '../html';
import { getState, setState, subscribeFields, Branch } from '../state';
import { ServiceClient } from '../service';
import { getIcon } from '../icons';
import { t, getLang } from '../i18n';
import type { HostClient } from '@openchamber/sdk';
import { showContextMenu, showTagContextMenu, performBranchCheckout, performBranchMerge } from './context-menu';
import { matchesSearch } from '../search-match';
import { createWorktreesGroup, type WorktreesGroupHandle, type WorktreeInfo } from './worktrees-group';
import { createStashGroup, type StashGroupHandle } from './stash-group';
import { treeCaret } from './tree-caret';
import { mountSearchField } from '@openchamber/sdk/ui';
import type { SearchFieldHandle } from '@openchamber/sdk/ui';

/**
 * 创建分支面板
 * @param container 挂载容器
 * @param service 服务客户端（右键菜单操作使用）
 * @param directory 当前仓库目录
 * @param host 宿主客户端（Worktrees 分组的提示使用）
 * @param onBranchSelect 点击分支项回调：由 main 负责拉取该分支提交并设置分支过滤
 * @param onSelectionCleared 点击列表空白区域的取消选中回调（对齐 IntelliJ IDEA：
 *   分支面板存在选中分支 selectedBranch 或分支过滤 logBranch 时点击空白触发，
 *   由 main 清空选中态并恢复全部提交；两者都不存在时空操作不触发）
 * @param onOpenWorktree 可选：在 Worktrees 分组打开某个工作树的本地更改
 * @returns 面板句柄（dispose 取消订阅、expandAll 展开全部分组、collapseAll 折叠全部分组）
 */
export function createBranchPanel(
  container: HTMLElement,
  service: ServiceClient,
  directory: string,
  host: HostClient,
  onBranchSelect: (branch: Branch) => void,
  onSelectionCleared: () => void,
  onOpenWorktree?: (worktree: WorktreeInfo) => void,
  onRetryBranches?: () => void,
  onTagSelect?: (tagName: string) => void,
  onBranchDrop?: (source: Branch, target: Branch) => void,
): {
  dispose: () => void;
  expandAll: () => void;
  collapseAll: () => void;
  refreshWorktrees: () => Promise<void>;
} {
  let disposed = false;
  let listContainer: HTMLElement | null = null;
  /** 分支分组容器（Worktrees 分组是它的兄弟节点，分支刷新不会清掉工作树） */
  let groupsHost: HTMLElement | null = null;
  /** Worktrees 分组句柄 */
  let worktreesGroup: WorktreesGroupHandle | null = null;
  /** Stashes 分组句柄 */
  let stashGroup: StashGroupHandle | null = null;
  const expandedGroups = new Set<string>([t('branch.groupLocal')]);
  /** 是否已按当前分支自动展开过文件夹（每个面板实例只做一次） */
  let autoExpandedCurrent = false;
  /** 是否已把当前分支滚入视野（每个面板实例只做一次） */
  let scrolledToCurrent = false;
  let unsubscribe: (() => void) | null = null;
  /** SDK UI Kit 搜索框 handle（分支搜索）：render 重建前与组件 dispose 时统一释放 */
  let searchHandle: SearchFieldHandle | null = null;
  /** 大分支列表分批渲染预算（每次追加 200 项，滚动到底部或点击「显示更多」继续加载） */
  let branchRenderLimit = 200;
  /** 上次实际渲染对应的可见数据指纹：忽略只改提交信息等不可见字段的后台刷新 */
  let renderedSignature = '';

  const findBranchFromEvent = (e: Event): Branch | null => {
    const target = e.target as HTMLElement;
    const item = target.closest('[data-branch]');
    if (!item) return null;
    const branchName = item.getAttribute('data-branch');
    if (!branchName) return null;
    const state = getState();
    const branch = state.branches.find(b => b.name === branchName) || null;
    if (!branch) {
      console.error(JSON.stringify({
        prefix: '[branch-panel]',
        event: 'branch_not_found',
        branchName,
        availableCount: state.branches.length,
        targetTag: target.tagName,
      }));
    }
    return branch;
  };

  const findGroupFromEvent = (e: Event): string | null => {
    const target = e.target as HTMLElement;
    const item = target.closest('[data-group]');
    if (!item) return null;
    return item.getAttribute('data-group');
  };

  /** 当前可见的所有树节点（折叠分组的子项不渲染；折叠的工作树列表用 hidden 隐藏） */
  const getVisibleTreeItems = (): HTMLElement[] => {
    if (!listContainer) return [];
    return [...listContainer.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .filter(el => !el.closest('[hidden]'));
  };

  const render = () => {
    if (disposed) return;
    container.innerHTML = '';

    // 搜索框（SDK UI Kit mountSearchField）
    const searchContainer = html`
      <div class="gm-branch-search">
        <div data-branch-search class="gm-branch-search-slot"></div>
        <span class="gm-branch-search-count" data-branch-count hidden></span>
        <span class="gm-branch-last-fetch" data-role="branch-last-fetch"></span>
      </div>
    `;
    const updateLastFetchLabel = (): void => {
      const el = searchContainer.querySelector<HTMLElement>('[data-role="branch-last-fetch"]');
      if (!el) return;
      const fetchAt = getState().lastFetchAt;
      const text = fetchAt
        ? t('branch.lastFetch', { time: new Date(fetchAt).toLocaleString(getLang()) })
        : t('branch.neverFetched');
      el.textContent = text;
      el.title = text;
    };
    updateLastFetchLabel();

    searchHandle?.dispose();
    searchHandle = mountSearchField(searchContainer.querySelector<HTMLElement>('[data-branch-search]')!, {
      value: getState().branchFilter,
      placeholder: t('branch.searchPlaceholder'),
      onChange: (value) => {
        setState(s => { s.branchFilter = value; });
        // 订阅回调会触发 renderList，此处无需重复调用
      },
    });
    const searchInput = searchContainer.querySelector<HTMLInputElement>('input');
    searchInput?.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown' || ev.key === 'Enter') {
        const first = listContainer?.querySelector<HTMLElement>('[role="treeitem"]');
        if (first) {
          ev.preventDefault();
          first.focus();
          if (typeof first.scrollIntoView === 'function') first.scrollIntoView({ block: 'nearest' });
        }
        return;
      }
      if (ev.key === 'Escape' && getState().branchFilter) {
        ev.preventDefault();
        ev.stopPropagation();
        setState(s => { s.branchFilter = ''; });
        searchHandle?.update({ value: '' });
        renderList();
      }
    });
    container.appendChild(searchContainer);

    // 分支列表：Worktrees 分组固定在顶部，分支分组在其下方独立重绘
    // role=tree：整棵「工作树 + 本地/远程分支」树共享一套键盘导航与 ARIA 语义
    listContainer = html`
      <div class="gm-branch-list" role="tree" aria-label="${t('branch.treeLabel')}" aria-multiselectable="true"></div>
    `;
    const worktreesHost = html`
      <div data-worktrees-host role="none"></div>
    `;
    const stashHost = html`
      <div data-stashes-host role="none"></div>
    `;
    groupsHost = html`
      <div data-branch-groups role="none"></div>
    `;
    listContainer.append(worktreesHost, stashHost, groupsHost);
    worktreesGroup = createWorktreesGroup(worktreesHost, service, directory, host, onOpenWorktree);
    stashGroup = createStashGroup(stashHost, service, directory, host);

    // 分支拖拽：把分支 A 拖到分支 B 上触发 merge / rebase（由 main 弹出选择并执行）
    let dragBranchName: string | null = null;
    const clearDropTargets = (): void => {
      for (const el of Array.from(listContainer?.querySelectorAll<HTMLElement>('.gm-branch-item--drop-target, .gm-branch-item--dragging') ?? [])) {
        el.classList.remove('gm-branch-item--drop-target', 'gm-branch-item--dragging');
      }
    };
    listContainer.addEventListener('dragstart', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-branch]');
      if (!row) return;
      const name = row.getAttribute('data-branch');
      if (!name) return;
      dragBranchName = name;
      try {
        const transfer = (e as DragEvent).dataTransfer;
        if (transfer) {
          transfer.setData('text/plain', `gm-branch:${name}`);
          transfer.effectAllowed = 'move';
        }
      } catch {
        // 测试环境或受限环境可能没有 dataTransfer
      }
      row.classList.add('gm-branch-item--dragging');
    });
    listContainer.addEventListener('dragover', (e) => {
      if (!dragBranchName) return;
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-branch]');
      if (!row) return;
      const targetName = row.getAttribute('data-branch');
      if (!targetName || targetName === dragBranchName) return;
      e.preventDefault();
      try {
        const transfer = (e as DragEvent).dataTransfer;
        if (transfer) transfer.dropEffect = 'move';
      } catch {
        // ignore
      }
      for (const el of Array.from(listContainer?.querySelectorAll<HTMLElement>('.gm-branch-item--drop-target') ?? [])) {
        if (el !== row) el.classList.remove('gm-branch-item--drop-target');
      }
      row.classList.add('gm-branch-item--drop-target');
    });
    listContainer.addEventListener('dragleave', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-branch]');
      if (row && !row.contains((e as DragEvent).relatedTarget as Node | null)) {
        row.classList.remove('gm-branch-item--drop-target');
      }
    });
    listContainer.addEventListener('drop', (e) => {
      if (!dragBranchName) return;
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-branch]');
      if (!row) {
        clearDropTargets();
        dragBranchName = null;
        return;
      }
      const targetName = row.getAttribute('data-branch');
      e.preventDefault();
      const state = getState();
      const source = state.branches.find(b => b.name === dragBranchName) ?? null;
      const target = targetName ? state.branches.find(b => b.name === targetName) ?? null : null;
      clearDropTargets();
      dragBranchName = null;
      if (source && target && source.name !== target.name) {
        onBranchDrop?.(source, target);
      }
    });
    listContainer.addEventListener('dragend', () => {
      clearDropTargets();
      dragBranchName = null;
    });

    listContainer.addEventListener('click', (e) => {
      // Worktrees / Stashes 分组自己处理点击（折叠/右键），不能落入下方的空白清除逻辑
      if ((e.target as HTMLElement).closest('[data-worktrees], [data-stashes]')) return;
      // 搜索空态里的「清除搜索」按钮
      if ((e.target as HTMLElement).closest('[data-action="clear-branch-filter"]')) {
        e.stopPropagation();
        setState(s => { s.branchFilter = ''; });
        searchHandle?.update({ value: '' });
        renderList();
        return;
      }
      if ((e.target as HTMLElement).closest('[data-branch-more]')) {
        branchRenderLimit += 200;
        renderList();
        return;
      }
      // 分支行内动作条：签出 / 合并 / 更多（不触发整行选择）
      const actionBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-branch-action]');
      if (actionBtn) {
        e.stopPropagation();
        const name = actionBtn.closest<HTMLElement>('[data-branch]')?.getAttribute('data-branch');
        const target = name ? getState().branches.find(b => b.name === name) : undefined;
        if (target) {
          const action = actionBtn.getAttribute('data-branch-action');
          if (action === 'checkout') {
            performBranchCheckout(target, service, directory);
          } else if (action === 'merge') {
            performBranchMerge(target, service, directory);
          } else if (action === 'menu') {
            const rect = actionBtn.getBoundingClientRect();
            showContextMenu(
              { clientX: rect.left, clientY: rect.bottom } as MouseEvent,
              target,
              service,
              directory,
            );
          }
        }
        return;
      }
      // 标签项：点击后按标签名过滤提交日志（不进入分支选择/删除语义）
      const tagEl = (e.target as HTMLElement).closest<HTMLElement>('[data-tag]');
      if (tagEl) {
        const tagName = tagEl.getAttribute('data-tag');
        if (tagName) {
          setState(s => { s.selectedBranch = null; s.selectedBranches = new Set<string>(); });
          onTagSelect?.(tagName);
        }
        return;
      }
      // 先处理分支选择（分支项可能嵌套在分组结构内，需优先匹配）
      const branch = findBranchFromEvent(e);
      if (branch) {
        // 对齐 IDEA 分支树多选：Cmd/Ctrl 点击累加选中，普通点击单选
        const multi = e.metaKey || e.ctrlKey;
        console.debug(JSON.stringify({
          prefix: '[branch-panel]',
          event: 'branch_click',
          branchName: branch.name,
          multi,
        }));

        if (multi) {
          // 多选：只维护选中集合，不切换提交列表（交由比较图标使用）
          setState(s => {
            const next = new Set(s.selectedBranches);
            if (next.has(branch.name)) next.delete(branch.name);
            else next.add(branch.name);
            s.selectedBranches = next;
            // 仅剩一个选中项时仍作为主选中分支，多于一个时主选中置空
            const names = [...next];
            s.selectedBranch = names.length === 1
              ? s.branches.find(b => b.name === names[0]) ?? branch
              : null;
          });
          return;
        }

        // 先触发选择回调，再更新选中态（避免订阅回调异常阻断加载）
        try {
          console.debug(JSON.stringify({ prefix: '[branch-panel]', event: 'before_on_branch_select', branchName: branch.name }));
          onBranchSelect(branch);
          console.debug(JSON.stringify({ prefix: '[branch-panel]', event: 'after_on_branch_select', branchName: branch.name }));
        } catch (err) {
          console.error(JSON.stringify({ prefix: '[branch-panel]', event: 'on_branch_select_error', error: String(err) }));
        }
        setState(s => {
          // 存最新数组里的对象（避免存快照后刷新导致字段过期）；找不到时退回点击时的对象
          s.selectedBranch = s.branches.find(b => b.name === branch.name) ?? branch;
          // 普通点击清空多选集合，与 IDEA 单选语义一致
          s.selectedBranches = new Set<string>();
        });
        return;
      }

      // 再处理分组折叠/展开
      const groupEl = findGroupFromEvent(e);
      if (groupEl) {
        console.debug(JSON.stringify({
          prefix: '[branch-panel]',
          event: 'group_click',
          groupName: groupEl,
        }));
        if (expandedGroups.has(groupEl)) {
          expandedGroups.delete(groupEl);
        } else {
          expandedGroups.add(groupEl);
        }
        renderList();
        // 分组点击不落入下方的空白清除逻辑
        return;
      }

      // 空白区域点击（既非分支也非分组）：对齐 IntelliJ IDEA，
      // 存在选中分支或分支过滤时触发清除回调；清除动作（改 state + 重新拉数据）由 main 统一实现
      const state = getState();
      if (state.selectedBranch || state.logBranch) {
        console.debug(JSON.stringify({ prefix: '[branch-panel]', event: 'blank_clear' }));
        onSelectionCleared();
      } else {
        console.debug(JSON.stringify({ prefix: '[branch-panel]', event: 'blank_clear_noop' }));
      }
    });

    listContainer.addEventListener('contextmenu', (e) => {
      // Worktrees / Stashes 分组自己处理右键菜单
      if ((e.target as HTMLElement).closest('[data-worktrees], [data-stashes]')) return;
      const tagEl = (e.target as HTMLElement).closest<HTMLElement>('[data-tag]');
      if (tagEl) {
        const name = tagEl.getAttribute('data-tag');
        const commit = tagEl.getAttribute('data-tag-commit') ?? '';
        if (name) {
          e.preventDefault();
          showTagContextMenu(e, { name, commit }, service, directory);
        }
        return;
      }
      const branch = findBranchFromEvent(e);
      if (branch) {
        e.preventDefault();
        showContextMenu(e, branch, service, directory);
      }
    });

    // 树键盘导航：↑/↓ 移动、← 折叠/回到父级、→ 展开/进入子级、Home/End 首尾、Enter/Space 激活
    listContainer.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement;
      if (!target || target.closest('input, textarea, select, button, a')) return;
      const item = target.closest<HTMLElement>('[role="treeitem"]');
      if (!item || !listContainer || !listContainer.contains(item)) return;

      const items = getVisibleTreeItems();
      const index = items.indexOf(item);
      const focusItem = (el: HTMLElement | undefined): void => {
        if (!el) return;
        el.focus();
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest' });
        }
      };
      const levelOf = (el: HTMLElement): number => Number(el.getAttribute('aria-level') || '1');
      const focusParent = (): boolean => {
        const level = levelOf(item);
        for (let i = index - 1; i >= 0; i--) {
          const candidate = items[i]!;
          if (levelOf(candidate) < level) {
            focusItem(candidate);
            return true;
          }
        }
        return false;
      };
      const findNewByAttr = (attr: string, value: string): HTMLElement | undefined => {
        const scope = groupsHost ?? listContainer;
        if (!scope) return undefined;
        return [...scope.querySelectorAll<HTMLElement>(`[${attr}]`)]
          .find(el => el.getAttribute(attr) === value);
      };
      /** 激活分组头：复用 click 行为（含 renderList），并在重建后把焦点还给同一个分组 */
      const activateGroup = (): void => {
        const key = item.getAttribute('data-group');
        if (key !== null) {
          item.click();
          focusItem(findNewByAttr('data-group', key) ?? item);
          return;
        }
        // Worktrees 分组 DOM 不重建，click 后焦点自然保留
        item.click();
      };
      /** 激活分支项：复用 click 选择逻辑；窄宽抽屉自动收起后不把焦点抢回隐藏抽屉 */
      const activateBranch = (): void => {
        const name = item.getAttribute('data-branch');
        item.click();
        if (!name) return;
        if (container.closest('.gm-pane-branch--collapsed')) return;
        const next = findNewByAttr('data-branch', name);
        if (next) focusItem(next);
      };

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          focusItem(items[index + 1]);
          break;
        case 'ArrowUp':
          e.preventDefault();
          focusItem(items[index - 1]);
          break;
        case 'Home':
          e.preventDefault();
          focusItem(items[0]);
          break;
        case 'End':
          e.preventDefault();
          focusItem(items[items.length - 1]);
          break;
        case 'ArrowRight': {
          e.preventDefault();
          if (!item.hasAttribute('aria-expanded')) break;
          if (item.getAttribute('aria-expanded') === 'false') {
            activateGroup();
          } else {
            const next = items[index + 1];
            if (next && levelOf(next) > levelOf(item)) focusItem(next);
          }
          break;
        }
        case 'ArrowLeft': {
          e.preventDefault();
          if (item.getAttribute('aria-expanded') === 'true') {
            activateGroup();
          } else {
            focusParent();
          }
          break;
        }
        case 'Enter':
        case ' ': {
          e.preventDefault();
          if (item.hasAttribute('aria-expanded')) {
            activateGroup();
          } else if (item.hasAttribute('data-branch')) {
            activateBranch();
          } else if (item.hasAttribute('data-tag')) {
            item.click();
          }
          break;
        }
        case 'ContextMenu':
        case 'F10': {
          if (e.key === 'F10' && !e.shiftKey) break;
          const branchName = item.getAttribute('data-branch');
          if (!branchName) break;
          const target = getState().branches.find(b => b.name === branchName);
          if (!target) break;
          e.preventDefault();
          const rect = item.getBoundingClientRect();
          showContextMenu(
            { clientX: rect.left + 12, clientY: rect.bottom || rect.top } as MouseEvent,
            target,
            service,
            directory,
          );
          break;
        }
        default:
          break;
      }
    });

    container.appendChild(listContainer);
    listContainer.addEventListener('scroll', () => {
      if (branchRenderLimit >= getState().branches.length + (getState().tags?.length ?? 0)) return;
      const el = listContainer;
      if (!el) return;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
        branchRenderLimit += 200;
        renderList();
      }
    });
    renderList();

    // 订阅状态字段，变化时局部更新分支列表
    if (unsubscribe) unsubscribe();
    unsubscribe = subscribeFields(
      ['branches', 'tags', 'branchesError', 'branchFilter', 'favorites', 'selectedBranch', 'selectedBranches', 'showOnlyMyBranches', 'myBranches', 'lastFetchAt'],
      (changed) => {
        if (disposed) return;
        if (changed.includes('lastFetchAt')) updateLastFetchLabel();
        // 仅选中项变化：原地更新样式，避免点击时销毁重建整棵分支树
        if (changed.every(f => f === 'selectedBranch' || f === 'selectedBranches')) {
          syncBranchSelection();
          return;
        }
        const filterChanged = changed.includes('branchFilter') || changed.includes('showOnlyMyBranches');
        if (!filterChanged && changed.includes('branches') && branchViewSignature() === renderedSignature) {
          // 后台刷新只改了不可见字段（如 commit/message）：保留 DOM 与已加载的分批预算
          return;
        }
        if (filterChanged || changed.includes('branches')) branchRenderLimit = 200;
        if (branchViewSignature() === renderedSignature) return;
        renderList();
      }
    );
  };

  /**
   * 分支列表可见数据指纹：只包含渲染会用到的字段，
   * 后台刷新仅改变 commit/message 等不展示字段时跳过整树重建
   */
  function branchViewSignature(): string {
    const state = getState();
    const filteredBranches = state.branches.filter(branch => {
      if (state.showOnlyMyBranches && !state.myBranches.has(branch.name)) return false;
      return matchesSearch(branch.name, state.branchFilter);
    });
    const filteredTags = (state.tags ?? []).filter(tag => matchesSearch(tag.name, state.branchFilter));
    const visibleBranches = filteredBranches.slice(0, branchRenderLimit);
    const visibleTags = filteredTags.slice(0, Math.max(0, branchRenderLimit - visibleBranches.length));
    return JSON.stringify([
      state.branchFilter,
      state.showOnlyMyBranches,
      [...state.myBranches].sort(),
      [...state.favorites].sort(),
      state.branchesError,
      state.selectedBranches.size > 0
        ? [...state.selectedBranches].sort()
        : state.selectedBranch?.name ?? null,
      filteredBranches.length,
      filteredTags.length,
      visibleBranches.map(branch => [
        branch.name,
        branch.isCurrent,
        branch.isRemote,
        branch.remote ?? '',
        branch.worktreePath ?? '',
        Boolean(branch.hasUnpushed),
        branch.unpushedCount ?? 0,
        Boolean(branch.hasUnpulled),
        branch.unpulledCount ?? 0,
      ]),
      visibleTags.map(tag => [tag.name, tag.commit]),
    ]);
  }

  /** 原地同步分支行选中/当前样式（不重建 DOM） */
  function syncBranchSelection(): void {
    if (disposed || !groupsHost) return;
    const state = getState();
    for (const el of Array.from(groupsHost.querySelectorAll<HTMLElement>('[data-branch]'))) {
      const name = el.getAttribute('data-branch');
      if (!name) continue;
      const branch = state.branches.find(b => b.name === name);
      const selected = state.selectedBranches.has(name)
        || (state.selectedBranches.size === 0 && state.selectedBranch?.name === name);
      el.classList.toggle('gm-branch-item-selected', selected);
      el.classList.toggle('gm-branch-item-current', !selected && Boolean(branch?.isCurrent));
      el.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
  }

  const renderList = () => {
    if (disposed || !groupsHost) return;
    const state = getState();
    groupsHost.innerHTML = '';

    const filteredBranches = state.branches.filter(branch => {
      // 只显示我的分支：本地与远程分支都按判定结果过滤（远程分支名形如 origin/xxx）
      if (state.showOnlyMyBranches && !state.myBranches.has(branch.name)) {
        return false;
      }
      return matchesSearch(branch.name, state.branchFilter);
    });
    const filteredTags = (state.tags ?? []).filter(tag => matchesSearch(tag.name, state.branchFilter));
    const visibleBranches = filteredBranches.slice(0, branchRenderLimit);
    const visibleTags = filteredTags.slice(0, Math.max(0, branchRenderLimit - visibleBranches.length));
    const hiddenCount = filteredBranches.length + filteredTags.length - visibleBranches.length - visibleTags.length;
    const countEl = container.querySelector<HTMLElement>('[data-branch-count]');
    if (countEl) {
      const query = state.branchFilter.trim();
      countEl.hidden = !query;
      countEl.textContent = query ? `${filteredBranches.length + filteredTags.length}/${state.branches.length + (state.tags?.length ?? 0)}` : '';
      countEl.title = query ? t('branch.searchPlaceholder') : '';
    }

    // 当前分支只在「本地」分组里出现一次（不再单列 HEAD 组），
    // 首次拿到数据时自动展开它所在的文件夹，避免当前分支藏在默认折叠的文件夹里
    if (!autoExpandedCurrent && state.branches.length > 0) {
      autoExpandedCurrent = true;
      const currentBranch = state.branches.find(b => b.isCurrent);
      const parts = currentBranch?.name.split('/') ?? [];
      if (parts.length > 1) expandedGroups.add(parts[0]!);
      // 远程的 origin 分组默认展开（远程分区本身仍默认折叠）
      for (const branch of state.branches) {
        if (branch.isRemote) expandedGroups.add(`remote:${remoteNameOf(branch)}`);
      }
    }

    // 分支加载失败：显式错误条 + 重试入口，不伪装成「没有分支」的空树
    if (state.branchesError) {
      const errorEl = html`
        <div class="gm-branch-error" role="alert">
          <span class="gm-branch-error-text">${t('branch.loadFailed')}</span>
          ${onRetryBranches
            ? html`<button type="button" class="gm-branch-error-retry" data-branch-retry>${t('workspace.retry')}</button>`
            : ''}
        </div>
      `;
      errorEl.querySelector('[data-branch-retry]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        onRetryBranches?.();
      });
      groupsHost.appendChild(errorEl);
    }

    const local = visibleBranches.filter(b => !b.isRemote);
    const remote = visibleBranches.filter(b => b.isRemote);

    // 本地分支 - 按文件夹分组
    if (local.length > 0) {
      const groups = groupBranches(local);
      const localGroup = createCollapsibleGroup(t('branch.groupLocal'), groups);
      groupsHost.appendChild(localGroup);
    }

    // 远程分支
    if (remote.length > 0) {
      groupsHost.appendChild(createRemoteSection(remote));
    }

    // 标签分组
    if (visibleTags.length > 0) {
      groupsHost.appendChild(createTagsSection(visibleTags));
    }
    if (hiddenCount > 0) {
      groupsHost.appendChild(html`
        <button type="button" class="gm-branch-more" data-branch-more>
          ${t('branch.loadMore', { n: hiddenCount })}
        </button>
      `);
    }

    // 搜索无结果：给出明确空态与清除入口（而不是空白树）
    if (
      state.branchFilter.trim()
      && filteredBranches.length === 0
      && filteredTags.length === 0
      && (state.branches.length > 0 || (state.tags?.length ?? 0) > 0)
    ) {
      groupsHost.appendChild(html`
        <div class="gm-branch-empty" role="status">
          <span class="gm-branch-empty-text">${t('search.noMatch')}</span>
          <button type="button" class="gm-branch-empty-clear" data-action="clear-branch-filter">${t('filter.clear')}</button>
        </div>
      `);
    }

    // 首次渲染后把当前分支滚入视野（只做一次，避免后续状态刷新抢走滚动位置）
    if (!scrolledToCurrent) {
      const currentItem = groupsHost.querySelector<HTMLElement>('.gm-branch-item-current');
      if (currentItem) {
        scrolledToCurrent = true;
        if (typeof currentItem.scrollIntoView === 'function') {
          currentItem.scrollIntoView({ block: 'nearest' });
        }
      }
    }
    renderedSignature = branchViewSignature();
  };

  /**
   * 展开全部可折叠分组：本地/远程 两个分组，
   * 以及"本地"分组内由 createCollapsibleGroup 渲染的文件夹分组
   * （文件夹 key 与 groupBranches 一致，取分支名第一段）
   * dispose 后调用为安全空操作
   */
  const expandAll = () => {
    if (disposed) return;
    expandedGroups.add(t('branch.groupLocal'));
    expandedGroups.add(t('branch.groupRemote'));
    expandedGroups.add(t('branch.groupTags'));
    for (const branch of getState().branches) {
      const parts = branch.name.split('/');
      if (parts.length > 1) {
        expandedGroups.add(parts[0]);
      }
      if (branch.isRemote) {
        const remoteName = remoteNameOf(branch);
        expandedGroups.add(`remote:${remoteName}`);
        const relative = relativeRemoteName(branch, remoteName);
        const relativeParts = relative.split('/');
        if (relativeParts.length > 1) {
          expandedGroups.add(`remote:${remoteName}/${relativeParts[0]!}`);
        }
      }
    }
    worktreesGroup?.expand();
    stashGroup?.expand();
    console.debug(JSON.stringify({
      prefix: '[branch-panel]',
      event: 'expand_all',
      groupCount: expandedGroups.size,
    }));
    renderList();
  };

  const dispose = () => {
    disposed = true;
    // 释放 Worktrees / Stashes 分组的状态订阅与 DOM
    worktreesGroup?.dispose();
    worktreesGroup = null;
    stashGroup?.dispose();
    stashGroup = null;
    // 释放 SDK UI Kit 搜索框 handle，避免节点/监听泄漏
    searchHandle?.dispose();
    searchHandle = null;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
  render();
  /**
   * 折叠全部分组（本地 / 远程 / 文件夹），对齐 IDEA Collapse All
   */
  const collapseAll = () => {
    if (disposed) return;
    expandedGroups.clear();
    worktreesGroup?.collapse();
    stashGroup?.collapse();
    console.debug(JSON.stringify({
      prefix: '[branch-panel]',
      event: 'collapse_all',
    }));
    renderList();
  };

  return {
    dispose,
    expandAll,
    collapseAll,
    refreshWorktrees: async () => {
      await worktreesGroup?.refresh();
      await stashGroup?.refresh();
    },
  };

  /**
   * 按文件夹名分组分支
   * @param branches 分支列表
   * @param nameOf 取用于分组的名字（本地用完整名；远程用去掉 origin/ 前缀的相对名）
   * @returns 根分支在前、文件夹分组在后的有序 Map（根分支 key 为完整分支名）
   */
  function groupBranches(
    branches: Branch[],
    nameOf: (branch: Branch) => string = (branch) => branch.name,
  ): Map<string, Branch[]> {
    const groups = new Map<string, Branch[]>();
    const rootBranches: Branch[] = [];

    for (const branch of branches) {
      const parts = nameOf(branch).split('/');
      if (parts.length > 1) {
        const folderName = parts[0];
        if (!groups.has(folderName)) {
          groups.set(folderName, []);
        }
        groups.get(folderName)!.push(branch);
      } else {
        rootBranches.push(branch);
      }
    }

    // 根分支放在最前面
    const result = new Map<string, Branch[]>();
    for (const branch of rootBranches) {
      const key = branch.name;
      result.set(key, [branch]);
    }

    // 文件夹分组
    for (const [folder, branchList] of groups) {
      result.set(folder, branchList);
    }

    return result;
  }

  /** 创建可折叠分组 */
  function createCollapsibleGroup(title: string, groups: Map<string, Branch[]>): HTMLElement {
    const isExpanded = expandedGroups.has(title);
    const total = [...groups.values()].reduce((sum, list) => sum + list.length, 0);

    const groupEl = html`
      <div class="gm-branch-group" role="none">
        <div data-group="${title}" class="gm-branch-group-header" role="treeitem" tabindex="0"
          aria-level="1" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${treeCaret(isExpanded)}${title}<span class="gm-branch-group-count">(${total})</span>
        </div>
      </div>
    `;

    if (isExpanded) {
      const childrenEl = html`<div class="gm-branch-children" role="group"></div>`;
      for (const [key, branches] of groups) {
        if (branches.length === 1 && key === branches[0].name) {
          // 单个分支
          childrenEl.appendChild(createBranchItem(branches[0], branches[0].name, 2));
        } else {
          // 文件夹分组
          const folderExpanded = expandedGroups.has(key);
          const folderEl = html`
            <div class="gm-branch-folder" role="none">
              <div data-group="${key}" class="gm-branch-folder-header" role="treeitem" tabindex="0"
                aria-level="2" aria-expanded="${folderExpanded ? 'true' : 'false'}">
                ${treeCaret(folderExpanded)}<span class="gm-group-icon" aria-hidden="true">${getIcon('folder')}</span>${key}
              </div>
            </div>
          `;

          if (folderExpanded) {
            const folderChildren = html`<div class="gm-branch-children" role="group"></div>`;
            for (const branch of branches) {
              const branchItem = createBranchItem(branch, branch.name, 3);
              branchItem.style.paddingLeft = '64px';
              folderChildren.appendChild(branchItem);
            }
            folderEl.appendChild(folderChildren);
          }

          childrenEl.appendChild(folderEl);
        }
      }
      groupEl.appendChild(childrenEl);
    }

    return groupEl;
  }

  /**
   * 取分支所属远程名：优先 branch.remote，其次分支名首段
   * @param branch 分支
   * @returns 远程名（origin 等）
   */
  function remoteNameOf(branch: Branch): string {
    return branch.remote || branch.name.split('/')[0] || 'origin';
  }

  /**
   * 取远程分支的相对名（去掉 origin/ 前缀）
   * @param branch 分支
   * @param remoteName 远程名
   * @returns 相对名；无前缀时原样返回
   */
  function relativeRemoteName(branch: Branch, remoteName: string): string {
    const prefix = `${remoteName}/`;
    return branch.name.startsWith(prefix) ? branch.name.slice(prefix.length) : branch.name;
  }

  /**
   * 创建标签分区：支持浏览、点击按标签过滤日志、右键检出/删除
   * @param tags 已过滤的标签列表
   * @returns 分区元素
   */
  function createTagsSection(tags: Array<{ name: string; commit: string }>): HTMLElement {
    const title = t('branch.groupTags');
    const isExpanded = expandedGroups.has(title);
    const section = html`
      <div class="gm-branch-group" role="none">
        <div data-group="${title}" class="gm-branch-group-header" role="treeitem" tabindex="0"
          aria-level="1" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${treeCaret(isExpanded)}${title}<span class="gm-branch-group-count">(${tags.length})</span>
        </div>
      </div>
    `;
    if (!isExpanded) return section;
    const children = html`<div class="gm-branch-children" role="group"></div>`;
    for (const tag of tags) {
      const item = html`
        <div class="gm-branch-item gm-branch-tag-item" data-tag="${tag.name}" data-tag-commit="${tag.commit}"
          role="treeitem" tabindex="0" aria-level="2" title="${tag.name} → ${tag.commit.slice(0, 7)}">
          <span class="gm-branch-item-icon" aria-hidden="true">${getIcon('tag')}</span>
          <span class="gm-branch-item-name">${tag.name}</span>
          <span class="gm-branch-tag-hash">${tag.commit.slice(0, 7)}</span>
        </div>
      `;
      item.style.paddingLeft = '48px';
      children.appendChild(item);
    }
    section.appendChild(children);
    return section;
  }

  /**
   * 创建远程分区：远程 → origin → 文件夹/分支
   * @param branches 远程分支
   * @returns 分区元素
   */
  function createRemoteSection(branches: Branch[]): HTMLElement {
    const title = t('branch.groupRemote');
    const isExpanded = expandedGroups.has(title);
    const section = html`
      <div class="gm-branch-group" role="none">
        <div data-group="${title}" class="gm-branch-group-header" role="treeitem" tabindex="0"
          aria-level="1" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${treeCaret(isExpanded)}${title}<span class="gm-branch-group-count">(${branches.length})</span>
        </div>
      </div>
    `;
    if (!isExpanded) return section;

    // 按远程名分组（origin、upstream…）
    const byRemote = new Map<string, Branch[]>();
    for (const branch of branches) {
      const remoteName = remoteNameOf(branch);
      const list = byRemote.get(remoteName);
      if (list) list.push(branch);
      else byRemote.set(remoteName, [branch]);
    }
    const remoteChildren = html`<div class="gm-branch-children" role="group"></div>`;
    for (const [remoteName, list] of byRemote) {
      remoteChildren.appendChild(createRemoteOrigin(remoteName, list));
    }
    section.appendChild(remoteChildren);
    return section;
  }

  /**
   * 创建单个远程（如 origin）分组，内部再按文件夹分层
   * @param remoteName 远程名
   * @param branches 该远程的分支
   * @returns 远程分组元素
   */
  function createRemoteOrigin(remoteName: string, branches: Branch[]): HTMLElement {
    const key = `remote:${remoteName}`;
    const isExpanded = expandedGroups.has(key);
    const group = html`
      <div class="gm-branch-group" role="none">
        <div data-group="${key}" class="gm-branch-remote-header" role="treeitem" tabindex="0"
          aria-level="2" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${treeCaret(isExpanded)}<span class="gm-group-icon" aria-hidden="true">${getIcon('remote')}</span>${remoteName}
        </div>
      </div>
    `;
    if (!isExpanded) return group;

    const relative = (branch: Branch): string => relativeRemoteName(branch, remoteName);
    const groups = groupBranches(branches, relative);

    const originChildren = html`<div class="gm-branch-children" role="group"></div>`;
    for (const [folder, items] of groups) {
      if (items.length === 1 && folder === items[0]!.name) {
        // 远程根分支：origin/main → 显示 main
        const branch = items[0]!;
        const item = createBranchItem(branch, relative(branch), 3);
        item.style.paddingLeft = '64px';
        originChildren.appendChild(item);
        continue;
      }

      // 远程文件夹：origin/feature/xxx
      const folderKey = `remote:${remoteName}/${folder}`;
      const folderExpanded = expandedGroups.has(folderKey);
      const folderEl = html`
        <div class="gm-branch-folder gm-branch-remote-folder" role="none">
          <div data-group="${folderKey}" class="gm-branch-folder-header gm-branch-remote-folder-header"
            role="treeitem" tabindex="0" aria-level="3" aria-expanded="${folderExpanded ? 'true' : 'false'}">
            ${treeCaret(folderExpanded)}<span class="gm-group-icon" aria-hidden="true">${getIcon('folder')}</span>${folder}
          </div>
        </div>
      `;
      if (folderExpanded) {
        const folderChildren = html`<div class="gm-branch-children" role="group"></div>`;
        for (const branch of items) {
          const item = createBranchItem(branch, relative(branch), 4);
          item.style.paddingLeft = '84px';
          folderChildren.appendChild(item);
        }
        folderEl.appendChild(folderChildren);
      }
      originChildren.appendChild(folderEl);
    }
    group.appendChild(originChildren);
    return group;
  }

  /**
   * 创建分支行
   * @param branch 分支数据
   * @param displayName 显示名（远程分支去掉 origin/ 前缀；默认完整分支名）
   * @returns 分支行元素
   */
  function createBranchItem(branch: Branch, displayName: string = branch.name, level = 2): HTMLElement {
    const state = getState();
    const isFavorite = state.favorites.has(branch.name);
    // 选中态：点击的分支（多选集合优先，其次单选分支；区别于 HEAD 当前分支）
    const isSelected = state.selectedBranches.has(branch.name)
      || (state.selectedBranches.size === 0 && state.selectedBranch?.name === branch.name);
    // 状态类：选中 > 当前分支；主题样式由 __styles__/branch-panel.css 承担
    const itemClass = isSelected
      ? 'gm-branch-item gm-branch-item-selected'
      : branch.isCurrent
        ? 'gm-branch-item gm-branch-item-current'
        : 'gm-branch-item';
    const nameClass = branch.isCurrent
      ? 'gm-branch-item-name gm-branch-item-name-current'
      : 'gm-branch-item-name';
    // 当前分支的图标位显示对勾（参考资源管理器/VS Code：当前项用 ✓ 代替分支图标）
    const itemIcon = branch.isCurrent ? 'currentBranch' : 'branchIcon';
    const iconClass = branch.isCurrent
      ? 'gm-branch-item-icon gm-branch-item-icon-current'
      : 'gm-branch-item-icon';

    const checkoutBtn = html`
      <button type="button" class="gm-branch-row-btn" data-branch-action="checkout"
        title="${t('branch.checkout')}" aria-label="${t('branch.checkout')}">${getIcon('checkout')}</button>
    `;
    const mergeBtn = html`
      <button type="button" class="gm-branch-row-btn" data-branch-action="merge"
        title="${t('branch.merge')}" aria-label="${t('branch.merge')}">${getIcon('merge')}</button>
    `;
    const menuBtn = html`
      <button type="button" class="gm-branch-row-btn" data-branch-action="menu"
        title="${t('branch.moreActions')}" aria-label="${t('branch.moreActions')}">${getIcon('more')}</button>
    `;
    const actionButtons = branch.isCurrent ? [menuBtn] : [checkoutBtn, mergeBtn, menuBtn];
    const worktreeHint = branch.worktreePath && branch.worktreePath !== directory
      ? t('branch.checkedOutInWorktree', { path: branch.worktreePath })
      : null;
    const branchTitle = worktreeHint ? `${branch.name} · ${worktreeHint}` : branch.name;
    if (worktreeHint) {
      checkoutBtn.title = worktreeHint;
      checkoutBtn.setAttribute('aria-label', worktreeHint);
    }
    return html`
      <div 
        class="${itemClass}"
        data-branch="${branch.name}"
        draggable="true"
        role="treeitem"
        tabindex="0"
        aria-level="${level}"
        aria-selected="${isSelected ? 'true' : 'false'}"
        ${branch.isCurrent ? raw('aria-current="true"') : ''}
        title="${branchTitle}"
      >
        <span class="${iconClass}" aria-hidden="true">${getIcon(itemIcon)}</span>
        <span class="${nameClass}">${displayName}</span>
        ${isFavorite ? raw(`<span class="gm-branch-item-star" title="${t('branch.unfavorite')}">${getIcon('favorite').value}</span>`) : ''}
        ${branch.hasUnpushed && branch.unpushedCount
          ? html`<span class="gm-branch-badge gm-branch-badge-ahead"><span class="gm-branch-badge-count">${branch.unpushedCount}</span><span class="gm-branch-badge-arrow" aria-hidden="true">${getIcon('arrowUp')}</span></span>`
          : ''}
        ${branch.hasUnpulled && branch.unpulledCount
          ? html`<span class="gm-branch-badge gm-branch-badge-behind"><span class="gm-branch-badge-count">${branch.unpulledCount}</span><span class="gm-branch-badge-arrow" aria-hidden="true">${getIcon('arrowDown')}</span></span>`
          : ''}
        <span class="gm-branch-row-actions">${actionButtons}</span>
      </div>
    `;
  }
}
