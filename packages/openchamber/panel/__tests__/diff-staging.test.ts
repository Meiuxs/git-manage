/**
 * 逐行 / 按块暂存 gutter 测试
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderDiffLines } from '../components/diff-lines';
import type { DiffLine } from '../state';

const LINES: DiffLine[] = [
  { type: 'context', content: 'a', oldLine: 1, newLine: 1, hunkIndex: 0 },
  { type: 'delete', content: 'b', oldLine: 2, hunkIndex: 0 },
  { type: 'add', content: 'B', newLine: 2, hunkIndex: 0 },
  { type: 'context', content: 'c', oldLine: 3, newLine: 3, hunkIndex: 0 },
  { type: 'delete', content: 'd', oldLine: 4, hunkIndex: 1 },
  { type: 'add', content: 'D', newLine: 4, hunkIndex: 1 },
];

function render(layout: 'split' | 'unified', mode: 'stage' | 'unstage') {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const onLine = vi.fn();
  const onHunk = vi.fn();
  renderDiffLines(target, LINES, { layout, stage: { mode, onLine, onHunk } });
  return { target, onLine, onHunk };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('差异 gutter 逐行/按块暂存', () => {
  it('统一视图按 hunk 渲染块级按钮、按变更行渲染行级按钮', () => {
    const { target, onLine, onHunk } = render('unified', 'stage');
    expect(target.classList.contains('gm-diff-staging')).toBe(true);
    const hunkButtons = target.querySelectorAll<HTMLButtonElement>('.gm-diff-hunk-stage-btn');
    expect(hunkButtons).toHaveLength(2);
    expect(hunkButtons[0]!.dataset.action).toBe('stage-hunk');
    hunkButtons[1]!.click();
    expect(onHunk).toHaveBeenCalledWith(1);

    const lineButtons = target.querySelectorAll<HTMLButtonElement>('.gm-diff-stage-gutter .gm-diff-stage-btn');
    expect(lineButtons).toHaveLength(4);
    expect(lineButtons[0]!.dataset.lineIndex).toBe('1');
    lineButtons[0]!.click();
    expect(onLine).toHaveBeenCalledWith(1);
    // 上下文行不生成行级按钮
    expect(target.querySelectorAll('.gm-diff-line-context .gm-diff-stage-btn')).toHaveLength(0);
  });

  it('并排视图在左右 gutter 分别提供行级按钮，取消暂存用 unstage 动作', () => {
    const { target, onLine, onHunk } = render('split', 'unstage');
    const lineButtons = target.querySelectorAll<HTMLButtonElement>('.gm-split-gutter .gm-diff-stage-btn');
    expect(lineButtons).toHaveLength(4);
    expect(lineButtons[0]!.dataset.action).toBe('unstage-line');
    expect(Array.from(lineButtons).map(btn => btn.dataset.lineIndex)).toEqual(['1', '2', '4', '5']);
    lineButtons[2]!.click();
    expect(onLine).toHaveBeenCalledWith(4);
    const hunkButtons = target.querySelectorAll<HTMLButtonElement>('.gm-diff-hunk-stage-btn');
    expect(hunkButtons).toHaveLength(2);
    hunkButtons[0]!.click();
    expect(onHunk).toHaveBeenCalledWith(0);
  });

  it('不传 stage 选项时保持原 DOM，不额外渲染按钮', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    renderDiffLines(target, LINES, { layout: 'unified' });
    expect(target.querySelector('.gm-diff-stage-btn')).toBeNull();
    expect(target.classList.contains('gm-diff-staging')).toBe(false);
  });
});
