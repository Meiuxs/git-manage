/**
 * workspace-view 组件测试：默认选中、操作推进、轮询、提交与推送
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createInitialState,
  stateManager,
  getState,
  setState,
  type WorkspaceStatus,
  NAV_DIFF_FILE_EVENT,
  NAV_DIFF_CHANGE_EVENT,
} from '../state';

vi.mock('../host', () => ({
  host: {
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue({ content: '' }),
    writeFile: vi.fn().mockResolvedValue({ written: true }),
    toast: vi.fn().mockResolvedValue(undefined),
    storage: {
      get: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
    },
  },
}));

vi.mock('../components/file-dialogs', () => ({
  showTextDialog: vi.fn(),
}));

import { createWorkspaceView } from '../components/workspace-view';
import { host } from '../host';
import { t } from '../i18n';
import { selectDiffOption, diffOptionChecked } from './diff-options-helpers';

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
    undoCommit: vi.fn().mockResolvedValue(undefined),
    push: vi.fn().mockResolvedValue(undefined),
    continueMerge: vi.fn().mockResolvedValue(undefined),
    abortMerge: vi.fn().mockResolvedValue(undefined),
    rebaseContinue: vi.fn().mockResolvedValue(undefined),
    rebaseAbort: vi.fn().mockResolvedValue(undefined),
    continueOperation: vi.fn().mockResolvedValue(undefined),
    abortOperation: vi.fn().mockResolvedValue({ success: true, status: baseStatus }),
    skipOperation: vi.fn().mockResolvedValue({ success: true, status: baseStatus }),
    resolveConflict: vi.fn().mockResolvedValue({ success: true, status: baseStatus }),
    getCommitDetail: vi.fn().mockResolvedValue({ message: '' }),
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
    onViewHistory: vi.fn(),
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

  it('focusFilter 聚焦有内容侧的筛选框；干净工作区安全无操作', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();

    // 分区折叠时 Ctrl+F 先展开再聚焦，避免静默无落点
    (document.querySelector('.gm-workspace-section--unstaged [data-action="toggle-section"]') as HTMLElement).click();
    expect(document.querySelector('.gm-workspace-section--unstaged .gm-workspace-section-list')).toBeNull();
    view.focusFilter();
    const input = document.activeElement as HTMLInputElement;
    expect(input.classList.contains('gm-workspace-filter')).toBe(true);
    expect(input.closest('.gm-workspace-section--unstaged')).not.toBeNull();
    expect(
      document.querySelector('.gm-workspace-section--unstaged [data-action="toggle-section"]')?.getAttribute('aria-expanded'),
    ).toBe('true');

    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, staged: [], unstaged: [] });
    await view.refreshNow();
    expect(() => view.focusFilter()).not.toThrow();
  });

  it('忽略未跟踪文件：即时隐藏列表与大窗口条目，显示提示并可一键恢复', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    expect(document.querySelector('[data-path="u2.ts"]')).not.toBeNull();
    const callsBefore = service.getWorkspaceStatus.mock.calls.length;

    setState(s => { s.ignoreUntrackedFiles = true; });
    expect(document.querySelector('.gm-workspace-section--unstaged [data-path="u2.ts"]')).toBeNull();
    expect(document.querySelector('.gm-workspace-section--unstaged [data-path="u1.ts"]')).not.toBeNull();
    expect(document.querySelector('.gm-workspace-section--staged [data-path="s.ts"]')).not.toBeNull();
    // 切换偏好即时生效，不需要重新请求服务
    expect(service.getWorkspaceStatus.mock.calls.length).toBe(callsBefore);
    const hint = document.querySelector('[data-role="ignore-untracked-hint"]') as HTMLElement;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain(t('workspace.ignoredUntracked', { n: 1 }));

    // 本地更改大窗口同样不包含被忽略的未跟踪文件
    (document.querySelector('.gm-workspace-diff-preview [data-action="expand"]') as HTMLElement).click();
    const windowEl = document.getElementById('git-file-diff-window') as HTMLElement;
    expect(windowEl).not.toBeNull();
    expect(windowEl.querySelector('[data-key="unstaged:u2.ts"]')).toBeNull();
    expect(windowEl.querySelector('[data-key="unstaged:u1.ts"]')).not.toBeNull();
    (windowEl.querySelector('[data-action="close"]') as HTMLElement).click();

    // 一键恢复：重新显示未跟踪文件并隐藏提示
    (hint.querySelector('[data-action="show-untracked-files"]') as HTMLElement).click();
    expect(getState().ignoreUntrackedFiles).toBe(false);
    expect(document.querySelector('.gm-workspace-section--unstaged [data-path="u2.ts"]')).not.toBeNull();
    expect((document.querySelector('[data-role="ignore-untracked-hint"]') as HTMLElement).hidden).toBe(true);
  });

  it('忽略未跟踪文件后只要还有未跟踪改动就仍显示干净态与忽略提示', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [],
      unstaged: [{ path: 'only-untracked.ts', status: 'untracked' }],
    });
    setState(s => { s.ignoreUntrackedFiles = true; });
    const { view } = setup(service);

    const status = await view.refreshNow();
    expect(status?.unstaged).toEqual([]);
    expect(getState().workspace.status?.unstaged).toEqual([]);
    const clean = document.querySelector('.gm-workspace-clean') as HTMLElement;
    expect(clean.hidden).toBe(false);
    const hint = document.querySelector('[data-role="ignore-untracked-hint"]') as HTMLElement;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain(t('workspace.ignoredUntracked', { n: 1 }));
  });

  it('忽略未跟踪文件时「全部暂存」只暂存可见的已跟踪文件，不调用 stageAll', async () => {
    const service = createService();
    service.stageFiles.mockResolvedValue({
      success: true,
      status: {
        ...baseStatus,
        staged: [...baseStatus.staged, baseStatus.unstaged[0]],
        unstaged: [baseStatus.unstaged[1]],
      },
    });
    setState(s => { s.ignoreUntrackedFiles = true; });
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('.gm-workspace-section--unstaged [data-action="all"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.stageFiles).toHaveBeenCalledWith('/repo', ['u1.ts']);
    });
    expect(service.stageAll).not.toHaveBeenCalled();
    // 操作返回的新状态仍过滤掉隐藏的未跟踪文件
    expect(document.querySelector('.gm-workspace-section--unstaged [data-path="u2.ts"]')).toBeNull();
  });

  it('按条目是否为空切换分区空态类', async () => {
    const service = createService();
    const { view } = setup(service);
    const unstaged = document.querySelector('.gm-workspace-section--unstaged') as HTMLElement;
    const staged = document.querySelector('.gm-workspace-section--staged') as HTMLElement;
    // 初始尚无状态，两个分区都为空
    expect(unstaged.classList.contains('gm-workspace-section--empty')).toBe(true);
    expect(staged.classList.contains('gm-workspace-section--empty')).toBe(true);

    await view.refreshNow();
    expect(unstaged.classList.contains('gm-workspace-section--empty')).toBe(false);
    expect(staged.classList.contains('gm-workspace-section--empty')).toBe(false);
  });

  it('双侧都有改动时显示分隔条并默认均分，可键盘调整与双击复位，单侧为空时隐藏', async () => {
    const service = createService();
    const { view } = setup(service);
    const resizer = document.querySelector('.gm-workspace-resizer') as HTMLElement;
    const unstaged = document.querySelector('.gm-workspace-section--unstaged') as HTMLElement;
    const staged = document.querySelector('.gm-workspace-section--staged') as HTMLElement;
    expect(resizer.hidden).toBe(true);
    expect(resizer.getAttribute('aria-orientation')).toBe('horizontal');

    await view.refreshNow();
    expect(resizer.hidden).toBe(false);
    expect(unstaged.style.flex).toContain('50.00%');
    expect(staged.style.flex).toBe('1 1 0px');

    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(unstaged.style.flex).toContain('45.00%');
    resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(unstaged.style.flex).toContain('50.00%');

    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, staged: [] });
    await view.refreshNow();
    expect(resizer.hidden).toBe(true);
    expect(unstaged.style.flex).toBe('');
    expect(staged.style.flex).toBe('');
  });

  it('切换树状/列表模式在两个分区保持一致', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [{ path: 'staged/dir/s.ts', status: 'modified', additions: 1, deletions: 0 }],
      unstaged: [
        { path: 'nested/u1.ts', status: 'modified', additions: 2, deletions: 1 },
        { path: 'u2.ts', status: 'untracked' },
      ],
    });
    const { view } = setup(service);
    await view.refreshNow();
    // 文件数 ≤ 8 时默认自动扁平，不渲染目录行
    expect(document.querySelectorAll('.gm-workspace-dir').length).toBe(0);
    expect(
      document.querySelector('.gm-workspace-section--unstaged [data-view="flat"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    (document.querySelector('.gm-workspace-section--unstaged [data-view="tree"]') as HTMLButtonElement).click();
    expect(document.querySelectorAll('.gm-workspace-dir').length).toBeGreaterThan(0);
    expect(
      document.querySelector('.gm-workspace-section--staged [data-view="tree"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    (document.querySelector('.gm-workspace-section--unstaged [data-view="flat"]') as HTMLButtonElement).click();
    expect(document.querySelectorAll('.gm-workspace-dir').length).toBe(0);
    expect(
      document.querySelector('.gm-workspace-section--staged [data-view="flat"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    const stagedRow = document.querySelector('.gm-workspace-section--staged [data-path="staged/dir/s.ts"]') as HTMLElement;
    expect(stagedRow.querySelector('.gm-file-path-name')?.textContent).toBe('s.ts');
    expect(stagedRow.querySelector('.gm-file-path-dir')?.textContent).toBe('staged/dir');
    expect(stagedRow.getAttribute('title')).toBe('staged/dir/s.ts');
    expect(stagedRow.style.paddingLeft).toBe('10px');
  });

  it('单侧为空时不显示「工作区是干净的」，整个工作区干净时才显示', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, staged: [] });
    const { view } = setup(service);
    await view.refreshNow();
    expect(document.querySelector('.gm-workspace-section--staged .gm-workspace-empty')).toBeNull();

    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, staged: [], unstaged: [] });
    await view.refreshNow();
    expect(document.querySelector('.gm-workspace-section--unstaged .gm-workspace-empty')?.textContent)
      .toBe('工作区是干净的');
    // 空工作区的预览空态不再显示无意义的 +0 -0 合计
    expect(document.querySelector('.gm-workspace-diff-total')).toBeNull();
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

  it('状态无变化时轮询指数退避（最长 30s），有变化恢复 3s', async () => {
    vi.useFakeTimers();
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue(baseStatus);
    const { view } = setup(service);

    view.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(1);

    // 第一次轮询（3s）无变化：下一次退避到 6s
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5999);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(3);

    // 第三次轮询后间隔已退避到 12s；此时状态变化，下一次刷新后恢复 3s
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, ahead: 1 });
    await vi.advanceTimersByTimeAsync(12000);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(5);
    view.setActive(false);
  });

  it('窗口失焦时暂停轮询，重新聚焦后立即刷新', async () => {
    vi.useFakeTimers();
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue(baseStatus);
    const { view } = setup(service);

    view.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('blur'));
    await vi.advanceTimersByTimeAsync(9000);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(500);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(2);
    view.setActive(false);
  });

  it('首屏探测刚刷新过状态时 setActive 复用结果，不重复请求', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue(baseStatus);
    const { view } = setup(service);

    await view.refreshNow();
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(1);
    view.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(1);
    // 3s 后正常进入轮询
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(2);
    view.setActive(false);
  });

  it('大改动集条目缺省统计时，打开差异后回填列表与合计', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [],
      unstaged: [{ path: 'u1.ts', status: 'modified' }],
    });
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'u1.ts',
      status: 'modified',
      additions: 5,
      deletions: 2,
      lines: [],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(getState().workspace.status?.unstaged[0]?.additions).toBe(5);
    });
    expect(getState().workspace.status?.unstaged[0]?.deletions).toBe(2);
  });

  it('重命名条目加载 staged 差异时透传 oldPath，避免全量 status 反查', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [{ path: 'renamed.txt', oldPath: 'a.txt', status: 'renamed' }],
      unstaged: [],
    });
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'renamed.txt',
      oldPath: 'a.txt',
      status: 'renamed',
      additions: 0,
      deletions: 0,
      lines: [],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'renamed.txt', 'staged', 'a.txt');
    });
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

  it('没有远程仓库时禁用「提交并推送」并说明原因，普通提交仍可用', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, remotes: [], upstream: null });
    const { view, options } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    const pushButton = document.querySelector('[data-action="commit-push"]') as HTMLButtonElement;
    expect(pushButton.disabled).toBe(true);
    expect(pushButton.title).toBe('未配置远程仓库');
    expect(document.querySelector('.gm-commit-hint')?.textContent).toContain('未配置远程仓库');
    (document.querySelector('[data-action="commit"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(options.onCommitted).toHaveBeenCalled();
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
      expect(service.push).toHaveBeenCalledWith('/repo', { remote: 'upstream', branch: 'dev', localBranch: 'main', setUpstream: false });
    });
  });

  it('远程名含 / 时按最长远程名前缀边界匹配 upstream', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      remotes: ['origin', 'origin/team'],
      upstream: 'origin/team/dev',
    });
    const { view } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(service.push).toHaveBeenCalledWith('/repo', { remote: 'origin/team', branch: 'dev', localBranch: 'main', setUpstream: false });
    });
  });

  it('分离 HEAD 时禁用「提交并推送」并说明原因', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, currentBranch: 'HEAD', upstream: null });
    const { view } = setup(service);
    await view.refreshNow();

    fillSubject('标题');
    const pushButton = document.querySelector('[data-action="commit-push"]') as HTMLButtonElement;
    expect(pushButton.disabled).toBe(true);
    expect(pushButton.title).toBe('当前处于分离 HEAD：推送前请先切换到分支或新建分支');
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
    // 未跟踪文件在预览标题里按新增色着色，与列表一致
    expect(document.querySelector('.gm-file-diff-preview-title .gm-file-diff-status')?.className)
      .toContain('gm-file-diff-status-add');
  });

  it('轮询返回的新状态保留已回填的未跟踪文件统计', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValue({ path: 'u2.ts', additions: 7, deletions: 0, lines: [] });
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('[data-path="u2.ts"]') as HTMLElement).click();
    await vi.waitFor(() => {
      const entry = getState().workspace.status?.unstaged.find(item => item.path === 'u2.ts');
      expect(entry?.additions).toBe(7);
    });

    // 模拟轮询：core 返回的未跟踪条目没有 numstat
    await view.refreshNow();
    const entry = getState().workspace.status?.unstaged.find(item => item.path === 'u2.ts');
    expect(entry?.additions).toBe(7);
    expect(entry?.deletions).toBe(0);
    expect(document.querySelector('[data-path="u2.ts"] .gm-file-diff-additions')).toBeNull();
    expect(document.querySelector('.gm-file-diff-preview-title .gm-file-diff-additions')?.textContent).toBe('+7');
  });

  it('连续 3 次刷新失败显示提示条，恢复成功后隐藏', async () => {
    const service = createService();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      service.getWorkspaceStatus
        .mockRejectedValueOnce(new Error('boom'))
        .mockRejectedValueOnce(new Error('boom'))
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(baseStatus);
      const { view } = setup(service);
      const bar = () => document.querySelector('.gm-workspace-refresh-error') as HTMLElement;
      expect(bar().hidden).toBe(true);

      await view.refreshNow();
      await view.refreshNow();
      expect(bar().hidden).toBe(true);

      await view.refreshNow();
      expect(bar().hidden).toBe(false);
      expect(bar().textContent).toContain('重试');

      await view.refreshNow();
      expect(bar().hidden).toBe(true);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('差异加载失败显示错误与重试按钮，重试成功后恢复差异', async () => {
    const service = createService();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      service.getWorkspaceDiff.mockRejectedValueOnce(new Error('diff boom'));
      const { view } = setup(service);
      await view.refreshNow();

      await vi.waitFor(() => {
        expect(document.querySelector('.gm-workspace-diff-error')).not.toBeNull();
      });
      expect(getState().workspace.diffError).toBe(true);
      expect(document.querySelector('.gm-workspace-diff-message')).toBeNull();
      expect(document.querySelector('.gm-workspace-diff-error')?.textContent).toContain('重试');

      service.getWorkspaceDiff.mockResolvedValueOnce({
        path: 'u1.ts',
        additions: 1,
        deletions: 0,
        lines: [{ type: 'add', content: 'retried', newLine: 1 }],
      });
      (document.querySelector('.gm-workspace-diff-retry') as HTMLButtonElement).click();
      await vi.waitFor(() => {
        expect(document.querySelector('.gm-workspace-diff-error')).toBeNull();
        expect(document.querySelector('.gm-workspace-diff-content')?.textContent).toContain('retried');
      });
      expect(getState().workspace.diffError).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('轮询发现统计变化时静默刷新差异，不闪加载态', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValueOnce({
      path: 'u1.ts',
      additions: 2,
      deletions: 1,
      lines: [{ type: 'add', content: 'old line', newLine: 1 }],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(document.querySelector('.gm-workspace-diff-content')?.textContent).toContain('old line');
    });

    let resolveNext!: (value: unknown) => void;
    service.getWorkspaceDiff.mockReturnValueOnce(new Promise<unknown>((resolve) => { resolveNext = resolve; }));
    service.getWorkspaceStatus.mockResolvedValueOnce({
      ...baseStatus,
      unstaged: [
        { path: 'u1.ts', status: 'modified', additions: 3, deletions: 1 },
        baseStatus.unstaged[1]!,
      ],
    });
    await view.refreshNow();
    // 请求尚未返回时：不出现加载态，旧差异仍可见
    expect(getState().workspace.diffLoading).toBe(false);
    expect(document.querySelector('.gm-workspace-diff-loading')).toBeNull();
    expect(document.querySelector('.gm-workspace-diff-content')?.textContent).toContain('old line');

    resolveNext({
      path: 'u1.ts',
      additions: 3,
      deletions: 1,
      lines: [{ type: 'add', content: 'new line', newLine: 1 }],
    });
    await vi.waitFor(() => {
      expect(document.querySelector('.gm-workspace-diff-content')?.textContent).toContain('new line');
    });
    expect(service.getWorkspaceDiff).toHaveBeenCalledTimes(2);
  });

  it('静默刷新失败时保留已有差异，不显示错误态', async () => {
    const service = createService();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      service.getWorkspaceDiff.mockResolvedValueOnce({
        path: 'u1.ts',
        additions: 2,
        deletions: 1,
        lines: [{ type: 'add', content: 'keep me', newLine: 1 }],
      });
      const { view } = setup(service);
      await view.refreshNow();
      await vi.waitFor(() => {
        expect(document.querySelector('.gm-workspace-diff-content')?.textContent).toContain('keep me');
      });

      service.getWorkspaceDiff.mockRejectedValueOnce(new Error('poll diff boom'));
      service.getWorkspaceStatus.mockResolvedValueOnce({
        ...baseStatus,
        unstaged: [
          { path: 'u1.ts', status: 'modified', additions: 3, deletions: 1 },
          baseStatus.unstaged[1]!,
        ],
      });
      await view.refreshNow();
      await vi.waitFor(() => {
        expect(service.getWorkspaceDiff).toHaveBeenCalledTimes(2);
      });
      expect(getState().workspace.diffError).toBe(false);
      expect(document.querySelector('.gm-workspace-diff-error')).toBeNull();
      expect(document.querySelector('.gm-workspace-diff-content')?.textContent).toContain('keep me');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('存在进行中的合并时展示横幅，可继续合并或确认后放弃', async () => {
    const service = createService();
    const mergeStatus: WorkspaceStatus = {
      ...baseStatus,
      operation: 'merge',
      staged: [],
      unstaged: [{ path: 'u1.ts', status: 'conflicted', additions: 0, deletions: 0 }],
      conflicted: ['u1.ts'],
    };
    service.getWorkspaceStatus.mockResolvedValue(mergeStatus);
    service.getWorkspaceDiff.mockResolvedValue({ path: 'u1.ts', additions: 0, deletions: 0, lines: [] });
    const { view, options } = setup(service);

    await view.refreshNow();
    const banner = document.querySelector('.gm-workspace-operation') as HTMLElement;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('合并进行中');
    expect(banner.dataset.operation).toBe('merge');

    (banner.querySelector('[data-action="op-continue"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(service.continueOperation).toHaveBeenCalledWith('/repo', 'merge');
    });
    await vi.waitFor(() => {
      expect(getState().workspace.busy).toBe(false);
    });

    (document.querySelector('[data-action="op-abort"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(service.abortOperation).toHaveBeenCalledWith('/repo', 'merge');
    });
    expect(options.confirm).toHaveBeenCalledWith(expect.stringContaining('放弃当前操作'), true);
  });

  it('进行中的变基横幅使用变基文案并调用 rebase 继续/放弃接口', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      operation: 'rebase',
      conflicted: [],
    });
    const { view, options } = setup(service);
    await view.refreshNow();

    const banner = document.querySelector('.gm-workspace-operation') as HTMLElement;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('变基进行中');
    expect((banner.querySelector('[data-action="op-continue"]') as HTMLButtonElement).textContent).toBe('继续变基');

    (banner.querySelector('[data-action="op-continue"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(service.continueOperation).toHaveBeenCalledWith('/repo', 'rebase');
    });
    await vi.waitFor(() => {
      expect(getState().workspace.busy).toBe(false);
    });

    options.confirm.mockResolvedValueOnce(false);
    (document.querySelector('[data-action="op-abort"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(options.confirm).toHaveBeenCalledWith(expect.stringContaining('放弃当前操作'), true);
    });
    expect(service.abortOperation).not.toHaveBeenCalled();
  });

  it('勾选 Amend 且表单为空时自动回填 HEAD 提交信息', async () => {
    const service = createService();
    service.getCommitDetail.mockResolvedValue({ message: 'feat: head title\n\nbody line\n' });
    const { view } = setup(service);
    await view.refreshNow();

    const amend = document.querySelector('input[data-role="amend"]') as HTMLInputElement;
    amend.click();

    await vi.waitFor(() => {
      expect((document.querySelector('[data-role="subject"]') as HTMLInputElement).value).toBe('feat: head title');
    });
    expect((document.querySelector('[data-role="body"]') as HTMLTextAreaElement).value).toBe('body line');
    expect(getState().workspace.form).toEqual({ subject: 'feat: head title', body: 'body line', amend: true });
    expect(service.getCommitDetail).toHaveBeenCalledWith('/repo', 'HEAD');
  });

  it('表单已有内容时勾选 Amend 不覆盖用户输入', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    fillSubject('my pending message');

    (document.querySelector('input[data-role="amend"]') as HTMLInputElement).click();
    await vi.waitFor(() => {
      expect(getState().workspace.form.amend).toBe(true);
    });
    expect((document.querySelector('[data-role="subject"]') as HTMLInputElement).value).toBe('my pending message');
    expect(service.getCommitDetail).not.toHaveBeenCalled();
  });

  it('创建时读取该仓库草稿并回填表单', async () => {
    vi.mocked(host.storage.get).mockResolvedValueOnce({
      subject: 'draft subject',
      body: 'draft body',
      amend: false,
    });
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect((document.querySelector('[data-role="subject"]') as HTMLInputElement).value).toBe('draft subject');
    });
    expect((document.querySelector('[data-role="body"]') as HTMLTextAreaElement).value).toBe('draft body');
    expect(getState().workspace.form.subject).toBe('draft subject');
  });

  it('输入提交信息后防抖保存草稿到扩展存储', async () => {
    vi.mocked(host.storage.get).mockResolvedValue(undefined);
    vi.mocked(host.storage.set).mockClear();
    vi.useFakeTimers();
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    fillSubject('persist me');
    vi.advanceTimersByTime(300);
    expect(host.storage.set).toHaveBeenCalledWith(
      expect.stringContaining('draft:'),
      { subject: 'persist me', body: '', amend: false },
    );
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

  it('工作区工具栏刷新按钮应重新拉取状态并禁用防重复', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    const before = service.getWorkspaceStatus.mock.calls.length;
    const btn = document.querySelector('[data-action="workspace-refresh"]') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.title).toBe('刷新');
    btn.click();
    await vi.waitFor(() => {
      expect(service.getWorkspaceStatus.mock.calls.length).toBe(before + 1);
    });
  });

  it('工作区干净态应展示下一步入口并可切回所有提交', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, staged: [], unstaged: [], conflicted: [] });
    const { view, options } = setup(service);
    await view.refreshNow();

    const clean = document.querySelector('.gm-workspace-clean') as HTMLElement;
    expect(clean.hidden).toBe(false);
    expect(clean.textContent).toContain('没有需要提交的更改');
    const viewHistory = clean.querySelector('[data-action="view-history"]') as HTMLElement;
    expect(viewHistory).toBeTruthy();
    viewHistory.click();
    expect(options.onViewHistory).toHaveBeenCalledTimes(1);
  });

  it('提交成功通知卡片应支持撤销提交', async () => {
    const service = createService();
    const { view, options } = setup(service);
    await view.refreshNow();
    fillSubject('标题');
    (document.querySelector('[data-action="commit"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(document.getElementById('git-commit-notify')).toBeTruthy();
    });
    const card = document.getElementById('git-commit-notify')!;
    expect(card.textContent).toContain('已提交');
    (card.querySelector('button') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.undoCommit).toHaveBeenCalledWith('/repo', 'abcdef1234567890');
      expect(options.onCommitted.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    expect(document.getElementById('git-commit-notify')).toBeNull();
  });

  it('提交对话框展示将提交的已暂存文件清单', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    (document.querySelector('[data-action="open-commit"]') as HTMLButtonElement).click();

    const files = document.querySelector('.gm-commit-dialog-files') as HTMLElement;
    expect(files.textContent).toContain(t('workspace.commitFilesSummary', { n: 1 }));
    expect(files.querySelectorAll('.gm-commit-files-item')).toHaveLength(1);
    expect(files.textContent).toContain('s.ts');
  });

  it('提交并推送被拒时展示带恢复动作的通知，不再只弹纯错误提示', async () => {
    const service = createService();
    const pull = vi.fn().mockResolvedValue(undefined);
    Object.assign(service, { pull });
    service.push.mockRejectedValueOnce(new Error('! [rejected] main -> main (non-fast-forward)'));
    const { view, options } = setup(service);
    await view.refreshNow();
    fillSubject('标题');
    (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();

    await vi.waitFor(() => {
      expect(document.getElementById('git-push-recovery-notify')).toBeTruthy();
    });
    expect(options.alert).not.toHaveBeenCalled();
    const card = document.getElementById('git-push-recovery-notify')!;
    expect(card.textContent).toContain(t('workspace.pushRejected'));
    const pullButton = Array.from(card.querySelectorAll('button'))
      .find(btn => btn.textContent === t('branch.pull')) as HTMLButtonElement;
    expect(pullButton).toBeTruthy();
    pullButton.click();
    await vi.waitFor(() => {
      expect(pull).toHaveBeenCalledWith('/repo');
    });
    await vi.waitFor(() => {
      expect(document.getElementById('git-push-recovery-notify')).toBeNull();
    });
  });

  it('外部状态变化使选中文件跨区移动时保持同路径选中并加载新区差异', async () => {
    const service = createService();
    const moved: WorkspaceStatus = {
      ...baseStatus,
      staged: [...baseStatus.staged, baseStatus.unstaged[0]!],
      unstaged: [baseStatus.unstaged[1]!],
    };
    service.getWorkspaceStatus.mockResolvedValueOnce(baseStatus).mockResolvedValue(moved);
    const { view } = setup(service);
    await view.refreshNow();
    expect(getState().workspace.selected).toEqual({ path: 'u1.ts', section: 'unstaged' });

    await view.refreshNow();
    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'u1.ts', section: 'staged' });
      const lastCall = vi.mocked(service.getWorkspaceDiff).mock.calls.at(-1);
      expect(lastCall?.[1]).toBe('u1.ts');
      expect(lastCall?.[2]).toBe('staged');
    });
  });

  it('切换忽略空白会以 ignoreWhitespace 重新获取当前文件差异', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'u1.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'line', newLine: 1 }],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-action="diff-options"]')).toBeTruthy();
    });

    expect(diffOptionChecked(document, 'ignore')).toBe(false);
    selectDiffOption(document, 'ignore');
    await vi.waitFor(() => {
      expect(getState().diffIgnoreWhitespace).toBe(true);
      expect(service.getWorkspaceDiff).toHaveBeenLastCalledWith(
        '/repo', 'u1.ts', 'unstaged', undefined, true,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-action="diff-options"]')).toBeTruthy();
    });
    expect(diffOptionChecked(document, 'ignore')).toBe(true);
  });

  it('切换忽略空白时选项菜单保持打开并刷新勾选态', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'u1.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'line', newLine: 1 }],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-action="diff-options"]')).toBeTruthy();
    });

    const trigger = document.querySelector('[data-action="diff-options"]') as HTMLButtonElement;
    trigger.click();
    const menu = document.getElementById('git-dropdown-menu')!;
    menu.querySelector('[data-id="ignore"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('git-dropdown-menu')).toBe(menu);

    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenLastCalledWith(
        '/repo', 'u1.ts', 'unstaged', undefined, true,
      );
      expect(document.querySelector('[data-action="diff-options"]')).toBe(trigger);
    });
    expect(document.getElementById('git-dropdown-menu')).toBe(menu);
    expect(menu.querySelector('[data-id="ignore"] .gm-dropdown-check svg')).toBeTruthy();

    trigger.click();
    expect(document.getElementById('git-dropdown-menu')).toBeNull();
  });

  it('支持预览按钮与 Alt+↑/↓ 事件在文件间快捷跳转', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'u1.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'line', newLine: 1 }],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-action="next-file"]')).toBeTruthy();
      expect(document.querySelector('.gm-workspace-diff-preview [data-role="file-count"]')?.textContent).toContain('1/3');
    });
    expect(document.querySelector('.gm-workspace-diff-preview [data-action="prev-file"]')?.textContent).toBe('');
    expect(document.querySelector('.gm-workspace-diff-preview [data-action="next-file"]')?.textContent).toBe('');
    expect(document.querySelector('.gm-workspace-diff-preview [data-action="prev-file"] svg')).toBeTruthy();
    expect(document.querySelector('.gm-workspace-diff-preview [data-action="next-file"] svg')).toBeTruthy();

    view.setActive(true);
    (document.querySelector('[data-action="next-file"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'u2.ts', section: 'unstaged' });
      expect(document.querySelector('.gm-workspace-diff-preview [data-role="file-count"]')?.textContent).toContain('2/3');
    });

    window.dispatchEvent(new CustomEvent(NAV_DIFF_FILE_EVENT, { detail: { delta: -1 } }));
    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'u1.ts', section: 'unstaged' });
      expect(document.querySelector('.gm-workspace-diff-preview [data-role="file-count"]')?.textContent).toContain('1/3');
    });
  });

  it('↑/↓ 与 F7/Shift+F7 在文件内逐处跳转，首尾越界后切到相邻有更改文件并跳过空差异文件', async () => {
    const service = createService();
    const multiLines = [
      { type: 'add' as const, content: 'first', newLine: 1 },
      { type: 'context' as const, content: 'ctx', oldLine: 1, newLine: 2 },
      { type: 'add' as const, content: 'second', newLine: 3 },
    ];
    service.getWorkspaceDiff.mockImplementation(async (_dir: string, path: string) => {
      if (path === 'u2.ts') return { path, additions: 0, deletions: 0, lines: [] };
      return { path, additions: 2, deletions: 0, lines: multiLines };
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(document.querySelector('.gm-workspace-diff-preview [data-action="next-change"]')).toBeTruthy();
      expect(document.querySelector('.gm-workspace-diff-preview [data-diff-change-start]')).toBeTruthy();
    });
    const nav = document.querySelector('.gm-workspace-diff-preview .gm-diff-change-nav') as HTMLElement;
    const activeChange = (root: ParentNode): string | null => {
      const current = root.querySelector<HTMLElement>('.gm-diff-change-current');
      return current ? current.getAttribute('data-diff-change') : null;
    };
    // 预览每次整块重绘会更换根节点，断言时始终取当前文档中的节点
    const previewRoot = () => document.querySelector('.gm-workspace-diff-preview') as HTMLElement;
    const fileCount = () => previewRoot().querySelector('[data-role="file-count"]')?.textContent ?? '';
    expect(nav.querySelector('[data-role="change-count"]')).toBeNull();
    expect(fileCount()).toContain('1/3');

    // 非当前视图不响应全局按键
    const inactiveEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true });
    window.dispatchEvent(inactiveEvent);
    expect(inactiveEvent.defaultPrevented).toBe(false);
    expect(activeChange(previewRoot())).toBeNull();

    view.setActive(true);
    const nextEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true });
    window.dispatchEvent(nextEvent);
    expect(nextEvent.defaultPrevented).toBe(true);
    expect(activeChange(previewRoot())).toBe('0');
    // ↑/↓ 按钮在文件内移动到下一处/上一处
    (nav.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    expect(activeChange(previewRoot())).toBe('1');
    const prevEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: -1 }, cancelable: true });
    window.dispatchEvent(prevEvent);
    expect(prevEvent.defaultPrevented).toBe(true);
    expect(activeChange(previewRoot())).toBe('0');
    expect(getState().workspace.selected).toEqual({ path: 'u1.ts', section: 'unstaged' });

    // 在第一处继续向上：按 [u1, u2, s] 顺序回到上一个有更改文件 s.ts（已暂存）的最后一处
    window.dispatchEvent(new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: -1 }, cancelable: true }));
    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 's.ts', section: 'staged' });
      expect(activeChange(previewRoot())).toBe('1');
      expect(fileCount()).toContain('3/3');
    });

    // 在 s.ts 最后一处继续向下：回绕到 u1.ts 第一处
    window.dispatchEvent(new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true }));
    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 'u1.ts', section: 'unstaged' });
      expect(activeChange(previewRoot())).toBe('0');
      expect(fileCount()).toContain('1/3');
    });
    window.dispatchEvent(new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true }));
    expect(activeChange(previewRoot())).toBe('1');

    // 在 u1.ts 最后一处继续向下：跳过无逐行更改的 u2.ts，落到 s.ts 第一处
    (nav.querySelector('[data-action="next-change"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(getState().workspace.selected).toEqual({ path: 's.ts', section: 'staged' });
      expect(activeChange(previewRoot())).toBe('0');
      expect(fileCount()).toContain('3/3');
    });

    // 大窗口打开时由大窗口接管，底层预览不再随 F7 前进
    (document.querySelector('.gm-workspace-diff-preview [data-action="expand"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelector('#git-file-diff-window [data-diff-change-start]')).toBeTruthy();
    });
    const bigNav = document.querySelector('#git-file-diff-window .gm-diff-change-nav') as HTMLElement;
    const bigContent = document.querySelector('#git-file-diff-window [data-role="content"]') as HTMLElement;
    expect(bigNav.querySelector('[data-role="change-count"]')).toBeNull();
    expect(activeChange(bigContent)).toBeNull();
    const bigEvent = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true });
    window.dispatchEvent(bigEvent);
    expect(bigEvent.defaultPrevented).toBe(true);
    expect(activeChange(bigContent)).toBe('0');
    expect(activeChange(previewRoot())).toBe('0');

    // 关闭大窗口后恢复由工作区预览响应（同一文件内从第一处到第二处）
    (document.querySelector('#git-file-diff-window [data-action="close"]') as HTMLElement).click();
    expect(document.getElementById('git-file-diff-window')).toBeNull();
    const afterClose = new CustomEvent(NAV_DIFF_CHANGE_EVENT, { detail: { delta: 1 }, cancelable: true });
    window.dispatchEvent(afterClose);
    expect(afterClose.defaultPrevented).toBe(true);
    expect(activeChange(previewRoot())).toBe('1');
  });


  it('暂存失败时友好提示并传完整原始日志供复制', async () => {
    const service = createService();
    service.stageFiles.mockRejectedValueOnce(new Error('fatal: no space left on device'));
    const { view, options } = setup(service);
    await view.refreshNow();

    (document.querySelector('[data-action="toggle"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(options.toast).toHaveBeenCalledWith(
        'error',
        expect.stringContaining('磁盘空间不足'),
        { text: 'fatal: no space left on device' },
      );
    });
  });

  it('未跟踪二进制文件加载差异后隐藏编辑源文件入口，右键菜单也不再出现', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [],
      unstaged: [{ path: 'logo.zip', status: 'untracked' }],
    });
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'logo.zip',
      status: 'untracked',
      additions: 0,
      deletions: 0,
      lines: [],
      binary: true,
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(getState().workspace.diff?.binary).toBe(true);
    });
    expect(document.querySelector('.gm-file-diff-preview-title [data-action="edit-source"]')).toBeNull();
    expect(getState().workspace.status?.unstaged[0]?.binary).toBe(true);

    const row = document.querySelector('[data-path="logo.zip"]') as HTMLElement;
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(document.querySelector('#gm-workspace-menu')).not.toBeNull();
    expect(document.querySelector('#gm-workspace-menu [data-action="edit-source"]')).toBeNull();
  });

  it('已删除文件不显示编辑源文件入口', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [],
      unstaged: [{ path: 'gone.ts', status: 'deleted', additions: 0, deletions: 3 }],
    });
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'gone.ts',
      status: 'deleted',
      additions: 0,
      deletions: 3,
      lines: [],
    });
    const { view } = setup(service);
    await view.refreshNow();
    expect(document.querySelector('.gm-file-diff-preview-title [data-action="edit-source"]')).toBeNull();
  });

  it('提交表单默认收起，点击底部提交入口后在对话框中打开，可取消或 Esc 关闭并归还焦点', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    const trigger = document.querySelector('[data-action="open-commit"]') as HTMLButtonElement;
    const overlay = document.querySelector('.gm-commit-dialog-overlay') as HTMLElement;
    expect(document.querySelector('.gm-workspace-commit-bar')).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(overlay).not.toBeNull();
    // 默认收起：表单不占据列表与预览高度
    expect(overlay.hidden).toBe(true);

    trigger.focus();
    trigger.click();
    expect(overlay.hidden).toBe(false);
    expect(overlay.getAttribute('role')).toBe('dialog');
    expect(overlay.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(document.querySelector('[data-role="subject"]'));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(overlay.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    expect(overlay.hidden).toBe(false);
    (overlay.querySelector('[data-action="cancel"]') as HTMLButtonElement).click();
    expect(overlay.hidden).toBe(true);
  });

  it('提交成功后自动关闭提交对话框', async () => {
    const service = createService();
    const { view, options } = setup(service);
    await view.refreshNow();
    (document.querySelector('[data-action="open-commit"]') as HTMLButtonElement).click();
    const overlay = document.querySelector('.gm-commit-dialog-overlay') as HTMLElement;
    expect(overlay.hidden).toBe(false);

    fillSubject('标题');
    (document.querySelector('[data-action="commit"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(options.onCommitted).toHaveBeenCalled();
    });
    expect(overlay.hidden).toBe(true);
    expect(getState().workspace.form).toEqual({ subject: '', body: '', amend: false });
  });

  it('本地更改差异预览提供放大入口，打开大窗口并按需加载选中文件差异', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();

    const expand = document.querySelector('.gm-workspace-diff-preview [data-action="expand"]') as HTMLElement;
    expect(expand).not.toBeNull();
    expand.click();

    const windowEl = document.getElementById('git-file-diff-window') as HTMLElement;
    expect(windowEl).not.toBeNull();
    expect(windowEl.textContent).toContain('本地更改');
    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'u1.ts', 'unstaged');
      expect(windowEl.querySelector('.gm-workspace-diff-loading')).toBeNull();
    });
    expect(windowEl.querySelector('[data-role="preview-path"]')?.textContent).toBe('u1.ts');

    // 大窗口切换文件按需加载另一侧差异
    const stagedRow = windowEl.querySelector('[data-key="staged:s.ts"]') as HTMLElement;
    expect(stagedRow).not.toBeNull();
    stagedRow.click();
    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 's.ts', 'staged');
      expect(windowEl.querySelector('[data-role="preview-path"]')?.textContent).toBe('s.ts');
    });

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('本地更改大窗口右键文件行弹出与内联一致的工作区菜单，可直接暂存', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('.gm-workspace-diff-preview [data-action="expand"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'u1.ts', 'unstaged');
    });
    const windowEl = document.getElementById('git-file-diff-window') as HTMLElement;
    const row = windowEl.querySelector('[data-key="unstaged:u1.ts"]') as HTMLElement;
    expect(row).not.toBeNull();

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 });
    row.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const menu = document.querySelector('#gm-workspace-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.classList.contains('gm-workspace-menu')).toBe(true);
    expect(menu.querySelector('[data-action="stage"]')).not.toBeNull();
    (menu.querySelector('[data-action="stage"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.stageFiles).toHaveBeenCalledWith('/repo', ['u1.ts']);
    });
  });

  it('同一文件同时在未暂存与已暂存时，大窗口区分两侧并分别加载', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [{ path: 'both.ts', status: 'modified', additions: 1, deletions: 0 }],
      unstaged: [{ path: 'both.ts', status: 'modified', additions: 0, deletions: 1 }],
    });
    const { view } = setup(service);
    await view.refreshNow();

    (document.querySelector('.gm-workspace-diff-preview [data-action="expand"]') as HTMLElement).click();
    const overlay = document.getElementById('git-file-diff-window') as HTMLElement;
    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'both.ts', 'unstaged');
    });
    const keys = Array.from(overlay.querySelectorAll('[data-key]')).map(el => el.getAttribute('data-key'));
    expect(keys).toEqual(expect.arrayContaining(['unstaged:both.ts', 'staged:both.ts']));
    const stagedRow = overlay.querySelector('[data-key="staged:both.ts"]') as HTMLElement;
    expect(stagedRow.textContent).toContain('已暂存');
    stagedRow.click();
    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'both.ts', 'staged');
    });
  });

  it('切换视图离开本地更改时关闭其差异大窗口', async () => {
    const service = createService();
    const { view } = setup(service);
    view.setActive(true);
    await view.refreshNow();
    (document.querySelector('.gm-workspace-diff-preview [data-action="expand"]') as HTMLElement).click();
    expect(document.getElementById('git-file-diff-window')).not.toBeNull();
    view.setActive(false);
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('底部提交入口条显示草稿状态，不再重复已暂存计数', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    const summary = document.querySelector('.gm-workspace-commit-summary') as HTMLElement;
    expect(summary).not.toBeNull();
    expect(document.querySelector('[data-role="staged-count"]')).toBeNull();
    expect(summary.hidden).toBe(true);

    (document.querySelector('[data-action="open-commit"]') as HTMLElement).click();
    fillSubject('标题');
    expect(summary.hidden).toBe(false);
    expect(summary.textContent).toBe(t('workspace.draftSaved'));
  });

  it('预览放大按钮带可见文字标签，双击标题栏可打开大窗口', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    const expand = document.querySelector('.gm-workspace-diff-preview [data-action="expand"]') as HTMLElement;
    expect(expand.querySelector('.gm-file-diff-expand-label')?.textContent).toBe(t('file.expand'));
    const title = document.querySelector('.gm-workspace-diff-preview .gm-file-diff-preview-title') as HTMLElement;
    title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(document.getElementById('git-file-diff-window')).not.toBeNull();
  });

  it('Ctrl 多选两个文件后出现批量操作条并一次暂存', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    const row = (path: string) => document.querySelector(`.gm-workspace-section--unstaged [data-path="${path}"]`) as HTMLElement;
    row('u1.ts').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    row('u2.ts').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    const bar = document.querySelector('.gm-workspace-selection-bar') as HTMLElement;
    expect(bar.hidden).toBe(false);
    expect(bar.querySelector('[data-role="selection-count"]')?.textContent).toContain('2');

    (bar.querySelector('[data-action="batch-stage"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.stageFiles).toHaveBeenCalledWith('/repo', ['u1.ts', 'u2.ts']);
    });
    expect(bar.hidden).toBe(true);
  });

  it('多选丢弃需要确认并一次丢弃所有选中路径', async () => {
    const service = createService();
    service.discardFiles.mockResolvedValue({
      success: true,
      status: { ...baseStatus, unstaged: [], staged: baseStatus.staged },
    });
    const { view, options } = setup(service);
    await view.refreshNow();
    const row = (path: string) => document.querySelector(`.gm-workspace-section--unstaged [data-path="${path}"]`) as HTMLElement;
    row('u1.ts').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    row('u2.ts').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    (document.querySelector('.gm-workspace-selection-bar [data-action="batch-discard"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(options.confirm).toHaveBeenCalledWith(
        t('workspace.discardBatchConfirm', { n: 2 }),
        true,
        t('workspace.discard'),
      );
      expect(service.discardFiles).toHaveBeenCalledWith('/repo', ['u1.ts', 'u2.ts']);
    });
  });

  it('已暂存侧多选后批量取消暂存', async () => {
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({
      ...baseStatus,
      staged: [
        { path: 's.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 's2.ts', status: 'modified', additions: 2, deletions: 0 },
      ],
      unstaged: [],
    });
    service.unstageFiles.mockResolvedValue({
      success: true,
      status: { ...baseStatus, staged: [], unstaged: [] },
    });
    const { view } = setup(service);
    await view.refreshNow();
    const row = (path: string) => document.querySelector(`.gm-workspace-section--staged [data-path="${path}"]`) as HTMLElement;
    row('s.ts').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
    row('s2.ts').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
    (document.querySelector('.gm-workspace-selection-bar [data-action="batch-unstage"]') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.unstageFiles).toHaveBeenCalledWith('/repo', ['s.ts', 's2.ts']);
    });
  });

  it('分区标题可折叠并收起对应列表，再次点击恢复', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    const host = document.querySelector('.gm-workspace-section--unstaged') as HTMLElement;
    (host.querySelector('[data-action="toggle-section"]') as HTMLElement).click();
    expect(document.querySelector('.gm-workspace-section--unstaged .gm-workspace-section-list')).toBeNull();
    expect(host.classList.contains('gm-workspace-section--empty')).toBe(true);
    (host.querySelector('[data-action="toggle-section"]') as HTMLElement).click();
    expect(document.querySelector('.gm-workspace-section--unstaged .gm-workspace-section-list')).not.toBeNull();
  });

  it('自动刷新可暂停/恢复，暂停期间不轮询且手动刷新仍可用', async () => {
    vi.useFakeTimers();
    const service = createService();
    const { view } = setup(service);
    view.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    const initialCalls = service.getWorkspaceStatus.mock.calls.length;
    const pauseBtn = document.querySelector('[data-action="toggle-auto-refresh"]') as HTMLButtonElement;
    expect(pauseBtn).not.toBeNull();
    pauseBtn.click();
    expect(pauseBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pauseBtn.title).toBe(t('workspace.resumeAutoRefresh'));
    await vi.advanceTimersByTimeAsync(20000);
    expect(service.getWorkspaceStatus.mock.calls.length).toBe(initialCalls);

    pauseBtn.click();
    expect(pauseBtn.getAttribute('aria-pressed')).toBe('false');
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getWorkspaceStatus.mock.calls.length).toBe(initialCalls + 1);
    // 恢复后的首次刷新若无变化，按既有退避规则下一次间隔为 6s
    await vi.advanceTimersByTimeAsync(6000);
    expect(service.getWorkspaceStatus.mock.calls.length).toBe(initialCalls + 2);
    view.setActive(false);
  });

  it('大仓库状态刷新采用更长的轮询间隔', async () => {
    vi.useFakeTimers();
    const many = Array.from({ length: 600 }, (_, index) => ({
      path: `f-${index}.ts`,
      status: 'modified',
      additions: 1,
      deletions: 0,
    }));
    const service = createService();
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, staged: [], unstaged: many });
    const { view } = setup(service);
    view.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(2);
    // 大仓库退避到 16s（上限 30s）
    await vi.advanceTimersByTimeAsync(15999);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(service.getWorkspaceStatus).toHaveBeenCalledTimes(3);
    view.setActive(false);
  });


  it('超过阈值且跨目录的变更默认按树状展示，手动选择扁平后保持', async () => {
    const service = createService();
    const unstaged = Array.from({ length: 10 }, (_, index) => ({
      path: `dir${index % 3}/file-${index}.ts`,
      status: 'modified' as const,
      additions: 1,
      deletions: 0,
    }));
    service.getWorkspaceStatus.mockResolvedValue({ ...baseStatus, staged: [], unstaged });
    const { view } = setup(service);
    await view.refreshNow();
    expect(document.querySelectorAll('.gm-workspace-dir').length).toBeGreaterThan(0);
    expect(
      document.querySelector('.gm-workspace-section--unstaged [data-view="tree"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    (document.querySelector('.gm-workspace-section--unstaged [data-view="flat"]') as HTMLButtonElement).click();
    expect(document.querySelectorAll('.gm-workspace-dir').length).toBe(0);
    expect(document.querySelectorAll('.gm-workspace-section--unstaged [data-path]').length).toBe(10);
    expect(
      document.querySelector('.gm-workspace-section--unstaged [data-view="flat"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // 手动选择后即使再次刷新也保持扁平，不再退回自动树状
    await view.refreshNow();
    expect(document.querySelectorAll('.gm-workspace-dir').length).toBe(0);
    expect(
      document.querySelector('.gm-workspace-section--unstaged [data-view="flat"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('切换完整文件选项时以 fullContext 重新获取当前工作区差异', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'u1.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'line', newLine: 1 }],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-action="diff-options"]')).toBeTruthy();
    });

    selectDiffOption(document, 'full-context');
    await vi.waitFor(() => {
      expect(getState().diffFullContext).toBe(true);
      expect(service.getWorkspaceDiff).toHaveBeenLastCalledWith(
        '/repo', 'u1.ts', 'unstaged', undefined, false, true,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-action="diff-options"]')).toBeTruthy();
    });
    selectDiffOption(document, 'ignore');
    await vi.waitFor(() => {
      expect(service.getWorkspaceDiff).toHaveBeenLastCalledWith(
        '/repo', 'u1.ts', 'unstaged', undefined, true, true,
      );
    });
  });

  it('预览区的 Ctrl/Cmd+F 用于差异内查找，不触发全局筛选焦点', async () => {
    const service = createService();
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'u1.ts',
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add', content: 'const value = 1;', newLine: 1 }],
    });
    const { view } = setup(service);
    await view.refreshNow();
    const content = document.querySelector('[data-role="diff-content"]') as HTMLElement;
    expect(content).not.toBeNull();

    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    const event = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    content.dispatchEvent(event);
    document.removeEventListener('keydown', outer);

    expect(event.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    const bar = document.querySelector('.gm-diff-search-bar') as HTMLElement;
    expect(bar.hidden).toBe(false);
    expect(document.activeElement).toBe(bar.querySelector('[data-role="search-input"]'));
    expect(document.querySelector('.gm-workspace-filter')).toBeNull();
  });

  it('差异 gutter 可逐行/按块暂存并刷新状态', async () => {
    const service = createService();
    const partialStage = vi.fn().mockResolvedValue({ success: true, status: baseStatus });
    Object.assign(service, { partialStage });
    service.getWorkspaceDiff.mockResolvedValue({
      path: 'u1.ts',
      additions: 1,
      deletions: 1,
      lines: [
        { type: 'context', content: 'ctx', oldLine: 1, newLine: 1, hunkIndex: 0 },
        { type: 'delete', content: 'old', oldLine: 2, hunkIndex: 0 },
        { type: 'add', content: 'new', newLine: 2, hunkIndex: 0 },
      ],
    });
    const { view } = setup(service);
    await view.refreshNow();
    await vi.waitFor(() => {
      expect(document.querySelector('.gm-diff-stage-btn')).toBeTruthy();
    });
    const lineButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.gm-diff-stage-btn'));
    expect(lineButtons.length).toBeGreaterThan(0);
    lineButtons[0]!.click();
    await vi.waitFor(() => {
      expect(partialStage).toHaveBeenCalledWith('/repo', 'u1.ts', 'unstaged', { lines: [1] });
    });
    const hunkButton = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>('.gm-diff-hunk-stage-btn');
      expect(button).toBeTruthy();
      return button!;
    });
    hunkButton.click();
    await vi.waitFor(() => {
      expect(partialStage).toHaveBeenCalledWith('/repo', 'u1.ts', 'unstaged', { hunks: [0] });
    });
  });

  it('把未暂存文件拖到已暂存分区触发暂存', async () => {
    const service = createService();
    const { view } = setup(service);
    await view.refreshNow();
    const row = document.querySelector('[data-path="u1.ts"]') as HTMLElement;
    const stagedHost = document.querySelector('[data-section="staged"]') as HTMLElement;
    expect(row).toBeTruthy();
    expect(stagedHost).toBeTruthy();
    const transfer = {
      data: {} as Record<string, string>,
      effectAllowed: '',
      dropEffect: '',
      setData(type: string, value: string) { this.data[type] = value; },
      getData(type: string) { return this.data[type] ?? ''; },
    };
    const dragEvent = (type: string): Event => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: transfer });
      return event;
    };
    row.dispatchEvent(dragEvent('dragstart'));
    expect(row.classList.contains('gm-workspace-file--dragging')).toBe(true);
    stagedHost.dispatchEvent(dragEvent('dragover'));
    expect(stagedHost.classList.contains('gm-workspace-section--drop-target')).toBe(true);
    stagedHost.dispatchEvent(dragEvent('drop'));
    await vi.waitFor(() => {
      expect(service.stageFiles).toHaveBeenCalledWith('/repo', ['u1.ts']);
    });
  });

  it('冲突横幅的合并编辑器入口打开三方合并编辑器', async () => {
    const service = createService();
    const conflictedStatus = {
      ...baseStatus,
      operation: 'merge' as const,
      conflicted: ['u1.ts'],
    };
    service.getWorkspaceStatus.mockResolvedValue(conflictedStatus);
    const getConflictSides = vi.fn().mockResolvedValue({
      path: 'u1.ts', base: 'b', ours: 'o', theirs: 't',
      working: '<<<<<<< HEAD\no\n=======\nt\n>>>>>>> feat', binary: false,
    });
    Object.assign(service, { getConflictSides });
    const { view } = setup(service);
    await view.refreshNow();
    const button = document.querySelector('[data-action="op-merge-editor"]') as HTMLButtonElement;
    expect(button.hidden).toBe(false);
    button.click();
    await vi.waitFor(() => {
      expect(document.querySelector('.gm-merge-editor')).toBeTruthy();
      expect(getConflictSides).toHaveBeenCalledWith('/repo', 'u1.ts');
    });
  });
});
