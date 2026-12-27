/**
 * 提交历史分页工具测试
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fetchCommitPage, fetchCommitPageWithRecovery, COMMIT_PAGE_SIZE } from '../commits';
import { createInitialState, getState, setState, type CommitInfo } from '../state';
import type { ServiceClient } from '../service';

beforeEach(() => {
  setState(s => Object.assign(s, createInitialState()));
});

/**
 * 构造测试提交
 * @param index 序号
 * @returns 提交对象
 */
function commit(index: number): CommitInfo {
  return {
    hash: `${index}`.padStart(40, '0'),
    shortHash: `${index}`.padStart(7, '0'),
    message: `commit ${index}`,
    authorName: 'tester',
    authorEmail: 'tester@example.com',
    date: '2026-01-01T00:00:00Z',
    parents: [],
  };
}

/**
 * 构造只实现 getLog 的 service mock
 * @param pages 按 skip 返回的提交列表
 */
function serviceWith(pages: CommitInfo[][]): { service: ServiceClient; getLog: ReturnType<typeof vi.fn> } {
  const getLog = vi.fn().mockImplementation(async (..._args: unknown[]) => pages.shift() ?? []);
  return { service: { getLog } as unknown as ServiceClient, getLog };
}

describe('fetchCommitPage', () => {
  it('多取一条判断 hasMore，并返回整页数据', async () => {
    const raw = Array.from({ length: COMMIT_PAGE_SIZE + 1 }, (_, i) => commit(i));
    const { service, getLog } = serviceWith([raw]);

    const page = await fetchCommitPage(service, '/repo', { branch: 'dev', paths: ['src'] });

    expect(getLog).toHaveBeenCalledWith('/repo', 'dev', ['src'], COMMIT_PAGE_SIZE + 1, 0, {
      order: 'date',
      firstParent: false,
      noMerges: false,
    });
    expect(page.commits).toHaveLength(COMMIT_PAGE_SIZE);
    expect(page.hasMore).toBe(true);
  });

  it('不足一页时 hasMore 为 false', async () => {
    const { service } = serviceWith([[commit(1), commit(2)]]);

    const page = await fetchCommitPage(service, '/repo');

    expect(page.commits).toHaveLength(2);
    expect(page.hasMore).toBe(false);
  });

  it('加载下一页时按 skip 取数', async () => {
    const { service, getLog } = serviceWith([[commit(1)]]);

    await fetchCommitPage(service, '/repo', { skip: 100 });

    expect(getLog).toHaveBeenCalledWith('/repo', undefined, undefined, COMMIT_PAGE_SIZE + 1, 100, {
      order: 'date',
      firstParent: false,
      noMerges: false,
    });
  });
});


describe('fetchCommitPageWithRecovery', () => {
  it('分支已删除时刷新引用、清掉 logBranch 并保留路径过滤重试一次', async () => {
    setState(s => { s.logBranch = 'gone'; s.lastRefreshedAt = Date.now(); });
    const getLog = vi.fn().mockImplementation(async (_dir: string, branch?: string) => {
      if (branch === 'gone') {
        throw new Error("fatal: ambiguous argument 'gone': unknown revision or path not in the working tree.");
      }
      return [commit(1)];
    });
    const service = {
      getLog,
      getBranches: vi.fn().mockResolvedValue([{ name: 'main', isCurrent: true, isRemote: false }]),
      getTags: vi.fn().mockResolvedValue([]),
    } as unknown as ServiceClient;

    const page = await fetchCommitPageWithRecovery(service, '/repo', { branch: 'gone', paths: ['src'] });

    expect(getLog).toHaveBeenNthCalledWith(1, '/repo', 'gone', ['src'], COMMIT_PAGE_SIZE + 1, 0, {
      order: 'date',
      firstParent: false,
      noMerges: false,
    });
    expect(getLog).toHaveBeenNthCalledWith(2, '/repo', undefined, ['src'], COMMIT_PAGE_SIZE + 1, 0, {
      order: 'date',
      firstParent: false,
      noMerges: false,
    });
    expect(page.commits).toEqual([commit(1)]);
    expect(getState().logBranch).toBeNull();
  });

  it('刷新后分支仍存在时保留原错误，不盲目吞掉 pathspec 等其它失败', async () => {
    setState(s => { s.logBranch = 'dev'; s.lastRefreshedAt = Date.now(); });
    const getLog = vi.fn().mockRejectedValue(
      new Error("fatal: ambiguous argument 'dev': unknown revision or path not in the working tree."),
    );
    const service = {
      getLog,
      getBranches: vi.fn().mockResolvedValue([{ name: 'dev', isCurrent: true, isRemote: false }]),
      getTags: vi.fn().mockResolvedValue([]),
    } as unknown as ServiceClient;

    await expect(
      fetchCommitPageWithRecovery(service, '/repo', { branch: 'dev' }),
    ).rejects.toThrow('ambiguous argument');
    expect(getLog).toHaveBeenCalledTimes(1);
    expect(getState().logBranch).toBe('dev');
  });

  it('普通网络错误不触发引用刷新与重试', async () => {
    const getLog = vi.fn().mockRejectedValue(new Error('network down'));
    const getBranches = vi.fn().mockResolvedValue([]);
    const service = { getLog, getBranches } as unknown as ServiceClient;

    await expect(
      fetchCommitPageWithRecovery(service, '/repo', { branch: 'dev' }),
    ).rejects.toThrow('network down');
    expect(getBranches).not.toHaveBeenCalled();
    expect(getLog).toHaveBeenCalledTimes(1);
  });
});
