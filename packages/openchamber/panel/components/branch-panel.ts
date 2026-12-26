/**
 * 分支面板组件
 * 交互参考 IntelliJ 分支面板
 * 支持树状分组结构
 */

import { html, raw } from '../html';
import { getState, setState, subscribeFields, Branch } from '../state';
import { ServiceClient } from '../service';
import { getIcon } from '../icons';
import { t } from '../i18n';
import type { HostClient } from '@openchamber/sdk';
import { showContextMenu } from './context-menu';
import { createWorktreesGroup, type WorktreesGroupHandle, type WorktreeInfo } from './worktrees-group';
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
): { dispose: () => void; expandAll: () => void; collapseAll: () => void } {
  let disposed = false;
  let listContainer: HTMLElement | null = null;
  /** 分支分组容器（Worktrees 分组是它的兄弟节点，分支刷新不会清掉工作树） */
  let groupsHost: HTMLElement | null = null;
  /** Worktrees 分组句柄 */
  let worktreesGroup: WorktreesGroupHandle | null = null;
  const expandedGroups = new Set<string>([t('branch.groupLocal')]);
  /** 是否已按当前分支自动展开过文件夹（每个面板实例只做一次） */
  let autoExpandedCurrent = false;
  /** 是否已把当前分支滚入视野（每个面板实例只做一次） */
  let scrolledToCurrent = false;
  let unsubscribe: (() => void) | null = null;
  /** SDK UI Kit 搜索框 handle（分支搜索）：render 重建前与组件 dispose 时统一释放 */
  let searchHandle: SearchFieldHandle | null = null;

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

  /** 清空分支搜索框并刷新列表（空态「清除搜索」按钮复用） */
  const clearBranchFilter = (): void => {
    setState(s => { s.branchFilter = ''; });
    const input = container.querySelector<HTMLInputElement>('.gm-branch-search input');
    if (input) {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    renderList();
  };

  const render = () => {
    if (disposed) return;
    container.innerHTML = '';

    // 搜索框（SDK UI Kit mountSearchField）
    const searchContainer = html`
      <div class="gm-branch-search">
        <div data-branch-search class="gm-branch-search-slot"></div>
      </div>
    `;

    searchHandle?.dispose();
    searchHandle = mountSearchField(searchContainer.querySelector<HTMLElement>('[data-branch-search]')!, {
      value: getState().branchFilter,
      placeholder: t('branch.searchPlaceholder'),
      onChange: (value) => {
        setState(s => { s.branchFilter = value; });
        // 订阅回调会触发 renderList，此处无需重复调用
      },
    });
    container.appendChild(searchContainer);

    // 分支列表：Worktrees 分组固定在顶部，分支分组在其下方独立重绘
    listContainer = html`
      <div class="gm-branch-list"></div>
    `;
    const worktreesHost = html`
      <div data-worktrees-host></div>
    `;
    groupsHost = html`
      <div data-branch-groups role="tree" aria-label="${t('branch.groupLocal')} / ${t('branch.groupRemote')}"></div>
    `;
    listContainer.append(worktreesHost, groupsHost);
    worktreesGroup = createWorktreesGroup(worktreesHost, service, directory, host, onOpenWorktree);

    /** 打开分支右键菜单（供鼠标右键、行内 ⋯ 按钮与键盘菜单键共用） */
    const openBranchMenu = (branch: Branch, x: number, y: number): void => {
      const synthetic = { clientX: x, clientY: y, preventDefault: () => {} } as MouseEvent;
      showContextMenu(synthetic, branch, service, directory);
    };

    /** 激活分支（点击与键盘 Enter/Space 共用） */
    const activateBranch = (branch: Branch, multi: boolean): void => {
      // 对齐 IDEA 分支树多选：Cmd/Ctrl 点击累加选中，普通点击单选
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
        renderList();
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
      renderList();
    };

    /** 切换分组/文件夹折叠状态 */
    const toggleGroup = (groupKey: string): void => {
      console.debug(JSON.stringify({
        prefix: '[branch-panel]',
        event: 'group_click',
        groupName: groupKey,
      }));
      if (expandedGroups.has(groupKey)) expandedGroups.delete(groupKey);
      else expandedGroups.add(groupKey);
      renderList();
    };

    listContainer.addEventListener('click', (e) => {
      // Worktrees 分组自己处理点击（折叠/右键），不能落入下方的空白清除逻辑
      if ((e.target as HTMLElement).closest('[data-worktrees]')) return;

      // 搜索空态里的「清除搜索」按钮
      if ((e.target as HTMLElement).closest('[data-action="clear-branch-filter"]')) {
        e.stopPropagation();
        clearBranchFilter();
        return;
      }

      // 行内 ⋯ 菜单按钮：打开该分支的右键菜单，不触发选中/过滤
      const menuBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-action="branch-menu"]');
      if (menuBtn) {
        e.stopPropagation();
        const owner = menuBtn.closest<HTMLElement>('[data-branch]');
        const branchName = owner?.getAttribute('data-branch');
        const branch = branchName
          ? getState().branches.find(b => b.name === branchName) ?? null
          : null;
        if (branch) {
          const rect = menuBtn.getBoundingClientRect();
          openBranchMenu(branch, rect.left, rect.bottom || rect.top);
        }
        return;
      }

      // 先处理分支选择（分支项可能嵌套在分组结构内，需优先匹配）
      const branch = findBranchFromEvent(e);
      if (branch) {
        activateBranch(branch, e.metaKey || e.ctrlKey);
        return;
      }

      // 再处理分组折叠/展开
      const groupEl = findGroupFromEvent(e);
      if (groupEl) {
        toggleGroup(groupEl);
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

    /**
     * 键盘导航（WAI-ARIA Tree 简化实现）：
     * ↑/↓/Home/End 移动、←/→ 折叠展开、Enter/Space 激活、Shift+F10/ContextMenu 打开菜单
     */
    const focusables = (): HTMLElement[] => Array.from(
      groupsHost?.querySelectorAll<HTMLElement>('[data-branch], [data-group]') ?? [],
    );
    const focusRow = (el: HTMLElement | null): void => {
      if (!el) return;
      for (const item of focusables()) item.setAttribute('tabindex', item === el ? '0' : '-1');
      el.focus({ preventScroll: false });
    };
    listContainer.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).closest('[data-worktrees]')) return;
      const target = (e.target as HTMLElement).closest<HTMLElement>('[data-branch], [data-group]');
      if (!target) return;
      const key = e.key;
      const rows = focusables();
      const index = rows.indexOf(target);
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
        if (rows.length === 0) return;
        e.preventDefault();
        let next = index;
        if (key === 'Home') next = 0;
        else if (key === 'End') next = rows.length - 1;
        else if (key === 'ArrowDown') next = index < 0 ? 0 : Math.min(rows.length - 1, index + 1);
        else next = index <= 0 ? 0 : index - 1;
        focusRow(rows[next] ?? null);
        return;
      }
      const groupKey = target.getAttribute('data-group');
      if (groupKey) {
        const expanded = expandedGroups.has(groupKey);
        if (key === 'Enter' || key === ' ') {
          e.preventDefault();
          toggleGroup(groupKey);
        } else if (key === 'ArrowRight' && !expanded) {
          e.preventDefault();
          toggleGroup(groupKey);
        } else if (key === 'ArrowLeft' && expanded) {
          e.preventDefault();
          toggleGroup(groupKey);
        }
        return;
      }
      const branchName = target.getAttribute('data-branch');
      if (!branchName) return;
      const branch = getState().branches.find(b => b.name === branchName) ?? null;
      if (!branch) return;
      if (key === 'Enter' || key === ' ') {
        e.preventDefault();
        activateBranch(branch, e.metaKey || e.ctrlKey);
      } else if (key === 'ContextMenu' || (e.shiftKey && key === 'F10')) {
        e.preventDefault();
        const rect = target.getBoundingClientRect();
        openBranchMenu(branch, rect.left + 12, rect.bottom || rect.top);
      }
    });

    listContainer.addEventListener('contextmenu', (e) => {
      // Worktrees 分组自己处理右键菜单
      if ((e.target as HTMLElement).closest('[data-worktrees]')) return;
      const branch = findBranchFromEvent(e);
      if (branch) {
        e.preventDefault();
        showContextMenu(e, branch, service, directory);
      }
    });

    container.appendChild(listContainer);
    renderList();

    // 订阅状态字段，变化时局部更新分支列表
    if (unsubscribe) unsubscribe();
    unsubscribe = subscribeFields(
      ['branches', 'branchFilter', 'favorites', 'selectedBranch', 'showOnlyMyBranches', 'myBranches'],
      () => {
        if (!disposed) renderList();
      }
    );
  };

  const renderList = () => {
    if (disposed || !groupsHost) return;
    const state = getState();
    // 记住当前焦点所在行：重绘后恢复焦点，避免键盘操作时焦点掉回 body
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const hadFocusInGroups = Boolean(activeEl && groupsHost.contains(activeEl));
    const focusedBranchName = hadFocusInGroups ? activeEl?.getAttribute('data-branch') ?? null : null;
    const focusedGroupKey = hadFocusInGroups ? activeEl?.getAttribute('data-group') ?? null : null;
    groupsHost.innerHTML = '';

    const filteredBranches = state.branches.filter(branch => {
      // 只显示我的分支：本地与远程分支都按判定结果过滤（远程分支名形如 origin/xxx）
      if (state.showOnlyMyBranches && !state.myBranches.has(branch.name)) {
        return false;
      }
      if (!state.branchFilter) return true;
      return branch.name.toLowerCase().includes(state.branchFilter.toLowerCase());
    });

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

    const local = filteredBranches.filter(b => !b.isRemote);
    const remote = filteredBranches.filter(b => b.isRemote);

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

    // 搜索/过滤无结果：给出明确空态与清除入口（而不是一片空白）
    if (filteredBranches.length === 0 && state.branches.length > 0) {
      groupsHost.appendChild(html`
        <div class="gm-branch-empty" role="status">
          <span class="gm-branch-empty-text">${t('search.noMatch')}</span>
          <button type="button" class="gm-branch-empty-clear" data-action="clear-branch-filter">${t('filter.clear')}</button>
        </div>
      `);
    }

    // 恢复焦点或设置唯一 Tab 停靠点（roving tabindex）
    const allRows = Array.from(groupsHost.querySelectorAll<HTMLElement>('[data-branch], [data-group]'));
    let focusTarget: HTMLElement | null = null;
    if (focusedBranchName) {
      focusTarget = allRows.find(el => el.getAttribute('data-branch') === focusedBranchName) ?? null;
    } else if (focusedGroupKey) {
      focusTarget = allRows.find(el => el.getAttribute('data-group') === focusedGroupKey) ?? null;
    }
    if (!focusTarget) {
      focusTarget = allRows.find(el => el.classList.contains('gm-branch-item-selected'))
        ?? allRows.find(el => el.classList.contains('gm-branch-item-current'))
        ?? allRows[0]
        ?? null;
    }
    for (const row of allRows) {
      row.setAttribute('tabindex', row === focusTarget ? '0' : '-1');
    }
    if (hadFocusInGroups && focusTarget) {
      focusTarget.focus({ preventScroll: true });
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
    console.debug(JSON.stringify({
      prefix: '[branch-panel]',
      event: 'expand_all',
      groupCount: expandedGroups.size,
    }));
    renderList();
  };

  const dispose = () => {
    disposed = true;
    // 释放 Worktrees 分组的状态订阅与 DOM
    worktreesGroup?.dispose();
    worktreesGroup = null;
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
    console.debug(JSON.stringify({
      prefix: '[branch-panel]',
      event: 'collapse_all',
    }));
    renderList();
  };

  return { dispose, expandAll, collapseAll };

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
      <div class="gm-branch-group">
        <div data-group="${title}" class="gm-branch-group-header" role="treeitem" aria-level="1"
          tabindex="-1" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${treeCaret(isExpanded)}${title}<span class="gm-branch-group-count">(${total})</span>
        </div>
      </div>
    `;

    if (isExpanded) {
      for (const [key, branches] of groups) {
        if (branches.length === 1 && key === branches[0].name) {
          // 单个分支
          groupEl.appendChild(createBranchItem(branches[0], branches[0].name, 2));
        } else {
          // 文件夹分组
          const folderExpanded = expandedGroups.has(key);
          const folderEl = html`
            <div class="gm-branch-folder">
              <div data-group="${key}" class="gm-branch-folder-header" role="treeitem" aria-level="2"
                tabindex="-1" aria-expanded="${folderExpanded ? 'true' : 'false'}">
                ${treeCaret(folderExpanded)}<span class="gm-group-icon">${getIcon('folder')}</span>${key}
              </div>
            </div>
          `;

          if (folderExpanded) {
            for (const branch of branches) {
              const branchItem = createBranchItem(branch, branch.name, 3);
              branchItem.style.paddingLeft = '64px';
              folderEl.appendChild(branchItem);
            }
          }

          groupEl.appendChild(folderEl);
        }
      }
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
   * 创建远程分区：远程 → origin → 文件夹/分支
   * @param branches 远程分支
   * @returns 分区元素
   */
  function createRemoteSection(branches: Branch[]): HTMLElement {
    const title = t('branch.groupRemote');
    const isExpanded = expandedGroups.has(title);
    const section = html`
      <div class="gm-branch-group">
        <div data-group="${title}" class="gm-branch-group-header" role="treeitem" aria-level="1"
          tabindex="-1" aria-expanded="${isExpanded ? 'true' : 'false'}">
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
    for (const [remoteName, list] of byRemote) {
      section.appendChild(createRemoteOrigin(remoteName, list));
    }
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
      <div class="gm-branch-group">
        <div data-group="${key}" class="gm-branch-remote-header" role="treeitem" aria-level="2"
          tabindex="-1" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${treeCaret(isExpanded)}<span class="gm-group-icon">${getIcon('remote')}</span>${remoteName}
        </div>
      </div>
    `;
    if (!isExpanded) return group;

    const relative = (branch: Branch): string => relativeRemoteName(branch, remoteName);
    const groups = groupBranches(branches, relative);

    for (const [folder, items] of groups) {
      if (items.length === 1 && folder === items[0]!.name) {
        // 远程根分支：origin/main → 显示 main
        const branch = items[0]!;
        const item = createBranchItem(branch, relative(branch), 3);
        item.style.paddingLeft = '64px';
        group.appendChild(item);
        continue;
      }

      // 远程文件夹：origin/feature/xxx
      const folderKey = `remote:${remoteName}/${folder}`;
      const folderExpanded = expandedGroups.has(folderKey);
      const folderEl = html`
        <div class="gm-branch-folder gm-branch-remote-folder">
          <div data-group="${folderKey}" class="gm-branch-folder-header gm-branch-remote-folder-header"
            role="treeitem" aria-level="3" tabindex="-1" aria-expanded="${folderExpanded ? 'true' : 'false'}">
            ${treeCaret(folderExpanded)}<span class="gm-group-icon">${getIcon('folder')}</span>${folder}
          </div>
        </div>
      `;
      if (folderExpanded) {
        for (const branch of items) {
          const item = createBranchItem(branch, relative(branch), 4);
          item.style.paddingLeft = '84px';
          folderEl.appendChild(item);
        }
      }
      group.appendChild(folderEl);
    }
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

    return html`
      <div 
        class="${itemClass}"
        data-branch="${branch.name}"
        title="${branch.name}"
        role="treeitem"
        aria-level="${level}"
        aria-selected="${isSelected ? 'true' : 'false'}"
        aria-current="${branch.isCurrent ? 'true' : 'false'}"
        tabindex="-1"
      >
        <span class="${iconClass}">${getIcon(itemIcon)}</span>
        <span class="${nameClass}">${displayName}</span>
        ${isFavorite ? raw(`<span class="gm-branch-item-star" title="${t('branch.unfavorite')}">${getIcon('favorite').value}</span>`) : ''}
        ${branch.hasUnpushed && branch.unpushedCount
          ? html`<span class="gm-branch-badge gm-branch-badge-ahead"><span class="gm-branch-badge-count">${branch.unpushedCount}</span><span class="gm-branch-badge-arrow" aria-hidden="true">↑</span></span>`
          : ''}
        ${branch.hasUnpulled && branch.unpulledCount
          ? html`<span class="gm-branch-badge gm-branch-badge-behind"><span class="gm-branch-badge-count">${branch.unpulledCount}</span><span class="gm-branch-badge-arrow" aria-hidden="true">↓</span></span>`
          : ''}
        <button type="button" class="gm-row-menu-btn" data-action="branch-menu"
          title="${t('common.actions')}" aria-label="${t('common.actions')}" tabindex="-1">${getIcon('more')}</button>
      </div>
    `;
  }
}
