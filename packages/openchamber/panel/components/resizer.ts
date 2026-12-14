/**
 * 可拖动分隔条的通用绑定
 *
 * 统一处理指针拖动、双击复位、键盘调整与 aria-valuenow 同步，
 * 避免各面板各写一份几乎相同的拖动逻辑。
 */

/** 分隔条配置 */
export interface ResizerOptions {
  /** 拖动轴：x 左右拖动，y 上下拖动 */
  axis: 'x' | 'y';
  /** 指针按下或键盘调整前调用，用于记录起始值 */
  onStart?: () => void;
  /** 相对起始点的位移（像素），向右/向下为正 */
  onDrag: (delta: number) => void;
  /** 双击或 Home 时复位 */
  onReset: () => void;
  /** 键盘每次步长（像素），可传函数按容器尺寸换算 */
  keyStep?: number | (() => number);
  /** 拖动期间加到 body 上的类名（统一全局光标） */
  activeClass?: string;
  /** 当前值（百分比或像素），用于同步 aria-valuenow */
  getValue?: () => number;
  /** aria-valuemin */
  min?: number;
  /** aria-valuemax */
  max?: number | (() => number);
}

/** 分隔条句柄 */
export interface ResizerHandle {
  /** 解除事件监听并清理拖动态 */
  dispose: () => void;
}

/**
 * 给分隔条绑定拖动、复位与键盘操作
 * @param element 分隔条元素
 * @param options 拖动配置
 * @returns 清理句柄
 */
export function bindResizer(element: HTMLElement, options: ResizerOptions): ResizerHandle {
  let dragging = false;
  let start = 0;
  let pointerId: number | null = null;

  /** 键盘单次步长 */
  const stepValue = (): number => (
    typeof options.keyStep === 'function' ? options.keyStep() : options.keyStep ?? 16
  );

  /** 同步 aria-valuenow / min / max */
  const syncAria = (): void => {
    if (options.getValue) {
      const value = options.getValue();
      if (Number.isFinite(value)) {
        element.setAttribute('aria-valuenow', String(Math.round(value)));
      }
    }
    if (options.min !== undefined) {
      element.setAttribute('aria-valuemin', String(options.min));
    }
    if (options.max !== undefined) {
      const max = typeof options.max === 'function' ? options.max() : options.max;
      element.setAttribute('aria-valuemax', String(Math.round(max)));
    }
  };

  /** 结束拖动 */
  const stop = (): void => {
    if (!dragging) return;
    dragging = false;
    if (pointerId !== null) element.releasePointerCapture?.(pointerId);
    pointerId = null;
    if (options.activeClass) document.body.classList.remove(options.activeClass);
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || dragging) return;
    event.preventDefault();
    dragging = true;
    start = options.axis === 'x' ? event.clientX : event.clientY;
    pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    element.setPointerCapture?.(event.pointerId);
    // 让分隔条获得焦点，拖动后可以继续用方向键微调
    element.focus?.({ preventScroll: true });
    options.onStart?.();
    if (options.activeClass) document.body.classList.add(options.activeClass);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    // 多指针时只跟随发起拖动的那个指针
    if (pointerId !== null && event.pointerId !== pointerId) return;
    options.onDrag((options.axis === 'x' ? event.clientX : event.clientY) - start);
    syncAria();
  };

  const onPointerStop = (event: PointerEvent): void => {
    if (pointerId !== null && event.pointerId !== pointerId) return;
    stop();
  };

  const onDblClick = (): void => {
    options.onReset();
    syncAria();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const decrease = options.axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const increase = options.axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    if (event.key === decrease || event.key === increase) {
      event.preventDefault();
      options.onStart?.();
      options.onDrag(event.key === decrease ? -stepValue() : stepValue());
      syncAria();
    } else if (event.key === 'Home') {
      event.preventDefault();
      options.onReset();
      syncAria();
    }
  };

  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', onPointerStop);
  element.addEventListener('pointercancel', onPointerStop);
  element.addEventListener('dblclick', onDblClick);
  element.addEventListener('keydown', onKeyDown);
  syncAria();

  return {
    dispose: () => {
      stop();
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerup', onPointerStop);
      element.removeEventListener('pointercancel', onPointerStop);
      element.removeEventListener('dblclick', onDblClick);
      element.removeEventListener('keydown', onKeyDown);
    },
  };
}
