/**
 * 主入口底部页签单元测试（SDK UI Kit mountTabs 接线）
 * 覆盖：底部页签渲染 Git/控制台两项、点击切换 activeId、
 * 点击 Git 收起底部面板、底部面板随页签显隐、底栏高度拖动与复位。
 *
 * 说明：main.ts 在模块加载即注册宿主回调并首次渲染，测试通过 mock 宿主/服务
 * 与重型子组件，仅验证底部页签（Kit mountTabs）这一条链路，不触碰业务数据。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showOperationError } from '../components/errors';

/** 捕获的项目切换条参数（仅测试手动切换相关状态） */
type CapturedProjectOptions = {
  getSessionDirectory: () => string | null;
  getActiveDirectory: () => string;
  getActiveName: () => string | null;
  onSelect: (choice: { directory: string; name: string }) => void;
  onReturnToSession: () => void;
};

/** 捕获的宿主回调句柄（vi.mock 工厂在提升阶段执行，用 vi.hoisted 保存） */
const {
  hostHooks,
  toastMock,
  serviceMock,
  workspaceRefreshMock,
  projectOptions,
  showProjectMenuMock,
  branchPanelArgs,
  workspaceOptions,
  sidebarHandlers,
  commandPaletteMock,
  pushDialogMock,
  fetchDialogMock,
  shortcutsDialogMock,
  workspaceFocusFilterMock,
  refreshCommitsMock,
  storageGetMock,
  storageSetMock,
} = vi.hoisted(() => {
  const hostHooks: {
    onReady: ((ctx: unknown) => void) | null;
    onDirectory: ((dir: string) => void) | null;
  } = { onReady: null, onDirectory: null };
  const toastMock = vi.fn().mockResolvedValue(undefined);
  // service mock：覆盖 render/loadData 链路上会调用的方法
  const serviceMock = {
    isGitRepository: vi.fn().mockResolvedValue(true),
    getBranches: vi.fn().mockResolvedValue([]),
    getLegacyFavorites: vi.fn().mockResolvedValue([]),
    getLog: vi.fn().mockResolvedValue([]),
    getCommitDetail: vi.fn().mockResolvedValue(null),
    getCommitDiffs: vi.fn().mockResolvedValue([]),
    getMyBranches: vi.fn().mockResolvedValue([]),
    fetch: vi.fn().mockResolvedValue(undefined),
    debugLog: vi.fn().mockResolvedValue(undefined),
    stageAll: vi.fn().mockResolvedValue(undefined),
    unstageAll: vi.fn().mockResolvedValue(undefined),
    listStashes: vi.fn().mockResolvedValue([]),
    popStash: vi.fn().mockResolvedValue(undefined),
  };
  const workspaceRefreshMock = vi.fn().mockResolvedValue(null);
  const projectOptions: { current: CapturedProjectOptions | null } = { current: null };
  const showProjectMenuMock = vi.fn();
  const branchPanelArgs: { current: unknown[] | null } = { current: null };
  const workspaceOptions: {
    current: { allowHostFiles?: boolean; onCleanChange?: (clean: boolean) => void } | null;
  } = { current: null };
  const sidebarHandlers: {
    current: { onToggleBranchPanel?: () => void; onRefresh?: () => void } | null;
  } = { current: null };
  const commandPaletteMock = vi.fn();
  const pushDialogMock = vi.fn();
  const fetchDialogMock = vi.fn();
  const shortcutsDialogMock = vi.fn();
  const workspaceFocusFilterMock = vi.fn();
  const storageGetMock = vi.fn().mockResolvedValue(undefined);
  const storageSetMock = vi.fn().mockResolvedValue(undefined);
  const refreshCommitsMock = vi.fn().mockResolvedValue(undefined);
  return {
    hostHooks,
    toastMock,
    serviceMock,
    workspaceRefreshMock,
    projectOptions,
    showProjectMenuMock,
    branchPanelArgs,
    workspaceOptions,
    sidebarHandlers,
    commandPaletteMock,
    pushDialogMock,
    fetchDialogMock,
    shortcutsDialogMock,
    workspaceFocusFilterMock,
    refreshCommitsMock,
    storageGetMock,
    storageSetMock,
  };
});

// 宿主模块打桩：捕获 onReady/onDirectory 注册，供测试驱动
vi.mock('../host', () => ({
  host: {
    onReady: (cb: (ctx: unknown) => void) => { hostHooks.onReady = cb; },
    onDirectory: (cb: (dir: string) => void) => { hostHooks.onDirectory = cb; },
    toast: toastMock,
    storage: {
      get: storageGetMock,
      set: storageSetMock,
      delete: vi.fn().mockResolvedValue(undefined),
      keys: vi.fn().mockResolvedValue([]),
    },
  },
}));

// service 模块打桩：返回预置 serviceMock
vi.mock('../service', () => ({
  createServiceClient: () => serviceMock,
}));

// 重型子组件打桩：只保留 dispose 句柄，避免真实渲染分支/提交/详情面板
vi.mock('../components', () => ({
  createBranchPanel: (...args: unknown[]) => {
    branchPanelArgs.current = args;
    // 放一个与真实 Kit 搜索框同名的输入框，供焦点管理用例断言（打开抽屉后焦点应落在搜索框）
    const host = args[0];
    if (host instanceof HTMLElement && !host.querySelector('.gm-branch-search-slot')) {
      const slot = document.createElement('div');
      slot.className = 'gm-branch-search-slot';
      const input = document.createElement('input');
      input.className = 'oc-sdk-input';
      slot.appendChild(input);
      host.appendChild(slot);
    }
    return { dispose: vi.fn(), expandAll: vi.fn(), collapseAll: vi.fn() };
  },
  createCommitListPanel: () => ({ dispose: vi.fn() }),
  createFileDiffPanel: () => ({ dispose: vi.fn() }),
  createCommitDetailPanel: () => ({ dispose: vi.fn() }),
  createConsolePanel: () => ({ dispose: vi.fn() }),
  createSidebar: (_container: unknown, handlers: { onToggleBranchPanel?: () => void }) => {
    sidebarHandlers.current = handlers;
    return { dispose: vi.fn() };
  },
  createViewNav: () => ({ dispose: vi.fn() }),
  createWorkspaceView: (
    _center: unknown,
    _preview: unknown,
    options: { allowHostFiles?: boolean; onCleanChange?: (clean: boolean) => void },
  ) => {
    workspaceOptions.current = options;
    return {
      dispose: vi.fn(),
      setActive: vi.fn(),
      refreshNow: workspaceRefreshMock,
      focusFilter: workspaceFocusFilterMock,
    };
  },
  createProjectSwitcher: (_container: unknown, options: CapturedProjectOptions) => {
    projectOptions.current = options;
    return { dispose: vi.fn(), update: vi.fn() };
  },
  showProjectMenu: showProjectMenuMock,
  hideProjectMenu: vi.fn(),
  // main 用它判断宿主 files 是否可用；目录比较逻辑与组件保持一致即可
  sameDirectory: (left: string | null | undefined, right: string | null | undefined): boolean => {
    if (!left || !right) return false;
    const normalize = (value: string): string => value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return normalize(left) === normalize(right);
  },
  hideContextMenu: vi.fn(),
  hideWorkspaceContextMenu: vi.fn(),
  showCompareBranchesView: vi.fn(),
}));

// 对话框/菜单等直接打桩，避免真实 DOM 与服务调用
vi.mock('../components/dialogs', () => ({
  showCreateBranchDialog: vi.fn(),
  showConfirmDialog: vi.fn(),
  showAlertDialog: vi.fn(),
  closeAllDialogs: vi.fn(),
  showShortcutsDialog: shortcutsDialogMock,
}));
vi.mock('../components/command-palette', () => ({ showCommandPalette: commandPaletteMock }));
vi.mock('../components/remote-dialogs', () => ({
  showPushDialog: pushDialogMock,
  showFetchDialog: fetchDialogMock,
}));
vi.mock('../components/settings-menu', () => ({ showSettingsMenu: vi.fn() }));
vi.mock('../components/errors', () => ({
  showOperationError: vi.fn(),
  formatOperationError: vi.fn(() => ({ message: '', copy: { text: '' } })),
}));
vi.mock('../components/batch-delete', () => ({ deleteBranches: vi.fn(), resolveDeleteTargets: vi.fn() }));
vi.mock('../components/commit-list', () => ({ filterCommits: vi.fn(), refreshCommits: refreshCommitsMock }));

/** 等待 main.ts 异步 render 完成（loadData → render 链路） */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('main 底部页签（Kit mountTabs）', () => {
  let root: HTMLDivElement;

  beforeEach(async () => {
    vi.clearAllMocks();
    storageGetMock.mockReset();
    storageGetMock.mockResolvedValue(undefined);
    storageSetMock.mockReset();
    storageSetMock.mockResolvedValue(undefined);
    refreshCommitsMock.mockReset();
    refreshCommitsMock.mockResolvedValue(undefined);
    projectOptions.current = null;
    branchPanelArgs.current = null;
    workspaceOptions.current = null;
    sidebarHandlers.current = null;
    // 每次用例重建 #root 并重置模块注册表，让 main 模块重新执行 init()、
    // 重置其模块级目录/页签状态，保证用例间相互独立
    document.body.innerHTML = '<div id="root"></div>';
    root = document.getElementById('root') as HTMLDivElement;
    vi.resetModules();
    // 动态 import 触发 init()，随后驱动目录事件进入 render
    await import('../main');
    await flush();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  /** 取底部页签栏（Kit mountTabs 容器） */
  const tabsEl = () => root.querySelector('.oc-sdk-tabs') as HTMLElement;
  /** 取全部页签按钮（Kit .oc-sdk-tab） */
  const tabButtons = () => [...root.querySelectorAll<HTMLButtonElement>('.oc-sdk-tab')];
  /** 取指定 id 的页签按钮 */
  const tabById = (id: string) =>
    tabButtons().find((b) => b.dataset.id === id) as HTMLButtonElement;
  /** 取底部面板容器 */
  const bottomPanel = () => root.querySelector('[data-bottom-panel]') as HTMLElement;

  it('应渲染 Git/控制台两个 Kit 页签，初始激活 Git', async () => {
    // 驱动目录事件进入 render（目录从 null → /repo）
    hostHooks.onDirectory?.('/repo');
    await flush();

    expect(tabsEl()).toBeTruthy();
    const tabs = tabButtons();
    expect(tabs.map((b) => b.dataset.id)).toEqual(['git', 'console']);
    expect(tabs.map((b) => b.textContent)).toEqual(['Git', '控制台']);
    // 初始 Git 激活
    expect(tabById('git').getAttribute('aria-selected')).toBe('true');
    expect(tabById('console').getAttribute('aria-selected')).toBe('false');
  });

  it('顶部状态栏不常驻仓库路径，避免窄侧栏换行挤压内容', async () => {
    hostHooks.onDirectory?.('/repo/.agents/worktrees/dsh-2ff02ad8-eead');
    await flush();

    expect(root.querySelector('.gm-status-repo')).toBeNull();
    expect(root.querySelector('[data-role="status-repo"]')).toBeNull();
    const statusText = root.querySelector('.gm-status-bar')?.textContent ?? '';
    expect(statusText).not.toContain('/repo/.agents/worktrees/dsh-2ff02ad8-eead');
    // 完整目录仍在项目切换器上下文中可用（由触发按钮 title 悬停展示）
    expect(projectOptions.current?.getActiveDirectory()).toBe('/repo/.agents/worktrees/dsh-2ff02ad8-eead');
  });

  it('状态栏获取远程打开选项对话框且不触发自身操作锁拦截', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    toastMock.mockClear();
    refreshCommitsMock.mockClear();
    fetchDialogMock.mockClear();

    const fetchButton = root.querySelector('[data-action="status-fetch"]') as HTMLButtonElement;
    expect(fetchButton).toBeTruthy();
    fetchButton.click();

    expect(fetchDialogMock).toHaveBeenCalledTimes(1);
    const options = fetchDialogMock.mock.calls[0]?.[0] as {
      directory: string;
      onDone: () => Promise<void>;
    };
    expect(options.directory).toBe('/repo');
    await options.onDone();
    expect(refreshCommitsMock).toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalledWith(expect.objectContaining({
      message: '另一个 Git 操作正在进行，请稍候。',
    }));
  });

  it('打开面板后不自动后台 fetch，获取远程更新等待用户手动触发', async () => {
    const syncMock = vi.fn().mockResolvedValue({ lastFetchAt: null, branches: [] });
    serviceMock.fetch.mockClear();
    (serviceMock as unknown as { getBranchSyncStatuses?: unknown }).getBranchSyncStatuses = syncMock;
    try {
      hostHooks.onDirectory?.('/repo');
      await flush();
      // 旧实现会在面板打开 2.5 秒后静默执行一次后台 fetch
      await new Promise(r => setTimeout(r, 2700));
      expect(serviceMock.fetch).not.toHaveBeenCalled();
    } finally {
      delete (serviceMock as unknown as { getBranchSyncStatuses?: unknown }).getBranchSyncStatuses;
    }
  });

  it('首次加载检测到改动时落地本地更改视图', async () => {
    workspaceRefreshMock.mockResolvedValueOnce({
      currentBranch: 'main',
      hasCommits: true,
      upstream: null,
      remotes: [],
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [{ path: 'a.ts', status: 'modified' }],
      conflicted: [],
    });
    hostHooks.onDirectory?.('/repo');
    await flush();

    expect(root.querySelector('.gm-workspace-pane')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.gm-pane-commits')?.hasAttribute('hidden')).toBe(true);
    // 工作区视图给右侧差异预览分配更宽默认栏宽
    expect(root.querySelector('.gm-pane-detail')?.classList.contains('gm-pane-detail--workspace')).toBe(true);
  });

  it('首次加载干净工作区时落地所有提交视图', async () => {
    workspaceRefreshMock.mockResolvedValueOnce({
      currentBranch: 'main',
      hasCommits: true,
      upstream: null,
      remotes: [],
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      conflicted: [],
    });
    hostHooks.onDirectory?.('/repo');
    await flush();

    expect(root.querySelector('.gm-workspace-pane')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.gm-pane-commits')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.gm-pane-detail')?.classList.contains('gm-pane-detail--workspace')).toBe(false);
  });

  it('首次加载无工作区改动但存在进行中操作时落地本地更改并显示状态栏操作条', async () => {
    workspaceRefreshMock.mockResolvedValueOnce({
      currentBranch: 'main',
      hasCommits: true,
      upstream: null,
      remotes: [],
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      conflicted: [],
      operation: 'rebase',
      operationProgress: { operation: 'rebase', step: 2, total: 3, edit: false, remaining: null },
    });
    hostHooks.onDirectory?.('/repo');
    await flush();

    // 测试中 workspace 组件被打桩，手动写入状态以驱动状态栏订阅
    const state = await import('../state');
    state.setState(s => {
      s.workspace = {
        ...s.workspace,
        status: {
          currentBranch: 'main',
          hasCommits: true,
          upstream: null,
          remotes: [],
          ahead: 0,
          behind: 0,
          staged: [],
          unstaged: [],
          conflicted: [],
          operation: 'rebase',
          operationProgress: { operation: 'rebase', step: 2, total: 3, edit: false, remaining: null },
        },
      };
    });

    expect(root.querySelector('.gm-workspace-pane')?.hasAttribute('hidden')).toBe(false);
    const chip = root.querySelector('[data-role="status-op"]') as HTMLButtonElement;
    expect(chip).toBeTruthy();
    expect(chip.hidden).toBe(false);
    expect(chip.textContent).toContain('变基');
    expect(chip.textContent).toContain('第 2 / 3');
    expect(chip.title).toContain('解决列表中的冲突');
  });

  it('右侧检查器应渲染变更文件/提交详情页签并可切换', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();

    const detailTabs = [...root.querySelectorAll<HTMLButtonElement>('.gm-detail-tab')];
    expect(detailTabs.map((btn) => btn.dataset.tab)).toEqual(['changes', 'details']);

    const changes = root.querySelector('.gm-pane-filediff') as HTMLElement;
    const details = root.querySelector('.gm-pane-commitdetail') as HTMLElement;
    expect(changes.hidden).toBe(false);
    expect(details.hidden).toBe(true);

    detailTabs[1].click();
    expect(changes.hidden).toBe(true);
    expect(details.hidden).toBe(false);
    expect(detailTabs[1].getAttribute('aria-selected')).toBe('true');
    expect(detailTabs[0].getAttribute('aria-selected')).toBe('false');
  });

  it('详情栏拖动后的像素宽度会在窄窗口被夹取，双击恢复自适应', async () => {
    const originalWidth = window.innerWidth;

    try {
      // 宽屏下分隔条才按横向拖动调宽度
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
      hostHooks.onDirectory?.('/repo');
      await flush();

      const resizer = root.querySelector('.gm-detail-resizer') as HTMLElement;
      const panel = root.querySelector('.gm-pane-detail') as HTMLElement;
      expect(resizer.getAttribute('aria-orientation')).toBe('vertical');
      expect(resizer.title).toContain('宽度');
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, bubbles: true }));
      expect(panel.style.width).toBe('400px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      // 1050px 仍是宽屏：拖满时给左侧分支栏与提交列表留空间（1050 - 220 - 266 = 564）
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1050 });
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientX: -100, bubbles: true }));
      expect(panel.style.width).toBe('564px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      // 窄窗（≤1040）不再用像素宽度，单位交给网格，分隔条改竖向方向
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 });
      window.dispatchEvent(new Event('resize'));
      expect(resizer.getAttribute('aria-orientation')).toBe('horizontal');

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
      window.dispatchEvent(new Event('resize'));
      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(panel.style.width).toBe('');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('窄宽堆叠时详情分隔条改为上下拖动调整高度，键盘/双击复位并夹取最小高度', async () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
      hostHooks.onDirectory?.('/repo');
      await flush();

      const resizer = root.querySelector('.gm-detail-resizer') as HTMLElement;
      const contentArea = root.querySelector('.gm-content-area') as HTMLElement;
      expect(resizer.getAttribute('aria-orientation')).toBe('horizontal');
      expect(resizer.title).toContain('高度');

      // 无布局尺寸时按窗口高度估算堆叠区：900 - 120 top - 9 = 771；历史视图详情默认一半（385.5）
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientY: 400, bubbles: true }));
      expect(contentArea.style.gridTemplateRows).toBe('auto minmax(0, 1fr) 9px 486px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      // 双击恢复默认比例：清除内联行定义交回 CSS
      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(contentArea.style.gridTemplateRows).toBe('');

      // 键盘 Home 复位（同双击）
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      expect(contentArea.style.gridTemplateRows).toBe('auto minmax(0, 1fr) 9px 402px');
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      expect(contentArea.style.gridTemplateRows).toBe('');

      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      expect(contentArea.style.gridTemplateRows).toBe('auto minmax(0, 1fr) 9px 402px');

      // 向下拖到极短：夹取到详情区最小 160px
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 300, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientY: 1000, bubbles: true }));
      expect(contentArea.style.gridTemplateRows).toBe('auto minmax(0, 1fr) 9px 160px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });

  it('左侧分支栏拖动可调整宽度，过宽受中栏/详情栏限制、窄窗口夹取，双击复位', async () => {
    const originalWidth = window.innerWidth;
    try {
      // 先以宽屏宽度渲染，确保分支栏拖动条可见（jsdom 默认 1024px 现在属于窄宽断点）
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
      hostHooks.onDirectory?.('/repo');
      await flush();

      const resizer = root.querySelector('.gm-branch-resizer') as HTMLElement;
      const panel = root.querySelector('.gm-pane-branch') as HTMLElement;
      expect(resizer).toBeTruthy();
      expect(resizer.hidden).toBe(false);
      // 默认分支栏 252px（18vw），向右拖 300px → 552px（上限 1400 - 266 - 490 = 644）
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientX: 800, bubbles: true }));
      expect(panel.style.width).toBe('552px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      // 800px 窄窗口：给中栏与详情栏留空间，分支栏夹取到最小 220px
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientX: 1000, bubbles: true }));
      expect(panel.style.width).toBe('220px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      // 双击复位：清掉内联宽度，回到 CSS 默认
      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(panel.style.width).toBe('');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('窄宽侧栏面板默认收起分支抽屉，侧栏切换可展开，选择分支/点击内容区后收起', async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 480 });
      hostHooks.onDirectory?.('/repo');
      await flush();

      const branchPanel = root.querySelector('.gm-pane-branch') as HTMLElement;
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);

      // 侧栏图标切换展开抽屉
      sidebarHandlers.current?.onToggleBranchPanel?.();
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(false);

      // 选择分支后自动收起抽屉，让出下方内容
      const onBranchSelect = branchPanelArgs.current?.[4] as (branch: { name: string }) => void;
      onBranchSelect({ name: 'main' });
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);

      // 再次展开后点击下方内容区（不在分支面板/侧栏内）收起
      sidebarHandlers.current?.onToggleBranchPanel?.();
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(false);
      const commits = root.querySelector('.gm-pane-commits') as HTMLElement;
      commits.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('窄宽顶部条分支按钮显示当前分支并开关分支抽屉，打开时焦点移入抽屉、Esc 关闭后归还', async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 480 });
      serviceMock.getBranches.mockResolvedValueOnce([
        { name: 'feature/narrow-drawer', isCurrent: true, isRemote: false },
      ]);
      hostHooks.onDirectory?.('/repo');
      await flush();

      const branchPanel = root.querySelector('.gm-pane-branch') as HTMLElement;
      const chip = root.querySelector('.gm-branch-chip') as HTMLButtonElement;
      expect(chip).toBeTruthy();
      expect(chip.getAttribute('aria-controls')).toBe('gm-branch-panel-host');
      expect(root.querySelector('#gm-branch-panel-host')).toBeTruthy();
      // 默认收起：aria-expanded=false，但仍展示当前分支名作为上下文
      expect(chip.getAttribute('aria-expanded')).toBe('false');
      expect(chip.querySelector('.gm-branch-chip-name')?.textContent).toBe('feature/narrow-drawer');
      expect(chip.getAttribute('aria-label')).toContain('feature/narrow-drawer');
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);

      // 点击顶部条分支按钮展开抽屉，焦点移入抽屉搜索框
      chip.click();
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(false);
      expect(chip.getAttribute('aria-expanded')).toBe('true');
      const drawerInput = root.querySelector('#gm-branch-panel-host .oc-sdk-input') as HTMLInputElement;
      expect(document.activeElement).toBe(drawerInput);

      // Esc 收起抽屉并把焦点归还给顶部条分支按钮
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);
      expect(chip.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(chip);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('窗口宽窄切换时自动收起/恢复分支抽屉，并保持用户手动选择', async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
      hostHooks.onDirectory?.('/repo');
      await flush();

      const branchPanel = root.querySelector('.gm-pane-branch') as HTMLElement;
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);

      // 回到宽屏自动恢复展开
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
      window.dispatchEvent(new Event('resize'));
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(false);

      // 用户手动收起后，再经历宽窄切换也尊重用户选择
      sidebarHandlers.current?.onToggleBranchPanel?.();
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
      window.dispatchEvent(new Event('resize'));
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
      window.dispatchEvent(new Event('resize'));
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('窄宽本地更改视图标记 workspace 类，工作区变干净后收起详情栏对应的网格行', async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 480 });
      workspaceRefreshMock.mockResolvedValueOnce({
        currentBranch: 'main',
        hasCommits: true,
        upstream: null,
        remotes: [],
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [{ path: 'a.ts', status: 'modified' }],
        conflicted: [],
      });
      hostHooks.onDirectory?.('/repo');
      await flush();

      const contentArea = root.querySelector('.gm-content-area') as HTMLElement;
      expect(contentArea.classList.contains('gm-content-area--workspace')).toBe(true);
      expect(contentArea.classList.contains('gm-content-area--detail-hidden')).toBe(false);

      workspaceOptions.current?.onCleanChange?.(true);
      expect(contentArea.classList.contains('gm-content-area--detail-hidden')).toBe(true);
      expect((root.querySelector('.gm-pane-detail') as HTMLElement).hidden).toBe(true);
      const resizer = root.querySelector('.gm-detail-resizer') as HTMLElement;
      expect(resizer.hidden).toBe(true);
      expect(contentArea.style.gridTemplateRows).toBe('');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('未收到目录事件时应显示加载提示与当前步骤', async () => {
    // beforeEach 已 import main 并 flush；宿主未发送目录事件
    const boot = root.querySelector('.gm-boot') as HTMLElement | null;
    expect(boot).toBeTruthy();
    expect(boot?.textContent).toContain('正在打开 Git Manager');
    expect(boot?.textContent).toContain('正在连接本地服务');
    expect(boot?.querySelector('.gm-boot-spinner')).toBeTruthy();
  });

  it('收到目录事件后加载提示应被真实界面替换', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();

    expect(root.querySelector('.gm-boot')).toBeNull();
    expect(root.querySelector('.gm-content-area')).toBeTruthy();
  });

  it('点击页签应切换 activeId 并显示对应底部面板', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();

    // 切到控制台：activeId=console，底部面板显示
    tabById('console').click();
    await flush();
    expect(tabById('console').getAttribute('aria-selected')).toBe('true');
    expect(tabById('git').getAttribute('aria-selected')).toBe('false');
    expect(bottomPanel().style.display).toBe('block');

  });

  it('点击 Git 页签应收起底部面板（收起入口）', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();

    // 打开控制台
    tabById('console').click();
    await flush();
    expect(tabById('console').getAttribute('aria-selected')).toBe('true');
    expect(bottomPanel().style.display).toBe('block');

    // 点击 Git 页签 → 收起底部面板
    tabById('git').click();
    await flush();
    expect(tabById('git').getAttribute('aria-selected')).toBe('true');
    expect(tabById('console').getAttribute('aria-selected')).toBe('false');
    expect(bottomPanel().style.display).toBe('none');
  });

  it('控制台页签应显示底栏拖动条，拖动改变高度、双击复位', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();

    const resizer = root.querySelector('.gm-bottom-resizer') as HTMLElement;
    const panel = bottomPanel();
    // Git 收起态：拖动条不占位
    expect(resizer.style.display).toBe('none');

    tabById('console').click();
    await flush();
    expect(resizer.style.display).toBe('block');

    const originalHeight = window.innerHeight;
    try {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
      // jsdom 不做布局，固定面板起始高度便于断言
      Object.defineProperty(panel, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          height: 220, width: 0, top: 0, left: 0, right: 0, bottom: 220, x: 0, y: 0,
          toJSON: () => ({}),
        }),
      });

      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientY: 300, bubbles: true }));
      // 向上拖 200px → 高度 420px（上限 900*0.6=540）
      expect(panel.style.height).toBe('420px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      // 双击复位：清掉内联高度，回到 CSS 默认
      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(panel.style.height).toBe('');
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });

  it('手动切换项目后保持覆盖态，重复会话目录事件不打断，新会话目录会回退', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    expect(projectOptions.current?.getActiveDirectory()).toBe('/repo');
    expect(projectOptions.current?.getActiveName()).toBeNull();

    projectOptions.current!.onSelect({ directory: '/other', name: 'Other Repo' });
    await flush();
    await flush();

    expect(serviceMock.isGitRepository).toHaveBeenCalledWith('/other');
    expect(projectOptions.current?.getSessionDirectory()).toBe('/repo');
    expect(projectOptions.current?.getActiveDirectory()).toBe('/other');
    expect(projectOptions.current?.getActiveName()).toBe('Other Repo');
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'success', message: '已切换到 Other Repo' }),
    );

    // 宿主重复推送同一会话目录：保留手动覆盖，不触发重新加载
    const probeCalls = serviceMock.isGitRepository.mock.calls.length;
    hostHooks.onDirectory?.('/repo');
    await flush();
    expect(projectOptions.current?.getActiveDirectory()).toBe('/other');
    expect(serviceMock.isGitRepository.mock.calls.length).toBe(probeCalls);

    // 用户切换会话：清除覆盖并回到新会话目录
    hostHooks.onDirectory?.('/next');
    await flush();
    await flush();
    expect(projectOptions.current?.getSessionDirectory()).toBe('/next');
    expect(projectOptions.current?.getActiveDirectory()).toBe('/next');
    expect(projectOptions.current?.getActiveName()).toBeNull();
    expect(serviceMock.isGitRepository).toHaveBeenCalledWith('/next');
  });

  it('覆盖态点击「回到会话项目」应切回会话目录并清除覆盖名', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    projectOptions.current!.onSelect({ directory: '/other', name: 'Other Repo' });
    await flush();
    await flush();

    projectOptions.current!.onReturnToSession();
    await flush();
    await flush();

    expect(projectOptions.current?.getSessionDirectory()).toBe('/repo');
    expect(projectOptions.current?.getActiveDirectory()).toBe('/repo');
    expect(projectOptions.current?.getActiveName()).toBeNull();
  });

  it('非 Git 项目的空态应提供切换项目入口', async () => {
    serviceMock.isGitRepository.mockResolvedValueOnce(false);
    hostHooks.onDirectory?.('/plain');
    await flush();

    const empty = root.querySelector('.oc-sdk-empty');
    expect(empty).toBeTruthy();
    const action = root.querySelector<HTMLButtonElement>('.oc-sdk-empty-action button');
    expect(action?.textContent).toBe('切换项目');

    action?.click();
    expect(showProjectMenuMock).toHaveBeenCalledTimes(1);
  });

  it('仓库探测请求失败时显示错误空态与重试，不伪装成非 Git 仓库', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      serviceMock.isGitRepository.mockRejectedValueOnce(new Error('network down'));
      hostHooks.onDirectory?.('/repo-net');
      await flush();
      await flush();

      const empty = root.querySelector('.oc-sdk-empty');
      expect(empty).toBeTruthy();
      expect(empty?.getAttribute('role')).toBe('alert');
      expect(root.querySelector('.oc-sdk-empty-title')?.textContent).toBe('无法加载仓库信息');
      expect(root.querySelector('.oc-sdk-empty-title')?.textContent).not.toBe('非 Git 仓库');
      const action = root.querySelector<HTMLButtonElement>('.oc-sdk-empty-action button');
      expect(action?.textContent).toBe('重试');

      // 点重试后探测成功：离开错误空态进入主布局
      serviceMock.isGitRepository.mockResolvedValueOnce(true);
      action?.click();
      await flush();
      await flush();
      await flush();

      expect(root.querySelector('.oc-sdk-empty')).toBeFalsy();
      expect(root.querySelector('.gm-main-layout')).toBeTruthy();
      expect(serviceMock.isGitRepository).toHaveBeenCalledTimes(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('本地服务不可用时仍提示授权状态而非请求失败空态', async () => {
    serviceMock.isGitRepository.mockRejectedValueOnce(
      Object.assign(new Error('NO_SERVICE'), { code: 'NO_SERVICE' }),
    );
    hostHooks.onDirectory?.('/repo-no-service');
    await flush();
    await flush();

    expect(root.querySelector('.oc-sdk-empty-title')?.textContent).toBe('本地服务未启用');
    expect(root.querySelector('.oc-sdk-empty')?.getAttribute('role')).toBeNull();
  });

  /** worktree 测试数据结构 */
  type TestWorktree = {
    path: string;
    head: string;
    branch: string | null;
    bare: boolean;
    detached: boolean;
    locked: string | null;
    isMain: boolean;
  };

  /** 取出 main 传给分支面板的 onOpenWorktree 回调 */
  const openWorktreeCallback = () => (
    branchPanelArgs.current?.[6] as (worktree: TestWorktree) => void
  );

  /** 构造 worktree 数据 */
  const makeWorktree = (
    path: string,
    overrides: Partial<TestWorktree> = {},
  ): TestWorktree => ({
    path,
    head: 'aaaaaaa1111111111111111111111111111111111',
    branch: 'refs/heads/feat',
    bare: false,
    detached: false,
    locked: null,
    isMain: false,
    ...overrides,
  });

  /** 工作区状态夹具 */
  const workspaceStatus = (dirty: boolean) => ({
    currentBranch: 'feat',
    hasCommits: true,
    upstream: null,
    remotes: [],
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: dirty ? [{ path: 'a.ts', status: 'modified' }] : [],
    conflicted: [],
  });

  it('打开工作树：目标为当前目录时直接切到本地更改并刷新', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    workspaceRefreshMock.mockClear();
    serviceMock.isGitRepository.mockClear();
    workspaceRefreshMock.mockResolvedValueOnce(workspaceStatus(true));

    openWorktreeCallback()(makeWorktree('/repo', { isMain: true }));
    await flush();

    expect(serviceMock.isGitRepository).toHaveBeenCalledWith('/repo');
    expect(workspaceRefreshMock).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.gm-workspace-pane')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.gm-pane-commits')?.hasAttribute('hidden')).toBe(true);
    expect(workspaceOptions.current?.allowHostFiles).toBe(true);
  });

  it('打开工作树：切换到其他目录后即使工作区干净也落在本地更改视图', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    serviceMock.isGitRepository.mockClear();
    workspaceRefreshMock.mockResolvedValueOnce(workspaceStatus(false));

    openWorktreeCallback()(makeWorktree('/work/wt-feat'));
    await flush();
    await flush();

    expect(serviceMock.isGitRepository).toHaveBeenCalledWith('/work/wt-feat');
    expect(projectOptions.current?.getActiveDirectory()).toBe('/work/wt-feat');
    expect(projectOptions.current?.getActiveName()).toBe('wt-feat');
    expect(root.querySelector('.gm-workspace-pane')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.gm-pane-commits')?.hasAttribute('hidden')).toBe(true);
    // 非会话目录：宿主 files 源文件编辑保持禁用，仅只读查看差异
    expect(workspaceOptions.current?.allowHostFiles).toBe(false);
  });

  it('打开工作树：切换到其他目录且工作区有改动时展示改动并回到 workspace 视图', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    workspaceRefreshMock.mockResolvedValueOnce(workspaceStatus(true));

    openWorktreeCallback()(makeWorktree('/work/wt-dirty'));
    await flush();
    await flush();

    expect(projectOptions.current?.getActiveDirectory()).toBe('/work/wt-dirty');
    expect(root.querySelector('.gm-workspace-pane')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.gm-workspace-pane')?.classList.contains('gm-workspace-pane--clean')).toBe(false);
    expect(root.querySelector('.gm-pane-detail')?.classList.contains('gm-pane-detail--workspace')).toBe(true);
  });

  it('打开工作树：非仓库路径提示错误且不切换目录', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    serviceMock.isGitRepository.mockResolvedValueOnce(false);
    toastMock.mockClear();

    openWorktreeCallback()(makeWorktree('/not-a-repo'));
    await flush();

    expect(projectOptions.current?.getActiveDirectory()).toBe('/repo');
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: '该路径不是有效的 Git 工作区，无法打开',
    }));
  });

  it('打开工作树：预检异常提示打开失败且不切换目录', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      serviceMock.isGitRepository.mockRejectedValueOnce(new Error('boom'));
      toastMock.mockClear();

      openWorktreeCallback()(makeWorktree('/work/wt-err'));
      await flush();

      expect(projectOptions.current?.getActiveDirectory()).toBe('/repo');
      expect(showOperationError).toHaveBeenCalledWith(
        expect.any(Error),
        'worktree.openFailed',
        '[main]',
        'open_worktree_probe_error',
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('打开工作树：bare 工作树直接拒绝并提示原因', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    serviceMock.isGitRepository.mockClear();
    toastMock.mockClear();

    openWorktreeCallback()(makeWorktree('/repo-bare', { bare: true }));
    await flush();

    expect(serviceMock.isGitRepository).not.toHaveBeenCalled();
    expect(projectOptions.current?.getActiveDirectory()).toBe('/repo');
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: '裸仓库没有工作区，无法查看本地更改',
    }));
  });

  it('打开工作树：非法路径（空值/控制字符）直接拒绝并提示失败', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      serviceMock.isGitRepository.mockClear();
      toastMock.mockClear();

      openWorktreeCallback()(makeWorktree('/bad\npath'));
      openWorktreeCallback()(makeWorktree(''));
      await flush();

      expect(serviceMock.isGitRepository).not.toHaveBeenCalled();
      expect(toastMock).toHaveBeenCalledTimes(2);
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: '打开工作树失败，请检查路径后重试',
      }));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('打开工作树：切换后探测为非仓库时显示空态并提示错误', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // 预检返回 true，切换后的 loadData 探测返回 false
      serviceMock.isGitRepository
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
      toastMock.mockClear();

      openWorktreeCallback()(makeWorktree('/work/wt-gone'));
      await flush();
      await flush();

      expect(root.querySelector('.oc-sdk-empty')).toBeTruthy();
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: '该路径不是有效的 Git 工作区，无法打开',
      }));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('打开工作树：切换后工作区刷新失败时给出错误提示并保持本地更改视图', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    workspaceRefreshMock.mockResolvedValueOnce(null);
    toastMock.mockClear();

    openWorktreeCallback()(makeWorktree('/work/wt-slow'));
    await flush();
    await flush();

    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: '刷新工作区状态失败，请重试',
    }));
    expect(root.querySelector('.gm-workspace-pane')?.hasAttribute('hidden')).toBe(false);
  });

  it('窄宽断点边界：1000/1040px 走窄宽抽屉，1041px 恢复宽屏三栏', async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
      hostHooks.onDirectory?.('/repo');
      await flush();

      const branchPanel = root.querySelector('.gm-pane-branch') as HTMLElement;
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1041 });
      window.dispatchEvent(new Event('resize'));
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(false);

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1040 });
      window.dispatchEvent(new Event('resize'));
      expect(branchPanel.classList.contains('gm-pane-branch--collapsed')).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('分支与提交加载失败写入错误态，成功加载后清除', async () => {
    const main = await import('../main');
    const state = await import('../state');

    serviceMock.getBranches.mockRejectedValueOnce(new Error('branches down'));
    serviceMock.getLog.mockRejectedValueOnce(new Error('network down'));
    hostHooks.onDirectory?.('/repo');
    await flush();

    const { showOperationError } = await import('../components/errors');
    expect(state.getState().branchesError).toBe(true);
    expect(state.getState().commitsError).toBe(true);
    expect(showOperationError).toHaveBeenCalled();

    // 切换分支失败：清掉旧列表并进入错误态
    serviceMock.getLog.mockRejectedValueOnce(new Error('branch down'));
    await main.loadCommitsForBranch('feature');
    expect(state.getState().commitsError).toBe(true);
    expect(state.getState().allCommits).toEqual([]);
    expect(state.getState().filteredCommits).toEqual([]);

    // 重试成功：清除错误并恢复列表
    serviceMock.getBranches.mockResolvedValueOnce([{ name: 'main', isCurrent: true, isRemote: false }]);
    serviceMock.getLog.mockResolvedValueOnce([{ hash: 'abc1234', message: 'ok' }]);
    await main.loadCommitsForBranch('main');
    expect(state.getState().commitsError).toBe(false);
    expect(state.getState().allCommits).toHaveLength(1);
  });

  it('分支与同步状态内容未变化时复用 branches 引用', async () => {
    const main = await import('../main');
    const state = await import('../state');
    const makeBranches = () => [
      { name: 'main', isCurrent: true, isRemote: false },
      { name: 'develop', isCurrent: false, isRemote: false },
    ];
    const syncStatuses = {
      lastFetchAt: 1_700_000_000_000,
      branches: [
        { name: 'main', isRemote: false, upstream: 'origin/main', ahead: 0, behind: 0 },
        { name: 'develop', isRemote: false, upstream: 'origin/develop', ahead: 0, behind: 0 },
      ],
    };
    const syncMock = vi.fn().mockResolvedValue(syncStatuses);
    try {
      // 前序用例可能留下未消费的一次性返回值，先清空队列再设置稳定的默认实现
      serviceMock.getBranches.mockReset();
      serviceMock.getBranches.mockImplementation(async () => makeBranches());
      (serviceMock as unknown as { getBranchSyncStatuses?: unknown }).getBranchSyncStatuses = syncMock;
      hostHooks.onDirectory?.('/repo');
      await flush();
      await flush();
      const branchesRef = state.getState().branches;
      const fetchAtRef = state.getState().lastFetchAt;
      expect(branchesRef).toHaveLength(2);
      expect(fetchAtRef).toBe(syncStatuses.lastFetchAt);
      const callsBeforeReload = syncMock.mock.calls.length;

      await main.loadBranches();
      await flush();

      expect(syncMock.mock.calls.length).toBeGreaterThan(callsBeforeReload);
      expect(state.getState().branches).toBe(branchesRef);
      expect(state.getState().lastFetchAt).toBe(fetchAtRef);
    } finally {
      serviceMock.getBranches.mockReset();
      serviceMock.getBranches.mockResolvedValue([]);
      delete (serviceMock as unknown as { getBranchSyncStatuses?: unknown }).getBranchSyncStatuses;
    }
  });

  it('状态栏命令面板入口接线并生成当前视图相关命令', async () => {
    workspaceRefreshMock.mockResolvedValueOnce({
      currentBranch: 'main',
      hasCommits: true,
      upstream: null,
      remotes: [],
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [{ path: 'a.ts', status: 'modified' }],
      conflicted: [],
    });
    hostHooks.onDirectory?.('/repo');
    await flush();
    commandPaletteMock.mockClear();

    const commandButton = root.querySelector('[data-action="status-command-palette"]') as HTMLButtonElement;
    expect(commandButton).toBeTruthy();
    expect(commandButton.title).toBe('打开命令面板');
    commandButton.click();
    expect(commandPaletteMock).toHaveBeenCalledTimes(1);
    const options = commandPaletteMock.mock.calls.at(-1)?.[0] as {
      items: Array<{ id: string; run: () => void | Promise<void> }>;
    };
    expect(options.items.length).toBeGreaterThanOrEqual(12);
    const focusSearch = options.items.find(item => item.id === 'focus-search');
    expect(focusSearch).toBeTruthy();
    focusSearch?.run();
    expect(workspaceFocusFilterMock).toHaveBeenCalled();
    const viewHistory = options.items.find(item => item.id === 'view-history');
    viewHistory?.run();
    expect(root.querySelector('.gm-pane-commits')?.hasAttribute('hidden')).toBe(false);

    // 新增：切换分支、打开提交对话框、全部暂存/取消暂存、弹出最新贮藏
    const ids = options.items.map(item => item.id);
    expect(ids).toEqual(expect.arrayContaining([
      'switch-branch', 'open-commit-dialog', 'stage-all', 'unstage-all', 'stash-pop-latest',
    ]));
    await options.items.find(item => item.id === 'stage-all')?.run();
    expect(serviceMock.stageAll).toHaveBeenCalledWith('/repo');
    await options.items.find(item => item.id === 'unstage-all')?.run();
    expect(serviceMock.unstageAll).toHaveBeenCalledWith('/repo');
    const toggleIgnoreUntracked = options.items.find(item => item.id === 'toggle-ignore-untracked');
    expect(toggleIgnoreUntracked).toBeTruthy();
    const state = await import('../state');
    const before = state.getState().ignoreUntrackedFiles;
    toggleIgnoreUntracked?.run();
    expect(state.getState().ignoreUntrackedFiles).toBe(!before);
  });

  it('首屏渲染前恢复跨会话布局、页签与差异/显示偏好', async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 });
      storageGetMock.mockImplementation((key: string) => {
        if (key === 'preferences:panel:v1') {
          return Promise.resolve({
            branchWidth: 410,
            detailWidth: 500,
            narrowDetailHeight: 300,
            bottomPanelHeight: 220,
            activeBottomTab: 'console',
            activeDetailTab: 'details',
            diffWrapLines: false,
            diffIgnoreWhitespace: true,
            diffFullContext: true,
            diffViewMode: 'flat',
            ignoreUntrackedFiles: true,
            sortMode: 'author-asc',
            displaySettings: { showAuthor: false },
          });
        }
        return Promise.resolve(undefined);
      });
      hostHooks.onDirectory?.('/repo');
      await flush();
      const state = await import('../state');

      expect((root.querySelector('.gm-pane-branch') as HTMLElement).style.width).toBe('410px');
      expect((root.querySelector('.gm-pane-detail') as HTMLElement).style.width).toBe('500px');
      expect(root.querySelector('.gm-bottom-panel')?.getAttribute('style')).toContain('height: 220px');
      expect(root.querySelector('.oc-sdk-tab[data-id="console"]')?.getAttribute('aria-selected')).toBe('true');
      expect((root.querySelector('#gm-detail-details') as HTMLElement).hidden).toBe(false);
      expect((root.querySelector('#gm-detail-changes') as HTMLElement).hidden).toBe(true);
      expect(state.getState().diffWrapLines).toBe(false);
      expect(state.getState().diffIgnoreWhitespace).toBe(true);
      expect(state.getState().diffFullContext).toBe(true);
      expect(state.getState().diffViewMode).toBe('flat');
      expect(state.getState().ignoreUntrackedFiles).toBe(true);
      expect(state.getState().sortMode).toBe('author-asc');
      expect(state.getState().displaySettings.showAuthor).toBe(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('拖动布局尺寸后去抖保存到扩展存储', async () => {
    const originalWidth = window.innerWidth;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
      hostHooks.onDirectory?.('/repo');
      await flush();
      storageSetMock.mockClear();

      const resizer = root.querySelector('.gm-branch-resizer') as HTMLElement;
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientX: 800, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      await vi.waitFor(() => {
        expect(storageSetMock).toHaveBeenCalledWith(
          'preferences:panel:v1',
          expect.objectContaining({ branchWidth: 552 }),
        );
      });
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('切换忽略未跟踪文件会去抖写入偏好', async () => {
    hostHooks.onDirectory?.('/repo');
    await flush();
    storageSetMock.mockClear();
    const state = await import('../state');

    state.setState(s => { s.ignoreUntrackedFiles = true; });
    await vi.waitFor(() => {
      expect(storageSetMock).toHaveBeenCalledWith(
        'preferences:panel:v1',
        expect.objectContaining({ ignoreUntrackedFiles: true }),
      );
    });
  });

  it('首屏未就绪时显示带 role=status 的加载提示', async () => {
    const boot = root.querySelector('.gm-boot') as HTMLElement | null;
    expect(boot).toBeTruthy();
    expect(boot?.getAttribute('role')).toBe('status');
    expect(boot?.getAttribute('aria-live')).toBe('polite');
    const actions = boot?.querySelector('[data-boot-actions]');
    expect(actions?.getAttribute('role')).toBe('alert');
    expect(actions?.hasAttribute('hidden')).toBe(true);
    expect(boot?.querySelector('[data-boot-hint]')?.hasAttribute('hidden')).toBe(true);
  });
});

describe('提交加载乱序响应（请求序号）', () => {
  /** 构造一个可手动决定完成时机的 Promise */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  const setup = async () => {
    document.body.innerHTML = '<div id="root"></div>';
    vi.resetModules();
    await import('../main');
    await new Promise((r) => setTimeout(r, 0));
    hostHooks.onDirectory?.('/repo');
    await new Promise((r) => setTimeout(r, 0));
    const main = await import('../main');
    const state = await import('../state');
    return { main, state };
  };

  it('loadCommitDetail 慢请求晚到时不得覆盖后选中提交的详情', async () => {
    const { main, state } = await setup();
    const slowDetail = deferred<unknown>();
    serviceMock.getCommitDetail.mockImplementation((_dir: string, hash: string) =>
      hash === 'A'
        ? slowDetail.promise
        : Promise.resolve({ hash: 'B', message: 'B', diffs: [{ path: 'b.txt' }] }));
    // diffs 随详情返回，不再单独请求 commit-diffs
    serviceMock.getCommitDiffs.mockResolvedValue([]);

    const first = main.loadCommitDetail('A');
    const second = main.loadCommitDetail('B');
    await second;
    expect(state.getState().commitDetail).toEqual({ hash: 'B', message: 'B', diffs: [{ path: 'b.txt' }] });

    // A 的响应晚到：应被序号丢弃
    slowDetail.resolve({ hash: 'A', message: 'A', diffs: [{ path: 'a.txt' }] });
    await new Promise((r) => setTimeout(r, 0));
    await first;
    expect(state.getState().commitDetail).toEqual({ hash: 'B', message: 'B', diffs: [{ path: 'b.txt' }] });
    expect(state.getState().diffs).toEqual([{ path: 'b.txt' }]);
    expect(serviceMock.getCommitDiffs).not.toHaveBeenCalled();
  });

  it('重复开启「只看我的分支」时复用同项目缓存，不重复扫描', async () => {
    const { main, state } = await setup();
    serviceMock.getMyBranches.mockResolvedValue(['dev']);
    await main.toggleMyBranches();
    expect(state.getState().showOnlyMyBranches).toBe(true);
    expect(state.getState().myBranches.has('dev')).toBe(true);
    await main.toggleMyBranches();
    expect(state.getState().showOnlyMyBranches).toBe(false);
    await main.toggleMyBranches();
    expect(state.getState().showOnlyMyBranches).toBe(true);
    expect(serviceMock.getMyBranches).toHaveBeenCalledTimes(1);
  });

  it('loadCommitsForBranch 慢请求晚到时不得覆盖后选分支的提交列表', async () => {
    const { main, state } = await setup();
    const slow = deferred<unknown[]>();
    serviceMock.getLog.mockImplementation((_dir: string, branch?: string) =>
      branch === 'slow' ? slow.promise : Promise.resolve([{ hash: 'fast' }]));

    const first = main.loadCommitsForBranch('slow');
    const second = main.loadCommitsForBranch('fast');
    await second;
    expect(state.getState().logBranch).toBe('fast');
    expect(state.getState().allCommits).toEqual([{ hash: 'fast' }]);

    slow.resolve([{ hash: 'stale' }]);
    await first;
    expect(state.getState().logBranch).toBe('fast');
    expect(state.getState().allCommits).toEqual([{ hash: 'fast' }]);
  });

  it('clearBranchFilter 后到达的旧分支响应应被丢弃', async () => {
    const { main, state } = await setup();
    const slow = deferred<unknown[]>();
    serviceMock.getLog.mockImplementation((_dir: string, branch?: string) =>
      branch === 'slow' ? slow.promise : Promise.resolve([]));

    const pendingBranch = main.loadCommitsForBranch('slow');
    await new Promise((r) => setTimeout(r, 0));
    // 清空过滤会等第二次 getLog 立即完成
    await main.clearBranchFilter();
    expect(state.getState().logBranch).toBeNull();

    slow.resolve([{ hash: 'stale' }]);
    await pendingBranch;
    expect(state.getState().logBranch).toBeNull();
    expect(state.getState().allCommits).toEqual([]);
  });

  it('刷新先刷新引用清掉已删除的 logBranch，再请求提交', async () => {
    const { state } = await setup();
    state.setState(s => {
      s.branches = [{ name: 'gone', isCurrent: false, isRemote: false }];
      s.logBranch = 'gone';
    });
    serviceMock.getBranches.mockResolvedValueOnce([{ name: 'main', isCurrent: true, isRemote: false }]);
    let branchSeenByRefresh: string | null = 'not-called';
    refreshCommitsMock.mockImplementationOnce(async () => {
      branchSeenByRefresh = state.getState().logBranch;
    });

    // 点击状态栏刷新按钮，走 refreshCurrentView 的与 F5 同一刷新链路
    const refreshButton = document.querySelector('[data-action="status-refresh"]') as HTMLButtonElement;
    refreshButton.click();

    await vi.waitFor(() => {
      expect(branchSeenByRefresh).toBeNull();
    });
    expect(state.getState().logBranch).toBeNull();
  });

  it('loadCommitsForBranch 分支已删除时自动刷新引用、清掉过滤并退回全量提交', async () => {
    const { main, state } = await setup();
    state.setState(s => {
      s.branches = [{ name: 'gone', isCurrent: false, isRemote: false }];
      s.lastRefreshedAt = Date.now();
    });
    serviceMock.getLog.mockClear();
    serviceMock.getLog.mockRejectedValueOnce(
      new Error("fatal: ambiguous argument 'gone': unknown revision or path not in the working tree."),
    );
    serviceMock.getBranches.mockResolvedValueOnce([{ name: 'main', isCurrent: true, isRemote: false }]);
    serviceMock.getLog.mockResolvedValueOnce([{ hash: 'abc1234', message: 'ok' }]);

    await main.loadCommitsForBranch('gone');

    expect(serviceMock.getLog).toHaveBeenNthCalledWith(
      1, '/repo', 'gone', undefined, 51, 0,
      expect.objectContaining({ order: 'date', firstParent: false, noMerges: false }),
    );
    expect(serviceMock.getLog).toHaveBeenNthCalledWith(
      2, '/repo', undefined, undefined, 51, 0,
      expect.objectContaining({ order: 'date', firstParent: false, noMerges: false }),
    );
    expect(state.getState().logBranch).toBeNull();
    expect(state.getState().commitsError).toBe(false);
    expect(state.getState().allCommits).toHaveLength(1);
  });

});
