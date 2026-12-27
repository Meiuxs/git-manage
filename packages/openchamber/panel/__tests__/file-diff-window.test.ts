/**
 * 变更文件大窗口单元测试
 * 覆盖树/列表切换、过滤、选中预览、换行、右键回调与关闭。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showFileDiffWindow } from '../components/file-diff-window';
import { showTextDialog } from '../components/file-dialogs';
import { createInitialState, getState, setState, NAV_DIFF_FILE_EVENT } from '../state';
import type { FileDiff } from '../state';
import type { ServiceClient } from '../service';
import { setLocale, t } from '../i18n';
import { selectDiffOption, diffOptionChecked } from './diff-options-helpers';

/** 测试差异 */
const diffs: FileDiff[] = [
  {
    path: 'src/app.ts',
    additions: 3,
    deletions: 1,
    lines: [
      { type: 'context', content: 'const a = 1;', oldLine: 1, newLine: 1 },
      { type: 'delete', content: 'const removed = 0;', oldLine: 2 },
      { type: 'add', content: 'const b = 2;', newLine: 2 },
    ],
  },
  { path: 'src/lib/util.ts', additions: 1, deletions: 0, lines: [] },
  { path: 'README.md', additions: 2, deletions: 2, lines: [] },
];

/** 打开窗口 */
function openWindow(overrides: Partial<Parameters<typeof showFileDiffWindow>[0]> = {}) {
  return showFileDiffWindow({
    title: '变更文件',
    diffs,
    selectedPath: 'src/app.ts',
    service: {} as ServiceClient,
    directory: '/repo',
    ...overrides,
  });
}

describe('file-diff-window', () => {
  beforeEach(() => {
    // 换行/忽略空白为全局共享状态，用例间必须隔离
    setState(s => Object.assign(s, createInitialState()));
  });

  afterEach(() => {
    setLocale('zh-CN');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.innerHTML = '';
  });

  it('小集合自动扁平展示全部文件，并渲染初始选中文件的差异', () => {
    setLocale('zh-CN');
    const handle = openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;

    expect(overlay.querySelector('[data-dir-path="src"]')).toBeNull();
    expect(overlay.querySelector('.gm-file-tree')).toBeNull();
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(3);
    expect(overlay.querySelector('.gm-filediff-window-list')?.getAttribute('role')).toBe('listbox');
    expect(overlay.querySelector('[data-view="flat"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('src/app.ts');
    // 大窗口默认并排：上下文行 + 新增行各占一行，旧/新两列同时渲染
    expect(overlay.querySelector('[data-role="content"]')?.classList.contains('gm-split-diff')).toBe(true);
    expect(overlay.querySelectorAll('.gm-split-row')).toHaveLength(2);
    expect(overlay.querySelector('.gm-split-head')?.textContent).toContain('原始');
    expect(handle).toBeTruthy();
  });

  it('显示选项菜单在并排与统一视图之间切换', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;

    expect(content.classList.contains('gm-split-diff')).toBe(true);
    expect(overlay.querySelectorAll('.gm-split-row')).toHaveLength(2);
    expect(diffOptionChecked(overlay, 'layout-split')).toBe(true);

    selectDiffOption(overlay, 'layout-unified');
    expect(content.classList.contains('gm-split-diff')).toBe(false);
    expect(overlay.querySelectorAll('.gm-diff-line')).toHaveLength(3);
    expect(diffOptionChecked(overlay, 'layout-unified')).toBe(true);

    selectDiffOption(overlay, 'layout-split');
    expect(content.classList.contains('gm-split-diff')).toBe(true);
    expect(overlay.querySelectorAll('.gm-split-row')).toHaveLength(2);
  });

  it('点击文件更新预览；过滤框按路径筛选；可切换列表视图', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;

    (overlay.querySelector('[data-path="README.md"]') as HTMLElement).click();
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('README.md');

    const filter = overlay.querySelector('[data-role="filter"]') as HTMLInputElement;
    filter.value = 'util';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(1);

    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    (overlay.querySelector('[data-view="flat"]') as HTMLElement).click();
    expect(overlay.querySelector('.gm-file-tree')).toBeNull();
    expect(overlay.querySelector('[data-path="src/app.ts"]')?.textContent).toContain('src/app.ts');
  });

  it('显示选项菜单切换自动换行与全局状态同步', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;

    expect(content.classList.contains('gm-wrap-lines')).toBe(true);
    expect(content.classList.contains('gm-split-diff')).toBe(true);
    expect(diffOptionChecked(overlay, 'wrap')).toBe(true);

    selectDiffOption(overlay, 'wrap');
    expect(content.classList.contains('gm-wrap-lines')).toBe(false);
    expect(content.classList.contains('gm-split-diff')).toBe(true);
    expect(getState().diffWrapLines).toBe(false);
    expect(diffOptionChecked(overlay, 'wrap')).toBe(false);

    selectDiffOption(overlay, 'wrap');
    expect(content.classList.contains('gm-wrap-lines')).toBe(true);
    expect(getState().diffWrapLines).toBe(true);
    expect(diffOptionChecked(overlay, 'wrap')).toBe(true);
  });

  it('预览标题提供上/下文件按钮，并在可见文件间循环切换', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.textContent;

    expect(overlay.querySelector('[data-action="prev-file"]')).toBeTruthy();
    expect(overlay.querySelector('[data-action="next-file"]')).toBeTruthy();
    expect(path()).toBe('src/app.ts');

    (overlay.querySelector('[data-action="next-file"]') as HTMLElement).click();
    expect(path()).toBe('src/lib/util.ts');
    (overlay.querySelector('[data-action="next-file"]') as HTMLElement).click();
    expect(path()).toBe('README.md');
    (overlay.querySelector('[data-action="next-file"]') as HTMLElement).click();
    expect(path()).toBe('src/app.ts');
    (overlay.querySelector('[data-action="prev-file"]') as HTMLElement).click();
    expect(path()).toBe('README.md');
  });

  it('Alt+↑/↓ 事件在大窗口内跳转文件', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.textContent;

    window.dispatchEvent(new CustomEvent(NAV_DIFF_FILE_EVENT, { detail: { delta: 1 } }));
    expect(path()).toBe('src/lib/util.ts');
    window.dispatchEvent(new CustomEvent(NAV_DIFF_FILE_EVENT, { detail: { delta: -1 } }));
    expect(path()).toBe('src/app.ts');
  });

  it('显示选项菜单保持打开，可连续切换多个选项并实时刷新勾选态', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const trigger = overlay.querySelector('[data-action="diff-options"]') as HTMLButtonElement;
    trigger.click();
    const menu = document.getElementById('git-dropdown-menu')!;
    menu.querySelector('[data-id="wrap"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('git-dropdown-menu')).toBe(menu);
    expect(getState().diffWrapLines).toBe(false);
    expect(menu.querySelector('[data-id="wrap"] .gm-dropdown-check')?.textContent).toBe('');
    expect(overlay.querySelector('[data-role="content"]')?.classList.contains('gm-wrap-lines')).toBe(false);

    menu.querySelector('[data-id="ignore"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('git-dropdown-menu')).toBe(menu);
    expect(getState().diffIgnoreWhitespace).toBe(true);
    expect(menu.querySelector('[data-id="ignore"] .gm-dropdown-check')?.textContent).toBe('✓');

    menu.querySelector('[data-id="layout-unified"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('git-dropdown-menu')).toBe(menu);
    expect(overlay.querySelector('[data-role="content"]')?.classList.contains('gm-split-diff')).toBe(false);
    expect(menu.querySelector('[data-id="layout-unified"] .gm-dropdown-check')?.textContent).toBe('✓');
    expect(menu.querySelector('[data-id="layout-split"] .gm-dropdown-check')?.textContent).toBe('');

    trigger.click();
    expect(document.getElementById('git-dropdown-menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('忽略空白通过 getDiffs 获取实时列表并刷新窗口内容', () => {
    let liveDiffs: FileDiff[] = diffs;
    openWindow({ getDiffs: () => liveDiffs });
    const overlay = document.getElementById('git-file-diff-window')!;

    expect(diffOptionChecked(overlay, 'ignore')).toBe(false);
    selectDiffOption(overlay, 'ignore');
    expect(getState().diffIgnoreWhitespace).toBe(true);

    liveDiffs = [
      {
        path: 'src/app.ts',
        additions: 1,
        deletions: 0,
        lines: [{ type: 'add', content: 'const b = 2;', newLine: 2 }],
      },
    ];
    setState(s => { s.diffs = liveDiffs; });
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(1);
    expect(overlay.querySelector('[data-role="stats"]')?.textContent).toContain('1 · +1 -0');
    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;
    expect(content.querySelectorAll('.gm-split-row')).toHaveLength(1);
    expect(content.textContent).toContain('const b = 2;');
    expect(content.textContent).not.toContain('const a = 1;');
    expect(diffOptionChecked(overlay, 'ignore')).toBe(true);
  });

  it('忽略空白在无 getDiffs 时通过 reloadDiffs 重新加载', async () => {
    const reloadDiffs = vi.fn(async () => [
      { path: 'README.md', additions: 0, deletions: 0, lines: [] } as FileDiff,
    ]);
    openWindow({ reloadDiffs });
    const overlay = document.getElementById('git-file-diff-window')!;

    selectDiffOption(overlay, 'ignore');
    await vi.waitFor(() => {
      expect(reloadDiffs).toHaveBeenCalledWith(true);
      expect(overlay.querySelector('[data-path="README.md"]')).toBeTruthy();
    });
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('README.md');

    selectDiffOption(overlay, 'ignore');
    await vi.waitFor(() => {
      expect(reloadDiffs).toHaveBeenLastCalledWith(false);
    });
  });

  it('侧栏分隔条支持键盘调整并同步 aria-valuenow', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const side = overlay.querySelector('.gm-filediff-side') as HTMLElement;
    const resizer = overlay.querySelector('.gm-filediff-side-resizer') as HTMLElement;

    expect(side.style.width).toBe('320px');
    expect(resizer.getAttribute('aria-valuenow')).toBe('320');

    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(side.style.width).toBe('336px');
    expect(resizer.getAttribute('aria-valuenow')).toBe('336');

    resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(side.style.width).toBe('320px');
    expect(resizer.getAttribute('aria-valuenow')).toBe('320');
  });

  it('loadDiff 模式按需加载选中文件，失败显示重试，忽略空白切换重新加载', async () => {
    let fail = true;
    const loadDiff = vi.fn(async (diff: FileDiff): Promise<FileDiff> => {
      if (diff.path === 'src/app.ts' && fail) {
        fail = false;
        throw new Error('boom');
      }
      return {
        ...diff,
        lines: [{ type: 'add', content: `loaded ${diff.path}`, newLine: 1 }],
      };
    });
    openWindow({ loadDiff });
    const overlay = document.getElementById('git-file-diff-window')!;
    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;

    await vi.waitFor(() => {
      expect(overlay.querySelector('.gm-workspace-diff-error')).not.toBeNull();
    });
    (overlay.querySelector('.gm-workspace-diff-retry') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(content.textContent).toContain('loaded src/app.ts');
    });

    // 切换文件再加载对应差异
    (overlay.querySelector('[data-path="README.md"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(content.textContent).toContain('loaded README.md');
      expect(loadDiff).toHaveBeenCalledWith(expect.objectContaining({ path: 'README.md' }));
    });

    // 忽略空白切换重新按需加载当前文件
    const callsBefore = loadDiff.mock.calls.length;
    selectDiffOption(overlay, 'ignore');
    await vi.waitFor(() => {
      expect(loadDiff.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it('二进制与已删除文件隐藏编辑源文件按钮，切回文本文件后恢复', () => {
    openWindow({
      diffs: [
        { path: 'a.txt', additions: 1, deletions: 0, lines: [] },
        { path: 'logo.png', binary: true, additions: 0, deletions: 0, lines: [] },
        { path: 'gone.ts', status: 'deleted', additions: 0, deletions: 1, lines: [] },
      ],
      selectedPath: 'a.txt',
    });
    const overlay = document.getElementById('git-file-diff-window')!;
    const editButton = overlay.querySelector('[data-action="edit-source"]') as HTMLButtonElement;
    expect(editButton.hidden).toBe(false);

    (overlay.querySelector('[data-path="logo.png"]') as HTMLElement).click();
    expect(editButton.hidden).toBe(true);
    (overlay.querySelector('[data-path="gone.ts"]') as HTMLElement).click();
    expect(editButton.hidden).toBe(true);
    (overlay.querySelector('[data-path="a.txt"]') as HTMLElement).click();
    expect(editButton.hidden).toBe(false);
  });

  it('右键文件回调携带选中函数，关闭按钮与 Escape 都能关闭', () => {
    const onFileContextMenu = vi.fn();
    openWindow({ onFileContextMenu });
    const overlay = document.getElementById('git-file-diff-window')!;

    const file = overlay.querySelector('[data-path="src/lib/util.ts"]') as HTMLElement;
    file.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(onFileContextMenu).toHaveBeenCalledTimes(1);
    const select = onFileContextMenu.mock.calls[0]![2] as () => void;
    select();
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('src/lib/util.ts');

    (overlay.querySelector('[data-action="close"]') as HTMLElement).click();
    expect(document.getElementById('git-file-diff-window')).toBeNull();

    openWindow();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('重复打开只保留一个窗口，旧窗口的 document 监听被清理', () => {
    const first = openWindow();
    const second = openWindow({ title: '第二次' });

    expect(document.querySelectorAll('#git-file-diff-window')).toHaveLength(1);
    expect(document.getElementById('git-file-diff-window')?.textContent).toContain('第二次');
    // 关闭其中一个句柄不会误删新窗口
    first.close();
    expect(document.getElementById('git-file-diff-window')).toBeTruthy();
    second.close();
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('Escape 只关闭最上层对话框，底层大窗口保持打开', () => {
    openWindow();
    showTextDialog({ title: '查看', content: 'text', readOnly: true });

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(document.getElementById('git-file-text-dialog')).toBeNull();
    expect(document.getElementById('git-file-diff-window')).toBeTruthy();
  });

  it('树状列表使用 tree/treeitem 语义，方向键切换文件并可折叠/展开目录', () => {
    setState(s => { s.diffViewMode = 'tree'; });
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const list = overlay.querySelector('.gm-filediff-window-list') as HTMLElement;
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.textContent;
    expect(overlay.getAttribute('role')).toBe('dialog');
    expect(overlay.getAttribute('aria-modal')).toBe('true');
    expect(overlay.querySelector('.gm-filediff-dialog')?.getAttribute('role')).toBeNull();
    expect(list.getAttribute('role')).toBe('tree');
    expect(list.getAttribute('aria-activedescendant')).toBeTruthy();
    expect(overlay.querySelector('[data-dir-path="src"]')?.getAttribute('aria-level')).toBe('1');
    expect(overlay.querySelector('[data-path="src/app.ts"]')?.getAttribute('aria-level')).toBe('2');

    const press = (key: string, init: KeyboardEventInit = {}) => {
      list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
    };
    press('ArrowUp');
    expect(path()).toBe('src/lib/util.ts');
    press('End');
    expect(path()).toBe('README.md');
    press('Home');
    expect(path()).toBe('src/lib/util.ts');
    press('ArrowUp');
    press('ArrowUp');
    expect(overlay.querySelector('.gm-file-diff-item--active')?.getAttribute('data-dir-path')).toBe('src');
    press('ArrowLeft');
    expect(overlay.querySelector('[data-dir-path="src"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(overlay.querySelector('[data-path="src/app.ts"]')).toBeNull();
    press('ArrowRight');
    expect(overlay.querySelector('[data-dir-path="src"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(overlay.querySelector('[data-path="src/app.ts"]')).not.toBeNull();
  });

  it('扁平模式切换为 listbox/option 语义', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const list = overlay.querySelector('.gm-filediff-window-list') as HTMLElement;
    (overlay.querySelector('[data-view="flat"]') as HTMLElement).click();
    expect(list.getAttribute('role')).toBe('listbox');
    expect(overlay.querySelectorAll('[data-path][role="option"]').length).toBe(3);
    expect(overlay.querySelector('.gm-file-tree')).toBeNull();
  });

  it('对话框焦点陷阱与关闭后焦点归还', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const handle = openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    expect(overlay.contains(document.activeElement)).toBe(true);

    // 焦点意外跑到对话框外时，Tab 会拉回第一个可聚焦控件
    trigger.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(overlay.contains(document.activeElement)).toBe(true);

    handle.close();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('工具栏按钮与双击标题栏可最大化/还原大窗口', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const dialog = overlay.querySelector('.gm-filediff-dialog') as HTMLElement;
    const button = overlay.querySelector('[data-action="toggle-maximize"]') as HTMLButtonElement;
    expect(button.getAttribute('aria-pressed')).toBe('false');
    button.click();
    expect(dialog.classList.contains('gm-filediff-dialog--maximized')).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe(t('file.restoreWindow'));

    (overlay.querySelector('.gm-filediff-toolbar') as HTMLElement)
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(dialog.classList.contains('gm-filediff-dialog--maximized')).toBe(false);
    expect(button.getAttribute('aria-label')).toBe(t('file.maximize'));
  });

  it('工作区大窗口支持按未暂存/已暂存/未跟踪筛选', () => {
    openWindow({
      diffs: [
        { id: 'unstaged:a.ts', path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, lines: [] },
        { id: 'staged:b.ts', path: 'src/b.ts', status: 'modified', additions: 1, deletions: 0, lines: [] },
        { id: 'unstaged:u.ts', path: 'src/u.ts', status: 'untracked', additions: 1, deletions: 0, lines: [] },
      ],
      selectedPath: 'src/a.ts',
    });
    const overlay = document.getElementById('git-file-diff-window')!;
    const select = overlay.querySelector('[data-role="side-filter"]') as HTMLSelectElement;
    expect(select.hidden).toBe(false);
    select.value = 'staged';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(Array.from(overlay.querySelectorAll('[data-key]')).map(el => el.getAttribute('data-key'))).toEqual(['staged:b.ts']);
    select.value = 'untracked';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(Array.from(overlay.querySelectorAll('[data-key]')).map(el => el.getAttribute('data-key'))).toEqual(['unstaged:u.ts']);
    select.value = 'unstaged';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(overlay.querySelectorAll('[data-key]')).toHaveLength(2);
  });

  it('超过 200 项时虚拟渲染列表，键盘仍可跳到末尾文件', () => {
    const many: FileDiff[] = Array.from({ length: 260 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      additions: 1,
      deletions: 0,
      lines: [],
    }));
    openWindow({ diffs: many, selectedPath: 'src/file-0.ts' });
    const overlay = document.getElementById('git-file-diff-window')!;
    const list = overlay.querySelector('.gm-filediff-window-list') as HTMLElement;
    expect(list.classList.contains('gm-filediff-window-list--virtual')).toBe(true);
    expect(overlay.querySelectorAll('[data-path]').length).toBeLessThan(260);
    expect(overlay.querySelector('.gm-file-diff-virtual-spacer')).not.toBeNull();
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('src/file-259.ts');
  });

  it('差异加载失败提供重试与复制错误详情入口', async () => {
    const loadDiff = vi.fn(async (): Promise<FileDiff> => {
      throw new Error('boom-detail');
    });
    openWindow({ loadDiff });
    const overlay = document.getElementById('git-file-diff-window')!;
    await vi.waitFor(() => {
      expect(overlay.querySelector('.gm-workspace-diff-error')).not.toBeNull();
    });
    const buttons = Array.from(overlay.querySelectorAll<HTMLButtonElement>('.gm-workspace-diff-retry'));
    expect(buttons.map(button => button.textContent)).toEqual([t('workspace.retry'), t('file.copyErrorLog')]);
    buttons[1]!.click();
  });

  it('大窗口提供快捷键帮助入口，Escape 先关闭帮助再关闭大窗口', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    (overlay.querySelector('[data-action="shortcuts"]') as HTMLElement).click();
    expect(document.querySelectorAll('.gm-shortcuts-row').length).toBeGreaterThanOrEqual(8);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('.gm-shortcuts-row')).toBeNull();
    expect(document.getElementById('git-file-diff-window')).toBeTruthy();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('超过阈值且跨目录时默认树状展示，小集合自动扁平', () => {
    const many: FileDiff[] = Array.from({ length: 10 }, (_, index) => ({
      path: `dir${index % 3}/file-${index}.ts`,
      additions: 1,
      deletions: 0,
      lines: [],
    }));
    const handle = openWindow({ diffs: many, selectedPath: many[0]!.path });
    const overlay = document.getElementById('git-file-diff-window')!;
    expect(overlay.querySelector('.gm-file-tree')).not.toBeNull();
    expect(overlay.querySelector('[data-view="tree"]')?.getAttribute('aria-pressed')).toBe('true');
    (overlay.querySelector('[data-view="flat"]') as HTMLElement).click();
    expect(overlay.querySelector('.gm-file-tree')).toBeNull();
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(10);
    handle.close();
  });

  it('窗口内 Ctrl/Cmd+F 打开差异查找条，输入高亮计数且 Esc 只关闭查找条', () => {
    const searchDiffs: FileDiff[] = [{
      path: 'src/search.ts',
      additions: 2,
      deletions: 0,
      lines: [
        { type: 'add', content: 'const alpha = 1;', newLine: 1 },
        { type: 'add', content: 'const beta = 2;', newLine: 2 },
      ],
    }];
    openWindow({ diffs: searchDiffs, selectedPath: 'src/search.ts' });
    const overlay = document.getElementById('git-file-diff-window')!;
    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    const event = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    content.dispatchEvent(event);
    document.removeEventListener('keydown', outer);

    expect(event.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    const bar = overlay.querySelector('.gm-diff-search-bar') as HTMLElement;
    expect(bar.hidden).toBe(false);
    const input = bar.querySelector('[data-role="search-input"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    input.value = 'const';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(bar.querySelector('[data-role="search-count"]')?.textContent).toBe('1/2');
    expect(overlay.querySelectorAll('mark.gm-diff-search-hit').length).toBeGreaterThanOrEqual(2);

    // 查找条内的 Esc 只关闭查找并清理高亮，不关闭大窗口
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(bar.hidden).toBe(true);
    expect(document.getElementById('git-file-diff-window')).not.toBeNull();
    expect(overlay.querySelectorAll('mark.gm-diff-search-hit')).toHaveLength(0);
  });

  it('窗口内符号按钮可跳转到当前文件函数并高亮目标行', () => {
    const symbolDiffs: FileDiff[] = [{
      path: 'src/sym.ts',
      additions: 2,
      deletions: 0,
      lines: [
        { type: 'add', content: 'export function alpha() {', newLine: 5 },
        { type: 'add', content: 'export function beta() {', newLine: 9 },
      ],
    }];
    openWindow({ diffs: symbolDiffs, selectedPath: 'src/sym.ts' });
    const overlay = document.getElementById('git-file-diff-window')!;
    const button = overlay.querySelector('[data-action="symbol-jump"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    button.click();
    const items = Array.from(document.querySelectorAll<HTMLElement>('#git-dropdown-menu .gm-dropdown-item'));
    expect(items).toHaveLength(2);
    expect(items[1]!.textContent).toContain('beta');
    items[1]!.click();
    const row = overlay.querySelector('[data-new-line="9"]') as HTMLElement;
    expect(row.classList.contains('gm-diff-symbol-target')).toBe(true);
  });

  it('loadFullContext 在完整文件开启时懒加载并重绘，关闭后回退并清理缓存', async () => {
    setState(s => { s.diffFullContext = true; });
    const full: FileDiff = {
      path: 'src/app.ts',
      additions: 3,
      deletions: 1,
      lines: [
        { type: 'add', content: 'full-window-line-1', newLine: 1 },
        ...Array.from({ length: 12 }, (_, index) => ({
          type: 'context' as const,
          content: `full-window-context-${index}`,
          oldLine: index + 1,
          newLine: index + 2,
        })),
      ],
    };
    const loadFullContext = vi.fn(async (): Promise<FileDiff> => full);
    openWindow({ loadFullContext });
    const overlay = document.getElementById('git-file-diff-window')!;
    await vi.waitFor(() => {
      expect(loadFullContext).toHaveBeenCalledWith(expect.objectContaining({ path: 'src/app.ts' }));
      expect(overlay.querySelector('[data-role="content"]')?.textContent).toContain('full-window-context-11');
    });
    expect(diffOptionChecked(overlay, 'full-context')).toBe(true);

    // 关闭完整文件后回到原始短差异且不渲染折叠入口（短差异本身无长上下文）
    selectDiffOption(overlay, 'full-context');
    expect(getState().diffFullContext).toBe(false);
    expect(overlay.querySelector('[data-role="content"]')?.textContent).not.toContain('full-window-context-11');
    expect(diffOptionChecked(overlay, 'full-context')).toBe(false);

    // 再次开启会重新懒加载（缓存已清理）
    loadFullContext.mockClear();
    selectDiffOption(overlay, 'full-context');
    await vi.waitFor(() => {
      expect(loadFullContext).toHaveBeenCalledTimes(1);
      expect(overlay.querySelector('[data-role="content"]')?.textContent).toContain('full-window-context-11');
    });

    // 切换文件时旧完整差异不串台并加载新文件完整差异
    (overlay.querySelector('[data-path="README.md"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(loadFullContext).toHaveBeenCalledTimes(2);
    });
  });
});
