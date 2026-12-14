/**
 * workspace-diff-preview 组件测试：空态、二进制/截断/无差异提示、标题统计、布局与换行
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createWorkspaceDiffPreview,
  type WorkspaceDiffPreviewUpdate,
} from '../components/workspace-diff-preview';
import type { FileDiff } from '../state';
import { setLocale } from '../i18n';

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
    expect(container.querySelector('[data-action="wrap"]')).toBeNull();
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

  it('重命名路径标签原样显示（old → new）', () => {
    const { container } = setup({
      ...sampleUpdate,
      pathLabel: 'old.ts → new.ts',
      statusLabel: 'R',
    });
    expect(container.querySelector('.gm-file-diff-preview-path')?.textContent).toBe('old.ts → new.ts');
  });

  it('并排/统一布局切换会重绘差异内容并保持标题与按钮', () => {
    const { container } = setup(sampleUpdate);
    const content = () => container.querySelector('[data-role="diff-content"]') as HTMLElement;
    const splitBtn = container.querySelector('[data-layout="split"]') as HTMLButtonElement;
    const unifiedBtn = container.querySelector('[data-layout="unified"]') as HTMLButtonElement;
    expect(splitBtn).not.toBeNull();
    expect(unifiedBtn).not.toBeNull();
    expect(splitBtn.getAttribute('aria-pressed')).toBe('true');
    expect(unifiedBtn.getAttribute('aria-pressed')).toBe('false');

    unifiedBtn.click();
    expect(unifiedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(splitBtn.getAttribute('aria-pressed')).toBe('false');
    // 保持同一个内容容器，但换成统一视图的逐行行元素
    expect(container.querySelector('[data-role="diff-content"]')).toBe(content());
    expect(content().classList.contains('gm-split-diff')).toBe(false);
    expect(content().querySelector('.gm-diff-line')).not.toBeNull();
    expect(content().querySelector('.gm-diff-line-add')?.textContent).toContain('const c = 3;');
    expect(content().textContent).not.toContain('No differences');

    // 标题栏不重建：仍是同一批按钮
    expect(container.querySelector('[data-layout="unified"]')).toBe(unifiedBtn);

    splitBtn.click();
    expect(splitBtn.getAttribute('aria-pressed')).toBe('true');
    expect(content().classList.contains('gm-split-diff')).toBe(true);
    expect(content().querySelector('.gm-split-row')).not.toBeNull();
  });

  it('切换文件后保留用户选择的布局', () => {
    const { container, handle } = setup(sampleUpdate);
    (container.querySelector('[data-layout="unified"]') as HTMLButtonElement).click();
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
    expect((container.querySelector('[data-layout="unified"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
  });

  it('换行按钮切换 gm-wrap-lines 与按下态', () => {
    const { container, handle } = setup(sampleUpdate);
    const wrap = container.querySelector('[data-action="wrap"]') as HTMLButtonElement;
    const content = container.querySelector('[data-role="diff-content"]') as HTMLElement;
    expect(wrap).not.toBeNull();
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
    expect(content.classList.contains('gm-wrap-lines')).toBe(false);

    wrap.click();
    expect(wrap.getAttribute('aria-pressed')).toBe('true');
    expect(content.classList.contains('gm-wrap-lines')).toBe(true);

    wrap.click();
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
    expect(content.classList.contains('gm-wrap-lines')).toBe(false);

    // 换行状态在切换文件后保持
    wrap.click();
    update(handle, { ...sampleUpdate, diff: { ...sampleDiff, path: 'c.ts' }, pathLabel: 'c.ts' });
    expect((container.querySelector('[data-role="diff-content"]') as HTMLElement).classList.contains('gm-wrap-lines')).toBe(true);
    expect((container.querySelector('[data-action="wrap"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
  });

  it('loading 时显示加载态，不渲染旧差异或无效工具；加载完成后恢复内容', () => {
    const { container, handle } = setup(sampleUpdate);
    update(handle, { ...sampleUpdate, loading: true });
    expect(container.querySelector('.gm-workspace-diff-loading')).not.toBeNull();
    expect(container.querySelector('[data-role="diff-content"]')?.textContent).not.toContain('const c = 3;');
    expect(container.querySelector('.gm-diff-line')).toBeNull();
    expect(container.querySelector('.gm-split-row')).toBeNull();
    expect(container.querySelector('[data-layout]')).toBeNull();
    expect(container.querySelector('[data-action="wrap"]')).toBeNull();

    update(handle, { ...sampleUpdate, loading: false });
    expect(container.querySelector('.gm-workspace-diff-loading')).toBeNull();
    expect(container.querySelector('[data-role="diff-content"]')?.textContent).toContain('const c = 3;');
    expect(container.querySelector('[data-layout]')).not.toBeNull();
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
    (container.querySelector('[data-layout="unified"]') as HTMLButtonElement).click();
    (container.querySelector('[data-action="wrap"]') as HTMLButtonElement).click();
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

  it('dispose 清空容器，之后的 update 不再渲染', () => {
    const { container, handle } = setup(sampleUpdate);
    handle.dispose();
    expect(container.children.length).toBe(0);
    expect(() => handle.update(sampleUpdate)).not.toThrow();
    expect(container.children.length).toBe(0);
  });
});
