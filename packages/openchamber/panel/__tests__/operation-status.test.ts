/**
 * 全局操作状态单元测试：嵌套开始/结束、忙碌判定与订阅通知
 */
import { describe, it, expect, vi } from 'vitest';
import {
  beginOperation,
  isOperationActive,
  subscribeOperation,
} from '../operation-status';

describe('operation-status', () => {
  it('begin/end 应成对维护忙碌状态并通知订阅者', () => {
    const events: Array<{ busy: boolean; label: string | null }> = [];
    const unsubscribe = subscribeOperation(status => events.push(status));

    expect(isOperationActive()).toBe(false);
    const end = beginOperation('Running: Fetch');
    expect(isOperationActive()).toBe(true);
    expect(events.at(-1)).toEqual({ busy: true, label: 'Running: Fetch' });

    end();
    expect(isOperationActive()).toBe(false);
    expect(events.at(-1)).toEqual({ busy: false, label: null });

    // 幂等：重复调用 end 不会让计数变负
    end();
    expect(isOperationActive()).toBe(false);
    unsubscribe();
  });

  it('嵌套操作只在最外层结束后清空状态，且移除订阅后不再收到通知', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOperation(listener);
    const endA = beginOperation('A');
    const endB = beginOperation('B');
    expect(isOperationActive()).toBe(true);

    endB();
    expect(isOperationActive()).toBe(true);
    endA();
    expect(isOperationActive()).toBe(false);

    unsubscribe();
    const callsBefore = listener.mock.calls.length;
    const endC = beginOperation('C');
    endC();
    expect(listener.mock.calls.length).toBe(callsBefore);
  });
});
