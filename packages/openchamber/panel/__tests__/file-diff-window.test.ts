/**
 * 变更文件大窗口单元测试
 * 覆盖树/列表切换、过滤、选中预览、换行、右键回调与关闭。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showFileDiffWindow } from '../components/file-diff-window';
import { showTextDialog } from '../components/file-dialogs';
import {
  createInitialState,
  getState,
  setState,
  NAV_DIFF_FILE_EVENT,
  NAV_DIFF_CHANGE_EVENT,
} from '../state';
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
    const previewPath = overlay.querySelector('[data-role="preview-path"]') as HTMLElement;
    expect(previewPath.getAttribute('title')).toBe('src/app.ts');
    expect(previewPath.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
    expect(previewPath.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
    // 增删统计只在预览标题栏展示；文件行不显示统计，状态标记位于文件名右侧
    expect(overlay.querySelector('[data-role="preview-stats"] .gm-file-diff-additions')?.textContent).toBe('+3');
    expect(overlay.querySelector('[data-role="preview-stats"] .gm-file-diff-deletions')?.textContent).toBe('-1');
    const firstRow = overlay.querySelector('[data-path="src/app.ts"]') as HTMLElement;
    expect(firstRow.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
    expect(firstRow.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
    expect(firstRow.querySelector('.gm-file-diff-additions')).toBeNull();
    expect(firstRow.querySelector('.gm-file-diff-deletions')).toBeNull();
    const children = Array.from(firstRow.children);
    expect(children.indexOf(firstRow.querySelector('.gm-file-diff-path')!))
      .toBeLessThan(children.indexOf(firstRow.querySelector('.gm-file-diff-status')!));
    // 大窗口默认并排：上下文行 + 新增行各占一行，旧/新两列同时渲染
    expect(overlay.querySelector('[data-role="content"]')?.classList.contains('gm-split-diff')).toBe(true);
    expect(overlay.querySelectorAll('.gm-split-row')).toHaveLength(2);
    expect(overlay.querySelector('.gm-split-head')?.textContent).toContain('原始');
    expect(handle).toBeTruthy();
  });

  it('列表模式文件名优先、目录弱化后置；树状模式只显示文件名，完整路径保留在 title', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const listRow = overlay.querySelector('[data-path="src/lib/util.ts"]') as HTMLElement;
    const path = listRow.querySelector('.gm-file-diff-path') as HTMLElement;
    expect(path.querySelector('.gm-file-path-name')?.textContent).toBe('util.ts');
    expect(path.querySelector('.gm-file-path-dir')?.textContent).toBe('src/lib');
    expect(listRow.getAttribute('title')).toBe('src/lib/util.ts');
    const previewPath = overlay.querySelector('[data-role="preview-path"]') as HTMLElement;
    expect(previewPath.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
    expect(previewPath.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
    expect(previewPath.getAttribute('title')).toBe('src/app.ts');

    // 切到树状：文件行只显示文件名，目录由目录行表达
    (overlay.querySelector('[data-view="tree"]') as HTMLElement).click();
    const treeFile = overlay.querySelector('[data-path="src/lib/util.ts"]') as HTMLElement;
    expect(treeFile.querySelector('.gm-file-path-name')?.textContent).toBe('util.ts');
    expect(treeFile.querySelector('.gm-file-path-dir')).toBeNull();
    expect(treeFile.getAttribute('title')).toBe('src/lib/util.ts');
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
    expect(overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title')).toBe('README.md');

    const filter = overlay.querySelector('[data-role="filter"]') as HTMLInputElement;
    filter.value = 'util';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(1);

    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    (overlay.querySelector('[data-view="flat"]') as HTMLElement).click();
    expect(overlay.querySelector('.gm-file-tree')).toBeNull();
    const flatRow = overlay.querySelector('[data-path="src/app.ts"]') as HTMLElement;
    expect(flatRow.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
    expect(flatRow.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
    expect(flatRow.getAttribute('title')).toBe('src/app.ts');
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

  it('预览标题提供 ← 1/3 files → 文件步进器，并在可见文件间循环切换', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title');
    const fileCount = () => overlay.querySelector('.gm-diff-file-nav [data-role="file-count"]')?.textContent ?? '';

    expect(overlay.querySelector('[data-action="prev-file"]')).toBeTruthy();
    expect(overlay.querySelector('[data-action="next-file"]')).toBeTruthy();
    expect(overlay.querySelector('[data-action="prev-file"]')?.textContent).toBe('');
    expect(overlay.querySelector('[data-action="next-file"]')?.textContent).toBe('');
    expect(overlay.querySelector('[data-action="prev-file"] svg')).toBeTruthy();
    expect(overlay.querySelector('[data-action="next-file"] svg')).toBeTruthy();
    expect(path()).toBe('src/app.ts');
    expect(fileCount()).toContain('1/3');

    (overlay.querySelector('[data-action="next-file"]') as HTMLElement).click();
    expect(path()).toBe('src/lib/util.ts');
    expect(fileCount()).toContain('2/3');
    (overlay.querySelector('[data-action="next-file"]') as HTMLElement).click();
    expect(path()).toBe('README.md');
    expect(fileCount()).toContain('3/3');
    (overlay.querySelector('[data-action="next-file"]') as HTMLElement).click();
    expect(path()).toBe('src/app.ts');
    expect(fileCount()).toContain('1/3');
    (overlay.querySelector('[data-action="prev-file"]') as HTMLElement).click();
    expect(path()).toBe('README.md');
    expect(fileCount()).toContain('3/3');
  });

  it('Alt+↑/↓ 事件在大窗口内跳转文件', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title');

    window.dispatchEvent(new CustomEvent(NAV_DIFF_FILE_EVENT, { detail: { delta: 1 } }));
    expect(path()).toBe('src/lib/util.ts');
    window.dispatchEvent(new CustomEvent(NAV_DIFF_FILE_EVENT, { detail: { delta: -1 } }));
    expect(path()).toBe('src/app.ts');
  });

  it('↑/↓ 跳文件内多处更改，←/→ 切换文件，F7/Shift+F7 与布局切换保持当前项', () => {
    const multiHunk: FileDiff = {
      path: 'src/multi.ts',
      additions: 3,
      deletions: 1,
      lines: [
        { type: 'add', content: 'first-add', newLine: 1 },
        { type: 'context', content: 'ctx-1', oldLine: 1, newLine: 2 },
        { type: 'delete', content: 'old-line', oldLine: 2 },
        { type: 'add', content: 'second-add', newLine: 3 },
        { type: 'context', content: 'ctx-2', oldLine: 3, newLine: 4 },
        { type: 'add', content: 'third-add', newLine: 5 },
      ],
    };
    openWindow({
      diffs: [multiHunk, { path: 'src/empty.ts', additions: 0, deletions: 0, lines: [] }],
      selectedPath: 'src/multi.ts',
    });
    const overlay = document.getElementById('git-file-diff-window')!;
    const nav = overlay.querySelector('.gm-diff-change-nav') as HTMLElement;
    const fileNav = overlay.querySelector('.gm-diff-file-nav') as HTMLElement;
    expect(nav).not.toBeNull();
    expect(nav.hidden).toBe(false);
    expect(fileNav).not.toBeNull();
    expect(nav.querySelector('[data-role="change-count"]')).toBeNull();
    expect(nav.querySelector('[data-action="prev-change"]')?.textContent).toBe('');
    expect(nav.querySelector('[data-action="next-change"]')?.textContent).toBe('');
    expect(nav.querySelector('[data-action="prev-change"] svg')).toBeTruthy();
    expect(nav.querySelector('[data-action="next-change"] svg')).toBeTruthy();
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title');
    const fileCount = () => fileNav.querySelector('[data-role="file-count"]')?.textContent ?? '';
    expect(fileCount()).toContain('1/2');
    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;
    const scrollSpies = Array.from(content.querySelectorAll<HTMLElement>('[data-diff-change-start]')).map((anchor) => {
      const cell = anchor.firstElementChild as HTMLElement;
      const spy = vi.fn();
      cell.scrollIntoView = spy;
      return spy;
    });

    (nav.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    expect(scrollSpies[0]).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);
    expect(path()).toBe('src/multi.ts');
    expect(fileCount()).toContain('1/2');

    const nextEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true });
    window.dispatchEvent(nextEvent);
    expect(nextEvent.defaultPrevented).toBe(true);
    expect(scrollSpies[1]).toHaveBeenCalledTimes(1);
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="1"].gm-diff-change-current')).toHaveLength(1);
    expect(path()).toBe('src/multi.ts');
    expect(fileCount()).toContain('1/2');

    window.dispatchEvent(new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: -1 }, cancelable: true }));
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);

    // 切换并排/统一布局只重绘内容，步进器与当前项保持
    selectDiffOption(overlay, 'layout-unified');
    expect(overlay.querySelector('.gm-diff-change-nav')).toBe(nav);
    expect(nav.hidden).toBe(false);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);

    // 文件级 →：切到无逐行内容的文件，更改按钮隐藏、文件计数更新
    (fileNav.querySelector('[data-action="next-file"]') as HTMLButtonElement).click();
    expect(path()).toBe('src/empty.ts');
    expect(fileCount()).toContain('2/2');
    expect(nav.hidden).toBe(true);

    // 文件级 ←：切回多段修改文件，不沿用旧文件的选中变更块
    (fileNav.querySelector('[data-action="prev-file"]') as HTMLButtonElement).click();
    expect(path()).toBe('src/multi.ts');
    expect(fileCount()).toContain('1/2');
    expect(nav.hidden).toBe(false);
    expect(overlay.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);
  });

  it('到最后一处后 ↓ 切到下一个有更改的文件第一处，↑ 回到上一个有更改文件最后一处（跳过无更改文件）', async () => {
    const twoBlocks = (path: string): FileDiff => ({
      path,
      additions: 2,
      deletions: 0,
      lines: [
        { type: 'add', content: `${path}-first`, newLine: 1 },
        { type: 'context', content: 'ctx', oldLine: 1, newLine: 2 },
        { type: 'add', content: `${path}-second`, newLine: 3 },
      ],
    });
    openWindow({
      diffs: [
        twoBlocks('src/a.ts'),
        { path: 'src/empty.ts', additions: 0, deletions: 0, lines: [] },
        twoBlocks('src/c.ts'),
      ],
      selectedPath: 'src/a.ts',
    });
    const overlay = document.getElementById('git-file-diff-window')!;
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title') ?? '';
    const current = () => overlay.querySelector('.gm-diff-change-current')?.getAttribute('data-diff-change') ?? null;
    const fileCount = () => overlay.querySelector('.gm-diff-file-nav [data-role="file-count"]')?.textContent ?? '';
    const next = () => (overlay.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    const prev = () => (overlay.querySelector('[data-action="prev-change"]') as HTMLButtonElement).click();
    expect(path()).toBe('src/a.ts');
    expect(fileCount()).toContain('1/3');
    next();
    expect(current()).toBe('0');
    next();
    expect(current()).toBe('1');

    next();
    await vi.waitFor(() => {
      expect(path()).toBe('src/c.ts');
      expect(current()).toBe('0');
    });
    expect(fileCount()).toContain('3/3');

    prev();
    await vi.waitFor(() => {
      expect(path()).toBe('src/a.ts');
      expect(current()).toBe('1');
    });
    expect(fileCount()).toContain('1/3');

    // F7 / Shift+F7 事件同样跨文件
    const nextEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true });
    window.dispatchEvent(nextEvent);
    expect(nextEvent.defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      expect(path()).toBe('src/c.ts');
      expect(current()).toBe('0');
    });
  });

  it('按需加载大窗口跨文件更改跳转等待目标文件加载完成后再落到第一处', async () => {
    const aDiff: FileDiff = {
      path: 'src/a.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'a1', newLine: 1 }],
    };
    const bDiff: FileDiff = {
      path: 'src/b.ts',
      additions: 2,
      deletions: 0,
      lines: [
        { type: 'add', content: 'b1', newLine: 1 },
        { type: 'context', content: 'ctx', oldLine: 1, newLine: 2 },
        { type: 'add', content: 'b2', newLine: 3 },
      ],
    };
    let resolveB: ((diff: FileDiff) => void) | null = null;
    const loadDiff = vi.fn((meta: FileDiff) => {
      if (meta.path === 'src/a.ts') return Promise.resolve(aDiff);
      return new Promise<FileDiff>((resolve) => { resolveB = resolve; });
    });
    openWindow({
      diffs: [
        { path: 'src/a.ts', additions: 1, deletions: 0, lines: [] },
        { path: 'src/b.ts', additions: 2, deletions: 0, lines: [] },
      ],
      selectedPath: 'src/a.ts',
      loadDiff,
    });
    const overlay = document.getElementById('git-file-diff-window')!;
    await vi.waitFor(() => {
      expect(overlay.querySelector('[data-role="content"] [data-diff-change-start]')).toBeTruthy();
    });
    // 第一处（唯一一处）先选中，再次向下才越界进入下一个文件
    (overlay.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    expect(overlay.querySelector('.gm-diff-change-current')?.getAttribute('data-diff-change')).toBe('0');
    (overlay.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title')).toBe('src/b.ts');
    });
    // b.ts 仍在加载：更改按钮隐藏，加载完成后再落到第一处
    expect(overlay.querySelector('.gm-diff-change-nav')?.hasAttribute('hidden')).toBe(true);
    expect(overlay.querySelector('.gm-diff-change-current')).toBeNull();
    expect(resolveB).not.toBeNull();
    resolveB!(bDiff);
    await vi.waitFor(() => {
      expect(overlay.querySelector('.gm-diff-change-current')?.getAttribute('data-diff-change')).toBe('0');
    });
    expect(overlay.querySelector('.gm-diff-file-nav [data-role="file-count"]')?.textContent).toContain('2/2');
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
    expect(menu.querySelector('[data-id="wrap"] .gm-dropdown-check svg')).toBeNull();
    expect(overlay.querySelector('[data-role="content"]')?.classList.contains('gm-wrap-lines')).toBe(false);

    menu.querySelector('[data-id="ignore"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('git-dropdown-menu')).toBe(menu);
    expect(getState().diffIgnoreWhitespace).toBe(true);
    expect(menu.querySelector('[data-id="ignore"] .gm-dropdown-check svg')).toBeTruthy();

    menu.querySelector('[data-id="layout-unified"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('git-dropdown-menu')).toBe(menu);
    expect(overlay.querySelector('[data-role="content"]')?.classList.contains('gm-split-diff')).toBe(false);
    expect(menu.querySelector('[data-id="layout-unified"] .gm-dropdown-check svg')).toBeTruthy();
    expect(menu.querySelector('[data-id="layout-split"] .gm-dropdown-check svg')).toBeNull();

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
    expect(overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title')).toBe('README.md');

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
    expect(overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title')).toBe('src/lib/util.ts');

    (overlay.querySelector('[data-action="close"]') as HTMLElement).click();
    expect(document.getElementById('git-file-diff-window')).toBeNull();

    openWindow();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('右键差异内容区复用当前文件菜单回调，标题栏按钮不拦截', () => {
    const onFileContextMenu = vi.fn();
    openWindow({ onFileContextMenu });
    const overlay = document.getElementById('git-file-diff-window')!;

    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    content.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onFileContextMenu).toHaveBeenCalledTimes(1);
    expect(onFileContextMenu.mock.calls[0]![1].path).toBe('src/app.ts');

    onFileContextMenu.mockClear();
    const editButton = overlay.querySelector('[data-action="edit-source"]') as HTMLElement;
    const buttonEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    editButton.dispatchEvent(buttonEvent);
    expect(onFileContextMenu).not.toHaveBeenCalled();
    expect(buttonEvent.defaultPrevented).toBe(false);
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
    const path = () => overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title');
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
    expect(overlay.querySelector('[data-role="preview-path"]')?.getAttribute('title')).toBe('src/file-259.ts');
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
