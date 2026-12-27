/**
 * 错误提示工具单元测试
 * 覆盖：git 错误归类、错误文本提取、统一失败提示（归类文案/兜底文案/可复制）
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  classifyCreateBranchError,
  classifyGitError,
  errorText,
  formatOperationError,
  isTrackedDirtyCheckoutError,
  showOperationError,
} from '../components/errors';
import { setLocale } from '../i18n';

/** 宿主 toast 断言句柄 */
const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn().mockResolvedValue(undefined) }));

// 宿主模块打桩：避免真实 connectHost 握手，并断言 toast
vi.mock('../host', () => ({
  host: {
    toast: toastMock,
    writeClipboard: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('classifyGitError', () => {
  it('冲突类错误应归类为冲突', () => {
    expect(classifyGitError('CONFLICT (content): Merge conflict in a.ts')).toBe('op.conflict');
  });

  it('认证失败应归类为认证问题', () => {
    expect(classifyGitError('fatal: Authentication failed for repo')).toBe('op.authFailed');
    expect(classifyGitError('Permission denied (publickey)')).toBe('op.authFailed');
    expect(classifyGitError('fatal: unable to access: The requested URL returned error: 403')).toBe('op.authFailed');
    expect(classifyGitError('HTTP/1.1 401 Unauthorized')).toBe('op.authFailed');
    // 路径中的 403 字样不应被误判为认证失败
    expect(classifyGitError('fatal: cannot stat 403.html: No such file or directory')).toBe('op.fileNotFound');
  });

  it('网络不可达应归类为不可达', () => {
    expect(classifyGitError('fatal: unable to access: Could not resolve host: github.com')).toBe('op.unreachable');
  });

  it('SSH/远程访问被关闭应归类为无法访问远程仓库', () => {
    expect(classifyGitError(
      'Connection closed by UNKNOWN port 65535\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.',
    )).toBe('op.remoteAccessFailed');
    expect(classifyGitError('fatal: unable to access ... Connection reset by peer')).toBe('op.remoteAccessFailed');
    expect(classifyGitError('ssh: connect to host example.com port 22: Connection refused')).toBe('op.unreachable');
    expect(classifyGitError('kex_exchange_identification: Connection closed by remote host')).toBe('op.remoteAccessFailed');
  });

  it('远程仓库不存在/地址无效应归类为 remoteNotFound', () => {
    expect(classifyGitError("fatal: 'origin' does not appear to be a git repository")).toBe('op.remoteNotFound');
    expect(classifyGitError('fatal: No such remote origin')).toBe('op.remoteNotFound');
    expect(classifyGitError('remote: Repository not found.')).toBe('op.remoteNotFound');
  });

  it('同一仓库并发更新应归类为更新进行中', () => {
    expect(classifyGitError('409 {"code":"UPDATE_IN_PROGRESS","message":"Another branch update is already running for this repository."}'))
      .toBe('op.updateInProgress');
    // service 互斥锁返回的通用并发文案
    expect(classifyGitError('409 Another git operation is already running for this repository.'))
      .toBe('op.updateInProgress');
  });

  it('推送被拒应归类为 rejected', () => {
    expect(classifyGitError('! [rejected] main -> main (non-fast-forward)')).toBe('op.rejected');
  });

  it('未跟踪文件会被覆盖时应归类为未跟踪文件冲突', () => {
    expect(classifyGitError('error: The following untracked working tree files would be overwritten by checkout:\n\tnew.txt'))
      .toBe('op.untrackedWouldBeOverwritten');
  });

  it('常见 Git 错误应归类为对应友好文案', () => {
    expect(classifyGitError('nothing to commit, working tree clean')).toBe('op.nothingToCommit');
    expect(classifyGitError("fatal: Unable to create '.git/index.lock': File exists.")).toBe('op.gitLocked');
    expect(classifyGitError('Author identity unknown')).toBe('op.identityMissing');
    expect(classifyGitError('pre-commit hook failed')).toBe('op.hookFailed');
    expect(classifyGitError("fatal: tag 'v1.0' already exists")).toBe('op.tagExists');
    expect(classifyGitError("error: The branch 'dev' is not fully merged.")).toBe('op.branchNotMerged');
    expect(classifyGitError('fatal: The current branch main has no upstream branch.')).toBe('op.noUpstream');
    expect(classifyGitError('You are not currently on a branch.')).toBe('op.detachedHead');
    expect(classifyGitError('error: you need to resolve your current index first')).toBe('op.resolveConflictsFirst');
    expect(classifyGitError('fatal: not a git repository (or any of the parent directories)')).toBe('op.notGitRepo');
    expect(classifyGitError("fatal: pathspec 'gone' did not match any file(s) known to git")).toBe('op.refNotFound');
    expect(classifyGitError("fatal: couldn't find remote ref feature/x")).toBe('op.refNotFound');
    expect(classifyGitError('error: No such file or directory')).toBe('op.fileNotFound');
    expect(classifyGitError('fatal: No space left on device')).toBe('op.diskFull');
    expect(classifyGitError('EACCES: permission denied')).toBe('op.permissionDenied');
    expect(classifyGitError('SSL certificate problem: unable to get local issuer certificate')).toBe('op.sslFailed');
    expect(classifyGitError('fatal: bad object HEAD')).toBe('op.repositoryCorrupt');
    expect(classifyGitError('fatal: refusing to merge unrelated histories')).toBe('op.notFastForward');
  });

  it('无法识别的错误应返回 null', () => {
    expect(classifyGitError('something totally unexpected')).toBeNull();
  });
});

describe('isTrackedDirtyCheckoutError', () => {
  it('已跟踪文件改动被拦截时可尝试智能签出', () => {
    expect(isTrackedDirtyCheckoutError(
      'Git 命令执行失败: checkout target\nerror: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.\nAborting',
    )).toBe(true);
  });

  it('未跟踪文件会被覆盖时不应尝试智能签出', () => {
    expect(isTrackedDirtyCheckoutError(
      'error: The following untracked working tree files would be overwritten by checkout:\n\tnew.txt\nPlease move or remove them before you switch branches.',
    )).toBe(false);
  });

  it('同时包含本地改动与未跟踪冲突时也不应尝试', () => {
    expect(isTrackedDirtyCheckoutError(
      'Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nThe following untracked working tree files would be overwritten by checkout:\n\tnew.txt',
    )).toBe(false);
  });

  it('无关错误返回 false', () => {
    expect(isTrackedDirtyCheckoutError('fatal: not a git repository')).toBe(false);
  });
});

describe('classifyCreateBranchError', () => {
  it('工作区有改动应提示先提交或暂存', () => {
    expect(classifyCreateBranchError('Your local changes would be overwritten by checkout'))
      .toBe('op.branchDirtyWorkingTree');
  });

  it('分支已存在', () => {
    expect(classifyCreateBranchError("fatal: a branch named 'dr' already exists")).toBe('op.branchExists');
  });

  it('分支名非法', () => {
    expect(classifyCreateBranchError("fatal: 'a b' is not a valid branch name")).toBe('op.branchInvalidName');
  });

  it('其他错误走通用文案', () => {
    expect(classifyCreateBranchError('boom')).toBe('op.branchCreateGeneric');
  });
  it('formatOperationError 对已知错误只展示友好文案并保留原文供复制', () => {
    const raw = 'Connection closed by UNKNOWN port 65535\nfatal: Could not read from remote repository.';
    expect(formatOperationError(raw, 'op.failed')).toEqual({
      message: '无法访问远程仓库，请检查网络、SSH 密钥/凭据和仓库地址',
      copy: { text: raw },
    });
    expect(formatOperationError('mystery', 'branch.loadFailed')).toEqual({
      message: '加载分支失败，请刷新面板后重试',
      copy: { text: 'mystery' },
    });
  });

  it('worktree 占用分支错误应解析路径并提示，同时保留完整日志', () => {
    const raw = "fatal: 'feature/x' is already used by worktree at '/tmp/wt-x'";
    expect(formatOperationError(raw, 'op.failed')).toEqual({
      message: expect.stringContaining('/tmp/wt-x'),
      copy: { text: raw },
    });
  });
});

describe('errorText', () => {
  it('Error 取 message', () => {
    expect(errorText(new Error('boom'))).toBe('boom');
  });

  it('非 Error 转字符串', () => {
    expect(errorText('plain string')).toBe('plain string');
    expect(errorText(42)).toBe('42');
  });
});

describe('showOperationError', () => {
  beforeEach(() => {
    setLocale('zh-CN');
    // 重置实现：mockRejectedValueOnce 用尽后返回值会变成 undefined
    toastMock.mockReset();
    toastMock.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('已知类型应使用友好归类文案，原文仅放入可复制内容', () => {
    showOperationError(new Error('CONFLICT in a.ts'), 'op.failed', '[test]', 'op_error');

    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      copy: { text: 'CONFLICT in a.ts' },
      dismiss: true,
      message: '存在合并冲突',
    }));
    // 归类文案打头，而不是兜底文案；原始 stderr 不再直接展示给用户
    const arg = toastMock.mock.calls.at(-1)![0] as { message: string };
    expect(arg.message).not.toContain('op.failed');
    expect(arg.message).not.toContain('CONFLICT in a.ts');
  });

  it('SSH 连接被关闭时展示友好提示，原文仅用于复制', () => {
    const raw = 'Connection closed by UNKNOWN port 65535\nfatal: Could not read from remote repository.';
    showOperationError(new Error(raw), 'op.failed', '[test]', 'op_error');

    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: '无法访问远程仓库，请检查网络、SSH 密钥/凭据和仓库地址',
      copy: { text: raw },
    }));
  });

  it('未知类型应使用兜底文案并附带原文', () => {
    showOperationError(new Error('mystery'), 'branch.loadFailed', '[test]', 'load_error');

    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: '加载分支失败，请刷新面板后重试',
      copy: { text: 'mystery' },
    }));
  });

  it('应写入带前缀与事件名的结构化日志', () => {
    showOperationError(new Error('boom'), 'op.failed', '[my-prefix]', 'my_event');

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('my_event'));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('[my-prefix]'));
  });

  it('toast 自身失败时不应抛出', async () => {
    toastMock.mockRejectedValueOnce(new Error('toast 通道不可用'));

    expect(() => showOperationError(new Error('boom'), 'op.failed', '[test]', 'x')).not.toThrow();
    // 等微任务队列冲刷，确认 catch 分支执行且未产生未处理拒绝
    await new Promise(r => setTimeout(r, 0));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('x_toast_error'));
  });

  it('toast 返回非 Promise 时不应崩溃（回归：CI 上 undefined.catch 报错）', () => {
    // 宿主实现或测试 mock 都可能返回非 Promise，不能直接调用 .catch
    toastMock.mockReturnValueOnce(undefined as never);

    expect(() => showOperationError(new Error('boom'), 'op.failed', '[test]', 'x')).not.toThrow();
  });
});
