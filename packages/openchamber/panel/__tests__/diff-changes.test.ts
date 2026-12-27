/**
 * 文件内更改块（hunk）导航测试
 * 覆盖：变更块计算、统一/并排渲染标记、步进器循环跳转、计数、重绘保持选中与空态。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderDiffLines } from '../components/diff-lines';
import {
  computeDiffChanges,
  indexDiffChanges,
  createDiffChangeNav,
  type DiffChangeNavHandle,
} from '../components/diff-changes';
import type { DiffLine } from '../state';
import { setLocale } from '../i18n';

/** 三段变更：开头附近一次多行修改、中间单行新增、末尾删除 */
const lines: DiffLine[] = [
  { type: 'context', content: 'ctx-0', oldLine: 1, newLine: 1 },
  { type: 'delete', content: 'old-1', oldLine: 2 },
  { type: 'add', content: 'new-1', newLine: 2 },
  { type: 'add', content: 'new-2', newLine: 3 },
  { type: 'context', content: 'ctx-3', oldLine: 3, newLine: 4 },
  { type: 'context', content: 'ctx-4', oldLine: 4, newLine: 5 },
  { type: 'add', content: 'new-6', newLine: 6 },
  { type: 'context', content: 'ctx-6', oldLine: 5, newLine: 7 },
  { type: 'delete', content: 'old-7', oldLine: 6 },
];

/** 仅上下文、没有变更块 */
const contextOnly: DiffLine[] = [
  { type: 'context', content: 'same-1', oldLine: 1, newLine: 1 },
  { type: 'context', content: 'same-2', oldLine: 2, newLine: 2 },
];

/** 创建挂载到文档的差异内容容器与导航控件 */
function mountNav(layout: 'unified' | 'split', source: DiffLine[] = lines): {
  content: HTMLElement;
  nav: DiffChangeNavHandle;
} {
  const content = document.createElement('div');
  document.body.appendChild(content);
  renderDiffLines(content, source, { layout, collapseContext: false });
  const nav = createDiffChangeNav({ getContent: () => content });
  document.body.appendChild(nav.element);
  nav.refresh();
  return { content, nav };
}

describe('diff-changes 变更块计算与渲染标记', () => {
  beforeEach(() => {
    setLocale('en');
    document.body.innerHTML = '';
  });

  it('连续的新增/删除行合并为一个变更块，上下文行分隔多个块', () => {
    expect(computeDiffChanges(lines)).toEqual([
      { start: 1, end: 4 },
      { start: 6, end: 7 },
      { start: 8, end: 9 },
    ]);
    expect(computeDiffChanges(contextOnly)).toEqual([]);
    expect(computeDiffChanges([])).toEqual([]);
  });

  it('变更行映射到所属变更块，仅首行标记 start', () => {
    const markers = indexDiffChanges(lines);
    expect(markers.get(lines[0]!)).toBeUndefined();
    expect(markers.get(lines[1]!)).toEqual({ index: 0, start: true });
    expect(markers.get(lines[2]!)).toEqual({ index: 0, start: false });
    expect(markers.get(lines[3]!)).toEqual({ index: 0, start: false });
    expect(markers.get(lines[4]!)).toBeUndefined();
    expect(markers.get(lines[6]!)).toEqual({ index: 1, start: true });
    expect(markers.get(lines[8]!)).toEqual({ index: 2, start: true });
  });

  it('统一视图为每个变更行写入所属块，首行带滚动锚点', () => {
    const content = document.createElement('div');
    renderDiffLines(content, lines, { layout: 'unified', collapseContext: false });

    const anchors = Array.from(content.querySelectorAll<HTMLElement>('[data-diff-change-start]'));
    expect(anchors).toHaveLength(3);
    expect(anchors.map(el => el.getAttribute('data-diff-change'))).toEqual(['0', '1', '2']);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="0"]')).toHaveLength(3);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="1"]')).toHaveLength(1);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="2"]')).toHaveLength(1);
    // 上下文行不参与变更块标记
    expect(content.querySelectorAll('.gm-diff-line-context[data-diff-change]')).toHaveLength(0);
  });

  it('并排视图同样写入标记，删除/新增配对行归入同一变更块', () => {
    const content = document.createElement('div');
    renderDiffLines(content, lines, { layout: 'split', collapseContext: false });

    const anchors = Array.from(content.querySelectorAll<HTMLElement>('[data-diff-change-start]'));
    expect(anchors).toHaveLength(3);
    expect(anchors.map(el => el.getAttribute('data-diff-change'))).toEqual(['0', '1', '2']);
    // 第一块：删除 old-1 配对新增 new-1 为一行，另一行为新增 new-2
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="0"]')).toHaveLength(2);
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="1"]')).toHaveLength(1);
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="2"]')).toHaveLength(1);
    expect(content.querySelectorAll('.gm-split-row-context[data-diff-change]')).toHaveLength(0);
  });
});

describe('diff-changes 文件内导航按钮', () => {
  beforeEach(() => {
    setLocale('en');
    document.body.innerHTML = '';
  });

  it('↑/↓ 在文件内逐处移动，首尾返回边界结果交由调用方跨文件', () => {
    const { content, nav } = mountNav('unified');
    const anchors = Array.from(content.querySelectorAll<HTMLElement>('[data-diff-change-start]'));
    const scrollSpies = anchors.map((anchor) => {
      const spy = vi.fn();
      anchor.scrollIntoView = spy;
      return spy;
    });

    const prev = nav.element.querySelector<HTMLButtonElement>('[data-action="prev-change"]')!;
    const next = nav.element.querySelector<HTMLButtonElement>('[data-action="next-change"]')!;
    expect(nav.element.hidden).toBe(false);
    expect(nav.element.getAttribute('role')).toBe('group');
    expect(nav.element.getAttribute('aria-label')).toBe('Change navigation');
    expect(prev.getAttribute('aria-label')).toBe('Previous change');
    expect(next.getAttribute('aria-label')).toBe('Next change');
    expect(prev.title).toBe('Previous change (Shift+F7)');
    expect(next.title).toBe('Next change (F7)');
    expect(prev.textContent).toBe('');
    expect(next.textContent).toBe('');
    expect(prev.querySelector('svg')).toBeTruthy();
    expect(next.querySelector('svg')).toBeTruthy();
    expect(prev.classList.contains('gm-file-diff-wrap')).toBe(true);
    expect(next.classList.contains('gm-file-diff-wrap')).toBe(true);
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);
    // 更改按钮不再携带计数：位置计数属于文件级 ← 1/2 files → 控件
    expect(nav.element.querySelector('[data-role="change-count"]')).toBeNull();

    next.click();
    expect(scrollSpies[0]).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="0"].gm-diff-change-current')).toHaveLength(3);
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(3);

    nav.navigate(1);
    expect(scrollSpies[1]).toHaveBeenCalledTimes(1);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="1"].gm-diff-change-current')).toHaveLength(1);
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(1);

    prev.click();
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="0"].gm-diff-change-current')).toHaveLength(3);

    // 已在第一处继续向前：报告 before-start，保持第一处高亮且不滚动
    expect(nav.navigate(-1)).toBe('before-start');
    expect(scrollSpies[0]).toHaveBeenCalledTimes(2);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="0"].gm-diff-change-current')).toHaveLength(3);

    expect(nav.navigate(1)).toBe('moved');
    expect(nav.navigate(1)).toBe('moved');
    expect(scrollSpies[2]).toHaveBeenCalledTimes(1);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="2"].gm-diff-change-current')).toHaveLength(1);

    // 已在最后一处继续向后：报告 after-end，保持最后一处高亮且不滚动
    expect(nav.navigate(1)).toBe('after-end');
    expect(scrollSpies[0]).toHaveBeenCalledTimes(2);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="2"].gm-diff-change-current')).toHaveLength(1);

    expect(nav.navigate(-1)).toBe('moved');
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="1"].gm-diff-change-current')).toHaveLength(1);
    nav.dispose();
  });

  it('并排行 display: contents 时滚动首个单元格，高亮加在行上', () => {
    const { content, nav } = mountNav('split');
    const anchors = Array.from(content.querySelectorAll<HTMLElement>('[data-diff-change-start]'));
    const cellScrolls = anchors.map((anchor) => {
      const cell = anchor.firstElementChild as HTMLElement;
      const spy = vi.fn();
      cell.scrollIntoView = spy;
      return spy;
    });

    expect(nav.navigate(1)).toBe('moved');
    expect(cellScrolls[0]).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
    expect(anchors[0]!.classList.contains('gm-diff-change-current')).toBe(true);
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(2);
    nav.dispose();
  });

  it('手动滚动不改变当前选中项；布局重绘后保持选中并重新高亮，重置后清空', () => {
    const { content, nav } = mountNav('unified');
    content.dispatchEvent(new Event('scroll'));
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);

    expect(nav.navigate(1)).toBe('moved');
    content.dispatchEvent(new Event('scroll'));
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="0"].gm-diff-change-current')).toHaveLength(3);

    // 重绘（切换布局/查找高亮）后按新 DOM 重新定位同一变更块
    renderDiffLines(content, lines, { layout: 'split', collapseContext: false });
    nav.refresh();
    expect(content.querySelectorAll('.gm-split-row[data-diff-change="0"].gm-diff-change-current')).toHaveLength(2);

    // 重置（切换文件）清除当前项与高亮
    nav.refresh(true);
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);
  });

  it('重绘后变更块数量减少时丢弃越界的当前项', () => {
    const { content, nav } = mountNav('unified');
    nav.navigate(-1);
    expect(content.querySelectorAll('.gm-diff-line[data-diff-change="2"].gm-diff-change-current')).toHaveLength(1);

    // 仅保留第一块（上下文 + 删除 + 新增 + 新增）
    renderDiffLines(content, lines.slice(0, 4), { layout: 'unified', collapseContext: false });
    nav.refresh();
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);
    nav.dispose();
  });

  it('没有变更块时隐藏步进器，导航返回 none 且按钮禁用', () => {
    const { nav } = mountNav('unified', contextOnly);
    expect(nav.element.hidden).toBe(true);
    expect(nav.element.querySelector('[data-role="change-count"]')).toBeNull();
    expect(nav.element.querySelector<HTMLButtonElement>('[data-action="prev-change"]')?.disabled).toBe(true);
    expect(nav.element.querySelector<HTMLButtonElement>('[data-action="next-change"]')?.disabled).toBe(true);
    expect(nav.navigate(1)).toBe('none');
    expect(nav.navigate(-1)).toBe('none');
    nav.dispose();
  });

  it('dispose 后移除监听与节点，导航不再生效', () => {
    const { content, nav } = mountNav('unified');
    expect(nav.navigate(1)).toBe('moved');
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(3);
    expect(nav.element.isConnected).toBe(true);

    nav.dispose();
    expect(nav.element.isConnected).toBe(false);
    expect(nav.navigate(1)).toBe('none');
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);
  });

  it('传入 onStep 时按钮点击交给调用方的跨文件逻辑，组件自身不移动', () => {
    const content = document.createElement('div');
    document.body.appendChild(content);
    renderDiffLines(content, lines, { layout: 'unified', collapseContext: false });
    const onStep = vi.fn();
    const nav = createDiffChangeNav({ getContent: () => content, onStep });
    document.body.appendChild(nav.element);
    nav.refresh();
    (nav.element.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    (nav.element.querySelector('[data-action="prev-change"]') as HTMLButtonElement).click();
    expect(onStep.mock.calls).toEqual([[1], [-1]]);
    expect(content.querySelectorAll('.gm-diff-change-current')).toHaveLength(0);
    nav.dispose();
  });
});
