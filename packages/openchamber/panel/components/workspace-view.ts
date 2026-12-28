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
import { getIcon } from '../icons';
import {
  getState,
  setState,
  subscribeFields,
  WORKSPACE_REFRESH_EVENT,
  NAV_DIFF_FILE_EVENT,
  NAV_DIFF_CHANGE_EVENT,
} from '../state';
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
import { classifyCommitError, errorText, formatOperationError } from './errors';
import { host } from '../host';
import { showTextDialog } from './file-dialogs';
import { createCommitForm, splitCommitMessage } from './commit-form';
import {
  setupDialogShell,
  focusFirstDialogControl,
  showStashDialog,
  type DialogShellHandle,
} from './dialogs';
import { STASHES_REFRESH_EVENT } from './stash-group';
import { showCommitNotify } from './notify';
import { handlePushFailureRecovery } from './push-recovery';
import { beginOperation, isOperationActive } from '../operation-status';
import {
  createWorkspaceFileList,
  type WorkspaceFileListMode,
  type WorkspaceFileListSelectionModifiers,
} from './workspace-file-list';
import { createWorkspaceDiffPreview } from './workspace-diff-preview';
import { hideWorkspaceContextMenu, showWorkspaceContextMenu } from './workspace-context-menu';
import { bindResizer } from './resizer';
import { getStatusLabel } from './file-status';
import { effectiveFileListViewMode } from './file-tree';
import { canEditSource, looksBinaryContent } from './file-diff-actions';
import { showFileDiffWindow } from './file-diff-window';
import { showThreeWayMergeDialog } from './three-way-merge';

/** 轮询基础间隔 */
const POLL_INTERVAL_MS = 3000;
/** 状态无变化时轮询退避的上限（3s → 6s → 9s → 10s；工作区激活且窗口可见时尽快反映保存） */
const POLL_MAX_INTERVAL_MS = 10000;
/** 大量文件或慢请求时的轮询基础间隔与退避上限：降低大仓库下的 git status 压力 */
const LARGE_WORKSPACE_FILE_THRESHOLD = 500;
const SLOW_REFRESH_THRESHOLD_MS = 800;
const LARGE_POLL_INTERVAL_MS = 8000;
const LARGE_POLL_MAX_INTERVAL_MS = 30000;
/** 首屏探测结果复用窗口：setActive 紧跟 refreshNow 时不再重复请求状态 */
const RECENT_STATUS_REUSE_MS = 1000;
/** 连续失败多少次后显示刷新失败条 */
const REFRESH_FAILURE_THRESHOLD = 3;
/** 窗口 focus 后的刷新去抖 */
const FOCUS_DEBOUNCE_MS = 500;
/** 未暂存 / 已暂存默认高度比例（双侧都有内容时均分） */
const DEFAULT_SPLIT_RATIO = 0.5;
/** 拖动分隔条时每个分区至少保留的高度（标题 + 一行文件） */
const MIN_SECTION_HEIGHT_PX = 68;

/**
 * 提交草稿的扩展存储键：按仓库目录哈希区分，避免长目录名超出键长上限
 * @param directory 仓库目录
 * @returns 存储键
 */
function draftStorageKey(directory: string): string {
  let hash = 2166136261;
  for (let i = 0; i < directory.length; i += 1) {
    hash ^= directory.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `draft:${(hash >>> 0).toString(36)}:${directory.length}`;
}

/** 选项 */
export interface WorkspaceViewOptions {
  service: ServiceClient;
  directory: string;
  progress: { start: () => void; done: () => void };
  confirm: (message: string, danger?: boolean, confirmLabel?: string) => Promise<boolean>;
  alert: (message: string, options?: { titleKey?: string; copyText?: string }) => void;
  toast: (kind: 'error' | 'info' | 'success', message: string, copy?: true | { text: string }) => void;
  /** 提交成功后的历史刷新 */
  onCommitted: () => Promise<void>;
  /** 干净态「查看所有提交」入口：切回历史视图 */
  onViewHistory?: () => void;
  /** 工作区整体干净状态变化（用于收起右栏差异预览，只保留一处居中提示） */
  onCleanChange?: (clean: boolean) => void;
  /**
   * 是否允许通过宿主 files 能力读写源文件
   * 手动切到其他项目时为 false：宿主 files 始终指向会话项目
   */
  allowHostFiles?: boolean;
}

/** 句柄 */
export interface WorkspaceViewHandle {
  dispose: () => void;
  setActive: (active: boolean) => void;
  refreshNow: () => Promise<WorkspaceStatus | null>;
  /** 聚焦当前有内容的文件列表筛选框（空列表/干净工作区安全无操作） */
  focusFilter: () => void;
  /** 选中指定文件并加载差异（从冲突对话框等外部入口跳转） */
  selectFile: (path: string) => void;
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
 * 判断两次差异内容是否完全一致
 * 轮询静默刷新时内容未变要复用旧对象引用，避免预览与列表无谓重绘
 */
function sameDiffContent(a: FileDiff, b: FileDiff): boolean {
  if (
    a.path !== b.path
    || a.oldPath !== b.oldPath
    || a.status !== b.status
    || a.additions !== b.additions
    || a.deletions !== b.deletions
    || Boolean(a.binary) !== Boolean(b.binary)
    || Boolean(a.truncated) !== Boolean(b.truncated)
    || a.lines.length !== b.lines.length
  ) {
    return false;
  }
  for (let i = 0; i < a.lines.length; i += 1) {
    const x = a.lines[i]!;
    const y = b.lines[i]!;
    if (x.type !== y.type || x.content !== y.content || x.oldLine !== y.oldLine || x.newLine !== y.newLine) {
      return false;
    }
  }
  return true;
}

/**
 * 计算状态快照指纹：字段等价则视为工作区没有变化（用于轮询退避）
 * @param status 工作区状态
 * @returns 稳定字符串指纹
 */
function statusSignature(status: WorkspaceStatus): string {
  return JSON.stringify([
    status.currentBranch,
    status.hasCommits,
    status.operation ?? null,
    status.operationProgress ?? null,
    status.upstream,
    status.remotes,
    status.ahead,
    status.behind,
    status.staged,
    status.unstaged,
    status.conflicted,
  ]);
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
  /** 未暂存/已暂存两个列表共享的展示方式（auto 按文件集合自动扁平，手动切换后保持） */
  let fileViewMode: 'auto' | WorkspaceFileListMode = 'auto';
  /** 未暂存/已暂存各自的多选集合；同一时刻只允许在一侧多选 */
  const multiSelection: Record<WorkspaceSection, Set<string>> = {
    unstaged: new Set<string>(),
    staged: new Set<string>(),
  };
  /** Shift 范围选择的锚点 */
  const multiAnchor: Record<WorkspaceSection, string | null> = { unstaged: null, staged: null };
  let multiSection: WorkspaceSection | null = null;
  /** 分区折叠状态（由列表标题的折叠按钮切换） */
  const sectionCollapsed: Record<WorkspaceSection, boolean> = { unstaged: false, staged: false };
  /** 自动刷新暂停（大仓库/长时间离开时可手动暂停，保留手动刷新） */
  let autoRefreshPaused = false;
  /** 最近一次状态请求耗时与文件数：用于自适应轮询节奏 */
  let lastRefreshDurationMs = 0;
  let workspaceFileCount = 0;
  /** 最近一次服务端原始状态（未过滤未跟踪文件）；用于切换忽略开关后即时重算 */
  let latestRawStatus: WorkspaceStatus | null = null;
  let statusSeq = 0;
  let diffSeq = 0;
  /** 当前选中文件差异加载 Promise（跨文件更改跳转等待加载完成后再落点） */
  let lastLoadPromise: Promise<void> = Promise.resolve();
  /** 跨文件更改跳转序号：新的跳转或用户切换文件使旧遍历失效 */
  let changeTravelSeq = 0;
  /** 状态请求进行中：轮询/聚焦不叠加 */
  let inFlight = false;
  let failureCount = 0;
  let pollTimer: number | null = null;
  let focusTimer: number | null = null;
  /** 无变化时轮询退避的当前间隔 */
  let pollDelay = POLL_INTERVAL_MS;
  /** 最近一次成功刷新状态的时间，用于复用首屏探测结果 */
  let lastStatusAt = 0;
  /** 上次状态快照指纹，用于判断工作区是否发生变化 */
  let lastStatusSignature = '';
  /** 窗口聚焦状态：失焦时暂停自动轮询 */
  let windowFocused = true;
  /** 上一次通知给外层的干净状态（初始为非干净，避免构造期回调外层尚未初始化的 setView） */
  let lastClean = false;
  /** 未暂存分区占列表区域高度的比例（拖动分隔条时更新，会话内保持） */
  let splitRatio = DEFAULT_SPLIT_RATIO;
  /** 本次拖动开始时的比例 */
  let splitResizeStart = splitRatio;
  /** 本地更改差异大窗口句柄（切换视图/销毁时一并关闭） */
  let workspaceWindowHandle: ReturnType<typeof showFileDiffWindow> | null = null;
  /** 大窗口列表元数据缓存：轮询无变化时返回同一引用，避免重复重绘列表 */
  let workspaceWindowDiffsCache: FileDiff[] = [];
  let workspaceWindowDiffsSignature = '';

  const toolbar = html`
    <div class="gm-workspace-toolbar">
      <button type="button" class="gm-workspace-refresh" data-action="toggle-auto-refresh"
        aria-pressed="false" title="${t('workspace.pauseAutoRefresh')}"
        aria-label="${t('workspace.pauseAutoRefresh')}">${getIcon('pause')}</button>
      <button type="button" class="gm-workspace-refresh" data-action="workspace-refresh"
        title="${t('sidebar.refresh')}" aria-label="${t('sidebar.refresh')}">${getIcon('refresh')}</button>
      <button type="button" class="gm-workspace-refresh" data-action="open-stash"
        title="${t('stash.create')}" aria-label="${t('stash.create')}">${getIcon('stash')}</button>
    </div>
  `;
  const formHost = html`<div class="gm-commit-dialog-form"></div>`;
  const commitBar = html`
    <div class="gm-workspace-commit-bar">
      <span class="gm-workspace-commit-summary" data-role="commit-summary" hidden></span>
      <button type="button" class="gm-workspace-commit-open" data-action="open-commit"
        title="${t('workspace.commitTitle')}">${t('workspace.commit')}</button>
    </div>
  `;
  const selectionBar = html`
    <div class="gm-workspace-selection-bar" hidden>
      <span class="gm-workspace-selection-count" data-role="selection-count"></span>
      <span class="gm-workspace-selection-actions">
        <button type="button" class="gm-workspace-selection-btn" data-action="batch-stage">${t('workspace.stage')}</button>
        <button type="button" class="gm-workspace-selection-btn" data-action="batch-unstage">${t('workspace.unstage')}</button>
        <button type="button" class="gm-workspace-selection-btn gm-workspace-selection-btn--danger"
          data-action="batch-discard">${t('workspace.discard')}</button>
        <button type="button" class="gm-workspace-selection-btn" data-action="batch-clear">${t('filter.clear')}</button>
      </span>
    </div>
  `;
  const commitOverlay = html`
    <div class="gm-dialog-overlay gm-commit-dialog-overlay" hidden>
      <div class="gm-dialog-panel gm-commit-dialog">
        <div class="gm-dialog-title">${t('workspace.commitTitle')}</div>
        <div class="gm-commit-dialog-files" data-role="commit-files"></div>
        ${formHost}
      </div>
    </div>
  `;
  document.body.appendChild(commitOverlay);
  const commitFilesEl = commitOverlay.querySelector<HTMLElement>('[data-role="commit-files"]');
  const refreshError = html`
    <div class="gm-workspace-refresh-error" role="alert" hidden>
      <span>${t('workspace.refreshFailed')}</span>
      <button type="button" data-action="retry">${t('workspace.retry')}</button>
    </div>
  `;
  const ignoreHint = html`
    <div class="gm-workspace-ignore-hint" data-role="ignore-untracked-hint" hidden>
      <span data-role="ignore-untracked-text"></span>
      <button type="button" class="gm-workspace-ignore-show" data-action="show-untracked-files">
        ${t('workspace.showUntrackedFiles')}
      </button>
    </div>
  `;
  const operationBanner = html`
    <div class="gm-workspace-operation" role="status" hidden>
      <span class="gm-workspace-operation-title" data-role="op-title"></span>
      <span class="gm-workspace-operation-hint" data-role="op-hint"></span>
      <span class="gm-workspace-operation-actions">
        <button type="button" class="gm-workspace-op-btn" data-action="op-merge-editor" hidden>${t('merge.open')}</button>
        <button type="button" class="gm-workspace-op-btn gm-workspace-op-btn--primary"
          data-action="op-continue"></button>
        <button type="button" class="gm-workspace-op-btn" data-action="op-skip" hidden></button>
        <button type="button" class="gm-workspace-op-btn gm-workspace-op-btn--danger"
          data-action="op-abort"></button>
      </span>
    </div>
  `;
  const unstagedHost = html`<div class="gm-workspace-section gm-workspace-section--unstaged" data-section="unstaged"></div>`;
  const stagedHost = html`<div class="gm-workspace-section gm-workspace-section--staged" data-section="staged"></div>`;
  const listsHost = html`<div class="gm-workspace-lists"></div>`;
  const sectionResizer = html`
    <div class="gm-workspace-resizer" role="separator" aria-orientation="horizontal" tabindex="0"
      aria-label="${t('workspace.resizeSections')}" title="${t('workspace.resizeSections')}" hidden></div>
  `;
  listsHost.append(unstagedHost, sectionResizer, stagedHost);

  const cleanState = html`
    <div class="gm-workspace-clean" hidden>
      <span class="gm-workspace-clean-icon" aria-hidden="true">${getIcon('checkCircle')}</span>
      <div class="gm-workspace-clean-title">${t('workspace.cleanTitle')}</div>
      <div class="gm-workspace-clean-body">${t('workspace.cleanHint')}</div>
      <div class="gm-workspace-clean-actions">
        <button type="button" class="gm-workspace-clean-action gm-workspace-clean-action--primary"
          data-action="view-history">${t('workspace.allCommits')}</button>
        <button type="button" class="gm-workspace-clean-action"
          data-action="clean-refresh">${t('sidebar.refresh')}</button>
      </div>
    </div>
  `;
  const root = html`<div class="gm-workspace"></div>`;
  root.append(toolbar, selectionBar, operationBanner, refreshError, ignoreHint, listsHost, cleanState, commitBar);
  center.appendChild(root);

  refreshError.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
    void manualRefresh();
  });
  ignoreHint.querySelector('[data-action="show-untracked-files"]')?.addEventListener('click', () => {
    setState(s => { s.ignoreUntrackedFiles = false; });
  });
  cleanState.querySelector('[data-action="view-history"]')?.addEventListener('click', () => {
    options.onViewHistory?.();
  });
  cleanState.querySelector('[data-action="clean-refresh"]')?.addEventListener('click', () => {
    void manualRefresh();
  });
  toolbar.querySelector('[data-action="workspace-refresh"]')?.addEventListener('click', () => {
    void manualRefresh();
  });
  toolbar.querySelector('[data-action="toggle-auto-refresh"]')?.addEventListener('click', () => {
    toggleAutoRefresh();
  });
  toolbar.querySelector('[data-action="open-stash"]')?.addEventListener('click', () => {
    showStashDialog({
      service: options.service,
      directory: options.directory,
      onDone: async () => {
        window.dispatchEvent(new Event(STASHES_REFRESH_EVENT));
        await refreshNow();
        await options.onCommitted();
      },
    });
  });
  selectionBar.querySelector('[data-action="batch-stage"]')?.addEventListener('click', () => {
    void runBatchAction('stage');
  });
  selectionBar.querySelector('[data-action="batch-unstage"]')?.addEventListener('click', () => {
    void runBatchAction('unstage');
  });
  selectionBar.querySelector('[data-action="batch-discard"]')?.addEventListener('click', () => {
    void runBatchAction('discard');
  });
  selectionBar.querySelector('[data-action="batch-clear"]')?.addEventListener('click', () => {
    clearMultiSelection();
    sync();
  });
  operationBanner.querySelector('[data-action="op-continue"]')?.addEventListener('click', () => {
    void continueOperation();
  });
  operationBanner.querySelector('[data-action="op-skip"]')?.addEventListener('click', () => {
    void skipOperation();
  });
  operationBanner.querySelector('[data-action="op-abort"]')?.addEventListener('click', () => {
    void abortOperation();
  });
  operationBanner.querySelector('[data-action="op-merge-editor"]')?.addEventListener('click', () => {
    const status = currentStatus();
    const conflictPath = status?.conflicted?.[0];
    if (!conflictPath) return;
    showThreeWayMergeDialog({
      service: options.service,
      directory: options.directory,
      path: conflictPath,
      onResolved: async () => {
        await refreshNow();
        await options.onCommitted();
      },
    });
  });
  commitBar.querySelector('[data-action="open-commit"]')?.addEventListener('click', () => {
    openCommitDialog();
  });
  commitOverlay.addEventListener('click', (event) => {
    if (event.target === commitOverlay) closeCommitDialog();
  });

  const previewHandle = createWorkspaceDiffPreview(preview);

  const currentStatus = (): WorkspaceStatus | null => getState().workspace.status;

  /** 按当前「忽略未跟踪文件」偏好过滤服务端状态（只影响视图，不改 Git 实际状态） */
  const filterIgnoredUntracked = (raw: WorkspaceStatus): WorkspaceStatus => {
    if (!getState().ignoreUntrackedFiles) return raw;
    if (!raw.unstaged.some(entry => entry.status === 'untracked')) return raw;
    return {
      ...raw,
      unstaged: raw.unstaged.filter(entry => entry.status !== 'untracked'),
    };
  };

  /** 被当前偏好隐藏的未跟踪文件数量（用于顶部提示与一键恢复） */
  const hiddenUntrackedCount = (): number => (
    getState().ignoreUntrackedFiles
      ? (latestRawStatus?.unstaged.filter(entry => entry.status === 'untracked').length ?? 0)
      : 0
  );

  /** 限制比例，保证两侧至少保留可读高度 */
  const clampSplitRatio = (ratio: number): number => {
    const height = listsHost.getBoundingClientRect().height;
    const minRatio = height > 0
      ? Math.min(0.45, MIN_SECTION_HEIGHT_PX / height)
      : 0.15;
    return Math.min(1 - minRatio, Math.max(minRatio, ratio));
  };

  /**
   * 应用分区高度布局
   * 双侧都有内容时按 splitRatio 分配并显示分隔条；只有一侧时另一侧只占自然高度
   */
  const applySplitLayout = (unstagedCount: number, stagedCount: number): void => {
    const effectiveUnstaged = sectionCollapsed.unstaged ? 0 : unstagedCount;
    const effectiveStaged = sectionCollapsed.staged ? 0 : stagedCount;
    const bothNonEmpty = effectiveUnstaged > 0 && effectiveStaged > 0;
    sectionResizer.hidden = !bothNonEmpty;
    if (bothNonEmpty) {
      splitRatio = clampSplitRatio(splitRatio);
      unstagedHost.style.flex = `0 0 ${(splitRatio * 100).toFixed(2)}%`;
      stagedHost.style.flex = '1 1 0';
      sectionResizer.setAttribute('aria-valuenow', String(Math.round(splitRatio * 100)));
    } else {
      unstagedHost.style.flex = '';
      stagedHost.style.flex = '';
    }
  };

  /** 清空多选集合与范围锚点 */
  const clearMultiSelection = (): void => {
    multiSelection.unstaged.clear();
    multiSelection.staged.clear();
    multiAnchor.unstaged = null;
    multiAnchor.staged = null;
    multiSection = null;
  };

  /** 清理状态中已不存在的多选路径 */
  const pruneMultiSelection = (status: WorkspaceStatus): void => {
    for (const section of ['unstaged', 'staged'] as const) {
      const available = new Set(status[section].map(entry => entry.path));
      const selected = multiSelection[section];
      for (const path of [...selected]) {
        if (!available.has(path)) selected.delete(path);
      }
      if (multiAnchor[section] && !available.has(multiAnchor[section]!)) {
        multiAnchor[section] = null;
      }
      if (multiSection === section && selected.size === 0) multiSection = null;
    }
  };

  /** 大仓库/慢仓库的轮询基础间隔与退避上限 */
  const currentBasePollInterval = (): number => (
    workspaceFileCount > LARGE_WORKSPACE_FILE_THRESHOLD
    || lastRefreshDurationMs > SLOW_REFRESH_THRESHOLD_MS
      ? LARGE_POLL_INTERVAL_MS
      : POLL_INTERVAL_MS
  );
  const currentMaxPollInterval = (): number => (
    workspaceFileCount > LARGE_WORKSPACE_FILE_THRESHOLD
    || lastRefreshDurationMs > SLOW_REFRESH_THRESHOLD_MS
      ? LARGE_POLL_MAX_INTERVAL_MS
      : POLL_MAX_INTERVAL_MS
  );

  /** 同步自动刷新按钮的按下态、文案与图标 */
  const updateAutoRefreshButton = (): void => {
    const button = toolbar.querySelector<HTMLButtonElement>('[data-action="toggle-auto-refresh"]');
    if (!button) return;
    const label = t(autoRefreshPaused ? 'workspace.resumeAutoRefresh' : 'workspace.pauseAutoRefresh');
    button.setAttribute('aria-pressed', autoRefreshPaused ? 'true' : 'false');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = getIcon(autoRefreshPaused ? 'play' : 'pause').value;
  };

  /** 同步底部提交入口条摘要：草稿已保存 / Amend 提示（不重复已暂存计数） */
  const updateCommitBarSummary = (): void => {
    const commitSummary = commitBar.querySelector<HTMLElement>('[data-role="commit-summary"]');
    if (!commitSummary) return;
    const formValues = getState().workspace.form;
    const summary = formValues.amend
      ? t('workspace.amendWarning')
      : (formValues.subject.trim() || formValues.body.trim() ? t('workspace.draftSaved') : '');
    commitSummary.textContent = summary;
    commitSummary.hidden = summary === '';
  };

  /** 更新拖动比例并立即反映到布局 */
  const setSplitRatio = (next: number): void => {
    splitRatio = clampSplitRatio(next);
    const status = currentStatus();
    applySplitLayout(status?.unstaged.length ?? 0, status?.staged.length ?? 0);
  };

  const findEntry = (status: WorkspaceStatus, selection: Selection): WorkspaceFileEntry | null => {
    const list = selection.section === 'staged' ? status.staged : status.unstaged;
    return list.find(entry => entry.path === selection.path) ?? null;
  };

  const defaultSelection = (status: WorkspaceStatus): Selection | null => {
    if (status.unstaged[0]) return { path: status.unstaged[0].path, section: 'unstaged' };
    if (status.staged[0]) return { path: status.staged[0].path, section: 'staged' };
    return null;
  };

  /** 渲染提交对话框的「将提交文件」只读清单（提交前明确会包含哪些已暂存文件） */
  const renderCommitFiles = (staged: WorkspaceFileEntry[]): void => {
    const hostEl = commitFilesEl;
    if (!hostEl) return;
    hostEl.replaceChildren();
    if (staged.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gm-commit-files-empty';
      empty.textContent = t('workspace.commitFilesEmpty');
      hostEl.appendChild(empty);
      return;
    }
    const title = document.createElement('div');
    title.className = 'gm-commit-files-title';
    title.textContent = t('workspace.commitFilesSummary', { n: staged.length });
    hostEl.appendChild(title);
    const list = document.createElement('div');
    list.className = 'gm-commit-files-list';
    for (const entry of staged) {
      const row = document.createElement('div');
      row.className = 'gm-commit-files-item';
      const status = document.createElement('span');
      status.className = 'gm-commit-files-status';
      status.textContent = getStatusLabel(entryAsDiff(entry));
      const pathEl = document.createElement('span');
      pathEl.className = 'gm-commit-files-path';
      pathEl.title = entry.path;
      pathEl.textContent = entry.path;
      row.append(status, pathEl);
      list.appendChild(row);
    }
    hostEl.appendChild(list);
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    patchWorkspace({ busy: value });
    // 立刻把 busy 推给列表与表单，操作期间按钮实时禁用
    sync();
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
    const { status, selected, diff, diffLoading, diffError, refreshFailed, loading } = getState().workspace;
    const unstaged = status?.unstaged ?? [];
    const staged = status?.staged ?? [];
    renderCommitFiles(staged);
    const stagedPaths = new Set(staged.map(entry => entry.path));
    const unstagedPaths = new Set(unstaged.map(entry => entry.path));
    const operation = status?.operation ?? null;
    const opTitle = operationBanner.querySelector<HTMLElement>('[data-role="op-title"]');
    const opHint = operationBanner.querySelector<HTMLElement>('[data-role="op-hint"]');
    const opContinue = operationBanner.querySelector<HTMLButtonElement>('[data-action="op-continue"]');
    const opSkip = operationBanner.querySelector<HTMLButtonElement>('[data-action="op-skip"]');
    const opAbort = operationBanner.querySelector<HTMLButtonElement>('[data-action="op-abort"]');
    const opMergeEditor = operationBanner.querySelector<HTMLButtonElement>('[data-action="op-merge-editor"]');
    operationBanner.hidden = operation === null;
    operationBanner.dataset.operation = operation ?? '';
    if (opMergeEditor) {
      opMergeEditor.hidden = (status?.conflicted.length ?? 0) === 0;
      opMergeEditor.disabled = busy;
    }
    if (operation && opTitle && opHint && opContinue && opSkip && opAbort) {
      const isRebase = operation === 'rebase';
      const isCherryPick = operation === 'cherry-pick';
      const isRevert = operation === 'revert';
      const titleKey = isRebase
        ? 'workspace.rebaseInProgress'
        : isCherryPick
          ? 'workspace.cherryPickInProgress'
          : isRevert
            ? 'workspace.revertInProgress'
            : 'workspace.mergeInProgress';
      const continueKey = isRebase
        ? 'conflict.continueRebase'
        : isCherryPick
          ? 'conflict.continueCherryPick'
          : isRevert
            ? 'conflict.continueRevert'
            : 'workspace.continueMerge';
      const abortKey = isRebase
        ? 'conflict.abortRebase'
        : isCherryPick
          ? 'conflict.abortCherryPick'
          : isRevert
            ? 'conflict.abortRevert'
            : 'conflict.abort';
      // 进行中进度：变基第 n/m 个提交、停在 edit、cherry-pick / revert 剩余提交数
      const progress = status?.operationProgress ?? null;
      let hint = t('workspace.operationHint');
      if (progress) {
        if (isRebase && progress.edit) {
          hint = t('conflict.editHint');
        } else if (isRebase && progress.step !== null && progress.total !== null) {
          hint = t('conflict.progressRebase', { step: progress.step, total: progress.total });
        } else if ((isCherryPick || isRevert) && progress.remaining !== null) {
          hint = t('conflict.progressSequence', { n: progress.remaining });
        }
      }
      if (status && status.conflicted.length > 0) {
        const conflictHint = t('conflict.unresolvedHint', { n: status.conflicted.length });
        hint = hint && hint !== t('workspace.operationHint') ? `${hint} · ${conflictHint}` : conflictHint;
      }
      opHint.textContent = hint;
      opTitle.textContent = t(titleKey);
      opContinue.textContent = t(continueKey);
      opAbort.textContent = t(abortKey);
      opSkip.hidden = !(isRebase || isCherryPick);
      opSkip.textContent = t('conflict.skip');
      opSkip.disabled = busy;
      opContinue.disabled = busy;
      opAbort.disabled = busy;
    }
    // 只有整个工作区确实干净且没有进行中的合并/变基时才显示「工作区是干净的」
    const workspaceClean = status !== null
      && unstaged.length === 0
      && staged.length === 0
      && operation === null
      && status.conflicted.length === 0;

    // 空分区只占自然高度，非空分区在空间不足时才有最小可视高度并可内部滚动
    unstagedHost.classList.toggle('gm-workspace-section--empty', unstaged.length === 0 || sectionCollapsed.unstaged);
    stagedHost.classList.toggle('gm-workspace-section--empty', staged.length === 0 || sectionCollapsed.staged);
    applySplitLayout(unstaged.length, staged.length);
    // 整体干净：隐藏空分区与提交表单，换成居中的干净态指引
    root.classList.toggle('gm-workspace--clean', workspaceClean);
    // 干净态铺满整个工作区：去掉中栏与已收起右栏之间的分隔线
    center.classList.toggle('gm-workspace-pane--clean', workspaceClean);
    cleanState.hidden = !workspaceClean;
    if (workspaceClean !== lastClean) {
      lastClean = workspaceClean;
      options.onCleanChange?.(workspaceClean);
    }

    const resolveViewMode = (list: WorkspaceFileEntry[]): WorkspaceFileListMode => (
      effectiveFileListViewMode(fileViewMode, list.map(entry => entry.path))
    );
    unstagedList.update({
      entries: unstaged,
      selectedPath: selected?.section === 'unstaged' ? selected.path : null,
      busy,
      viewMode: resolveViewMode(unstaged),
      emptyMessage: workspaceClean ? t('workspace.cleanBody') : null,
      otherSidePaths: stagedPaths,
      multiSelectedPaths: multiSection === 'unstaged' ? multiSelection.unstaged : undefined,
      collapsed: sectionCollapsed.unstaged,
      onCollapsedChange: (collapsed) => {
        sectionCollapsed.unstaged = collapsed;
        sync();
      },
    });
    stagedList.update({
      entries: staged,
      selectedPath: selected?.section === 'staged' ? selected.path : null,
      busy,
      viewMode: resolveViewMode(staged),
      emptyMessage: null,
      otherSidePaths: unstagedPaths,
      multiSelectedPaths: multiSection === 'staged' ? multiSelection.staged : undefined,
      collapsed: sectionCollapsed.staged,
      onCollapsedChange: (collapsed) => {
        sectionCollapsed.staged = collapsed;
        sync();
      },
    });
    const canPush = status ? (status.remotes.length > 0 && status.currentBranch !== 'HEAD') : true;
    const pushDisabledReason = !status
      ? undefined
      : status.remotes.length === 0
        ? t('workspace.noRemotes')
        : status.currentBranch === 'HEAD'
          ? t('workspace.detachedHead')
          : undefined;
    form.update({
      hasStaged: staged.length > 0,
      canAmend: status?.hasCommits ?? false,
      busy,
      canPush,
      pushDisabledReason,
      // 提交成功后表单状态已被清空：把值同步回输入框（值相同时组件不会回环触发 onChange）
      values: getState().workspace.form,
    });
    commitBar.hidden = workspaceClean;
    updateCommitBarSummary();

    const multiCount = multiSection ? multiSelection[multiSection].size : 0;
    selectionBar.hidden = multiCount === 0 || workspaceClean;
    if (multiCount > 0 && multiSection) {
      const countEl = selectionBar.querySelector<HTMLElement>('[data-role="selection-count"]');
      if (countEl) countEl.textContent = t('workspace.selectedCount', { n: multiCount });
      const stageBtn = selectionBar.querySelector<HTMLButtonElement>('[data-action="batch-stage"]');
      const unstageBtn = selectionBar.querySelector<HTMLButtonElement>('[data-action="batch-unstage"]');
      const discardBtn = selectionBar.querySelector<HTMLButtonElement>('[data-action="batch-discard"]');
      const sectionEntries = multiSection === 'staged' ? staged : unstaged;
      const selectedEntries = sectionEntries.filter(item => multiSelection[multiSection!].has(item.path));
      const hasConflict = selectedEntries.some(item => item.status === 'conflicted');
      if (stageBtn) {
        stageBtn.hidden = multiSection !== 'unstaged';
        stageBtn.disabled = busy;
      }
      if (unstageBtn) {
        unstageBtn.hidden = multiSection !== 'staged';
        unstageBtn.disabled = busy;
      }
      if (discardBtn) {
        discardBtn.hidden = multiSection !== 'unstaged';
        discardBtn.disabled = busy || hasConflict;
        discardBtn.title = hasConflict ? t('op.conflict') : t('workspace.discard');
      }
    }
    refreshError.hidden = !refreshFailed;
    const hiddenCount = hiddenUntrackedCount();
    ignoreHint.hidden = hiddenCount === 0;
    if (hiddenCount > 0) {
      const hintText = ignoreHint.querySelector<HTMLElement>('[data-role="ignore-untracked-text"]');
      if (hintText) hintText.textContent = t('workspace.ignoredUntracked', { n: hiddenCount });
    }

    const entry = status && selected ? findEntry(status, selected) : null;
    // 未跟踪与冲突要显示专门文案，不能落成普通 A/M 状态字符
    const statusLabel = entry
      ? entry.status === 'conflicted'
        ? t('workspace.conflictBadge')
        : entry.status === 'untracked'
          ? t('workspace.untracked')
          : getStatusLabel(entryAsDiff(entry))
      : null;
    // 着色仍按原始状态语义（未跟踪=A 绿色、冲突=M 警告色），与列表保持一致
    const statusKind = entry ? getStatusLabel(entryAsDiff(entry)) : null;
    // 未选中时右栏展示的统计合计：已知条目相加；存在未跟踪（统计未知）时标注 unknown
    const allEntries = [...staged, ...unstaged];
    const knownEntries = allEntries.filter(item => item.additions !== undefined);
    const emptyStats = status && allEntries.length > 0
      ? {
          additions: knownEntries.reduce((sum, item) => sum + (item.additions ?? 0), 0),
          deletions: knownEntries.reduce((sum, item) => sum + (item.deletions ?? 0), 0),
          unknown: knownEntries.length !== allEntries.length,
        }
      : null;
    const sourceEditable = Boolean(entry) && canEditSource({
      binary: entry?.binary === true || diff?.binary === true,
      status: entry?.status,
    });
    // 文件级步进器按「未暂存在前、已暂存在后」的完整顺序计数（与 Alt+↑/↓ 一致）
    const ordered = orderedFiles(status);
    const fileIndex = selected
      ? ordered.findIndex(file => file.path === selected.path && file.section === selected.section)
      : -1;
    const stageAvailable = Boolean(
      entry
      && selected
      && !busy
      && typeof options.service.partialStage === 'function'
      && entry.status !== 'untracked'
      && entry.status !== 'conflicted'
      && !diff?.binary
      && !diff?.truncated,
    );
    previewHandle.update({
      selection: status ? selected : null,
      pathLabel: entry ? (entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path) : null,
      statusLabel,
      statusKind,
      sectionLabel: selected
        ? t(selected.section === 'staged' ? 'workspace.staged' : 'workspace.unstaged')
        : null,
      diff,
      loading: diffLoading || (!status && loading),
      error: diffError,
      onRetry: retryDiff,
      onCopyPath: entry ? () => { void copyPath(entry.path); } : undefined,
      onEditSource: entry && sourceEditable && options.allowHostFiles !== false
        ? () => { void editSource(entry.path); }
        : undefined,
      onContextMenu: entry && selected
        ? (event, diff) => {
            openMenu(event, selected.path, selected.section, {
              binary: diff.binary === true,
            });
          }
        : undefined,
      emptyStats,
      onPrevFile: () => navigateFile(-1),
      onNextFile: () => navigateFile(1),
      filePosition: ordered.length > 0 ? { current: fileIndex, total: ordered.length } : null,
      onChangeStep: (delta) => { stepChange(delta); },
      onExpand: entry && selected ? () => { openWorkspaceDiffWindow(); } : undefined,
      stageMode: stageAvailable && selected ? (selected.section === 'unstaged' ? 'stage' : 'unstage') : null,
      onStageLine: stageAvailable && selected
        ? (lineIndex: number) => { void runPartialStage(selected.section, { lines: [lineIndex] }); }
        : undefined,
      onStageHunk: stageAvailable && selected
        ? (hunkIndex: number) => { void runPartialStage(selected.section, { hunks: [hunkIndex] }); }
        : undefined,
    });
  };

  /** 重新加载当前选中文件的差异（错误态重试） */
  function retryDiff(): void {
    const current = getState().workspace.selected;
    if (current) void loadDiff(current);
  }

  /** 手动刷新状态与当前文件差异（工具栏/干净态/失败重试共用） */
  async function manualRefresh(): Promise<void> {
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-action="workspace-refresh"], [data-action="clean-refresh"], [data-action="retry"]'));
    for (const button of buttons) button.disabled = true;
    try {
      const status = await refreshNow();
      if (status) {
        const selected = getState().workspace.selected;
        if (selected) await loadDiff(selected, { silent: true });
      } else {
        options.toast('error', t('workspace.refreshFailed'));
      }
    } finally {
      if (!disposed) {
        for (const button of buttons) button.disabled = false;
      }
    }
  }

  /** 请求单个文件差异；未开启完整上下文/忽略空白时保持旧参数形态，避免多余请求字段 */
  const requestWorkspaceDiff = (
    path: string,
    section: WorkspaceDiffSection,
    oldPath: string | undefined,
    ignoreWs: boolean,
    fullContext: boolean,
  ): Promise<FileDiff> => {
    if (fullContext) {
      return oldPath
        ? options.service.getWorkspaceDiff(options.directory, path, section, oldPath, ignoreWs, true)
        : options.service.getWorkspaceDiff(options.directory, path, section, undefined, ignoreWs, true);
    }
    if (ignoreWs) {
      return oldPath
        ? options.service.getWorkspaceDiff(options.directory, path, section, oldPath, true)
        : options.service.getWorkspaceDiff(options.directory, path, section, undefined, true);
    }
    return oldPath
      ? options.service.getWorkspaceDiff(options.directory, path, section, oldPath)
      : options.service.getWorkspaceDiff(options.directory, path, section);
  };

  /**
   * 载入选中文件差异（序号防串台）
   * @param selection 选中项
   * @param options.silent 静默刷新（轮询触发）：不显示加载态，内容未变不重绘，失败不清空当前差异
   */
  const loadDiff = async (
    selection: Selection,
    loadOptions: { silent?: boolean } = {},
  ): Promise<void> => {
    const silent = Boolean(loadOptions.silent);
    if (silent && getState().workspace.diffLoading) return;
    const seq = ++diffSeq;
    if (!silent) {
      patchWorkspace({ diffLoading: true, diffError: false });
      sync();
    }
    try {
      const status = currentStatus();
      const entry = status ? findEntry(status, selection) : null;
      // 已跟踪的二进制文件 git diff 没有 hunk，直接给出二进制提示，避免落到「无差异」
      if (entry?.binary) {
        const previousDiff = getState().workspace.diff;
        const binaryDiff: FileDiff = {
          path: entry.path,
          oldPath: entry.oldPath,
          status: entry.status as FileDiff['status'],
          additions: 0,
          deletions: 0,
          lines: [],
          binary: true,
        };
        const stableDiff = previousDiff && sameDiffContent(previousDiff, binaryDiff) ? previousDiff : binaryDiff;
        if (silent && stableDiff === previousDiff) return;
        patchWorkspace({
          diff: stableDiff,
          diffLoading: false,
          diffError: false,
        });
        sync();
        return;
      }
      // 冲突文件是 combined diff（@@@ 双前缀），普通解析器会错位；
      // 退化为读取工作区文件合成全新增，至少能正确看到冲突标记
      const section: WorkspaceDiffSection = selection.section === 'staged'
        ? 'staged'
        : (entry?.status === 'untracked' || entry?.status === 'conflicted') ? 'untracked' : 'unstaged';
      // 重命名条目把 oldPath 一起带给 service，避免 staged 侧再跑全量 status 反查来源
      const fetched = await requestWorkspaceDiff(
        selection.path,
        section,
        entry?.oldPath,
        getState().diffIgnoreWhitespace,
        getState().diffFullContext,
      );
      if (disposed || seq !== diffSeq) return;
      const latestSelected = getState().workspace.selected;
      if (!latestSelected || latestSelected.path !== selection.path || latestSelected.section !== selection.section) return;
      const workspaceNow = getState().workspace;
      const statusNow = workspaceNow.status;
      const previousDiff = workspaceNow.diff;
      const diff = previousDiff && sameDiffContent(previousDiff, fetched) ? previousDiff : fetched;
      // 未跟踪/冲突文件没有 numstat；大改动集（超过 core 阈值）条目也会缺省 additions/deletions，
      // 打开差异后按条目所在分区回填，列表与合计不再显示未知
      const statsUnknown = entry !== null && (
        entry.additions === undefined || entry.deletions === undefined
      );
      const needsStatsBackfill = Boolean(
        statusNow && (entry?.status === 'untracked' || entry?.status === 'conflicted' || statsUnknown),
      );
      if (silent && diff === previousDiff && !needsStatsBackfill) return;
      if (statusNow && needsStatsBackfill) {
        const sectionKey: WorkspaceSection = selection.section;
        const targetList = statusNow[sectionKey];
        const target = targetList.find(item => item.path === selection.path);
        const statsChanged = !target
          || target.additions !== diff.additions
          || target.deletions !== diff.deletions;
        if (!silent || statsChanged || diff !== previousDiff) {
          patchWorkspace({
            status: {
              ...statusNow,
              [sectionKey]: targetList.map(item => item.path === selection.path
                ? {
                    ...item,
                    additions: diff.additions,
                    deletions: diff.deletions,
                    ...(diff.binary ? { binary: true } : {}),
                  }
                : item),
            },
            diff,
            diffLoading: false,
            diffError: false,
          });
          sync();
        }
      } else {
        patchWorkspace({ diff, diffLoading: false, diffError: false });
        sync();
      }
    } catch (error) {
      if (disposed || seq !== diffSeq) return;
      console.error(JSON.stringify({ prefix: '[workspace]', event: 'diff_error', error: errorText(error) }));
      if (silent) return;
      patchWorkspace({ diff: null, diffLoading: false, diffError: true });
      sync();
    }
  };

  /** 激活单个文件作为当前预览 */
  const activateSelection = (path: string, section: WorkspaceSection): void => {
    const current = getState().workspace.selected;
    if (current?.path === path && current.section === section) {
      // 再次点击已选中的文件：重新加载差异（文件可能在外部被修改）
      if (!getState().workspace.diffLoading) lastLoadPromise = loadDiff({ path, section });
      return;
    }
    patchWorkspace({ selected: { path, section }, diff: null, diffError: false, diffLoading: false });
    sync();
    lastLoadPromise = loadDiff({ path, section });
  };

  /** 选中文件（带 Ctrl/Cmd/Shift 时进入多选批量操作） */
  const select = (
    path: string,
    section: WorkspaceSection,
    modifiers?: WorkspaceFileListSelectionModifiers,
  ): void => {
    const multi = Boolean(modifiers && (modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey));
    if (!multi) {
      clearMultiSelection();
      multiAnchor[section] = path;
      activateSelection(path, section);
      return;
    }
    const status = currentStatus();
    if (!status) return;
    if (multiSection !== section) {
      multiSelection.unstaged.clear();
      multiSelection.staged.clear();
      multiSection = section;
    }
    const list = section === 'staged' ? status.staged : status.unstaged;
    const selected = multiSelection[section];
    if (modifiers!.shiftKey) {
      const current = getState().workspace.selected;
      const anchor = multiAnchor[section] ?? (current?.section === section ? current.path : path);
      const anchorIndex = list.findIndex(entry => entry.path === anchor);
      const targetIndex = list.findIndex(entry => entry.path === path);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const [from, to] = anchorIndex <= targetIndex
          ? [anchorIndex, targetIndex]
          : [targetIndex, anchorIndex];
        for (let i = from; i <= to; i += 1) {
          const entry = list[i];
          if (entry) selected.add(entry.path);
        }
      } else {
        selected.add(path);
      }
    } else if (selected.has(path)) {
      selected.delete(path);
    } else {
      selected.add(path);
    }
    multiAnchor[section] = path;
    if (selected.size === 0) multiSection = null;
    // 预览跟随最后一次点击；同一文件不重复加载
    const current = getState().workspace.selected;
    if (!current || current.path !== path || current.section !== section) {
      patchWorkspace({ selected: { path, section }, diff: null, diffError: false, diffLoading: false });
      sync();
      lastLoadPromise = loadDiff({ path, section });
    } else {
      sync();
    }
  };

  /**
   * 把上一轮已回填的统计合并进新状态
   * 轮询每次拿到的未跟踪/冲突文件与大改动集条目都没有 numstat，
   * 直接替换会让已打开文件的统计闪回未知
   */
  const mergeKnownStats = (incoming: WorkspaceStatus, previous: WorkspaceStatus | null): WorkspaceStatus => {
    if (!previous) return incoming;
    const mergeList = (
      incomingList: WorkspaceFileEntry[],
      previousList: WorkspaceFileEntry[],
    ): { list: WorkspaceFileEntry[]; changed: boolean } => {
      const known = new Map<string, { additions?: number; deletions?: number; binary?: boolean }>();
      for (const entry of previousList) {
        if (
          (entry.additions !== undefined && entry.deletions !== undefined)
          || entry.binary !== undefined
        ) {
          known.set(entry.path, {
            additions: entry.additions,
            deletions: entry.deletions,
            binary: entry.binary,
          });
        }
      }
      if (known.size === 0) return { list: incomingList, changed: false };
      let changed = false;
      const list = incomingList.map((entry) => {
        const cached = known.get(entry.path);
        if (!cached) return entry;
        let next = entry;
        if (
          (next.additions === undefined || next.deletions === undefined)
          && cached.additions !== undefined
          && cached.deletions !== undefined
        ) {
          next = { ...next, additions: cached.additions, deletions: cached.deletions };
        }
        if (next.binary === undefined && cached.binary !== undefined) {
          next = { ...next, binary: cached.binary };
        }
        if (next !== entry) changed = true;
        return next;
      });
      return { list, changed };
    };
    const unstaged = mergeList(incoming.unstaged, previous.unstaged);
    const staged = mergeList(incoming.staged, previous.staged);
    if (!unstaged.changed && !staged.changed) return incoming;
    return { ...incoming, unstaged: unstaged.list, staged: staged.list };
  };

  /** 应用新状态并尽量保持选中 */
  const applyStatus = (rawStatus: WorkspaceStatus): void => {
    latestRawStatus = rawStatus;
    const status = filterIgnoredUntracked(rawStatus);
    const previous = getState().workspace.status;
    const current = getState().workspace.selected;
    const merged = mergeKnownStats(status, previous);
    pruneMultiSelection(merged);
    const stillThere = current ? findEntry(merged, current) : null;
    // 轮询后文件可能在未暂存 / 已暂存之间移动（例如外部 git add）：同路径跨区跟随，避免预览跳到首个文件
    const movedSection = current && !stillThere
      ? (merged.staged.some(entry => entry.path === current.path)
        ? { path: current.path, section: 'staged' as WorkspaceSection }
        : merged.unstaged.some(entry => entry.path === current.path)
          ? { path: current.path, section: 'unstaged' as WorkspaceSection }
          : null)
      : null;
    const next = stillThere ? current : (movedSection ?? defaultSelection(merged));
    const selectionChanged = !stillThere;

    patchWorkspace({
      status: merged,
      loading: false,
      refreshFailed: false,
      ...(selectionChanged ? { selected: next, diff: null, diffError: false, diffLoading: false } : {}),
    });
    sync();
    if (selectionChanged) {
      if (next) void loadDiff(next);
      return;
    }
    if (!current || !stillThere || getState().workspace.diffLoading) return;
    const previousEntry = previous ? findEntry(previous, current) : null;
    const untracked = stillThere.status === 'untracked' || stillThere.status === 'conflicted';
    const statsChanged = Boolean(previousEntry) && (
      previousEntry!.status !== stillThere.status
      || previousEntry!.additions !== stillThere.additions
      || previousEntry!.deletions !== stillThere.deletions
      || Boolean(previousEntry!.binary) !== Boolean(stillThere.binary)
    );
    // 轮询静默刷新选中文件：未跟踪/冲突文件没有 numstat，需主动重算统计；
    // 其他文件仅在状态统计变化时刷新，无变化不会触发重绘
    if (untracked || statsChanged) void loadDiff(current, { silent: true });
  };

  /** 拉取状态 */
  const refreshNow = async (): Promise<WorkspaceStatus | null> => {
    // 轮询/聚焦/操作后刷新共用：上一次未返回时直接跳过，避免慢仓库上请求互相取代
    if (inFlight) return null;
    inFlight = true;
    const seq = ++statusSeq;
    const startedAt = Date.now();
    if (!getState().workspace.status) {
      patchWorkspace({ loading: true });
      sync();
    }
    let status: WorkspaceStatus;
    try {
      status = await options.service.getWorkspaceStatus(options.directory);
    } catch (error) {
      // 只有网络/命令失败计入刷新失败；渲染异常不应被误报为状态刷新失败
      if (seq === statusSeq) {
        failureCount += 1;
        console.error(JSON.stringify({ prefix: '[workspace]', event: 'status_error', error: errorText(error) }));
        patchWorkspace({ loading: false, refreshFailed: failureCount >= REFRESH_FAILURE_THRESHOLD });
        sync();
      }
      return null;
    } finally {
      inFlight = false;
    }
    if (disposed || seq !== statusSeq) return null;
    failureCount = 0;
    lastRefreshDurationMs = Date.now() - startedAt;
    const visibleForMetrics = filterIgnoredUntracked(status);
    workspaceFileCount = visibleForMetrics.staged.length + visibleForMetrics.unstaged.length;
    // 无变化时指数退避，有变化立即恢复基础节奏；大仓库/慢请求使用更长的间隔与上限
    const signature = statusSignature(visibleForMetrics);
    if (signature === lastStatusSignature) {
      pollDelay = Math.min(
        Math.max(pollDelay * 2, currentBasePollInterval()),
        currentMaxPollInterval(),
      );
    } else {
      lastStatusSignature = signature;
      pollDelay = currentBasePollInterval();
    }
    lastStatusAt = Date.now();
    setState(s => { s.lastRefreshedAt = lastStatusAt; });
    applyStatus(status);
    return visibleForMetrics;
  };

  /** 操作后的下一个选中项 */
  const nextSelectionAfter = (
    status: WorkspaceStatus,
    section: WorkspaceSection,
    path: string,
    /** 操作前的列表位置：操作后该文件已不在列表，必须用旧索引 */
    originalIndex: number,
  ): Selection | null => {
    const list = section === 'staged' ? status.staged : status.unstaged;
    const rest = list.filter(entry => entry.path !== path);
    if (rest.length > 0) {
      const pick = rest[Math.min(Math.max(originalIndex, 0), rest.length - 1)]!;
      return { path: pick.path, section };
    }
    const otherSection: WorkspaceSection = section === 'staged' ? 'unstaged' : 'staged';
    const other = otherSection === 'staged' ? status.staged : status.unstaged;
    return other[0] ? { path: other[0].path, section: otherSection } : null;
  };

  /** 单文件动作 */
  /** 逐行 / 按块暂存（staged 侧为反向取消暂存） */
  const runPartialStage = async (
    section: WorkspaceSection,
    selection: { hunks?: number[]; lines?: number[] },
  ): Promise<void> => {
    if (busy) return;
    const selected = getState().workspace.selected;
    if (!selected) return;
    if (typeof options.service.partialStage !== 'function') return;
    setBusy(true);
    try {
      const result = await options.service.partialStage(options.directory, selected.path, section, selection);
      statusSeq += 1;
      const merged = mergeKnownStats(result.status, currentStatus());
      pruneMultiSelection(merged);
      const stillThere = findEntry(merged, selected);
      const next = stillThere ? selected : defaultSelection(merged);
      patchWorkspace({
        status: merged,
        selected: next,
        diff: null,
        diffError: false,
        diffLoading: false,
      });
      sync();
      if (next) void loadDiff(next);
    } catch (error) {
      const payload = formatOperationError(errorText(error), 'op.failed');
      options.toast('error', payload.message, payload.copy);
      await refreshNow();
    } finally {
      setBusy(false);
      sync();
    }
  };

  const runAction = async (
    kind: 'stage' | 'unstage' | 'discard',
    path: string,
    section: WorkspaceSection,
  ): Promise<void> => {
    if (busy) return;
    const status = currentStatus();
    const entry = status ? findEntry(status, { path, section }) : null;
    if (!status || !entry) return;
    const listAtStart = section === 'staged' ? status.staged : status.unstaged;
    const originalIndex = Math.max(0, listAtStart.findIndex(item => item.path === path));

    if (kind === 'discard') {
      // 冲突文件不能用 checkout 丢弃（git 会报 path is unmerged），先让用户解决冲突
      if (entry.status === 'conflicted') {
        options.toast('error', t('op.conflict'));
        return;
      }
      const untracked = entry.status === 'untracked';
      const ok = await options.confirm(
        t(untracked ? 'workspace.discardUntrackedConfirm' : 'workspace.discardTrackedConfirm', { path }),
        true,
        t('workspace.discard'),
      );
      if (!ok) return;
    }

    setBusy(true);
    try {
      // 重命名取消暂存要同时重置旧路径，否则会留下「已暂存删除 + 未跟踪新文件」
      const targetPaths = kind === 'unstage' && entry.oldPath
        ? [entry.oldPath, path]
        : [path];
      const result = kind === 'stage'
        ? await options.service.stageFiles(options.directory, targetPaths)
        : kind === 'unstage'
          ? await options.service.unstageFiles(options.directory, targetPaths)
          : await options.service.discardFiles(options.directory, [path]);
      // 让在途轮询的旧快照失效，避免它覆盖操作后的新状态
      statusSeq += 1;
      latestRawStatus = result.status;
      const visibleResult = filterIgnoredUntracked(result.status);
      const next = nextSelectionAfter(visibleResult, section, path, originalIndex);
      const merged = mergeKnownStats(visibleResult, currentStatus());
      pruneMultiSelection(merged);
      patchWorkspace({
        status: merged,
        selected: next,
        diff: null,
        diffError: false,
        diffLoading: false,
      });
      sync();
      if (next) void loadDiff(next);
    } catch (error) {
      const payload = formatOperationError(errorText(error), 'op.failed');
      options.toast('error', payload.message, payload.copy);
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
    const source = section === 'staged' ? status.staged : status.unstaged;
    if (source.length === 0) return;

    setBusy(true);
    try {
      // 整侧走 addAll/unstageAll：避免数千路径拼命令行，也能正确处理 staged rename
      const result = section === 'staged'
        ? await options.service.unstageAll(options.directory)
        : getState().ignoreUntrackedFiles
          // 忽略未跟踪时只暂存当前可见的已跟踪改动，避免把隐藏的未跟踪文件一起 add
          ? await options.service.stageFiles(options.directory, source.map(entry => entry.path))
          : await options.service.stageAll(options.directory);
      statusSeq += 1;
      latestRawStatus = result.status;
      const visibleResult = filterIgnoredUntracked(result.status);
      // 整侧搬空后切到另一侧第一个文件，而不是清空右栏
      const otherSection: WorkspaceSection = section === 'staged' ? 'unstaged' : 'staged';
      const otherList = otherSection === 'staged' ? visibleResult.staged : visibleResult.unstaged;
      const next = otherList[0] ? { path: otherList[0].path, section: otherSection } : null;
      const merged = mergeKnownStats(visibleResult, currentStatus());
      clearMultiSelection();
      patchWorkspace({
        status: merged,
        selected: next,
        diff: null,
        diffError: false,
        diffLoading: false,
      });
      sync();
      if (next) void loadDiff(next);
    } catch (error) {
      const payload = formatOperationError(errorText(error), 'op.failed');
      options.toast('error', payload.message, payload.copy);
      await refreshNow();
    } finally {
      setBusy(false);
      sync();
    }
  };

  /** 多选批量操作：暂存 / 取消暂存 / 丢弃当前多选侧的文件 */
  const runBatchAction = async (
    kind: 'stage' | 'unstage' | 'discard',
  ): Promise<void> => {
    if (busy || !multiSection) return;
    const section = multiSection;
    const status = currentStatus();
    if (!status) return;
    const selected = multiSelection[section];
    const list = section === 'staged' ? status.staged : status.unstaged;
    const entries = list.filter(entry => selected.has(entry.path));
    if (entries.length === 0) return;

    if (kind === 'discard') {
      if (entries.some(entry => entry.status === 'conflicted')) {
        // 冲突文件不能 checkout 丢弃，与单文件动作保持一致
        options.toast('error', t('op.conflict'));
        return;
      }
      const ok = await options.confirm(
        t('workspace.discardBatchConfirm', { n: entries.length }),
        true,
        t('workspace.discard'),
      );
      if (!ok) return;
    }

    setBusy(true);
    try {
      // 取消暂存重命名条目时同时重置旧路径，避免留下「已暂存删除 + 未跟踪新文件」
      const targetPaths = kind === 'unstage'
        ? entries.flatMap(entry => (entry.oldPath ? [entry.oldPath, entry.path] : [entry.path]))
        : entries.map(entry => entry.path);
      const result = kind === 'stage'
        ? await options.service.stageFiles(options.directory, targetPaths)
        : kind === 'unstage'
          ? await options.service.unstageFiles(options.directory, targetPaths)
          : await options.service.discardFiles(options.directory, targetPaths);
      statusSeq += 1;
      latestRawStatus = result.status;
      const merged = mergeKnownStats(filterIgnoredUntracked(result.status), currentStatus());
      for (const entry of entries) {
        multiSelection.unstaged.delete(entry.path);
        multiSelection.staged.delete(entry.path);
      }
      multiAnchor[section] = null;
      if (multiSelection[section].size === 0) multiSection = null;
      pruneMultiSelection(merged);
      const current = getState().workspace.selected;
      const stillThere = current ? findEntry(merged, current) : null;
      const next = stillThere ? current : defaultSelection(merged);
      patchWorkspace({
        status: merged,
        selected: next,
        diff: stillThere ? getState().workspace.diff : null,
        diffError: false,
        diffLoading: false,
      });
      sync();
      if (!stillThere && next) void loadDiff(next);
    } catch (error) {
      const payload = formatOperationError(errorText(error), 'op.failed');
      options.toast('error', payload.message, payload.copy);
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
        options.toast('error', t('workspace.copyFailed'));
      }
    }
  };

  /** 编辑源文件（读写走宿主文件能力） */
  const editSource = async (path: string): Promise<void> => {
    if (options.allowHostFiles === false) {
      options.toast('info', t('project.editSourceSessionOnly'));
      return;
    }
    try {
      const file = await host.readFile(path);
      // 兜底：二进制内容不进入文本编辑器（正常入口已在文件不可编辑时不显示）
      if (looksBinaryContent(file.content)) {
        options.toast('error', t('file.binaryFile'));
        return;
      }
      showTextDialog({
        title: t('file.editSource'),
        subtitle: path,
        path,
        content: file.content,
        onSave: async (next) => { await host.writeFile(path, next); },
      });
    } catch (error) {
      const payload = formatOperationError(errorText(error), 'op.failed');
      options.toast('error', payload.message, payload.copy);
    }
  };

  /** 构建本地更改大窗口的列表元数据（逐行差异选中时懒加载） */
  const buildWorkspaceWindowDiffs = (): FileDiff[] => {
    const status = currentStatus();
    if (!status) return [];
    const signature = JSON.stringify([status.unstaged, status.staged]);
    if (signature === workspaceWindowDiffsSignature) return workspaceWindowDiffsCache;
    workspaceWindowDiffsSignature = signature;
    const stagedPaths = new Set(status.staged.map(item => item.path));
    const unstagedPaths = new Set(status.unstaged.map(item => item.path));
    const entryToDiff = (entry: WorkspaceFileEntry, section: WorkspaceSection): FileDiff => {
      const duplicated = section === 'staged'
        ? unstagedPaths.has(entry.path)
        : stagedPaths.has(entry.path);
      const listSuffix = duplicated
        ? ` · ${t(section === 'staged' ? 'workspace.staged' : 'workspace.unstaged')}`
        : '';
      return {
        id: `${section}:${entry.path}`,
        path: entry.path,
        oldPath: entry.oldPath,
        status: entry.status as FileDiff['status'],
        additions: entry.additions ?? 0,
        deletions: entry.deletions ?? 0,
        lines: [],
        binary: entry.binary,
        listSuffix,
      };
    };
    workspaceWindowDiffsCache = [
      ...status.unstaged.map(entry => entryToDiff(entry, 'unstaged')),
      ...status.staged.map(entry => entryToDiff(entry, 'staged')),
    ];
    return workspaceWindowDiffsCache;
  };

  /** 按需获取本地更改单个文件的完整差异（大窗口用，遵循全局忽略空白开关） */
  const loadWorkspaceWindowDiff = async (meta: FileDiff): Promise<FileDiff> => {
    const id = meta.id ?? '';
    const section: WorkspaceSection = id.startsWith('staged:') ? 'staged' : 'unstaged';
    const diffSection: WorkspaceDiffSection = section === 'staged'
      ? 'staged'
      : (meta.status === 'untracked' || meta.status === 'conflicted') ? 'untracked' : 'unstaged';
    return requestWorkspaceDiff(
      meta.path,
      diffSection,
      meta.oldPath,
      getState().diffIgnoreWhitespace,
      getState().diffFullContext,
    );
  };

  /** 打开本地更改差异大窗口（全屏分析，列表选择与主面板选中保持同步） */
  function openWorkspaceDiffWindow(): void {
    const status = currentStatus();
    const selected = getState().workspace.selected;
    if (!status || !selected) return;
    workspaceWindowHandle = showFileDiffWindow({
      title: t('workspace.localChanges'),
      diffs: buildWorkspaceWindowDiffs(),
      selectedKey: `${selected.section}:${selected.path}`,
      service: options.service,
      directory: options.directory,
      allowHostFiles: options.allowHostFiles !== false,
      getDiffs: buildWorkspaceWindowDiffs,
      loadDiff: loadWorkspaceWindowDiff,
      onShowDiff: (_path, diff) => {
        const id = diff.id ?? '';
        const section: WorkspaceSection = id.startsWith('staged:') ? 'staged' : 'unstaged';
        const current = getState().workspace.selected;
        if (current?.path !== diff.path || current.section !== section) {
          select(diff.path, section);
        }
      },
      onFileContextMenu: (event, diff, selectInWindow) => {
        const id = diff.id ?? '';
        const section: WorkspaceSection = id.startsWith('staged:') ? 'staged' : 'unstaged';
        openMenu(event, diff.path, section, {
          onShowDiff: selectInWindow,
          binary: diff.binary === true,
        });
      },
    });
  }

  /** 解决冲突文件：使用当前版本 / 传入版本 / 保留工作区内容并标记已解决 */
  const resolveConflictFile = async (
    path: string,
    action: 'ours' | 'theirs' | 'mark-resolved',
  ): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await options.service.resolveConflict(options.directory, path, action);
      statusSeq += 1;
      latestRawStatus = result.status;
      const merged = mergeKnownStats(filterIgnoredUntracked(result.status), currentStatus());
      pruneMultiSelection(merged);
      // 解决后文件会被 git add 进入已暂存侧；保持选中，找不到时回退到列表首个文件
      const inStaged = merged.staged.find(entry => entry.path === path);
      const inUnstaged = merged.unstaged.find(entry => entry.path === path);
      const next: Selection | null = inStaged
        ? { path, section: 'staged' }
        : inUnstaged
          ? { path, section: 'unstaged' }
          : merged.unstaged[0]
            ? { path: merged.unstaged[0].path, section: 'unstaged' }
            : merged.staged[0]
              ? { path: merged.staged[0].path, section: 'staged' }
              : null;
      patchWorkspace({
        status: merged,
        selected: next,
        diff: null,
        diffError: false,
        diffLoading: false,
      });
      sync();
      if (next) void loadDiff(next);
      const doneKey = action === 'ours'
        ? 'workspace.useOursDone'
        : action === 'theirs'
          ? 'workspace.useTheirsDone'
          : 'workspace.markResolvedDone';
      options.toast('success', t(doneKey, { path }));
    } catch (error) {
      const payload = formatOperationError(errorText(error), 'workspace.resolveFailed');
      options.toast('error', payload.message, payload.copy);
      await refreshNow();
    } finally {
      setBusy(false);
      sync();
    }
  };

  /** 右键菜单 */
  const openMenu = (
    event: MouseEvent,
    path: string,
    section: WorkspaceSection,
    overrides: { onShowDiff?: () => void; binary?: boolean } = {},
  ): void => {
    const status = currentStatus();
    const entry = status ? findEntry(status, { path, section }) : null;
    if (!entry) return;
    const workspace = getState().workspace;
    const selected = workspace.selected;
    const selectedDiff = selected?.path === path && selected.section === section ? workspace.diff : null;
    const sourceEditable = canEditSource({
      binary: overrides.binary === true || entry.binary === true || selectedDiff?.binary === true,
      status: entry.status,
    });
    showWorkspaceContextMenu(event, section, entry.status, {
      onStage: () => { void runAction('stage', path, section); },
      onUnstage: () => { void runAction('unstage', path, section); },
      onDiscard: () => { void runAction('discard', path, section); },
      onShowDiff: overrides.onShowDiff ?? (() => select(path, section)),
      onCopyPath: () => { void copyPath(path); },
      onEditSource: () => { void editSource(path); },
      canEditSource: options.allowHostFiles !== false,
      sourceEditable,
      ...(entry.status === 'conflicted'
        ? {
            onUseOurs: () => { void resolveConflictFile(path, 'ours'); },
            onUseTheirs: () => { void resolveConflictFile(path, 'theirs'); },
            onMarkResolved: () => { void resolveConflictFile(path, 'mark-resolved'); },
          }
        : {}),
    });
  };

  /** 文件顺序：未暂存在前、已暂存在后（文件间快捷跳转与按钮共用） */
  const orderedFiles = (status: WorkspaceStatus | null): Array<{ path: string; section: WorkspaceSection }> => {
    if (!status) return [];
    return [
      ...status.unstaged.map(entry => ({ path: entry.path, section: 'unstaged' as WorkspaceSection })),
      ...status.staged.map(entry => ({ path: entry.path, section: 'staged' as WorkspaceSection })),
    ];
  };
  /** 跳到上/下一个文件（循环），并滚动到对应行 */
  const navigateFile = (delta: number): void => {
    const files = orderedFiles(currentStatus());
    if (files.length === 0) return;
    const selected = getState().workspace.selected;
    const currentIndex = selected
      ? files.findIndex(f => f.path === selected.path && f.section === selected.section)
      : -1;
    const nextIndex = currentIndex < 0
      ? (delta > 0 ? 0 : files.length - 1)
      : (currentIndex + delta + files.length) % files.length;
    const target = files[nextIndex]!;
    select(target.path, target.section);
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-path]'));
    const row = rows.find(el => el.getAttribute('data-path') === target.path);
    row?.scrollIntoView?.({ block: 'nearest' });
  };
  /**
   * 按文件顺序循环查找下一个有更改块的文件，切过去并落到第一处（向后）/最后一处（向前）
   * 工作区差异按需加载：等待目标文件加载完成后再落点；加载期间用户切换文件则放弃本次遍历
   */
  const travelChanges = async (
    step: 1 | -1,
    seq: number,
    files: Array<{ path: string; section: WorkspaceSection }>,
  ): Promise<void> => {
    const total = files.length;
    const current = getState().workspace.selected;
    const startIndex = current
      ? files.findIndex(file => file.path === current.path && file.section === current.section)
      : -1;
    for (let offset = 1; offset <= total; offset += 1) {
      if (disposed || seq !== changeTravelSeq) return;
      const index = step > 0
        ? (startIndex < 0 ? offset - 1 : (startIndex + offset) % total)
        : (startIndex < 0 ? total - offset : ((startIndex - offset) % total + total) % total);
      const target = files[index];
      if (!target) continue;
      const selected = getState().workspace.selected;
      const same = Boolean(selected && selected.path === target.path && selected.section === target.section);
      if (same) {
        // 绕回当前文件（或当前文件没有更改块）：只重置选中项再试，不重新请求差异
        if (previewHandle.navigateChange(step, true) === 'moved') return;
        continue;
      }
      activateSelection(target.path, target.section);
      const load = lastLoadPromise;
      await load;
      if (disposed || seq !== changeTravelSeq) return;
      const now = getState().workspace.selected;
      if (!now || now.path !== target.path || now.section !== target.section) return;
      if (previewHandle.navigateChange(step, true) === 'moved') return;
    }
  };
  /**
   * 文件内上一处/下一处更改
   * 到达当前文件首/尾（或当前文件没有可跳转的更改块）时，切到相邻有更改文件并落到其首/末处；
   * 跨完全部文件后回到当前文件首/末处（单文件时表现为文件内循环）。
   */
  const stepChange = (delta: number): boolean => {
    if (disposed || delta === 0) return false;
    const step: 1 | -1 = delta > 0 ? 1 : -1;
    changeTravelSeq += 1;
    const seq = changeTravelSeq;
    const result = previewHandle.navigateChange(step);
    if (result === 'moved') return true;
    // 当前文件差异仍在加载：本次按键不切文件，避免把「尚未渲染」误判成没有更改
    if (getState().workspace.diffLoading) return true;
    const files = orderedFiles(currentStatus());
    if (files.length === 0) return false;
    void travelChanges(step, seq, files);
    return true;
  };

  /** 切换列表展示方式：未暂存与已暂存保持同步 */
  const setFileViewMode = (mode: WorkspaceFileListMode): void => {
    if (fileViewMode === mode) return;
    fileViewMode = mode;
    sync();
  };

  const unstagedList = createWorkspaceFileList(unstagedHost, {
    section: 'unstaged',
    entries: [],
    selectedPath: null,
    busy: false,
    viewMode: 'flat',
    otherSidePaths: new Set(),
    onSelect: (path, modifiers) => select(path, 'unstaged', modifiers),
    onAction: path => { void runAction('stage', path, 'unstaged'); },
    onAll: () => { void runAll('unstaged'); },
    onContextMenu: (event, path) => openMenu(event, path, 'unstaged'),
    onViewModeChange: setFileViewMode,
    onDiscard: path => { void runAction('discard', path, 'unstaged'); },
    onCollapsedChange: (collapsed) => {
      sectionCollapsed.unstaged = collapsed;
      sync();
    },
  });

  const stagedList = createWorkspaceFileList(stagedHost, {
    section: 'staged',
    entries: [],
    selectedPath: null,
    busy: false,
    viewMode: 'flat',
    otherSidePaths: new Set(),
    onSelect: (path, modifiers) => select(path, 'staged', modifiers),
    onAction: path => { void runAction('unstage', path, 'staged'); },
    onAll: () => { void runAll('staged'); },
    onContextMenu: (event, path) => openMenu(event, path, 'staged'),
    onViewModeChange: setFileViewMode,
    onCollapsedChange: (collapsed) => {
      sectionCollapsed.staged = collapsed;
      sync();
    },
  });

  // 拖拽文件到另一侧分区：未暂存 → 已暂存暂存文件，已暂存 → 未暂存取消暂存
  let wsDrag: { section: WorkspaceSection; path: string } | null = null;
  const clearWorkspaceDropClasses = (): void => {
    for (const el of Array.from(listsHost.querySelectorAll<HTMLElement>(
      '.gm-workspace-section--drop-target, .gm-workspace-file--dragging',
    ))) {
      el.classList.remove('gm-workspace-section--drop-target', 'gm-workspace-file--dragging');
    }
  };
  listsHost.addEventListener('dragstart', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.gm-workspace-file[data-path]');
    if (!row) return;
    const hostEl = row.closest<HTMLElement>('[data-section]');
    const section: WorkspaceSection | null = hostEl?.getAttribute('data-section') === 'staged'
      ? 'staged'
      : hostEl?.getAttribute('data-section') === 'unstaged' ? 'unstaged' : null;
    const path = row.getAttribute('data-path');
    if (!section || !path || busy) return;
    wsDrag = { section, path };
    try {
      const transfer = (event as DragEvent).dataTransfer;
      if (transfer) {
        transfer.setData('text/plain', `gm-workspace-file:${section}:${path}`);
        transfer.effectAllowed = 'move';
      }
    } catch {
      // ignore
    }
    row.classList.add('gm-workspace-file--dragging');
  });
  listsHost.addEventListener('dragover', (event) => {
    if (!wsDrag) return;
    const sectionEl = (event.target as HTMLElement).closest<HTMLElement>('[data-section]');
    const targetSection = sectionEl?.getAttribute('data-section');
    if (!sectionEl || (targetSection !== 'staged' && targetSection !== 'unstaged') || targetSection === wsDrag.section) {
      return;
    }
    event.preventDefault();
    try {
      const transfer = (event as DragEvent).dataTransfer;
      if (transfer) transfer.dropEffect = 'move';
    } catch {
      // ignore
    }
    sectionEl.classList.add('gm-workspace-section--drop-target');
  });
  listsHost.addEventListener('dragleave', (event) => {
    const sectionEl = (event.target as HTMLElement).closest<HTMLElement>('[data-section]');
    if (sectionEl && !sectionEl.contains((event as DragEvent).relatedTarget as Node | null)) {
      sectionEl.classList.remove('gm-workspace-section--drop-target');
    }
  });
  listsHost.addEventListener('drop', (event) => {
    const drag = wsDrag;
    if (!drag) return;
    const sectionEl = (event.target as HTMLElement).closest<HTMLElement>('[data-section]');
    const targetSection = sectionEl?.getAttribute('data-section');
    clearWorkspaceDropClasses();
    wsDrag = null;
    if (!sectionEl || (targetSection !== 'staged' && targetSection !== 'unstaged') || targetSection === drag.section) {
      return;
    }
    event.preventDefault();
    const kind = targetSection === 'staged' ? 'stage' : 'unstage';
    void runAction(kind, drag.path, drag.section);
  });
  listsHost.addEventListener('dragend', () => {
    clearWorkspaceDropClasses();
    wsDrag = null;
  });

  // 未暂存 / 已暂存之间的分隔条：上下拖动调整比例，双击复位为均分
  const splitResizer = bindResizer(sectionResizer, {
    axis: 'y',
    activeClass: 'gm-resizing-v',
    min: 15,
    max: 85,
    getValue: () => splitRatio * 100,
    keyStep: () => (listsHost.getBoundingClientRect().height || 1) * 0.05,
    onStart: () => {
      splitResizeStart = splitRatio;
    },
    onDrag: (delta) => {
      const height = listsHost.getBoundingClientRect().height || 1;
      setSplitRatio(splitResizeStart + delta / height);
    },
    onReset: () => setSplitRatio(DEFAULT_SPLIT_RATIO),
  });

  /** 继续进行中的操作（合并 / 变基 / cherry-pick / revert；重新打开面板后也能恢复操作） */
  async function continueOperation(): Promise<void> {
    if (busy) return;
    const operation = currentStatus()?.operation ?? null;
    if (!operation) return;
    setBusy(true);
    options.progress.start();
    try {
      await options.service.continueOperation(options.directory, operation);
      const doneKey = operation === 'merge'
        ? 'conflict.continuedMerge'
        : operation === 'rebase'
          ? 'conflict.continuedRebase'
          : operation === 'cherry-pick'
            ? 'conflict.continuedCherryPick'
            : 'conflict.continuedRevert';
      options.toast('success', t(doneKey));
      await refreshNow();
      await options.onCommitted();
    } catch (error) {
      const raw = errorText(error);
      const fallbackKey = operation === 'merge'
        ? 'workspace.continueMergeFailed'
        : operation === 'rebase'
          ? 'conflict.continueRebaseFailed'
          : operation === 'cherry-pick'
            ? 'conflict.continueCherryPickFailed'
            : 'conflict.continueRevertFailed';
      const payload = formatOperationError(raw, fallbackKey);
      options.toast('error', payload.message, payload.copy);
    } finally {
      options.progress.done();
      setBusy(false);
      sync();
    }
  }

  /** 放弃进行中的操作（等价于各子命令的 --abort） */
  async function abortOperation(): Promise<void> {
    if (busy) return;
    const operation = currentStatus()?.operation ?? null;
    if (!operation) return;
    const ok = await options.confirm(t('workspace.abortOperationConfirm'), true);
    if (!ok) return;
    setBusy(true);
    options.progress.start();
    try {
      await options.service.abortOperation(options.directory, operation);
      const abortedKey = operation === 'merge'
        ? 'conflict.aborted'
        : operation === 'rebase'
          ? 'conflict.abortedRebase'
          : operation === 'cherry-pick'
            ? 'conflict.abortedCherryPick'
            : 'conflict.abortedRevert';
      options.toast('info', t(abortedKey));
      await refreshNow();
      await options.onCommitted();
    } catch (error) {
      const raw = errorText(error);
      const fallbackKey = operation === 'merge'
        ? 'conflict.abortFailed'
        : operation === 'rebase'
          ? 'conflict.abortRebaseFailed'
          : operation === 'cherry-pick'
            ? 'conflict.abortCherryPickFailed'
            : 'conflict.abortRevertFailed';
      const payload = formatOperationError(raw, fallbackKey);
      options.toast('error', payload.message, payload.copy);
    } finally {
      options.progress.done();
      setBusy(false);
      sync();
    }
  }

  /** 跳过当前提交继续序列（仅变基与 cherry-pick 支持；合并没有跳过语义） */
  async function skipOperation(): Promise<void> {
    if (busy) return;
    const operation = currentStatus()?.operation ?? null;
    if (!operation || (operation !== 'rebase' && operation !== 'cherry-pick')) return;
    setBusy(true);
    options.progress.start();
    try {
      await options.service.skipOperation(options.directory, operation);
      options.toast('info', t('conflict.skipped'));
      await refreshNow();
      await options.onCommitted();
    } catch (error) {
      const payload = formatOperationError(errorText(error), 'conflict.skipFailed');
      options.toast('error', payload.message, payload.copy);
    } finally {
      options.progress.done();
      setBusy(false);
      sync();
    }
  }

  /** 勾选 Amend 且表单为空时自动回填 HEAD 提交信息（取消勾选/输入会取消在途回填） */
  let amendWasOn = getState().workspace.form.amend;
  let amendPrefillSeq = 0;
  const prefillAmendMessage = async (): Promise<void> => {
    const seq = ++amendPrefillSeq;
    try {
      const detail = await options.service.getCommitDetail(options.directory, 'HEAD');
      if (disposed || seq !== amendPrefillSeq) return;
      const current = getState().workspace.form;
      if (!current.amend || current.subject.trim() !== '' || current.body.trim() !== '') return;
      const { subject, body } = splitCommitMessage(detail?.message ?? '');
      if (!subject) return;
      const next = { ...current, subject, body };
      patchWorkspace({ form: next });
      sync();
    } catch {
      // 读取 HEAD 信息失败时保持空白表单，不阻断 Amend 操作
    }
  };

  /** 提交草稿持久化：按仓库保存到扩展存储，跨重启保留且不串仓库 */
  let draftSaveTimer: number | null = null;
  const draftKey = draftStorageKey(options.directory);
  const storage = (host as unknown as {
    storage?: {
      get?: (k: string) => Promise<unknown>;
      set?: (k: string, v: unknown) => Promise<void>;
      delete?: (k: string) => Promise<void>;
    };
  }).storage;
  const clearDraft = (): void => {
    if (draftSaveTimer !== null) {
      window.clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
    }
    if (storage?.delete) void storage.delete(draftKey).catch(() => {});
  };
  const scheduleDraftSave = (values: { subject: string; body: string; amend: boolean }): void => {
    if (!storage?.set) return;
    if (draftSaveTimer !== null) window.clearTimeout(draftSaveTimer);
    draftSaveTimer = window.setTimeout(() => {
      draftSaveTimer = null;
      if (disposed) return;
      if (!values.subject && !values.body && !values.amend) {
        if (storage.delete) void storage.delete(draftKey).catch(() => {});
        return;
      }
      void storage.set!(draftKey, values).catch(() => {});
    }, 300);
  };
  /** 首次创建视图时读取该仓库的草稿（仅当当前表单为空时填充） */
  const loadDraft = async (): Promise<void> => {
    if (!storage?.get) return;
    try {
      const stored = await storage.get(draftKey);
      if (disposed || !stored || typeof stored !== 'object') return;
      const raw = stored as Record<string, unknown>;
      const current = getState().workspace.form;
      if (current.subject.trim() || current.body.trim() || current.amend) return;
      const subject = typeof raw.subject === 'string' ? raw.subject : '';
      const body = typeof raw.body === 'string' ? raw.body : '';
      const amend = Boolean(raw.amend);
      if (!subject && !body && !amend) return;
      patchWorkspace({ form: { subject, body, amend } });
      amendWasOn = amend;
      sync();
    } catch {
      // 草稿读取失败不影响正常提交
    }
  };
  void loadDraft();

  let commitDialogOpen = false;
  let commitDialogShell: DialogShellHandle | null = null;

  /** 打开提交对话框（独立浮层，不再常驻占据文件列表高度） */
  function openCommitDialog(): void {
    if (disposed || commitDialogOpen) return;
    sync();
    commitDialogOpen = true;
    commitOverlay.hidden = false;
    commitDialogShell = setupDialogShell(commitOverlay, { onEscape: closeCommitDialog });
    const subject = formHost.querySelector<HTMLInputElement>('[data-role="subject"]');
    focusFirstDialogControl(commitOverlay, subject);
    subject?.select();
  }

  /** 关闭提交对话框并归还焦点 */
  function closeCommitDialog(): void {
    if (!commitDialogOpen) return;
    commitDialogOpen = false;
    commitDialogShell?.dispose();
    commitDialogShell = null;
    commitOverlay.hidden = true;
  }

  const form = createCommitForm(formHost, {
    initial: getState().workspace.form,
    hasStaged: false,
    canAmend: false,
    busy: false,
    onCancel: () => closeCommitDialog(),
    onChange: (values) => {
      patchWorkspace({ form: values });
      scheduleDraftSave(values);
      // 只刷新底部入口条摘要，避免输入时触发列表/预览同步
      updateCommitBarSummary();
      const toggledOn = values.amend && !amendWasOn;
      amendWasOn = values.amend;
      if (!values.amend) {
        amendPrefillSeq += 1;
        return;
      }
      if (toggledOn && !values.subject.trim() && !values.body.trim()) {
        void prefillAmendMessage();
      }
    },
    onSubmit: (push) => { void submit(push); },
  });

  /** 提交 */
  const submit = async (push: boolean): Promise<void> => {
    if (busy) return;
    if (isOperationActive() || getState().fetching) {
      options.toast('info', t('op.inProgressBusy'));
      return;
    }
    const values = getState().workspace.form;
    const status = currentStatus();
    if (!values.subject.trim() || (!status?.staged.length && !values.amend)) return;

    setBusy(true);
    options.progress.start();
    const endOperation = beginOperation(t('op.inProgress', { action: t('workspace.commit') }));
    try {
      const result = await options.service.createCommit(options.directory, {
        subject: values.subject,
        body: values.body,
        amend: values.amend,
      });
      if (!result?.hash) throw new Error(t('workspace.commitEmpty'));
      amendWasOn = false;
      amendPrefillSeq += 1;
      clearDraft();
      patchWorkspace({ form: { subject: '', body: '', amend: false } });
      sync();
      closeCommitDialog();
      options.toast('success', t('workspace.commitSuccess', { hash: result.hash.slice(0, 7) }));
      // 提交成功通知卡片附带「撤销提交」动作（失败时保留卡片可重试）
      showCommitNotify({
        hash: result.hash.slice(0, 7),
        onUndo: async () => {
          await options.service.undoCommit(options.directory, result.hash);
          options.toast('success', t('commit.uncommitDone', { hash: result.hash.slice(0, 7) }));
          await options.onCommitted();
          await refreshNow();
        },
      });
      await options.onCommitted();
      // 刷新失败时退回提交前快照（提交不改变 branch/remotes/upstream），不能因此静默跳过推送
      const latest = (await refreshNow()) ?? status;
      if (push) {
        if (latest) await pushAfterCommit(latest);
        else options.toast('error', t('workspace.pushFailed'));
      }
    } catch (error) {
      const raw = errorText(error);
      if (raw === t('workspace.commitEmpty')) {
        options.toast('error', t('workspace.commitEmpty'));
      } else {
        const friendly = classifyCommitError(raw);
        const isGeneric = friendly === t('workspace.hookFailed');
        if (!isGeneric) {
          // 已知原因（无内容可提交/身份未配置/索引锁等）：展示原因与下一步，可复制原文
          options.alert(friendly, { titleKey: 'workspace.hookFailed', copyText: raw });
        } else {
          // 钩子等未知输出可能很长：只展示尾部 10 行，完整内容通过「复制」按钮保留
          const lines = raw.split('\n');
          const tail = lines.slice(-10).join('\n');
          const truncation = lines.length > 10 ? '…\n' : '';
          options.alert(`${friendly}\n\n${truncation}${tail}`, {
            titleKey: 'workspace.hookFailed',
            copyText: raw,
          });
        }
      }
    } finally {
      endOperation();
      options.progress.done();
      setBusy(false);
      sync();
    }
  };

  /** 提交后的推送 */
  const pushAfterCommit = async (status: WorkspaceStatus): Promise<void> => {
    if (status.remotes.length === 0) {
      // 预检已禁用「提交并推送」；兜底仍不以错误弹窗惊吓用户
      options.toast('info', t('workspace.notPushed'));
      return;
    }
    if (status.currentBranch === 'HEAD') {
      // 分离 HEAD 没有可推送的本地分支，git push -u origin HEAD 也不成立
      options.toast('info', t('workspace.notPushed'));
      return;
    }

    const localBranch = status.currentBranch;
    let remote = status.remotes.includes('origin') ? 'origin' : status.remotes[0]!;
    let branch = localBranch;
    let setUpstream = false;

    if (status.upstream) {
      // 按真实 upstream 推送：远程名与远端分支名都可能不等于本地分支名。
      // 远程名本身可能含 `/`（如 origin/team），必须按名称长度降序做边界匹配，
      // 避免 `origin` 抢先匹配 `origin/team/dev` 导致远程/分支拆错。
      const upstream = status.upstream;
      const matched = [...status.remotes]
        .sort((a, b) => b.length - a.length)
        .find(name => upstream === name || upstream.startsWith(`${name}/`));
      if (matched) {
        remote = matched;
        branch = upstream.slice(matched.length + (upstream === matched ? 0 : 1));
      } else {
        const slash = upstream.indexOf('/');
        if (slash > 0) {
          remote = upstream.slice(0, slash);
          branch = upstream.slice(slash + 1);
        }
      }
    } else {
      const target = `${remote}/${branch}`;
      const ok = await options.confirm(t('workspace.noUpstreamBody', { target }), false, t('branch.push'));
      if (!ok) {
        options.toast('info', t('workspace.notPushed'));
        return;
      }
      setUpstream = true;
    }

    options.progress.start();
    const endPush = beginOperation(t('op.inProgress', { action: t('branch.push') }));
    try {
      await options.service.push(options.directory, {
        remote,
        branch,
        ...(localBranch !== branch ? { localBranch } : {}),
        setUpstream,
      });
      options.toast('success', t('workspace.pushSuccess', { upstream: `${remote}/${branch}` }));
    } catch (error) {
      const raw = errorText(error);
      console.error(JSON.stringify({ prefix: '[workspace]', event: 'push_error', error: raw }));
      // 推送被拒 / 无 upstream：展示带恢复动作的通知卡片（拉取 / 变基 / 强推 / 设置 upstream）
      const handled = handlePushFailureRecovery({
        service: options.service,
        directory: options.directory,
        rawError: raw,
        onDone: async () => {
          await options.onCommitted();
          await refreshNow();
        },
      });
      if (!handled) {
        const rejected = raw.toLowerCase().includes('rejected') || raw.toLowerCase().includes('non-fast-forward');
        const payload = formatOperationError(raw, 'workspace.pushFailed');
        options.alert(rejected ? t('workspace.pushRejected') : payload.message, { copyText: raw });
      }
    } finally {
      endPush();
      options.progress.done();
      await refreshNow();
    }
  };

  /** 暂停/恢复自动轮询（手动刷新始终可用） */
  const toggleAutoRefresh = (): void => {
    autoRefreshPaused = !autoRefreshPaused;
    updateAutoRefreshButton();
    if (autoRefreshPaused) {
      stopPolling();
      return;
    }
    if (active) {
      pollDelay = currentBasePollInterval();
      void refreshNow().finally(() => {
        if (active && !disposed && !autoRefreshPaused) startPolling();
      });
    }
  };

  /** 安排下一次轮询（递归 setTimeout，便于按状态变化动态退避） */
  const schedulePoll = (delay: number): void => {
    if (!active || disposed || autoRefreshPaused) return;
    pollTimer = window.setTimeout(() => {
      pollTimer = null;
      if (!active || disposed || autoRefreshPaused) return;
      // 标签页隐藏、窗口失焦或操作进行中：跳过本次请求，按当前节奏继续等待
      if (busy || document.visibilityState !== 'visible' || !windowFocused) {
        schedulePoll(pollDelay);
        return;
      }
      void refreshNow().finally(() => {
        if (active && !disposed && !autoRefreshPaused) schedulePoll(pollDelay);
      });
    }, delay);
  };

  /** 开始轮询 */
  const startPolling = (): void => {
    stopPolling();
    schedulePoll(pollDelay);
  };

  /** 停止轮询 */
  const stopPolling = (): void => {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const onBlur = (): void => {
    windowFocused = false;
  };

  const onFocus = (): void => {
    windowFocused = true;
    if (!active || busy || autoRefreshPaused) return;
    if (focusTimer !== null) window.clearTimeout(focusTimer);
    focusTimer = window.setTimeout(() => {
      focusTimer = null;
      if (!active) return;
      pollDelay = currentBasePollInterval();
      void refreshNow();
      // 退避期间回到窗口时立即恢复轮询节奏
      startPolling();
    }, FOCUS_DEBOUNCE_MS);
  };

  const onVisibilityChange = (): void => {
    if (active && !busy && !autoRefreshPaused && document.visibilityState === 'visible') {
      pollDelay = currentBasePollInterval();
      void refreshNow();
      startPolling();
    }
  };

  /** 其他组件（如分支签出）完成操作后请求刷新工作区 */
  const onRefreshRequest = (): void => {
    void refreshNow();
  };
  const unsubscribeWhitespace = subscribeFields(['diffIgnoreWhitespace', 'diffFullContext'], () => {
    if (disposed) return;
    const selected = getState().workspace.selected;
    if (selected) void loadDiff(selected);
  });
  const unsubscribeIgnoreUntracked = subscribeFields(['ignoreUntrackedFiles'], () => {
    if (disposed) return;
    if (latestRawStatus) applyStatus(latestRawStatus);
    else sync();
  });
  const onNavFile = (event: Event): void => {
    if (!active || disposed) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta !== 0) navigateFile(delta > 0 ? 1 : -1);
  };
  const onNavChange = (event: Event): void => {
    // 仅当前可见的工作区预览响应；大窗口/分支比较浮层打开时由其接管或忽略，避免两边同时滚动
    if (
      !active
      || disposed
      || document.getElementById('git-file-diff-window')
      || document.getElementById('git-compare-branches')
    ) return;
    const delta = Number((event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0);
    if (delta === 0) return;
    if (stepChange(delta)) event.preventDefault();
  };

  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener(WORKSPACE_REFRESH_EVENT, onRefreshRequest);
  window.addEventListener(NAV_DIFF_FILE_EVENT, onNavFile);
  window.addEventListener(NAV_DIFF_CHANGE_EVENT, onNavChange);

  const setActive = (value: boolean): void => {
    if (active === value) return;
    active = value;
    if (active) {
      // 首屏探测刚刷新过状态：直接复用，避免进入工作区视图时再请求一次
      const recentlyRefreshed = lastStatusAt > 0
        && Date.now() - lastStatusAt < RECENT_STATUS_REUSE_MS
        && getState().workspace.status !== null;
      if (!recentlyRefreshed) void refreshNow();
      pollDelay = currentBasePollInterval();
      if (!autoRefreshPaused) startPolling();
    } else {
      closeCommitDialog();
      workspaceWindowHandle?.close();
      workspaceWindowHandle = null;
      stopPolling();
    }
  };

  updateAutoRefreshButton();
  sync();

  return {
    setActive,
    refreshNow,
    focusFilter: () => {
      const status = currentStatus();
      if (!status || (status.unstaged.length === 0 && status.staged.length === 0)) return;
      const targetSection: WorkspaceSection = status.unstaged.length > 0 ? 'unstaged' : 'staged';
      // 折叠的分区先展开，避免快捷键看似无反应
      if (sectionCollapsed[targetSection]) {
        sectionCollapsed[targetSection] = false;
        sync();
      }
      const target = targetSection === 'unstaged' ? unstagedList : stagedList;
      target.focusFilter();
    },
    selectFile: (path: string) => {
      const status = currentStatus();
      if (!status) return;
      const inStaged = status.staged.some(entry => entry.path === path);
      const inUnstaged = status.unstaged.some(entry => entry.path === path);
      if (!inStaged && !inUnstaged) return;
      select(path, inStaged && !inUnstaged ? 'staged' : 'unstaged');
    },
    dispose: () => {
      disposed = true;
      // 目录切换/重建时菜单节点与全局监听不能留在旧视图上
      hideWorkspaceContextMenu();
      stopPolling();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener(WORKSPACE_REFRESH_EVENT, onRefreshRequest);
      window.removeEventListener(NAV_DIFF_FILE_EVENT, onNavFile);
      window.removeEventListener(NAV_DIFF_CHANGE_EVENT, onNavChange);
      unsubscribeWhitespace();
      unsubscribeIgnoreUntracked();
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      if (draftSaveTimer !== null) window.clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
      splitResizer.dispose();
      unstagedList.dispose();
      stagedList.dispose();
      workspaceWindowHandle?.close();
      workspaceWindowHandle = null;
      closeCommitDialog();
      commitOverlay.remove();
      form.dispose();
      previewHandle.dispose();
      center.innerHTML = '';
      preview.innerHTML = '';
    },
  };
}
