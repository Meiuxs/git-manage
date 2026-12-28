/**
 * 文件右键菜单组件单元测试
 *
 * 重点：每个菜单项都必须触发真实动作（Git 路由 / 宿主文件 API / 对话框），
 * 而不是只写 console —— 这是本次修复的核心回归点。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showFileContextMenu, hideFileContextMenu } from '../components/file-context-menu';
import { host } from '../host';
import { setState, createInitialState, FileDiff } from '../state';
import { setLocale } from '../i18n';
import { ServiceClient } from '../service';
import { expectThemedClass, expectNoHardcodedHex } from './theme-helpers';

// 宿主模块打桩：避免真实 connectHost 握手，并提供文件读写/剪贴板断言
vi.mock('../host', () => ({
  host: {
    toast: vi.fn().mockResolvedValue(undefined),
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue({ content: 'source\n' }),
    writeFile: vi.fn().mockResolvedValue({ written: true }),
  },
}));

/** 测试目录 */
const DIRECTORY = '/repo';
/** 测试提交与父提交 */
const COMMIT = 'abcdef1234567890';
const BASE = '1234567890abcdef';

/** 测试文件差异 */
const fileDiff: FileDiff = {
  path: 'src/app.ts',
  status: 'modified',
  additions: 3,
  deletions: 1,
  lines: [],
};

/** 全部菜单项文案（按渲染顺序） */
const ALL_LABELS = [
  '显示差异',
  '新窗口显示差异',
  '与本地比较',
  '比较改动前与本地',
  '编辑源文件',
  '打开仓库版本',
  '回滚选中更改',
  '摘取选中更改',
  '创建补丁',
  '从版本获取',
  '此处为止的历史',
];

/** 依赖提交上下文的菜单项（无 commit/base 时禁用） */
const VERSION_LABELS = [
  '与本地比较',
  '比较改动前与本地',
  '打开仓库版本',
  '回滚选中更改',
  '摘取选中更改',
  '创建补丁',
  '从版本获取',
  '此处为止的历史',
];

/**
 * 构造 service mock（只提供菜单用到的方法）
 * @returns 可传给菜单的 ServiceClient 替身
 */
function createMockService(): ServiceClient {
  return {
    diffVsLocal: vi.fn().mockResolvedValue([{ ...fileDiff }]),
    getFileDiff: vi.fn().mockResolvedValue({ ...fileDiff, additions: 2 }),
    getFileContent: vi.fn().mockResolvedValue({ content: 'repo version\n', binary: false, truncated: false }),
    getFileHistory: vi.fn().mockResolvedValue([
      {
        hash: COMMIT,
        shortHash: COMMIT.slice(0, 7),
        message: 'feat: 演示',
        authorName: '测试者',
        authorEmail: 'tester@example.com',
        date: '2026-09-27T10:00:00.000Z',
        parents: [BASE],
      },
    ]),
    getFilePatch: vi.fn().mockResolvedValue({ patch: 'diff --git a/src/app.ts b/src/app.ts\n+new\n' }),
    checkoutFile: vi.fn().mockResolvedValue({ success: true }),
    revertFile: vi.fn().mockResolvedValue({ success: true }),
    applyFileChanges: vi.fn().mockResolvedValue({ success: true }),
    getCommitDiffs: vi.fn().mockResolvedValue([fileDiff]),
  } as unknown as ServiceClient;
}

/** 构造右键点击事件 */
function createContextMenuEvent(): MouseEvent {
  return new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 });
}

/**
 * 按文案查找直接菜单项
 * @param menu 菜单容器
 * @param label 菜单项文案
 * @returns 菜单项元素
 */
function findMenuItem(menu: HTMLElement, label: string): HTMLElement | undefined {
  return Array.from(menu.children).find(el => el.textContent === label) as HTMLElement | undefined;
}

/** 获取当前文件菜单元素 */
function getMenu(): HTMLElement {
  const menu = document.getElementById('git-file-context-menu');
  expect(menu).toBeTruthy();
  return menu as HTMLElement;
}

/**
 * 显示带完整提交上下文的菜单
 * @param service 服务 mock
 * @param options 额外选项
 */
function showWithContext(
  service: ServiceClient,
  options: { onShowDiff?: () => void; allowHostFiles?: boolean } = {},
): void {
  showFileContextMenu(createContextMenuEvent(), fileDiff, service, DIRECTORY, {
    commitHash: COMMIT,
    baseHash: BASE,
    diffs: [fileDiff],
    ...options,
  });
}

/** 等待 async action 中的 Promise 链执行完 */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

/**
 * 点击确认对话框的「确定」
 */
function clickConfirmOk(): void {
  (document.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLElement).click();
}

/**
 * 在输入对话框中填写版本并确定
 * @param revision 版本号
 */
function submitPrompt(revision: string): void {
  const input = document.querySelector('[data-prompt-index="0"] .oc-sdk-input') as HTMLInputElement;
  input.value = revision;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  (document.querySelector('[data-prompt-ok] .oc-sdk-btn') as HTMLElement).click();
}

describe('file-context-menu', () => {
  let service: ServiceClient;

  beforeEach(() => {
    vi.useFakeTimers();
    setLocale('zh-CN');
    setState(s => Object.assign(s, createInitialState()));
    document.body.innerHTML = '';
    service = createMockService();
    // restoreAllMocks 会清掉实现，每个用例重新装配默认返回值
    vi.mocked(host.toast).mockReset().mockResolvedValue(undefined);
    vi.mocked(host.writeClipboard).mockReset().mockResolvedValue(undefined);
    vi.mocked(host.readFile).mockReset().mockResolvedValue({ content: 'source\n' });
    vi.mocked(host.writeFile).mockReset().mockResolvedValue({ written: true });
  });

  afterEach(() => {
    hideFileContextMenu();
    // 关闭大窗口/文本对话框/历史对话框，解除它们注册的 document 监听
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    // 执行排队的 setTimeout(0)，让全局 click 关闭监听注册后自清理
    vi.runAllTimers();
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    vi.useRealTimers();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  describe('渲染', () => {
    it('在指针位置渲染全部菜单项与 4 条分隔线', () => {
      showWithContext(service);

      const menu = getMenu();
      expect(menu.style.left).toBe('10px');
      expect(menu.style.top).toBe('10px');
      expectThemedClass(menu, 'gm-filectx-menu');
      expectNoHardcodedHex(menu);

      const labels = (Array.from(menu.children) as HTMLElement[])
        .filter(el => !el.classList.contains('gm-filectx-sep'))
        .map(el => el.textContent);
      expect(labels).toEqual(ALL_LABELS);

      const separators = (Array.from(menu.children) as HTMLElement[]).filter(el => el.classList.contains('gm-filectx-sep'));
      expect(separators).toHaveLength(4);
    });

    it('缺少提交上下文时，依赖版本的菜单项全部禁用', () => {
      showFileContextMenu(createContextMenuEvent(), fileDiff, service, DIRECTORY);

      const menu = getMenu();
      for (const label of VERSION_LABELS) {
        const item = findMenuItem(menu, label)!;
        expect(item.classList.contains('gm-filectx-item-disabled')).toBe(true);
        expect(item.getAttribute('aria-disabled')).toBe('true');
      }
      expect(findMenuItem(menu, '显示差异')!.classList.contains('gm-filectx-item-disabled')).toBe(false);
      expect(findMenuItem(menu, '编辑源文件')!.classList.contains('gm-filectx-item-disabled')).toBe(false);
    });

    it('回滚项为危险样式，普通项为默认样式', () => {
      showWithContext(service);

      const menu = getMenu();
      expect(findMenuItem(menu, '回滚选中更改')!.classList.contains('gm-filectx-item-danger')).toBe(true);
      expectThemedClass(findMenuItem(menu, '显示差异')!, 'gm-filectx-item');
    });

    it('二进制与已删除文件不显示编辑源文件入口', () => {
      showFileContextMenu(
        createContextMenuEvent(),
        { ...fileDiff, path: 'assets/logo.png', binary: true },
        service,
        DIRECTORY,
        { commitHash: COMMIT, baseHash: BASE },
      );
      expect(findMenuItem(getMenu(), '编辑源文件')).toBeUndefined();
      expect(findMenuItem(getMenu(), '打开仓库版本')).toBeTruthy();
      hideFileContextMenu();

      showFileContextMenu(
        createContextMenuEvent(),
        { ...fileDiff, path: 'src/gone.ts', status: 'deleted' },
        service,
        DIRECTORY,
        { commitHash: COMMIT, baseHash: BASE },
      );
      expect(findMenuItem(getMenu(), '编辑源文件')).toBeUndefined();
    });

    it('读取到含 NUL 的二进制内容时不打开文本编辑器', async () => {
      vi.mocked(host.readFile).mockResolvedValueOnce({ content: 'PK\u0000\u0001' });
      showWithContext(service);

      findMenuItem(getMenu(), '编辑源文件')!.click();
      await flush();

      expect(document.querySelector('#git-file-text-dialog')).toBeNull();
      expect(host.toast).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error', message: '二进制文件无法以文本显示' }),
      );
    });

    it('手动切到其他项目时禁用源文件编辑，并提示原因', async () => {
      showWithContext(service, { allowHostFiles: false });

      const item = findMenuItem(getMenu(), '编辑源文件')!;
      expect(item.classList.contains('gm-filectx-item-disabled')).toBe(true);
      expect(item.getAttribute('aria-disabled')).toBe('true');
      expect(item.title).toContain('仅当前会话项目可编辑源文件');

      item.click();
      await flush();
      expect(host.readFile).not.toHaveBeenCalled();
    });

    it('悬停高亮、移出恢复；禁用项不显示高亮', () => {
      showFileContextMenu(createContextMenuEvent(), fileDiff, service, DIRECTORY);

      const normal = findMenuItem(getMenu(), '显示差异')!;
      normal.dispatchEvent(new MouseEvent('mouseenter'));
      expect(normal.classList.contains('gm-filectx-item-hover')).toBe(true);
      normal.dispatchEvent(new MouseEvent('mouseleave'));
      expect(normal.classList.contains('gm-filectx-item-hover')).toBe(false);

      const disabled = findMenuItem(getMenu(), '与本地比较')!;
      disabled.dispatchEvent(new MouseEvent('mouseenter'));
      expect(disabled.classList.contains('gm-filectx-item-hover')).toBe(false);
    });

    it('点击分隔线 / 禁用项 / 嵌套元素不应关闭菜单或执行动作', async () => {
      showFileContextMenu(createContextMenuEvent(), fileDiff, service, DIRECTORY);
      vi.runAllTimers();

      const menu = getMenu();
      const separator = (Array.from(menu.children) as HTMLElement[]).find(el => el.classList.contains('gm-filectx-sep'))!;
      separator.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(document.getElementById('git-file-context-menu')).toBeTruthy();

      findMenuItem(menu, '与本地比较')!.click();
      await flush();
      expect(document.getElementById('git-file-context-menu')).toBeTruthy();

      const item = findMenuItem(menu, '显示差异')!;
      const nested = document.createElement('div');
      nested.textContent = '显示差异';
      item.appendChild(nested);
      nested.click();
      await flush();
      expect(document.getElementById('git-file-context-menu')).toBeTruthy();
    });

    it('点击菜单外部或按 Escape 应关闭菜单', () => {
      showWithContext(service);
      vi.runAllTimers();
      expect(document.getElementById('git-file-context-menu')).toBeTruthy();

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(document.getElementById('git-file-context-menu')).toBeNull();

      showWithContext(service);
      vi.runAllTimers();
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(document.getElementById('git-file-context-menu')).toBeNull();
    });

    it('重复打开菜单只保留一个', () => {
      showWithContext(service);
      showWithContext(service);
      expect(document.querySelectorAll('#git-file-context-menu')).toHaveLength(1);
    });
  });

  describe('菜单动作', () => {
    it('显示差异：调用内联选中回调并关闭菜单', async () => {
      const onShowDiff = vi.fn();
      showWithContext(service, { onShowDiff });

      findMenuItem(getMenu(), '显示差异')!.click();
      await flush();

      expect(onShowDiff).toHaveBeenCalledTimes(1);
      expect(document.getElementById('git-file-context-menu')).toBeNull();
    });

    it('新窗口显示差异：打开大窗口并渲染当前文件', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '新窗口显示差异')!.click();
      await flush();

      const overlay = document.getElementById('git-file-diff-window');
      expect(overlay).toBeTruthy();
      const row = overlay!.querySelector('[data-path="src/app.ts"]') as HTMLElement;
      expect(row.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
      expect(row.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
      expect(row.getAttribute('title')).toBe('src/app.ts');
      expect(document.getElementById('git-file-context-menu')).toBeNull();
    });

    it('与本地比较：拉取 diffVsLocal 后打开大窗口', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '与本地比较')!.click();
      await flush();

      expect(service.diffVsLocal).toHaveBeenCalledWith(DIRECTORY, COMMIT);
      expect(document.getElementById('git-file-diff-window')).toBeTruthy();
    });

    it('与本地比较：没有差异时提示 info，不打开窗口', async () => {
      vi.mocked(service.diffVsLocal).mockResolvedValueOnce([]);
      showWithContext(service);

      findMenuItem(getMenu(), '与本地比较')!.click();
      await flush();

      expect(host.toast).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'info', message: '与本地没有差异' }),
      );
      expect(document.getElementById('git-file-diff-window')).toBeNull();
    });

    it('比较改动前与本地：按父提交读取单文件差异', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '比较改动前与本地')!.click();
      await flush();

      expect(service.getFileDiff).toHaveBeenCalledWith(DIRECTORY, 'src/app.ts', BASE, '', undefined);
      expect(document.getElementById('git-file-diff-window')).toBeTruthy();
    });

    it('编辑源文件：读取工作区内容并打开可编辑对话框，保存写回宿主', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '编辑源文件')!.click();
      await flush();

      expect(host.readFile).toHaveBeenCalledWith('src/app.ts');
      const area = document.querySelector('#git-file-text-dialog textarea') as HTMLTextAreaElement;
      expect(area).toBeTruthy();
      expect(area.value).toBe('source\n');
      expect(area.readOnly).toBe(false);

      area.value = 'changed\n';
      (document.querySelector('[data-action="save"]') as HTMLElement).click();
      await flush();

      expect(host.writeFile).toHaveBeenCalledWith('src/app.ts', 'changed\n');
      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: '文件已保存' }));
      expect(document.getElementById('git-file-text-dialog')).toBeNull();
    });

    it('编辑源文件：按路径自动识别语言并渲染行号与语法高亮', async () => {
      vi.mocked(host.readFile).mockResolvedValueOnce({ content: 'const value = 1; // note\n' });
      showWithContext(service);

      findMenuItem(getMenu(), '编辑源文件')!.click();
      await flush();

      const dialog = document.getElementById('git-file-text-dialog') as HTMLElement;
      const panel = dialog.querySelector('.gm-textview-dialog') as HTMLElement;
      expect(panel.getAttribute('data-language')).toBe('typescript');
      expect(dialog.querySelector('.gm-textview-lang')?.textContent).toBe('TypeScript');
      expect(dialog.querySelector('[data-role="gutter"]')?.textContent).toBe('1\n2');
      const highlight = dialog.querySelector('[data-role="highlight"]') as HTMLElement;
      expect(highlight.querySelector('.gm-syntax-keyword')?.textContent).toBe('const');
      expect(highlight.querySelector('.gm-syntax-number')?.textContent).toBe('1');
      expect(highlight.querySelector('.gm-syntax-comment')?.textContent).toBe('// note');
      expect(highlight.textContent?.replace('​', '')).toBe('const value = 1; // note\n');
    });

    it('编辑源文件：读取失败时提示错误并保留菜单已关闭', async () => {
      vi.mocked(host.readFile).mockRejectedValueOnce(new Error('BAD_PATH'));
      showWithContext(service);

      findMenuItem(getMenu(), '编辑源文件')!.click();
      await flush();

      expect(host.toast).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error', message: expect.stringContaining('读取源文件失败') }),
      );
      expect(document.getElementById('git-file-text-dialog')).toBeNull();
    });

    it('打开仓库版本：读取指定提交内容并以只读方式展示', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '打开仓库版本')!.click();
      await flush();

      expect(service.getFileContent).toHaveBeenCalledWith(DIRECTORY, 'src/app.ts', COMMIT);
      const area = document.querySelector('#git-file-text-dialog textarea') as HTMLTextAreaElement;
      expect(area.value).toBe('repo version\n');
      expect(area.readOnly).toBe(true);
      expect(document.querySelector('[data-action="save"]')).toBeNull();
    });

    it('打开仓库版本：二进制文件只提示不展示', async () => {
      vi.mocked(service.getFileContent).mockResolvedValueOnce({ content: '', binary: true, truncated: false });
      showWithContext(service);

      findMenuItem(getMenu(), '打开仓库版本')!.click();
      await flush();

      expect(host.toast).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error', message: '二进制文件无法以文本显示' }),
      );
      expect(document.getElementById('git-file-text-dialog')).toBeNull();
    });

    it('回滚选中更改：确认后调用 revertFile', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '回滚选中更改')!.click();
      await flush();
      expect(document.getElementById('confirm-message')?.textContent).toContain('src/app.ts');

      clickConfirmOk();
      await flush();

      expect(service.revertFile).toHaveBeenCalledWith(DIRECTORY, 'src/app.ts', COMMIT, undefined);
      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });

    it('摘取选中更改：确认后调用 applyFileChanges', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '摘取选中更改')!.click();
      await flush();
      clickConfirmOk();
      await flush();

      expect(service.applyFileChanges).toHaveBeenCalledWith(DIRECTORY, 'src/app.ts', COMMIT, undefined);
    });

    it('创建补丁：读取 patch 并放入只读查看器', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '创建补丁')!.click();
      await flush();

      expect(service.getFilePatch).toHaveBeenCalledWith(DIRECTORY, 'src/app.ts', BASE, COMMIT, undefined);
      const area = document.querySelector('#git-file-text-dialog textarea') as HTMLTextAreaElement;
      expect(area.value).toContain('diff --git');
      expect(area.readOnly).toBe(true);
      const panel = document.querySelector('#git-file-text-dialog .gm-textview-dialog') as HTMLElement;
      expect(panel.getAttribute('data-language')).toBe('diff');
      expect(panel.querySelector('.gm-textview-lang')?.textContent).toBe('Diff');
      expect(panel.querySelector('.gm-syntax-insert')?.textContent).toBe('+new');

      // 另存为：弹出路径输入，确认后通过宿主写入项目内文件
      (document.querySelector('[data-action="save-as"]') as HTMLElement).click();
      await flush();
      submitPrompt('patches/app.patch');
      await flush();
      expect(host.writeFile).toHaveBeenCalledWith('patches/app.patch', expect.stringContaining('diff --git'));
    });

    it('手动切到其他项目时补丁不提供另存为，并提示复制内容', async () => {
      showWithContext(service, { allowHostFiles: false });

      findMenuItem(getMenu(), '创建补丁')!.click();
      await flush();

      expect(document.querySelector('[data-action="save-as"]')).toBeNull();
      const dialog = document.querySelector('#git-file-text-dialog') as HTMLElement;
      expect(dialog.textContent).toContain('仅可保存到当前会话项目的文件');
      expect(host.writeFile).not.toHaveBeenCalled();
    });

    it('从版本获取：输入版本并确认后调用 checkoutFile', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '从版本获取')!.click();
      await flush();

      submitPrompt('HEAD~2');
      await flush();
      clickConfirmOk();
      await flush();

      expect(service.checkoutFile).toHaveBeenCalledWith(DIRECTORY, 'src/app.ts', 'HEAD~2');
      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });

    it('此处为止的历史：拉取文件历史并打开列表', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '此处为止的历史')!.click();
      await flush();

      expect(service.getFileHistory).toHaveBeenCalledWith(DIRECTORY, 'src/app.ts', COMMIT, 50);
      const history = document.getElementById('git-file-history-dialog');
      expect(history).toBeTruthy();
      expect(history!.textContent).toContain('feat: 演示');
      expect(history!.querySelector('.gm-history-rev')?.textContent).toBe(COMMIT.slice(0, 7));
      expect(history!.querySelector('.gm-history-count')?.textContent).toBe('1 条提交');
      expect(history!.querySelector('.gm-history-author')?.textContent).toBe('测试者');
      expect(history!.querySelector('.gm-history-date')?.getAttribute('title')).toBeTruthy();
    });

    it('文件历史：复制按钮复制完整哈希并给出反馈', async () => {
      showWithContext(service);

      findMenuItem(getMenu(), '此处为止的历史')!.click();
      await flush();

      const copyButton = document.querySelector('.gm-history-copy') as HTMLButtonElement;
      expect(copyButton).toBeTruthy();
      expect(copyButton.getAttribute('aria-label')).toContain('复制提交哈希');
      copyButton.click();
      await flush();

      expect(host.writeClipboard).toHaveBeenCalledWith(COMMIT);
      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: '已复制到剪贴板' }));
      expect(copyButton.classList.contains('is-copied')).toBe(true);
    });

    it('文件历史：无提交时显示带说明的空态', async () => {
      vi.mocked(service.getFileHistory).mockResolvedValueOnce([]);
      showWithContext(service);

      findMenuItem(getMenu(), '此处为止的历史')!.click();
      await flush();

      const history = document.getElementById('git-file-history-dialog')!;
      expect(history.querySelector('.gm-file-diff-empty-mark')).toBeTruthy();
      expect(history.textContent).toContain('暂无历史');
      expect(history.textContent).toContain('截至该版本，还没有提交修改过这个文件');
    });
  });

  describe('hideFileContextMenu', () => {
    it('移除已存在的菜单，无菜单时调用不报错', () => {
      showWithContext(service);
      expect(document.getElementById('git-file-context-menu')).toBeTruthy();

      hideFileContextMenu();
      expect(document.getElementById('git-file-context-menu')).toBeNull();
      expect(() => hideFileContextMenu()).not.toThrow();
    });
  });
});
