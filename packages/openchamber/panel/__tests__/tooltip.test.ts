/**
 * 共享 tooltip 原语测试
 * 覆盖：hover 延迟显示、focus 立即显示、原生 title 临时移除与恢复、
 * aria-describedby 关联、data-tooltip 来源、Escape 隐藏与引用计数清理。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GM_TOOLTIP_ID, hideTooltip, initGlobalTooltips } from '../components/tooltip';

describe('tooltip', () => {
  let dispose: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    dispose?.();
    dispose = null;
    hideTooltip();
    vi.useRealTimers();
  });

  function tooltipEl(): HTMLElement {
    return document.getElementById(GM_TOOLTIP_ID) as HTMLElement;
  }

  it('hover 延迟显示 tooltip，临时移除 title 并设置 aria-describedby，离开后恢复', () => {
    const anchor = document.createElement('button');
    anchor.type = 'button';
    anchor.title = '隐藏 Git 分支';
    document.body.appendChild(anchor);
    dispose = initGlobalTooltips();

    anchor.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    // 延迟期间不显示
    expect(tooltipEl()).toBeNull();
    vi.advanceTimersByTime(400);

    const tip = tooltipEl();
    expect(tip).toBeTruthy();
    expect(tip.getAttribute('role')).toBe('tooltip');
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('隐藏 Git 分支');
    // 原生 title 临时移除，避免双重提示；aria-describedby 指向 tooltip
    expect(anchor.hasAttribute('title')).toBe(false);
    expect(anchor.getAttribute('aria-describedby')).toBe(GM_TOOLTIP_ID);

    anchor.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    expect(tip.hidden).toBe(true);
    expect(anchor.getAttribute('title')).toBe('隐藏 Git 分支');
    expect(anchor.hasAttribute('aria-describedby')).toBe(false);
  });

  it('键盘 focus 立即显示，blur 恢复；data-tooltip 优先于 title 且不破坏 title', () => {
    const anchor = document.createElement('button');
    anchor.type = 'button';
    anchor.title = '旧 title';
    anchor.dataset.tooltip = '数据提示';
    document.body.appendChild(anchor);
    dispose = initGlobalTooltips();

    anchor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const tip = tooltipEl();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('数据提示');
    // data-tooltip 模式无需移除原生 title
    expect(anchor.getAttribute('title')).toBe('旧 title');

    anchor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(tip.hidden).toBe(true);
    expect(anchor.hasAttribute('aria-describedby')).toBe(false);
  });

  it('Escape、pointerdown 与滚动会隐藏 tooltip', () => {
    const anchor = document.createElement('button');
    anchor.title = '提示';
    document.body.appendChild(anchor);
    dispose = initGlobalTooltips();

    anchor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tooltipEl().hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(tooltipEl().hidden).toBe(true);

    anchor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tooltipEl().hidden).toBe(false);
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(tooltipEl().hidden).toBe(true);

    anchor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tooltipEl().hidden).toBe(false);
    window.dispatchEvent(new Event('scroll'));
    expect(tooltipEl().hidden).toBe(true);
  });

  it('保留元素原有 aria-describedby 并在隐藏后还原', () => {
    const anchor = document.createElement('button');
    anchor.title = '提示';
    anchor.setAttribute('aria-describedby', 'other-help');
    document.body.appendChild(anchor);
    dispose = initGlobalTooltips();

    anchor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(anchor.getAttribute('aria-describedby')).toBe(`other-help ${GM_TOOLTIP_ID}`);
    anchor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(anchor.getAttribute('aria-describedby')).toBe('other-help');
  });

  it('释放后不再响应且重复销毁安全', () => {
    const anchor = document.createElement('button');
    anchor.title = '提示';
    document.body.appendChild(anchor);
    const off = initGlobalTooltips();
    off();
    off();
    anchor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tooltipEl()).toBeNull();
  });
});
