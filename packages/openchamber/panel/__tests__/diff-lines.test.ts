/**
 * 差异行渲染测试
 * 覆盖并排（side-by-side）行配对、行号归属、折叠展开与行内差异高亮。
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  buildSplitRows,
  renderDiffLines,
  syncSplitScroll,
  type SplitDiffRow,
} from '../components/diff-lines';
import type { DiffLine } from '../state';

/** 取并排行中的某一侧单元格 */
function cell(row: Element, side: 'num-left' | 'content-left' | 'num-right' | 'content-right') {
  return row.querySelector(`.gm-split-${side}`) as HTMLElement;
}

/** 渲染到临时容器并返回容器 */
function render(lines: DiffLine[], layout: 'split' | 'unified' = 'split'): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  renderDiffLines(target, lines, { layout });
  return target;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('buildSplitRows', () => {
  it('应按顺序把删除行与新增行配对，上下文行两侧共用', () => {
    const lines: DiffLine[] = [
      { type: 'context', content: 'ctx', oldLine: 1, newLine: 1 },
      { type: 'delete', content: 'old a', oldLine: 2 },
      { type: 'delete', content: 'old b', oldLine: 3 },
      { type: 'add', content: 'new a', newLine: 2 },
      { type: 'add', content: 'new b', newLine: 3 },
      { type: 'context', content: 'tail', oldLine: 4, newLine: 4 },
    ];

    const rows = buildSplitRows(lines);

    expect(rows.map(row => row.kind)).toEqual(['context', 'change', 'change', 'context']);
    expect(rows[0]!.left).toBe(rows[0]!.right);
    expect((rows[1] as SplitDiffRow).left?.content).toBe('old a');
    expect((rows[1] as SplitDiffRow).right?.content).toBe('new a');
    expect((rows[2] as SplitDiffRow).left?.content).toBe('old b');
    expect((rows[2] as SplitDiffRow).right?.content).toBe('new b');
  });

  it('删除行多于新增行时，多出的行只占左侧并留空右侧', () => {
    const rows = buildSplitRows([
      { type: 'delete', content: 'old a', oldLine: 1 },
      { type: 'delete', content: 'old b', oldLine: 2 },
      { type: 'add', content: 'new a', newLine: 1 },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]!.left?.content).toBe('old a');
    expect(rows[0]!.right?.content).toBe('new a');
    expect(rows[1]!.left?.content).toBe('old b');
    expect(rows[1]!.right).toBeUndefined();
  });

  it('新增行多于删除行时，多出的行只占右侧并留空左侧', () => {
    const rows = buildSplitRows([
      { type: 'delete', content: 'old a', oldLine: 1 },
      { type: 'add', content: 'new a', newLine: 1 },
      { type: 'add', content: 'new b', newLine: 2 },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]!.left?.content).toBe('old a');
    expect(rows[0]!.right?.content).toBe('new a');
    expect(rows[1]!.left).toBeUndefined();
    expect(rows[1]!.right?.content).toBe('new b');
  });
});

describe('renderDiffLines（并排）', () => {
  it('应渲染四列网格行：左行号/左内容/右行号/右内容', () => {
    const target = render([
      { type: 'context', content: 'ctx', oldLine: 1, newLine: 1 },
      { type: 'delete', content: 'old', oldLine: 2 },
      { type: 'add', content: 'new', newLine: 2 },
    ]);

    const stage = target.querySelector('.gm-split-stage');
    expect(stage).not.toBeNull();
    const rows = Array.from(target.querySelectorAll('.gm-split-row')) as HTMLElement[];
    expect(rows).toHaveLength(2);

    const context = rows[0]!;
    expect(cell(context, 'num-left').textContent).toBe('1');
    expect(cell(context, 'num-right').textContent).toBe('1');
    expect(cell(context, 'content-left').textContent).toContain('ctx');
    expect(cell(context, 'content-right').textContent).toContain('ctx');

    const change = rows[1]!;
    expect(cell(change, 'num-left').textContent).toBe('2');
    expect(cell(change, 'num-right').textContent).toBe('2');
    expect(cell(change, 'content-left').textContent).toContain('-');
    expect(cell(change, 'content-left').textContent).toContain('old');
    expect(cell(change, 'content-right').textContent).toContain('+');
    expect(cell(change, 'content-right').textContent).toContain('new');
    expect(cell(change, 'content-left').classList.contains('gm-split-cell-delete')).toBe(true);
    expect(cell(change, 'content-right').classList.contains('gm-split-cell-add')).toBe(true);
  });

  it('单侧缺失时应对应单元格渲染为空占位', () => {
    const target = render([
      { type: 'delete', content: 'old a', oldLine: 1 },
      { type: 'delete', content: 'old b', oldLine: 2 },
      { type: 'add', content: 'new a', newLine: 1 },
    ]);

    const rows = Array.from(target.querySelectorAll('.gm-split-row')) as HTMLElement[];
    expect(rows).toHaveLength(2);
    const row = rows[1]!;
    expect(cell(row, 'content-left').classList.contains('gm-split-cell-delete')).toBe(true);
    expect(cell(row, 'content-right').classList.contains('gm-split-cell-empty')).toBe(true);
    expect(cell(row, 'num-right').textContent).toBe('');
  });

  it('应渲染原始/修改后的表头', () => {
    const target = render([{ type: 'context', content: 'ctx', oldLine: 1, newLine: 1 }]);
    const head = target.querySelector('.gm-split-head') as HTMLElement;
    expect(head).toBeTruthy();
    expect(head.textContent).toContain('原始');
    expect(head.textContent).toContain('修改后');
  });

  it('纯新增文件只渲染修改后单侧并铺满宽度，不展示空的原始栏', () => {
    const target = render([
      { type: 'add', content: '# Notes', newLine: 1 },
      { type: 'add', content: 'hello', newLine: 2 },
    ]);

    expect(target.classList.contains('gm-split-diff-single')).toBe(true);
    expect(target.querySelector('.gm-split-head')?.textContent).toBe('修改后');
    expect(target.querySelector('.gm-split-head-left')).toBeNull();
    expect(target.querySelector('.gm-split-num-left')).toBeNull();
    expect(target.querySelector('.gm-split-content-left')).toBeNull();

    const rows = Array.from(target.querySelectorAll('.gm-split-row')) as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(cell(rows[0]!, 'num-right').textContent).toBe('1');
    expect(cell(rows[0]!, 'content-right').classList.contains('gm-split-cell-add')).toBe(true);
    expect(cell(rows[0]!, 'content-right').textContent).toContain('# Notes');
    expect(cell(rows[1]!, 'num-right').textContent).toBe('2');
  });

  it('只有新增而无删除时（含上下文行）同样合并为单侧', () => {
    const target = render([
      { type: 'context', content: 'before', oldLine: 1, newLine: 1 },
      { type: 'add', content: 'inserted', newLine: 2 },
      { type: 'context', content: 'after', oldLine: 2, newLine: 3 },
    ]);

    expect(target.classList.contains('gm-split-diff-single')).toBe(true);
    expect(target.querySelectorAll('.gm-split-row')).toHaveLength(3);
    expect(target.querySelector('.gm-split-content-left')).toBeNull();
    const rows = Array.from(target.querySelectorAll('.gm-split-row')) as HTMLElement[];
    expect(cell(rows[2]!, 'num-right').textContent).toBe('3');
  });

  it('纯删除只渲染原始单侧，不展示空的修改后栏', () => {
    const target = render([{ type: 'delete', content: 'removed', oldLine: 4 }]);

    expect(target.classList.contains('gm-split-diff-single')).toBe(true);
    expect(target.querySelector('.gm-split-head')?.textContent).toBe('原始');
    expect(target.querySelector('.gm-split-content-right')).toBeNull();
    const row = target.querySelector('.gm-split-row') as HTMLElement;
    expect(cell(row, 'num-left').textContent).toBe('4');
    expect(cell(row, 'content-left').classList.contains('gm-split-cell-delete')).toBe(true);
    expect(cell(row, 'content-left').textContent).toContain('removed');
  });

  it('长段未变更行折叠为跨两列的展开入口，展开后补回中间行', () => {
    const lines: DiffLine[] = [{ type: 'add', content: 'start', newLine: 1 }];
    for (let i = 0; i < 20; i += 1) {
      lines.push({ type: 'context', content: `ctx ${i}`, oldLine: i + 1, newLine: i + 2 });
    }
    lines.push({ type: 'add', content: 'end', newLine: 22 });

    const target = render(lines);
    const gap = target.querySelector('.gm-split-gap-row .gm-diff-gap') as HTMLElement;
    expect(gap).not.toBeNull();
    expect(gap.textContent).toContain('14');

    const before = target.querySelectorAll('.gm-split-row').length;
    gap.click();
    const after = target.querySelectorAll('.gm-split-row').length;
    expect(after).toBe(before + 14);
    expect(target.querySelector('.gm-split-gap-row')).toBeNull();
  });

  it('行内差异按码点比较，不拆分 emoji 代理对', () => {
    const target = render([
      { type: 'delete', content: 'a😀b', oldLine: 1 },
      { type: 'add', content: 'a😃b', newLine: 1 },
    ]);

    expect(target.querySelector('.gm-split-word-delete')?.textContent).toBe('😀');
    expect(target.querySelector('.gm-split-word-add')?.textContent).toBe('😃');
  });

  it('配对的增删行应只高亮行内差异片段', () => {
    const target = render([
      { type: 'delete', content: 'const value = 1;', oldLine: 1 },
      { type: 'add', content: 'const value = 2;', newLine: 1 },
    ]);

    const wordDelete = target.querySelector('.gm-split-word-delete');
    const wordAdd = target.querySelector('.gm-split-word-add');
    expect(wordDelete?.textContent).toBe('1');
    expect(wordAdd?.textContent).toBe('2');
  });
});

describe('renderDiffLines（统一视图）', () => {
  it('默认仍渲染现有的统一差异行结构', () => {
    const target = render([
      { type: 'context', content: 'ctx', oldLine: 1, newLine: 1 },
      { type: 'add', content: 'new', newLine: 2 },
    ], 'unified');

    const lines = Array.from(target.querySelectorAll('.gm-diff-line')) as HTMLElement[];
    expect(lines).toHaveLength(2);
    expect(lines[1]!.children[2]!.textContent).toBe('+');
    expect(target.querySelector('.gm-split-diff')).toBeNull();
  });
});

describe('并排列宽', () => {
  it('并排视图写入最长行显示列数，供不折行时横向滚动撑开列宽', () => {
    const target = render([
      { type: 'delete', content: 'short', oldLine: 1 },
      { type: 'add', content: 'a much longer new line', newLine: 1 },
    ]);

    expect(target.classList.contains('gm-split-diff')).toBe(true);
    expect(target.style.getPropertyValue('--gm-split-longest-line')).toBe('22ch');
    // 不再写入已废弃的左右列宽变量
    expect(target.style.getPropertyValue('--gm-split-col-left')).toBe('');
    expect(target.style.getPropertyValue('--gm-split-col-right')).toBe('');
  });

  it('最长行宽度按等宽列估算：中文/emoji 占两列，制表符按 8 列制表位', () => {
    const target = render([
      { type: 'add', content: '中文😀', newLine: 1 },
      { type: 'add', content: 'a\tb', newLine: 2 },
    ]);

    // '中文😀' = 2 + 2 + 2 = 6 列；'a\tb' 的制表符补到第 8 列后加 b = 9 列
    expect(target.style.getPropertyValue('--gm-split-longest-line')).toBe('9ch');
  });

  it('单侧并排同样写入最长行显示列数', () => {
    const target = render([{ type: 'add', content: 'x'.repeat(120), newLine: 1 }]);

    expect(target.classList.contains('gm-split-diff-single')).toBe(true);
    expect(target.style.getPropertyValue('--gm-split-longest-line')).toBe('120ch');
  });

  it('一侧超长行不会让另一侧在 DOM 中缺失', () => {
    const target = render([
      { type: 'delete', content: 'old', oldLine: 1 },
      { type: 'add', content: 'x'.repeat(500), newLine: 1 },
    ]);

    const row = target.querySelector('.gm-split-row') as HTMLElement;
    expect(cell(row, 'content-left').textContent).toContain('old');
    expect(cell(row, 'content-right').textContent).toContain('xxxx');
    expect(target.querySelectorAll('.gm-split-head-side')).toHaveLength(2);
  });

  it('并排代码内容包在可横向平移的内层容器中，不改变两栏等分网格', () => {
    const target = render([
      { type: 'delete', content: 'old content', oldLine: 1 },
      { type: 'add', content: 'new content', newLine: 1 },
    ]);

    const inner = target.querySelector('.gm-split-content-right .gm-split-code-inner');
    expect(inner?.textContent).toBe('new content');
    expect(target.style.getPropertyValue('--gm-split-scroll-x')).toBe('');
  });

  it('滚动并排容器时把横向偏移写入 CSS 变量', () => {
    const target = render([{ type: 'add', content: 'x'.repeat(120), newLine: 1 }]);
    target.scrollLeft = 96;
    target.dispatchEvent(new Event('scroll'));

    expect(target.style.getPropertyValue('--gm-split-scroll-x')).toBe('96px');
  });

  it('syncSplitScroll 在没有横向偏移时写入 0px', () => {
    const target = document.createElement('div');
    syncSplitScroll(target);
    expect(target.style.getPropertyValue('--gm-split-scroll-x')).toBe('0px');
  });

  it('统一视图与重新渲染时清除并排最长行变量', () => {
    const target = render([{ type: 'add', content: 'x'.repeat(80), newLine: 1 }]);
    expect(target.style.getPropertyValue('--gm-split-longest-line')).toBe('80ch');

    renderDiffLines(target, [{ type: 'add', content: 'short', newLine: 1 }], { layout: 'unified' });
    expect(target.style.getPropertyValue('--gm-split-longest-line')).toBe('');

    const unified = render([{ type: 'add', content: 'x'.repeat(80), newLine: 1 }], 'unified');
    expect(unified.style.getPropertyValue('--gm-split-longest-line')).toBe('');
  });
});

describe('完整上下文与查找高亮', () => {
  it('默认折叠长段未变更上下文，collapseContext=false 全部展开且不渲染折叠入口', () => {
    const lines: DiffLine[] = [];
    for (let i = 1; i <= 30; i += 1) {
      lines.push({ type: 'context', content: `line ${i}`, oldLine: i, newLine: i });
    }
    lines.push({ type: 'add', content: 'const added = true;', newLine: 31 });

    const collapsed = render(lines, 'unified');
    expect(collapsed.querySelector('.gm-diff-gap')).not.toBeNull();

    const expanded = document.createElement('div');
    renderDiffLines(expanded, lines, { layout: 'unified', collapseContext: false });
    expect(expanded.querySelector('.gm-diff-gap')).toBeNull();
    expect(expanded.querySelectorAll('.gm-diff-line')).toHaveLength(31);

    const expandedSplit = document.createElement('div');
    renderDiffLines(expandedSplit, lines, { layout: 'split', collapseContext: false });
    expect(expandedSplit.querySelector('.gm-diff-gap')).toBeNull();
    expect(expandedSplit.querySelectorAll('.gm-split-row')).toHaveLength(31);
  });

  it('完整上下文仍受 4000 行单次渲染上限保护并追加截断提示', () => {
    const lines: DiffLine[] = Array.from({ length: 4100 }, (_, index) => ({
      type: 'context',
      content: `line ${index}`,
      oldLine: index + 1,
      newLine: index + 1,
    }));
    const target = document.createElement('div');
    renderDiffLines(target, lines, { layout: 'unified', collapseContext: false });
    expect(target.querySelectorAll('.gm-diff-line')).toHaveLength(4000);
    expect(target.querySelector('.gm-diff-gap')).not.toBeNull();
  });

  it('统一视图按搜索命中包裹 mark 并标记当前命中', () => {
    const target = document.createElement('div');
    renderDiffLines(target, [
      { type: 'context', content: 'const foo = 1;', oldLine: 1, newLine: 1 },
      { type: 'add', content: 'const foo = foo + 1;', newLine: 2 },
    ], {
      layout: 'unified',
      search: { query: 'foo', caseSensitive: false, regex: false, activeIndex: 1 },
    });
    const marks = Array.from(target.querySelectorAll<HTMLElement>('mark.gm-diff-search-hit'));
    expect(marks).toHaveLength(3);
    expect(marks.map(mark => mark.getAttribute('data-diff-match-index'))).toEqual(['0', '1', '2']);
    expect(marks[1]!.classList.contains('gm-diff-search-hit-active')).toBe(true);
    expect(marks[0]!.classList.contains('gm-diff-search-hit-active')).toBe(false);
    expect(marks[0]!.textContent).toBe('foo');
  });

  it('并排视图两侧与单侧行都渲染命中标记，并写出行号定位属性', () => {
    const target = document.createElement('div');
    renderDiffLines(target, [
      { type: 'delete', content: 'const oldFoo = 1;', oldLine: 7 },
      { type: 'add', content: 'const newFoo = 2;', newLine: 7 },
    ], {
      layout: 'split',
      search: { query: 'Foo', caseSensitive: true, regex: false, activeIndex: 0 },
    });
    const marks = Array.from(target.querySelectorAll<HTMLElement>('mark.gm-diff-search-hit'));
    expect(marks).toHaveLength(2);
    expect(marks[0]!.classList.contains('gm-diff-search-hit-active')).toBe(true);
    expect(marks[1]!.classList.contains('gm-diff-search-hit-active')).toBe(false);
    const left = target.querySelector('[data-old-line="7"]') as HTMLElement;
    const right = target.querySelector('[data-new-line="7"]') as HTMLElement;
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
  });
});
