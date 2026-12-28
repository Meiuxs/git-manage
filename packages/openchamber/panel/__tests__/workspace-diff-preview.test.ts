/**
 * workspace-diff-preview 组件测试：空态、二进制/截断/无差异提示、标题统计、布局与换行
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createWorkspaceDiffPreview,
  type WorkspaceDiffPreviewUpdate,
} from '../components/workspace-diff-preview';
import { createInitialState, getState, setState } from '../state';
import type { FileDiff } from '../state';
import { setLocale } from '../i18n';
import { selectDiffOption, diffOptionChecked } from './diff-options-helpers';

function setup(initial?: Partial<WorkspaceDiffPreviewUpdate>) {
  const container = document.createElement('div');
  const handle = createWorkspaceDiffPreview(container);
  const base: WorkspaceDiffPreviewUpdate = {
    selection: null,
    pathLabel: null,
    statusLabel: null,
    sectionLabel: null,
    diff: null,
    loading: false,
    ...initial,
  };
  handle.update(base);
  return { container, handle };
}

function update(handle: ReturnType<typeof createWorkspaceDiffPreview>, next: Partial<WorkspaceDiffPreviewUpdate>): void {
  handle.update({
    selection: null,
    pathLabel: null,
    statusLabel: null,
    sectionLabel: null,
    diff: null,
    loading: false,
    ...next,
  });
}

const sampleDiff: FileDiff = {
  path: 'a.ts',
  additions: 3,
  deletions: 1,
  lines: [
    { type: 'context', content: 'const a = 1;', oldLine: 1, newLine: 1 },
    { type: 'delete', content: 'const b = 2;', oldLine: 2 },
    { type: 'add', content: 'const c = 3;', newLine: 2 },
  ],
};

const sampleUpdate: WorkspaceDiffPreviewUpdate = {
  selection: { path: 'a.ts', section: 'staged' },
  pathLabel: 'a.ts',
  statusLabel: 'M',
  sectionLabel: 'Staged',
  diff: sampleDiff,
  loading: false,
};

beforeEach(() => {
  setLocale('en');
  setState(s => Object.assign(s, createInitialState()));
});

describe('createWorkspaceDiffPreview', () => {
  it('未选中时显示「选择文件查看差异」提示，不渲染标题与差异内容', () => {
    const { container } = setup();
    expect(container.textContent).toContain('Select a file to view its diff');
    expect(container.querySelector('.gm-file-diff-preview-title')).toBeNull();
    expect(container.querySelector('[data-role="diff-content"]')).toBeNull();
    expect(container.querySelector('.gm-workspace-diff-loading')).toBeNull();
  });

  it('未选中时可展示已知统计合计与未知标记（可选的 emptyStats 入参）', () => {
    const container = document.createElement('div');
    const preview = createWorkspaceDiffPreview(container);
    preview.update({
      selection: null,
      pathLabel: null,
      statusLabel: null,
      sectionLabel: null,
      diff: null,
      loading: false,
      emptyStats: { additions: 5, deletions: 2, unknown: true },
    });
    expect(container.textContent).toContain('Select a file to view its diff');
    expect(container.textContent).toContain('+5');
    expect(container.textContent).toContain('-2');
    expect(container.textContent).toContain('+?');
  });

  it('二进制文件显示提示且不给逐行内容', () => {
    const { container, handle } = setup();
    update(handle, {
      selection: { path: 'a.png', section: 'unstaged' },
      pathLabel: 'a.png',
      statusLabel: 'M',
      sectionLabel: 'Unstaged',
      diff: { path: 'a.png', additions: 0, deletions: 0, lines: [], binary: true },
    });
    expect(container.textContent).toContain('Binary file');
    expect(container.textContent).not.toContain('No differences');
    expect(container.querySelector('.gm-diff-line')).toBeNull();
    expect(container.querySelector('.gm-split-diff')).toBeNull();
    // 无逐行内容时不显示布局/换行等无效控件
    expect(container.querySelector('[data-action="diff-options"]')).toBeNull();
    expect(container.querySelector('[data-layout]')).toBeNull();
  });

  it('超大截断文件显示提示且不给逐行内容', () => {
    const { container, handle } = setup();
    update(handle, {
      selection: { path: 'big.txt', section: 'unstaged' },
      pathLabel: 'big.txt',
      statusLabel: 'A',
      sectionLabel: 'Untracked',
      diff: { path: 'big.txt', additions: 0, deletions: 0, lines: [], truncated: true },
    });
    expect(container.textContent).toContain('File too large to preview');
    expect(container.querySelector('.gm-diff-line')).toBeNull();
    expect(container.querySelector('.gm-split-diff')).toBeNull();
  });

  it('无差异行（且非二进制/截断）显示「No differences」', () => {
    const { container, handle } = setup();
    update(handle, {
      selection: { path: 'a.ts', section: 'unstaged' },
      pathLabel: 'a.ts',
      statusLabel: 'M',
      sectionLabel: 'Unstaged',
      diff: { path: 'a.ts', additions: 0, deletions: 0, lines: [] },
    });
    expect(container.textContent).toContain('No differences');
    expect(container.querySelector('.gm-diff-line')).toBeNull();
    expect(container.querySelector('.gm-split-diff')).toBeNull();
  });

  it('正常差异显示状态徽标、路径、section 标签与统计，并渲染差异行', () => {
    const { container } = setup(sampleUpdate);
    const title = container.querySelector('.gm-file-diff-preview-title') as HTMLElement;
    expect(title).not.toBeNull();
    expect(title.textContent).toContain('M');
    expect(title.textContent).toContain('a.ts');
    expect(title.textContent).toContain('Staged');
    expect(title.querySelector('.gm-file-diff-additions')?.textContent).toBe('+3');
    expect(title.querySelector('.gm-file-diff-deletions')?.textContent).toBe('-1');
    expect(title.querySelector('.gm-file-diff-status')?.className).toContain('gm-file-diff-status-mod');

    const content = container.querySelector('[data-role="diff-content"]') as HTMLElement;
    expect(content).not.toBeNull();
    expect(content.classList.contains('gm-file-diff-content')).toBe(true);
    // 默认宽屏下为并排布局
    expect(content.classList.contains('gm-split-diff')).toBe(true);
    expect(content.querySelectorAll('.gm-split-row').length).toBeGreaterThan(0);
    expect(content.textContent).toContain('const c = 3;');
    expect(container.textContent).not.toContain('No differences');
  });

  it('状态字符映射到对应主题类（A/D/R）', () => {
    const { container, handle } = setup();
    const cases: Array<[string, string]> = [
      ['A', 'gm-file-diff-status-add'],
      ['D', 'gm-file-diff-status-del'],
      ['R', 'gm-file-diff-status-ren'],
    ];
    for (const [label, cls] of cases) {
      update(handle, {
        ...sampleUpdate,
        statusLabel: label,
        diff: { ...sampleDiff, status: 'modified' },
      });
      const badge = container.querySelector('.gm-file-diff-status') as HTMLElement;
      expect(badge.textContent).toBe(label);
      expect(badge.className).toContain(cls);
    }
  });

  it('本地化状态文案按语义类型着色，与文件列表一致', () => {
    const { container, handle } = setup();
    update(handle, {
      ...sampleUpdate,
      statusLabel: '未跟踪',
      statusKind: 'A',
    });
    const badge = container.querySelector('.gm-file-diff-status') as HTMLElement;
    expect(badge.textContent).toBe('未跟踪');
    expect(badge.className).toContain('gm-file-diff-status-add');

    update(handle, {
      ...sampleUpdate,
      statusLabel: '冲突',
      statusKind: 'M',
    });
    expect((container.querySelector('.gm-file-diff-status') as HTMLElement).className)
      .toContain('gm-file-diff-status-mod');
  });

  it('按容器实际宽度选择初始布局，并在窗口宽度变化时自动切换', () => {
    const container = document.createElement('div');
    let width = 320;
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => width });
    const handle = createWorkspaceDiffPreview(container);
    handle.update(sampleUpdate);
    const content = () => container.querySelector('[data-role="diff-content"]') as HTMLElement;
    expect(content().classList.contains('gm-split-diff')).toBe(false);
    expect(diffOptionChecked(container, 'layout-unified')).toBe(true);

    width = 720;
    window.dispatchEvent(new Event('resize'));
    expect(content().classList.contains('gm-split-diff')).toBe(true);
    expect(diffOptionChecked(container, 'layout-split')).toBe(true);
    // 自动切换只重绘内容，保留同一个内容容器与标题
    expect(container.querySelector('[data-action="diff-options"]')).not.toBeNull();
    handle.dispose();
  });

  it('用户手动切换布局后，窗口宽度变化不再自动改写布局', () => {
    const container = document.createElement('div');
    let width = 320;
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => width });
    const handle = createWorkspaceDiffPreview(container);
    handle.update(sampleUpdate);
    selectDiffOption(container, 'layout-split');
    expect((container.querySelector('[data-role="diff-content"]') as HTMLElement).classList.contains('gm-split-diff')).toBe(true);

    width = 300;
    window.dispatchEvent(new Event('resize'));
    expect((container.querySelector('[data-role="diff-content"]') as HTMLElement).classList.contains('gm-split-diff')).toBe(true);
    width = 900;
    window.dispatchEvent(new Event('resize'));
    expect((container.querySelector('[data-role="diff-content"]') as HTMLElement).classList.contains('gm-split-diff')).toBe(true);
    handle.dispose();
  });

  it('容器宽度经 ResizeObserver 变化时自动切换布局', () => {
    const callbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    try {
      const container = document.createElement('div');
      let width = 700;
      Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => width });
      const handle = createWorkspaceDiffPreview(container);
      handle.update(sampleUpdate);
      const content = () => container.querySelector('[data-role="diff-content"]') as HTMLElement;
      expect(content().classList.contains('gm-split-diff')).toBe(true);

      width = 300;
      callbacks[callbacks.length - 1]!();
      expect(content().classList.contains('gm-split-diff')).toBe(false);
      expect(diffOptionChecked(container, 'layout-unified')).toBe(true);
      handle.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('重命名路径标签原样显示（old → new）', () => {
    const { container } = setup({
      ...sampleUpdate,
      pathLabel: 'old.ts → new.ts',
      statusLabel: 'R',
    });
    expect(container.querySelector('.gm-file-diff-preview-path')?.textContent).toBe('old.ts → new.ts');
  });

  it('普通路径标签文件名优先并弱化目录路径，title 保留完整路径', () => {
    const { container } = setup({
      ...sampleUpdate,
      pathLabel: 'packages/core/src/git/diff.ts',
      selection: { path: 'packages/core/src/git/diff.ts', section: 'unstaged' },
      statusLabel: 'M',
    });
    const pathEl = container.querySelector('.gm-file-diff-preview-path') as HTMLElement;
    expect(pathEl.querySelector('.gm-file-path-name')?.textContent).toBe('diff.ts');
    expect(pathEl.querySelector('.gm-file-path-dir')?.textContent).toBe('packages/core/src/git');
    expect(pathEl.getAttribute('title')).toBe('packages/core/src/git/diff.ts');
    expect(pathEl.children[0]?.classList.contains('gm-file-path-name')).toBe(true);
    expect(pathEl.children[1]?.classList.contains('gm-file-path-dir')).toBe(true);
  });

  it('显示选项菜单的并排/统一切换会重绘差异内容并保持标题与按钮', () => {
    const { container } = setup(sampleUpdate);
    const content = () => container.querySelector('[data-role="diff-content"]') as HTMLElement;
    const optionsBtn = container.querySelector('[data-action="diff-options"]') as HTMLButtonElement;
    expect(optionsBtn).not.toBeNull();
    expect(diffOptionChecked(container, 'layout-split')).toBe(true);

    selectDiffOption(container, 'layout-unified');
    expect(diffOptionChecked(container, 'layout-unified')).toBe(true);
    // 保持同一个内容容器，但换成统一视图的逐行行元素
    expect(container.querySelector('[data-role="diff-content"]')).toBe(content());
    expect(content().classList.contains('gm-split-diff')).toBe(false);
    expect(content().querySelector('.gm-diff-line')).not.toBeNull();
    expect(content().querySelector('.gm-diff-line-add')?.textContent).toContain('const c = 3;');
    expect(content().textContent).not.toContain('No differences');

    // 标题栏不重建：仍是同一个选项按钮
    expect(container.querySelector('[data-action="diff-options"]')).toBe(optionsBtn);

    selectDiffOption(container, 'layout-split');
    expect(content().classList.contains('gm-split-diff')).toBe(true);
    expect(content().querySelector('.gm-split-row')).not.toBeNull();
  });

  it('切换文件后保留用户选择的布局', () => {
    const { container, handle } = setup(sampleUpdate);
    selectDiffOption(container, 'layout-unified');
    expect((container.querySelector('[data-role="diff-content"]') as HTMLElement).classList.contains('gm-split-diff')).toBe(false);

    update(handle, {
      ...sampleUpdate,
      selection: { path: 'b.ts', section: 'unstaged' },
      pathLabel: 'b.ts',
      sectionLabel: 'Unstaged',
      diff: { ...sampleDiff, path: 'b.ts' },
    });
    const content = container.querySelector('[data-role="diff-content"]') as HTMLElement;
    expect(content.classList.contains('gm-split-diff')).toBe(false);
    expect(content.querySelector('.gm-diff-line')).not.toBeNull();
    expect(diffOptionChecked(container, 'layout-unified')).toBe(true);
  });

  it('显示选项菜单切换换行与全局状态同步', () => {
    const { container, handle } = setup(sampleUpdate);
    const content = () => container.querySelector('[data-role="diff-content"]') as HTMLElement;
    expect(diffOptionChecked(container, 'wrap')).toBe(true);
    expect(content().classList.contains('gm-wrap-lines')).toBe(true);

    selectDiffOption(container, 'wrap');
    expect(getState().diffWrapLines).toBe(false);
    expect(content().classList.contains('gm-wrap-lines')).toBe(false);
    expect(diffOptionChecked(container, 'wrap')).toBe(false);

    selectDiffOption(container, 'wrap');
    expect(getState().diffWrapLines).toBe(true);
    expect(content().classList.contains('gm-wrap-lines')).toBe(true);
    expect(diffOptionChecked(container, 'wrap')).toBe(true);

    // 换行状态在切换文件后保持
    update(handle, { ...sampleUpdate, diff: { ...sampleDiff, path: 'c.ts' }, pathLabel: 'c.ts' });
    expect((container.querySelector('[data-role="diff-content"]') as HTMLElement).classList.contains('gm-wrap-lines')).toBe(true);
    expect(diffOptionChecked(container, 'wrap')).toBe(true);
  });

  it('显示选项菜单包含忽略空白，切换后同步全局状态与勾选态', () => {
    const { container } = setup(sampleUpdate);
    expect(diffOptionChecked(container, 'ignore')).toBe(false);

    selectDiffOption(container, 'ignore');
    expect(getState().diffIgnoreWhitespace).toBe(true);
    expect(diffOptionChecked(container, 'ignore')).toBe(true);
  });

  it('loading 时显示加载态，不渲染旧差异或无效工具；加载完成后恢复内容', () => {
    const { container, handle } = setup(sampleUpdate);
    update(handle, { ...sampleUpdate, loading: true });
    expect(container.querySelector('.gm-workspace-diff-loading')).not.toBeNull();
    expect(container.querySelector('[data-role="diff-content"]')?.textContent).not.toContain('const c = 3;');
    expect(container.querySelector('.gm-diff-line')).toBeNull();
    expect(container.querySelector('.gm-split-row')).toBeNull();
    expect(container.querySelector('[data-action="diff-options"]')).toBeNull();

    update(handle, { ...sampleUpdate, loading: false });
    expect(container.querySelector('.gm-workspace-diff-loading')).toBeNull();
    expect(container.querySelector('[data-role="diff-content"]')?.textContent).toContain('const c = 3;');
    expect(container.querySelector('[data-action="diff-options"]')).not.toBeNull();
  });

  it('loading=false 且 diff 为 null 时显示无差异提示', () => {
    const { container } = setup({
      selection: { path: 'a.ts', section: 'unstaged' },
      pathLabel: 'a.ts',
      statusLabel: 'M',
      sectionLabel: 'Unstaged',
      diff: null,
      loading: false,
    });
    expect(container.textContent).toContain('No differences');
  });

  it('路径标签按文本转义，不把尖括号当 HTML 解析', () => {
    const { container } = setup({
      ...sampleUpdate,
      pathLabel: '<img src=x onerror="alert(1)">.ts',
    });
    expect(container.querySelector('.gm-file-diff-preview-path')?.textContent)
      .toBe('<img src=x onerror="alert(1)">.ts');
    expect(container.querySelector('img')).toBeNull();
  });

  it('入参等价的重复 update 不重建 DOM（轮询同步时保留布局/换行/节点）', () => {
    const { container, handle } = setup(sampleUpdate);
    selectDiffOption(container, 'layout-unified');
    const title = container.querySelector('.gm-file-diff-preview-title');
    const content = container.querySelector('[data-role="diff-content"]') as HTMLElement;
    expect(title).not.toBeNull();
    expect(content.classList.contains('gm-wrap-lines')).toBe(true);
    expect(content.classList.contains('gm-split-diff')).toBe(false);

    // 相同 diff 引用、相同标签（模拟 workspace-view 轮询 sync 的重复 update）
    handle.update({ ...sampleUpdate });
    expect(container.querySelector('.gm-file-diff-preview-title')).toBe(title);
    expect(container.querySelector('[data-role="diff-content"]')).toBe(content);
    expect(content.classList.contains('gm-wrap-lines')).toBe(true);
    expect(content.classList.contains('gm-split-diff')).toBe(false);

    // 入参真正变化时重建
    handle.update({ ...sampleUpdate, pathLabel: 'b.ts' });
    expect(container.querySelector('.gm-file-diff-preview-title')).not.toBe(title);
    expect(container.querySelector('.gm-file-diff-preview-path')?.textContent).toBe('b.ts');
  });

  it('加载失败显示错误与重试按钮，点击重试触发 onRetry', () => {
    const onRetry = vi.fn();
    const { container, handle } = setup();
    update(handle, { ...sampleUpdate, diff: null, error: true, onRetry });
    expect(container.querySelector('.gm-workspace-diff-error')).not.toBeNull();
    expect(container.textContent).toContain('Failed to load diff');
    expect(container.textContent).not.toContain('No differences');
    // 错误态不显示无效的布局/换行工具
    expect(container.querySelector('[data-action="diff-options"]')).toBeNull();
    expect(container.querySelector('[data-layout]')).toBeNull();

    (container.querySelector('.gm-workspace-diff-retry') as HTMLButtonElement).click();
    expect(onRetry).toHaveBeenCalledTimes(1);

    update(handle, { ...sampleUpdate, error: false });
    expect(container.querySelector('.gm-workspace-diff-error')).toBeNull();
    expect(container.querySelector('[data-role="diff-content"]')?.textContent).toContain('const c = 3;');
  });

  it('二进制与截断文件标题不显示 +0 -0 统计', () => {
    const { container, handle } = setup();
    update(handle, {
      ...sampleUpdate,
      pathLabel: 'a.png',
      selection: { path: 'a.png', section: 'unstaged' },
      diff: { path: 'a.png', additions: 0, deletions: 0, lines: [], binary: true },
    });
    expect(container.querySelector('.gm-file-diff-preview-stats')).toBeNull();
    expect(container.querySelector('.gm-file-diff-preview-title')?.textContent).not.toContain('+0');

    update(handle, {
      ...sampleUpdate,
      pathLabel: 'big.txt',
      selection: { path: 'big.txt', section: 'unstaged' },
      diff: { path: 'big.txt', additions: 0, deletions: 0, lines: [], truncated: true },
    });
    expect(container.querySelector('.gm-file-diff-preview-stats')).toBeNull();
  });

  it('同一文件内容刷新时保留滚动位置，切换文件回到顶部', () => {
    const { container, handle } = setup(sampleUpdate);
    const content = () => container.querySelector('[data-role="diff-content"]') as HTMLElement;
    content().scrollTop = 40;
    content().scrollLeft = 12;

    handle.update({ ...sampleUpdate, diff: { ...sampleDiff, additions: 4 } });
    expect(content().scrollTop).toBe(40);
    expect(content().scrollLeft).toBe(12);

    content().scrollTop = 30;
    handle.update({
      ...sampleUpdate,
      selection: { path: 'b.ts', section: 'unstaged' },
      pathLabel: 'b.ts',
      diff: { ...sampleDiff, path: 'b.ts' },
    });
    expect(content().scrollTop).toBe(0);
  });

  it('dispose 清空容器，之后的 update 不再渲染', () => {
    const { container, handle } = setup(sampleUpdate);
    handle.dispose();
    expect(container.children.length).toBe(0);
    expect(() => handle.update(sampleUpdate)).not.toThrow();
    expect(container.children.length).toBe(0);
  });

  it('标题栏提供复制路径与编辑源文件入口并触发回调', () => {
    const onCopyPath = vi.fn();
    const onEditSource = vi.fn();
    const { container } = setup({
      ...sampleUpdate,
      onCopyPath,
      onEditSource,
    });
    const copy = container.querySelector('[data-action="copy-path"]') as HTMLElement;
    const edit = container.querySelector('[data-action="edit-source"]') as HTMLElement;
    expect(copy).toBeTruthy();
    expect(edit).toBeTruthy();
    expect(copy.getAttribute('aria-label')).toBe('Copy Path');
    copy.click();
    edit.click();
    expect(onCopyPath).toHaveBeenCalledTimes(1);
    expect(onEditSource).toHaveBeenCalledTimes(1);
  });

  it('二进制与已删除文件即使提供回调也不显示编辑源文件入口', () => {
    const onEditSource = vi.fn();
    const { container, handle } = setup({ ...sampleUpdate, onEditSource });
    expect(container.querySelector('[data-action="edit-source"]')).not.toBeNull();

    update(handle, {
      ...sampleUpdate,
      onEditSource,
      selection: { path: 'a.png', section: 'unstaged' },
      pathLabel: 'a.png',
      diff: { path: 'a.png', additions: 0, deletions: 0, lines: [], binary: true },
    });
    expect(container.querySelector('[data-action="edit-source"]')).toBeNull();

    update(handle, {
      ...sampleUpdate,
      onEditSource,
      selection: { path: 'gone.ts', section: 'unstaged' },
      pathLabel: 'gone.ts',
      statusLabel: 'D',
      diff: { ...sampleDiff, path: 'gone.ts', status: 'deleted' },
    });
    expect(container.querySelector('[data-action="edit-source"]')).toBeNull();
  });

  it('提供放大回调时标题操作区渲染放大按钮并触发回调', () => {
    const onExpand = vi.fn();
    const { container } = setup({ ...sampleUpdate, onExpand });
    const expand = container.querySelector('[data-action="expand"]') as HTMLElement;
    expect(expand).not.toBeNull();
    expect(expand.getAttribute('title')).toBe('Expand diff');
    expand.click();
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('未提供编辑回调时不渲染编辑按钮', () => {
    const { container } = setup({
      ...sampleUpdate,
      onCopyPath: vi.fn(),
    });
    expect(container.querySelector('[data-action="copy-path"]')).toBeTruthy();
    expect(container.querySelector('[data-action="edit-source"]')).toBeNull();
  });

  it('标题第二行只保留一组操作区：所在侧标签与文件级操作/上下切换不占据同一网格单元', () => {
    const { container } = setup({
      ...sampleUpdate,
      onCopyPath: vi.fn(),
      onEditSource: vi.fn(),
      onPrevFile: vi.fn(),
      onNextFile: vi.fn(),
      filePosition: { current: 0, total: 2 },
    });
    const title = container.querySelector('.gm-file-diff-preview-title') as HTMLElement;
    const actionGroups = title.querySelectorAll(':scope > .gm-file-diff-preview-actions');
    expect(actionGroups.length).toBe(1);
    expect(title.querySelector('.gm-file-diff-preview-file-actions')).toBeNull();

    const actions = actionGroups[0] as HTMLElement;
    for (const action of ['copy-path', 'edit-source', 'prev-file', 'next-file', 'diff-options']) {
      expect(actions.querySelector(`[data-action="${action}"]`)).not.toBeNull();
    }
    expect(actions.querySelector('[data-action="prev-file"]')?.textContent).toBe('');
    expect(actions.querySelector('[data-action="next-file"]')?.textContent).toBe('');
    expect(actions.querySelector('[data-action="prev-file"] svg')).toBeTruthy();
    expect(actions.querySelector('[data-action="next-file"] svg')).toBeTruthy();
    expect(actions.querySelector('[data-role="file-count"]')?.textContent).toContain('1/2');
    const section = title.querySelector('.gm-workspace-diff-section') as HTMLElement;
    expect(section).not.toBeNull();
    expect(section.parentElement).toBe(title);
    expect(actions.contains(section)).toBe(false);
  });

});

describe('workspace-diff-preview 完整上下文、查找与符号', () => {
  it('显示选项菜单提供完整文件开关并同步全局状态', () => {
    const { container } = setup(sampleUpdate);
    expect(diffOptionChecked(container, 'full-context')).toBe(false);
    selectDiffOption(container, 'full-context');
    expect(getState().diffFullContext).toBe(true);
    expect(diffOptionChecked(container, 'full-context')).toBe(true);
    selectDiffOption(container, 'full-context');
    expect(getState().diffFullContext).toBe(false);
  });

  it('查找按钮与区域 Ctrl/Cmd+F 打开差异查找条，输入后高亮并计数且不冒泡', () => {
    const { container, handle } = setup(sampleUpdate);
    document.body.appendChild(container);
    const searchButton = container.querySelector('[data-action="search-diff"]') as HTMLButtonElement;
    expect(searchButton).not.toBeNull();
    expect(container.querySelector('.gm-diff-search-bar')?.hasAttribute('hidden')).toBe(true);

    const outerKeydown = vi.fn();
    document.addEventListener('keydown', outerKeydown);
    const ctrlF = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    container.querySelector('[data-role="diff-content"]')!.dispatchEvent(ctrlF);
    expect(ctrlF.defaultPrevented).toBe(true);
    expect(outerKeydown).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outerKeydown);

    const bar = container.querySelector('.gm-diff-search-bar') as HTMLElement;
    expect(bar.hidden).toBe(false);
    const input = bar.querySelector('[data-role="search-input"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    input.value = 'const';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(bar.querySelector('[data-role="search-count"]')?.textContent).toBe('1/3');
    expect(container.querySelectorAll('mark.gm-diff-search-hit').length).toBeGreaterThanOrEqual(3);

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(esc);
    expect(bar.hidden).toBe(true);
    handle.dispose();
    container.remove();
  });

  it('工具栏符号按钮列出当前文件函数并可跳转滚动到对应行', () => {
    const { container, handle } = setup();
    update(handle, {
      ...sampleUpdate,
      diff: {
        path: 'src/app.ts',
        additions: 2,
        deletions: 0,
        lines: [
          { type: 'add', content: 'export function main() {', newLine: 10 },
          { type: 'add', content: 'export function helper() {', newLine: 20 },
        ],
      },
    });
    const symbolButton = container.querySelector('[data-action="symbol-jump"]') as HTMLButtonElement;
    expect(symbolButton).not.toBeNull();
    symbolButton.click();
    const menu = document.getElementById('git-dropdown-menu')!;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('.gm-dropdown-item'));
    expect(items).toHaveLength(2);
    expect(items[1]!.textContent).toContain('helper');
    expect(items[1]!.textContent).toContain('20');

    const target = container.querySelector('[data-new-line="20"]') as HTMLElement;
    items[1]!.click();
    expect(target.classList.contains('gm-diff-symbol-target')).toBe(true);
    handle.dispose();
  });

  it('无逐行内容时不显示查找、符号与完整文件菜单', () => {
    const { container, handle } = setup();
    update(handle, {
      selection: { path: 'a.png', section: 'unstaged' },
      pathLabel: 'a.png',
      diff: { path: 'a.png', additions: 0, deletions: 0, lines: [], binary: true },
    });
    expect(container.querySelector('[data-action="search-diff"]')).toBeNull();
    expect(container.querySelector('[data-action="symbol-jump"]')).toBeNull();
    expect(container.querySelector('[data-action="diff-options"]')).toBeNull();
    handle.dispose();
  });

  it('↑/↓ 跳文件内多处更改并同步高亮，文件级 ← 1/2 files → 独立计数与回调', () => {
    const multiDiff: FileDiff = {
      path: 'multi.ts',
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
    const onPrevFile = vi.fn();
    const onNextFile = vi.fn();
    const { container, handle } = setup({
      ...sampleUpdate,
      diff: multiDiff,
      onPrevFile,
      onNextFile,
      filePosition: { current: 0, total: 2 },
    });
    const nav = container.querySelector('.gm-diff-change-nav') as HTMLElement;
    const fileNav = container.querySelector('.gm-diff-file-nav') as HTMLElement;
    expect(nav).not.toBeNull();
    expect(nav.hidden).toBe(false);
    expect(fileNav).not.toBeNull();
    expect(nav.querySelector('[data-role="change-count"]')).toBeNull();
    expect(nav.querySelector('[data-action="prev-change"]')?.textContent).toBe('');
    expect(nav.querySelector('[data-action="next-change"]')?.textContent).toBe('');
    expect(nav.querySelector('[data-action="prev-change"] svg')).toBeTruthy();
    expect(nav.querySelector('[data-action="next-change"] svg')).toBeTruthy();
    const fileCount = () => fileNav.querySelector('[data-role="file-count"]')?.textContent ?? '';
    expect(fileCount()).toContain('1/2');

    expect(handle.navigateChange(1)).toBe('moved');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);
    expect(fileCount()).toContain('1/2');
    expect(onNextFile).not.toHaveBeenCalled();

    (nav.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="1"].gm-diff-change-current')).toHaveLength(1);
    expect(fileCount()).toContain('1/2');

    expect(handle.navigateChange(-1)).toBe('moved');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);
    // 已在第一处继续向前：返回 before-start 且保持当前高亮，跨文件由父级接管
    expect(handle.navigateChange(-1)).toBe('before-start');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);
    expect(handle.navigateChange(1)).toBe('moved');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="1"].gm-diff-change-current')).toHaveLength(1);
    expect(handle.navigateChange(1)).toBe('moved');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="2"].gm-diff-change-current')).toHaveLength(1);
    expect(handle.navigateChange(1)).toBe('after-end');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="2"].gm-diff-change-current')).toHaveLength(1);
    // reset 后重新从第一处开始（跨文件落点/绕回当前文件时使用）
    expect(handle.navigateChange(1, true)).toBe('moved');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);

    // 文件级步进器独立工作：点击 ←/→ 触发父级文件切换回调
    (fileNav.querySelector('[data-action="next-file"]') as HTMLButtonElement).click();
    (fileNav.querySelector('[data-action="prev-file"]') as HTMLButtonElement).click();
    expect(onNextFile).toHaveBeenCalledTimes(1);
    expect(onPrevFile).toHaveBeenCalledTimes(1);

    // 切换到无逐行内容的文件：更改按钮隐藏且不再可跳转，文件计数仍更新
    update(handle, {
      ...sampleUpdate,
      selection: { path: 'b.ts', section: 'unstaged' },
      pathLabel: 'b.ts',
      diff: { path: 'b.ts', additions: 0, deletions: 0, lines: [] },
      onPrevFile,
      onNextFile,
      filePosition: { current: 1, total: 2 },
    });
    const hiddenNav = container.querySelector('.gm-diff-change-nav') as HTMLElement;
    expect(hiddenNav.hidden).toBe(true);
    expect(container.querySelector('.gm-diff-file-nav [data-role="file-count"]')?.textContent).toContain('2/2');
    expect(handle.navigateChange(1)).toBe('none');
    handle.dispose();
    container.remove();
  });

  it('传入 onChangeStep 时 ↑/↓ 按钮交给父级跨文件逻辑，预览自身 navigateChange 仍只做文件内移动', () => {
    const multiDiff: FileDiff = {
      path: 'multi.ts',
      additions: 3,
      deletions: 1,
      lines: [
        { type: 'add', content: 'first-add', newLine: 1 },
        { type: 'context', content: 'ctx-1', oldLine: 1, newLine: 2 },
        { type: 'add', content: 'second-add', newLine: 3 },
      ],
    };
    const onChangeStep = vi.fn();
    const { container, handle } = setup({ ...sampleUpdate, diff: multiDiff, onChangeStep });
    const nav = container.querySelector('.gm-diff-change-nav') as HTMLElement;
    (nav.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    (nav.querySelector('[data-action="prev-change"]') as HTMLButtonElement).click();
    expect(onChangeStep.mock.calls).toEqual([[1], [-1]]);
    // 按钮不直接移动；只有父级回调里调用 navigateChange 才会移动
    expect(container.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);
    expect(handle.navigateChange(-1)).toBe('moved');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="1"].gm-diff-change-current')).toHaveLength(1);
    expect(handle.navigateChange(1, true)).toBe('moved');
    expect(container.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);
    handle.dispose();
    container.remove();
  });

  it('差异内容区右键回传当前文件，标题栏按钮不拦截', () => {
    const onContextMenu = vi.fn();
    const onCopyPath = vi.fn();
    const { container, handle } = setup({ ...sampleUpdate, onContextMenu, onCopyPath });

    const content = container.querySelector('[data-role="diff-content"]') as HTMLElement;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    content.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(onContextMenu.mock.calls[0]![1]).toBe(sampleDiff);

    onContextMenu.mockClear();
    const copy = container.querySelector('[data-action="copy-path"]') as HTMLElement;
    const buttonEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    copy.dispatchEvent(buttonEvent);
    expect(onContextMenu).not.toHaveBeenCalled();
    expect(buttonEvent.defaultPrevented).toBe(false);
    handle.dispose();
    container.remove();
  });
});
