/**
 * 变更文件目录树单元测试
 * 覆盖树构建的排序、统计汇总、折叠渲染与点击/右键回调。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  AUTO_FLAT_FILE_THRESHOLD,
  buildFileTree,
  effectiveFileListViewMode,
  flattenFileTree,
  renderFileTree,
  shouldAutoFlattenPaths,
} from '../components/file-tree';
import type { FileDiff } from '../state';

/** 构造文件差异 */
function diff(path: string, additions: number, deletions: number): FileDiff {
  return { path, additions, deletions, lines: [] };
}

describe('buildFileTree', () => {
  it('按目录分组，目录在前、文件在后，并汇总增删行数', () => {
    const tree = buildFileTree([
      diff('README.md', 1, 0),
      diff('src/app.ts', 3, 1),
      diff('src/lib/util.ts', 2, 0),
      diff('docs/guide.md', 5, 4),
    ]);

    expect(tree.map(node => node.name)).toEqual(['docs', 'src', 'README.md']);
    const docs = tree[0];
    expect(docs.kind).toBe('dir');
    if (docs.kind === 'dir') {
      expect(docs.fileCount).toBe(1);
      expect(docs.additions).toBe(5);
      expect(docs.deletions).toBe(4);
    }

    const src = tree[1];
    expect(src.kind).toBe('dir');
    if (src.kind === 'dir') {
      expect(src.fileCount).toBe(2);
      expect(src.additions).toBe(5);
      expect(src.deletions).toBe(1);
      // 目录优先于文件
      expect(src.children.map(node => node.name)).toEqual(['lib', 'app.ts']);
    }
  });

  it('根层文件不带目录节点，空路径被忽略', () => {
    const tree = buildFileTree([diff('a.txt', 1, 1), diff('', 2, 2)]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.kind).toBe('file');
  });
});

describe('renderFileTree', () => {
  const diffs = [
    diff('src/app.ts', 3, 1),
    diff('src/lib/util.ts', 2, 0),
  ];

  /** 创建渲染选项 */
  function options(overrides: Partial<Parameters<typeof renderFileTree>[1]> = {}) {
    return {
      selectedPath: 'src/app.ts',
      collapsedDirs: new Set<string>(),
      onToggleDir: vi.fn(),
      onSelectFile: vi.fn(),
      onContextMenuFile: vi.fn(),
      ...overrides,
    };
  }

  it('渲染目录与文件行，选中行带选中类', () => {
    const container = renderFileTree(diffs, options());

    const dir = container.querySelector('[data-dir-path="src"]') as HTMLElement;
    expect(dir).toBeTruthy();
    expect(dir.getAttribute('aria-expanded')).toBe('true');
    // 资源管理器风格：折叠箭头 + 不带斜杠的目录名
    expect(dir.querySelector('.gm-file-tree-caret svg')).toBeTruthy();
    expect(dir.textContent).toContain('src');
    expect(dir.textContent).not.toContain('src/');
    // 目录行只用于分组导航，不显示聚合增删统计
    expect(dir.querySelector('.gm-file-tree-stats')).toBeNull();
    expect(dir.querySelector('.gm-workspace-dir-count')).toBeNull();
    expect(dir.querySelector('.gm-file-diff-additions')).toBeNull();
    expect(dir.querySelector('.gm-file-diff-deletions')).toBeNull();

    const selected = container.querySelector('[data-path="src/app.ts"]') as HTMLElement;
    expect(selected.classList.contains('gm-file-diff-item-selected')).toBe(true);
    expect(selected.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
    // 树状模式由目录行表达路径，文件行不再重复目录
    expect(selected.querySelector('.gm-file-path-dir')).toBeNull();
    expect(selected.getAttribute('title')).toBe('src/app.ts');
    // 文件行同样不显示增删统计，状态标记位于文件名右侧
    expect(selected.querySelector('.gm-file-diff-additions')).toBeNull();
    expect(selected.querySelector('.gm-file-diff-deletions')).toBeNull();
    const fileChildren = Array.from(selected.children);
    expect(fileChildren.indexOf(selected.querySelector('.gm-file-diff-path')!))
      .toBeLessThan(fileChildren.indexOf(selected.querySelector('.gm-file-diff-status')!));
  });

  it('单链目录合并为紧凑路径，折叠状态绑定合并后的路径', () => {
    const onToggleDir = vi.fn();
    const deep = [diff('packages/ui/src/components/panel/a.ts', 2, 0), diff('packages/ui/src/components/panel/b.ts', 0, 1)];
    const container = renderFileTree(deep, options({ onToggleDir }));

    const dir = container.querySelector('[data-dir-path="packages/ui/src/components/panel"]') as HTMLElement;
    expect(dir).toBeTruthy();
    expect(dir.textContent).toContain('packages/ui/src/components/panel');
    // 中间层不再逐行占位
    expect(container.querySelector('[data-dir-path="packages"]')).toBeNull();
    expect(container.querySelector('[data-dir-path="packages/ui"]')).toBeNull();
    expect(dir.getAttribute('title')).toBe('packages/ui/src/components/panel');
    expect(container.querySelectorAll('[data-path]')).toHaveLength(2);
    // 文件夹名起点 = 6 + 12 + 2 + 14 + 8 = 42px；子文件比文件夹名再缩进一级（16px）→ 58px
    expect((container.querySelector('[data-path="packages/ui/src/components/panel/a.ts"]') as HTMLElement).style.paddingLeft).toBe('58px');
    expect(dir.style.paddingLeft).toBe('6px');

    dir.click();
    expect(onToggleDir).toHaveBeenCalledWith('packages/ui/src/components/panel');
    const collapsed = renderFileTree(deep, options({ collapsedDirs: new Set(['packages/ui/src/components/panel']) }));
    expect(collapsed.querySelectorAll('[data-path]')).toHaveLength(0);
  });

  it('文件行 title 显示完整路径，长路径被精简后仍可悬停查看', () => {
    const longPath = 'packages/ui/src/components/sections/openchamber/EnvironmentVariablesSettings.test.tsx';
    const container = renderFileTree([diff(longPath, 3, 1)], options());
    const file = container.querySelector(`[data-path="${longPath}"]`) as HTMLElement;
    expect(file).toBeTruthy();
    expect(file.querySelector('.gm-file-path-name')?.textContent).toBe('EnvironmentVariablesSettings.test.tsx');
    expect(file.querySelector('.gm-file-path-dir')).toBeNull();
    expect(file.getAttribute('title')).toBe(longPath);
  });

  it('折叠目录不渲染子节点，点击目录触发回调', () => {
    const onToggleDir = vi.fn();
    const container = renderFileTree(diffs, options({ collapsedDirs: new Set(['src']), onToggleDir }));

    expect(container.querySelectorAll('[data-path]')).toHaveLength(0);
    (container.querySelector('[data-dir-path="src"]') as HTMLElement).click();
    expect(onToggleDir).toHaveBeenCalledWith('src');
  });

  it('点击文件触发选择，右键触发菜单回调', () => {
    const onSelectFile = vi.fn();
    const onContextMenuFile = vi.fn();
    const container = renderFileTree(diffs, options({ onSelectFile, onContextMenuFile }));
    const file = container.querySelector('[data-path="src/lib/util.ts"]') as HTMLElement;

    file.click();
    expect(onSelectFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'src/lib/util.ts' }), file);

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    file.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onContextMenuFile).toHaveBeenCalledWith(event, expect.objectContaining({ path: 'src/lib/util.ts' }));
  });

  it('树容器不嵌套 tree 角色，行带 aria-level/data-depth，扁平化跳过折叠目录子项', () => {
    const container = renderFileTree(diffs, options());
    expect(container.getAttribute('role')).toBe('none');
    const dir = container.querySelector('[data-dir-path="src"]') as HTMLElement;
    expect(dir.getAttribute('role')).toBe('treeitem');
    expect(dir.getAttribute('aria-level')).toBe('1');
    expect(dir.getAttribute('data-depth')).toBe('0');
    const file = container.querySelector('[data-path="src/app.ts"]') as HTMLElement;
    expect(file.getAttribute('aria-level')).toBe('2');
    expect(file.getAttribute('data-depth')).toBe('1');
    expect(file.getAttribute('tabindex')).toBeNull();

    const openRows = flattenFileTree(diffs, new Set());
    expect(openRows.map(row => row.kind)).toEqual(['dir', 'dir', 'file', 'file']);
    const collapsedRows = flattenFileTree(diffs, new Set(['src']));
    expect(collapsedRows.map(row => row.kind)).toEqual(['dir']);
    expect(collapsedRows[0]?.kind === 'dir' && collapsedRows[0].collapsed).toBe(true);
  });
});

describe('自动扁平判定', () => {
  const paths = (count: number, dir: (index: number) => string): string[] =>
    Array.from({ length: count }, (_, index) => `${dir(index)}/file-${index}.ts`);

  it('文件数不超过阈值时始终自动扁平，即使跨多个目录', () => {
    expect(AUTO_FLAT_FILE_THRESHOLD).toBe(8);
    const eight = paths(8, index => `dir${index}`);
    expect(shouldAutoFlattenPaths(eight)).toBe(true);
    expect(shouldAutoFlattenPaths(paths(9, index => `dir${index}`))).toBe(false);
  });

  it('文件数超过阈值但全部处于同一目录（含根目录）时自动扁平', () => {
    expect(shouldAutoFlattenPaths(paths(12, () => 'src'))).toBe(true);
    expect(shouldAutoFlattenPaths(Array.from({ length: 12 }, (_, i) => `root${i}.ts`))).toBe(true);
    expect(shouldAutoFlattenPaths(paths(12, index => (index % 2 === 0 ? 'src' : 'docs')))).toBe(false);
  });

  it('effectiveFileListViewMode 尊重手动 tree/flat，auto 按集合自动选择', () => {
    const treePaths = paths(12, index => `dir${index % 3}`);
    expect(effectiveFileListViewMode(undefined, treePaths)).toBe('tree');
    expect(effectiveFileListViewMode('auto', treePaths)).toBe('tree');
    expect(effectiveFileListViewMode('auto', paths(3, index => `dir${index}`))).toBe('flat');
    expect(effectiveFileListViewMode('auto', paths(12, () => 'src'))).toBe('flat');
    expect(effectiveFileListViewMode('tree', paths(2, () => 'src'))).toBe('tree');
    expect(effectiveFileListViewMode('flat', treePaths)).toBe('flat');
  });
});
