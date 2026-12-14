/**
 * workspace-view 组件测试：默认选中、操作推进、轮询、提交与推送
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createInitialState, stateManager, getState, type WorkspaceStatus } from '../state';

vi.mock('../host', () => ({
  host: {
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue({ content: '' }),
    writeFile: vi.fn().mockResolvedValue({ written: true }),
    toast: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../components/file-dialogs', () => ({
  showTextDialog: vi.fn(),
}));

import { createWorkspaceView } from '../components/workspace-view';

const baseStatus: WorkspaceStatus = {
  currentBranch: 'main',
  hasCommits: true,
  upstream: 'origin/main',
  remotes: ['origin'],
  ahead: 0,
  behind: 0,
  staged: [{ path: 's.ts', status: 'modified', additions: 1, deletions: 0 }],
  unstaged: [
    { path: 'u1.ts', status: 'modified', additions: 2, deletions: 1 },
    { path: 'u2.ts', status: 'untracked' },
  ],
  conflicted: [],
};

function createService() {
  return {
    getWorkspaceStatus: vi.fn().mockResolvedValue(baseStatus),
    getWorkspaceDiff: vi.fn().mockResolvedValue({ path: 'u1.ts', additions: 1, deletions: 0, lines: [] }),
    stageFiles: vi.fn().mockResolvedValue({
      success: true,
      status: {
        ...baseStatus,
        staged: [...baseStatus.staged, baseStatus.unstaged[0]],
        unstaged: [baseStatus.unstaged[1]],
      },
    }),
    unstageFiles: vi.fn(),
    discardFiles: vi.fn(),
    stageAll: vi.fn(),
    unstageAll: vi.fn(),
    createCommit: vi.fn().mockResolvedValue({ hash: 'abcdef1234567890' }),
    push: vi.fn().mockResolvedValue(undefined),
  };
}

function createOptions(service: ReturnType<typeof createService>) {
  return {
    service: service as never,
    directory: '/repo',
    progress: { start: () => {}, done: () => {} },
    confirm: vi.fn().mockResolvedValue(true),
    alert: vi.fn(),
    toast: vi.fn(),
    onCommitted: vi.fn().mockResolvedValue(undefined),
  };
}

let disposers: Array<() => void> = [];

beforeEach(() => {
  stateManager.setState((state) => { Object.assign(state, createInitialState()); });
});

afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
  document.body.innerHTML = '';
  vi.useRealTimers();
});

/** 创建挂到 document.body 的容器，便于用 document.querySelector 断言 */
function mount(): { center: HTMLElement; preview: HTMLElement } {
  const center = document.createElement('div');
  const preview = document.createElement('div');
  document.body.append(center, preview);
  return { center, preview };
}

/** 创建视图并登记清理 */
function setup(service: ReturnType<typeof createService>, options = createOptions(service)) {
  const { center, preview } = mount();
  const view = createWorkspaceView(center, preview, options);
  disposers.push(view.dispose);
  return { view, options };
}

/** 填写 Subject 并触发 input */
function fillSubject(value: string): void {
  const subject = document.querySelector('[data-role="subject"]') as HTMLInputElement;
  subject.value = value;
  subject.dispatchEvent(new Event('input'));
}

describe('createWorkspaceView', () => {
  it('刷新后默认选中第一个未暂存文件并加载差异', async () => {
    const service = createService();
    const { view } = setup(service);

    await view.refreshNow();

    expect(getState().workspace.selected).toEqual({ path: 'u1.ts', section: 'unstaged' });
    expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'u1.ts', 'unstaged');
  });

  it('暂存后选中推进到同列表下一个文件', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('[data-path="u1.ts"] [data-action="toggle"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'u2.ts', section: 'unstaged' });
    });
    expect(service.stageFiles).toHaveBeenCalledWith('/repo', ['u1.ts']);
  });

  it('可见时轮询，setActive(false) 后停止', async () => {
    vi.useFakeTimers();
    const service = createService();
    const { view } = setup(service);

    view.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    const afterEnter = service.getWorkspaceStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.getWorkspaceStatus.mock.calls.length).toBeGreaterThan(afterEnter);

    view.setActive(false);
    const afterStop = service.getWorkspaceStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(9000);
    expect(service.getWorkspaceStatus.mock.calls.length).toBe(afterStop);
  });

  it('上一次状态请求未返回时轮询不叠加', async () => {
    vi.useFakeTimers();
    const service = createService();
    let resolveStatus: (value: WorkspaceStatus) => void = () => {};
    service.getWorkspaceStatus.mockImplementation(() => new Promise<WorkspaceStatus>((resolve) => {
      resolveStatus = resolve;
    }));
    const { view } = setup(service);

    view.setActive(true);
    await vi.advanceTimersByTimeAsync(9000);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(1);
    resolveStatus(baseStatus);
    await vi.advanceTimersByTimeAsync(0);
    view.setActive(false);
  });

  it('提交成功后清空表单并刷新历史', async () => {
    const service = createService();
    const { view, options } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(options.onCommitted).toHaveBeenCalled();
    });
    expect(getState().workspace.form).toEqual({ subject: '', body: '', amend: false });
    expect(service.createCommit).toHaveBeenCalledWith('/repo', { subject: '标题', body: '', amend: false });
  });

  it('提交失败时弹出错误且保留表单内容', async () => {
    const service = createService();
    service.createCommit.mockRejectedValue(new Error('hook boom'));
    const { view, options } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(options.alert).toHaveBeenCalled();
    });
    expect(options.alert.mock.calls[0]![0]).toContain('hook boom');
    expect(getState().workspace.form.subject).toBe('标题');
  });

  it('无 upstream 时确认后带 setUpstream 推送', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, upstream: null });
    const { view, options } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(service.push).toHaveBeenCalledWith('/repo', { remote: 'origin', branch: 'main', setUpstream: true });
    });
    expect(options.confirm).toHaveBeenCalled();
  });

  it('没有远程仓库时不弹 upstream 确认并提示', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, remotes: [], upstream: null });
    const { view, options } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(options.alert).toHaveBeenCalled();
    });
    expect(service.push).not.toHaveBeenCalled();
  });

  it('暂存中间项后推进到同列表的下一个文件', async () => {
    const service = createService();
    const three = {
      ...baseStatus,
      staged: [],
      unstaged: [
        { path: 'a.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 'b.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 'c.ts', status: 'modified', additions: 1, deletions: 0 },
      ],
    };
    service.getWorkspaceStatus.mockResolvedValue(three);
    service.stageFiles.mockResolvedValue({
      success: true,
      status: {
        ...three,
        staged: [three.unstaged[1]],
        unstaged: [three.unstaged[0], three.unstaged[2]],
      },
    });
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('[data-path="b.ts"] [data-action="toggle"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'c.ts', section: 'unstaged' });
    });
  });

  it('重命名文件取消暂存时同时传旧路径', async () => {
    const service = createService();
    const renamed = {
      ...baseStatus,
      staged: [{ path: 'b.txt', oldPath: 'a.txt', status: 'renamed', additions: 0, deletions: 0 }],
      unstaged: [],
    };
    service.getWorkspaceStatus.mockResolvedValue(renamed);
    service.unstageFiles.mockResolvedValue({ success: true, status: { ...renamed, staged: [], unstaged: [] } });
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('[data-path="b.txt"] [data-action="toggle"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.unstageFiles).toHaveBeenCalledWith('/repo', ['a.txt', 'b.txt']);
    });
  });

  it('已有 upstream 时按 upstream 的远程与分支推送', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      remotes: ['origin', 'upstream'],
      upstream: 'upstream/dev',
    });
    const { view } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(service.push).toHaveBeenCalledWith('/repo', { remote: 'upstream', branch: 'dev', setUpstream: false });
    });
  });

  it('分离 HEAD 时不推送并给出提示', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, currentBranch: 'HEAD', upstream: null });
    const { view, options } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(options.alert).toHaveBeenCalled();
    });
    expect(service.push).not.toHaveBeenCalled();
  });

  it('提交失败只展示 stderr 尾部 10 行', async () => {
    const service = createService();
    const lines = Array.from({ length: 20 }, (_, index) => `line-${index}`);
    service.createCommit.mockRejectedValue(new Error(lines.join('\n')));
    const { view, options } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(options.alert).toHaveBeenCalled();
    });
    const message = options.alert.mock.calls[0]![0] as string;
    expect(message).toContain('line-19');
    expect(message).not.toContain('line-0');
  });

  it('选中未跟踪文件后回填行数统计', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValue({ path: 'u2.ts', additions: 7, deletions: 0, lines: [] });
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('[data-path="u2.ts"]') as HTMLElement).click();
    await vi.waitFor(() => {
      const entry = getState().workspace.status?.unstaged.find(item => item.path === 'u2.ts');
      expect(entry?.additions).toBe(7);
    });
  });

  it('全部暂存后选中已暂存列表的第一个文件', async () => {
    const service = createService();
    const onlyUnstaged = {
      ...baseStatus,
      staged: [],
      unstaged: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0 }],
    };
    service.getWorkspaceStatus.mockResolvedValue(onlyUnstaged);
    service.stageAll.mockResolvedValue({
      success: true,
      status: {
        ...onlyUnstaged,
        staged: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0 }],
        unstaged: [],
      },
    });
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('[data-action="all"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'a.ts', section: 'staged' });
    });
    expect(service.stageAll).toHaveBeenCalledWith('/repo');
  });
});
