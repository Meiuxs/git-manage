/**
 * workspace-file-list 组件测试：计数、行内动作、MM 提示、全部按钮与键盘
 */
import { describe, it, expect } from 'vitest';
import { createWorkspaceFileList } from '../components/workspace-file-list';
import { setLocale, t } from '../i18n';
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
    view: [] as string[],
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
    onViewModeChange: mode => calls.view.push(mode),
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

  it('目录行只显示文件夹名，不显示文件数与聚合增删统计', () => {
    const { container } = setup({
      entries: [
        { path: 'dir/a.ts', status: 'modified', additions: 4, deletions: 1 },
        { path: 'dir/sub/b.ts', status: 'modified', additions: 2, deletions: 3 },
        { path: 'dir/empty.ts', status: 'modified', additions: 0, deletions: 0 },
      ],
    });
    const dir = container.querySelector('[data-dir-path="dir"]') as HTMLElement;
    expect(dir.querySelector('.gm-workspace-dir-stats')).toBeNull();
    expect(dir.querySelector('.gm-workspace-dir-count')).toBeNull();
    expect(dir.querySelector('.gm-file-diff-additions')).toBeNull();
    expect(dir.querySelector('.gm-file-diff-deletions')).toBeNull();
    expect(dir.textContent?.trim()).toBe('dir');
    expect(container.querySelector('[data-dir-path="dir/sub"]')?.textContent?.trim()).toBe('sub');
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

  it('文件行不显示增删统计，状态标记位于文件名右侧；另一侧也存在的文件显示圆点', () => {
    const { container } = setup();
    expect(container.querySelector('[data-path="a.ts"] .gm-workspace-both')).not.toBeNull();
    expect(container.querySelector('[data-path="dir/b.ts"] .gm-workspace-both')).toBeNull();
    expect(container.querySelector('[data-path="dir/b.ts"] .gm-file-diff-additions')).toBeNull();
    const row = container.querySelector('[data-path="a.ts"]') as HTMLElement;
    expect(row.querySelector('.gm-file-diff-additions')).toBeNull();
    expect(row.querySelector('.gm-file-diff-deletions')).toBeNull();
    const children = Array.from(row.children);
    expect(children.indexOf(row.querySelector('.gm-file-diff-path')!))
      .toBeLessThan(children.indexOf(row.querySelector('.gm-file-diff-status')!));
  });

  it('空列表时全部按钮禁用', () => {
    const { container } = setup({ entries: [] });
    expect((container.querySelector('[data-action="all"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('空列表文案可关闭（仅一侧为空时不显示「工作区是干净的」）', () => {
    setLocale('en');
    const withDefault = setup({ entries: [] });
    expect(withDefault.container.querySelector('.gm-workspace-empty')?.textContent).toBe('Working tree is clean');
    const silent = setup({ entries: [], emptyMessage: null });
    expect(silent.container.querySelector('.gm-workspace-empty')).toBeNull();
    const custom = setup({ entries: [], emptyMessage: 'custom' });
    expect(custom.container.querySelector('.gm-workspace-empty')?.textContent).toBe('custom');
    // 仅空列表文案变化也要触发重绘（例如加载完成后工作区为干净）
    const fresh = document.createElement('div');
    const handle = createWorkspaceFileList(fresh, {
      section: 'unstaged',
      entries: [],
      selectedPath: null,
      busy: false,
      emptyMessage: null,
      otherSidePaths: new Set(),
      onSelect: () => {},
      onAction: () => {},
      onAll: () => {},
      onContextMenu: () => {},
    });
    expect(fresh.querySelector('.gm-workspace-empty')).toBeNull();
    handle.update({ emptyMessage: 'now clean' });
    expect(fresh.querySelector('.gm-workspace-empty')?.textContent).toBe('now clean');
    handle.dispose();
    setLocale('zh-CN');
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

  it('仅选中项变化时复用列表 DOM 并保留滚动位置', () => {
    const { container, handle } = setup();
    const list = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    list.scrollTop = 72;
    list.scrollLeft = 6;
    handle.update({ selectedPath: 'a.ts' });
    const next = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    expect(next).toBe(list);
    expect(next.scrollTop).toBe(72);
    expect(next.scrollLeft).toBe(6);
    expect(container.querySelector('[data-path="a.ts"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('目录行使用与分支面板一致的 chevron 与文件夹图标', () => {
    const { container } = setup();
    const dir = container.querySelector('[data-dir-path="dir"]') as HTMLElement;
    expect(dir.querySelector('.gm-tree-caret svg')).not.toBeNull();
    expect(dir.querySelector('.gm-group-icon svg')).not.toBeNull();
    expect(dir.textContent).not.toContain('▾');
    expect(dir.style.paddingLeft).toBe('10px');
    // 文件夹名起点 = 10 + 12 + 4 + 16 + 4 = 46px；子文件比文件夹名再缩进一级（16px）→ 62px
    expect((container.querySelector('[data-path="dir/b.ts"]') as HTMLElement).style.paddingLeft).toBe('62px');
  });

  it('目录行可用键盘展开/折叠并同步 aria-expanded', () => {
    const { container } = setup();
    const dir = container.querySelector('[data-dir-path="dir"]') as HTMLElement;
    expect(dir.getAttribute('role')).toBe('button');
    expect(dir.tabIndex).toBe(0);
    expect(dir.getAttribute('aria-expanded')).toBe('true');

    dir.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const collapsed = container.querySelector('[data-dir-path="dir"]') as HTMLElement;
    expect(collapsed.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-path="dir/b.ts"]')).toBeNull();

    collapsed.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(container.querySelector('[data-path="dir/b.ts"]')).not.toBeNull();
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

  it('单链目录合并为紧凑路径并可折叠', () => {
    const { container } = setup({
      entries: [
        { path: '.agents/skills/a.md', status: 'untracked' },
        { path: '.agents/skills/b.md', status: 'untracked' },
        { path: 'dir/sub/c.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 'dir/sub/d.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 'root.ts', status: 'modified', additions: 2, deletions: 1 },
      ],
    });
    const agents = container.querySelector('[data-dir-path=".agents/skills"]') as HTMLElement;
    expect(agents.querySelector('.gm-workspace-dir-name')?.textContent).toBe('.agents/skills');
    expect(agents.querySelector('.gm-workspace-dir-count')).toBeNull();
    expect(agents.querySelector('.gm-tree-caret svg')).not.toBeNull();
    expect(container.querySelector('[data-dir-path=".agents"]')).toBeNull();
    expect((container.querySelector('[data-path=".agents/skills/a.md"]') as HTMLElement).style.paddingLeft).toBe('62px');
    // dir/sub 同样合并，且仍可折叠
    const nested = container.querySelector('[data-dir-path="dir/sub"]') as HTMLElement;
    expect(nested.querySelector('.gm-workspace-dir-count')).toBeNull();
    expect(container.querySelector('[data-path="dir/sub/c.ts"]')).not.toBeNull();
    nested.click();
    expect(container.querySelector('[data-path="dir/sub/c.ts"]')).toBeNull();
    expect((container.querySelector('[data-dir-path="dir/sub"]') as HTMLElement).getAttribute('aria-expanded')).toBe('false');
  });

  it('树状/列表切换按钮触发回调并高亮当前模式', () => {
    const { container, calls } = setup();
    const treeButton = container.querySelector('[data-view="tree"]') as HTMLButtonElement;
    const flatButton = container.querySelector('[data-view="flat"]') as HTMLButtonElement;
    expect(treeButton.getAttribute('aria-pressed')).toBe('true');
    expect(flatButton.getAttribute('aria-pressed')).toBe('false');
    expect(treeButton.title.length).toBeGreaterThan(0);
    flatButton.click();
    expect(calls.view).toEqual(['flat']);
  });

  it('列表模式平铺文件：文件名优先，目录弱化后置，不渲染目录行', () => {
    const { container, handle } = setup();
    handle.update({ viewMode: 'flat' });
    expect(container.querySelector('[data-dir-path]')).toBeNull();
    const row = container.querySelector('[data-path="dir/b.ts"]') as HTMLElement;
    const path = row.querySelector('.gm-file-diff-path') as HTMLElement;
    expect(path.querySelector('.gm-file-path-name')?.textContent).toBe('b.ts');
    expect(path.querySelector('.gm-file-path-dir')?.textContent).toBe('dir');
    // 文件名在前、目录在后（视觉优先文件名）
    expect(path.children[0]?.classList.contains('gm-file-path-name')).toBe(true);
    expect(path.children[1]?.classList.contains('gm-file-path-dir')).toBe(true);
    // 完整相对路径由行的 title 提供
    expect(row.getAttribute('title')).toBe('dir/b.ts');
    // 根目录文件不带弱化目录段
    expect(row.getAttribute('data-path')).toBe('dir/b.ts');
    const rootRow = container.querySelector('[data-path="a.ts"]') as HTMLElement;
    expect(rootRow.querySelector('.gm-file-path-name')?.textContent).toBe('a.ts');
    expect(rootRow.querySelector('.gm-file-path-dir')).toBeNull();
    expect(rootRow.getAttribute('title')).toBe('a.ts');
    expect(row.style.paddingLeft).toBe('10px');
    expect((container.querySelector('[data-view="flat"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
    expect((container.querySelector('[data-view="tree"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('false');
    // 列表模式仍可键盘选中与触发行内动作
    const list = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  });

  it('空列表不显示树状/列表切换按钮', () => {
    const { container } = setup({ entries: [] });
    expect(container.querySelector('.gm-workspace-viewgroup')).toBeNull();
  });

  it('未暂存非冲突行展示丢弃按钮，点击只触发 onDiscard 不触发 select', () => {
    const discarded: string[] = [];
    const { container, calls } = setup({
      entries: [
        { path: 'a.ts', status: 'modified', additions: 2, deletions: 1 },
        { path: 'c.ts', status: 'conflicted' },
      ],
      onDiscard: (path: string) => discarded.push(path),
    });
    const button = container.querySelector('[data-path="a.ts"] [data-action="discard"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.getAttribute('aria-label')).toBeTruthy();
    button.click();
    expect(discarded).toEqual(['a.ts']);
    expect(calls.select).toEqual([]);
    // 冲突文件不能用 checkout 丢弃，不渲染丢弃按钮
    expect(container.querySelector('[data-path="c.ts"] [data-action="discard"]')).toBeNull();
  });

  it('已暂存侧不渲染丢弃按钮', () => {
    const { container } = setup({
      section: 'staged',
      entries: [{ path: 'a.ts', status: 'modified' }],
      onDiscard: () => {},
    });
    expect(container.querySelector('[data-action="discard"]')).toBeNull();
    expect(container.querySelector('[data-action="toggle"]')?.textContent).toBe('');
    expect(container.querySelector('[data-action="toggle"] svg')).toBeTruthy();
  });

  it('listbox 设置 aria-activedescendant，Space/Delete/Enter 快捷键操作当前行', () => {
    const discarded: string[] = [];
    const { container, calls } = setup({
      selectedPath: 'a.ts',
      onDiscard: (path: string) => discarded.push(path),
    });
    const list = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    const row = container.querySelector('[data-path="a.ts"]') as HTMLElement;
    expect(row.id).toBeTruthy();
    expect(list.getAttribute('aria-activedescendant')).toBe(row.id);

    list.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(calls.action).toEqual(['a.ts']);

    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(discarded).toEqual(['a.ts']);

    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(calls.select).toEqual(['a.ts']);
  });

  it('冲突行按 Delete 不触发丢弃，busy 时 Space 不触发动作', () => {
    const discarded: string[] = [];
    const { container, calls } = setup({
      entries: [{ path: 'c.ts', status: 'conflicted' }],
      selectedPath: 'c.ts',
      onDiscard: (path: string) => discarded.push(path),
    });
    const list = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(discarded).toEqual([]);

    const busySetup = setup({ selectedPath: 'a.ts', busy: true });
    const busyList = busySetup.container.querySelector('.gm-workspace-section-list') as HTMLElement;
    busyList.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(busySetup.calls.action).toEqual([]);
    expect(calls.action).toEqual([]);
  });

  it('按路径或状态筛选，无匹配时展示清除入口并保留输入焦点', () => {
    setLocale('zh-CN');
    const many: WorkspaceFileEntry[] = Array.from({ length: 15 }, (_, index) => ({
      path: `f-${index}.ts`,
      status: index % 2 === 0 ? 'modified' : 'untracked',
      additions: 1,
      deletions: 0,
    }));
    const { container } = setup({ entries: many });
    document.body.appendChild(container);
    const filterOf = () => container.querySelector<HTMLInputElement>('[data-role="filter"]');
    expect(filterOf()).not.toBeNull();

    filterOf()!.focus();
    filterOf()!.value = 'f-1';
    filterOf()!.dispatchEvent(new Event('input'));
    expect(container.querySelector('.gm-workspace-section-count')?.textContent).toBe('6/15');
    expect(filterOf()).not.toBeNull();
    expect(document.activeElement).toBe(filterOf());

    filterOf()!.value = 'untracked';
    filterOf()!.dispatchEvent(new Event('input'));
    expect(container.querySelector('.gm-workspace-section-count')?.textContent).toBe('7/15');
    expect(container.querySelectorAll('[data-path]').length).toBe(7);

    filterOf()!.value = 'zzz-no-match';
    filterOf()!.dispatchEvent(new Event('input'));
    const noMatch = container.querySelector('.gm-workspace-empty--nomatch');
    expect(noMatch?.textContent).toContain(t('workspace.filterNoMatch'));
    (noMatch!.querySelector('[data-action="clear-filter"]') as HTMLElement).click();
    expect(container.querySelectorAll('[data-path]').length).toBe(15);
    expect(container.querySelector('.gm-workspace-section-count')?.textContent).toBe('15');
    container.remove();
  });

  it('超过 200 个可见行时启用虚拟渲染，键盘可跳到未渲染的尾项', () => {
    const many: WorkspaceFileEntry[] = Array.from({ length: 260 }, (_, index) => ({
      path: `dir/file-${index}.ts`,
      status: 'modified',
      additions: index,
      deletions: 0,
    }));
    const { container, calls } = setup({ entries: many });
    const list = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    expect(list.classList.contains('gm-workspace-section-list--virtual')).toBe(true);
    expect(container.querySelectorAll('[data-path]').length).toBeLessThan(260);
    expect(container.querySelector('.gm-workspace-virtual-spacer')).not.toBeNull();

    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(calls.select).toEqual(['dir/file-259.ts']);
  });

  it('选中态与多选态变化只更新行属性，不重建列表 DOM', () => {
    const { container, handle } = setup();
    const list = container.querySelector('.gm-workspace-section-list') as HTMLElement;
    handle.update({ selectedPath: 'a.ts', multiSelectedPaths: new Set(['dir/b.ts']) });
    expect(container.querySelector('.gm-workspace-section-list')).toBe(list);
    expect(container.querySelector('[data-path="a.ts"]')?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-path="dir/b.ts"]')?.classList.contains('gm-workspace-file--multi')).toBe(true);
    expect(container.querySelector('[data-path="dir/b.ts"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('行点击传递 Ctrl/Cmd/Shift 修饰键供父级多选', () => {
    const modifiers: Array<{ ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } | undefined> = [];
    const { container } = setup({
      onSelect: (_path: string, mods?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => {
        modifiers.push(mods);
      },
    });
    (container.querySelector('[data-path="a.ts"]') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    expect(modifiers[0]?.ctrlKey).toBe(true);
    expect(modifiers[0]?.shiftKey).toBe(false);
  });

  it('分区标题折叠受父级控制并同步 aria-expanded', () => {
    const changes: boolean[] = [];
    const { container, handle } = setup({
      onCollapsedChange: (collapsed: boolean) => changes.push(collapsed),
    });
    (container.querySelector('[data-action="toggle-section"]') as HTMLElement).click();
    expect(changes).toEqual([true]);
    handle.update({ collapsed: true });
    expect(container.querySelector('.gm-workspace-section-list')).toBeNull();
    expect(container.querySelector('[data-action="toggle-section"]')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('目录支持全部折叠与全部展开', () => {
    const entries: WorkspaceFileEntry[] = Array.from({ length: 14 }, (_, index) => ({
      path: `dir${index % 2}/file-${index}.ts`,
      status: 'modified',
      additions: 1,
      deletions: 0,
    }));
    const { container } = setup({ entries });
    (container.querySelector('[data-action="collapse-all-dirs"]') as HTMLElement).click();
    expect(container.querySelectorAll('[data-path]').length).toBe(0);
    expect(container.querySelectorAll('[data-dir-path]').length).toBe(2);
    (container.querySelector('[data-action="expand-all-dirs"]') as HTMLElement).click();
    expect(container.querySelectorAll('[data-path]').length).toBe(14);
  });

  it('focusFilter 在小列表按需显示筛选行并聚焦输入框', () => {
    const { container, handle } = setup();
    document.body.appendChild(container);
    // 默认两条记录不显示筛选行
    expect(container.querySelector('.gm-workspace-filter')).toBeNull();

    handle.focusFilter();
    const input = container.querySelector('.gm-workspace-filter') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('');

    // 主动展示后即使列表变短也保留筛选行，直到视图销毁
    handle.update({ entries: [] });
    expect(container.querySelector('.gm-workspace-filter')).not.toBeNull();
    handle.dispose();
    container.remove();
  });
});
