/**
 * Worktrees 分组单元测试
 * 覆盖：分组渲染（主工作区/普通/detached/锁定）、空态、加载失败与重试、
 * 右键菜单（新建/刷新/清理/移除）、移除确认与强制移除、搜索过滤、折叠。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createWorktreesGroup } from '../components/worktrees-group';
import type { WorktreeInfo } from '../components/worktrees-group';
import type { ServiceClient } from '../service';
import { setLocale, t } from '../i18n';
import { createInitialState, setState, WORKTREES_REFRESH_EVENT } from '../state';
import type { HostClient } from '@openchamber/sdk';

/** 构造 worktree 数据 */
function wt(overrides: Partial<{
  path: string; head: string; branch: string | null; bare: boolean;
  detached: boolean; locked: string | null; isMain: boolean;
}> = {}) {
  return {
    path: '/repo',
    head: 'aaaaaaa1111111111111111111111111111111111',
    branch: 'refs/heads/main',
    bare: false,
    detached: false,
    locked: null,
    isMain: true,
    ...overrides,
  };
}

/** 等待分组异步加载完成 */
const flush = () => new Promise(r => setTimeout(r, 0));

describe('worktrees-group', () => {
  let container: HTMLElement;
  let dispose: (() => void) | null = null;

  beforeEach(() => {
    setLocale('zh-CN');
    setState(s => Object.assign(s, createInitialState()));
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    dispose?.();
    dispose = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  /** 创建分组并登记清理 */
  function create(
    service: ServiceClient,
    host?: HostClient,
    onOpenWorktree?: (worktree: WorktreeInfo) => void,
  ) {
    const hostClient = host ?? ({ toast: vi.fn().mockResolvedValue(undefined) } as unknown as HostClient);
    const handle = createWorktreesGroup(container, service, '/repo', hostClient, onOpenWorktree);
    dispose = handle.dispose;
    return handle;
  }

  /** 点击扩展确认对话框的确定按钮（Kit 控件） */
  function clickConfirmOk(): void {
    const overlay = document.querySelector('.gm-dialog-overlay') as HTMLElement | null;
    const ok = overlay?.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLElement | null;
    ok?.click();
  }

  /** 定位右键菜单条目 */
  const menuItem = (label: string) => (
    [...document.querySelectorAll('.gm-dropdown-item')]
      .find(el => el.textContent === label) as HTMLElement | undefined
  );

  /** 在元素上触发右键菜单（可指定鼠标位置） */
  const rightClick = (el: HTMLElement, point?: { x: number; y: number }) => {
    el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: point?.x ?? 0,
      clientY: point?.y ?? 0,
    }));
  };

  /** 关闭当前右键菜单，避免跨用例残留 */
  function closeMenu(): void {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  it('应该渲染 worktree 列表并标记主工作区', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-feat', branch: 'refs/heads/feat', isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const rows = container.querySelectorAll('[data-path]');
    expect(rows.length).toBe(2);
    expect(rows[0]!.querySelector('.gm-worktree-name')?.textContent).toBe('repo');
    expect(rows[0]!.querySelector('.gm-worktree-branch')?.textContent).toBe('main');
    expect(rows[0]!.textContent).toContain(t('worktree.main'));
    expect(rows[1]!.querySelector('.gm-worktree-name')?.textContent).toBe('repo-feat');
    expect(rows[1]!.querySelector('.gm-worktree-branch')?.textContent).toBe('feat');
    expect(rows[0]!.querySelector('.gm-worktree-branch-icon')).toBeTruthy();
    expect(rows[0]!.getAttribute('title')).toBe('/repo');
    // 行内保留 ⋯ 菜单按钮作为右键菜单的可发现入口
    expect(container.querySelectorAll('button[data-action="worktree-menu"]').length).toBeGreaterThan(0);
    // 数量徽标：复用分组计数 class，保证与本地/远程分组计数同字号、同字重
    const countEl = container.querySelector('[data-worktree-count]');
    expect(countEl?.textContent).toBe('(2)');
    expect(countEl?.classList.contains('gm-branch-group-count')).toBe(true);
  });

  it('detached HEAD 应在分支行显示短哈希', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-d', branch: null, detached: true, isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const rows = container.querySelectorAll('[data-path]');
    expect(rows[1]!.querySelector('.gm-worktree-name')?.textContent).toBe('repo-d');
    expect(rows[1]!.querySelector('.gm-worktree-branch')?.textContent).toBe(
      t('worktree.detached', { hash: 'aaaaaaa' }),
    );
  });

  it('无分支信息时显示无分支提示', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-bare', branch: null, detached: false, bare: true, isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const rows = container.querySelectorAll('[data-path]');
    expect(rows[1]!.querySelector('.gm-worktree-branch')?.textContent).toBe(t('worktree.noBranch'));
  });

  it('锁定的 worktree 应显示锁标记', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt({ path: '/repo-l', branch: 'refs/heads/l', isMain: false, locked: '正在使用' }),
      ]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const lock = container.querySelector('.gm-worktree-tag-lock') as HTMLElement;
    expect(lock).toBeTruthy();
    expect(lock.querySelector('.gm-worktree-tag-lock-icon svg')).toBeTruthy();
    expect(lock.querySelector('.gm-worktree-tag-lock-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(lock.textContent).toContain('正在使用');
    expect(container.textContent).not.toContain('🔒');
  });

  it('没有 worktree 时应显示空态与新建入口', async () => {
    const service = { listWorktrees: vi.fn().mockResolvedValue([]) } as unknown as ServiceClient;

    create(service);
    await flush();

    expect(container.textContent).toContain(t('worktree.empty'));
    expect(container.querySelector('[data-worktree-add]')).toBeTruthy();
  });

  it('加载失败时应显示错误提示并可重试', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const listWorktrees = vi.fn()
      .mockRejectedValueOnce(new Error('失败'))
      .mockResolvedValueOnce([wt()]);
    const service = { listWorktrees } as unknown as ServiceClient;

    create(service);
    await flush();
    expect(container.textContent).toContain(t('worktree.loadFailed'));

    // 右键图标被移除后，失败态必须保留一个可点的重试入口
    (container.querySelector('[data-worktree-retry]') as HTMLElement).click();
    await flush();
    expect(listWorktrees).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('[data-path]').length).toBe(1);
  });

  it('分组头右键应打开操作菜单，移除项在主工作区上置灰', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    rightClick(container.querySelector('[data-worktree-header]') as HTMLElement);

    expect(menuItem(t('worktree.add'))).toBeTruthy();
    expect(menuItem(t('worktree.refresh'))).toBeTruthy();
    expect(menuItem(t('worktree.prune'))).toBeTruthy();
    const remove = menuItem(t('worktree.remove'))!;
    expect(remove.dataset.disabled).toBe('true');
    expect(remove.classList.contains('gm-dropdown-item-danger')).toBe(true);
    closeMenu();
  });

  it('新建 worktree 默认填同级 <repo>-worktree 路径并支持填写起点', async () => {
    const addWorktree = vi.fn().mockResolvedValue({ success: true });
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
      addWorktree,
    } as unknown as ServiceClient;

    create(service);
    await flush();
    rightClick(container.querySelector('[data-worktree-header]') as HTMLElement);
    menuItem(t('worktree.add'))!.click();

    const pathInput = document.querySelector('[data-prompt-index="0"] .oc-sdk-input') as HTMLInputElement;
    const branchInput = document.querySelector('[data-prompt-index="1"] .oc-sdk-input') as HTMLInputElement;
    const startInput = document.querySelector('[data-prompt-index="2"] .oc-sdk-input') as HTMLInputElement;
    expect(pathInput.value).toBe('/repo-worktree');
    expect(startInput).toBeTruthy();

    branchInput.value = 'feat/new';
    branchInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.value = 'origin/main';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    (document.querySelector('[data-prompt-ok] .oc-sdk-btn') as HTMLElement).click();
    await flush();

    expect(addWorktree).toHaveBeenCalledWith('/repo', '/repo-worktree', 'feat/new', true, 'origin/main');
  });

  it('工作树右键菜单应跟随鼠标位置弹出，而不是固定在行或分组头下方', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    rightClick(container.querySelector('[data-path]') as HTMLElement, { x: 248, y: 176 });

    const menu = document.querySelector('.gm-dropdown-menu') as HTMLElement;
    expect(menu.style.left).toBe('248px');
    expect(menu.style.top).toBe('176px');
    closeMenu();
  });

  it('点击移除并确认后应调用 removeWorktree 并刷新', async () => {
    const listWorktrees = vi.fn().mockResolvedValue([
      wt(),
      wt({ path: '/repo-x', branch: 'refs/heads/x', isMain: false }),
    ]);
    const removeWorktree = vi.fn().mockResolvedValue({ success: true });
    const service = { listWorktrees, removeWorktree } as unknown as ServiceClient;

    create(service);
    await flush();

    const rows = container.querySelectorAll('[data-path]');
    rightClick(rows[1] as HTMLElement);
    const remove = menuItem(t('worktree.remove'))!;
    expect(remove.dataset.disabled).toBeUndefined();
    remove.click();
    await flush();

    // 沙箱中不可用原生 confirm，改用扩展自身对话框（确定按钮为 Kit 控件）
    expect(document.querySelector('[data-confirm-ok] .oc-sdk-btn')).toBeTruthy();
    clickConfirmOk();
    await flush();

    expect(removeWorktree).toHaveBeenCalledWith('/repo', '/repo-x', false);
    expect(listWorktrees.mock.calls.length).toBeGreaterThan(1);
  });

  it('存在未提交改动时应询问是否强制移除', async () => {
    const removeWorktree = vi.fn()
      .mockRejectedValueOnce(new Error('contains modified or untracked files'))
      .mockResolvedValueOnce({ success: true });
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-y', branch: 'refs/heads/y', isMain: false }),
      ]),
      removeWorktree,
    } as unknown as ServiceClient;

    create(service);
    await flush();

    rightClick(container.querySelectorAll('[data-path]')[1] as HTMLElement);
    menuItem(t('worktree.remove'))!.click();
    await flush();
    // 首次确认
    clickConfirmOk();
    await flush();
    // 第二次为强制移除确认
    clickConfirmOk();
    await flush();

    expect(removeWorktree).toHaveBeenLastCalledWith('/repo', '/repo-y', true);
  });

  it('右键清理应调用 pruneWorktrees', async () => {
    const pruneWorktrees = vi.fn().mockResolvedValue({ success: true });
    const toast = vi.fn().mockResolvedValue(undefined);
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
      pruneWorktrees,
    } as unknown as ServiceClient;

    create(service, { toast } as unknown as HostClient);
    await flush();

    rightClick(container.querySelector('[data-worktree-header]') as HTMLElement);
    menuItem(t('worktree.prune'))!.click();
    await flush();

    expect(pruneWorktrees).toHaveBeenCalledWith('/repo');
    // 无失效项时也要给出明确反馈
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'success',
      message: t('worktree.pruneNothing'),
    }));
  });

  it('右键刷新应重新拉取并提示已刷新', async () => {
    const listWorktrees = vi.fn().mockResolvedValue([wt()]);
    const toast = vi.fn().mockResolvedValue(undefined);
    const service = { listWorktrees } as unknown as ServiceClient;

    create(service, { toast } as unknown as HostClient);
    await flush();
    const callsBefore = listWorktrees.mock.calls.length;

    rightClick(container.querySelector('[data-worktree-header]') as HTMLElement);
    menuItem(t('worktree.refresh'))!.click();
    await flush();

    expect(listWorktrees.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'success',
      message: t('worktree.refreshed'),
    }));
  });

  it('工作树行默认展开绑定分支，点击或键盘可单独折叠/展开', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-feat', branch: 'refs/heads/feat', isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const rows = container.querySelectorAll<HTMLElement>('[data-path]');
    const first = rows[0]!;
    const second = rows[1]!;
    const branchLine = () => first.querySelector<HTMLElement>('.gm-worktree-line-branch')!;

    expect(first.getAttribute('role')).toBe('treeitem');
    expect(first.getAttribute('aria-level')).toBe('2');
    expect(first.getAttribute('tabindex')).toBe('0');
    expect(first.getAttribute('aria-expanded')).toBe('true');
    expect(branchLine().hidden).toBe(false);
    expect(first.querySelector('.gm-tree-caret')?.classList.contains('gm-tree-caret-open')).toBe(true);

    first.click();
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(branchLine().hidden).toBe(true);
    expect(first.classList.contains('gm-worktree-row-collapsed')).toBe(true);
    expect(first.querySelector('.gm-tree-caret')?.classList.contains('gm-tree-caret-open')).toBe(false);
    // 仅折叠当前行，不影响其他工作树
    expect(second.getAttribute('aria-expanded')).toBe('true');
    expect(second.querySelector<HTMLElement>('.gm-worktree-line-branch')?.hidden).toBe(false);

    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(first.getAttribute('aria-expanded')).toBe('true');
    expect(branchLine().hidden).toBe(false);

    first.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(branchLine().hidden).toBe(true);
  });

  it('刷新内容未变化时保留工作树行 DOM 与焦点，忽略仅数组/对象引用变化', async () => {
    const listWorktrees = vi.fn().mockImplementation(async () => [
      wt(),
      wt({ path: '/repo-feat', branch: 'refs/heads/feat', isMain: false }),
    ]);
    const service = { listWorktrees } as unknown as ServiceClient;

    create(service);
    await flush();
    const row = container.querySelector<HTMLElement>('[data-path="/repo"]')!;
    row.focus();
    expect(document.activeElement).toBe(row);

    window.dispatchEvent(new Event(WORKTREES_REFRESH_EVENT));
    await flush();

    expect(listWorktrees).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-path="/repo"]')).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  it('真实双击序列不会先折叠工作树，并只触发一次打开本地更改', async () => {
    const onOpenWorktree = vi.fn();
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-feat', branch: 'refs/heads/feat', isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service, undefined, onOpenWorktree);
    await flush();
    const feat = container.querySelector<HTMLElement>('[data-path="/repo-feat"]')!;
    const branchLine = feat.querySelector<HTMLElement>('.gm-worktree-line-branch')!;
    vi.useFakeTimers();
    try {
      // 第一次 click(detail=1) 不立即折叠，等待是否形成双击
      feat.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      expect(feat.getAttribute('aria-expanded')).toBe('true');

      // 第二次 click(detail=2) 取消待执行的折叠，随后 dblclick 打开本地更改
      feat.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      feat.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
      vi.advanceTimersByTime(400);

      expect(feat.getAttribute('aria-expanded')).toBe('true');
      expect(branchLine.hidden).toBe(false);
      expect(onOpenWorktree).toHaveBeenCalledTimes(1);
      expect(onOpenWorktree).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/repo-feat' }));

      // 真正的单击（detail=1）在判定窗口后才折叠
      feat.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      expect(feat.getAttribute('aria-expanded')).toBe('true');
      vi.advanceTimersByTime(300);
      expect(feat.getAttribute('aria-expanded')).toBe('false');

      // 点击 caret 保持即时折叠，不等待双击判定
      const caret = feat.querySelector<HTMLElement>('.gm-tree-caret')!;
      caret.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      expect(feat.getAttribute('aria-expanded')).toBe('true');

      // 双击行内菜单按钮不触发打开
      const menuButton = feat.querySelector<HTMLElement>('[data-action="worktree-menu"]')!;
      menuButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      menuButton.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
      expect(onOpenWorktree).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('折叠状态在搜索过滤重绘后保留', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/work/custom-name', branch: 'refs/heads/feat', isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const target = container.querySelector<HTMLElement>('[data-path="/work/custom-name"]')!;
    target.click();
    expect(target.getAttribute('aria-expanded')).toBe('false');

    setState(s => { s.branchFilter = 'feat'; });
    const filtered = container.querySelector<HTMLElement>('[data-path="/work/custom-name"]')!;
    expect(filtered.getAttribute('aria-expanded')).toBe('false');
    expect(filtered.querySelector<HTMLElement>('.gm-worktree-line-branch')?.hidden).toBe(true);

    filtered.click();
    expect(filtered.getAttribute('aria-expanded')).toBe('true');
    setState(s => { s.branchFilter = ''; });
    expect(container.querySelector<HTMLElement>('[data-path="/work/custom-name"]')!.getAttribute('aria-expanded')).toBe('true');
  });

  it('分支搜索词应过滤工作树（名称、分支名或路径）', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/work/custom-name', branch: 'refs/heads/feat', isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service);
    await flush();
    const rows = () => container.querySelectorAll('[data-path]');
    expect(rows().length).toBe(2);

    // 按分支名匹配
    setState(s => { s.branchFilter = 'feat'; });
    expect(rows().length).toBe(1);
    expect(rows()[0]!.querySelector('.gm-worktree-branch')?.textContent).toBe('feat');

    // 按工作树名称（目录名）匹配
    setState(s => { s.branchFilter = 'custom-name'; });
    expect(rows().length).toBe(1);
    expect(rows()[0]!.querySelector('.gm-worktree-name')?.textContent).toBe('custom-name');

    // 路径也参与匹配
    setState(s => { s.branchFilter = 'repo'; });
    expect(rows().length).toBe(1);
    expect(rows()[0]!.querySelector('.gm-worktree-name')?.textContent).toBe('repo');
  });

  it('点击分组头应折叠/展开并同步 aria-expanded', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const header = container.querySelector('[data-worktree-header]') as HTMLElement;
    const list = container.querySelector('[data-worktree-list]') as HTMLElement;
    expect(header.getAttribute('aria-expanded')).toBe('true');

    header.click();
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(list.hidden).toBe(true);
    expect(header.querySelector('.gm-tree-caret')?.classList.contains('gm-tree-caret-open')).toBe(false);

    header.click();
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(list.hidden).toBe(false);
  });

  it('无打开回调时右键菜单不出现查看本地更改，双击也不触发', async () => {
    const toast = vi.fn().mockResolvedValue(undefined);
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;

    create(service, { toast } as unknown as HostClient);
    await flush();

    rightClick(container.querySelector('[data-path]') as HTMLElement);
    expect(menuItem(t('worktree.openLocalChanges'))).toBeUndefined();
    closeMenu();

    const row = container.querySelector('[data-path]') as HTMLElement;
    expect(row.getAttribute('title')).toBe('/repo');
    expect(() => row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))).not.toThrow();
    expect(toast).not.toHaveBeenCalled();
  });

  it('提供回调时右键「查看本地更改」与双击均触发打开，单次点击只折叠不打开', async () => {
    const onOpenWorktree = vi.fn();
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-feat', branch: 'refs/heads/feat', isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service, undefined, onOpenWorktree);
    await flush();

    const rows = container.querySelectorAll<HTMLElement>('[data-path]');
    const feat = rows[1]!;
    expect(feat.getAttribute('title')).toContain(t('worktree.openLocalChangesHint'));

    // 单次点击仍只折叠/展开，不触发打开
    feat.click();
    expect(onOpenWorktree).not.toHaveBeenCalled();
    expect(feat.getAttribute('aria-expanded')).toBe('false');

    // 右键菜单项出现且可点，点击触发回调
    rightClick(feat);
    const item = menuItem(t('worktree.openLocalChanges'));
    expect(item).toBeTruthy();
    expect(item!.dataset.disabled).toBeUndefined();
    expect(item!.getAttribute('aria-disabled')).toBeNull();
    item!.click();
    expect(onOpenWorktree).toHaveBeenCalledTimes(1);
    expect(onOpenWorktree).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/repo-feat' }));

    // 双击快捷入口同样触发
    feat.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(onOpenWorktree).toHaveBeenCalledTimes(2);
    expect(onOpenWorktree).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/repo-feat' }));
  });

  it('键盘 Enter/Space 在提供回调时仍只折叠展开，不触发打开', async () => {
    const onOpenWorktree = vi.fn();
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;

    create(service, undefined, onOpenWorktree);
    await flush();

    const row = container.querySelector<HTMLElement>('[data-path]')!;
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(row.getAttribute('aria-expanded')).toBe('false');
    row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(onOpenWorktree).not.toHaveBeenCalled();
  });

  it('bare 工作树不可打开：菜单项置灰并给出原因，双击弹出可见提示且不触发回调', async () => {
    const onOpenWorktree = vi.fn();
    const toast = vi.fn().mockResolvedValue(undefined);
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([
        wt(),
        wt({ path: '/repo-bare', branch: null, bare: true, isMain: false }),
      ]),
    } as unknown as ServiceClient;

    create(service, { toast } as unknown as HostClient, onOpenWorktree);
    await flush();

    const bareRow = container.querySelector<HTMLElement>('[data-path="/repo-bare"]')!;
    expect(bareRow.getAttribute('title')).toContain(t('worktree.bareCannotOpen'));

    rightClick(bareRow);
    const item = menuItem(t('worktree.openLocalChanges'))!;
    expect(item.dataset.disabled).toBe('true');
    expect(item.classList.contains('gm-dropdown-item-disabled')).toBe(true);
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.title).toBe(t('worktree.bareCannotOpen'));
    item.click();
    expect(onOpenWorktree).not.toHaveBeenCalled();
    closeMenu();

    bareRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(onOpenWorktree).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: t('worktree.bareCannotOpen'),
    }));
  });

  it('分组头右键时查看本地更改置灰并提示需在具体工作树上使用', async () => {
    const onOpenWorktree = vi.fn();
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;

    create(service, undefined, onOpenWorktree);
    await flush();

    rightClick(container.querySelector('[data-worktree-header]') as HTMLElement);
    const item = menuItem(t('worktree.openLocalChanges'))!;
    expect(item.dataset.disabled).toBe('true');
    expect(item.title).toBe(t('worktree.openSelectWorktree'));
    item.click();
    expect(onOpenWorktree).not.toHaveBeenCalled();
    closeMenu();
  });

  it('dispose 应清空容器且后续加载不再渲染', async () => {
    const service = { listWorktrees: vi.fn().mockResolvedValue([wt()]) } as unknown as ServiceClient;

    create(service);
    await flush();
    dispose?.();
    dispose = null;

    expect(container.innerHTML).toBe('');
  });

  it('树语义：头部 treeitem level=1、列表 role=group、行 treeitem level=2，并支持头部键盘折叠', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;

    create(service);
    await flush();

    const header = container.querySelector('[data-worktree-header]') as HTMLElement;
    const list = container.querySelector('[data-worktree-list]') as HTMLElement;
    const row = container.querySelector('[data-path]') as HTMLElement;
    expect(header.getAttribute('role')).toBe('treeitem');
    expect(header.getAttribute('aria-level')).toBe('1');
    expect(header.getAttribute('tabindex')).toBe('0');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(list.getAttribute('role')).toBe('group');
    expect(row.getAttribute('role')).toBe('treeitem');
    expect(row.getAttribute('aria-level')).toBe('2');

    header.focus();
    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(list.hidden).toBe(true);

    header.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(list.hidden).toBe(false);
  });

  it('空态与错误态使用状态/警报语义，错误态不伪装成空态', async () => {
    const emptyService = { listWorktrees: vi.fn().mockResolvedValue([]) } as unknown as ServiceClient;
    create(emptyService);
    await flush();
    const empty = container.querySelector('.gm-worktree-empty') as HTMLElement;
    expect(empty.getAttribute('role')).toBe('status');
    expect(container.querySelector('.gm-worktree-error')).toBeNull();
    dispose?.();
    dispose = null;
    container.innerHTML = '';

    const failingService = { listWorktrees: vi.fn().mockRejectedValue(new Error('boom')) } as unknown as ServiceClient;
    create(failingService);
    await flush();
    const error = container.querySelector('.gm-worktree-error') as HTMLElement;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain(t('worktree.loadFailed'));
    expect(error.querySelector('[data-worktree-retry]')).toBeTruthy();
    expect(container.querySelector('.gm-worktree-empty')).toBeNull();
  });


  it('收到 WORKTREES_REFRESH_EVENT 时自动重新加载列表', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([wt()]),
    } as unknown as ServiceClient;
    create(service);
    await flush();
    expect(service.listWorktrees).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event(WORKTREES_REFRESH_EVENT));
    await flush();
    expect(service.listWorktrees).toHaveBeenCalledTimes(2);
  });

});
