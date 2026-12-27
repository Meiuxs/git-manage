/**
 * 差异内查找单元测试：匹配计算、按行索引与查找条控制器交互。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  computeDiffMatches,
  indexMatchesByLine,
  createDiffSearchController,
} from '../components/diff-search';
import type { DiffLine } from '../state';
import { setLocale } from '../i18n';

const lines: DiffLine[] = [
  { type: 'context', content: 'const foo = 1;', oldLine: 1, newLine: 1 },
  { type: 'delete', content: 'const oldFoo = 2;', oldLine: 2 },
  { type: 'add', content: 'const newFoo = foo + 1;', newLine: 2 },
];

beforeEach(() => {
  setLocale('en');
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('computeDiffMatches', () => {
  it('默认忽略大小写，返回每行全部命中区间', () => {
    const result = computeDiffMatches(lines, { query: 'foo', caseSensitive: false, regex: false });
    expect(result.invalid).toBe(false);
    expect(result.matches).toEqual([
      { lineIndex: 0, start: 6, end: 9 },
      { lineIndex: 1, start: 9, end: 12 },
      { lineIndex: 2, start: 9, end: 12 },
      { lineIndex: 2, start: 15, end: 18 },
    ]);
  });

  it('大小写敏感时只匹配完全一致文本，特殊字符按字面量处理', () => {
    const sensitive = computeDiffMatches(lines, { query: 'Foo', caseSensitive: true, regex: false });
    expect(sensitive.matches).toEqual([
      { lineIndex: 1, start: 9, end: 12 },
      { lineIndex: 2, start: 9, end: 12 },
    ]);
    const literal = computeDiffMatches(
      [{ type: 'add', content: 'a.b(a+b)', newLine: 1 }],
      { query: '(a+b)', caseSensitive: false, regex: false },
    );
    expect(literal.matches).toEqual([{ lineIndex: 0, start: 3, end: 8 }]);
  });

  it('正则模式下按表达式匹配，非法正则返回 invalid 且不抛错', () => {
    const valid = computeDiffMatches(lines, { query: 'old\\w+', caseSensitive: false, regex: true });
    expect(valid.invalid).toBe(false);
    expect(valid.matches).toEqual([{ lineIndex: 1, start: 6, end: 12 }]);

    const invalid = computeDiffMatches(lines, { query: '(', caseSensitive: false, regex: true });
    expect(invalid).toEqual({ matches: [], invalid: true });
  });

  it('空查询无命中；零长度正则会推进匹配位置而不会死循环', () => {
    expect(computeDiffMatches(lines, { query: '', caseSensitive: false, regex: false }))
      .toEqual({ matches: [], invalid: false });

    const zeroLength = computeDiffMatches(
      [{ type: 'add', content: 'abc', newLine: 1 }],
      { query: '^', caseSensitive: false, regex: true },
    );
    expect(zeroLength.invalid).toBe(false);
    // ^ 在每条内容开头匹配一次后因零长度被跳过
    expect(zeroLength.matches).toEqual([]);
  });

  it('命中数超过上限时截断，避免超长文件/宽泛正则拖慢界面', () => {
    const long: DiffLine[] = [{ type: 'add', content: 'a'.repeat(3000), newLine: 1 }];
    const result = computeDiffMatches(long, { query: 'a', caseSensitive: false, regex: false });
    expect(result.matches).toHaveLength(2000);
    expect(result.matches[1999]).toEqual({ lineIndex: 0, start: 1999, end: 2000 });
  });
});

describe('indexMatchesByLine', () => {
  it('按行对象归并命中并携带全局下标', () => {
    const matches = computeDiffMatches(lines, { query: 'foo', caseSensitive: false, regex: false }).matches;
    const indexed = indexMatchesByLine(lines, matches);
    expect(indexed.get(lines[0])).toEqual([{ start: 6, end: 9, index: 0 }]);
    expect(indexed.get(lines[2])).toEqual([
      { start: 9, end: 12, index: 2 },
      { start: 15, end: 18, index: 3 },
    ]);
    expect(indexed.get(lines[1])).toHaveLength(1);
  });
});

describe('createDiffSearchController', () => {
  function setup(initialLines: DiffLine[] = lines) {
    const host = document.createElement('div');
    const content = document.createElement('div');
    const before = document.createElement('button');
    host.appendChild(before);
    host.appendChild(content);
    document.body.appendChild(host);
    let currentLines = initialLines;
    const rerender = vi.fn(() => {
      content.innerHTML = '';
      for (const line of currentLines) {
        for (const _match of computeDiffMatches([line], controller.state()).matches) {
          const mark = document.createElement('mark');
          mark.setAttribute('data-diff-match-index', '0');
          content.appendChild(mark);
        }
      }
    });
    const controller = createDiffSearchController({
      getLines: () => currentLines,
      getContent: () => content,
      rerender,
    });
    host.appendChild(controller.element);
    return {
      host,
      content,
      before,
      rerender,
      controller,
      setLines: (next: DiffLine[]) => { currentLines = next; },
    };
  }

  it('初始隐藏，打开后显示并聚焦输入框，关闭恢复隐藏与焦点', () => {
    const { controller, before } = setup();
    before.focus();
    expect(controller.element.hidden).toBe(true);
    expect(controller.isOpen()).toBe(false);
    expect(controller.renderOptions()).toBeNull();

    controller.open();
    expect(controller.isOpen()).toBe(true);
    expect(controller.element.hidden).toBe(false);
    const input = controller.element.querySelector('[data-role="search-input"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    controller.close();
    expect(controller.isOpen()).toBe(false);
    expect(controller.element.hidden).toBe(true);
    expect(document.activeElement).toBe(before);
  });

  it('输入查询后显示计数并暴露渲染选项；导航按钮循环切换当前命中', () => {
    const { controller } = setup();
    controller.open();
    const input = controller.element.querySelector('[data-role="search-input"]') as HTMLInputElement;
    const count = controller.element.querySelector('[data-role="search-count"]') as HTMLElement;
    const prev = controller.element.querySelector('[data-role="search-prev"]') as HTMLButtonElement;
    const next = controller.element.querySelector('[data-role="search-next"]') as HTMLButtonElement;

    input.value = 'foo';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(count.textContent).toBe('1/4');
    expect(controller.state().activeIndex).toBe(0);
    expect(controller.renderOptions()).toEqual({
      query: 'foo',
      caseSensitive: false,
      regex: false,
      activeIndex: 0,
    });

    next.click();
    expect(controller.state().activeIndex).toBe(1);
    expect(count.textContent).toBe('2/4');
    prev.click();
    expect(controller.state().activeIndex).toBe(0);
    prev.click();
    expect(controller.state().activeIndex).toBe(3);
    expect(count.textContent).toBe('4/4');
  });

  it('输入框 Enter 下一个、Shift+Enter 上一个，并阻止事件冒泡', () => {
    const { controller } = setup();
    controller.open();
    const input = controller.element.querySelector('[data-role="search-input"]') as HTMLInputElement;
    input.value = 'foo';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const parentKeydown = vi.fn();
    document.addEventListener('keydown', parentKeydown);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(parentKeydown).not.toHaveBeenCalled();
    expect(controller.state().activeIndex).toBe(1);

    const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(shiftEnter);
    expect(controller.state().activeIndex).toBe(0);
    document.removeEventListener('keydown', parentKeydown);
  });

  it('大小写与正则开关更新 aria-pressed 并重算命中，非法正则标记输入框', () => {
    const { controller } = setup();
    controller.open();
    const input = controller.element.querySelector('[data-role="search-input"]') as HTMLInputElement;
    const caseBtn = controller.element.querySelector('[data-role="search-case"]') as HTMLButtonElement;
    const regexBtn = controller.element.querySelector('[data-role="search-regex"]') as HTMLButtonElement;
    const count = controller.element.querySelector('[data-role="search-count"]') as HTMLElement;

    input.value = 'Foo';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(count.textContent).toBe('1/4');

    caseBtn.click();
    expect(caseBtn.getAttribute('aria-pressed')).toBe('true');
    expect(controller.state().caseSensitive).toBe(true);
    expect(count.textContent).toBe('1/2');

    regexBtn.click();
    expect(regexBtn.getAttribute('aria-pressed')).toBe('true');
    expect(controller.state().regex).toBe(true);

    input.value = '(';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(count.textContent).toBe('0/0');
    expect(input.classList.contains('gm-diff-search-input--invalid')).toBe(true);
  });

  it('Esc 只关闭查找条并阻止冒泡；无命中时上下按钮禁用', () => {
    const { controller } = setup();
    controller.open();
    const input = controller.element.querySelector('[data-role="search-input"]') as HTMLInputElement;
    const prev = controller.element.querySelector('[data-role="search-prev"]') as HTMLButtonElement;
    const next = controller.element.querySelector('[data-role="search-next"]') as HTMLButtonElement;

    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    input.value = 'not-found';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    expect(controller.isOpen()).toBe(false);
    expect(controller.element.hidden).toBe(true);
    document.removeEventListener('keydown', outer);

    controller.open();
    const regexBtn = controller.element.querySelector('[data-role="search-regex"]') as HTMLButtonElement;
    regexBtn.focus();
    const escOnButton = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    regexBtn.dispatchEvent(escOnButton);
    expect(escOnButton.defaultPrevented).toBe(true);
    expect(controller.isOpen()).toBe(false);
  });

  it('refresh 在重绘后同步当前命中高亮并可滚动到命中', () => {
    const { controller, content } = setup();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    controller.open();
    const input = controller.element.querySelector('[data-role="search-input"]') as HTMLInputElement;
    input.value = 'foo';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    content.innerHTML = '';
    const first = document.createElement('mark');
    first.setAttribute('data-diff-match-index', '0');
    const second = document.createElement('mark');
    second.setAttribute('data-diff-match-index', '1');
    second.className = 'gm-diff-search-hit';
    content.append(first, second);

    scrollIntoView.mockClear();
    controller.refresh(true);
    expect(first.classList.contains('gm-diff-search-hit-active')).toBe(true);
    expect(second.classList.contains('gm-diff-search-hit-active')).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });

    controller.refresh(false);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('dispose 后移除元素且不再响应刷新', () => {
    const { controller, content } = setup();
    controller.open();
    controller.dispose();
    expect(controller.element.isConnected).toBe(false);
    const mark = document.createElement('mark');
    mark.setAttribute('data-diff-match-index', '0');
    content.appendChild(mark);
    expect(() => controller.refresh(true)).not.toThrow();
    expect(mark.classList.contains('gm-diff-search-hit-active')).toBe(false);
  });
});
