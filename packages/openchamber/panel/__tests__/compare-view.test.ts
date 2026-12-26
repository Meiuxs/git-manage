/**
 * 分支比较视图单元测试
 * 覆盖：双栏 range 查询、提交渲染、空态、加载失败、
 * 提交详情与变更文件展示、分支选择器切换、Escape 关闭、单例
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showCompareBranchesView } from '../components/compare-view';
import { setLocale } from '../i18n';
import type { CommitInfo, Branch, FileDiff } from '../state';
import type { ServiceClient } from '../service';

/** 等待异步链路完成 */
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** 构造提交数据 */
function commit(hash: string, message: string): CommitInfo {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    message,
    authorName: '测试作者',
    authorEmail: 'test@example.com',
    date: new Date().toISOString(),
    parents: [],
  } as unknown as CommitInfo;
}

/** 构造分支数据 */
function branch(name: string, isCurrent = false): Branch {
  return { name, isCurrent, isRemote: false } as unknown as Branch;
}

/** 构造变更文件数据 */
function fileDiff(path: string): FileDiff {
  return { path, additions: 3, deletions: 1, lines: [] };
}

describe('compare-view', () => {
  let disposed: (() => void) | null = null;

  beforeEach(() => {
    setLocale('zh-CN');
  });

  afterEach(() => {
    disposed?.();
    disposed = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('应该按 right..left / left..right 两个 range 查询并渲染各自独有的提交', async () => {
    const getLog = vi.fn(async (_dir: string, range?: string) => {
      if (range === 'main..feature') return [commit('aaaaaaa1', 'feat: 分支独有')];
      if (range === 'feature..main') return [commit('bbbbbbb2', 'fix: 当前独有')];
      return [];
    });
    const service = { getLog } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    expect(getLog.mock.calls.map(c => c[1])).toEqual(['main..feature', 'feature..main']);

    const root = document.getElementById('git-compare-branches')!;
    expect(root.querySelector('#compare-left-list')!.textContent).toContain('feat: 分支独有');
    expect(root.querySelector('#compare-right-list')!.textContent).toContain('fix: 当前独有');
    expect(root.querySelector('#compare-left-count')!.textContent).toBe('(1)');
    expect(root.querySelector('#compare-right-count')!.textContent).toBe('(1)');
  });

  it('点击提交应该在右侧展示详情与变更文件', async () => {
    const target = commit('aaaaaaa1', 'feat: 分支独有');
    const diffs = [fileDiff('src/a.ts'), fileDiff('README.md')];
    const getCommitDetail = vi.fn(async () => ({ ...target, diffs }));
    const getCommitDiffs = vi.fn(async () => diffs);
    const service = {
      getLog: vi.fn(async (_dir: string, range?: string) => (range === 'main..feature' ? [target] : [])),
      getCommitDetail,
      getCommitDiffs,
    } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    (document.querySelector('#compare-left-list [data-hash]') as HTMLElement).click();
    await flush();

    expect(getCommitDetail).toHaveBeenCalledWith('/repo', 'aaaaaaa1');
    // 详情响应已含 diffs，不再重复请求 commit-diffs
    expect(getCommitDiffs).not.toHaveBeenCalled();

    const detail = document.querySelector('#compare-detail')!;
    expect(detail.textContent).toContain('feat: 分支独有');
    expect(detail.textContent).toContain('aaaaaaa1');
    expect(detail.textContent).toContain('测试作者');
    // 变更文件与增删行数
    expect(detail.textContent).toContain('src/a.ts');
    expect(detail.textContent).toContain('README.md');
    expect(detail.textContent).toContain('+3');
    expect(detail.textContent).toContain('-1');
  });

  it('点击变更文件应该展开该文件的具体 diff 行', async () => {
    const target = commit('aaaaaaa1', 'feat: 带 diff');
    const withLines: FileDiff = {
      path: 'src/a.ts',
      additions: 1,
      deletions: 1,
      lines: [
        { type: 'context', content: 'const a = 1;', oldLine: 1, newLine: 1 },
        { type: 'delete', content: 'const b = 2;', oldLine: 2 },
        { type: 'add', content: 'const b = 3;', newLine: 2 },
      ],
    };
    const service = {
      getLog: vi.fn(async (_dir: string, range?: string) => (range === 'main..feature' ? [target] : [])),
      getCommitDetail: vi.fn(async () => ({ ...target, diffs: [withLines] })),
    } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    (document.querySelector('#compare-left-list [data-hash]') as HTMLElement).click();
    await flush();

    // 未点击文件时 diff 区隐藏
    const content = document.querySelector('#compare-detail [data-compare-diff="src/a.ts"]') as HTMLElement;
    expect(content.classList.contains('gm-compare-file-content-active')).toBe(false);

    (document.querySelector('#compare-detail [data-compare-path="src/a.ts"]') as HTMLElement).click();

    expect(content.classList.contains('gm-compare-file-content-active')).toBe(true);
    expect(content.textContent).toContain('const a = 1;');
    expect(content.textContent).toContain('const b = 2;');
    expect(content.textContent).toContain('const b = 3;');

    // 再次点击收起
    (document.querySelector('#compare-detail [data-compare-path="src/a.ts"]') as HTMLElement).click();
    expect(content.classList.contains('gm-compare-file-content-active')).toBe(false);
  });

  it('提交详情加载失败时应该在右侧显示错误', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const target = commit('aaaaaaa1', 'boom');
    const service = {
      getLog: vi.fn(async (_dir: string, range?: string) => (range === 'main..feature' ? [target] : [])),
      getCommitDetail: vi.fn(async () => { throw new Error('detail-fail'); }),
    } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    (document.querySelector('#compare-left-list [data-hash]') as HTMLElement).click();
    await flush();

    const detail = document.querySelector('#compare-detail')!;
    expect(detail.textContent).toContain('分支比较失败');
    expect(detail.querySelector('.gm-compare-error-copy')).toBeTruthy();
  });

  it('侧边无提交时应该显示空态，两个分支相同时提示无差异', async () => {
    const service = { getLog: vi.fn(async () => []) } as unknown as ServiceClient;
    const handle = showCompareBranchesView(
      service, '/repo', [branch('a'), branch('b')], 'a', 'b');
    disposed = handle.dispose;
    await flush();

    const root = document.getElementById('git-compare-branches')!;
    expect(root.querySelector('#compare-left-list')!.textContent).toContain('无提交');
    expect(root.querySelector('#compare-right-count')!.textContent).toBe('(0)');
    expect(root.querySelector('#compare-summary')!.textContent).toContain('没有差异');
  });

  it('查询失败时应该就地显示错误且视图保持打开', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = { getLog: vi.fn(async () => { throw new Error('boom'); }) } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('a'), branch('b')], 'a', 'b');
    disposed = handle.dispose;
    await flush();

    const root = document.getElementById('git-compare-branches');
    expect(root).toBeTruthy();
    expect(root!.textContent).toContain('分支比较失败');
    expect(root!.textContent).not.toContain('boom');
    expect(root!.querySelector('.gm-compare-error-copy')).toBeTruthy();
  });

  it('切换分支选择器应该用新的分支重新比较', async () => {
    const getLog = vi.fn(async (_dir: string, _range?: string): Promise<CommitInfo[]> => []);
    const service = { getLog } as unknown as ServiceClient;
    const handle = showCompareBranchesView(
      service, '/repo', [branch('a'), branch('b'), branch('c')], 'a', 'b');
    disposed = handle.dispose;
    await flush();
    getLog.mockClear();

    // 打开左侧选择器并选中 c
    (document.querySelector('#compare-left-btn') as HTMLElement).click();
    const menuItem = Array.from(document.querySelectorAll('#git-dropdown-menu [data-kind="item"], #git-dropdown-menu div'))
      .find(el => el.textContent?.trim() === 'c') as HTMLElement;
    expect(menuItem, '下拉菜单中应能找到分支 c').toBeTruthy();
    menuItem.click();
    await flush();

    expect(getLog.mock.calls.map(c => c[1])).toEqual(['b..c', 'c..b']);
  });

  it('展开文件后默认按并排渲染，可切换为统一视图且不重新请求', async () => {
    // 每个视图实例的布局状态独立，默认应为并排（jsdom 宽度不属于窄屏）
    const target = commit('aaaaaaa1', 'feat: 布局切换');
    const withLines: FileDiff = {
      path: 'src/a.ts',
      additions: 1,
      deletions: 1,
      lines: [
        { type: 'context', content: 'const a = 1;', oldLine: 1, newLine: 1 },
        { type: 'delete', content: 'const b = 2;', oldLine: 2 },
        { type: 'add', content: 'const b = 3;', newLine: 2 },
      ],
    };
    const getCommitDetail = vi.fn(async () => ({ ...target, diffs: [withLines] }));
    const service = {
      getLog: vi.fn(async (_dir: string, range?: string) => (range === 'main..feature' ? [target] : [])),
      getCommitDetail,
    } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    (document.querySelector('#compare-left-list [data-hash]') as HTMLElement).click();
    await flush();

    const root = document.getElementById('git-compare-branches')!;
    // 默认并排，且不依赖其它用例留下的布局状态
    expect(root.querySelector('[data-layout="split"]')!.getAttribute('aria-pressed')).toBe('true');

    let content = root.querySelector('[data-compare-diff="src/a.ts"]') as HTMLElement;
    (root.querySelector('[data-compare-path="src/a.ts"]') as HTMLElement).click();
    content = root.querySelector('[data-compare-diff="src/a.ts"]') as HTMLElement;
    expect(content.classList.contains('gm-split-diff')).toBe(true);
    expect(content.textContent).toContain('原始');
    expect(content.textContent).toContain('修改后');
    // 3 条统一行配对后为 2 行并排（context + delete/add）
    expect(content.querySelectorAll('.gm-split-row').length).toBe(2);

    const detailCalls = getCommitDetail.mock.calls.length;
    (root.querySelector('[data-layout="unified"]') as HTMLElement).click();

    // 布局切换是就地重绘，不重新请求详情，且展开状态保留
    expect(getCommitDetail.mock.calls.length).toBe(detailCalls);
    content = root.querySelector('[data-compare-diff="src/a.ts"]') as HTMLElement;
    expect(content.classList.contains('gm-compare-file-content-active')).toBe(true);
    expect(content.classList.contains('gm-split-diff')).toBe(false);
    expect(content.textContent).toContain('const b = 2;');
    expect(content.textContent).toContain('const b = 3;');
  });

  it('详情加载中切换布局不应覆盖加载态', async () => {
    const target = commit('aaaaaaa1', 'feat: 慢加载');
    let resolveDetail: (value: CommitInfo) => void = () => {};
    const pendingDetail = new Promise<CommitInfo>((resolve) => { resolveDetail = resolve; });
    const service = {
      getLog: vi.fn(async (_dir: string, range?: string) => (range === 'main..feature' ? [target] : [])),
      getCommitDetail: vi.fn(() => pendingDetail),
    } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    (document.querySelector('#compare-left-list [data-hash]') as HTMLElement).click();
    const root = document.getElementById('git-compare-branches')!;
    const detail = root.querySelector('#compare-detail') as HTMLElement;
    expect(detail.textContent).toContain('加载中');

    (root.querySelector('[data-layout="unified"]') as HTMLElement).click();

    // 加载态不能被上一个提交的旧渲染结果覆盖
    expect(detail.textContent).toContain('加载中');
    expect(detail.textContent).not.toContain('feat: 慢加载');

    resolveDetail(target);
    await flush();
    expect(detail.textContent).toContain('feat: 慢加载');
  });

  it('文件行支持键盘展开并同步 aria-expanded', async () => {
    const target = commit('aaaaaaa1', 'feat: 键盘展开');
    const withLines: FileDiff = {
      path: 'src/a.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'const a = 1;', newLine: 1 }],
    };
    const service = {
      getLog: vi.fn(async (_dir: string, range?: string) => (range === 'main..feature' ? [target] : [])),
      getCommitDetail: vi.fn(async () => ({ ...target, diffs: [withLines] })),
    } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    (document.querySelector('#compare-left-list [data-hash]') as HTMLElement).click();
    await flush();

    const root = document.getElementById('git-compare-branches')!;
    const row = root.querySelector('[data-compare-path="src/a.ts"]') as HTMLElement;
    const content = root.querySelector('[data-compare-diff="src/a.ts"]') as HTMLElement;
    expect(row.getAttribute('role')).toBe('button');
    expect(row.getAttribute('aria-expanded')).toBe('false');

    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(content.classList.contains('gm-compare-file-content-active')).toBe(true);

    row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(content.classList.contains('gm-compare-file-content-active')).toBe(false);
  });

  it('同一时间只展开一个文件，切换展开项时回收旧行状态', async () => {
    const target = commit('aaaaaaa1', 'feat: 单个展开');
    const first: FileDiff = {
      path: 'src/a.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'const a = 1;', newLine: 1 }],
    };
    const second: FileDiff = {
      path: 'src/b.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'const b = 1;', newLine: 1 }],
    };
    const service = {
      getLog: vi.fn(async (_dir: string, range?: string) => (range === 'main..feature' ? [target] : [])),
      getCommitDetail: vi.fn(async () => ({ ...target, diffs: [first, second] })),
    } as unknown as ServiceClient;

    const handle = showCompareBranchesView(
      service, '/repo', [branch('feature'), branch('main', true)], 'feature', 'main');
    disposed = handle.dispose;
    await flush();

    (document.querySelector('#compare-left-list [data-hash]') as HTMLElement).click();
    await flush();

    const root = document.getElementById('git-compare-branches')!;
    const rowA = root.querySelector('[data-compare-path="src/a.ts"]') as HTMLElement;
    const rowB = root.querySelector('[data-compare-path="src/b.ts"]') as HTMLElement;
    const contentA = root.querySelector('[data-compare-diff="src/a.ts"]') as HTMLElement;
    const contentB = root.querySelector('[data-compare-diff="src/b.ts"]') as HTMLElement;

    rowA.click();
    expect(rowA.getAttribute('aria-expanded')).toBe('true');
    expect(contentA.classList.contains('gm-compare-file-content-active')).toBe(true);

    rowB.click();
    expect(rowB.getAttribute('aria-expanded')).toBe('true');
    expect(contentB.classList.contains('gm-compare-file-content-active')).toBe(true);
    // 旧展开行已回收，不会同屏出现两种布局
    expect(rowA.getAttribute('aria-expanded')).toBe('false');
    expect(contentA.classList.contains('gm-compare-file-content-active')).toBe(false);

    // 布局切换只重绘当前展开项
    (root.querySelector('[data-layout="unified"]') as HTMLElement).click();
    expect(contentB.classList.contains('gm-compare-file-content-active')).toBe(true);
    expect(contentB.classList.contains('gm-split-diff')).toBe(false);
    expect(contentA.classList.contains('gm-compare-file-content-active')).toBe(false);
  });

  it('左右分栏分隔条支持键盘调整与复位', async () => {
    const service = { getLog: vi.fn(async () => []) } as unknown as ServiceClient;
    const handle = showCompareBranchesView(
      service, '/repo', [branch('a'), branch('b')], 'a', 'b');
    disposed = handle.dispose;
    await flush();

    const root = document.getElementById('git-compare-branches')!;
    const resizer = root.querySelector('#compare-resizer') as HTMLElement;
    const columns = root.querySelector('.gm-compare-columns') as HTMLElement;
    expect(resizer).toBeTruthy();
    expect(resizer.getAttribute('role')).toBe('separator');

    // 先复位，排除同一次视图内先前调整的影响
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    const initial = parseFloat(columns.style.width);
    expect(initial).toBeCloseTo(56, 1);

    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(parseFloat(columns.style.width)).toBeCloseTo(initial + 2, 1);

    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(parseFloat(columns.style.width)).toBeCloseTo(initial, 1);

    // 双击恢复默认比例
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(parseFloat(columns.style.width)).toBeCloseTo(56, 1);
  });

  it('Escape 应该关闭视图', async () => {
    const service = { getLog: vi.fn(async () => []) } as unknown as ServiceClient;
    const handle = showCompareBranchesView(
      service, '/repo', [branch('a'), branch('b')], 'a', 'b');
    disposed = handle.dispose;
    await flush();

    expect(document.getElementById('git-compare-branches')).toBeTruthy();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.getElementById('git-compare-branches')).toBeNull();
  });

  it('重复打开应该只保留一个视图实例，dispose 幂等', async () => {
    const service = { getLog: vi.fn(async () => []) } as unknown as ServiceClient;

    const first = showCompareBranchesView(service, '/repo', [branch('a'), branch('b')], 'a', 'b');
    const second = showCompareBranchesView(service, '/repo', [branch('a'), branch('b')], 'b', 'a');
    disposed = second.dispose;
    first.dispose();
    await flush();

    expect(document.querySelectorAll('#git-compare-branches').length).toBe(1);
    expect(() => {
      second.dispose();
      second.dispose();
    }).not.toThrow();
  });
});
