/**
 * 主入口底部页签单元测试（SDK UI Kit mountTabs 接线）
 * 覆盖：底部页签渲染 Git/控制台两项、点击切换 activeId、
 * 点击 Git 收起底部面板、底部面板随页签显隐、底栏高度拖动与复位。
 *
 * 说明：main.ts 在模块加载即注册宿主回调并首次渲染，测试通过 mock 宿主/服务
 * 与重型子组件，仅验证底部页签（Kit mountTabs）这一条链路，不触碰业务数据。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** 捕获的宿主回调句柄（vi.mock 工厂在提升阶段执行，用 vi.hoisted 保存） */
const { hostHooks, toastMock, serviceMock, workspaceRefreshMock } = vi.hoisted(() => {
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
    getMyBranches: vi.fn().mockResolvedValue([]),
    debugLog: vi.fn().mockResolvedValue(undefined),
  };
  const workspaceRefreshMock = vi.fn().mockResolvedValue(null);
  return { hostHooks, toastMock, serviceMock, workspaceRefreshMock };
});

// 宿主模块打桩：捕获 onReady/onDirectory 注册，供测试驱动
vi.mock('../host', () => ({
  host: {
    onReady: (cb: (ctx: unknown) => void) => { hostHooks.onReady = cb; },
    onDirectory: (cb: (dir: string) => void) => { hostHooks.onDirectory = cb; },
    toast: toastMock,
    storage: {
      get: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue(undefined),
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
  createBranchPanel: () => ({ dispose: vi.fn(), expandAll: vi.fn(), collapseAll: vi.fn() }),
  createCommitListPanel: () => ({ dispose: vi.fn() }),
  createFileDiffPanel: () => ({ dispose: vi.fn() }),
  createCommitDetailPanel: () => ({ dispose: vi.fn() }),
  createConsolePanel: () => ({ dispose: vi.fn() }),
  createSidebar: () => ({ dispose: vi.fn() }),
  createViewNav: () => ({ dispose: vi.fn() }),
  createWorkspaceView: () => ({
    dispose: vi.fn(),
    setActive: vi.fn(),
    refreshNow: workspaceRefreshMock,
  }),
  hideContextMenu: vi.fn(),
  hideWorkspaceContextMenu: vi.fn(),
  showCompareBranchesView: vi.fn(),
}));

// 对话框/菜单等直接打桩，避免真实 DOM 与服务调用
vi.mock('../components/dialogs', () => ({
  showCreateBranchDialog: vi.fn(),
  showConfirmDialog: vi.fn(),
  showAlertDialog: vi.fn(),
}));
vi.mock('../components/settings-menu', () => ({ showSettingsMenu: vi.fn() }));
vi.mock('../components/errors', () => ({ showOperationError: vi.fn() }));
vi.mock('../components/batch-delete', () => ({ deleteBranches: vi.fn(), resolveDeleteTargets: vi.fn() }));
vi.mock('../components/commit-list', () => ({ filterCommits: vi.fn() }));

/** 等待 main.ts 异步 render 完成（loadData → render 链路） */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('main 底部页签（Kit mountTabs）', () => {
  let root: HTMLDivElement;

  beforeEach(async () => {
    vi.clearAllMocks();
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
    hostHooks.onDirectory?.('/repo');
    await flush();

    const resizer = root.querySelector('.gm-detail-resizer') as HTMLElement;
    const panel = root.querySelector('.gm-pane-detail') as HTMLElement;
    const originalWidth = window.innerWidth;

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, bubbles: true }));
      expect(panel.style.width).toBe('400px');
      resizer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

      // 800px 窗口拖满时给左侧分支栏与提交列表留空间（800 - 220 - 266 = 314）
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
      resizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 500, bubbles: true }));
      resizer.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, bubbles: true }));
      expect(panel.style.width).toBe('314px');

      // 窄窗口下夹取到可用上限，避免详情栏挤占列表
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
      window.dispatchEvent(new Event('resize'));
      expect(panel.style.width).toBe('280px');

      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(panel.style.width).toBe('');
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
});
