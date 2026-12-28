/**
 * file-diff 组件单元测试
 * 覆盖：空态、setState 触发 diffs 变化后的文件列表渲染、点击文件后的差异行渲染、dispose 行为
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createFileDiffPanel } from '../components/file-diff';
import { setState, getState, createInitialState, stateManager, NAV_DIFF_CHANGE_EVENT } from '../state';
import type { FileDiff, DiffLine } from '../state';
import type { ServiceClient } from '../service';
import { host } from '../host';
import {
  expectThemedClass,
} from './theme-helpers';
import { selectDiffOption, diffOptionChecked } from './diff-options-helpers';

/** 已创建组件的清理列表（afterEach 依次 dispose） */
let disposers: Array<() => void> = [];

/**
 * 构造 service 占位 mock
 * file-diff 仅在右键菜单中把 service 透传出去，本测试不触发右键菜单
 */
function createServiceMock(): ServiceClient {
  return {} as unknown as ServiceClient;
}

/** 获取标题元素（container 第一个子元素） */
function getTitle(container: HTMLElement): HTMLElement {
  return container.children[0] as HTMLElement;
}

/** 获取标题中的计数文本 */
function getTitleCount(container: HTMLElement): string {
  return getTitle(container).querySelector('.gm-file-diff-title-count')?.textContent ?? '';
}

/** 获取文件列表容器（splitArea 第一个子元素） */
function getListContainer(container: HTMLElement): HTMLElement {
  return (container.children[1] as HTMLElement).children[0] as HTMLElement;
}

/** 获取差异预览容器（splitArea 第三个子元素：列表、分隔条、预览） */
function getPreviewContainer(container: HTMLElement): HTMLElement {
  return (container.children[1] as HTMLElement).children[2] as HTMLElement;
}

/** 创建面板并登记清理 */
function createPanel(): { container: HTMLElement; dispose: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const panel = createFileDiffPanel(container, createServiceMock(), '/repo');
  disposers.push(panel.dispose);
  return { container, dispose: panel.dispose };
}

/**
 * 派发不冒泡的悬停事件
 * mouseenter/mouseleave 不冒泡，必须在子元素上派发，父容器的捕获阶段监听器才会执行
 */
function dispatchMouse(el: HTMLElement, type: 'mouseenter' | 'mouseleave'): void {
  el.dispatchEvent(new MouseEvent(type, { bubbles: false }));
}

/**
 * 捕获事件监听器内部抛出的异常
 * jsdom 不会把监听器异常抛给事件派发者，只会触发 window 的 error 事件，
 * 这里阻止其上报并收集，便于断言“原实现不应抛错”
 */
function captureListenerErrors(): { errors: Error[]; restore: () => void } {
  const errors: Error[] = [];
  const onError = (event: ErrorEvent) => {
    event.preventDefault();
    errors.push(event.error as Error);
  };
  window.addEventListener('error', onError);
  return { errors, restore: () => window.removeEventListener('error', onError) };
}

/** 派发一次右键菜单事件并返回该事件（用于断言 defaultPrevented） */
function dispatchContextMenu(el: HTMLElement): MouseEvent {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 10,
    clientY: 20,
  });
  el.dispatchEvent(event);
  return event;
}

/** 获取状态管理器内部的监听器集合（用于断言订阅是否被解除） */
function getListenerSet(): Set<unknown> {
  return (stateManager as unknown as { listeners: Set<unknown> }).listeners;
}

/** 两个变更文件的固定样例 */
const sampleDiffs: FileDiff[] = [
  {
    path: 'src/app.ts',
    additions: 3,
    deletions: 1,
    lines: [
      { type: 'context', content: 'const a = 1;', oldLine: 1, newLine: 1 },
      { type: 'add', content: 'const b = 2;', newLine: 2 },
      { type: 'delete', content: 'const c = 3;', oldLine: 2 },
    ],
  },
  {
    path: 'src/util.new.ts',
    additions: 5,
    deletions: 0,
    lines: [],
  },
];

/** 覆盖各状态标记的差异文件（顺序与 expectedStatus 一一对应） */
const statusDiffs: FileDiff[] = [
  { path: 'src/added.ts', status: 'added', additions: 2, deletions: 0, lines: [] },
  { path: 'src/deleted.ts', status: 'deleted', additions: 0, deletions: 1, lines: [] },
  { path: 'src/modified.ts', status: 'modified', additions: 3, deletions: 1, lines: [] },
  { path: 'src/renamed.ts', status: 'renamed', oldPath: 'src/old.ts', additions: 1, deletions: 1, lines: [] },
  { path: 'src/copied.ts', status: 'copied', additions: 1, deletions: 0, lines: [] },
  // 无 status 的旧数据：全部新增推断为 A
  { path: 'src/legacy-add.ts', additions: 5, deletions: 0, lines: [] },
  // 无 status 的旧数据：增删都有推断为 M
  { path: 'src/legacy-mod.ts', additions: 6, deletions: 3, lines: [] },
];

/** 各路径期望的状态标记与 class 后缀 */
const expectedStatus: Array<[string, string]> = [
  ['A', 'gm-file-diff-status-add'],
  ['D', 'gm-file-diff-status-del'],
  ['M', 'gm-file-diff-status-mod'],
  ['R', 'gm-file-diff-status-ren'],
  ['C', 'gm-file-diff-status-ren'],
  ['A', 'gm-file-diff-status-add'],
  ['M', 'gm-file-diff-status-mod'],
];


describe('file-diff', () => {
  beforeEach(() => {
    // 重置全局状态
    setState(s => Object.assign(s, createInitialState()));
  });

  afterEach(() => {
    // 清理组件订阅与残留 DOM
    for (const dispose of disposers) dispose();
    disposers = [];
    document.body.innerHTML = '';
  });

  describe('空态', () => {
    it('初始 diffs 为空时应该显示标题计数 0、列表空态和预览空态', () => {
      const { container } = createPanel();

      expect(getTitle(container).textContent).toContain('变更文件');
      expect(getTitleCount(container)).toBe('0');
      expect(getListContainer(container).textContent).toContain('暂无变更文件');
      expect(getPreviewContainer(container).textContent).toContain('选择文件查看差异');
      // 空态标记渲染 SVG 图标本身，而不是被模板字符串转义后的对象文本
      expect(getPreviewContainer(container).textContent).not.toContain('[object Object]');
      expect(getPreviewContainer(container).querySelector('.gm-file-diff-empty-mark svg')).not.toBeNull();
      expect(getListContainer(container).querySelectorAll('[data-path]').length).toBe(0);
    });

    it('未选择提交且没有变更时显示待命态，选中提交后恢复正常空态', () => {
      const { container } = createPanel();
      const standby = container.querySelector('.gm-file-diff-standby') as HTMLElement;

      // 未选提交：待命态可见，标题与文件列表隐藏
      expect(standby.hidden).toBe(false);
      expect(standby.textContent).toContain('选择要查看更改的提交');
      expect(getTitle(container).hidden).toBe(true);
      expect((container.children[1] as HTMLElement).hidden).toBe(true);

      // 选中一个没有变更的提交：回到「暂无变更文件」的常规空态
      setState(s => {
        s.selectedCommit = {
          hash: 'abc1234',
          shortHash: 'abc1234',
          message: 'chore: empty',
          authorName: 'Tester',
          authorEmail: 't@example.com',
          date: new Date().toISOString(),
          parents: [],
        };
        s.diffs = [];
      });
      expect(standby.hidden).toBe(true);
      expect(getTitle(container).hidden).toBe(false);
      expect((container.children[1] as HTMLElement).hidden).toBe(false);
      expect(getListContainer(container).textContent).toContain('暂无变更文件');
    });
  });

  describe('diffs 变化渲染文件列表', () => {
    it('setState 写入 diffs 后应该渲染文件列表并更新标题计数', () => {
      const { container } = createPanel();

      setState(s => {
        s.diffs = sampleDiffs;
      });
      // 扁平视图显示完整路径（默认树状只显示文件名）
      (getTitle(container).querySelector('[data-view="flat"]') as HTMLElement).click();

      expect(getTitleCount(container)).toBe('2');

      const items = getListContainer(container).querySelectorAll('[data-path]');
      expect(items.length).toBe(2);

      const first = items[0] as HTMLElement;
      expect(first.getAttribute('data-path')).toBe('src/app.ts');
      expect(first.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
      expect(first.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
      expect(first.getAttribute('title')).toBe('src/app.ts');
      // 文件行不显示增删统计（统计在预览标题栏）；状态标记位于路径右侧
      expect(first.querySelector('.gm-file-diff-additions')).toBeNull();
      expect(first.querySelector('.gm-file-diff-deletions')).toBeNull();
      const rowChildren = Array.from(first.children);
      expect(rowChildren.indexOf(first.querySelector('.gm-file-diff-path')!))
        .toBeLessThan(rowChildren.indexOf(first.querySelector('.gm-file-diff-status')!));

      const second = items[1] as HTMLElement;
      expect(second.getAttribute('data-path')).toBe('src/util.new.ts');
      expect(second.querySelector('.gm-file-diff-additions')).toBeNull();
    });

    it('diffs 清空后应该回到列表空态且标题计数归零', () => {
      const { container } = createPanel();

      setState(s => {
        s.diffs = sampleDiffs;
      });
      expect(getTitleCount(container)).toBe('2');

      setState(s => {
        s.diffs = [];
      });
      expect(getTitleCount(container)).toBe('0');
      expect(getListContainer(container).textContent).toContain('暂无变更文件');
      expect(getListContainer(container).querySelectorAll('[data-path]').length).toBe(0);
    });
  });

  describe('差异预览渲染', () => {
    it('点击文件后应该按行类型渲染差异行前缀、内容与行号', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      const item = getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement;
      item.click();

      const preview = getPreviewContainer(container);
      const previewPath = preview.querySelector('.gm-file-diff-preview-path') as HTMLElement;
      expect(previewPath.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
      expect(previewPath.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
      expect(previewPath.getAttribute('title')).toBe('src/app.ts');

      // 统一视图的行结构与旧版一致；默认并排的断言见 diff-lines/file-diff-window 测试
      selectDiffOption(preview, 'layout-unified');

      // diffContent 是预览区第二个子元素，其子元素即差异行
      const diffContent = getPreviewContainer(container).children[1] as HTMLElement;
      const lines = Array.from(diffContent.children) as HTMLElement[];
      expect(lines.length).toBe(3);

      const [contextLine, addLine, deleteLine] = lines;

      // context 行：前缀为空格、透明背景、双侧行号
      expect(contextLine.children[2].textContent).toBe(' ');
      expect(contextLine.children[3].textContent).toBe('const a = 1;');
      expect(contextLine.children[0].textContent).toBe('1');
      expect(contextLine.children[1].textContent).toBe('1');
      expectThemedClass(contextLine, 'gm-diff-line-context');

      // add 行：前缀 +、新增状态色、只有新侧行号
      expect(addLine.children[2].textContent).toBe('+');
      expect(addLine.children[3].textContent).toBe('const b = 2;');
      expect(addLine.children[0].textContent).toBe(' ');
      expect(addLine.children[1].textContent).toBe('2');
      expectThemedClass(addLine, 'gm-diff-line-add');

      // delete 行：前缀 -、删除状态色、只有旧侧行号
      expect(deleteLine.children[2].textContent).toBe('-');
      expect(deleteLine.children[3].textContent).toBe('const c = 3;');
      expect(deleteLine.children[0].textContent).toBe('2');
      expect(deleteLine.children[1].textContent).toBe(' ');
      expectThemedClass(deleteLine, 'gm-diff-line-delete');
    });

    it('二进制与已删除文件不显示编辑源文件入口', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = [
          { path: 'assets/logo.png', binary: true, additions: 0, deletions: 0, lines: [] },
          { path: 'src/gone.ts', status: 'deleted', additions: 0, deletions: 1, lines: [] },
          { path: 'src/ok.ts', status: 'modified', additions: 1, deletions: 0, lines: [] },
        ];
      });
      const list = getListContainer(container);
      const preview = getPreviewContainer(container);

      (list.querySelector('[data-path="assets/logo.png"]') as HTMLElement).click();
      expect(preview.querySelector('[data-action="edit-source"]')).toBeNull();
      (list.querySelector('[data-path="src/gone.ts"]') as HTMLElement).click();
      expect(preview.querySelector('[data-action="edit-source"]')).toBeNull();
      (list.querySelector('[data-path="src/ok.ts"]') as HTMLElement).click();
      expect(preview.querySelector('[data-action="edit-source"]')).not.toBeNull();
    });

    it('差异文件没有行内容时应该显示无差异内容', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      const item = getListContainer(container).querySelector('[data-path="src/util.new.ts"]') as HTMLElement;
      item.click();

      const preview = getPreviewContainer(container);
      const previewPath = preview.querySelector('.gm-file-diff-preview-path') as HTMLElement;
      expect(previewPath.querySelector('.gm-file-path-name')?.textContent).toBe('util.new.ts');
      expect(previewPath.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
      expect(previewPath.getAttribute('title')).toBe('src/util.new.ts');
      expect(preview.textContent).toContain('无差异内容');
    });

    it('显示选项菜单切换自动换行并同步全局状态与勾选态', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      const content = preview.children[1] as HTMLElement;
      expect(diffOptionChecked(preview, 'wrap')).toBe(true);
      expect(content.classList.contains('gm-wrap-lines')).toBe(true);

      selectDiffOption(preview, 'wrap');
      expect(content.classList.contains('gm-wrap-lines')).toBe(false);
      expect(getState().diffWrapLines).toBe(false);
      expect(diffOptionChecked(preview, 'wrap')).toBe(false);

      selectDiffOption(preview, 'wrap');
      expect(content.classList.contains('gm-wrap-lines')).toBe(true);
      expect(getState().diffWrapLines).toBe(true);
      expect(diffOptionChecked(preview, 'wrap')).toBe(true);
    });

    it('显示选项菜单包含忽略空白，切换后同步全局状态与勾选态', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      expect(diffOptionChecked(preview, 'ignore')).toBe(false);
      selectDiffOption(preview, 'ignore');
      expect(getState().diffIgnoreWhitespace).toBe(true);
      expect(diffOptionChecked(preview, 'ignore')).toBe(true);
    });

    it('显示选项菜单保持打开，可连续切换换行与忽略空白并刷新勾选态', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      const trigger = preview.querySelector('[data-action="diff-options"]') as HTMLButtonElement;
      trigger.click();
      const menu = document.getElementById('git-dropdown-menu')!;
      menu.querySelector('[data-id="wrap"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(document.getElementById('git-dropdown-menu')).toBe(menu);
      expect(getState().diffWrapLines).toBe(false);
      expect(preview.children[1].classList.contains('gm-wrap-lines')).toBe(false);

      menu.querySelector('[data-id="ignore"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(document.getElementById('git-dropdown-menu')).toBe(menu);
      expect(getState().diffIgnoreWhitespace).toBe(true);
      expect(menu.querySelector('[data-id="ignore"] .gm-dropdown-check svg')).toBeTruthy();

      // 触发按钮仍是同一个节点（标题栏未重建），关闭后 aria-expanded 复位
      expect(preview.querySelector('[data-action="diff-options"]')).toBe(trigger);
      trigger.click();
      expect(document.getElementById('git-dropdown-menu')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    it('布局切换在并排与统一视图之间切换，并渲染状态徽章', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      expect(preview.querySelector('.gm-file-diff-status')?.textContent).toBe('M');

      selectDiffOption(preview, 'layout-split');
      const splitContent = getPreviewContainer(container).children[1] as HTMLElement;
      expect(splitContent.classList.contains('gm-split-diff')).toBe(true);
      // 上下文行 + 一对删除/新增行 = 2 行
      expect(splitContent.querySelectorAll('.gm-split-row')).toHaveLength(2);
      expect(splitContent.querySelector('.gm-split-head')).toBeTruthy();

      selectDiffOption(getPreviewContainer(container), 'layout-unified');
      const unifiedContent = getPreviewContainer(container).children[1] as HTMLElement;
      expect(unifiedContent.classList.contains('gm-split-diff')).toBe(false);
      expect(unifiedContent.querySelectorAll('.gm-diff-line')).toHaveLength(3);
    });

    it('侧栏宽度不足时默认统一视图', () => {
      const container = document.createElement('div');
      // 侧栏容器比窗口窄，模拟右侧检查器
      Object.defineProperty(container, 'clientWidth', { configurable: true, value: 400 });
      document.body.appendChild(container);
      const panel = createFileDiffPanel(container, createServiceMock(), '/repo');
      disposers.push(panel.dispose);

      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      expect(diffOptionChecked(preview, 'layout-unified')).toBe(true);
      const content = preview.children[1] as HTMLElement;
      expect(content.classList.contains('gm-split-diff')).toBe(false);
    });

    it('窗口宽度变化时自动切换布局，只重绘内容并复用标题栏', () => {
      const container = document.createElement('div');
      let width = 900;
      Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => width });
      document.body.appendChild(container);
      const panel = createFileDiffPanel(container, createServiceMock(), '/repo');
      disposers.push(panel.dispose);

      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      const title = preview.children[0] as HTMLElement;
      const content = preview.children[1] as HTMLElement;
      expect(content.classList.contains('gm-split-diff')).toBe(true);

      width = 400;
      window.dispatchEvent(new Event('resize'));

      // 标题栏（含显示选项按钮）未被重建，焦点不会丢
      expect(preview.children[0]).toBe(title);
      const nextContent = preview.children[1] as HTMLElement;
      expect(nextContent.classList.contains('gm-split-diff')).toBe(false);
      expect(diffOptionChecked(preview, 'layout-unified')).toBe(true);
    });

    it('切换布局只重绘内容，保留选项按钮焦点；并排下换行开关仍作用于内容', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      const optionsBtn = preview.querySelector('[data-action="diff-options"]') as HTMLButtonElement;
      optionsBtn.focus();
      selectDiffOption(preview, 'layout-split');

      // 标题栏没有被重建，选项按钮仍是同一个节点且保持焦点
      expect(preview.querySelector('[data-action="diff-options"]')).toBe(optionsBtn);
      expect(document.activeElement).toBe(optionsBtn);

      const content = getPreviewContainer(container).children[1] as HTMLElement;
      expect(content.classList.contains('gm-split-diff')).toBe(true);
      expect(content.classList.contains('gm-wrap-lines')).toBe(true);
      selectDiffOption(preview, 'wrap');
      expect(content.classList.contains('gm-wrap-lines')).toBe(false);
      selectDiffOption(preview, 'wrap');
      expect(content.classList.contains('gm-wrap-lines')).toBe(true);
      // 换行开关不影响并排结构
      expect(content.classList.contains('gm-split-diff')).toBe(true);
      expect(content.querySelectorAll('.gm-split-row')).toHaveLength(2);
    });

    it('分隔条支持键盘调整列表高度，Home 复位', () => {
      const { container } = createPanel();
      const split = container.children[1] as HTMLElement;
      const list = getListContainer(container);
      const resizer = split.children[1] as HTMLElement;

      expect(parseFloat(list.style.flexBasis)).toBe(34);
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(parseFloat(list.style.flexBasis)).toBeGreaterThan(34);

      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      expect(parseFloat(list.style.flexBasis)).toBe(34);
    });

    it('长段未变更行折叠为展开入口，点击后按需展开', () => {
      const { container } = createPanel();
      const lines: DiffLine[] = [{ type: 'add', content: 'start', newLine: 1 }];
      for (let i = 0; i < 20; i += 1) {
        lines.push({ type: 'context', content: `ctx ${i}`, oldLine: i + 1, newLine: i + 2 });
      }
      lines.push({ type: 'add', content: 'end', newLine: 22 });
      setState(s => {
        s.diffs = [{ path: 'src/long.ts', additions: 2, deletions: 0, lines }];
      });

      (getListContainer(container).querySelector('[data-path="src/long.ts"]') as HTMLElement).click();
      const content = getPreviewContainer(container).children[1] as HTMLElement;
      const gap = content.querySelector('.gm-diff-gap') as HTMLElement;
      expect(gap).not.toBeNull();
      expect(gap.textContent).toContain('14');

      const stage = content.querySelector('.gm-split-stage') as HTMLElement;
      expect(stage).not.toBeNull();
      const before = stage.children.length;
      gap.click();
      expect(content.querySelector('.gm-diff-gap')).toBeNull();
      expect(stage.children.length).toBe(before - 1 + 14);
    });

    it('文件列表支持 ↑/↓/Home/End 键盘选择并同步预览', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      // 显式切到树状（目录行在首项），覆盖键盘在树中的上下移动
      (getTitle(container).querySelector('[data-view="tree"]') as HTMLElement).click();
      const list = getListContainer(container);
      const preview = () => getPreviewContainer(container).querySelector('.gm-file-diff-preview-path')?.getAttribute('title') ?? '';
      const selected = (path: string) =>
        list.querySelector(`[data-path="${path}"]`)?.getAttribute('aria-selected');
      const press = (key: string) => list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

      press('ArrowDown');
      expect(preview()).toContain('src/app.ts');
      expect(selected('src/app.ts')).toBe('true');

      press('ArrowDown');
      expect(preview()).toContain('src/util.new.ts');
      expect(selected('src/app.ts')).toBe('false');

      press('Home');
      expect(preview()).toContain('src/app.ts');

      press('End');
      expect(preview()).toContain('src/util.new.ts');
    });

    it('diffs 再次变化时预览应该重置回空态', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();
      expect(getPreviewContainer(container).querySelector('.gm-file-diff-preview-path')?.getAttribute('title')).toBe('src/app.ts');

      // diffs 引用变化触发订阅，预览重置
      setState(s => {
        s.diffs = [sampleDiffs[1]];
      });
      expect(getPreviewContainer(container).textContent).toContain('选择文件查看差异');
      expect(getTitleCount(container)).toBe('1');
    });
  });

  describe('dispose', () => {
    it('dispose 后应该不再响应 diffs 变化', () => {
      const { container, dispose } = createPanel();
      setState(s => {
        s.diffs = [sampleDiffs[0]];
      });
      expect(getTitleCount(container)).toBe('1');

      dispose();
      setState(s => {
        s.diffs = [sampleDiffs[1]];
      });

      // 订阅已取消：DOM 保持 dispose 前的内容
      expect(getTitleCount(container)).toBe('1');
      expect(getListContainer(container).querySelector('[data-path="src/app.ts"]')).toBeTruthy();
      expect(getListContainer(container).querySelector('[data-path="src/util.new.ts"]')).toBeNull();
    });

    it('dispose 后应解除状态订阅，避免监听器泄漏', () => {
      const listeners = getListenerSet();
      const base = listeners.size;

      const { dispose } = createPanel();
      expect(listeners.size).toBe(base + 1);

      dispose();
      expect(listeners.size).toBe(base);
    });
  });

  describe('渲染结构清理', () => {
    it('渲染面板时应先清空容器再插入标题、分割区与待命态', () => {
      const { container } = createPanel();

      // 清空后再插入：只应有标题、分割区、待命态三个节点，不应残留占位文本节点
      expect(container.childNodes.length).toBe(3);
      expect(container.firstChild).toBe(getTitle(container));
      expect(container.children[2].classList.contains('gm-file-diff-standby')).toBe(true);
    });

    it('点击文件后预览区只应保留标题与差异内容两个节点', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();

      const preview = getPreviewContainer(container);
      expect(preview.childNodes.length).toBe(2);
      expect(preview.firstChild).toBe(preview.children[0]);
      expect(preview.querySelector('.gm-file-diff-preview-path')?.getAttribute('title')).toBe('src/app.ts');
      expect(preview.querySelector('.gm-file-diff-preview-path .gm-file-path-name')?.textContent).toBe('app.ts');
      expect(preview.querySelector('.gm-file-diff-preview-path .gm-file-path-dir')?.textContent).toBe('src');
      // 增删统计只在预览标题栏展示，文件行不重复显示
      expect(preview.querySelector('.gm-file-diff-preview-title .gm-file-diff-additions')?.textContent).toBe('+3');
      expect(preview.querySelector('.gm-file-diff-preview-title .gm-file-diff-deletions')?.textContent).toBe('-1');
    });

    it('文件列表重绘时应先清空旧条目再插入新条目', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      // 显式切到树状，覆盖默认视图无关的用例前提
      (getTitle(container).querySelector('[data-view="tree"]') as HTMLElement).click();

      const list = getListContainer(container);
      // 树状视图下列表只有一个树容器，文件行在树里
      expect(list.childNodes.length).toBe(1);
      expect(list.querySelectorAll('[data-path]').length).toBe(2);
      expect(list.firstChild).toBe(list.children[0]);
    });
  });

  describe('状态标记与颜色', () => {
    it('不同状态标记的文件应渲染对应标记字符与颜色', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = statusDiffs;
      });
      // 切到扁平视图，保持与 fixture 相同的顺序（树状会按文件名排序）
      (getTitle(container).querySelector('[data-view="flat"]') as HTMLElement).click();

      const items = getListContainer(container).querySelectorAll('[data-path]');
      expect(items.length).toBe(statusDiffs.length);

      items.forEach((item, index) => {
        const statusSpan = (item as HTMLElement).querySelector('.gm-file-diff-status') as HTMLElement;
        const [label, cls] = expectedStatus[index];
        expect(statusSpan.textContent).toBe(label);
        expectThemedClass(statusSpan, cls);
      });
    });
  });

  describe('差异行颜色', () => {
    it('上下文行、新增行、删除行应分别渲染各自的前景色', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();
      selectDiffOption(getPreviewContainer(container), 'layout-unified');

      const diffContent = (getPreviewContainer(container).children[1] as HTMLElement);
      const [contextLine, addLine, deleteLine] = Array.from(diffContent.children) as HTMLElement[];

      expectThemedClass(contextLine, 'gm-diff-line-context');
      expectThemedClass(addLine, 'gm-diff-line-add');
      expectThemedClass(deleteLine, 'gm-diff-line-delete');
    });
  });

  describe('鼠标悬停交互', () => {
    it('鼠标移入文件条目应高亮，移入列表空白处不应抛错', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      // 显式切到树状，覆盖默认视图无关的用例前提
      (getTitle(container).querySelector('[data-view="tree"]') as HTMLElement).click();

      const list = getListContainer(container);
      const item = list.querySelector('[data-path="src/app.ts"]') as HTMLElement;
      const { errors, restore } = captureListenerErrors();

      try {
        dispatchMouse(item, 'mouseenter');
        expect(item.classList.contains('gm-file-diff-item-hover')).toBe(true);

        // 目标没有 data-path：原实现应直接跳过，既不抛错也不改样式
        dispatchMouse(list, 'mouseenter');
        expect(errors).toHaveLength(0);
        expect(item.classList.contains('gm-file-diff-item-hover')).toBe(true);
      } finally {
        restore();
      }
    });

    it('鼠标移出选中与未选中条目应分别渲染选中色与透明', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      const list = getListContainer(container);
      const selected = list.querySelector('[data-path="src/app.ts"]') as HTMLElement;
      const other = list.querySelector('[data-path="src/util.new.ts"]') as HTMLElement;
      const { errors, restore } = captureListenerErrors();

      try {
        // 未选中条目：悬停高亮后移出应恢复
        dispatchMouse(other, 'mouseenter');
        expect(other.classList.contains('gm-file-diff-item-hover')).toBe(true);
        dispatchMouse(other, 'mouseleave');
        expect(other.classList.contains('gm-file-diff-item-hover')).toBe(false);
        expect(other.classList.contains('gm-file-diff-item-selected')).toBe(false);

        // 选中条目：移出后保持选中态
        selected.click();
        dispatchMouse(selected, 'mouseenter');
        expect(selected.classList.contains('gm-file-diff-item-hover')).toBe(true);
        dispatchMouse(selected, 'mouseleave');
        expect(selected.classList.contains('gm-file-diff-item-selected')).toBe(true);

        // 列表空白处：目标没有 data-path，不应抛错
        dispatchMouse(list, 'mouseleave');
        expect(errors).toHaveLength(0);
      } finally {
        restore();
      }
    });
  });

  describe('点击交互', () => {
    it('点击条目应高亮选中项并把其他条目设为透明', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      const list = getListContainer(container);
      const first = list.querySelector('[data-path="src/app.ts"]') as HTMLElement;
      const second = list.querySelector('[data-path="src/util.new.ts"]') as HTMLElement;
      const { errors, restore } = captureListenerErrors();

      try {
        first.click();

        expect(errors).toHaveLength(0);
        expect(first.classList.contains('gm-file-diff-item-selected')).toBe(true);
        expect(second.classList.contains('gm-file-diff-item-selected')).toBe(false);
      } finally {
        restore();
      }
    });

    it('点击列表空白处应保持当前预览与高亮不变', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      const list = getListContainer(container);
      const first = list.querySelector('[data-path="src/app.ts"]') as HTMLElement;
      first.click();

      const { errors, restore } = captureListenerErrors();
      try {
        // 目标没有 data-path：findPathFromEvent 应返回 null 并跳过整个分支
        list.click();

        expect(errors).toHaveLength(0);
        expect(getPreviewContainer(container).querySelector('.gm-file-diff-preview-path')?.getAttribute('title')).toBe('src/app.ts');
        expect(first.classList.contains('gm-file-diff-item-selected')).toBe(true);
      } finally {
        restore();
      }
    });
  });

  describe('右键菜单', () => {
    it('右键文件条目应阻止默认行为并弹出文件菜单', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      const item = getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement;
      const { errors, restore } = captureListenerErrors();

      try {
        const event = dispatchContextMenu(item);

        expect(errors).toHaveLength(0);
        expect(event.defaultPrevented).toBe(true);
        expect(document.getElementById('git-file-context-menu')).toBeTruthy();
      } finally {
        restore();
      }
    });

    it('右键内联预览内容区同样弹出当前文件菜单', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      const first = getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement;
      first.click();
      const preview = getPreviewContainer(container);
      const target = preview.querySelector('.gm-file-diff-content') ?? preview;
      const { errors, restore } = captureListenerErrors();
      try {
        const event = dispatchContextMenu(target as HTMLElement);
        expect(errors).toHaveLength(0);
        expect(event.defaultPrevented).toBe(true);
        expect(document.getElementById('git-file-context-menu')).toBeTruthy();
      } finally {
        restore();
      }
    });

    it('右键找不到对应差异记录的路径时不应弹出菜单', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      // DOM 中残留了已被移出 diffs 的条目
      const list = getListContainer(container);
      const ghost = document.createElement('div');
      ghost.setAttribute('data-path', 'ghost/removed.ts');
      list.appendChild(ghost);

      const { errors, restore } = captureListenerErrors();
      try {
        const event = dispatchContextMenu(ghost);

        expect(errors).toHaveLength(0);
        // 路径非空仍会阻止默认行为
        expect(event.defaultPrevented).toBe(true);
        expect(document.getElementById('git-file-context-menu')).toBeNull();
      } finally {
        restore();
      }
    });

    it('右键列表空白处不应阻止默认行为也不弹菜单', () => {
      const { container } = createPanel();

      const list = getListContainer(container);
      const { errors, restore } = captureListenerErrors();
      try {
        const event = dispatchContextMenu(list);

        expect(errors).toHaveLength(0);
        expect(event.defaultPrevented).toBe(false);
        expect(document.getElementById('git-file-context-menu')).toBeNull();
      } finally {
        restore();
      }
    });
  });

  describe('树状 / 列表视图', () => {
    it('默认树状视图按目录分组，点击目录可折叠与展开', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getTitle(container).querySelector('[data-view="tree"]') as HTMLElement).click();

      const list = getListContainer(container);
      const dir = list.querySelector('.gm-file-tree-dir') as HTMLElement;
      expect(dir).toBeTruthy();
      expect(dir.textContent).toContain('src');
      expect(list.querySelectorAll('[data-path]').length).toBe(2);

      dir.click();
      expect(list.querySelectorAll('[data-path]').length).toBe(0);
      expect((list.querySelector('.gm-file-tree-dir') as HTMLElement).getAttribute('aria-expanded')).toBe('false');

      (list.querySelector('.gm-file-tree-dir') as HTMLElement).click();
      expect(list.querySelectorAll('[data-path]').length).toBe(2);
    });

    it('切换列表视图后显示完整路径，并记住本次会话的选择', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });

      const flatButton = getTitle(container).querySelector('[data-view="flat"]') as HTMLElement;
      flatButton.click();
      expect(flatButton.getAttribute('aria-pressed')).toBe('true');

      const first = getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement;
      expect(first.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
      expect(first.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
      expect(first.getAttribute('title')).toBe('src/app.ts');
      expect(getListContainer(container).querySelector('.gm-file-tree')).toBeNull();
    });

    it('列表/树状视图模式在内联预览与大窗口间共享同步', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getTitle(container).querySelector('[data-view="flat"]') as HTMLElement).click();
      expect(getState().diffViewMode).toBe('flat');

      (getTitle(container).querySelector('[data-action="expand-window"]') as HTMLElement).click();
      const overlay = document.getElementById('git-file-diff-window')!;
      expect(overlay.querySelector('[data-view="flat"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(overlay.querySelector('.gm-file-tree')).toBeNull();
      const overlayRow = overlay.querySelector('[data-path="src/app.ts"]') as HTMLElement;
      expect(overlayRow.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
      expect(overlayRow.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
      expect(overlayRow.getAttribute('title')).toBe('src/app.ts');

      (overlay.querySelector('[data-view="tree"]') as HTMLElement).click();
      expect(getState().diffViewMode).toBe('tree');
      expect(getTitle(container).querySelector('[data-view="tree"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(getListContainer(container).querySelector('.gm-file-tree')).not.toBeNull();
      (overlay.querySelector('[data-action="close"]') as HTMLElement).click();
    });

    it('显示选项（换行/忽略空白）在内联预览与大窗口间共享同步', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();
      const preview = getPreviewContainer(container);

      // 内联先关闭换行，大窗口打开后应继承全局状态
      selectDiffOption(preview, 'wrap');
      (getTitle(container).querySelector('[data-action="expand-window"]') as HTMLElement).click();
      const overlay = document.getElementById('git-file-diff-window')!;
      const content = overlay.querySelector('[data-role="content"]') as HTMLElement;
      expect(content.classList.contains('gm-wrap-lines')).toBe(false);
      expect(diffOptionChecked(overlay, 'wrap')).toBe(false);

      // 大窗口切回换行并开启忽略空白，内联预览同步更新
      selectDiffOption(overlay, 'wrap');
      selectDiffOption(overlay, 'ignore');
      expect(getState().diffWrapLines).toBe(true);
      expect(getState().diffIgnoreWhitespace).toBe(true);
      expect(preview.children[1].classList.contains('gm-wrap-lines')).toBe(true);
      expect(diffOptionChecked(preview, 'ignore')).toBe(true);

      (overlay.querySelector('[data-action="close"]') as HTMLElement).click();
      expect(document.getElementById('git-file-diff-window')).toBeNull();
    });

    it('标题栏放大按钮打开大窗口，关闭按钮移除覆盖层', () => {
      const { container } = createPanel();
      setState(s => {
        s.diffs = sampleDiffs;
      });
      (getTitle(container).querySelector('[data-view="tree"]') as HTMLElement).click();

      (getTitle(container).querySelector('[data-action="expand-window"]') as HTMLElement).click();

      const overlay = document.getElementById('git-file-diff-window');
      expect(overlay).toBeTruthy();
      expect(overlay!.textContent).toContain('变更文件');
      // 大窗口默认树状，且有筛选与视图切换
      expect(overlay!.querySelector('.gm-file-tree-dir')).toBeTruthy();
      expect(overlay!.querySelector('[data-role="filter"]')).toBeTruthy();

      (overlay!.querySelector('[data-action="close"]') as HTMLElement).click();
      expect(document.getElementById('git-file-diff-window')).toBeNull();
    });
  });
});


describe('file-diff 自动扁平、完整上下文与查找/符号', () => {
  beforeEach(() => {
    setState(s => Object.assign(s, createInitialState()));
  });

  afterEach(() => {
    for (const dispose of disposers) dispose();
    disposers = [];
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function mountWith(service: ServiceClient) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const panel = createFileDiffPanel(container, service, '/repo');
    disposers.push(panel.dispose);
    return container;
  }

  const commit = {
    hash: 'abc1234567890',
    shortHash: 'abc1234',
    parents: ['parent111'],
    message: 'change',
    authorName: 'Dev',
    authorEmail: 'dev@example.com',
    date: '2026-01-01',
  };

  it('少量文件默认自动扁平展示，不渲染目录行', () => {
    const container = mountWith(createServiceMock());
    setState(s => {
      s.diffs = sampleDiffs;
    });
    expect(getListContainer(container).querySelector('.gm-file-tree')).toBeNull();
    expect(getListContainer(container).querySelectorAll('[data-path]')).toHaveLength(2);
    expect(
      getTitle(container).querySelector('[data-view="flat"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    const autoFlatRow = getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement;
    expect(autoFlatRow.querySelector('.gm-file-path-name')?.textContent).toBe('app.ts');
    expect(autoFlatRow.querySelector('.gm-file-path-dir')?.textContent).toBe('src');
    expect(autoFlatRow.getAttribute('title')).toBe('src/app.ts');
  });

  it('开启完整文件后懒加载完整上下文差异并按完整行重绘，关闭后清理缓存', async () => {
    const fullLines: DiffLine[] = [{ type: 'add', content: 'full-start', newLine: 1 }];
    for (let i = 0; i < 20; i += 1) {
      fullLines.push({ type: 'context', content: `full-context-${i}`, oldLine: i + 1, newLine: i + 2 });
    }
    fullLines.push({ type: 'add', content: 'full-end', newLine: 22 });
    const getFileDiff = vi.fn().mockResolvedValue({
      path: 'src/app.ts',
      additions: 2,
      deletions: 0,
      lines: fullLines,
    });
    const service = { getFileDiff } as unknown as ServiceClient;
    const container = mountWith(service);
    const shortDiffs: FileDiff[] = [{
      path: 'src/app.ts',
      additions: 2,
      deletions: 0,
      lines: [
        { type: 'add', content: 'changed-top', newLine: 1 },
        ...Array.from({ length: 20 }, (_, index) => ({
          type: 'context' as const,
          content: `short-context-${index}`,
          oldLine: index + 1,
          newLine: index + 2,
        })),
        { type: 'add', content: 'changed-bottom', newLine: 22 },
      ],
    }];
    setState(s => {
      s.selectedCommit = commit;
      s.diffs = shortDiffs;
    });
    (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();
    const preview = getPreviewContainer(container);
    expect(preview.querySelector('.gm-diff-gap')).not.toBeNull();

    selectDiffOption(preview, 'full-context');
    await vi.waitFor(() => {
      expect(getFileDiff).toHaveBeenCalledWith(
        '/repo', 'src/app.ts', 'parent111', 'abc1234567890', undefined, false, true,
      );
    });
    await vi.waitFor(() => {
      expect(preview.textContent).toContain('full-context-19');
      expect(preview.querySelector('.gm-diff-gap')).toBeNull();
      expect(preview.querySelectorAll('.gm-split-row')).toHaveLength(22);
    });
    expect(diffOptionChecked(preview, 'full-context')).toBe(true);

    getFileDiff.mockClear();
    selectDiffOption(preview, 'full-context');
    await vi.waitFor(() => {
      expect(preview.querySelector('.gm-diff-gap')).not.toBeNull();
    });
    // 关闭后不再请求完整文件
    expect(getFileDiff).not.toHaveBeenCalled();
  });

  it('完整文件加载失败时保留原差异并提示错误', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const toastSpy = vi.spyOn(host, 'toast').mockResolvedValue(undefined as never);
    const service = {
      getFileDiff: vi.fn().mockRejectedValue(new Error('boom')),
    } as unknown as ServiceClient;
    const container = mountWith(service);
    setState(s => {
      s.selectedCommit = commit;
      s.diffs = sampleDiffs;
    });
    (getListContainer(container).querySelector('[data-path="src/app.ts"]') as HTMLElement).click();
    const preview = getPreviewContainer(container);
    selectDiffOption(preview, 'full-context');

    await vi.waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });
    // 回退展示原始差异内容
    expect(preview.textContent).toContain('const b = 2;');
    expect(errorSpy).toHaveBeenCalled();
  });

  it('内联预览工具栏提供查找与符号按钮，Ctrl/Cmd+F 打开查找条且 Esc 关闭恢复节点', () => {
    const container = mountWith(createServiceMock());
    setState(s => {
      s.diffs = [
        {
          path: 'src/main.ts',
          additions: 2,
          deletions: 0,
          lines: [
            { type: 'add', content: 'export function main() {', newLine: 1 },
            { type: 'add', content: 'export function helper() {', newLine: 2 },
          ],
        },
      ];
    });
    (getListContainer(container).querySelector('[data-path="src/main.ts"]') as HTMLElement).click();
    const preview = getPreviewContainer(container);
    const searchButton = preview.querySelector('[data-action="search-diff"]') as HTMLButtonElement;
    const symbolButton = preview.querySelector('[data-action="symbol-jump"]') as HTMLButtonElement;
    expect(searchButton).not.toBeNull();
    expect(symbolButton).not.toBeNull();
    // 默认未打开查找时预览区仍只有标题与内容两个节点
    expect(preview.children).toHaveLength(2);

    const content = preview.querySelector('.gm-file-diff-content') as HTMLElement;
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    const ctrlF = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    content.dispatchEvent(ctrlF);
    document.removeEventListener('keydown', outer);
    expect(ctrlF.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    const bar = preview.querySelector('.gm-diff-search-bar') as HTMLElement;
    expect(bar.hidden).toBe(false);
    expect(preview.children).toHaveLength(3);

    const input = bar.querySelector('[data-role="search-input"]') as HTMLInputElement;
    input.value = 'function';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(bar.querySelector('[data-role="search-count"]')?.textContent).toBe('1/2');
    expect(preview.querySelectorAll('mark.gm-diff-search-hit').length).toBeGreaterThan(0);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(bar.hidden).toBe(true);
    expect(preview.children).toHaveLength(2);
    expect(preview.querySelectorAll('mark.gm-diff-search-hit')).toHaveLength(0);

    symbolButton.click();
    const menu = document.getElementById('git-dropdown-menu')!;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('.gm-dropdown-item'));
    expect(items.map(item => item.textContent)).toEqual([
      expect.stringContaining('main'),
      expect.stringContaining('helper'),
    ]);
    items[1]!.click();
    expect(preview.querySelector('[data-new-line="2"]')?.classList.contains('gm-diff-symbol-target')).toBe(true);
  });

  it('↑/↓ 跳文件内多处更改，← 1/3 files → 负责文件级切换（IDEA 模型）', () => {
    const container = mountWith(createServiceMock());
    const multiHunkDiff: FileDiff = {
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
    setState(s => {
      s.diffs = [
        multiHunkDiff,
        { path: 'src/empty.ts', additions: 0, deletions: 0, lines: [] },
        { path: 'src/other.ts', additions: 1, deletions: 0, lines: [{ type: 'add', content: 'other', newLine: 1 }] },
      ];
    });
    (getListContainer(container).querySelector('[data-path="src/multi.ts"]') as HTMLElement).click();
    const preview = getPreviewContainer(container);
    const changeNav = preview.querySelector('.gm-diff-change-nav') as HTMLElement;
    const fileNav = preview.querySelector('.gm-diff-file-nav') as HTMLElement;
    expect(changeNav).not.toBeNull();
    expect(fileNav).not.toBeNull();
    expect(changeNav.hidden).toBe(false);
    expect(fileNav.hidden).toBe(false);
    const changePrev = changeNav.querySelector('[data-action="prev-change"]') as HTMLButtonElement;
    const changeNext = changeNav.querySelector('[data-action="next-change"]') as HTMLButtonElement;
    expect(changePrev.textContent).toBe('');
    expect(changeNext.textContent).toBe('');
    expect(changePrev.querySelector('svg')).toBeTruthy();
    expect(changeNext.querySelector('svg')).toBeTruthy();
    expect(changeNav.querySelector('[data-role="change-count"]')).toBeNull();
    const fileCount = () => fileNav.querySelector('[data-role="file-count"]')?.textContent ?? '';
    const pathText = () => preview.querySelector('.gm-file-diff-preview-path')?.getAttribute('title') ?? '';
    expect(pathText()).toContain('src/multi.ts');
    expect(fileCount()).toContain('1/3');
    const content = preview.querySelector('.gm-file-diff-content') as HTMLElement;
    const scrollSpies = Array.from(content.querySelectorAll<HTMLElement>('[data-diff-change-start]')).map((anchor) => {
      const cell = anchor.firstElementChild as HTMLElement;
      const spy = vi.fn();
      cell.scrollIntoView = spy;
      return spy;
    });

    changeNext.click();
    expect(scrollSpies[0]).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);
    expect(pathText()).toContain('src/multi.ts');
    expect(fileCount()).toContain('1/3');

    const nextEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true });
    window.dispatchEvent(nextEvent);
    expect(nextEvent.defaultPrevented).toBe(true);
    expect(scrollSpies[1]).toHaveBeenCalledTimes(1);
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="1"].gm-diff-change-current')).toHaveLength(1);
    expect(pathText()).toContain('src/multi.ts');
    expect(fileCount()).toContain('1/3');

    window.dispatchEvent(new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: -1 }, cancelable: true }));
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(1);

    // 文件级 ←/→：切到无逐行内容的文件时更改按钮隐藏，位置计数仍更新
    (fileNav.querySelector('[data-action="next-file"]') as HTMLButtonElement).click();
    expect(pathText()).toContain('src/empty.ts');
    expect(fileCount()).toContain('2/3');
    expect(changeNav.hidden).toBe(true);

    (fileNav.querySelector('[data-action="next-file"]') as HTMLButtonElement).click();
    expect(pathText()).toContain('src/other.ts');
    expect(fileCount()).toContain('3/3');
    expect(preview.querySelector('.gm-diff-change-nav')).toBe(changeNav);
    expect(changeNav.hidden).toBe(false);

    (fileNav.querySelector('[data-action="next-file"]') as HTMLButtonElement).click();
    expect(pathText()).toContain('src/multi.ts');
    expect(fileCount()).toContain('1/3');
    expect(changeNav.hidden).toBe(false);
    expect(preview.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);
  });

  it('到文件最后一处继续 ↓ 切到下一个有更改的文件第一处，第一处继续 ↑ 回到上一个有更改文件最后一处', () => {
    const container = mountWith(createServiceMock());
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
    setState(s => {
      s.diffs = [
        twoBlocks('src/a.ts'),
        { path: 'src/empty.ts', additions: 0, deletions: 0, lines: [] },
        twoBlocks('src/c.ts'),
      ];
    });
    (getListContainer(container).querySelector('[data-path="src/a.ts"]') as HTMLElement).click();
    const preview = getPreviewContainer(container);
    const pathText = () => preview.querySelector('.gm-file-diff-preview-path')?.getAttribute('title') ?? '';
    const currentChange = () => preview.querySelector('.gm-diff-change-current')?.getAttribute('data-diff-change') ?? null;
    const fileCount = () => preview.querySelector('.gm-diff-file-nav [data-role="file-count"]')?.textContent ?? '';
    const nextChange = () => (preview.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    const prevChange = () => (preview.querySelector('[data-action="prev-change"]') as HTMLButtonElement).click();
    expect(pathText()).toContain('src/a.ts');
    expect(fileCount()).toContain('1/3');

    nextChange();
    expect(currentChange()).toBe('0');
    nextChange();
    expect(currentChange()).toBe('1');

    // 最后一处继续向下：跳过无逐行更改的 empty.ts，切到 c.ts 第一处，文件仍为当前设置
    nextChange();
    expect(pathText()).toContain('src/c.ts');
    expect(currentChange()).toBe('0');
    expect(fileCount()).toContain('3/3');

    // 第一处继续向上：回到上一个有更改文件 a.ts 的最后一处
    prevChange();
    expect(pathText()).toContain('src/a.ts');
    expect(currentChange()).toBe('1');
    expect(fileCount()).toContain('1/3');

    // F7 / Shift+F7 事件走同一条跨文件路径
    window.dispatchEvent(new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true }));
    expect(pathText()).toContain('src/c.ts');
    expect(currentChange()).toBe('0');
    const prevEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: -1 }, cancelable: true });
    window.dispatchEvent(prevEvent);
    expect(prevEvent.defaultPrevented).toBe(true);
    expect(pathText()).toContain('src/a.ts');
    expect(currentChange()).toBe('1');
  });

  it('放大窗口接收 loadFullContext 并在完整文件开启时懒加载当前提交文件', async () => {
    const fullLines: DiffLine[] = Array.from({ length: 15 }, (_, index) => ({
      type: 'context' as const,
      content: `window-line-${index}`,
      oldLine: index + 1,
      newLine: index + 1,
    }));
    const getFileDiff = vi.fn().mockResolvedValue({
      path: 'src/app.ts',
      additions: 1,
      deletions: 1,
      lines: fullLines,
    });
    const service = { getFileDiff } as unknown as ServiceClient;
    const container = mountWith(service);
    setState(s => {
      s.selectedCommit = commit;
      s.diffFullContext = true;
      s.diffs = sampleDiffs;
    });
    (getTitle(container).querySelector('[data-action="expand-window"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(getFileDiff).toHaveBeenCalledWith(
        '/repo', 'src/app.ts', 'parent111', 'abc1234567890', undefined, false, true,
      );
    });
    const overlay = document.getElementById('git-file-diff-window')!;
    await vi.waitFor(() => {
      expect(overlay.querySelector('[data-role="content"]')?.textContent).toContain('window-line-14');
    });
    (overlay.querySelector('[data-action="close"]') as HTMLElement).click();
  });
});
