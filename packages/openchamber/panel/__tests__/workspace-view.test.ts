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

describe('createWorkspaceView', () => {
  it('刷新后默认选中第一个未暂存文件并加载差异', async () => {
    const service = createService();
    const { center, preview } = mount();
    const view = createWorkspaceView(center, preview, createOptions(service));
    disposers.push(view.dispose);

    await view.refreshNow();

    expect(getState().workspace.selected).toEqual({ path: 'u1.ts', section: 'unstaged' });
    expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'u1.ts', 'unstaged');
  });

  it('暂存后选中推进到同列表下一个文件', async () => {
    const service = createService();
    const { center, preview } = mount();
    const view = createWorkspaceView(center, preview, createOptions(service));
    disposers.push(view.dispose);
    await view.refreshNow();

    const toggle = document.querySelector('[data-path="u1.ts"] [data-action="toggle"]') as HTMLElement;
    toggle.click();

    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'u2.ts', section: 'unstaged' });
    });
    expect(service.stageFiles).toHaveBeenCalledWith('/repo', ['u1.ts']);
  });

  it('可见时轮询，setActive(false) 后停止', async () => {
    vi.useFakeTimers();
    const service = createService();
    const { center, preview } = mount();
    const view = createWorkspaceView(center, preview, createOptions(service));
    disposers.push(view.dispose);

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

  it('提交成功后清空表单并刷新历史', async () => {
    const service = createService();
    const options = createOptions(service);
    const { center, preview } = mount();
    const view = createWorkspaceView(center, preview, options);
    disposers.push(view.dispose);
    await view.refreshNow();

    const subject = document.querySelector('[data-role="subject"]') as HTMLInputElement;
    subject.value = '标题';
    subject.dispatchEvent(new Event('input'));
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
    const options = createOptions(service);
    const { center, preview } = mount();
    const view = createWorkspaceView(center, preview, options);
    disposers.push(view.dispose);
    await view.refreshNow();

    const subject = document.querySelector('[data-role="subject"]') as HTMLInputElement;
    subject.value = '标题';
    subject.dispatchEvent(new Event('input'));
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
    const options = createOptions(service);
    const { center, preview } = mount();
    const view = createWorkspaceView(center, preview, options);
    disposers.push(view.dispose);
    await view.refreshNow();

    const subject = document.querySelector('[data-role="subject"]') as HTMLInputElement;
    subject.value = '标题';
    subject.dispatchEvent(new Event('input'));
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(service.push).toHaveBeenCalledWith('/repo', { remote: 'origin', branch: 'main', setUpstream: true });
    });
    expect(options.confirm).toHaveBeenCalled();
  });

  it('没有远程仓库时不弹 upstream 确认并提示', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, remotes: [], upstream: null });
    const options = createOptions(service);
    const { center, preview } = mount();
    const view = createWorkspaceView(center, preview, options);
    disposers.push(view.dispose);
    await view.refreshNow();

    const subject = document.querySelector('[data-role="subject"]') as HTMLInputElement;
    subject.value = '标题';
    subject.dispatchEvent(new Event('input'));
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(options.alert).toHaveBeenCalled();
    });
    expect(service.push).not.toHaveBeenCalled();
  });
});
