/**
 * 主面板 UX 接线回归：独立文件只加载一次模块，避免多个 main 实例残留的
 * document 监听器干扰按键断言。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  hostHooks,
  workspaceRefreshMock,
  workspaceFocusFilterMock,
  commandPaletteMock,
  shortcutsDialogMock,
} = vi.hoisted(() => ({
  hostHooks: {
    onReady: null as ((context: unknown) => void) | null,
    onDirectory: null as ((dir: string) => void) | null,
  },
  workspaceRefreshMock: vi.fn(),
  workspaceFocusFilterMock: vi.fn(),
  commandPaletteMock: vi.fn(),
  shortcutsDialogMock: vi.fn(),
}));

vi.mock('../host', () => ({
  host: {
    onReady: (cb: (ctx: unknown) => void) => { hostHooks.onReady = cb; },
    onDirectory: (cb: (dir: string) => void) => { hostHooks.onDirectory = cb; },
    toast: vi.fn().mockResolvedValue(undefined),
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    storage: {
      get: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      keys: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock('../service', () => ({
  createServiceClient: () => ({
    isGitRepository: vi.fn().mockResolvedValue(true),
    getBranches: vi.fn().mockResolvedValue([{ name: 'main', isCurrent: true, isRemote: false }]),
    getTags: vi.fn().mockResolvedValue([]),
    getLegacyFavorites: vi.fn().mockResolvedValue([]),
    getLog: vi.fn().mockResolvedValue([]),
    getCommitDetail: vi.fn().mockResolvedValue(null),
    getMyBranches: vi.fn().mockResolvedValue([]),
    debugLog: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../components', () => ({
  createBranchPanel: () => ({
    dispose: vi.fn(),
    expandAll: vi.fn(),
    collapseAll: vi.fn(),
    refreshWorktrees: vi.fn().mockResolvedValue(undefined),
  }),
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
    focusFilter: workspaceFocusFilterMock,
  }),
  createProjectSwitcher: () => ({ dispose: vi.fn(), update: vi.fn() }),
  showProjectMenu: vi.fn(),
  hideProjectMenu: vi.fn(),
  hideContextMenu: vi.fn(),
  hideWorkspaceContextMenu: vi.fn(),
  showCompareBranchesView: vi.fn(),
  sameDirectory: (left: string | null | undefined, right: string | null | undefined): boolean => {
    if (!left || !right) return false;
    const normalize = (value: string): string => value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return normalize(left) === normalize(right);
  },
}));

vi.mock('../components/dialogs', () => ({
  showAlertDialog: vi.fn(),
  showConfirmDialog: vi.fn(),
  showCreateBranchDialog: vi.fn(),
  closeAllDialogs: vi.fn(),
  showShortcutsDialog: shortcutsDialogMock,
}));
vi.mock('../components/command-palette', () => ({ showCommandPalette: commandPaletteMock }));
vi.mock('../components/settings-menu', () => ({ showSettingsMenu: vi.fn() }));
vi.mock('../components/errors', () => ({
  showOperationError: vi.fn(),
  formatOperationError: vi.fn(() => ({ message: '', copy: { text: '' } })),
}));
vi.mock('../components/batch-delete', () => ({ deleteBranches: vi.fn(), resolveDeleteTargets: vi.fn() }));
vi.mock('../components/commit-list', () => ({ filterCommits: vi.fn(), refreshCommits: vi.fn().mockResolvedValue(undefined) }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('main 快捷键与命令面板接线', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hostHooks.onReady = null;
    hostHooks.onDirectory = null;
    workspaceRefreshMock.mockResolvedValue({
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
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('Ctrl/Cmd+F 聚焦工作区筛选、Ctrl/Cmd+K 打开命令面板、? 打开快捷键帮助、F7 请求跳转文件内更改', async () => {
    await import('../main');
    await flush();
    hostHooks.onDirectory?.('/repo');
    await flush();
    await flush();
    const state = await import('../state');
    expect(state.getState().view).toBe('workspace');
    // 提交对话框等隐藏覆盖层常驻 DOM，不应阻塞命令面板
    const hiddenOverlay = document.createElement('div');
    hiddenOverlay.className = 'gm-dialog-overlay gm-commit-dialog-overlay';
    hiddenOverlay.hidden = true;
    document.body.appendChild(hiddenOverlay);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
    expect(workspaceFocusFilterMock).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    expect(commandPaletteMock).toHaveBeenCalledTimes(1);
    const options = commandPaletteMock.mock.calls[0]?.[0] as {
      items: Array<{ id: string; run: () => void | Promise<void> }>;
    };
    expect(options.items.map(item => item.id)).toEqual(expect.arrayContaining([
      'view-workspace',
      'view-history',
      'focus-search',
      'refresh',
      'new-branch',
      'copy-branch',
      'shortcuts',
    ]));
    const focusSearch = options.items.find(item => item.id === 'focus-search');
    focusSearch?.run();
    expect(workspaceFocusFilterMock).toHaveBeenCalledTimes(2);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(shortcutsDialogMock).toHaveBeenCalledTimes(1);

    // F7 / Shift+F7：请求在当前差异文件内跳到下一处/上一处更改，由可见差异视图决定是否接管
    const received: Array<{ delta?: number; cancelable: boolean }> = [];
    const onNavChange = (event: Event): void => {
      const custom = event as CustomEvent<{ delta?: number }>;
      received.push({ delta: custom.detail?.delta, cancelable: custom.cancelable });
      custom.preventDefault();
    };
    window.addEventListener(state.NAV_DIFF_CHANGE_EVENT, onNavChange);
    const nextChange = new KeyboardEvent('keydown', { key: 'F7', bubbles: true, cancelable: true });
    document.dispatchEvent(nextChange);
    expect(received).toEqual([{ delta: 1, cancelable: true }]);
    expect(nextChange.defaultPrevented).toBe(true);
    const prevChange = new KeyboardEvent('keydown', { key: 'F7', shiftKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(prevChange);
    expect(received[1]).toEqual({ delta: -1, cancelable: true });
    expect(prevChange.defaultPrevented).toBe(true);
    window.removeEventListener(state.NAV_DIFF_CHANGE_EVENT, onNavChange);

    // 输入态不触发更改跳转；没有差异视图接管时不阻止浏览器默认行为
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'F7', bubbles: true, cancelable: true }));
    expect(received).toHaveLength(2);
    input.remove();
    const unhandled = new KeyboardEvent('keydown', { key: 'F7', bubbles: true, cancelable: true });
    document.dispatchEvent(unhandled);
    expect(unhandled.defaultPrevented).toBe(false);

    // 本地更改视图按 c 打开提交对话框；输入框聚焦与模态遮罩打开时不触发
    const openBtn = document.createElement('button');
    openBtn.className = 'gm-workspace-commit-open';
    const openClick = vi.fn();
    openBtn.addEventListener('click', openClick);
    document.body.appendChild(openBtn);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
    expect(openClick).toHaveBeenCalledTimes(1);
    const cInput = document.createElement('input');
    document.body.appendChild(cInput);
    cInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
    expect(openClick).toHaveBeenCalledTimes(1);
    cInput.remove();
    const dialog = document.createElement('div');
    dialog.className = 'gm-dialog-overlay';
    document.body.appendChild(dialog);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
    expect(openClick).toHaveBeenCalledTimes(1);
    dialog.remove();
    openBtn.remove();

    // 有其他模态对话框/大窗口时，Ctrl/Cmd+K 不再叠加命令面板
    const overlay = document.createElement('div');
    overlay.className = 'gm-filediff-overlay';
    document.body.appendChild(overlay);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    expect(commandPaletteMock).toHaveBeenCalledTimes(1);
    overlay.remove();
  });
});
