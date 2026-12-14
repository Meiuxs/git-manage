/**
 * 工作区（本地更改）视图
 *
 * 中栏：未暂存 / 已暂存两个列表 + 底部提交表单
 * 右栏：由 main 传入的预览容器，展示选中文件的差异
 *
 * 状态放在全局 `state.workspace` 切片；本组件不订阅切片（所有写入都发生在
 * 本模块内，改完主动 sync），避免轮询/输入触发不必要的整块重绘。
 */

import { html } from '../html';
import { getState, setState } from '../state';
import type {
  FileDiff,
  WorkspaceDiffSection,
  WorkspaceFileEntry,
  WorkspaceSection,
  WorkspaceStatus,
  WorkspaceState,
} from '../state';
import type { ServiceClient } from '../service';
import { t } from '../i18n';
import { errorText } from './errors';
import { host } from '../host';
import { showTextDialog } from './file-dialogs';
import { createCommitForm } from './commit-form';
import { createWorkspaceFileList } from './workspace-file-list';
import { createWorkspaceDiffPreview } from './workspace-diff-preview';
import { showWorkspaceContextMenu } from './workspace-context-menu';
import { getStatusLabel } from './file-status';

/** 轮询间隔 */
const POLL_INTERVAL_MS = 3000;
/** 连续失败多少次后显示刷新失败条 */
const REFRESH_FAILURE_THRESHOLD = 3;
/** 窗口 focus 后的刷新去抖 */
const FOCUS_DEBOUNCE_MS = 500;

/** 选项 */
export interface WorkspaceViewOptions {
  service: ServiceClient;
  directory: string;
  progress: { start: () => void; done: () => void };
  confirm: (message: string, danger?: boolean) => Promise<boolean>;
  alert: (message: string) => void;
  toast: (kind: 'error' | 'info', message: string) => void;
  /** 提交成功后的历史刷新 */
  onCommitted: () => Promise<void>;
}

/** 句柄 */
export interface WorkspaceViewHandle {
  dispose: () => void;
  setActive: (active: boolean) => void;
  refreshNow: () => Promise<WorkspaceStatus | null>;
}

/** 选中引用 */
interface Selection {
  path: string;
  section: WorkspaceSection;
}

/**
 * 把工作区条目转成 FileDiff 形状（仅用于状态文案）
 * @param entry 工作区条目
 * @returns 最小差异对象
 */
function entryAsDiff(entry: WorkspaceFileEntry): FileDiff {
  return {
    path: entry.path,
    oldPath: entry.oldPath,
    status: entry.status as FileDiff['status'],
    additions: entry.additions ?? 0,
    deletions: entry.deletions ?? 0,
    lines: [],
  };
}

/**
 * 创建工作区视图
 * @param center 中栏容器
 * @param preview 右栏预览容器
 * @param options 依赖与回调
 * @returns 句柄
 */
export function createWorkspaceView(
  center: HTMLElement,
  preview: HTMLElement,
  options: WorkspaceViewOptions,
): WorkspaceViewHandle {
  let disposed = false;
  let active = false;
  let busy = false;
  let statusSeq = 0;
  let diffSeq = 0;
  let failureCount = 0;
  let pollTimer: number | null = null;
  let focusTimer: number | null = null;

  const formHost = html`<div class="gm-workspace-form-host"></div>`;
  const refreshError = html`
    <div class="gm-workspace-refresh-error" hidden>
      <span>${t('workspace.refreshFailed')}</span>
      <button type="button" data-action="retry">${t('workspace.retry')}</button>
    </div>
  `;
  const unstagedHost = html`<div class="gm-workspace-section gm-workspace-section--unstaged"></div>`;
  const stagedHost = html`<div class="gm-workspace-section gm-workspace-section--staged"></div>`;
  const listsHost = html`<div class="gm-workspace-lists"></div>`;
  listsHost.append(unstagedHost, stagedHost);

  const root = html`<div class="gm-workspace"></div>`;
  root.append(refreshError, listsHost, formHost);
  center.appendChild(root);

  refreshError.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
    void refreshNow();
  });

  const previewHandle = createWorkspaceDiffPreview(preview);

  const currentStatus = (): WorkspaceStatus | null => getState().workspace.status;

  const findEntry = (status: WorkspaceStatus, selection: Selection): WorkspaceFileEntry | null => {
    const list = selection.section === 'staged' ? status.staged : status.unstaged;
    return list.find(entry => entry.path === selection.path) ?? null;
  };

  const defaultSelection = (status: WorkspaceStatus): Selection | null => {
    if (status.unstaged[0]) return { path: status.unstaged[0].path, section: 'unstaged' };
    if (status.staged[0]) return { path: status.staged[0].path, section: 'staged' };
    return null;
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    patchWorkspace({ busy: value });
  };

  /**
   * 更新工作区切片
   * 每次整体替换 workspace 对象：state.subscribeFields 按引用比较，
   * 原地改字段不会通知订阅者（左栏徽标依赖 workspace 变更）
   */
  const patchWorkspace = (patch: Partial<WorkspaceState>): void => {
    setState(state => { state.workspace = { ...state.workspace, ...patch }; });
  };

  /** 渲染列表 / 表单 / 预览 */
  const sync = (): void => {
    if (disposed) return;
    const { status, selected, diff, diffLoading, refreshFailed } = getState().workspace;
    const unstaged = status?.unstaged ?? [];
    const staged = status?.staged ?? [];
    const stagedPaths = new Set(staged.map(entry => entry.path));
    const unstagedPaths = new Set(unstaged.map(entry => entry.path));

    unstagedList.update({
      entries: unstaged,
      selectedPath: selected?.section === 'unstaged' ? selected.path : null,
      busy,
      otherSidePaths: stagedPaths,
    });
    stagedList.update({
      entries: staged,
      selectedPath: selected?.section === 'staged' ? selected.path : null,
      busy,
      otherSidePaths: unstagedPaths,
    });
    form.update({
      hasStaged: staged.length > 0,
      canAmend: status?.hasCommits ?? false,
      busy,
      // 提交成功后表单状态已被清空：把值同步回输入框（值相同时组件不会回环触发 onChange）
      values: getState().workspace.form,
    });
    refreshError.hidden = !refreshFailed;

    const entry = status && selected ? findEntry(status, selected) : null;
    const statusLabel = entry ? getStatusLabel(entryAsDiff(entry)) : null;
    // 未选中时右栏展示的统计合计：已知条目相加；存在未跟踪（统计未知）时标注 unknown
    const allEntries = [...staged, ...unstaged];
    const knownEntries = allEntries.filter(item => item.additions !== undefined);
    const emptyStats = status
      ? {
          additions: knownEntries.reduce((sum, item) => sum + (item.additions ?? 0), 0),
          deletions: knownEntries.reduce((sum, item) => sum + (item.deletions ?? 0), 0),
          unknown: knownEntries.length !== allEntries.length,
        }
      : null;
    previewHandle.update({
      selection: selected,
      pathLabel: entry ? (entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path) : null,
      statusLabel,
      sectionLabel: selected
        ? t(selected.section === 'staged' ? 'workspace.staged' : 'workspace.unstaged')
        : null,
      diff,
      loading: diffLoading,
      emptyStats,
    });
  };

  /** 载入选中文件差异（序号防串台） */
  const loadDiff = async (selection: Selection): Promise<void> => {
    const seq = ++diffSeq;
    patchWorkspace({ diffLoading: true });
    sync();
    try {
      const status = currentStatus();
      const entry = status ? findEntry(status, selection) : null;
      // 已跟踪的二进制文件 git diff 没有 hunk，直接给出二进制提示，避免落到「无差异」
      if (entry?.binary) {
        patchWorkspace({
          diff: {
            path: entry.path,
            oldPath: entry.oldPath,
            status: entry.status as FileDiff['status'],
            additions: 0,
            deletions: 0,
            lines: [],
            binary: true,
          },
          diffLoading: false,
        });
        sync();
        return;
      }
      const section: WorkspaceDiffSection = selection.section === 'staged'
        ? 'staged'
        : entry?.status === 'untracked' ? 'untracked' : 'unstaged';
      const diff = await options.service.getWorkspaceDiff(options.directory, selection.path, section);
      if (disposed || seq !== diffSeq) return;
      patchWorkspace({ diff, diffLoading: false });
      sync();
    } catch (error) {
      if (seq !== diffSeq) return;
      patchWorkspace({ diff: null, diffLoading: false });
      sync();
      console.error(JSON.stringify({ prefix: '[workspace]', event: 'diff_error', error: errorText(error) }));
    }
  };

  /** 选中文件 */
  const select = (path: string, section: WorkspaceSection): void => {
    const current = getState().workspace.selected;
    if (current?.path === path && current.section === section) return;
    patchWorkspace({ selected: { path, section }, diff: null });
    sync();
    void loadDiff({ path, section });
  };

  /** 应用新状态并尽量保持选中 */
  const applyStatus = (status: WorkspaceStatus): void => {
    const current = getState().workspace.selected;
    const stillThere = current ? findEntry(status, current) : null;
    const next = stillThere ? current : defaultSelection(status);
    const selectionChanged = !stillThere;

    patchWorkspace({
      status,
      loading: false,
      refreshFailed: false,
      ...(selectionChanged ? { selected: next, diff: null } : {}),
    });
    sync();
    if (selectionChanged && next) void loadDiff(next);
  };

  /** 拉取状态 */
  const refreshNow = async (): Promise<WorkspaceStatus | null> => {
    const seq = ++statusSeq;
    try {
      const status = await options.service.getWorkspaceStatus(options.directory);
      if (disposed || seq !== statusSeq) return null;
      failureCount = 0;
      applyStatus(status);
      return status;
    } catch (error) {
      if (seq !== statusSeq) return null;
      failureCount += 1;
      console.error(JSON.stringify({ prefix: '[workspace]', event: 'status_error', error: errorText(error) }));
      patchWorkspace({ loading: false, refreshFailed: failureCount >= REFRESH_FAILURE_THRESHOLD });
      sync();
      return null;
    }
  };

  /** 操作后的下一个选中项 */
  const nextSelectionAfter = (
    status: WorkspaceStatus,
    section: WorkspaceSection,
    path: string,
  ): Selection | null => {
    const list = section === 'staged' ? status.staged : status.unstaged;
    const index = list.findIndex(entry => entry.path === path);
    const rest = list.filter(entry => entry.path !== path);
    if (rest.length > 0) {
      const pick = rest[Math.min(Math.max(index, 0), rest.length - 1)]!;
      return { path: pick.path, section };
    }
    const otherSection: WorkspaceSection = section === 'staged' ? 'unstaged' : 'staged';
    const other = otherSection === 'staged' ? status.staged : status.unstaged;
    return other[0] ? { path: other[0].path, section: otherSection } : null;
  };

  /** 单文件动作 */
  const runAction = async (
    kind: 'stage' | 'unstage' | 'discard',
    path: string,
    section: WorkspaceSection,
  ): Promise<void> => {
    if (busy) return;
    const status = currentStatus();
    const entry = status ? findEntry(status, { path, section }) : null;
    if (!status || !entry) return;

    if (kind === 'discard') {
      // 冲突文件不能用 checkout 丢弃（git 会报 path is unmerged），先让用户解决冲突
      if (entry.status === 'conflicted') {
        options.toast('error', t('op.conflict'));
        return;
      }
      const untracked = entry.status === 'untracked';
      const ok = await options.confirm(
        t(untracked ? 'workspace.discardUntrackedConfirm' : 'workspace.discardTrackedConfirm', { path }),
        untracked,
      );
      if (!ok) return;
    }

    setBusy(true);
    try {
      const result = kind === 'stage'
        ? await options.service.stageFiles(options.directory, [path])
        : kind === 'unstage'
          ? await options.service.unstageFiles(options.directory, [path])
          : await options.service.discardFiles(options.directory, [path]);
      const next = nextSelectionAfter(result.status, section, path);
      patchWorkspace({ status: result.status, selected: next, diff: null });
      sync();
      if (next) void loadDiff(next);
    } catch (error) {
      options.toast('error', errorText(error));
      await refreshNow();
    } finally {
      setBusy(false);
      sync();
    }
  };

  /** 整侧动作 */
  const runAll = async (section: WorkspaceSection): Promise<void> => {
    if (busy) return;
    const status = currentStatus();
    if (!status) return;
    const paths = (section === 'staged' ? status.staged : status.unstaged).map(entry => entry.path);
    if (paths.length === 0) return;

    setBusy(true);
    try {
      const result = section === 'staged'
        ? await options.service.unstageFiles(options.directory, paths)
        : await options.service.stageFiles(options.directory, paths);
      const target = section === 'staged' ? result.status.staged : result.status.unstaged;
      const next = target[0] ? { path: target[0].path, section } : null;
      patchWorkspace({ status: result.status, selected: next, diff: null });
      sync();
      if (next) void loadDiff(next);
    } catch (error) {
      options.toast('error', errorText(error));
      await refreshNow();
    } finally {
      setBusy(false);
      sync();
    }
  };

  /** 复制路径 */
  const copyPath = async (path: string): Promise<void> => {
    try {
      await host.writeClipboard(path);
    } catch {
      try {
        await navigator.clipboard.writeText(path);
      } catch {
        options.toast('error', t('workspace.copyPath'));
      }
    }
  };

  /** 编辑源文件（读写走宿主文件能力） */
  const editSource = async (path: string): Promise<void> => {
    try {
      const file = await host.readFile(path);
      showTextDialog({
        title: t('file.editSource'),
        subtitle: path,
        content: file.content,
        onSave: async (next) => { await host.writeFile(path, next); },
      });
    } catch (error) {
      options.toast('error', errorText(error));
    }
  };

  /** 右键菜单 */
  const openMenu = (event: MouseEvent, path: string, section: WorkspaceSection): void => {
    const status = currentStatus();
    const entry = status ? findEntry(status, { path, section }) : null;
    if (!entry) return;
    showWorkspaceContextMenu(event, section, entry.status, {
      onStage: () => { void runAction('stage', path, section); },
      onUnstage: () => { void runAction('unstage', path, section); },
      onDiscard: () => { void runAction('discard', path, section); },
      onShowDiff: () => select(path, section),
      onCopyPath: () => { void copyPath(path); },
      onEditSource: () => { void editSource(path); },
    });
  };

  const unstagedList = createWorkspaceFileList(unstagedHost, {
    section: 'unstaged',
    entries: [],
    selectedPath: null,
    busy: false,
    otherSidePaths: new Set(),
    onSelect: path => select(path, 'unstaged'),
    onAction: path => { void runAction('stage', path, 'unstaged'); },
    onAll: () => { void runAll('unstaged'); },
    onContextMenu: (event, path) => openMenu(event, path, 'unstaged'),
  });

  const stagedList = createWorkspaceFileList(stagedHost, {
    section: 'staged',
    entries: [],
    selectedPath: null,
    busy: false,
    otherSidePaths: new Set(),
    onSelect: path => select(path, 'staged'),
    onAction: path => { void runAction('unstage', path, 'staged'); },
    onAll: () => { void runAll('staged'); },
    onContextMenu: (event, path) => openMenu(event, path, 'staged'),
  });

  const form = createCommitForm(formHost, {
    initial: getState().workspace.form,
    hasStaged: false,
    canAmend: false,
    busy: false,
    onChange: (values) => {
      patchWorkspace({ form: values });
    },
    onSubmit: (push) => { void submit(push); },
  });

  /** 提交 */
  const submit = async (push: boolean): Promise<void> => {
    if (busy) return;
    const values = getState().workspace.form;
    const status = currentStatus();
    if (!values.subject.trim() || (!status?.staged.length && !values.amend)) return;

    setBusy(true);
    options.progress.start();
    try {
      const result = await options.service.createCommit(options.directory, {
        subject: values.subject,
        body: values.body,
        amend: values.amend,
      });
      if (!result?.hash) throw new Error(t('workspace.commitEmpty'));
      patchWorkspace({ form: { subject: '', body: '', amend: false } });
      sync();
      options.toast('info', t('workspace.commitSuccess', { hash: result.hash.slice(0, 7) }));
      await options.onCommitted();
      const latest = await refreshNow();
      if (push && latest) await pushAfterCommit(latest);
    } catch (error) {
      options.alert(`${t('workspace.hookFailed')}\n\n${errorText(error)}`);
    } finally {
      options.progress.done();
      setBusy(false);
      sync();
    }
  };

  /** 提交后的推送 */
  const pushAfterCommit = async (status: WorkspaceStatus): Promise<void> => {
    if (status.remotes.length === 0) {
      options.alert(t('workspace.noRemotes'));
      return;
    }
    const remote = status.remotes.includes('origin') ? 'origin' : status.remotes[0]!;
    const branch = status.currentBranch;
    let setUpstream = false;
    if (!status.upstream) {
      const target = `${remote}/${branch}`;
      const ok = await options.confirm(t('workspace.noUpstreamBody', { target }));
      if (!ok) {
        options.toast('info', t('workspace.notPushed'));
        return;
      }
      setUpstream = true;
    }

    options.progress.start();
    try {
      await options.service.push(options.directory, { remote, branch, setUpstream });
      options.toast('info', t('workspace.pushSuccess', { upstream: `${remote}/${branch}` }));
    } catch (error) {
      const hint = errorText(error).toLowerCase().includes('rejected') ? `${t('workspace.pushRejected')}\n` : '';
      options.alert(`${t('workspace.pushFailed')}\n\n${hint}${errorText(error)}`);
    } finally {
      options.progress.done();
      await refreshNow();
    }
  };

  /** 开始轮询 */
  const startPolling = (): void => {
    stopPolling();
    pollTimer = window.setInterval(() => {
      if (!active || busy || document.visibilityState !== 'visible') return;
      void refreshNow();
    }, POLL_INTERVAL_MS);
  };

  /** 停止轮询 */
  const stopPolling = (): void => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const onFocus = (): void => {
    if (!active) return;
    if (focusTimer !== null) window.clearTimeout(focusTimer);
    focusTimer = window.setTimeout(() => {
      focusTimer = null;
      if (active) void refreshNow();
    }, FOCUS_DEBOUNCE_MS);
  };

  const onVisibilityChange = (): void => {
    if (active && document.visibilityState === 'visible') void refreshNow();
  };

  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisibilityChange);

  const setActive = (value: boolean): void => {
    if (active === value) return;
    active = value;
    if (active) {
      void refreshNow();
      startPolling();
    } else {
      stopPolling();
    }
  };

  sync();

  return {
    setActive,
    refreshNow,
    dispose: () => {
      disposed = true;
      stopPolling();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      unstagedList.dispose();
      stagedList.dispose();
      form.dispose();
      previewHandle.dispose();
      center.innerHTML = '';
      preview.innerHTML = '';
    },
  };
}
