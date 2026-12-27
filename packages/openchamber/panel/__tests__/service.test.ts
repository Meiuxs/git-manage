import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createServiceClient } from '../service';

// 模拟 host 对象
const mockHost = {
  serviceRequest: vi.fn(),
};

/**
 * 模拟 service 侧后台任务：任务路由返回 202 + jobId，状态查询返回指定结果
 * @param state 任务终态
 * @param error 失败原因
 */
function mockJob(state: 'done' | 'failed' = 'done', error?: string): void {
  mockHost.serviceRequest
    .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'job-1' }) })
    .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ state, error }) });
}

describe('service', () => {
  let service: ReturnType<typeof createServiceClient>;

  beforeEach(() => {
    vi.clearAllMocks();
    service = createServiceClient(mockHost as unknown as Parameters<typeof createServiceClient>[0]);
  });

  describe('serviceCall', () => {
    it('应该发送请求并返回解析后的结果', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ data: 'test' }),
      });

      const result = await service.serviceCall('test-endpoint', { key: 'value' });

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/test-endpoint',
        body: JSON.stringify({ key: 'value' }),
      });
      expect(result).toEqual({ data: 'test' });
    });

    it('应该在非 200 状态时抛出错误', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 500,
        body: 'Internal Server Error',
      });

      await expect(
        service.serviceCall('test-endpoint', {})
      ).rejects.toThrow('Internal Server Error');
    });

    it('应该在 JSON 解析失败时抛出错误', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: 'invalid json',
      });

      await expect(
        service.serviceCall('test-endpoint', {})
      ).rejects.toThrow('解析响应失败');
    });
  });

  describe('safeServiceCall', () => {
    it('应该返回成功结果', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ data: 'test' }),
      });

      const result = await service.safeServiceCall('test-endpoint', {});

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ data: 'test' });
      expect(result.error).toBeUndefined();
    });

    it('应该返回失败结果', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 500,
        body: 'Error',
      });

      const result = await service.safeServiceCall('test-endpoint', {});

      expect(result.success).toBe(false);
      expect(result.data).toBeUndefined();
      expect(result.error).toBeDefined();
    });
  });

  describe('getBranches', () => {
    it('应该获取分支列表', async () => {
      const mockBranches = [
        { name: 'main', isCurrent: true, isRemote: false },
        { name: 'feature/test', isCurrent: false, isRemote: false },
      ];

      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockBranches),
      });

      const branches = await service.getBranches('/path/to/repo');

      expect(branches).toEqual(mockBranches);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-branches',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  describe('checkoutBranch', () => {
    it('应该直接签出分支且不再预先 stash', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ success: true }),
      });

      await service.checkoutBranch('/path/to/repo', 'feature/test');

      expect(mockHost.serviceRequest).toHaveBeenCalledTimes(1);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-checkout',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'feature/test' }),
      });
    });
  });

  describe('smartCheckoutBranch', () => {
    it('应该调用智能签出路由并返回冲突信息', async () => {
      const result = {
        success: true,
        conflicts: ['a.txt'],
        stashed: true,
        stashRef: 'abc123',
      };
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(result),
      });

      const actual = await service.smartCheckoutBranch('/path/to/repo', 'feature/test');

      expect(actual).toEqual(result);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-checkout-smart',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'feature/test' }),
      });
    });

    it('失败时应抛出 service 返回的错误文本', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 500,
        body: '目标分支会覆盖未跟踪的本地文件',
      });

      await expect(service.smartCheckoutBranch('/path/to/repo', 'feature/test'))
        .rejects.toThrow('目标分支会覆盖未跟踪的本地文件');
    });
  });

  describe('mergeBranch', () => {
    it('应该合并分支', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.mergeBranch('/path/to/repo', 'feature/test');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-merge',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'feature/test' }),
      });
    });
  });

  describe('deleteBranch', () => {
    it('应该删除分支', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.deleteBranch('/path/to/repo', 'feature/test');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-delete-branch',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'feature/test' }),
      });
    });

    it('deleteBranch 传 force=true 时请求体应携带 force', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.deleteBranch('/path/to/repo', 'feature/test', true);

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-delete-branch',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'feature/test', force: true }),
      });
      // 请求体解析后 force 应为布尔 true
      const bodyText = mockHost.serviceRequest.mock.calls[0][0].body as string;
      expect(JSON.parse(bodyText).force).toBe(true);
    });

    it('不传 force 时请求体不应包含 force 字段', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.deleteBranch('/path/to/repo', 'feature/test');

      // JSON.stringify 会丢弃值为 undefined 的 force 键，body 中不出现 force
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-delete-branch',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'feature/test' }),
      });
      const bodyText = mockHost.serviceRequest.mock.calls[0][0].body as string;
      expect(bodyText).not.toContain('"force"');
    });
  });

  describe('deleteBranch 返回体', () => {
    it('deleteBranch 应将响应解析为 DeleteBranchResult 并透传还原数据', async () => {
      const mockResult = {
        success: true,
        kind: 'local',
        tip: '1234567890abcdef1234567890abcdef12345678',
        upstream: { remote: 'origin', branch: 'dev' },
        canDeleteTracking: false,
      };
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockResult),
      });

      const result = await service.deleteBranch('/path/to/repo', 'dev', true);

      expect(result).toEqual(mockResult);
      expect(result.success).toBe(true);
      expect(result.kind).toBe('local');
      expect(result.tip).toBe('1234567890abcdef1234567890abcdef12345678');
      expect(result.upstream).toEqual({ remote: 'origin', branch: 'dev' });
      expect(result.canDeleteTracking).toBe(false);
    });

    it('deleteBranch 远程删除结果 kind=remote、upstream 为 null 也应透传', async () => {
      const mockResult = {
        success: true,
        kind: 'remote',
        tip: 'abcdef1234567890abcdef1234567890abcdef12',
        upstream: null,
        canDeleteTracking: false,
      };
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockResult),
      });

      const result = await service.deleteBranch('/path/to/repo', 'origin/dev');

      expect(result).toEqual(mockResult);
      expect(result.kind).toBe('remote');
      expect(result.upstream).toBeNull();
      expect(result.canDeleteTracking).toBe(false);
    });
  });

  describe('restoreBranch', () => {
    it('restoreBranch 请求体应携带 directory/branch/tip/upstream', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ success: true }),
      });

      const upstream = { remote: 'origin', branch: 'dev' };
      const result = await service.restoreBranch('/path/to/repo', 'dev', '1234567890abcdef1234567890abcdef12345678', upstream);

      expect(result).toEqual({ success: true });
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-restore-branch',
        body: JSON.stringify({
          directory: '/path/to/repo',
          branch: 'dev',
          tip: '1234567890abcdef1234567890abcdef12345678',
          upstream,
        }),
      });
    });

    it('不传 upstream 时请求体不应包含 upstream 键', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ success: true }),
      });

      await service.restoreBranch('/path/to/repo', 'dev', '1234567890abcdef1234567890abcdef12345678');

      const bodyText = mockHost.serviceRequest.mock.calls[0][0].body as string;
      expect(JSON.parse(bodyText)).toEqual({
        directory: '/path/to/repo',
        branch: 'dev',
        tip: '1234567890abcdef1234567890abcdef12345678',
      });
      expect(bodyText).not.toContain('"upstream"');
    });

    it('upstream 传 null 时请求体也不应包含 upstream 键', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ success: true }),
      });

      await service.restoreBranch('/path/to/repo', 'dev', '1234567890abcdef1234567890abcdef12345678', null);

      const bodyText = mockHost.serviceRequest.mock.calls[0][0].body as string;
      expect(bodyText).not.toContain('"upstream"');
    });
  });

  describe('deleteRemoteBranch', () => {
    it('deleteRemoteBranch 请求体应携带 directory/remote/branch', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ success: true }),
      });

      const result = await service.deleteRemoteBranch('/path/to/repo', 'origin', 'dev');

      expect(result).toEqual({ success: true });
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-delete-remote-branch',
        body: JSON.stringify({ directory: '/path/to/repo', remote: 'origin', branch: 'dev' }),
      });
      // 请求体解析后三个键均应在位
      const bodyText = mockHost.serviceRequest.mock.calls[0][0].body as string;
      const parsed = JSON.parse(bodyText);
      expect(parsed.directory).toBe('/path/to/repo');
      expect(parsed.remote).toBe('origin');
      expect(parsed.branch).toBe('dev');
    });
  });

  describe('createNewBranch', () => {
    it('应该创建新分支', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.createNewBranch('/path/to/repo', 'feature/new');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-create-branch',
        body: JSON.stringify({ directory: '/path/to/repo', name: 'feature/new' }),
      });
    });

    it('带起点提交时应把 startPoint 放入请求体', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.createNewBranch('/path/to/repo', 'feature/new', 'a004346789abcdef');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-create-branch',
        body: JSON.stringify({ directory: '/path/to/repo', name: 'feature/new', startPoint: 'a004346789abcdef' }),
      });
    });
  });

  describe('renameBranch', () => {
    it('应该重命名分支', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.renameBranch('/path/to/repo', 'old-name', 'new-name');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-rename-branch',
        body: JSON.stringify({ directory: '/path/to/repo', oldName: 'old-name', newName: 'new-name' }),
      });
    });
  });

  describe('abortMerge', () => {
    it('应该请求 git-merge-abort 放弃合并', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ success: true }),
      });

      await service.abortMerge('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-merge-abort',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  describe('updateBranches', () => {
    it('应该启动分支更新任务并返回报告', async () => {
      const report = {
        results: [
          { branch: 'main', status: 'updated', location: 'current', method: 'rebase' },
        ],
      };
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'job-1' }) })
        .mockResolvedValueOnce({
          status: 200,
          body: JSON.stringify({ state: 'done', result: report }),
        });

      const result = await service.updateBranches('/path/to/repo', ['main', 'dev'], 'rebase');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-update-branch',
        body: JSON.stringify({ directory: '/path/to/repo', branches: ['main', 'dev'], mode: 'rebase' }),
      });
      expect(result).toEqual(report);
    });

    it('省略 mode 时应发送 auto', async () => {
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'job-1' }) })
        .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ state: 'done', result: { results: [] } }) });

      await service.updateBranches('/path/to/repo', ['main']);

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-update-branch',
        body: JSON.stringify({ directory: '/path/to/repo', branches: ['main'], mode: 'auto' }),
      });
    });

    it('任务失败时应抛出错误', async () => {
      mockJob('failed', 'UPDATE_IN_PROGRESS');
      await expect(service.updateBranches('/path/to/repo', ['main'])).rejects.toThrow('UPDATE_IN_PROGRESS');
    });
  });

  describe('pullIntoCurrent', () => {
    it('应该启动拉取到当前分支任务并返回报告', async () => {
      const report = {
        results: [
          { branch: 'main', status: 'updated', location: 'current', method: 'merge' },
        ],
      };
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'job-1' }) })
        .mockResolvedValueOnce({
          status: 200,
          body: JSON.stringify({ state: 'done', result: report }),
        });

      const result = await service.pullIntoCurrent('/path/to/repo', 'origin', 'feature', 'merge');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-pull-into-current',
        body: JSON.stringify({
          directory: '/path/to/repo',
          remote: 'origin',
          branch: 'feature',
          mode: 'merge',
        }),
      });
      expect(result).toEqual(report);
    });
  });

  describe('pull', () => {
    it('应该启动拉取任务并轮询到完成', async () => {
      mockJob();

      await service.pull('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-pull',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'job-1' }),
      });
    });

    it('任务失败时应抛出 service 返回的错误', async () => {
      mockJob('failed', 'rejected: non-fast-forward');

      await expect(service.pull('/path/to/repo')).rejects.toThrow('rejected: non-fast-forward');
    });
  });

  describe('push', () => {
    it('应该启动推送任务并轮询到完成', async () => {
      mockJob();

      await service.push('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-push',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'job-1' }),
      });
    });
  });

  describe('getLog', () => {
    it('应该获取提交日志', async () => {
      const mockLog = [
        { hash: 'abc123', message: 'test commit', authorName: 'Test', authorEmail: 'test@test.com', date: '2024-01-01' },
      ];

      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockLog),
      });

      const log = await service.getLog('/path/to/repo', 'main');

      expect(log).toEqual(mockLog);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-log',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'main' }),
      });
    });

    it('应该在请求体中携带 path 路径过滤参数', async () => {
      const mockLog = [
        { hash: 'abc123', message: 'src 提交', authorName: 'Test', authorEmail: 'test@test.com', date: '2024-01-01' },
      ];

      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockLog),
      });

      const log = await service.getLog('/path/to/repo', 'main', ['src']);

      expect(log).toEqual(mockLog);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-log',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'main', path: ['src'] }),
      });
    });

    it('getLog 应在请求体中携带路径数组', async () => {
      const mockLog = [
        { hash: 'abc123', message: 'docs 提交', authorName: 'Test', authorEmail: 'test@test.com', date: '2024-01-01' },
      ];

      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockLog),
      });

      const log = await service.getLog('/path/to/repo', 'main', ['src', 'docs']);

      expect(log).toEqual(mockLog);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-log',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'main', path: ['src', 'docs'] }),
      });
      // 请求体中的 path 应为数组而非字符串
      const bodyText = mockHost.serviceRequest.mock.calls[0][0].body as string;
      expect(JSON.parse(bodyText).path).toEqual(['src', 'docs']);
      expect(Array.isArray(JSON.parse(bodyText).path)).toBe(true);
    });

    it('不传 path 时请求体不应包含 path 字段', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify([]),
      });

      await service.getLog('/path/to/repo');

      // JSON.stringify 会丢弃值为 undefined 的 path 键，body 中不出现 path
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-log',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
      const bodyText = mockHost.serviceRequest.mock.calls[0][0].body as string;
      expect(bodyText).not.toContain('"path"');
    });
  });

  describe('listFiles', () => {
    it('listFiles 应请求 /git-files 并返回文件列表', async () => {
      const mockFiles = ['README.md', 'src/app.ts', 'docs/guide.md'];

      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockFiles),
      });

      const files = await service.listFiles('/path/to/repo');

      expect(files).toEqual(mockFiles);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-files',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  describe('getLegacyFavorites', () => {
    it('应该读取旧版本写在仓库里的收藏列表', async () => {
      const mockFavorites = ['main', 'feature/test'];

      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockFavorites),
      });

      const favorites = await service.getLegacyFavorites('/path/to/repo');

      expect(favorites).toEqual(mockFavorites);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-favorites-get',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  describe('isGitRepository', () => {
    it('应该检查是否是 Git 仓库', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      const isGit = await service.isGitRepository('/path/to/repo');

      expect(isGit).toBe(true);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-is-repo',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  // ── 变异测试补充用例：覆盖尚未测试的 API 封装函数 ──

  describe('checkoutNewBranch', () => {
    it('应该创建并切换到新分支', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.checkoutNewBranch('/path/to/repo', 'feature/new');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-checkout-new',
        body: JSON.stringify({ directory: '/path/to/repo', name: 'feature/new' }),
      });
    });

    it('带起点提交时应把 startPoint 放入请求体', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.checkoutNewBranch('/path/to/repo', 'feature/new', 'a004346789abcdef');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-checkout-new',
        body: JSON.stringify({ directory: '/path/to/repo', name: 'feature/new', startPoint: 'a004346789abcdef' }),
      });
    });
  });

  describe('rebaseBranch', () => {
    it('应该启动变基任务并轮询到完成', async () => {
      mockJob();

      await service.rebaseBranch('/path/to/repo', 'main');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-rebase',
        body: JSON.stringify({ directory: '/path/to/repo', branch: 'main' }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'job-1' }),
      });
    });
  });

  describe('rebaseAbort', () => {
    it('应该中止变基', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.rebaseAbort('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-rebase-abort',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  describe('rebaseContinue', () => {
    it('应该启动继续变基任务并轮询到完成', async () => {
      mockJob();

      await service.rebaseContinue('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-rebase-continue',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'job-1' }),
      });
    });
  });

  describe('cherryPick', () => {
    it('应该 cherry-pick 指定提交', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.cherryPick('/path/to/repo', 'abc123');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-cherry-pick',
        body: JSON.stringify({ directory: '/path/to/repo', hash: 'abc123' }),
      });
    });
  });

  describe('stash', () => {
    it('应该暂存更改', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.stash('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-stash-now',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  describe('fetch', () => {
    it('应该启动拉取任务并轮询到完成', async () => {
      mockJob();

      await service.fetch('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-fetch',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'job-1' }),
      });
    });
  });

  describe('forcePush', () => {
    it('应该启动强制推送任务并轮询到完成', async () => {
      mockJob();

      await service.forcePush('/path/to/repo');

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-force-push',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'job-1' }),
      });
    });
  });

  describe('getCommitDetail', () => {
    it('应该获取提交详情', async () => {
      const mockDetail = { hash: 'abc123', message: 'test commit' };
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockDetail),
      });

      const detail = await service.getCommitDetail('/path/to/repo', 'abc123');

      expect(detail).toEqual(mockDetail);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-commit-detail',
        body: JSON.stringify({ directory: '/path/to/repo', hash: 'abc123' }),
      });
    });
  });

  describe('getCommitDiffs', () => {
    it('应该获取提交差异', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify([]),
      });

      await service.getCommitDiffs('/path/to/repo', 'abc123');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-commit-diffs',
        body: JSON.stringify({ directory: '/path/to/repo', hash: 'abc123' }),
      });
    });
  });

  describe('diffVsLocal', () => {
    it('应发送与本地（工作区）比较差异请求', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify([]),
      });

      await service.diffVsLocal('/path/to/repo', 'abc123');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-diff-vs-local',
        body: JSON.stringify({ directory: '/path/to/repo', hash: 'abc123' }),
      });
    });
  });

  describe('getBranchDiff', () => {
    it('应该获取分支比较差异', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify([]),
      });

      await service.getBranchDiff('/path/to/repo', 'main', 'feature/test');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-branch-diff',
        body: JSON.stringify({ directory: '/path/to/repo', from: 'main', to: 'feature/test' }),
      });
    });
  });

  describe('reset', () => {
    it('应该重置分支到指定提交', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.reset('/path/to/repo', 'abc123', 'hard');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-reset',
        body: JSON.stringify({ directory: '/path/to/repo', hash: 'abc123', mode: 'hard' }),
      });
    });
  });

  describe('revert', () => {
    it('应该回滚提交', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.revert('/path/to/repo', 'abc123');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-revert',
        body: JSON.stringify({ directory: '/path/to/repo', hash: 'abc123' }),
      });
    });
  });

  describe('undoCommit', () => {
    it('应该撤销提交', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(true),
      });

      await service.undoCommit('/path/to/repo', 'abc123');

      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-undo-commit',
        body: JSON.stringify({ directory: '/path/to/repo', hash: 'abc123' }),
      });
    });
  });

  describe('getStatus', () => {
    it('应该获取 Git 状态', async () => {
      const mockStatus = { branch: 'main', dirty: true };
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(mockStatus),
      });

      const status = await service.getStatus('/path/to/repo');

      expect(status).toEqual(mockStatus);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-status',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  // ── 变异测试补充用例：非 200 分支与错误日志 ──

  describe('serviceCall 非 200 分支', () => {
    it('响应体为合法 JSON 时也应按状态码抛出错误', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 500,
        body: JSON.stringify({ error: '业务失败' }),
      });

      await expect(service.serviceCall('test-endpoint', {})).rejects.toThrow('业务失败');
    });
  });

  describe('safeServiceCall 错误日志', () => {
    it('调用失败时应输出带固定前缀的日志', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        mockHost.serviceRequest.mockRejectedValue(new Error('网络中断'));

        const result = await service.safeServiceCall('git-push', { directory: '/path/to/repo' });

        expect(result.success).toBe(false);
        expect(result.error).toBe('网络中断');
        expect(consoleSpy).toHaveBeenCalledWith(
          '[git-manager] git-push 调用失败:',
          '网络中断'
        );
      } finally {
        consoleSpy.mockRestore();
      }
    });
  });

  // ── 工作区（本地更改）API 与 runJob<T> result 透传 ──

  const workspaceStatus = {
    currentBranch: 'main',
    hasCommits: true,
    upstream: null,
    remotes: ['origin'],
    ahead: 0,
    behind: 0,
    staged: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0 }],
    unstaged: [{ path: 'b.ts', status: 'untracked' }],
    conflicted: [],
  };

  describe('getWorkspaceStatus', () => {
    it('应请求 /git-workspace-status 并返回工作区状态', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify(workspaceStatus),
      });

      const status = await service.getWorkspaceStatus('/path/to/repo');

      expect(status).toEqual(workspaceStatus);
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-workspace-status',
        body: JSON.stringify({ directory: '/path/to/repo' }),
      });
    });
  });

  describe('getWorkspaceDiff', () => {
    it.each(['staged', 'unstaged', 'untracked'] as const)(
      '应按 section=%s 请求单文件差异并透传 binary/truncated',
      async (section) => {
        const mockDiff = {
          path: 'src/a.ts',
          status: 'untracked',
          additions: 2,
          deletions: 0,
          lines: [],
          binary: true,
          truncated: true,
        };
        mockHost.serviceRequest.mockResolvedValue({
          status: 200,
          body: JSON.stringify(mockDiff),
        });

        const diff = await service.getWorkspaceDiff('/path/to/repo', 'src/a.ts', section);

        expect(diff).toEqual(mockDiff);
        expect(diff.binary).toBe(true);
        expect(diff.truncated).toBe(true);
        expect(mockHost.serviceRequest).toHaveBeenCalledWith({
          method: 'POST',
          path: '/git-workspace-diff',
          body: JSON.stringify({ directory: '/path/to/repo', path: 'src/a.ts', section }),
        });
      },
    );

    it('传入 oldPath 时加入请求体，供服务端跳过全量 status 反查重命名来源', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ path: 'src/b.ts', oldPath: 'src/a.ts', additions: 0, deletions: 0, lines: [] }),
      });
      await service.getWorkspaceDiff('/path/to/repo', 'src/b.ts', 'staged', 'src/a.ts');
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-workspace-diff',
        body: JSON.stringify({
          directory: '/path/to/repo',
          path: 'src/b.ts',
          section: 'staged',
          oldPath: 'src/a.ts',
        }),
      });
    });

    it('fullContext/ignoreWhitespace 按需写入请求体，未开启时不发送多余字段', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ path: 'src/a.ts', additions: 1, deletions: 0, lines: [] }),
      });

      await service.getWorkspaceDiff('/path/to/repo', 'src/a.ts', 'unstaged', undefined, false, false);
      expect(mockHost.serviceRequest).toHaveBeenLastCalledWith({
        method: 'POST',
        path: '/git-workspace-diff',
        body: JSON.stringify({ directory: '/path/to/repo', path: 'src/a.ts', section: 'unstaged' }),
      });

      await service.getWorkspaceDiff('/path/to/repo', 'src/a.ts', 'unstaged', 'src/old.ts', true, true);
      expect(mockHost.serviceRequest).toHaveBeenLastCalledWith({
        method: 'POST',
        path: '/git-workspace-diff',
        body: JSON.stringify({
          directory: '/path/to/repo',
          path: 'src/a.ts',
          section: 'unstaged',
          oldPath: 'src/old.ts',
          ignoreWhitespace: true,
          fullContext: true,
        }),
      });
    });
  });

  describe('getFileDiff', () => {
    it('默认不发送可选字段，开启完整上下文/忽略空白时按需携带', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ path: 'src/a.ts', additions: 1, deletions: 0, lines: [] }),
      });

      await service.getFileDiff('/path/to/repo', 'src/a.ts', 'parent', 'hash');
      expect(mockHost.serviceRequest).toHaveBeenLastCalledWith({
        method: 'POST',
        path: '/git-file-diff',
        body: JSON.stringify({
          directory: '/path/to/repo',
          path: 'src/a.ts',
          from: 'parent',
          to: 'hash',
        }),
      });

      await service.getFileDiff('/path/to/repo', 'src/a.ts', '', 'hash', 'src/old.ts', true, true);
      expect(mockHost.serviceRequest).toHaveBeenLastCalledWith({
        method: 'POST',
        path: '/git-file-diff',
        body: JSON.stringify({
          directory: '/path/to/repo',
          path: 'src/a.ts',
          from: '',
          to: 'hash',
          oldPath: 'src/old.ts',
          ignoreWhitespace: true,
          fullContext: true,
        }),
      });
    });
  });

  describe('stageFiles / unstageFiles / discardFiles', () => {
    it.each([
      ['stageFiles', 'git-stage'],
      ['unstageFiles', 'git-unstage'],
      ['discardFiles', 'git-discard'],
    ] as const)(
      '%s 应请求 /%s 并返回 { success, status }',
      async (method, route) => {
        const response = { success: true as const, status: workspaceStatus };
        mockHost.serviceRequest.mockResolvedValue({
          status: 200,
          body: JSON.stringify(response),
        });

        const result = await service[method]('/path/to/repo', ['a.ts', 'dir/b.ts']);

        expect(result).toEqual(response);
        expect(mockHost.serviceRequest).toHaveBeenCalledWith({
          method: 'POST',
          path: `/${route}`,
          body: JSON.stringify({ directory: '/path/to/repo', paths: ['a.ts', 'dir/b.ts'] }),
        });
      },
    );
  });

  describe('createCommit', () => {
    it('应启动 /git-commit 任务并通过 runJob 拿到 result.hash', async () => {
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'j1' }) })
        .mockResolvedValueOnce({
          status: 200,
          body: JSON.stringify({ state: 'done', result: { hash: 'abc123' } }),
        });

      await expect(service.createCommit('/repo', { subject: 's' })).resolves.toEqual({ hash: 'abc123' });
      expect(mockHost.serviceRequest).toHaveBeenCalledTimes(2);
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-commit',
        body: JSON.stringify({ directory: '/repo', subject: 's' }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'j1' }),
      });
    });

    it('提交 body 与 amend 应原样进入请求体', async () => {
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'j2' }) })
        .mockResolvedValueOnce({
          status: 200,
          body: JSON.stringify({ state: 'done', result: { hash: 'def456' } }),
        });

      await expect(
        service.createCommit('/repo', { subject: '标题', body: '正文', amend: true }),
      ).resolves.toEqual({ hash: 'def456' });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-commit',
        body: JSON.stringify({ directory: '/repo', subject: '标题', body: '正文', amend: true }),
      });
    });

    it('任务失败时应抛出 service 返回的错误（含钩子 stderr）', async () => {
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'j3' }) })
        .mockResolvedValueOnce({
          status: 200,
          body: JSON.stringify({ state: 'failed', error: 'pre-commit: boom' }),
        });

      await expect(service.createCommit('/repo', { subject: 's' })).rejects.toThrow('pre-commit: boom');
    });

    it('任务完成但无 result 时应返回 undefined', async () => {
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'j4' }) })
        .mockResolvedValueOnce({
          status: 200,
          body: JSON.stringify({ state: 'done' }),
        });

      await expect(service.createCommit('/repo', { subject: 's' })).resolves.toBeUndefined();
    });
  });

  describe('checkGitRepos', () => {
    it('应批量调用 /git-check-repos 并返回目录映射', async () => {
      mockHost.serviceRequest.mockResolvedValue({
        status: 200,
        body: JSON.stringify({ '/repo': true, '/plain': false }),
      });

      await expect(service.checkGitRepos(['/repo', '/plain'])).resolves.toEqual({
        '/repo': true,
        '/plain': false,
      });
      expect(mockHost.serviceRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: '/git-check-repos',
        body: JSON.stringify({ directories: ['/repo', '/plain'] }),
      });
    });
  });

  describe('push 可选参数与原有调用点兼容', () => {
    it('push 透传 remote/branch/setUpstream 参数到 /git-push', async () => {
      mockHost.serviceRequest
        .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'j2' }) })
        .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ state: 'done' }) });

      await service.push('/repo', { remote: 'origin', branch: 'main', setUpstream: true });

      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        path: '/git-push',
        body: JSON.stringify({ directory: '/repo', remote: 'origin', branch: 'main', setUpstream: true }),
      });
      expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(2, {
        method: 'POST',
        path: '/git-job-status',
        body: JSON.stringify({ jobId: 'j2' }),
      });
    });

    it('push/fetch/pull/forcePush 仍按 void 解析，忽略 job result', async () => {
      const mockDoneWithResult = (): void => {
        mockHost.serviceRequest
          .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'job-void' }) })
          .mockResolvedValueOnce({
            status: 200,
            body: JSON.stringify({ state: 'done', result: { hash: 'ignored' } }),
          });
      };

      mockDoneWithResult();
      await expect(service.push('/repo')).resolves.toBeUndefined();
      mockDoneWithResult();
      await expect(service.fetch('/repo')).resolves.toBeUndefined();
      mockDoneWithResult();
      await expect(service.pull('/repo')).resolves.toBeUndefined();
      mockDoneWithResult();
      await expect(service.forcePush('/repo')).resolves.toBeUndefined();
    });
  });
});
