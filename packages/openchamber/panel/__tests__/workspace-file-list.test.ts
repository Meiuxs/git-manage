/**
 * workspace-file-list 组件测试：计数、行内动作、MM 提示、全部按钮与键盘
 */
import { describe, it, expect } from 'vitest';
import { createWorkspaceFileList } from '../components/workspace-file-list';
import { setLocale } from '../i18n';
import type { WorkspaceFileEntry } from '../state';

const entries: WorkspaceFileEntry[] = [
  { path: 'a.ts', status: 'modified', additions: 2, deletions: 1 },
  { path: 'dir/b.ts', status: 'untracked' },
];

function setup(overrides: Record<string, unknown> = {}) {
  const container = document.createElement('div');
  const calls = {
    select: [] as string[],
    action: [] as string[],
    all: 0,
    menu: [] as string[],
  };
  const handle = createWorkspaceFileList(container, {
    section: 'unstaged',
    entries,
    selectedPath: null,
    busy: false,
    otherSidePaths: new Set(['a.ts']),
    onSelect: path => calls.select.push(path),
    onAction: path => calls.action.push(path),
    onAll: () => { calls.all += 1; },
    onContextMenu: (_event, path) => calls.menu.push(path),
    ...overrides,
  });
  return { container, calls, handle };
}

describe('createWorkspaceFileList', () => {
  it('渲染标题计数与树状行', () => {
    const { container } = setup();
    expect(container.querySelector('.gm-workspace-section-count')?.textContent).toBe('2');
    expect(container.querySelectorAll('[data-path]').length).toBe(2);
    expect(container.querySelector('[data-dir-path="dir"]')).not.toBeNull();
  });

  it('行内按钮触发 action 而不触发 select', () => {
    const { container, calls } = setup();
    (container.querySelector('[data-path="a.ts"] [data-action="toggle"]') as HTMLElement).click();
    expect(calls.action).toEqual(['a.ts']);
    expect(calls.select).toEqual([]);
  });

  it('点击行触发 select', () => {
    const { container, calls } = setup();
    (container.querySelector('[data-path="a.ts"]') as HTMLElement).click();
    expect(calls.select).toEqual(['a.ts']);
  });

  it('另一侧也存在的文件显示圆点，未跟踪文件不显示统计', () => {
    const { container } = setup();
    expect(container.querySelector('[data-path="a.ts"] .gm-workspace-both')).not.toBeNull();
    expect(container.querySelector('[data-path="dir/b.ts"] .gm-workspace-both')).toBeNull();
    expect(container.querySelector('[data-path="dir/b.ts"] .gm-file-diff-additions')).toBeNull();
  });

  it('空列表时全部按钮禁用', () => {
    const { container } = setup({ entries: [] });
    expect((container.querySelector('[data-action="all"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('busy 时行内按钮与全部按钮禁用', () => {
    const { container } = setup({ busy: true });
    expect((container.querySelector('[data-path="a.ts"] [data-action="toggle"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-action="all"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('键盘移动选中项', () => {
    const { container, calls } = setup({ selectedPath: 'a.ts' });
    const list = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(calls.select.length).toBe(1);
  });

  it('update 后重新渲染', () => {
    const { container, handle } = setup();
    handle.update({ entries: [entries[0]!], selectedPath: 'a.ts' });
    expect(container.querySelectorAll('[data-path]').length).toBe(1);
    expect(container.querySelector('[data-path="a.ts"]')?.getAttribute('aria-selected')).toBe('true');
  });
  it('冲突与未跟踪文件显示专门文案', () => {
    setLocale('en');
    const { container } = setup({
      entries: [
        { path: 'c.ts', status: 'conflicted' },
        { path: 'u.ts', status: 'untracked' },
      ],
    });
    expect(container.textContent).toContain('Conflict');
    expect(container.textContent).toContain('Untracked');
    setLocale('zh-CN');
  });
});
