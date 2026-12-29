/**
 * Worktrees 分组（左栏分支树内）
 *
 * 对齐 IDEA/资源管理器的 worktree 管理：列出、创建、移除与清理。
 * 操作入口全部走右键菜单（分组头/行均可右键），头部只保留 caret + 标题 + 数量，
 * 避免在 220px 窄栏里塞图标按钮。
 */

import { html } from '../html';
import { matchesSearch } from '../search-match';
import { t } from '../i18n';
import { getState, subscribeFields, WORKTREES_REFRESH_EVENT } from '../state';
import type { ServiceClient } from '../service';
import type { HostClient } from '@openchamber/sdk';
import { getIcon } from '../icons';
import { treeCaret } from './tree-caret';
import { showDropdownMenu, type DropdownMenuItem } from './dropdown-menu';
import { showConfirmDialog, showPromptDialog } from './dialogs';
import { formatOperationError, showOperationError } from './errors';

/** worktree 信息（与 service 返回结构对齐） */
export interface WorktreeInfo {
  /** worktree 绝对路径 */
  path: string;
  /** 检出的提交哈希 */
  head: string;
  /** 分支引用或 null */
  branch: string | null;
  /** 是否裸仓库 */
  bare: boolean;
  /** 是否 detached HEAD */
  detached: boolean;
  /** 锁定原因 */
  locked: string | null;
  /** 是否主工作区 */
  isMain: boolean;
}

/** 分组句柄 */
export interface WorktreesGroupHandle {
  /** 重新加载列表 */
  refresh: () => Promise<void>;
  /** 展开分组 */
  expand: () => void;
  /** 折叠分组 */
  collapse: () => void;
  /** 释放资源 */
  dispose: () => void;
}

/** 分组实例序号：保证 aria-controls 指向的 list id 唯一（测试会同时创建多个实例） */
let groupSeq = 0;

/**
 * 取路径最后一段（Windows/Unix 通配；无分隔符时原样返回）
 * @param path 绝对路径
 * @returns 路径末段
 */
function lastPathSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : path;
}

/**
 * 工作树名称：目录名优先；无目录段时回退到分支名或原路径
 * @param worktree worktree 数据
 * @returns 名称
 */
function worktreeName(worktree: WorktreeInfo): string {
  const segment = lastPathSegment(worktree.path);
  if (segment) return segment;
  if (worktree.branch) return worktree.branch.replace('refs/heads/', '');
  return worktree.path;
}

/**
 * 绑定分支标签：普通分支显示分支名，detached 显示短哈希，无分支给出明确提示
 * @param worktree worktree 数据
 * @returns 分支展示文本
 */
function branchLabel(worktree: WorktreeInfo): string {
  if (worktree.detached) return t('worktree.detached', { hash: worktree.head.slice(0, 7) });
  if (worktree.branch) return worktree.branch.replace('refs/heads/', '');
  return t('worktree.noBranch');
}

/**
 * 创建 Worktrees 分组
 * @param container 挂载容器（分支树顶部）
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param host 宿主客户端（toast 提示）
 * @param onOpenWorktree 可选：打开某个 worktree 的本地更改（右键菜单与双击行触发）
 * @returns 分组句柄
 */
export function createWorktreesGroup(
  container: HTMLElement,
  service: ServiceClient,
  directory: string,
  host: HostClient,
  onOpenWorktree?: (worktree: WorktreeInfo) => void,
): WorktreesGroupHandle {
  let disposed = false;
  let expanded = true;
  let loadError = false;
  /** 最近一次加载失败的错误原文（供复制排查） */
  let lastLoadError = '';
  /** 首次加载是否已结束：结束前不显示空态，避免「没有 worktree」一闪而过 */
  let loaded = false;
  let items: WorktreeInfo[] = [];
  /** 用户手动折叠了绑定分支的工作树路径（默认全部展开） */
  const collapsedPaths = new Set<string>();
  /** 状态订阅取消函数（分支搜索框过滤工作树） */
  let unsubscribe: (() => void) | null = null;
  /** 单击折叠判定延迟：窗口内出现第二次点击（双击）时取消折叠，避免打开时误收起工作树 */
  const SINGLE_CLICK_TOGGLE_DELAY_MS = 280;
  /** 待执行的单击折叠定时器与目标路径 */
  let pendingToggleTimer: number | null = null;
  let pendingTogglePath: string | null = null;
  /** 上次实际渲染的可见内容指纹：列表内容未变化时不重建行，避免闪烁与焦点丢失 */
  let renderedSignature = '';

  const listId = `gm-worktree-list-${++groupSeq}`;

  container.innerHTML = '';
  const root = html`
    <div class="gm-worktree-group" data-worktrees role="none">
      <div
        data-worktree-header
        class="gm-branch-group-header gm-worktree-header"
        role="treeitem"
        tabindex="0"
        aria-level="1"
        aria-expanded="true"
        aria-controls="${listId}"
        title="${t('worktree.hint')}"
      >
        ${treeCaret(true)}<span class="gm-worktree-title">${t('worktree.title')}</span>
        <span data-worktree-count class="gm-branch-group-count"></span>
      </div>
      <div data-worktree-list id="${listId}" class="gm-worktree-list" role="group"></div>
    </div>
  `;
  container.appendChild(root);

  const header = root.querySelector<HTMLElement>('[data-worktree-header]')!;
  const listEl = root.querySelector<HTMLElement>('[data-worktree-list]')!;
  const countEl = root.querySelector<HTMLElement>('[data-worktree-count]')!;

  /** 同步折叠状态（caret 方向 / aria-expanded / 列表显隐） */
  const syncExpanded = (): void => {
    header.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    header.querySelector('.gm-tree-caret')?.classList.toggle('gm-tree-caret-open', expanded);
    listEl.hidden = !expanded;
  };

  /** 当前搜索词（分支搜索框同时过滤工作树） */
  const currentFilter = (): string => getState().branchFilter.trim().toLowerCase();

  /**
   * 判断工作树是否匹配当前搜索词（名称、绑定分支或路径）
   * @param worktree worktree 数据
   * @param filter 已小写化的搜索词
   * @returns 是否显示
   */
  const matches = (worktree: WorktreeInfo, filter: string): boolean => (
    !filter
    || matchesSearch(worktreeName(worktree), filter)
    || matchesSearch(branchLabel(worktree), filter)
    || matchesSearch(worktree.path, filter)
  );

  /** 渲染加载失败兜底：一行文字 + 刷新入口，避免无按钮可点 */
  const renderError = (): HTMLElement => {
    const row = html`
      <div class="gm-worktree-error" role="alert">
        <span>${t('worktree.loadFailed')}</span>
        <button type="button" class="gm-worktree-link" data-worktree-retry>${t('worktree.refresh')}</button>
      </div>
    `;
    row.querySelector('[data-worktree-retry]')?.addEventListener('click', () => { void load(); });
    return row;
  };

  /** 渲染空态兜底：一行文字 + 新建入口 */
  const renderEmpty = (): HTMLElement => {
    const row = html`
      <div class="gm-worktree-empty" role="status">
        <span>${t('worktree.empty')}</span>
        <button type="button" class="gm-worktree-link" data-worktree-add>${t('worktree.add')}</button>
      </div>
    `;
    row.querySelector('[data-worktree-add]')?.addEventListener('click', onAdd);
    return row;
  };

  /**
   * 同步单行绑定分支的展开/折叠视觉与 ARIA 状态
   * @param row 工作树行
   * @param rowExpanded 是否展开分支行
   */
  const applyRowExpanded = (row: HTMLElement, rowExpanded: boolean): void => {
    row.setAttribute('aria-expanded', rowExpanded ? 'true' : 'false');
    row.classList.toggle('gm-worktree-row-collapsed', !rowExpanded);
    row.querySelector('.gm-tree-caret')?.classList.toggle('gm-tree-caret-open', rowExpanded);
    const branchLine = row.querySelector<HTMLElement>('.gm-worktree-line-branch');
    if (branchLine) branchLine.hidden = !rowExpanded;
  };

  const cancelPendingToggle = (): void => {
    if (pendingToggleTimer !== null) {
      window.clearTimeout(pendingToggleTimer);
      pendingToggleTimer = null;
    }
    pendingTogglePath = null;
  };

  /** 切换某个工作树绑定分支的折叠状态，并同步当前已渲染的同路径行 */
  const togglePath = (path: string): void => {
    const nextExpanded = collapsedPaths.has(path);
    if (nextExpanded) collapsedPaths.delete(path);
    else collapsedPaths.add(path);
    for (const row of Array.from(listEl.querySelectorAll<HTMLElement>('[data-path]'))) {
      if (row.dataset.path === path) applyRowExpanded(row, nextExpanded);
    }
  };

  /** 延迟执行单击折叠：区分双击打开与单击折叠，避免双击时先折叠改变行高度 */
  const scheduleRowToggle = (path: string): void => {
    if (pendingToggleTimer !== null) {
      if (pendingTogglePath === path) {
        cancelPendingToggle();
        return;
      }
      const previousPath = pendingTogglePath;
      cancelPendingToggle();
      if (previousPath) togglePath(previousPath);
    }
    pendingTogglePath = path;
    pendingToggleTimer = window.setTimeout(() => {
      const targetPath = pendingTogglePath;
      pendingToggleTimer = null;
      pendingTogglePath = null;
      if (disposed || !targetPath) return;
      togglePath(targetPath);
    }, SINGLE_CLICK_TOGGLE_DELAY_MS);
  };

  /** 请求打开工作树本地更改：bare 仓库无工作区，给出可见原因反馈 */
  const requestOpenWorktree = (worktree: WorktreeInfo): void => {
    if (!onOpenWorktree || worktree.bare) {
      if (worktree.bare) {
        void host.toast({ kind: 'error', message: t('worktree.bareCannotOpen') }).catch(() => {});
      }
      return;
    }
    console.debug(JSON.stringify({ prefix: '[worktree]', event: 'open_local_changes', path: worktree.path }));
    onOpenWorktree(worktree);
  };

  /** 工作树可见内容指纹：内容一致时跳过整表重建 */
  const worktreeViewSignature = (visible: WorktreeInfo[]): string => JSON.stringify([
    loaded,
    loadError,
    items.length,
    visible.map(item => [
      item.path,
      item.head,
      item.branch,
      item.bare,
      item.detached,
      item.locked,
      item.isMain,
    ]),
  ]);

  /** 渲染列表行（受搜索词过滤） */
  const renderList = (): void => {
    const filter = currentFilter();
    const visible = items.filter(item => matches(item, filter));
    const signature = worktreeViewSignature(visible);
    if (signature === renderedSignature) return;
    renderedSignature = signature;
    countEl.textContent = loaded ? `(${visible.length})` : '';
    listEl.innerHTML = '';

    if (!loaded) return;
    if (loadError) {
      listEl.appendChild(renderError());
      return;
    }
    if (items.length === 0) {
      listEl.appendChild(renderEmpty());
      return;
    }
    if (visible.length === 0) {
      const noMatch = document.createElement('div');
      noMatch.className = 'gm-worktree-empty';
      noMatch.setAttribute('role', 'status');
      noMatch.textContent = t('search.noMatch');
      listEl.appendChild(noMatch);
      return;
    }

    for (const item of visible) {
      const rowExpanded = !collapsedPaths.has(item.path);
      // 提供打开入口时把双击提示/禁用原因写入 title，兼顾可访问性与可发现性
      const rowTitle = onOpenWorktree
        ? `${item.path}\n${item.bare ? t('worktree.bareCannotOpen') : t('worktree.openLocalChangesHint')}`
        : item.path;
      const row = html`
        <div class="gm-worktree-row${rowExpanded ? '' : ' gm-worktree-row-collapsed'}" data-path="${item.path}"
          role="treeitem" tabindex="0" aria-level="2" aria-expanded="${rowExpanded ? 'true' : 'false'}"
          title="${rowTitle}">
          ${treeCaret(rowExpanded)}
          <span class="gm-worktree-icon" aria-hidden="true">${getIcon('folder')}</span>
          <div class="gm-worktree-info">
            <div class="gm-worktree-line gm-worktree-line-name">
              <span class="gm-worktree-name">${worktreeName(item)}</span>
              ${item.isMain ? html`<span class="gm-worktree-tag-main">${t('worktree.main')}</span>` : ''}
              ${item.locked
                ? html`<span class="gm-worktree-tag-lock"><span class="gm-worktree-tag-lock-icon" aria-hidden="true">${getIcon('lock')}</span><span>${item.locked}</span></span>`
                : ''}
            </div>
            <div class="gm-worktree-line gm-worktree-line-branch">
              <span class="gm-worktree-branch-icon" aria-hidden="true">${getIcon('branchIcon')}</span>
              <span class="gm-worktree-branch">${branchLabel(item)}</span>
            </div>
          </div>
          <button type="button" class="gm-row-menu-btn gm-worktree-menu-btn" data-action="worktree-menu"
            title="${t('common.actions')}" aria-label="${t('common.actions')}" tabindex="-1">${getIcon('more')}</button>
        </div>
      `;
      applyRowExpanded(row, rowExpanded);
      row.addEventListener('click', (event) => {
        if ((event.target as HTMLElement).closest('[data-action="worktree-menu"]')) return;
        if (event.detail > 1) {
          cancelPendingToggle();
          return;
        }
        // 程序触发的 click（detail=0）与点击 caret 保持即时折叠；普通行点击延迟判定双击
        if (event.detail === 0 || (event.target as HTMLElement).closest('.gm-tree-caret')) {
          cancelPendingToggle();
          togglePath(item.path);
          return;
        }
        scheduleRowToggle(item.path);
      });
      row.querySelector('[data-action="worktree-menu"]')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const button = event.currentTarget as HTMLElement;
        const rect = button.getBoundingClientRect();
        const synthetic = {
          clientX: rect.left,
          clientY: rect.bottom || rect.top,
          preventDefault: () => {},
          stopPropagation: () => {},
        } as unknown as MouseEvent;
        openMenu(synthetic, button, item);
      });
      row.addEventListener('keydown', (event) => {
        if ((event.target as HTMLElement).closest('[data-action="worktree-menu"]')) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        cancelPendingToggle();
        togglePath(item.path);
      });
      if (onOpenWorktree) {
        // 双击行是打开本地更改的快捷入口；bare 行不触发打开，仅给出原因提示
        row.addEventListener('dblclick', (event) => {
          cancelPendingToggle();
          if ((event.target as HTMLElement).closest('[data-action="worktree-menu"], .gm-tree-caret')) return;
          requestOpenWorktree(item);
        });
      }
      listEl.appendChild(row);
    }
  };

  /**
   * 拉取 worktree 列表
   * @returns 是否成功
   */
  const load = async (): Promise<boolean> => {
    if (disposed) return false;
    try {
      const list = await service.listWorktrees(directory);
      if (disposed) return false;
      items = list;
      loadError = false;
      loaded = true;
      renderList();
      console.debug(JSON.stringify({ prefix: '[worktree]', event: 'list_loaded', count: list.length }));
      return true;
    } catch (e) {
      if (disposed) return false;
      items = [];
      loadError = true;
      lastLoadError = e instanceof Error ? e.message : String(e);
      loaded = true;
      renderList();
      console.error(JSON.stringify({ prefix: '[worktree]', event: 'list_error', error: lastLoadError }));
      return false;
    }
  };

  /** 右键「刷新」：重新拉取并提示结果 */
  const onRefresh = async (): Promise<void> => {
    const ok = await load();
    if (ok) {
      void host.toast({ kind: 'success', message: t('worktree.refreshed') }).catch(() => {});
    } else {
      void host.toast({
        kind: 'error',
        ...formatOperationError(lastLoadError, 'worktree.loadFailed'),
        dismiss: true,
      }).catch(() => {});
    }
  };

  /** 右键「清理失效项」 */
  const onPrune = async (): Promise<void> => {
    try {
      const before = items.length;
      await service.pruneWorktrees(directory);
      // 清理成功后列表刷新失败：保留错误态与重试入口，不误报「清理了 N 个」
      const ok = await load();
      if (!ok) {
        void host.toast({
          kind: 'error',
          ...formatOperationError(lastLoadError, 'worktree.loadFailed'),
          dismiss: true,
        }).catch(() => {});
        return;
      }
      const removed = before - items.length;
      void host.toast({
        kind: 'success',
        message: removed > 0
          ? t('worktree.pruneDone', { n: removed })
          : t('worktree.pruneNothing'),
      }).catch(() => {});
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ prefix: '[worktree]', event: 'prune_error', error: message }));
      const payload = formatOperationError(message, 'worktree.pruneFailed');
      void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
    }
  };

  /** 右键「新建 worktree」：弹多字段输入对话框（默认同级 <repo>-worktree 目录，可填起点分支/提交） */
  const onAdd = (): void => {
    const trimmed = directory.replace(/[\\/]+$/, '');
    const sepIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    const parent = sepIndex >= 0 ? trimmed.slice(0, sepIndex + 1) : '';
    const baseName = sepIndex >= 0 ? trimmed.slice(sepIndex + 1) : trimmed;
    const defaultPath = baseName ? `${parent}${baseName}-worktree` : '';
    showPromptDialog(
      t('worktree.add'),
      [
        { label: t('worktree.addPathPrompt'), value: defaultPath, placeholder: '/path/to/worktree' },
        { label: t('worktree.addBranchPrompt', { base: 'HEAD' }), placeholder: 'feature/xxx' },
        { label: t('worktree.addStartPrompt'), placeholder: t('worktree.addStartPlaceholder') },
      ],
      async ([path, branch, startPoint]) => {
        if (!path || !branch) return;
        try {
          await service.addWorktree(directory, path, branch, true, startPoint || undefined);
          await load();
          void host.toast({ kind: 'success', message: t('worktree.added', { path }) }).catch(() => {});
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(JSON.stringify({ prefix: '[worktree]', event: 'add_error', path, branch, error: message }));
          showConfirmDialog(formatOperationError(message, 'worktree.addFailed').message, () => {}, true);
        }
      },
    );
  };

  /**
   * 移除 worktree（含「有未提交改动 → 强制移除」二次确认）
   * @param worktree 目标工作树
   */
  const onRemove = (worktree: WorktreeInfo): void => {
    showConfirmDialog(t('worktree.removeConfirm', { path: worktree.path }), async () => {
      try {
        await service.removeWorktree(directory, worktree.path, false);
        await load();
        void host.toast({ kind: 'success', message: t('worktree.removed') }).catch(() => {});
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error(JSON.stringify({ prefix: '[worktree]', event: 'remove_error', path: worktree.path, error: message }));
        if (message.toLowerCase().includes('modified') || message.toLowerCase().includes('untracked')) {
          showConfirmDialog(t('worktree.forceConfirm', { path: worktree.path }), async () => {
            try {
              await service.removeWorktree(directory, worktree.path, true);
              await load();
              void host.toast({ kind: 'success', message: t('worktree.removed') }).catch(() => {});
            } catch (forceErr) {
              showOperationError(forceErr, 'worktree.removeFailed', '[worktree]', 'force_remove_error', host);
            }
          }, true);
        } else {
          showOperationError(e, 'worktree.removeFailed', '[worktree]', 'remove_error', host);
        }
      }
    }, true);
  };

  /**
   * 打开右键菜单
   * @param event 右键事件（用于阻止浏览器默认菜单）
   * @param anchor 菜单锚点（行或分组头）
   * @param target 触发右键的行对应工作树；分组头为 null（移除置灰）
   */
  const openMenu = (event: MouseEvent, anchor: HTMLElement, target: WorktreeInfo | null): void => {
    event.preventDefault();
    event.stopPropagation();
    const removable = target !== null && !target.isMain;
    const openable = target !== null && !target.bare;
    const menuItems: DropdownMenuItem[] = [
      ...(onOpenWorktree
        ? [{
            id: 'open',
            label: t('worktree.openLocalChanges'),
            disabled: !openable,
            title: target === null
              ? t('worktree.openSelectWorktree')
              : target.bare
                ? t('worktree.bareCannotOpen')
                : t('worktree.openLocalChangesHint'),
          }]
        : []),
      { id: 'add', label: t('worktree.add') },
      { id: 'refresh', label: t('worktree.refresh') },
      { id: 'prune', label: t('worktree.prune') },
      { id: 'sep', label: '', kind: 'separator' },
      { id: 'remove', label: t('worktree.remove'), disabled: !removable, danger: true },
    ];
    showDropdownMenu(anchor, menuItems, (id) => {
      if (id === 'open' && target && openable) {
        requestOpenWorktree(target);
      } else if (id === 'add') {
        onAdd();
      } else if (id === 'refresh') {
        void onRefresh();
      } else if (id === 'prune') {
        void onPrune();
      } else if (id === 'remove' && target && removable) {
        onRemove(target);
      }
    }, { point: { x: event.clientX, y: event.clientY } });
  };

  header.addEventListener('click', () => {
    expanded = !expanded;
    syncExpanded();
  });
  header.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    expanded = !expanded;
    syncExpanded();
  });

  root.addEventListener('contextmenu', (event) => {
    if (disposed) return;
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-path]');
    const worktree = row ? items.find(item => item.path === row.dataset.path) ?? null : null;
    openMenu(event, row ?? header, worktree);
  });

  // 搜索框同时过滤工作树：分支面板的 branchFilter 变化时局部重绘
  unsubscribe = subscribeFields(['branchFilter'], () => {
    if (!disposed) renderList();
  });
  const onWorktreesRefresh = (): void => {
    if (!disposed) void load();
  };
  window.addEventListener(WORKTREES_REFRESH_EVENT, onWorktreesRefresh);

  syncExpanded();
  renderList();
  void load();

  return {
    refresh: async () => { await load(); },
    expand: () => { expanded = true; syncExpanded(); },
    collapse: () => { expanded = false; syncExpanded(); },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelPendingToggle();
      window.removeEventListener(WORKTREES_REFRESH_EVENT, onWorktreesRefresh);
      unsubscribe?.();
      unsubscribe = null;
      container.innerHTML = '';
    },
  };
}
