/**
 * 可拖动分隔条通用绑定测试
 * 覆盖指针拖动、键盘调整、复位、aria 同步与 dispose 清理。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { bindResizer } from '../components/resizer';

afterEach(() => {
  document.body.innerHTML = '';
  document.body.className = '';
});

/** 创建分隔条并绑定 */
function setup(overrides: Partial<Parameters<typeof bindResizer>[1]> = {}) {
  const element = document.createElement('div');
  element.setAttribute('role', 'separator');
  element.tabIndex = 0;
  document.body.appendChild(element);

  let value = 50;
  const onStart = vi.fn();
  const onDrag = vi.fn((delta: number) => { value += delta; });
  const onReset = vi.fn(() => { value = 50; });
  const handle = bindResizer(element, {
    axis: 'x',
    activeClass: 'gm-resizing-h',
    min: 0,
    max: 100,
    getValue: () => value,
    keyStep: 10,
    onStart,
    onDrag,
    onReset,
    ...overrides,
  });
  return { element, handle, onStart, onDrag, onReset, getValue: () => value };
}

describe('bindResizer', () => {
  it('指针拖动按位移回调，维护拖动类并在释放后清理', () => {
    const { element, handle, onStart, onDrag } = setup();

    element.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 100, bubbles: true }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(document.body.classList.contains('gm-resizing-h')).toBe(true);

    element.dispatchEvent(new MouseEvent('pointermove', { clientX: 140, bubbles: true }));
    expect(onDrag).toHaveBeenLastCalledWith(40);

    element.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    expect(document.body.classList.contains('gm-resizing-h')).toBe(false);

    // 释放后继续移动不应再触发拖动
    onDrag.mockClear();
    element.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, bubbles: true }));
    expect(onDrag).not.toHaveBeenCalled();

    handle.dispose();
  });

  it('键盘 ←/→ 按步长回调，Home 复位，并同步 aria-valuenow/min/max', () => {
    const { element, handle, onDrag, onReset } = setup();

    expect(element.getAttribute('aria-valuenow')).toBe('50');
    expect(element.getAttribute('aria-valuemin')).toBe('0');
    expect(element.getAttribute('aria-valuemax')).toBe('100');

    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(onDrag).toHaveBeenLastCalledWith(-10);
    expect(element.getAttribute('aria-valuenow')).toBe('40');

    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(onDrag).toHaveBeenLastCalledWith(10);
    expect(element.getAttribute('aria-valuenow')).toBe('50');

    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(element.getAttribute('aria-valuenow')).toBe('50');

    handle.dispose();
  });

  it('axis=y 时使用 ↑/↓，max 支持函数', () => {
    let value = 50;
    const element = document.createElement('div');
    document.body.appendChild(element);
    const onDrag = vi.fn((delta: number) => { value += delta; });
    const handle = bindResizer(element, {
      axis: 'y',
      keyStep: 5,
      getValue: () => value,
      max: () => 80,
      onDrag,
      onReset: () => { value = 50; },
    });

    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(onDrag).toHaveBeenLastCalledWith(-5);
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(onDrag).toHaveBeenLastCalledWith(5);
    expect(element.getAttribute('aria-valuemax')).toBe('80');

    handle.dispose();
  });

  it('多指针拖动时只跟随发起拖动的指针', () => {
    const { element, handle, onDrag } = setup();
    const down = new MouseEvent('pointerdown', { button: 0, clientX: 100, bubbles: true });
    Object.defineProperty(down, 'pointerId', { value: 1 });
    element.dispatchEvent(down);

    // 第二个指针的移动/抬起都不应影响本次拖动
    const otherMove = new MouseEvent('pointermove', { clientX: 300, bubbles: true });
    Object.defineProperty(otherMove, 'pointerId', { value: 2 });
    element.dispatchEvent(otherMove);
    expect(onDrag).not.toHaveBeenCalled();

    const ownMove = new MouseEvent('pointermove', { clientX: 130, bubbles: true });
    Object.defineProperty(ownMove, 'pointerId', { value: 1 });
    element.dispatchEvent(ownMove);
    expect(onDrag).toHaveBeenLastCalledWith(30);

    const otherUp = new MouseEvent('pointerup', { bubbles: true });
    Object.defineProperty(otherUp, 'pointerId', { value: 2 });
    element.dispatchEvent(otherUp);
    expect(document.body.classList.contains('gm-resizing-h')).toBe(true);

    const ownUp = new MouseEvent('pointerup', { bubbles: true });
    Object.defineProperty(ownUp, 'pointerId', { value: 1 });
    element.dispatchEvent(ownUp);
    expect(document.body.classList.contains('gm-resizing-h')).toBe(false);

    handle.dispose();
  });

  it('dispose 应解除监听并清理拖动类', () => {
    const { element, handle, onDrag } = setup();
    element.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 0, bubbles: true }));
    expect(document.body.classList.contains('gm-resizing-h')).toBe(true);

    handle.dispose();
    expect(document.body.classList.contains('gm-resizing-h')).toBe(false);

    onDrag.mockClear();
    element.dispatchEvent(new MouseEvent('pointermove', { clientX: 80, bubbles: true }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(onDrag).not.toHaveBeenCalled();
  });
});
