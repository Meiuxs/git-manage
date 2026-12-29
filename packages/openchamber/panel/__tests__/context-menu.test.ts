/**
 * 右键菜单组件单元测试
 * 覆盖分支右键菜单、单提交/批量提交右键菜单与菜单隐藏逻辑
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showContextMenu, showCommitContextMenu, showTagContextMenu, hideContextMenu, isMergeConflictFailure, resolveUpdateTargets } from '../components/context-menu';
import { host } from '../host';
import { getState, setState, createInitialState, Branch, CommitInfo, FileDiff, WORKSPACE_REFRESH_EVENT } from '../state';
import { setLocale } from '../i18n';
import { ServiceClient, DeleteBranchResult } from '../service';
import { expectThemedClass, expectNoHardcodedHex } from './theme-helpers';

// 宿主模块打桩：避免真实 connectHost 握手，并在用例中断言 toast 调用
vi.mock('../host', () => ({
  host: {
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

/** 宿主 toast 断言句柄 */
const toastMock = vi.fn().mockResolvedValue(undefined);
/** 宿主剪贴板通道断言句柄 */
const writeClipboardMock = vi.fn().mockResolvedValue(undefined);

/** 测试目录 */
const DIRECTORY = '/repo';

/** 测试分支 */
const branch: Branch = { name: 'dev', isCurrent: false, isRemote: false };

/**
 * 删除分支成功响应样例（本地分支、有 upstream、服务端允许删跟踪分支）
 * 满足 service.deleteBranch 上游契约 DeleteBranchResult
 */
const deleteOk: DeleteBranchResult = {
  success: true,
  kind: 'local',
  tip: 'abc123',
  upstream: { remote: 'origin', branch: 'dev' },
  canDeleteTracking: true,
};

/** 通知卡片 id（components/notify 自绘卡片） */
const NOTIFY_ID = 'git-branch-deleted-notify';

/** 剪贴板写入 mock */
let writeTextMock: ReturnType<typeof vi.fn>;

/** confirm mock */
let confirmMock: ReturnType<typeof vi.fn>;

/**
 * 构造 service mock（只提供菜单用到的方法）
 * @returns 可传给菜单的 ServiceClient 替身
 */
function createMockService(): ServiceClient {
  return {
    checkoutBranch: vi.fn().mockResolvedValue(undefined),
    smartCheckoutBranch: vi.fn().mockResolvedValue({ success: true, conflicts: [], stashed: true }),
    getBranches: vi.fn().mockResolvedValue([{ name: 'feature', isCurrent: false, isRemote: false }]),
    mergeBranch: vi.fn().mockResolvedValue(undefined),
    abortMerge: vi.fn().mockResolvedValue(undefined),
    getWorkspaceStatus: vi.fn().mockResolvedValue({
      currentBranch: 'main',
      hasCommits: true,
      upstream: null,
      remotes: [],
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      conflicted: [],
    }),
    rebaseBranch: vi.fn().mockResolvedValue(undefined),
    rebaseAbort: vi.fn().mockResolvedValue(undefined),
    rebaseContinue: vi.fn().mockResolvedValue(undefined),
    continueOperation: vi.fn().mockResolvedValue(undefined),
    abortOperation: vi.fn().mockResolvedValue({ success: true, status: {} }),
    skipOperation: vi.fn().mockResolvedValue({ success: true, status: {} }),
    resolveConflict: vi.fn().mockResolvedValue({ success: true, status: {} }),
    updateBranches: vi.fn().mockResolvedValue({ results: [] }),
    pullIntoCurrent: vi.fn().mockResolvedValue({ results: [] }),
    pull: vi.fn().mockResolvedValue(undefined),
    fetch: vi.fn().mockResolvedValue(undefined),
    push: vi.fn().mockResolvedValue(undefined),
    saveFavorites: vi.fn().mockResolvedValue(undefined),
    deleteBranch: vi.fn().mockResolvedValue(deleteOk),
    createTag: vi.fn().mockResolvedValue(undefined),
    deleteTag: vi.fn().mockResolvedValue(undefined),
    checkoutTag: vi.fn().mockResolvedValue(undefined),
    getTags: vi.fn().mockResolvedValue([{ name: 'v1.0', commit: 'abc123' }]),
    restoreBranch: vi.fn().mockResolvedValue({ success: true }),
    deleteRemoteBranch: vi.fn().mockResolvedValue({ success: true }),
    cherryPick: vi.fn().mockResolvedValue(undefined),
    revert: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn().mockResolvedValue(undefined),
    checkoutNewBranch: vi.fn().mockResolvedValue(undefined),
    createNewBranch: vi.fn().mockResolvedValue(undefined),
    renameBranch: vi.fn().mockResolvedValue(undefined),
    diffVsLocal: vi.fn().mockResolvedValue([]),
    // reloadCommits 依赖 getLog 刷新提交列表
    getLog: vi.fn().mockResolvedValue([]),
  } as unknown as ServiceClient;
}

/**
 * 构造测试用提交
 * @param overrides 覆盖字段
 * @returns 提交信息对象
 */
function createCommit(overrides: Partial<CommitInfo> = {}): CommitInfo {
  return {
    hash: 'abc123',
    shortHash: 'abc1234',
    message: '修复缺陷',
    authorName: '测试者',
    authorEmail: 'tester@example.com',
    date: '2026-09-27',
    parents: ['def456'],
    ...overrides,
  };
}

/**
 * 构造右键点击事件
 * @returns 带坐标的 contextmenu 事件
 */
function createContextMenuEvent(): MouseEvent {
  return new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 });
}

/**
 * 按文案查找直接菜单项
 * @param menu 菜单容器
 * @param label 菜单项文案
 * @returns 菜单项元素，找不到返回 undefined
 */
function findMenuItem(menu: HTMLElement, label: string): HTMLElement | undefined {
  return Array.from(menu.children).find(el => el.textContent === label) as HTMLElement | undefined;
}

/**
 * 按文案查找通知卡片上的动作链接
 * @param label 链接文案
 * @returns 链接元素，找不到返回 undefined
 */
function findNotifyLink(label: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll(`#${NOTIFY_ID} button`))
    .find(el => el.textContent === label) as HTMLElement | undefined;
}

/**
 * 冲刷微任务队列，等待异步 action 完成
 * @param rounds 冲刷轮数
 */
async function flush(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

/**
 * 获取当前菜单元素
 * @returns 菜单元素
 */
function getMenu(): HTMLElement {
  const menu = document.getElementById('git-context-menu');
  expect(menu).toBeTruthy();
  return menu as HTMLElement;
}

/**
 * 判断菜单直属子元素是否为分隔线（主题化后按语义类识别）
 * @param el 菜单子元素
 * @returns 是否为分隔线
 */
function isSep(el: HTMLElement): boolean {
  return el.classList.contains('gm-ctx-sep');
}

/**
 * 收集菜单直属分隔线
 * @param menu 菜单元素
 * @returns 分隔线元素数组
 */
function getSeps(menu: HTMLElement): HTMLElement[] {
  return (Array.from(menu.children) as HTMLElement[]).filter(isSep);
}

/**
 * 收集菜单直属非分隔线（可选项）元素
 * @param menu 菜单元素
 * @returns 可选项元素数组
 */
function getItems(menu: HTMLElement): HTMLElement[] {
  return (Array.from(menu.children) as HTMLElement[]).filter(el => !isSep(el));
}

describe('context-menu', () => {
  beforeEach(async () => {
    // 使用假计时器接管 show* 结束时注册的 setTimeout(0)
    vi.useFakeTimers();
    setLocale('zh-CN');
    setState(s => Object.assign(s, createInitialState()));
    document.body.innerHTML = '';
    writeTextMock = vi.fn().mockResolvedValue(undefined);
    // 宿主 mock 每次重置，避免跨用例污染
    toastMock.mockClear().mockResolvedValue(undefined);
    writeClipboardMock.mockClear().mockResolvedValue(undefined);
    // 直接把断言句柄挂到 host 上，保证组件调用与断言是同一个 spy
    const hostModule = await import('../host');
    const h = hostModule.host as unknown as {
      toast: typeof toastMock;
      writeClipboard: typeof writeClipboardMock;
    };
    h.toast = toastMock;
    h.writeClipboard = writeClipboardMock;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });
    confirmMock = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', confirmMock);
    // 每例重置 toast mock 实现：防止 afterEach 的 restoreAllMocks 清空后返回值不再是 Promise 而断链
    vi.mocked(host.toast).mockReset();
    vi.mocked(host.toast).mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  /**
   * 点击扩展自身确认对话框的「确定」按钮
   * 原生 confirm 在沙箱中不可用，组件改用 showConfirmDialog（按钮为 SDK UI Kit）
   */
  function clickConfirmOk(): void {
    const ok = document.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLElement | undefined;
    if (ok) ok.click();
  }

  /** 确认对话框确定按钮（Kit mountButton） */
  function confirmOkButton(): HTMLElement | null {
    return document.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLElement | null;
  }

  /** 确认对话框取消按钮（Kit mountButton） */
  function confirmCancelButton(): HTMLElement | null {
    return document.querySelector('[data-confirm-cancel] .oc-sdk-btn') as HTMLElement | null;
  }

  /** 重命名对话框输入框（Kit mountTextField，槽位 [data-rename-input]） */
  function renameInput(): HTMLInputElement {
    return document.querySelector('[data-rename-input] .oc-sdk-input') as HTMLInputElement;
  }

  /** 新建分支对话框输入框（Kit mountTextField，槽位 [data-branch-input]） */
  function branchInput(): HTMLInputElement {
    return document.querySelector('[data-branch-input] .oc-sdk-input') as HTMLInputElement;
  }

  /** 新建分支对话框输入值并派发 input 事件（Kit 受控输入需 dispatch 才触发 onChange） */
  function typeBranch(value: string): void {
    const input = branchInput();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** 新建分支对话框「创建后检出」复选框（Kit mountCheckbox） */
  function branchCheckoutCheck(): HTMLElement | null {
    return document.querySelector('[data-branch-checkout] .oc-sdk-check') as HTMLElement | null;
  }

  /** 点击新建分支对话框确定按钮（Kit mountButton） */
  function clickCreateOk(): void {
    (document.querySelector('[data-create-ok] .oc-sdk-btn') as HTMLElement).click();
  }

  /** 点击新建分支对话框取消按钮（Kit mountButton） */
  function clickCreateCancel(): void {
    (document.querySelector('[data-create-cancel] .oc-sdk-btn') as HTMLElement).click();
  }

  /** 新建分支对话框输入框节点（用于 focus/keydown 断言） */
  function branchInputNode(): HTMLInputElement {
    return branchInput();
  }

  /** 重置对话框确定按钮（dialogs.ts 统一实现，Kit mountButton） */
  function resetOkButton(): HTMLElement | null {
    return document.querySelector('[data-reset-ok] .oc-sdk-btn') as HTMLElement | null;
  }

  /** 重置对话框取消按钮（dialogs.ts 统一实现，Kit mountButton） */
  function resetCancelButton(): HTMLElement | null {
    return document.querySelector('[data-reset-cancel] .oc-sdk-btn') as HTMLElement | null;
  }

  /** 强制删除对话框确定按钮（Kit mountButton，destructive） */
  function deleteBranchOkButton(): HTMLButtonElement | null {
    return document.querySelector('[data-delete-branch-ok] .oc-sdk-btn') as HTMLButtonElement | null;
  }

  /** 强制删除对话框取消按钮（Kit mountButton） */
  function deleteBranchCancelButton(): HTMLElement | null {
    return document.querySelector('[data-delete-branch-cancel] .oc-sdk-btn') as HTMLElement | null;
  }

  /**
   * 打开批量提交右键菜单
   * @param hashes 选中的提交哈希
   * @param service 服务桩
   */
  function showContextMenuWithBatch(hashes: string[], service: ServiceClient): void {
    showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, hashes);
  }

  afterEach(() => {
    hideContextMenu();
    // 执行排队的 setTimeout(0)，让全局 click 关闭监听注册后自清理
    vi.runAllTimers();
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    vi.useRealTimers();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('showContextMenu 分支右键菜单', () => {
    it('派发 contextmenu 事件后应在指针位置渲染菜单与全部中文菜单项', () => {
      const service = createMockService();
      const trigger = document.createElement('div');
      document.body.appendChild(trigger);
      trigger.addEventListener('contextmenu', (e) => {
        showContextMenu(e as MouseEvent, branch, service, DIRECTORY);
      });

      trigger.dispatchEvent(createContextMenuEvent());

      const menu = getMenu();
      expect(menu.style.left).toBe('10px');
      expect(menu.style.top).toBe('10px');
      expectThemedClass(menu, 'gm-ctx-menu');
      expectNoHardcodedHex(menu);

      const labels = (Array.from(menu.children) as HTMLElement[])
        .filter(el => !isSep(el))
        .map(el => el.textContent);
      expect(labels).toEqual([
        '签出分支',
        '重命名分支',
        '合并到当前分支',
        '变基到此分支',
        '更新分支',
        '推送',
        '添加收藏',
        '删除分支',
      ]);
      // 3 条分隔线
      const separators = getSeps(menu);
      expect(separators).toHaveLength(3);
      expectThemedClass(separators[0], 'gm-ctx-sep');
    });

    it('删除分支项应显示为危险项，普通项与分隔线为默认样式（均由语义类表达）', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      const menu = getMenu();
      const dangerItem = findMenuItem(menu, '删除分支');
      const normalItem = findMenuItem(menu, '签出分支');

      expect(dangerItem).toBeTruthy();
      expect(dangerItem!.classList.contains('gm-ctx-item-danger')).toBe(true);
      expect(normalItem).toBeTruthy();
      expectThemedClass(normalItem!, 'gm-ctx-item');
    });

    it('悬停菜单项应显示高亮，移出后恢复（class 切换）', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      const item = findMenuItem(getMenu(), '签出分支')!;
      item.dispatchEvent(new MouseEvent('mouseenter'));
      expect(item.classList.contains('gm-ctx-item-hover')).toBe(true);

      item.dispatchEvent(new MouseEvent('mouseleave'));
      expect(item.classList.contains('gm-ctx-item-hover')).toBe(false);
    });

    it('点击签出分支应调用 checkoutBranch 并刷新分支列表后关闭菜单', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();

      expect(service.checkoutBranch).toHaveBeenCalledWith(DIRECTORY, 'dev');
      // 切换分支只做签出与本地数据刷新，不自动 pull / fetch
      expect(service.pull).not.toHaveBeenCalled();
      expect(service.fetch).not.toHaveBeenCalled();
      expect(service.getBranches).toHaveBeenCalledWith(DIRECTORY);
      expect(getState().branches).toEqual([
        { name: 'feature', isCurrent: false, isRemote: false },
      ]);
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('普通签出因未提交改动被拦截时应弹出智能签出确认框', async () => {
      const service = createMockService();
      vi.mocked(service.checkoutBranch).mockRejectedValueOnce(new Error(
        'Git 命令执行失败: checkout dev\nerror: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.\nAborting',
      ));
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();

      expect(document.getElementById('confirm-message')?.textContent).toContain('dev');
      expect(confirmOkButton()?.textContent).toBe('智能签出');
      expect(toastMock).not.toHaveBeenCalled();

      // 取消后不触发智能签出，也不弹失败提示
      confirmCancelButton()!.click();
      await flush();
      expect(service.smartCheckoutBranch).not.toHaveBeenCalled();
      expect(toastMock).not.toHaveBeenCalled();
      expect(document.getElementById('confirm-message')).toBeNull();
    });

    it('确认智能签出后应携带改动切换、刷新分支/提交并通知工作区刷新', async () => {
      const service = createMockService();
      vi.mocked(service.checkoutBranch).mockRejectedValueOnce(new Error(
        'error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.',
      ));
      const refreshListener = vi.fn();
      window.addEventListener(WORKSPACE_REFRESH_EVENT, refreshListener);
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();
      confirmOkButton()!.click();
      await flush();

      expect(service.smartCheckoutBranch).toHaveBeenCalledWith(DIRECTORY, 'dev');
      expect(service.getBranches).toHaveBeenCalledWith(DIRECTORY);
      expect(service.getLog).toHaveBeenCalled();
      expect(refreshListener).toHaveBeenCalledTimes(1);
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'success',
        message: '已签出 dev',
      }));
      window.removeEventListener(WORKSPACE_REFRESH_EVENT, refreshListener);
    });

    it('智能签出产生冲突时应提示冲突文件与保留的 stash', async () => {
      const service = createMockService();
      vi.mocked(service.checkoutBranch).mockRejectedValueOnce(new Error(
        'error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.',
      ));
      vi.mocked(service.smartCheckoutBranch).mockResolvedValueOnce({
        success: true,
        conflicts: ['a.txt', 'b.txt'],
        stashed: true,
        stashRef: 'abcdef1234567890',
      });
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();
      confirmOkButton()!.click();
      await flush();

      const call = toastMock.mock.calls.find((args) => (args[0] as { kind?: string }).kind === 'error');
      expect(call).toBeTruthy();
      const toast = call![0] as { message: string; copy?: boolean };
      expect(toast.message).toContain('dev');
      expect(toast.message).toContain('2 个文件');
      expect(toast.message).toContain('a.txt');
      expect(toast.message).toContain('abcdef12');
      expect(toast.copy).toBe(true);
    });

    it('未跟踪文件冲突不应弹出智能签出确认框', async () => {
      const service = createMockService();
      vi.mocked(service.checkoutBranch).mockRejectedValueOnce(new Error(
        'error: The following untracked working tree files would be overwritten by checkout:\n\tnew.txt\nPlease move or remove them before you switch branches.',
      ));
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();

      expect(document.getElementById('confirm-message')).toBeNull();
      expect(service.smartCheckoutBranch).not.toHaveBeenCalled();
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: expect.stringContaining('未跟踪'),
      }));
    });

    it('点击合并到当前分支应调用 mergeBranch', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '合并到当前分支')!.click();
      await flush();

      expect(service.mergeBranch).toHaveBeenCalledWith(DIRECTORY, 'dev');
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('点击变基到此分支应调用 rebaseBranch', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '变基到此分支')!.click();
      await flush();

      expect(service.rebaseBranch).toHaveBeenCalledWith(DIRECTORY, 'dev');
    });

    it('点击更新分支与推送应分别调用 updateBranches 与 push', async () => {
      const service = createMockService();
      setState(s => { s.branches = [{ ...branch, upstream: 'origin/dev' }]; });
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      findMenuItem(getMenu(), '更新分支')!.click();
      await flush();

      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      findMenuItem(getMenu(), '推送')!.click();
      await flush();

      expect(service.updateBranches).toHaveBeenCalledWith(DIRECTORY, ['dev'], 'auto');
      expect(service.push).toHaveBeenCalledWith(DIRECTORY);
    });

    it('更新产生冲突时应弹出冲突文件列表对话框并可放弃合并', async () => {
      const service = createMockService();
      setState(s => { s.branches = [{ ...branch, upstream: 'origin/dev' }]; });
      vi.mocked(service.updateBranches).mockResolvedValue({
        results: [{
          branch: 'dev',
          status: 'failed',
          location: 'current',
          method: 'merge',
          reason: 'conflict',
          conflicts: ['a.ts', 'dir/b.ts'],
        }],
      });
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '更新分支')!.click();
      await flush(40);

      const rows = Array.from(document.querySelectorAll('.gm-conflict-row .gm-conflict-path'));
      expect(rows.map(row => row.textContent)).toEqual(['a.ts', 'dir/b.ts']);

      const abortButton = document.querySelector('[data-conflict-abort] .oc-sdk-btn') as HTMLButtonElement;
      expect(abortButton).toBeTruthy();
      abortButton.click();
      await flush(40);

      expect(service.abortMerge).toHaveBeenCalledWith(DIRECTORY);
      expect(document.querySelector('[data-conflict-abort]')).toBeNull();
    });

    it('合并产生冲突时也应弹出冲突对话框', async () => {
      const service = createMockService();
      vi.mocked(service.mergeBranch).mockRejectedValue(new Error('CONFLICT (content): Merge conflict in src/x.ts'));
      vi.mocked(service.getWorkspaceStatus).mockResolvedValue({
        currentBranch: 'main',
        hasCommits: true,
        upstream: null,
        remotes: [],
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        conflicted: ['src/x.ts'],
      });
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '合并到当前分支')!.click();
      await flush(40);

      expect(document.querySelectorAll('.gm-conflict-row')).toHaveLength(1);
      expect(document.querySelector('.gm-conflict-row .gm-conflict-path')?.textContent).toBe('src/x.ts');
    });

    it('工作区状态读取失败时应从 git 错误输出解析冲突文件', async () => {
      const service = createMockService();
      vi.mocked(service.rebaseBranch).mockRejectedValue(new Error(
        'error: CONFLICT (content): Merge conflict in package.json\nerror: CONFLICT (modify/delete): old.txt deleted in HEAD',
      ));
      vi.mocked(service.getWorkspaceStatus).mockRejectedValue(new Error('status failed'));
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '变基到此分支')!.click();
      await flush(40);

      expect(document.querySelector('.gm-conflict-row .gm-conflict-path')?.textContent).toBe('package.json');
    });

    it('isMergeConflictFailure 应识别冲突与未合并文件错误', () => {
      expect(isMergeConflictFailure('CONFLICT (content): Merge conflict in a.ts')).toBe(true);
      expect(isMergeConflictFailure('Pulling is not possible because you have unmerged files.')).toBe(true);
      expect(isMergeConflictFailure('存在合并冲突')).toBe(true);
      expect(isMergeConflictFailure('fatal: could not read Username')).toBe(false);
    });

    it('点击添加收藏应切换 favorites 并写入扩展存储', async () => {
      const service = createMockService();
      vi.mocked(host.storage.set).mockClear();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '添加收藏')!.click();
      await flush();

      expect(getState().favorites.has('dev')).toBe(true);
      expect(vi.mocked(host.storage.set)).toHaveBeenCalledWith(expect.stringMatching(/^favorites:/), ['dev']);
    });

    it('已收藏分支应显示取消收藏并可取消', async () => {
      const service = createMockService();
      vi.mocked(host.storage.set).mockClear();
      setState(s => {
        s.favorites = new Set(['dev']);
      });

      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      const item = findMenuItem(getMenu(), '取消收藏');
      expect(item).toBeTruthy();

      item!.click();
      await flush();

      expect(getState().favorites.has('dev')).toBe(false);
      expect(vi.mocked(host.storage.set)).toHaveBeenCalledWith(expect.stringMatching(/^favorites:/), []);
    });

    it('点击删除分支应直接调用 deleteBranch，不调用 confirm、不打开对话框', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      // 对齐 IDEA：无原生 confirm、无自定义确认对话框，点菜单即直接删除
      expect(confirmMock).not.toHaveBeenCalled();
      expect(service.deleteBranch).toHaveBeenCalledWith(DIRECTORY, 'dev');
      expect(deleteBranchOkButton()).toBeNull();
      expect(document.getElementById('delete-branch-message')).toBeNull();
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('多选分支后右键删除应删除全部选中分支（回归：此前只删右键的那一个）', async () => {
      const service = createMockService();
      // 模拟 Cmd 多选：selectedBranches 里有两个分支，右键落在其中一个上
      setState(s => {
        s.branches = [
          { name: 'dev', isCurrent: false, isRemote: false },
          { name: 'feat-a', isCurrent: false, isRemote: false },
          { name: 'feat-b', isCurrent: false, isRemote: false },
        ];
        s.selectedBranches = new Set(['feat-a', 'feat-b']);
        s.selectedBranch = null;
      });

      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      findMenuItem(getMenu(), '删除分支')!.click();
      // 批量删除先弹出确认框
      expect(document.getElementById('confirm-message')?.textContent).toContain('2');
      clickConfirmOk();
      await flush();

      // 关键断言：两个分支都要被删，而不只是右键的 dev
      const deleted = vi.mocked(service.deleteBranch).mock.calls.map(c => c[1]);
      expect(deleted).toContain('feat-a');
      expect(deleted).toContain('feat-b');
      expect(deleted).not.toContain('dev');
      // 删除后清空多选集合
      expect(getState().selectedBranches.size).toBe(0);
    });

    it('多选包含当前分支时删除项应禁用', async () => {
      const service = createMockService();
      setState(s => {
        s.branches = [
          { name: 'dev', isCurrent: true, isRemote: false },
          { name: 'feat-a', isCurrent: false, isRemote: false },
        ];
        s.selectedBranches = new Set(['dev', 'feat-a']);
        s.selectedBranch = null;
      });

      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      const item = findMenuItem(getMenu(), '删除分支');
      expect(item).toBeTruthy();
      // 对齐 IDEA：含当前分支时动作置灰，点击不执行
      expect(item!.classList.contains('gm-ctx-item-disabled')).toBe(true);
      item!.click();
      await flush();
      expect(service.deleteBranch).not.toHaveBeenCalled();
    });

    it('删除成功应出现 IDEA 式通知卡片（正文 + 还原/删除跟踪两条动作链接）并刷新分支列表', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      const card = document.getElementById(NOTIFY_ID);
      expect(card).toBeTruthy();
      expect(card!.textContent).toContain('已删除的分支: dev');
      expect(Array.from(card!.querySelectorAll('button')).map(a => a.textContent))
        .toEqual(['还原', '删除跟踪的分支']);

      expect(service.getBranches).toHaveBeenCalledWith(DIRECTORY);
      expect(getState().branches).toEqual([
        { name: 'feature', isCurrent: false, isRemote: false },
      ]);
      // 成功提示已由通知卡片取代：不发任何 toast
      expect(host.toast).not.toHaveBeenCalled();
    });

    it('当前分支的删除项应禁用（样式置灰），点击与悬停都无响应', async () => {
      const currentBranch: Branch = { name: 'main', isCurrent: true, isRemote: false };
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), currentBranch, service, DIRECTORY);

      const item = findMenuItem(getMenu(), '删除分支')!;
      expect(item.classList.contains('gm-ctx-item-disabled')).toBe(true);

      // 悬停不高亮（跳过禁用项）
      item.dispatchEvent(new MouseEvent('mouseenter'));
      expect(item.classList.contains('gm-ctx-item-hover')).toBe(false);

      // 点击不执行动作、不打开对话框、不关闭菜单（回归：委托处理曾漏检 disabled）
      item.click();
      await flush();
      expect(service.deleteBranch).not.toHaveBeenCalled();
      expect(deleteBranchOkButton()).toBeNull();
      expect(document.getElementById('git-context-menu')).toBeTruthy();
    });

    it('deleteBranch reject NOT_MERGED 时应打开强制删除对话框（打开即 force 模式，不弹两次、不自动重发）', async () => {
      const service = createMockService();
      vi.mocked(service.deleteBranch).mockRejectedValueOnce(
        new Error(JSON.stringify({ code: 'NOT_MERGED', message: 'not merged' }))
      );
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      // 打开即强制模式：正文与按钮直接是 force 文案，且仅弹一次
      expect(document.getElementById('delete-branch-message')!.textContent)
        .toBe('分支 dev 尚未合并到当前分支，强制删除将丢失其上的提交。');
      expect(deleteBranchOkButton()!.textContent).toBe('强制删除');
      expect(document.querySelectorAll('[data-delete-branch-ok] .oc-sdk-btn')).toHaveLength(1);
      expect(deleteBranchOkButton()!.disabled).toBe(false);
      // 直接删除只发起了 1 次，未自动重发；尚未成功也未发通知
      expect(service.deleteBranch).toHaveBeenCalledTimes(1);
      expect(document.getElementById(NOTIFY_ID)).toBeNull();
    });

    it('强制对话框确认应以 force=true 删除并发出通知卡片', async () => {
      const service = createMockService();
      vi.mocked(service.deleteBranch).mockRejectedValueOnce(
        new Error(JSON.stringify({ code: 'NOT_MERGED', message: 'not merged' }))
      );
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();
      deleteBranchOkButton()!.click();
      await flush();

      expect(service.deleteBranch).toHaveBeenNthCalledWith(1, DIRECTORY, 'dev');
      expect(service.deleteBranch).toHaveBeenNthCalledWith(2, DIRECTORY, 'dev', true);
      // 对话框关闭，通知照发（与直接删除成功同一条链路）
      expect(deleteBranchOkButton()).toBeNull();
      expect(document.getElementById(NOTIFY_ID)!.textContent).toContain('已删除的分支: dev');
      expect(getState().branches).toEqual([
        { name: 'feature', isCurrent: false, isRemote: false },
      ]);
    });

    it('强制对话框点取消应关闭且不再调用 service.deleteBranch', async () => {
      const service = createMockService();
      vi.mocked(service.deleteBranch).mockRejectedValueOnce(
        new Error(JSON.stringify({ code: 'NOT_MERGED', message: 'not merged' }))
      );
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();
      deleteBranchCancelButton()!.click();
      await flush();

      // 取消后不再删除：仅剩最初的直接删除调用，且不发通知
      expect(service.deleteBranch).toHaveBeenCalledTimes(1);
      expect(deleteBranchOkButton()).toBeNull();
      expect(document.getElementById(NOTIFY_ID)).toBeNull();
    });

    it('点击通知「还原」应调用 restoreBranch、刷新分支列表并显示还原成功提示', async () => {
      const service = createMockService();
      vi.mocked(service.getBranches).mockResolvedValue([
        { name: 'dev', isCurrent: true, isRemote: false },
      ]);
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();
      findNotifyLink('还原')!.click();
      await flush();

      expect(service.restoreBranch).toHaveBeenCalledWith(DIRECTORY, 'dev', 'abc123', {
        remote: 'origin',
        branch: 'dev',
      });
      // 删除刷新 + 还原刷新共两次
      expect(service.getBranches).toHaveBeenCalledTimes(2);
      expect(getState().branches).toEqual([
        { name: 'dev', isCurrent: true, isRemote: false },
      ]);
      expect(host.toast).toHaveBeenCalledTimes(1);
      const request = vi.mocked(host.toast).mock.calls[0][0];
      expect(request.kind).toBe('success');
      expect(String(request.message)).toContain('dev');
      // 还原成功后卡片关闭
      expect(document.getElementById(NOTIFY_ID)).toBeNull();
    });

    it('点击通知「删除跟踪的分支」应调用 deleteRemoteBranch', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();
      findNotifyLink('删除跟踪的分支')!.click();
      await flush();

      expect(service.deleteRemoteBranch).toHaveBeenCalledWith(DIRECTORY, 'origin', 'dev');
      expect(document.getElementById(NOTIFY_ID)).toBeNull();
    });

    it('删除远程分支（kind=remote）时通知卡片应无动作链接', async () => {
      const service = createMockService();
      vi.mocked(service.deleteBranch).mockResolvedValue({
        success: true,
        kind: 'remote',
        tip: 'abc123',
        upstream: null,
        canDeleteTracking: false,
      });
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      const card = document.getElementById(NOTIFY_ID);
      expect(card).toBeTruthy();
      expect(card!.textContent).toContain('已删除的分支: dev');
      expect(card!.querySelectorAll('button')).toHaveLength(0);
      expect(findNotifyLink('还原')).toBeUndefined();
      expect(findNotifyLink('删除跟踪的分支')).toBeUndefined();
    });

    it('deleteBranch reject NOT_FOUND 时应弹错误 toast（branch.notFound）且不打开对话框', async () => {
      const service = createMockService();
      vi.mocked(service.deleteBranch).mockRejectedValueOnce(
        new Error(JSON.stringify({ code: 'NOT_FOUND', message: 'no such branch' }))
      );
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      expect(host.toast).toHaveBeenCalledTimes(1);
      const request = vi.mocked(host.toast).mock.calls[0][0];
      expect(request.kind).toBe('error');
      expect(String(request.message)).toBe('分支 dev 不存在');
      expect(deleteBranchOkButton()).toBeNull();
      expect(document.getElementById(NOTIFY_ID)).toBeNull();

      // 失败输出 [context-menu] JSON 日志
      const debugCall = vi.mocked(console.debug).mock.calls.find(
        c => typeof c[0] === 'string' && c[0].includes('branch_delete_failed')
      );
      expect(debugCall).toBeTruthy();
      expect(JSON.parse(String(debugCall![0])))
        .toMatchObject({ prefix: '[context-menu]', branch: 'dev', code: 'NOT_FOUND' });
    });

    it('deleteBranch reject GIT_ERROR 时应弹错误 toast（deleteFailed 前缀 + 原始 message）', async () => {
      const service = createMockService();
      vi.mocked(service.deleteBranch).mockRejectedValueOnce(
        new Error(JSON.stringify({ code: 'GIT_ERROR', message: "error: cannot delete branch 'dev'" }))
      );
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      expect(host.toast).toHaveBeenCalledTimes(1);
      const request = vi.mocked(host.toast).mock.calls[0][0];
      expect(request.kind).toBe('error');
      expect(String(request.message)).toBe('删除分支失败');
      expect(String((request.copy as { text: string }).text)).toContain("cannot delete branch 'dev'");
      expect(deleteBranchOkButton()).toBeNull();
    });

    it('deleteBranch reject 非 JSON（网络层等）时应按 deleteFailed 前缀原样透出', async () => {
      const service = createMockService();
      vi.mocked(service.deleteBranch).mockRejectedValueOnce(new Error('网络连接中断'));
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      expect(host.toast).toHaveBeenCalledTimes(1);
      const request = vi.mocked(host.toast).mock.calls[0][0];
      expect(request.kind).toBe('error');
      expect(String(request.message)).toBe('删除分支失败');
      expect(request.copy).toEqual({ text: '网络连接中断' });
      expect(deleteBranchOkButton()).toBeNull();
    });

    it('删除成功但刷新分支列表失败时通知照发，仅记日志且不显示错误', async () => {
      const service = createMockService();
      vi.mocked(service.getBranches).mockRejectedValueOnce(new Error('刷新失败'));
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();

      // 删除成功事实优先：通知照发、不弹任何错误 toast
      expect(document.getElementById(NOTIFY_ID)).toBeTruthy();
      expect(host.toast).not.toHaveBeenCalled();
      const errorCall = vi.mocked(console.error).mock.calls.find(
        c => typeof c[0] === 'string' && c[0].includes('branch_delete_refresh_error')
      );
      expect(errorCall).toBeTruthy();
      const payload = JSON.parse(String(errorCall![0]));
      expect(payload.prefix).toBe('[context-menu]');
      expect(payload.branch).toBe('dev');
    });

    it('删除的是选中分支时应清空 selectedBranch，还原回调后恢复', async () => {
      const service = createMockService();
      setState(s => { s.selectedBranch = branch; });
      vi.mocked(service.getBranches).mockResolvedValue([
        { name: 'dev', isCurrent: true, isRemote: false },
      ]);
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '删除分支')!.click();
      await flush();
      expect(getState().selectedBranch).toBeNull();

      findNotifyLink('还原')!.click();
      await flush();

      expect(service.restoreBranch).toHaveBeenCalledWith(DIRECTORY, 'dev', 'abc123', {
        remote: 'origin',
        branch: 'dev',
      });
      expect(getState().selectedBranch?.name).toBe('dev');
    });

    it('点击重命名分支应打开重命名对话框', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      findMenuItem(getMenu(), '重命名分支')!.click();
      await flush();

      const input = renameInput();
      expect(input).toBeTruthy();
      expect(input.value).toBe('dev');
      // 菜单已关闭
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('点击分隔线不应关闭菜单', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      vi.runAllTimers();

      const menu = getMenu();
      const separator = getSeps(menu)[0];
      separator.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(document.getElementById('git-context-menu')).toBeTruthy();
    });

    it('点击菜单外部应关闭菜单', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      // 触发 setTimeout(0) 注册全局 click 关闭监听
      vi.runAllTimers();
      expect(document.getElementById('git-context-menu')).toBeTruthy();

      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('重复打开菜单应只保留一个菜单', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      expect(document.querySelectorAll('#git-context-menu')).toHaveLength(1);
    });

    it('hideContextMenu 应移除菜单且无菜单时安全', () => {
      const service = createMockService();
      expect(() => hideContextMenu()).not.toThrow();

      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      hideContextMenu();

      expect(document.getElementById('git-context-menu')).toBeNull();
    });
  });

  describe('分支更新与拉取到当前分支', () => {
    const localWithUpstream: Branch = {
      name: 'dev',
      isCurrent: false,
      isRemote: false,
      upstream: 'origin/dev',
    };

    it('resolveUpdateTargets 多选只保留本地且有 upstream 的分支', () => {
      const branches: Branch[] = [
        { name: 'dev', isCurrent: true, isRemote: false, upstream: 'origin/dev' },
        { name: 'feat', isCurrent: false, isRemote: false, upstream: 'origin/feat' },
        { name: 'local', isCurrent: false, isRemote: false },
        { name: 'origin/dev', isCurrent: false, isRemote: true, remote: 'origin' },
      ];
      expect(resolveUpdateTargets(branches, branches[0]!, new Set(['feat', 'origin/dev'])))
        .toMatchObject({ kind: 'ok', targets: [expect.objectContaining({ name: 'feat' })] });
      expect(resolveUpdateTargets(branches, branches[2]!, new Set()))
        .toEqual({ kind: 'no-upstream', targets: [] });
    });

    it('无 upstream 的本地分支更新项禁用并带原因 title，点击不执行', async () => {
      const service = createMockService();
      const local: Branch = { name: 'local', isCurrent: false, isRemote: false };
      setState(s => { s.branches = [local]; });
      showContextMenu(createContextMenuEvent(), local, service, DIRECTORY);
      const item = findMenuItem(getMenu(), '更新分支')!;
      expect(item.classList.contains('gm-ctx-item-disabled')).toBe(true);
      expect(item.title).toBe('该分支未配置上游分支');
      item.click();
      await flush();
      expect(service.updateBranches).not.toHaveBeenCalled();
    });

    it('多选批量更新显示数量并传入全部目标', async () => {
      const service = createMockService();
      const branches: Branch[] = [
        { name: 'feat-a', isCurrent: false, isRemote: false, upstream: 'origin/feat-a' },
        { name: 'feat-b', isCurrent: false, isRemote: false, upstream: 'origin/feat-b' },
        { name: 'main', isCurrent: true, isRemote: false, upstream: 'origin/main' },
      ];
      setState(s => { s.branches = branches; s.selectedBranches = new Set(['feat-a', 'feat-b']); });
      vi.mocked(service.updateBranches).mockResolvedValue({
        results: [
          { branch: 'feat-a', status: 'updated', location: 'ref', method: 'merge' },
          { branch: 'feat-b', status: 'up-to-date', location: 'ref', method: 'merge' },
        ],
      });
      showContextMenu(createContextMenuEvent(), branches[0]!, service, DIRECTORY);
      findMenuItem(getMenu(), '更新选中的 2 个分支')!.click();
      await flush(40);
      expect(service.updateBranches).toHaveBeenCalledWith(DIRECTORY, ['feat-a', 'feat-b'], 'auto');
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'success',
        message: expect.stringContaining('2'),
      }));
    });

    it('更新项在其它 worktree 检出时显示路径 title', () => {
      const service = createMockService();
      const wtBranch: Branch = {
        name: 'feature',
        isCurrent: false,
        isRemote: false,
        upstream: 'origin/feature',
        worktreePath: '/wt/feature',
      };
      setState(s => { s.branches = [wtBranch]; });
      showContextMenu(createContextMenuEvent(), wtBranch, service, DIRECTORY);
      const item = findMenuItem(getMenu(), '更新分支')!;
      expect(item.title).toContain('/wt/feature');
    });

    it('更新结果含 rebase 冲突时显示继续/放弃按钮，继续变基调 rebaseContinue', async () => {
      const service = createMockService();
      const local = { ...localWithUpstream, isCurrent: true };
      setState(s => { s.branches = [local]; });
      vi.mocked(service.updateBranches).mockResolvedValue({
        results: [{
          branch: 'dev',
          status: 'failed',
          location: 'current',
          method: 'rebase',
          reason: 'conflict',
          conflicts: ['a.ts'],
        }],
      });
      showContextMenu(createContextMenuEvent(), local, service, DIRECTORY);
      findMenuItem(getMenu(), '更新分支')!.click();
      await flush(40);
      expect(document.querySelector('[data-conflict-continue] .oc-sdk-btn')).toBeTruthy();
      const continueBtn = document.querySelector('[data-conflict-continue] .oc-sdk-btn') as HTMLButtonElement;
      continueBtn.click();
      await flush(40);
      expect(service.rebaseContinue).toHaveBeenCalledWith(DIRECTORY);
      expect(document.querySelector('[data-conflict-continue]')).toBeNull();
    });

    it('远程分支提供 Pull into 当前分支的 Merge/Rebase，点击调用 pullIntoCurrent', async () => {
      const service = createMockService();
      const branches: Branch[] = [
        { name: 'main', isCurrent: true, isRemote: false, upstream: 'origin/main' },
        { name: 'origin/feature', isCurrent: false, isRemote: true, remote: 'origin' },
      ];
      setState(s => { s.branches = branches; });
      showContextMenu(createContextMenuEvent(), branches[1]!, service, DIRECTORY);
      const mergeItem = findMenuItem(getMenu(), '使用合并拉取到 main')!;
      const rebaseItem = findMenuItem(getMenu(), '使用变基拉取到 main')!;
      expect(mergeItem).toBeTruthy();
      expect(rebaseItem).toBeTruthy();
      vi.mocked(service.pullIntoCurrent).mockResolvedValue({
        results: [{ branch: 'main', status: 'updated', location: 'current', method: 'rebase' }],
      });
      rebaseItem.click();
      await flush(40);
      expect(service.pullIntoCurrent).toHaveBeenCalledWith(DIRECTORY, 'origin', 'feature', 'rebase');
    });

    it('分离 HEAD 时远程分支 Pull into 项禁用并带原因 title', () => {
      const service = createMockService();
      const remoteBranch: Branch = { name: 'origin/feature', isCurrent: false, isRemote: true, remote: 'origin' };
      setState(s => {
        s.branches = [{ name: 'HEAD', isCurrent: false, isRemote: false }, remoteBranch];
      });
      showContextMenu(createContextMenuEvent(), remoteBranch, service, DIRECTORY);
      const item = findMenuItem(getMenu(), '使用合并拉取到 HEAD')!;
      expect(item.classList.contains('gm-ctx-item-disabled')).toBe(true);
      expect(item.title).toBe('当前为分离 HEAD，请先切换到分支');
    });
    it('更新拉取失败时只展示友好原因，原始 SSH 错误仅保留在复制内容', async () => {
      const service = createMockService();
      const local = { ...localWithUpstream, isCurrent: true };
      setState(s => { s.branches = [local]; });
      const raw = 'Connection closed by UNKNOWN port 65535\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights';
      vi.mocked(service.updateBranches).mockResolvedValue({
        results: [{
          branch: 'dev',
          status: 'failed',
          location: 'current',
          method: 'merge',
          reason: 'fetch-failed',
          message: raw,
        }],
      });
      showContextMenu(createContextMenuEvent(), local, service, DIRECTORY);
      findMenuItem(getMenu(), '更新分支')!.click();
      await flush(40);
      const call = toastMock.mock.calls.find(args => (args[0] as { kind?: string }).kind === 'error');
      expect(call).toBeTruthy();
      const toast = call![0] as { message: string; copy: unknown };
      expect(toast.message).toBe('获取 dev 的远程更新失败: 无法访问远程仓库，请检查网络、SSH 密钥/凭据和仓库地址');
      expect(toast.message).not.toContain('Connection closed');
      expect(toast.copy).toEqual({ text: raw });
    });

    it('并发更新冲突错误返回友好提示而不是原始 JSON', async () => {
      const service = createMockService();
      const local = { ...localWithUpstream, isCurrent: true };
      setState(s => { s.branches = [local]; });
      vi.mocked(service.updateBranches).mockRejectedValue(new Error(JSON.stringify({
        code: 'UPDATE_IN_PROGRESS',
        message: 'Another branch update is already running for this repository.',
      })));
      showContextMenu(createContextMenuEvent(), local, service, DIRECTORY);
      findMenuItem(getMenu(), '更新分支')!.click();
      await flush(40);
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: '该仓库正在执行分支更新，请稍候再试',
        copy: { text: expect.stringContaining('UPDATE_IN_PROGRESS') },
      }));
    });
  });

  describe('showCommitContextMenu 单提交菜单', () => {
    it('应在指针位置渲染单提交菜单项与分隔线', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      const menu = getMenu();
      expect(menu.style.left).toBe('10px');
      expect(menu.style.top).toBe('10px');

      const labels = getItems(menu).map(el => el.textContent);
      // 顺序对齐 IDEA 提交右键菜单：复制 → Cherry-pick/比较 → Reset/Revert
      // → 撤销/编辑/删除 → 推送至此 → 分支/标签
      expect(labels).toEqual([
        '复制提交哈希',
        'Cherry-pick',
        '与本地比较',
        '将当前分支重置到此处',
        '回滚提交',
        '撤销提交',
        '编辑提交信息',
        '从此处开始交互式变基…',
        '删除提交',
        '推送此前所有提交',
        '新建分支',
        '新建标签',
      ]);
      const separators = getSeps(menu);
      expect(separators).toHaveLength(5);
    });

    it('点击复制提交哈希应写入剪贴板', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), '复制提交哈希')!.click();
      await flush();

      expect(writeClipboardMock).toHaveBeenCalledWith('abc123');
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('点击 Cherry-pick 应调用 service.cherryPick', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), 'Cherry-pick')!.click();
      await flush();

      expect(service.cherryPick).toHaveBeenCalledWith(DIRECTORY, 'abc123');
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('点击回滚提交应调用 service.revert', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), '回滚提交')!.click();
      await flush();

      expect(service.revert).toHaveBeenCalledWith(DIRECTORY, 'abc123');
    });

    it('点击与本地比较应调用 diffVsLocal 并更新 diffs 后关闭菜单', async () => {
      const service = createMockService();
      const sampleDiff: FileDiff = { path: 'src/app.ts', additions: 2, deletions: 1, lines: [] };
      vi.mocked(service.diffVsLocal).mockResolvedValue([sampleDiff]);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), '与本地比较')!.click();
      await flush();

      expect(service.diffVsLocal).toHaveBeenCalledWith(DIRECTORY, 'abc123');
      expect(getState().diffs).toEqual([sampleDiff]);
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('点击重置应打开对话框并按默认 mixed 模式执行', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), '将当前分支重置到此处')!.click();
      await flush();

      const okButton = resetOkButton();
      expect(okButton).toBeTruthy();

      okButton!.click();
      await flush();

      expect(service.reset).toHaveBeenCalledWith(DIRECTORY, 'abc123', 'mixed');
      // 对话框已关闭
      expect(resetOkButton()).toBeNull();
    });

    it('点击新建分支应打开对话框并创建分支后刷新列表', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), '新建分支')!.click();
      await flush();

      const input = branchInputNode();
      expect(input).toBeTruthy();

      typeBranch('feature/x');
      clickCreateOk();
      await flush();

      expect(service.checkoutNewBranch).toHaveBeenCalledWith(DIRECTORY, 'feature/x', 'abc123');
      expect(getState().branches).toEqual([
        { name: 'feature', isCurrent: false, isRemote: false },
      ]);
      expect(branchInputNode()).toBeNull();
    });

    it('点击新建标签应打开输入对话框、创建 git 标签并刷新提交列表', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), '新建标签')!.click();
      await flush();

      const input = document.querySelector('[data-prompt-index="0"] .oc-sdk-input') as HTMLInputElement;
      expect(input).toBeTruthy();
      input.value = 'v1.0';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      (document.querySelector('[data-prompt-ok] .oc-sdk-btn') as HTMLButtonElement).click();
      await flush();

      expect(service.createTag).toHaveBeenCalledWith(DIRECTORY, 'v1.0', 'abc123');
      expect(service.getTags).toHaveBeenCalledWith(DIRECTORY);
      expect(getState().tags).toEqual([{ name: 'v1.0', commit: 'abc123' }]);
      expect(host.toast).toHaveBeenCalledWith({ kind: 'success', message: '已创建标签 v1.0' });
      expect(service.getLog).toHaveBeenCalled();
      expect(document.querySelector('[data-prompt-ok]')).toBeNull();
    });

    it('新建标签失败时应提示错误而不更新标签状态', async () => {
      const service = createMockService();
      vi.mocked(service.createTag).mockRejectedValueOnce(new Error('tag already exists'));
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      findMenuItem(getMenu(), '新建标签')!.click();
      await flush();

      const input = document.querySelector('[data-prompt-index="0"] .oc-sdk-input') as HTMLInputElement;
      input.value = 'v1.0';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      (document.querySelector('[data-prompt-ok] .oc-sdk-btn') as HTMLButtonElement).click();
      await flush();

      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: expect.stringContaining('创建标签失败'),
      }));
      expect(getState().tags).toEqual([]);
    });

    it('点击分隔线不应关闭单提交菜单', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      vi.runAllTimers();

      const menu = getMenu();
      const separator = getSeps(menu)[0];
      separator.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(document.getElementById('git-context-menu')).toBeTruthy();
    });

    it('点击菜单外部应关闭单提交菜单', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      vi.runAllTimers();

      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(document.getElementById('git-context-menu')).toBeNull();
    });
  });

  describe('showCommitContextMenu 批量菜单', () => {
    /** 批量选中的提交哈希（旧→新） */
    const batchHashes = ['h1', 'h2', 'h3'];

    it('batchHashes 多于 1 个时应渲染批量菜单与禁用首项', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, batchHashes);

      const menu = getMenu();
      const labels = getItems(menu).map(el => el.textContent);
      expect(labels).toEqual([
        '已选中 3 个提交',
        '复制哈希列表',
        'Cherry-pick 全部 (3)',
        'Revert 全部 (3)',
      ]);
      // 仅 1 条分隔线
      expect(getSeps(menu)).toHaveLength(1);

      // 首项为禁用态
      const disabledItem = findMenuItem(menu, '已选中 3 个提交')!;
      expect(disabledItem.classList.contains('gm-ctx-item-disabled')).toBe(true);
    });

    it('点击复制哈希列表应按换行拼接写入剪贴板', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, batchHashes);

      findMenuItem(getMenu(), '复制哈希列表')!.click();
      await flush();

      expect(writeClipboardMock).toHaveBeenCalledWith('h1\nh2\nh3');
    });

    it('确认后点击 Cherry-pick 全部应逐个调用 service.cherryPick', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, batchHashes);

      findMenuItem(getMenu(), 'Cherry-pick 全部 (3)')!.click();
      await flush();
      // 确认对话框应已渲染
      expect(confirmOkButton()).toBeTruthy();
      clickConfirmOk();
      await flush();

      expect(service.cherryPick).toHaveBeenCalledTimes(3);
      expect(service.cherryPick).toHaveBeenNthCalledWith(1, DIRECTORY, 'h1');
      expect(service.cherryPick).toHaveBeenNthCalledWith(2, DIRECTORY, 'h2');
      expect(service.cherryPick).toHaveBeenNthCalledWith(3, DIRECTORY, 'h3');
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('取消确认时不应执行批量 Cherry-pick', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, batchHashes);

      findMenuItem(getMenu(), 'Cherry-pick 全部 (3)')!.click();
      await flush();
      // 点击取消
      const cancel = confirmCancelButton();
      expect(cancel).toBeTruthy();
      cancel?.click();
      await flush();

      expect(service.cherryPick).not.toHaveBeenCalled();
    });

    it('确认后点击 Revert 全部应逐个调用 service.revert', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, batchHashes);

      findMenuItem(getMenu(), 'Revert 全部 (3)')!.click();
      await flush();
      expect(document.getElementById('confirm-message')?.textContent).toContain('确定对 3 个提交执行 Revert 吗？');
      clickConfirmOk();
      await flush();

      expect(service.revert).toHaveBeenCalledTimes(3);
      expect(service.revert).toHaveBeenNthCalledWith(1, DIRECTORY, 'h1');
      expect(service.revert).toHaveBeenNthCalledWith(3, DIRECTORY, 'h3');
    });

    it('点击菜单外部应关闭批量菜单', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, batchHashes);
      vi.runAllTimers();

      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('batchHashes 只有 1 个时应回退为单提交菜单', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, ['h1']);

      const labels = getItems(getMenu()).map(el => el.textContent);
      expect(labels).toContain('复制提交哈希');
      expect(labels).not.toContain('已选中 1 个提交');
    });
  });

  describe('主题化样式细节', () => {
    it('分支菜单容器、菜单项与分隔线应应用语义类，不含硬编码色值', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      const menu = getMenu();
      expectThemedClass(menu, 'gm-ctx-menu');
      expectNoHardcodedHex(menu);

      const item = findMenuItem(menu, '签出分支')!;
      expectThemedClass(item, 'gm-ctx-item');

      const sep = getSeps(menu)[0];
      expectThemedClass(sep, 'gm-ctx-sep');
    });

    it('单提交菜单的菜单项与分隔线应应用语义类', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      const menu = getMenu();
      const item = findMenuItem(menu, '复制提交哈希')!;
      expectThemedClass(item, 'gm-ctx-item');

      const sep = getSeps(menu)[0];
      expectThemedClass(sep, 'gm-ctx-sep');
    });
  });

  describe('失败路径日志', () => {
    it('分支菜单各项操作失败时应输出结构化日志并弹出错误提示', async () => {
      const err = new Error('模拟服务失败');
      const cases: Array<{ label: string; method: string; action: string }> = [
        { label: '签出分支', method: 'checkoutBranch', action: 'checkout' },
        { label: '合并到当前分支', method: 'mergeBranch', action: 'merge' },
        { label: '变基到此分支', method: 'rebaseBranch', action: 'rebase' },
        { label: '更新分支', method: 'updateBranches', action: 'branch_update' },
        { label: '推送', method: 'push', action: 'push' },
      ];

      for (const c of cases) {
        const service = createMockService();
        setState(s => { s.branches = [{ ...branch, upstream: 'origin/dev' }]; });
        const failing = vi.fn().mockRejectedValue(err);
        (service as unknown as Record<string, typeof failing>)[c.method] = failing;
        toastMock.mockClear();

        showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
        findMenuItem(getMenu(), c.label)!.click();
        await flush();

        // 失败必须让用户可见：结构化日志 + error toast（原先仅 console.error 导致「点击无反应」）
        const log = vi.mocked(console.error).mock.calls
          .map(call => String(call[0]))
          .find(m => m.includes(`${c.action}_error`));
        expect(log, `${c.label} 应输出 ${c.action}_error 日志`).toBeTruthy();
        expect(toastMock, `${c.label} 应弹出错误提示`).toHaveBeenCalledWith(
          expect.objectContaining({ kind: 'error' }),
        );
      }
    });

    it('分支操作成功时应刷新并提示成功', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();

      expect(service.checkoutBranch).toHaveBeenCalledWith(DIRECTORY, 'dev');
      // 签出后应刷新分支列表
      expect(service.getBranches).toHaveBeenCalled();
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'success' }),
      );
    });

    it('单提交 Cherry-pick 失败时应输出结构化日志并弹出错误提示', async () => {
      const err = new Error('模拟操作失败');
      const service = createMockService();
      vi.mocked(service.cherryPick).mockRejectedValue(err);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), 'Cherry-pick')!.click();
      await flush();

      // 失败必须让用户可见：结构化日志 + error toast（原先仅打 console 导致「没反应」）
      const log = vi.mocked(console.error).mock.calls
        .map(c => String(c[0]))
        .find(m => m.includes('cherry_pick_error'));
      expect(log).toBeTruthy();
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });

    it('Cherry-pick 冲突时应打开冲突对话框并提供继续/跳过/放弃入口', async () => {
      const err = new Error('error: could not apply abc123... conflict in file.ts');
      const service = createMockService();
      vi.mocked(service.cherryPick).mockRejectedValue(err);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), 'Cherry-pick')!.click();
      await flush();

      const dialog = document.querySelector('.gm-dialog-overlay');
      expect(dialog).toBeTruthy();
      expect(dialog?.textContent).toContain('冲突');
      expect(dialog?.querySelector('[data-conflict-continue]')).toBeTruthy();
      expect(dialog?.querySelector('[data-conflict-skip]')).toBeTruthy();
      expect(dialog?.querySelector('[data-conflict-abort]')).toBeTruthy();
    });

    it('单提交 Cherry-pick 成功时应刷新列表并提示成功', async () => {
      const service = createMockService();
      vi.mocked(service.cherryPick).mockResolvedValue(undefined);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), 'Cherry-pick')!.click();
      await flush();

      expect(service.cherryPick).toHaveBeenCalledWith(DIRECTORY, 'abc123');
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });

    it('单提交 Revert 失败时应输出结构化日志并弹出错误提示', async () => {
      const err = new Error('模拟操作失败');
      const service = createMockService();

      vi.mocked(service.revert).mockRejectedValue(err);
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), '回滚提交')!.click();
      await flush();

      // 原先仅 console.error，用户看不到任何反馈
      const log = vi.mocked(console.error).mock.calls
        .map(c => String(c[0]))
        .find(m => m.includes('revert_error'));
      expect(log).toBeTruthy();
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });

    it('单提交 Revert 成功时应刷新列表并提示成功', async () => {
      const service = createMockService();
      vi.mocked(service.revert).mockResolvedValue(undefined);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), '回滚提交')!.click();
      await flush();

      expect(service.revert).toHaveBeenCalledWith(DIRECTORY, 'abc123');
      // revert 会新增反向提交，必须刷新才能看到
      expect(service.getLog).toHaveBeenCalled();
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });

    it('与本地比较失败时应提示用户且不覆盖 diffs', async () => {
      const err = new Error('diff 服务不可用');
      const service = createMockService();
      vi.mocked(service.diffVsLocal).mockRejectedValue(err);
      toastMock.mockClear();

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), '与本地比较')!.click();
      await flush();

      // 回归：此前只写 console，用户点菜单后界面毫无变化
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: '分支比较失败',
        copy: { text: 'diff 服务不可用' },
      }));
      // 仍写结构化日志便于排查
      const errorSpy = vi.mocked(console.error);
      const jsonCall = errorSpy.mock.calls.find(
        c => typeof c[0] === 'string' && c[0].includes('compare_local_error')
      );
      expect(jsonCall).toBeTruthy();
      // 失败时 diffs 保持初始值
      expect(getState().diffs).toEqual([]);
    });

    it('批量复制应优先走宿主剪贴板通道并提示成功', async () => {
      const service = createMockService();

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, ['h1', 'h2', 'h3']);
      findMenuItem(getMenu(), '复制哈希列表')!.click();
      await flush();

      // 沙箱内 navigator.clipboard 不可靠，必须优先使用宿主通道
      expect(writeClipboardMock).toHaveBeenCalledWith('h1\nh2\nh3');
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });

    it('宿主剪贴板通道失败时应回退到浏览器 API', async () => {
      writeClipboardMock.mockRejectedValueOnce(new Error('宿主不可用'));
      writeTextMock.mockResolvedValue(undefined);
      const service = createMockService();

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, ['h1', 'h2']);
      findMenuItem(getMenu(), '复制哈希列表')!.click();
      await flush();

      expect(writeClipboardMock).toHaveBeenCalled();
      expect(writeTextMock).toHaveBeenCalledWith('h1\nh2');
    });

    it('所有复制通道都失败时应提示复制失败', async () => {
      writeClipboardMock.mockRejectedValue(new Error('宿主不可用'));
      writeTextMock.mockRejectedValue(new Error('浏览器不可用'));
      const service = createMockService();

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, ['h1', 'h2']);
      findMenuItem(getMenu(), '复制哈希列表')!.click();
      await flush();

      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });

    it('批量 Cherry-pick 中断时应输出结构化日志、提示错误并停止后续提交', async () => {
      const err = new Error('cherry-pick 失败');
      const service = createMockService();
      vi.mocked(service.cherryPick)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(err);

      showContextMenuWithBatch(['h1', 'h2', 'h3'], service);
      findMenuItem(getMenu(), 'Cherry-pick 全部 (3)')!.click();
      await flush();
      clickConfirmOk();
      await flush();

      // 中断后不应继续处理 h3
      expect(service.cherryPick).toHaveBeenCalledTimes(2);
      // 失败需对用户可见，并记录已完成数量
      const log = vi.mocked(console.error).mock.calls
        .map(c => String(c[0]))
        .find(m => m.includes('batch_cherry_pick_error'));
      expect(log).toBeTruthy();
      expect(log).toContain('"done":1');
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });

    it('批量 Cherry-pick 全部成功时应刷新并提示成功数量', async () => {
      const service = createMockService();
      vi.mocked(service.cherryPick).mockResolvedValue(undefined);

      showContextMenuWithBatch(['h1', 'h2'], service);
      findMenuItem(getMenu(), 'Cherry-pick 全部 (2)')!.click();
      await flush();
      clickConfirmOk();
      await flush();

      expect(service.cherryPick).toHaveBeenCalledTimes(2);
      const toastArg = toastMock.mock.calls.at(-1)?.[0] as { message: string } | undefined;
      expect(toastArg?.message).toContain('2');
    });

    it('批量 Revert 中断时应打印错误并停止后续提交', async () => {
      const err = new Error('revert 失败');
      const service = createMockService();
      vi.mocked(service.revert)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(err);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY, ['h1', 'h2', 'h3']);
      findMenuItem(getMenu(), 'Revert 全部 (3)')!.click();
      await flush();
      clickConfirmOk();
      await flush();

      // 中断后不应继续处理 h3
      expect(service.revert).toHaveBeenCalledTimes(2);
      // 失败需对用户可见：结构化日志 + error toast
      const log = vi.mocked(console.error).mock.calls
        .map(c => String(c[0]))
        .find(m => m.includes('batch_revert_error'));
      expect(log).toBeTruthy();
      expect(log).toContain('"done":1');
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });
  });

  describe('悬停与点击委托细节', () => {
    it('分支菜单容器自身不响应悬停高亮与恢复', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      const menu = getMenu();
      menu.dispatchEvent(new MouseEvent('mouseenter'));
      expect(menu.classList.contains('gm-ctx-item-hover')).toBe(false);

      menu.dispatchEvent(new MouseEvent('mouseleave'));
      expect(menu.classList.contains('gm-ctx-item-hover')).toBe(false);
    });

    it('单提交菜单悬停与移出仅作用于菜单项，容器自身无响应', () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      const menu = getMenu();
      // 容器自身：高亮与恢复都不应生效
      menu.dispatchEvent(new MouseEvent('mouseenter'));
      expect(menu.classList.contains('gm-ctx-item-hover')).toBe(false);
      menu.dispatchEvent(new MouseEvent('mouseleave'));
      expect(menu.classList.contains('gm-ctx-item-hover')).toBe(false);

      // 菜单项：精确高亮类与恢复
      const item = findMenuItem(menu, '复制提交哈希')!;
      item.dispatchEvent(new MouseEvent('mouseenter'));
      expect(item.classList.contains('gm-ctx-item-hover')).toBe(true);
      item.dispatchEvent(new MouseEvent('mouseleave'));
      expect(item.classList.contains('gm-ctx-item-hover')).toBe(false);
    });

    it('点击分支菜单项内的嵌套元素不应执行动作或关闭菜单', async () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);

      const menu = getMenu();
      const item = findMenuItem(menu, '合并到当前分支')!;
      const nested = document.createElement('div');
      nested.textContent = '合并到当前分支';
      item.appendChild(nested);

      nested.click();
      await flush();

      expect(service.mergeBranch).not.toHaveBeenCalled();
      expect(document.getElementById('git-context-menu')).toBeTruthy();
    });

    it('点击单提交菜单项内的嵌套元素不应执行动作或关闭菜单', async () => {
      const service = createMockService();
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);

      const menu = getMenu();
      const item = findMenuItem(menu, 'Cherry-pick')!;
      const nested = document.createElement('div');
      nested.textContent = 'Cherry-pick';
      item.appendChild(nested);

      nested.click();
      await flush();

      expect(service.cherryPick).not.toHaveBeenCalled();
      expect(document.getElementById('git-context-menu')).toBeTruthy();
    });

    it('已有菜单时打开单提交菜单应先移除旧菜单', () => {
      const service = createMockService();
      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      expect(document.querySelectorAll('#git-context-menu')).toHaveLength(1);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      expect(document.querySelectorAll('#git-context-menu')).toHaveLength(1);
    });
  });

  describe('提交对话框细节', () => {
    /**
     * 打开重置对话框
     * @param service 菜单与对话框共用的服务客户端
     * @returns 对话框遮罩层元素
     */
    async function openResetDialog(service: ServiceClient): Promise<HTMLElement> {
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), '将当前分支重置到此处')!.click();
      await flush();
      const overlay = document.body.lastElementChild as HTMLElement;
      expect(overlay).toBeTruthy();
      return overlay;
    }

    /**
     * 打开从提交创建分支对话框
     * @param service 菜单与对话框共用的服务客户端
     * @returns 对话框遮罩层元素
     */
    async function openCreateDialog(service: ServiceClient): Promise<HTMLElement> {
      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), '新建分支')!.click();
      await flush();
      const overlay = document.body.lastElementChild as HTMLElement;
      expect(overlay).toBeTruthy();
      return overlay;
    }

    it('点击取消按钮应关闭重置对话框', async () => {
      const overlay = await openResetDialog(createMockService());
      expect(resetCancelButton()).toBeTruthy();

      resetCancelButton()!.click();

      expect(overlay.isConnected).toBe(false);
    });

    it('重置对话框点遮罩层应关闭，点内容区不关闭', async () => {
      const overlay = await openResetDialog(createMockService());

      const title = overlay.querySelector('.gm-dialog-title');
      expect(title?.textContent).toContain('abc123');
      (title as HTMLElement).click();
      expect(resetOkButton()).toBeTruthy();

      overlay.click();
      expect(resetOkButton()).toBeNull();
    });

    it('执行重置失败时应提示用户并保持对话框打开', async () => {
      const err = new Error('reset 失败');
      const service = createMockService();
      vi.mocked(service.reset).mockRejectedValue(err);
      toastMock.mockClear();

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), '将当前分支重置到此处')!.click();
      await flush();

      resetOkButton()!.click();
      await flush();

      // 回归：此前只写 console 并关闭对话框，用户点确定后看不到任何失败提示
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: expect.stringContaining('重置失败'),
      }));
      expect(resetOkButton()).not.toBeNull();
    });

    it('打开创建分支对话框应自动聚焦名称输入框', async () => {
      await openCreateDialog(createMockService());
      const input = branchInputNode();
      expect(input).toBeTruthy();
      expect(document.activeElement).toBe(input);
    });

    it('创建分支对话框应提供默认勾选的「创建后检出」复选框', async () => {
      await openCreateDialog(createMockService());
      const checkbox = branchCheckoutCheck();
      // 回归：右键入口是独立对话框，此前漏加该复选框
      expect(checkbox).toBeTruthy();
      expect(checkbox!.getAttribute('role')).toBe('checkbox');
      expect(checkbox!.getAttribute('aria-checked')).toBe('true');
    });

    it('右键创建分支取消勾选检出时只创建分支不切换', async () => {
      const service = createMockService();
      await openCreateDialog(service);

      typeBranch('from-commit-nocheckout');
      branchCheckoutCheck()!.click(); // 切换为不勾选（Kit 复选框点击切换）
      clickCreateOk();
      await flush();

      // 不勾选走 git branch，不切走当前工作区
      expect(service.createNewBranch).toHaveBeenCalledWith(DIRECTORY, 'from-commit-nocheckout', expect.anything());
      expect(service.checkoutNewBranch).not.toHaveBeenCalled();
    });

    it('点击取消按钮应关闭创建分支对话框', async () => {
      const overlay = await openCreateDialog(createMockService());
      expect(document.querySelector('[data-create-cancel] .oc-sdk-btn')).toBeTruthy();

      clickCreateCancel();

      expect(overlay.isConnected).toBe(false);
    });

    it('创建分支对话框点遮罩层应关闭，点内容区不关闭', async () => {
      const overlay = await openCreateDialog(createMockService());

      const title = Array.from(overlay.querySelectorAll('div'))
        .find(el => el.textContent === '从提交创建分支');
      expect(title).toBeTruthy();
      title!.click();
      expect(branchInputNode()).toBeTruthy();

      overlay.click();
      expect(branchInputNode()).toBeNull();
    });

    it('分支名为空或纯空白时点创建不应调用服务', async () => {
      const service = createMockService();
      await openCreateDialog(service);

      const okButton = document.querySelector('[data-create-ok] .oc-sdk-btn') as HTMLElement;

      typeBranch('   ');
      okButton.click();
      await flush();
      expect(service.checkoutNewBranch).not.toHaveBeenCalled();
      expect(branchInputNode()).toBeTruthy();

      typeBranch('');
      okButton.click();
      await flush();
      expect(service.checkoutNewBranch).not.toHaveBeenCalled();
      expect(branchInputNode()).toBeTruthy();
    });

    it('创建分支失败时应打印错误日志', async () => {
      const err = new Error('创建分支失败');
      const service = createMockService();
      vi.mocked(service.checkoutNewBranch).mockRejectedValue(err);

      showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
      findMenuItem(getMenu(), '新建分支')!.click();
      await flush();

      typeBranch('feature/fail');
      clickCreateOk();
      await flush();

      // 失败必须让用户可见：结构化日志 + error toast
      const log = vi.mocked(console.error).mock.calls
        .map(c => String(c[0]))
        .find(m => m.includes('create_branch_error'));
      expect(log).toBeTruthy();
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
      // 失败时保持对话框打开，便于改名重试（与侧栏入口共用同一实现）
      expect(branchInputNode()).not.toBeNull();
    });

    it('回车键可创建分支，其它按键不触发', async () => {
      const service = createMockService();
      await openCreateDialog(service);

      typeBranch('feature/enter');

      // 非 Enter 按键：不创建、对话框保持打开
      branchInputNode().dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      await flush();
      expect(service.checkoutNewBranch).not.toHaveBeenCalled();
      expect(branchInputNode()).toBeTruthy();

      // Enter 按键：创建分支并关闭对话框
      branchInputNode().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await flush();
      expect(service.checkoutNewBranch).toHaveBeenCalledWith(DIRECTORY, 'feature/enter', 'abc123');
      expect(branchInputNode()).toBeNull();
    });
  });

  it('工作区有改动导致建分支被拒时应提示先提交或暂存', async () => {
    const service = createMockService();
    vi.mocked(service.checkoutNewBranch).mockRejectedValue(
      new Error('error: Your local changes to the following files would be overwritten by checkout:\n\ta.ts\nPlease commit your changes or stash them before you switch branches.'),
    );

    showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
    findMenuItem(getMenu(), '新建分支')!.click();
    await flush();

    typeBranch('dr');
    clickCreateOk();
    await flush();

    // 错误信息含多行文件清单，toast 应给出可读原因而非原文堆叠
    const toastArg = toastMock.mock.calls.at(-1)?.[0] as { message: string } | undefined;
    expect(toastArg?.message).toContain('提交或暂存');
  });

  it('分支已存在时应提示分支已存在', async () => {
    const service = createMockService();
    vi.mocked(service.checkoutNewBranch).mockRejectedValue(
      new Error("fatal: a branch named 'dr' already exists"),
    );

    showCommitContextMenu(createContextMenuEvent(), createCommit(), service, DIRECTORY);
    findMenuItem(getMenu(), '新建分支')!.click();
    await flush();

    typeBranch('dr');
    clickCreateOk();
    await flush();

    const toastArg = toastMock.mock.calls.at(-1)?.[0] as { message: string } | undefined;
    expect(toastArg?.message).toContain('分支已存在');
  });

  describe('showTagContextMenu', () => {
    it('点击检出标签应调用 checkoutTag 并刷新分支/标签与提交列表', async () => {
      const service = createMockService();
      showTagContextMenu(createContextMenuEvent(), { name: 'v1.0', commit: 'abc123' }, service, DIRECTORY);
      await flush();

      const menu = getMenu();
      expect(getItems(menu).map(el => el.textContent)).toEqual([
        '检出标签（分离 HEAD）',
        '复制标签名',
        '删除标签',
      ]);
      findMenuItem(menu, '检出标签（分离 HEAD）')!.click();
      await flush();

      expect(service.checkoutTag).toHaveBeenCalledWith(DIRECTORY, 'v1.0');
      expect(service.getBranches).toHaveBeenCalledWith(DIRECTORY);
      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: expect.stringContaining('v1.0') }));
      expect(document.getElementById('git-context-menu')).toBeNull();
    });

    it('点击删除标签应二次确认后调用 deleteTag', async () => {
      const service = createMockService();
      showTagContextMenu(createContextMenuEvent(), { name: 'v1.0', commit: 'abc123' }, service, DIRECTORY);
      findMenuItem(getMenu(), '删除标签')!.click();
      await flush();

      expect(service.deleteTag).not.toHaveBeenCalled();
      expect(document.querySelector('[data-confirm-ok]')).toBeTruthy();
      (document.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLButtonElement).click();
      await flush();

      expect(service.deleteTag).toHaveBeenCalledWith(DIRECTORY, 'v1.0');
      expect(getState().tags).toEqual([{ name: 'v1.0', commit: 'abc123' }]);
      expect(host.toast).toHaveBeenCalledWith({ kind: 'success', message: '已删除标签 v1.0' });
    });

    it('点击复制标签名应写入剪贴板', async () => {
      const service = createMockService();
      showTagContextMenu(createContextMenuEvent(), { name: 'v1.0', commit: 'abc123' }, service, DIRECTORY);
      findMenuItem(getMenu(), '复制标签名')!.click();
      await flush();
      expect(writeClipboardMock).toHaveBeenCalledWith('v1.0');
    });
  });


  describe('过期引用自动恢复', () => {
    it('签出失败提示分支不存在时应刷新引用并给出友好提示', async () => {
      const service = createMockService();
      vi.mocked(service.checkoutBranch).mockRejectedValueOnce(
        new Error("error: pathspec 'feature' did not match any file(s) known to git"),
      );
      vi.mocked(service.getBranches).mockResolvedValue([{ name: 'main', isCurrent: true, isRemote: false }]);
      vi.mocked(service.getBranches).mockClear();
      vi.mocked(host.toast).mockClear();
      setState(s => {
        s.branches = [
          { name: 'main', isCurrent: true, isRemote: false },
          { name: 'feature', isCurrent: false, isRemote: false },
        ];
        s.selectedBranch = s.branches[1]!;
        s.lastRefreshedAt = Date.now();
      });

      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();

      // 刷新后的分支列表不含 feature，选中态被清理
      expect(service.getBranches).toHaveBeenCalled();
      expect(getState().branches.every(b => b.name !== 'feature')).toBe(true);
      expect(getState().selectedBranch).toBeNull();
      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: expect.stringContaining('列表已刷新'),
      }));
    });
  });


  describe('分支已在其他 worktree 检出', () => {
    it('签出失败时应提示 worktree 路径而不是原始 git 报错', async () => {
      const service = createMockService();
      vi.mocked(service.checkoutBranch).mockRejectedValueOnce(
        new Error("fatal: 'feature' is already used by worktree at '/tmp/git-manage-refresh'"),
      );
      vi.mocked(host.toast).mockClear();
      setState(s => { s.branches = [{ name: 'main', isCurrent: true, isRemote: false }, { name: 'feature', isCurrent: false, isRemote: false }]; });

      showContextMenu(createContextMenuEvent(), branch, service, DIRECTORY);
      findMenuItem(getMenu(), '签出分支')!.click();
      await flush();

      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'error',
        message: expect.stringContaining('/tmp/git-manage-refresh'),
      }));
    });
  });

});
