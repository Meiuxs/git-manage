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
import { setLocale } from '../i18n';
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

  it('默认树状展示全部文件，并渲染初始选中文件的差异', () => {
    setLocale('zh-CN');
    const handle = openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;

    expect(overlay.querySelector('[data-dir-path="src"]')).toBeTruthy();
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(3);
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
});
