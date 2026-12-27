/**
 * 过期引用恢复工具测试：错误识别、快照清理、刷新与写前保护
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createInitialState, getState, setState, WORKTREES_REFRESH_EVENT } from '../state';
import {
  applyRefSnapshot,
  ensureFreshRefs,
  hasKnownRef,
  isStaleRefError,
  pruneStaleLogBranch,
  refreshRepositoryRefs,
} from '../stale-recovery';
import type { ServiceClient } from '../service';

const DIRECTORY = '/repo';

beforeEach(() => {
  setState(s => Object.assign(s, createInitialState()));
});

describe('isStaleRefError', () => {
  it('识别 pathspec / unknown revision 等过期引用错误', () => {
    expect(isStaleRefError("error: pathspec 'feature/x' did not match any file(s) known to git")).toBe(true);
    expect(isStaleRefError('fatal: unknown revision or path not in the working tree.')).toBe(true);
    expect(isStaleRefError("fatal: not a valid object name: 'old'")).toBe(true);
    expect(isStaleRefError('error: no such branch: foo')).toBe(true);
  });

  it('普通操作失败不误判为过期引用', () => {
    expect(isStaleRefError('error: your local changes would be overwritten by checkout')).toBe(false);
    expect(isStaleRefError('fatal: Authentication failed')).toBe(false);
  });
});

describe('applyRefSnapshot', () => {
  it('清理已删除的选中分支/多选集合/日志过滤，并更新时间戳', () => {
    setState(s => {
      s.branches = [
        { name: 'main', isCurrent: true, isRemote: false },
        { name: 'old', isCurrent: false, isRemote: false },
      ];
      s.tags = [{ name: 'v1.0', commit: 'aaa' }];
      s.selectedBranch = s.branches[1]!;
      s.selectedBranches = new Set(['main', 'old']);
      s.logBranch = 'old';
    });

    applyRefSnapshot([{ name: 'main', isCurrent: true, isRemote: false }], [{ name: 'v1.0', commit: 'aaa' }]);

    const state = getState();
    expect(state.selectedBranch).toBeNull();
    expect([...state.selectedBranches]).toEqual(['main']);
    expect(state.logBranch).toBeNull();
    expect(state.lastRefreshedAt).not.toBeNull();
  });

  it('日志过滤指向仍存在的标签时保留', () => {
    setState(s => { s.logBranch = 'v1.0'; });
    applyRefSnapshot([], [{ name: 'v1.0', commit: 'aaa' }]);
    expect(getState().logBranch).toBe('v1.0');
  });
});

describe('refreshRepositoryRefs / ensureFreshRefs', () => {
  it('刷新分支与标签并广播 worktree 刷新事件', async () => {
    const service = {
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', isCurrent: true, isRemote: false }]),
      getTags: vi.fn().mockResolvedValue([{ name: 'v2.0', commit: 'bbb' }]),
    } as unknown as ServiceClient;
    const spy = vi.fn();
    window.addEventListener(WORKTREES_REFRESH_EVENT, spy);
    try {
      await expect(refreshRepositoryRefs(service, DIRECTORY)).resolves.toBe(true);
    } finally {
      window.removeEventListener(WORKTREES_REFRESH_EVENT, spy);
    }
    expect(getState().branches).toHaveLength(1);
    expect(getState().tags).toEqual([{ name: 'v2.0', commit: 'bbb' }]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('上次刷新超过 60 秒时写操作前先刷新引用，未过期则跳过', async () => {
    const service = {
      getBranches: vi.fn().mockResolvedValue([]),
      getTags: vi.fn().mockResolvedValue([]),
    } as unknown as ServiceClient;

    setState(s => { s.lastRefreshedAt = Date.now(); });
    await ensureFreshRefs(service, DIRECTORY);
    expect(service.getBranches).not.toHaveBeenCalled();

    setState(s => { s.lastRefreshedAt = Date.now() - 61_000; });
    await ensureFreshRefs(service, DIRECTORY);
    expect(service.getBranches).toHaveBeenCalledWith(DIRECTORY);
  });
});


describe('hasKnownRef / pruneStaleLogBranch', () => {
  it('按分支与标签快照判断引用是否存在', () => {
    setState(s => {
      s.branches = [{ name: 'main', isCurrent: true, isRemote: false }];
      s.tags = [{ name: 'v1.0', commit: 'aaa' }];
    });
    expect(hasKnownRef('main')).toBe(true);
    expect(hasKnownRef('v1.0')).toBe(true);
    expect(hasKnownRef('gone')).toBe(false);
  });

  it('未完成过引用刷新时保留 logBranch，避免首次加载前误清', () => {
    setState(s => { s.logBranch = 'dev'; });
    expect(pruneStaleLogBranch()).toBe(false);
    expect(getState().logBranch).toBe('dev');
  });

  it('引用刷新后清理已不存在的 logBranch，仍存在时保留', () => {
    setState(s => {
      s.lastRefreshedAt = Date.now();
      s.branches = [{ name: 'main', isCurrent: true, isRemote: false }];
      s.tags = [];
      s.logBranch = 'gone';
    });
    expect(pruneStaleLogBranch()).toBe(true);
    expect(getState().logBranch).toBeNull();

    setState(s => { s.logBranch = 'main'; });
    expect(pruneStaleLogBranch()).toBe(false);
    expect(getState().logBranch).toBe('main');
  });
});
