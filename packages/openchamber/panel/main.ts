/**
 * Git 管理面板入口
 * 布局与交互参考 IntelliJ IDEA Git Log Tab
 *
 * 布局:
 * ┌──────────┬───────────────────────────┬──────────────────┐
 * │          │ [Toolbar: search + filters]│                  │
 * │ Worktrees│ +-------------------------+│  Commit Detail   │
 * │ +Branch  | |  Commit List            || (info + files)  │
 * │ Panel    | |  (graph + msg + branch  ||                  │
 * │ (220px)  | |   + time + author)      ||                  │
 * │          | +-------------------------+│                  │
 * └──────────┴───────────────────────────┴──────────────────┘
 * │ Git | 控制台                                           │
 * └──────────────────────────────────────────────────────────┘
 */

import { mountEmpty, applyHostReady, mountTabs } from "@openchamber/sdk/ui";
import type { TabsHandle } from "@openchamber/sdk/ui";

import { html } from './html';
import { host } from './host';
import { createInitialState, getState, setState, subscribeFields, subscribeState, WORKSPACE_REFRESH_EVENT, NAV_DIFF_FILE_EVENT, NAV_DIFF_CHANGE_EVENT } from './state';
import { getIcon } from './icons';
import { setLocale, t, getLang } from './i18n';
import { createServiceClient } from './service';
import { deleteBranches, resolveDeleteTargets } from './components/batch-delete';
import { formatOperationError, showOperationError } from './components/errors';
import {
  createBranchPanel,
  createCommitListPanel,
  createFileDiffPanel,
  createCommitDetailPanel,
  createConsolePanel,
  createSidebar,
  hideContextMenu,
  showCompareBranchesView,
  createViewNav,
  createWorkspaceView,
  createProjectSwitcher,
  hideProjectMenu,
  hideWorkspaceContextMenu,
  showProjectMenu,
  sameDirectory,
} from './components';
import type { ProjectMenuOptions, WorktreeInfo } from './components';
import { showAlertDialog, showConfirmDialog, showCreateBranchDialog, closeAllDialogs, showShortcutsDialog, showStashDialog } from './components/dialogs';
import { STASHES_REFRESH_EVENT } from './components/stash-group';
import { initGlobalTooltips } from './components/tooltip';
import { handlePushFailureRecovery } from './components/push-recovery';
import { classifyGitError } from './components/errors';
import { performBranchCheckout, showConflictDialog } from './components/context-menu';
import { showPushDialog, showFetchDialog } from './components/remote-dialogs';
import { showBranchDropDialog } from './components/branch-drag-dialog';
import { showThreeWayMergeDialog } from './components/three-way-merge';
import { showInteractiveRebaseDialog } from './components/interactive-rebase';
import { showCommandPalette, type CommandPaletteItem } from './components/command-palette';
import { showSettingsMenu } from './components/settings-menu';
import { bindResizer } from './components/resizer';
import { filterCommits, refreshCommits } from './components/commit-list';
import { fetchCommitPageWithRecovery } from './commits';
import { beginOperation, isOperationActive, subscribeOperation } from './operation-status';
import { loadFavorites as loadFavoritesFromStorage, saveFavorites as saveFavoritesToStorage } from './favorites';
import { applyRefSnapshot, areBranchListsEqual } from './stale-recovery';
import {
  loadPanelPreferences,
  savePanelPreferences,
  type PanelPreferences,
} from './preferences';

const root = document.querySelector<HTMLElement>("#root")!;
const service = createServiceClient(host);

let disposables: Array<{ dispose: () => void }> = [];

/**
 * 底部页签状态提升到模块级：宿主目录事件会触发整体重建（render），
 * 若存在 render 内的局部变量里，重建后会丢失、回退到 Git 页签，
 * 表现为「点了页签又跳回去、像没反应」。
 */
let activeBottomTab: 'git' | 'console' = 'git';
/** 右侧检查器页签：变更文件 / 提交详情（本次会话内记忆） */
let activeDetailTab: 'changes' | 'details' = 'changes';
/** 左侧分支栏宽度（拖动后本次会话内保持；null 表示使用 CSS 自适应宽度） */
let branchWidth: number | null = null;
/** 右侧详情栏宽度（拖动后本次会话内保持；null 表示使用 CSS 自适应宽度） */
let detailWidth: number | null = null;
/** 窄宽上下堆叠时详情区高度（拖动后本次会话内保持；null 表示使用 CSS 自适应比例） */
let narrowDetailHeight: number | null = null;
/** 首次加载是否已决定默认视图（有改动 → 本地更改；干净 → 所有提交） */
let viewInitialized = false;
/** 打开工作树后强制落在「本地更改」视图（即使工作区干净）；由 render 消费 */
let forceWorkspaceView = false;
/** 当前渲染实例的「切到本地更改并刷新」入口；未渲染时为 null */
let openWorkspaceView: (() => void) | null = null;
/** 底部面板高度（拖动后本次会话内保持；null 表示使用 CSS 默认高度） */
let bottomPanelHeight: number | null = null;
/** 当前面板正在查看的目录（默认等于会话目录，手动切换后为覆盖目录） */
let directory: string | null = null;
/** 宿主当前会话所在目录（onDirectory 推送），用于「回到会话项目」与宿主文件权限判断 */
let sessionDirectory: string | null = null;
/** 手动切换后的项目显示名；null 表示跟随会话目录 */
let activeOverrideName: string | null = null;
let rendering = false;
/** loadData 进行中标志：防止连点刷新等并发触发重复加载 */
let loadingData = false;
/** 加载期间收到目录切换时，完成后再补一次 reset，避免切换丢失 */
let pendingReset = false;
/** 首次进入的加载提示（骨架 + 步骤 + 超时重试） */
let bootStepEl: HTMLElement | null = null;
let bootStepKey = 'boot.connecting';
let bootSlowTimer: ReturnType<typeof setTimeout> | null = null;
let bootTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
/** 最近一次仓库探测结果：reset 流程与 render 复用，避免重复 git 往返 */
let lastProbe: 'repo' | 'not-repo' | 'service-unavailable' | 'error' | null = null;
/** clearBranchFilter 进行中标志：清除分支过滤期间重复点击空白直接跳过 */
let clearingBranchFilter = false;
/** 提交列表请求序号：分支过滤 / 清除过滤 / 刷新并发时丢弃过期响应 */
let commitListSeq = 0;
/** 提交详情请求序号：快速切换选中提交时丢弃过期响应 */
let commitDetailSeq = 0;
/** 「我的分支」结果缓存对应的目录：同一项目重复切换筛选时复用，切换项目时清空 */
let myBranchesLoadedFor: string | null = null;
/** 进行中操作文案的 aria-live 区域（进度条视觉同步） */
let operationStatusEl: HTMLElement | null = null;
/** 全局操作状态订阅是否已挂载，以及进度条是否因操作状态而显示 */
let operationSubscribed = false;
let operationProgressShown = false;
/** 侧栏面板窄宽断点（与 styles.css 中 @media (max-width: 1040px) 保持一致） */
const NARROW_LAYOUT_MAX_WIDTH = 1040;
/** 窄宽布局下是否由程序自动收起了分支抽屉（用户手动切换后不再干预） */
let branchDrawerAutoHidden = false;
/** 用户是否手动切换过分支面板显隐（本次会话内尊重用户选择） */
let branchPanelUserToggled = false;

/** 跨会话偏好是否已读取并应用（每个页面实例只执行一次） */
let preferencesHydrated = false;
/** 偏好读取单例：目录切换/并发加载共用，避免重复读存储 */
let preferencesHydration: Promise<void> | null = null;
/** 偏好保存去抖计时器（拖动/连续切换时只在停止后写一次） */
let preferencesSaveTimer: number | null = null;
/** 上一次已保存的状态类偏好指纹，避免无效写入 */
let preferenceStateSignature = '';

/** 当前可持久化的状态设置指纹（仅状态切片，不含尺寸与页签） */
function persistableStateSignature(): string {
  const state = getState();
  return JSON.stringify([
    state.diffWrapLines,
    state.diffIgnoreWhitespace,
    state.diffFullContext,
    state.diffViewMode,
    state.ignoreUntrackedFiles,
    state.sortMode,
    state.displaySettings,
    state.logOptions,
  ]);
}

/** 收集完整偏好快照 */
function collectPanelPreferences(): PanelPreferences {
  const state = getState();
  return {
    branchWidth,
    detailWidth,
    narrowDetailHeight,
    bottomPanelHeight,
    activeBottomTab,
    activeDetailTab,
    diffWrapLines: state.diffWrapLines,
    diffIgnoreWhitespace: state.diffIgnoreWhitespace,
    diffFullContext: state.diffFullContext,
    diffViewMode: state.diffViewMode,
    ignoreUntrackedFiles: state.ignoreUntrackedFiles,
    sortMode: state.sortMode,
    displaySettings: { ...state.displaySettings },
    logOptions: { ...state.logOptions },
  };
}

/** 延迟保存偏好：连续拖动/切换只在停止 250ms 后落盘一次 */
function schedulePersistPreferences(): void {
  if (!preferencesHydrated || !directory) return;
  if (preferencesSaveTimer !== null) window.clearTimeout(preferencesSaveTimer);
  preferencesSaveTimer = window.setTimeout(() => {
    preferencesSaveTimer = null;
    if (!preferencesHydrated || !directory) return;
    const snapshot = collectPanelPreferences();
    void savePanelPreferences(host, snapshot).catch((error) => {
      // 偏好不是关键数据：保存失败不打断当前操作，仅记录调试日志
      console.debug(JSON.stringify({
        prefix: '[preferences]',
        event: 'save_failed',
        error: String(error),
      }));
    });
  }, 250);
}

/** 立即落盘待保存的偏好（页面隐藏/关闭前调用，避免丢失最后的布局改动） */
function flushPersistPreferences(): void {
  if (preferencesSaveTimer !== null) {
    window.clearTimeout(preferencesSaveTimer);
    preferencesSaveTimer = null;
  }
  if (!preferencesHydrated || !directory) return;
  void savePanelPreferences(host, collectPanelPreferences()).catch((error) => {
    console.debug(JSON.stringify({
      prefix: '[preferences]',
      event: 'save_failed',
      error: String(error),
    }));
  });
}

/** 读取并应用一次跨会话偏好（失败由存储层回退默认值） */
async function hydratePreferences(): Promise<void> {
  const prefs = await loadPanelPreferences(host);
  if (preferencesHydrated) return;
  branchWidth = prefs.branchWidth;
  detailWidth = prefs.detailWidth;
  narrowDetailHeight = prefs.narrowDetailHeight;
  bottomPanelHeight = prefs.bottomPanelHeight;
  activeBottomTab = prefs.activeBottomTab;
  activeDetailTab = prefs.activeDetailTab;
  setState(s => {
    s.diffWrapLines = prefs.diffWrapLines;
    s.diffIgnoreWhitespace = prefs.diffIgnoreWhitespace;
    s.diffFullContext = prefs.diffFullContext;
    s.diffViewMode = prefs.diffViewMode;
    s.ignoreUntrackedFiles = prefs.ignoreUntrackedFiles;
    s.sortMode = prefs.sortMode;
    s.displaySettings = { ...prefs.displaySettings };
    s.logOptions = { ...prefs.logOptions };
  });
  preferenceStateSignature = persistableStateSignature();
  preferencesHydrated = true;
}

/** 保证偏好只在首屏渲染前读取一次 */
function ensurePreferencesHydrated(): Promise<void> {
  if (!preferencesHydration) preferencesHydration = hydratePreferences();
  return preferencesHydration;
}

function getDir(): string {
  if (!directory) throw new Error("目录未初始化");
  return directory;
}

function clearAll(): void {
  clearBootTimers();
  bootStepEl = null;
  openWorkspaceView = null;
  operationStatusEl = null;
  for (const d of disposables) {
    d.dispose();
  }
  disposables = [];
  root.innerHTML = '';
  // 工作区菜单与项目菜单挂在 document.body，不随 root 清空，需要显式关闭
  hideWorkspaceContextMenu();
  hideProjectMenu();
  // 旧目录的模态对话框同样挂在 body 上，切换目录时关闭以免回调污染新状态
  closeAllDialogs();
}

/** 清理首屏加载提示的计时器 */
function clearBootTimers(): void {
  if (bootSlowTimer !== null) {
    clearTimeout(bootSlowTimer);
    bootSlowTimer = null;
  }
  if (bootTimeoutTimer !== null) {
    clearTimeout(bootTimeoutTimer);
    bootTimeoutTimer = null;
  }
}

/** 更新首屏加载提示的步骤文案 */
function updateBootStep(key: string): void {
  bootStepKey = key;
  if (bootStepEl) bootStepEl.textContent = t(key);
}

/** 渲染首屏加载提示：先给用户一个明确的“正在加载”，避免误以为卡死 */
function renderBootScreen(): void {
  clearBootTimers();
  // 非页面入口（例如单测直接 import 本模块）没有 #root，跳过首屏提示
  if (!root) return;
  root.innerHTML = '';
  const boot = html`
    <div class="gm-boot" role="status" aria-live="polite">
      <div class="gm-boot-spinner" aria-hidden="true"></div>
      <div class="gm-boot-title">${t('boot.title')}</div>
      <div class="gm-boot-step" data-boot-step>${t('boot.connecting')}</div>
      <div class="gm-boot-hint" data-boot-hint hidden>${t('boot.slowHint')}</div>
      <div class="gm-boot-actions" data-boot-actions role="alert" hidden>
        <span class="gm-boot-error">${t('boot.timeout')}</span>
        <button type="button" class="gm-boot-retry" data-action="boot-retry">${t('boot.retry')}</button>
      </div>
    </div>
  `;
  root.appendChild(boot);
  bootStepEl = boot.querySelector('[data-boot-step]');

  // 2.5s 后补一句“首次启动本地服务较慢”，解释等待原因
  bootSlowTimer = setTimeout(() => {
    const hint = boot.querySelector('[data-boot-hint]');
    if (hint) (hint as HTMLElement).hidden = false;
  }, 2500);

  // 20s 仍未完成：给出超时提示与重试（重载扩展页面，避免并发请求状态）
  bootTimeoutTimer = setTimeout(() => {
    const actions = boot.querySelector('[data-boot-actions]');
    if (actions) (actions as HTMLElement).hidden = false;
    updateBootStep('boot.timeout');
  }, 20000);

  boot.querySelector('[data-action="boot-retry"]')?.addEventListener('click', () => {
    window.location.reload();
  });
}

/** 宿主 ready 后按当前语言刷新加载提示文案 */
function refreshBootText(): void {
  const title = root.querySelector('.gm-boot-title');
  if (title) title.textContent = t('boot.title');
  updateBootStep(bootStepKey);
}

/**
 * 是否允许通过宿主 files 能力读写源文件
 * 宿主 files 永远作用于当前会话项目，手动切到其他项目时必须禁用
 */
function canUseHostFiles(): boolean {
  return Boolean(
    directory
    && sessionDirectory
    && sameDirectory(directory, sessionDirectory),
  );
}

/** 项目菜单上下文（左栏切换条与 not-repo 空态共用） */
function getProjectMenuOptions(): ProjectMenuOptions {
  return {
    service,
    getSessionDirectory: () => sessionDirectory,
    getActiveDirectory: () => directory ?? '',
    isBusy: () => loadingData || rendering,
    onSelect: (choice) => { void switchProject(choice.directory, choice.name); },
  };
}

/**
 * 切换当前查看的项目
 * @param targetDirectory - 目标仓库目录
 * @param projectName - 覆盖态显示名；回到会话项目时传 null
 * @param options.openWorkspace - 切换完成后强制进入「本地更改」视图（打开工作树场景）
 */
async function switchProject(
  targetDirectory: string,
  projectName: string | null,
  options: { openWorkspace?: boolean } = {},
): Promise<void> {
  forceWorkspaceView = Boolean(options.openWorkspace);
  if (!targetDirectory) {
    forceWorkspaceView = false;
    return;
  }
  if (loadingData || rendering) {
    forceWorkspaceView = false;
    void host.toast({ kind: 'info', message: t('project.switchBusy') }).catch(() => {});
    return;
  }
  if (directory && sameDirectory(targetDirectory, directory)) {
    forceWorkspaceView = false;
    // 已在该目录：若是回到会话项目，顺便清掉覆盖名
    if (sessionDirectory && sameDirectory(targetDirectory, sessionDirectory)) {
      activeOverrideName = null;
    }
    return;
  }

  const returningToSession = Boolean(
    sessionDirectory && sameDirectory(targetDirectory, sessionDirectory),
  );
  activeOverrideName = returningToSession
    ? null
    : (projectName ?? basenameOfDirectoryFallback(targetDirectory));
  directory = targetDirectory;
  lastProbe = null;

  // 清掉旧仓库的界面与状态，先给加载提示，再按 reset 重新探测与整体渲染
  clearAll();
  renderBootScreen();
  await loadData({ reset: true });

  const switchedName = activeOverrideName;
  if (
    lastProbe === 'repo'
    && switchedName
    && directory
    && sameDirectory(directory, targetDirectory)
  ) {
    void host.toast({ kind: 'success', message: t('project.switched', { name: switchedName }) })
      .catch(() => {});
  }
}

/**
 * 目录名兜底（main 不直接依赖组件内部实现，保持一处简单逻辑）
 * @param targetDirectory - 目录
 * @returns 最后一段目录名
 */
function basenameOfDirectoryFallback(targetDirectory: string): string {
  const normalized = targetDirectory.trim().replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? targetDirectory;
}

/**
 * 打开某个 worktree 的本地更改（未暂存/已暂存/未跟踪）
 * 预检通过后：同目录直接切到本地更改并刷新；不同目录切换项目并强制落在本地更改视图
 * @param worktree - 目标工作树
 */
async function openWorktreeLocalChanges(worktree: WorktreeInfo): Promise<void> {
  if (worktree.bare) {
    void host.toast({ kind: 'error', message: t('worktree.bareCannotOpen') }).catch(() => {});
    return;
  }
  const targetDirectory = worktree.path;
  // 拒绝空路径与控制字符，避免把畸形路径传给服务端
  if (!targetDirectory || /[\0\r\n]/.test(targetDirectory)) {
    console.error(JSON.stringify({
      prefix: '[main]',
      event: 'open_worktree_invalid_path',
      path: targetDirectory,
    }));
    void host.toast({ kind: 'error', message: t('worktree.openFailed') }).catch(() => {});
    return;
  }
  if (loadingData || rendering) {
    void host.toast({ kind: 'info', message: t('project.switchBusy') }).catch(() => {});
    return;
  }

  // 打开前确认目标仍是可操作的 Git 工作区（bare/缺失/普通目录都会被拒绝）
  let isRepo = false;
  try {
    isRepo = await service.isGitRepository(targetDirectory);
  } catch (e) {
    showOperationError(e, 'worktree.openFailed', '[main]', 'open_worktree_probe_error');
    return;
  }
  if (!isRepo) {
    console.error(JSON.stringify({
      prefix: '[main]',
      event: 'open_worktree_not_repo',
      path: targetDirectory,
    }));
    void host.toast({ kind: 'error', message: t('worktree.notGitRepo') }).catch(() => {});
    return;
  }

  console.debug(JSON.stringify({
    prefix: '[main]',
    event: 'open_worktree_local_changes',
    path: targetDirectory,
  }));

  if (directory && sameDirectory(targetDirectory, directory)) {
    if (openWorkspaceView) {
      openWorkspaceView();
    } else {
      // 极少见：面板尚未渲染完成，按强制本地更改视图重建一次
      forceWorkspaceView = true;
      await loadData({ reset: true });
    }
    return;
  }

  await switchProject(targetDirectory, basenameOfDirectoryFallback(targetDirectory), {
    openWorkspace: true,
  });
  // 切换成功但探测为非仓库（例如探测与切换之间目录被移除）：已渲染 not-repo 空态，补可见错误
  if (directory && sameDirectory(targetDirectory, directory) && lastProbe === 'not-repo') {
    void host.toast({ kind: 'error', message: t('worktree.notGitRepo') }).catch(() => {});
  }
}

/** 本地服务未启用空态：提供重试入口，避免死胡同 */
function renderServiceUnavailableState(): void {
  renderEmptyState('main.serviceNotApprovedTitle', 'main.serviceNotApprovedBody', {
    label: t('project.retry'),
    onClick: () => {
      void loadData({ reset: true });
    },
  });
}

/** not-repo 空态：提供「切换项目」入口，避免用户被迫切会话 */
function renderNotGitEmptyState(): void {
  renderEmptyState('main.notGitTitle', 'main.notGitBody', {
    label: t('project.switch'),
    onClick: () => {
      const anchor = root.querySelector<HTMLElement>('.oc-sdk-empty-action button') ?? root;
      showProjectMenu(anchor, getProjectMenuOptions());
    },
  });
}

/** 仓库探测失败（网络/服务异常）空态：明确错误文案 + 重试，不伪装成「非 Git 仓库」 */
function renderProbeErrorEmptyState(): void {
  renderEmptyState('main.probeFailedTitle', 'main.probeFailedBody', {
    label: t('workspace.retry'),
    onClick: () => { void retryProbeAfterError(); },
  });
  root.querySelector('.oc-sdk-empty')?.setAttribute('role', 'alert');
}

/** 探测失败后重试：重新走首屏加载与仓库探测，避免停留在错误空态 */
async function retryProbeAfterError(): Promise<void> {
  if (loadingData) return;
  lastProbe = null;
  renderBootScreen();
  await loadData({ reset: true });
}

/**
 * 主渲染函数 - IntelliJ 三栏布局
 * 仅用于结构性变更（初始化、目录切换）；业务数据更新由组件 subscribeFields 局部渲染
 */
async function render(): Promise<void> {
  if (rendering) return;
  rendering = true;
  try {
    clearAll();

    if (!directory) {
      forceWorkspaceView = false;
      renderEmptyState('main.loadingTitle', 'main.loadingBody');
      return;
    }

    const probe = lastProbe ?? await probeGitRepository();
    lastProbe = probe;
    if (probe === 'service-unavailable') {
      forceWorkspaceView = false;
      renderServiceUnavailableState();
      return;
    }
    if (probe === 'not-repo') {
      forceWorkspaceView = false;
      renderNotGitEmptyState();
      return;
    }
    if (probe === 'error') {
      forceWorkspaceView = false;
      renderProbeErrorEmptyState();
      return;
    }
    // 本次渲染是否需要在首次探测后强制进入本地更改视图（打开工作树场景）
    const openWorkspaceOnInit = forceWorkspaceView;
    forceWorkspaceView = false;

    // 主布局: 上下结构 (内容 + 底部Tab栏)
    const mainLayout = html`
      <div class="gm-main-layout"></div>
    `;

    // 顶部细进度条：Fetch 等耗时操作期间显示流动动画，空闲时高度为 0 不占位
    const progressBar = html`
      <div data-progress class="gm-progress" aria-hidden="true">
        <div data-progress-inner class="gm-progress-inner"></div>
      </div>
    `;
    mainLayout.appendChild(progressBar);
    // 进行中操作文案：读屏与视觉状态同步（进度条本身为装饰）
    const operationStatus = html`
      <div class="gm-operation-status" role="status" aria-live="polite"></div>
    `;
    mainLayout.appendChild(operationStatus);
    operationStatusEl = operationStatus;
    if (operationProgressShown) operationStatus.textContent = '';

    /** 进度条控制器（fetch 等操作期间显示/隐藏），赋值给模块级变量供各操作使用 */
    progress = createProgressBar(progressBar);

    // 顶部状态栏：当前分支 + ahead/behind + 最近刷新时间 + 同步动作
    // 仓库完整路径不常驻顶部（窄侧栏会换行挤压内容），通过项目切换器按钮悬停查看
    const statusBar = html`
      <div class="gm-status-bar">
        <span class="gm-status-branch">
          <span class="gm-status-branch-icon" aria-hidden="true">${getIcon('branchIcon')}</span>
          <span class="gm-status-branch-name" data-role="status-branch-name"></span>
          <span class="gm-status-upstream" data-role="status-upstream" hidden></span>
          <span class="gm-status-badge gm-status-ahead" data-role="status-ahead" hidden></span>
          <span class="gm-status-badge gm-status-behind" data-role="status-behind" hidden></span>
        </span>
        <span class="gm-status-override" data-role="status-override" hidden>
          <span class="gm-status-override-text">${t('project.overrideBanner')}</span>
          <button type="button" class="gm-status-link" data-action="status-return">${t('project.returnToSession')}</button>
        </span>
        <button type="button" class="gm-status-op" data-role="status-op" data-action="status-op" hidden></button>
        <span class="gm-status-spacer"></span>
        <button type="button" class="gm-status-refreshed" data-role="status-refreshed"
          data-action="status-refreshed"></button>
        <span class="gm-status-actions">
          <button type="button" class="gm-status-btn" data-action="status-pull" title="${t('branch.pull')}" aria-label="${t('branch.pull')}">
            ${getIcon('pull')}<span>${t('branch.pull')}</span>
          </button>
          <button type="button" class="gm-status-btn" data-action="status-push" title="${t('branch.push')}" aria-label="${t('branch.push')}">
            ${getIcon('push')}<span>${t('branch.push')}</span>
          </button>
          <button type="button" class="gm-status-btn" data-action="status-fetch" title="${t('sidebar.fetch')}" aria-label="${t('sidebar.fetch')}">
            ${getIcon('fetch')}<span>${t('sidebar.fetch')}</span>
          </button>
          <button type="button" class="gm-status-btn gm-status-btn--icon" data-action="status-refresh"
            title="${t('sidebar.refresh')}" aria-label="${t('sidebar.refresh')}">${getIcon('refresh')}</button>
          <button type="button" class="gm-status-btn gm-status-command-btn" data-action="status-command-palette"
            title="${t('command.open')}" aria-label="${t('command.open')}">
            ${getIcon('search')}<span>${t('command.open')}</span>
          </button>
          <button type="button" class="gm-status-btn gm-status-btn--icon" data-action="status-shortcuts"
            title="${t('shortcuts.title')}" aria-label="${t('shortcuts.title')}">${getIcon('help')}</button>
        </span>
      </div>
    `;
    mainLayout.appendChild(statusBar);

    // 内容区域: 左中右三栏
    const contentArea = html`
      <div class="gm-content-area"></div>
    `;
    mainLayout.appendChild(contentArea);

    // 状态栏逻辑：分支/同步信息展示与 Pull / Push / Fetch / 手动刷新
    const statusBranchName = statusBar.querySelector<HTMLElement>('[data-role="status-branch-name"]')!;
    const statusUpstream = statusBar.querySelector<HTMLElement>('[data-role="status-upstream"]')!;
    const statusAhead = statusBar.querySelector<HTMLElement>('[data-role="status-ahead"]')!;
    const statusBehind = statusBar.querySelector<HTMLElement>('[data-role="status-behind"]')!;
    const statusOverride = statusBar.querySelector<HTMLElement>('[data-role="status-override"]')!;
    const statusOp = statusBar.querySelector<HTMLButtonElement>('[data-role="status-op"]')!;
    const statusRefreshed = statusBar.querySelector<HTMLElement>('[data-role="status-refreshed"]')!;
    let statusBusy = false;
    const statusActionButtons = Array.from(
      statusBar.querySelectorAll<HTMLButtonElement>(
        '.gm-status-btn:not([data-action="status-command-palette"]):not([data-action="status-shortcuts"])',
      ),
    );
    const syncStatusButtons = (): void => {
      const busy = statusBusy || getState().fetching;
      for (const btn of statusActionButtons) btn.disabled = busy;
    };
    const formatRefreshedTime = (ts: number): string => {
      try {
        return new Date(ts).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' });
      } catch {
        return new Date(ts).toISOString().slice(11, 16);
      }
    };
    const syncStatusBar = (): void => {
      const state = getState();
      const current = state.branches.find(b => b.isCurrent);
      const ws = state.workspace.status;
      // 分离 HEAD：没有当前分支且工作区报告 HEAD，用明确文案而非字面 HEAD 提示用户
      const detached = !current && ws?.currentBranch === 'HEAD';
      const branchName = detached ? t('status.detachedHead') : (current?.name ?? ws?.currentBranch ?? 'HEAD');
      statusBranchName.textContent = branchName;
      statusBranchName.title = detached ? t('workspace.detachedHead') : branchName;
      const upstream = current?.upstream ?? ws?.upstream ?? '';
      statusUpstream.hidden = !upstream;
      statusUpstream.textContent = upstream ? `→ ${upstream}` : '';
      const ahead = current?.unpushedCount ?? ws?.ahead ?? 0;
      const behind = current?.unpulledCount ?? ws?.behind ?? 0;
      statusAhead.hidden = ahead <= 0;
      statusAhead.textContent = ahead > 0 ? `${ahead}↑` : '';
      statusBehind.hidden = behind <= 0;
      statusBehind.textContent = behind > 0 ? `${behind}↓` : '';
      statusOverride.hidden = !activeOverrideName;
      statusRefreshed.textContent = state.lastRefreshedAt
        ? t('status.refreshedAt', { time: formatRefreshedTime(state.lastRefreshedAt) })
        : '';
      const isStale = Boolean(state.lastRefreshedAt && Date.now() - state.lastRefreshedAt > 60_000);
      statusRefreshed.classList.toggle('gm-status-refreshed--stale', isStale);
      const fetchAt = state.lastFetchAt;
      statusRefreshed.title = state.lastRefreshedAt
        ? `${new Date(state.lastRefreshedAt).toLocaleString(getLang())}${isStale ? ` · ${t('status.stale')}` : ''}`
          + (fetchAt ? ` · ${t('status.lastFetch', { time: new Date(fetchAt).toLocaleString(getLang()) })}` : '')
        : '';
      // 进行中的合并 / 变基 / cherry-pick / revert：状态栏常驻提示（点击进入本地更改）
      const operation = ws?.operation ?? null;
      statusOp.hidden = !operation;
      if (operation) {
        const progress = ws?.operationProgress ?? null;
        const titleKey = operation === 'merge'
          ? 'workspace.mergeInProgress'
          : operation === 'rebase'
            ? 'workspace.rebaseInProgress'
            : operation === 'cherry-pick'
              ? 'workspace.cherryPickInProgress'
              : 'workspace.revertInProgress';
        let label = t(titleKey);
        if (operation === 'rebase' && progress && progress.step !== null && progress.total !== null) {
          label += ` · ${t('conflict.progressRebase', { step: progress.step, total: progress.total })}`;
        } else if ((operation === 'cherry-pick' || operation === 'revert') && progress && progress.remaining !== null) {
          label += ` · ${t('conflict.progressSequence', { n: progress.remaining })}`;
        }
        statusOp.textContent = label;
        const hints = [t(titleKey)];
        if (operation === 'rebase' && progress?.edit) hints.push(t('conflict.editHint'));
        if (ws && ws.conflicted.length > 0) hints.push(t('conflict.unresolvedHint', { n: ws.conflicted.length }));
        hints.push(t('workspace.operationHint'));
        statusOp.title = hints.join(' · ');
      } else {
        statusOp.textContent = '';
        statusOp.removeAttribute('title');
      }
      syncStatusButtons();
    };
    const runStatusSync = async (
      kind: 'pull' | 'push' | 'fetch' | 'refresh',
      action: () => Promise<void>,
      successKey?: string,
    ): Promise<void> => {
      if (statusBusy) return;
      statusBusy = true;
      syncStatusButtons();
      if (kind !== 'fetch') progress.start();
      // 纳入全局进行中状态：期间其它写操作置灰并播报，避免与状态栏同步操作并发
      const labelKey = kind === 'pull'
        ? 'branch.pull'
        : kind === 'push'
          ? 'branch.push'
          : kind === 'fetch'
            ? 'sidebar.fetch'
            : 'sidebar.refresh';
      // fetch 由 runSidebarFetch 自己管理全局操作状态与防重入；
      // 这里不能再提前 beginOperation，否则 runSidebarFetch 的 isOperationActive() 会把自己拦下
      const endOperation = kind === 'fetch'
        ? null
        : beginOperation(t('op.inProgress', { action: t(labelKey) }));
      try {
        await action();
        if (successKey) {
          void host.toast({ kind: 'success', message: t(successKey) }).catch(() => {});
        }
      } catch (e) {
        if (kind === 'push') {
          const raw = e instanceof Error ? e.message : String(e);
          const handled = handlePushFailureRecovery({
            service,
            directory: getDir(),
            rawError: raw,
            onDone: async () => {
              await loadBranches();
              await refreshCommits(service, getDir());
            },
          });
          if (handled) return;
        }
        showOperationError(e, 'op.failed', '[status-bar]', `${kind}_error`);
      } finally {
        endOperation?.();
        if (kind !== 'fetch') progress.done();
        statusBusy = false;
        syncStatusButtons();
      }
    };
    statusBar.querySelector('[data-action="status-pull"]')?.addEventListener('click', () => {
      void runStatusSync('pull', async () => {
        await service.pull(getDir());
        await loadBranches();
        await refreshCommits(service, getDir());
        window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
      }, 'op.pullDone');
    });
    const openPushDialog = (): void => {
      if (statusBusy || isOperationActive() || getState().fetching) {
        void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
        return;
      }
      const state = getState();
      const ws = state.workspace.status;
      const currentBranch = state.branches.find(b => b.isCurrent)?.name
        ?? (ws?.currentBranch && ws.currentBranch !== 'HEAD' ? ws.currentBranch : null);
      const upstreamRemote = ws?.upstream ? ws.upstream.split('/')[0] : null;
      showPushDialog({
        service,
        directory: getDir(),
        remotes: ws?.remotes ?? [],
        currentBranch,
        defaultRemote: upstreamRemote,
        onDone: async () => {
          await loadBranches();
          await refreshCommits(service, getDir());
          window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
        },
      });
    };
    const openFetchDialog = (): void => {
      if (statusBusy || getState().fetching || isOperationActive()) {
        void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
        return;
      }
      const state = getState();
      const ws = state.workspace.status;
      const currentBranch = state.branches.find(b => b.isCurrent)?.name
        ?? (ws?.currentBranch && ws.currentBranch !== 'HEAD' ? ws.currentBranch : null);
      showFetchDialog({
        service,
        directory: getDir(),
        remotes: ws?.remotes ?? [],
        currentBranch,
        onDone: async () => {
          await loadBranches();
          await refreshCommits(service, getDir());
          window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
        },
      });
    };
    statusBar.querySelector('[data-action="status-push"]')?.addEventListener('click', () => {
      openPushDialog();
    });
    statusBar.querySelector('[data-action="status-fetch"]')?.addEventListener('click', () => {
      openFetchDialog();
    });
    const onManualRefresh = (): void => {
      void runStatusSync('refresh', async () => {
        await loadBranches();
        await refreshCommits(service, getDir());
        window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
      });
    };
    statusBar.querySelector('[data-action="status-refresh"]')?.addEventListener('click', onManualRefresh);
    statusBar.querySelector('[data-action="status-refreshed"]')?.addEventListener('click', onManualRefresh);
    const statusStaleTimer = window.setInterval(syncStatusBar, 30_000);
    disposables.push({ dispose: () => window.clearInterval(statusStaleTimer) });
    statusBar.querySelector('[data-action="status-return"]')?.addEventListener('click', () => {
      if (sessionDirectory && directory) {
        void switchProject(sessionDirectory, null);
      }
    });
    statusBar.querySelector('[data-action="status-shortcuts"]')?.addEventListener('click', () => {
      showShortcutsDialog();
    });
    statusBar.querySelector('[data-action="status-op"]')?.addEventListener('click', () => {
      if (openWorkspaceView) openWorkspaceView();
      else document.querySelector<HTMLButtonElement>('#gm-view-tab-workspace')?.click();
    });
    disposables.push({
      dispose: subscribeFields(
        ['branches', 'workspace', 'lastRefreshedAt', 'lastFetchAt', 'fetching'],
        syncStatusBar,
      ),
    });
    disposables.push({
      dispose: subscribeFields(['diffIgnoreWhitespace'], () => {
        const selected = getState().selectedCommit;
        if (selected) void loadCommitDetail(selected.hash);
      }),
    });
    // 清除「与本地比较」来源标识时重新加载当前所选提交的差异
    const onClearDiffsSource = (): void => {
      const selected = getState().selectedCommit;
      if (selected) void loadCommitDetail(selected.hash);
    };
    window.addEventListener('gm:clear-diffs-source', onClearDiffsSource);
    disposables.push({
      dispose: () => window.removeEventListener('gm:clear-diffs-source', onClearDiffsSource),
    });
    // 共享 tooltip 原语：接管 [title] / [data-tooltip]，提供 hover 延迟与键盘聚焦提示
    disposables.push({ dispose: initGlobalTooltips() });
    syncStatusBar();

    // 左侧图标工具栏 (IntelliJ 风格)：先占位保证三栏顺序，handlers 待依赖面板就绪后接线
    const sidebarHost = html`
      <div></div>
    `;
    contentArea.appendChild(sidebarHost);

    // A 区域: 左栏 = 项目切换 + 视图导航 + 分支面板
    const branchPanel = html`
      <div class="gm-pane-branch"></div>
    `;
    // 左栏与中栏之间的拖动条（收起左栏时一并隐藏）
    const branchResizer = html`
      <div class="gm-branch-resizer" role="separator" aria-orientation="vertical" tabindex="0"
        aria-label="${t('branch.resizePanel')}" title="${t('branch.resizePanel')}"></div>
    `;
    // 窄宽顶部条的分支按钮：显示当前分支名，同时作为分支抽屉的可见入口（宽屏由 CSS 隐藏）
    const branchChip = html`
      <button type="button" class="gm-branch-chip" aria-controls="gm-branch-panel-host" aria-expanded="true">
        <span class="gm-branch-chip-icon" aria-hidden="true">${getIcon('branchIcon')}</span>
        <span class="gm-branch-chip-name"></span>
        <span class="gm-branch-chip-caret" aria-hidden="true">${getIcon('chevronDown')}</span>
      </button>
    `;
    const branchChipName = branchChip.querySelector<HTMLElement>('.gm-branch-chip-name')!;
    const branchHost = html`<div id="gm-branch-panel-host" class="gm-branch-panel-host"></div>`;

    /** 同步窄宽分支按钮：当前分支名 + 展开态（与侧栏切换按钮的 aria-expanded 保持一致） */
    const syncBranchChip = (): void => {
      const state = getState();
      const current = state.branches.find(b => b.isCurrent);
      const ws = state.workspace.status;
      const detached = !current && ws?.currentBranch === 'HEAD';
      const currentName = detached ? t('status.detachedHead') : (current?.name ?? 'HEAD');
      const label = t('branch.currentLabel', { name: currentName });
      branchChip.setAttribute('aria-expanded', state.branchPanelHidden ? 'false' : 'true');
      branchChip.setAttribute('aria-label', label);
      branchChip.title = label;
      branchChipName.textContent = currentName;
    };
    // 会话级保留上次的显隐状态：宽屏收起时隐藏整个左栏（项目切换 + 视图导航 + 分支面板）；
    // 窄宽（侧栏面板）下收起时只隐藏分支树抽屉，项目切换与视图导航常驻顶部
    const applyBranchPanelVisibility = (): void => {
      const collapsed = getState().branchPanelHidden;
      branchPanel.classList.toggle('gm-pane-branch--collapsed', collapsed);
      branchResizer.hidden = collapsed;
      syncBranchChip();
    };
    /** 是否处于侧栏面板窄宽布局（与 CSS 断点一致） */
    const isNarrowLayout = (): boolean => window.innerWidth <= NARROW_LAYOUT_MAX_WIDTH;
    /** 窄宽下把键盘焦点移入分支抽屉（搜索框优先），打开后可直接输入筛选 */
    const focusBranchDrawer = (): void => {
      const target = branchHost.querySelector<HTMLElement>('.gm-branch-search-slot .oc-sdk-input')
        ?? branchHost.querySelector<HTMLElement>('input, button, [tabindex="0"]');
      target?.focus();
    };
    /** 分支抽屉/左栏收起后，把焦点还给当前布局下的分支入口（窄宽顶部分支按钮 / 宽屏侧栏切换按钮） */
    const focusBranchTrigger = (): void => {
      const target = isNarrowLayout()
        ? branchChip
        : sidebarHost.querySelector<HTMLElement>('[data-sidebar="hideBranches"]');
      target?.focus();
    };
    /** 切换分支抽屉/左栏显隐：侧栏图标与窄宽顶部条分支按钮共用同一入口 */
    const toggleBranchDrawer = (): void => {
      branchPanelUserToggled = true;
      branchDrawerAutoHidden = false;
      const wasHidden = getState().branchPanelHidden;
      setState(s => { s.branchPanelHidden = !s.branchPanelHidden; });
      applyBranchPanelVisibility();
      if (wasHidden && isNarrowLayout()) focusBranchDrawer();
    };
    /** 窄宽下选择分支/视图/工作树后收起分支抽屉，让出下方内容；焦点原先在抽屉内时归还给入口 */
    const collapseBranchDrawerIfNarrow = (options?: { restoreFocus?: boolean }): void => {
      if (!isNarrowLayout() || getState().branchPanelHidden) return;
      const focusInDrawer = branchHost.contains(document.activeElement);
      setState(s => { s.branchPanelHidden = true; });
      applyBranchPanelVisibility();
      if (options?.restoreFocus && focusInDrawer) focusBranchTrigger();
    };
    // 窄宽默认收起分支抽屉（用户未手动切换过时），避免遮挡下方列表
    if (isNarrowLayout() && !branchPanelUserToggled) {
      if (!getState().branchPanelHidden) {
        setState(s => { s.branchPanelHidden = true; });
      }
      branchDrawerAutoHidden = true;
    }
    applyBranchPanelVisibility();
    contentArea.append(branchPanel, branchResizer);

    const projectBarHost = html`<div class="gm-project-bar-host"></div>`;
    const viewNavHost = html`<div class="gm-view-nav-host"></div>`;
    branchPanel.append(projectBarHost, viewNavHost, branchChip, branchHost);
    branchChip.addEventListener('click', toggleBranchDrawer);
    disposables.push({ dispose: () => branchChip.removeEventListener('click', toggleBranchDrawer) });
    disposables.push({ dispose: subscribeFields(['branchPanelHidden', 'branches'], syncBranchChip) });

    const projectSwitcherComp = createProjectSwitcher(projectBarHost, {
      ...getProjectMenuOptions(),
      getActiveName: () => activeOverrideName,
      onReturnToSession: () => {
        if (sessionDirectory) void switchProject(sessionDirectory, null);
      },
    });
    disposables.push(projectSwitcherComp);

    // 「本地更改 / 所有提交」两个目的地；setView 在下方定义，点击时才会执行
    const viewNavComp = createViewNav(viewNavHost, (view) => {
      setView(view);
      collapseBranchDrawerIfNarrow();
    });
    disposables.push(viewNavComp);

    const branchPanelComp = createBranchPanel(
      branchHost,
      service,
      getDir(),
      host,
      (branch) => {
        console.debug(JSON.stringify({ prefix: '[main]', event: 'on_branch_select_cb', branchName: branch.name }));
        // 点分支即回到历史视图，再由 loadCommitsForBranch 应用分支过滤
        setView('history');
        loadCommitsForBranch(branch.name);
        collapseBranchDrawerIfNarrow({ restoreFocus: true });
      },
      // 点击分支面板空白区域：取消选中并清除分支过滤，恢复全部提交
      () => { clearBranchFilter(); },
      // Worktrees 分组：打开某个工作树的本地更改
      (worktree) => {
        collapseBranchDrawerIfNarrow({ restoreFocus: true });
        void openWorktreeLocalChanges(worktree);
      },
      // 分支加载失败时的重试入口
      () => { void loadBranches(); },
      // 点击标签：按标签名作为 revision 过滤提交日志
      (tagName) => {
        setView('history');
        loadCommitsForBranch(tagName);
        collapseBranchDrawerIfNarrow({ restoreFocus: true });
      },
      // 分支拖拽到另一分支：merge / rebase
      (source, target) => {
        if (isOperationActive() || getState().fetching) {
          void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
          return;
        }
        showBranchDropDialog({
          source: source.name,
          target: target.name,
          onChoose: async (action) => {
            if (isOperationActive()) return;
            if ((action === 'merge' && target.isRemote) || (action === 'rebase' && source.isRemote)) {
              void host.toast({ kind: 'error', message: t('branchDrop.remoteUnsupported') }).catch(() => {});
              return;
            }
            const endOperation = beginOperation(t('op.inProgress', {
              action: t(action === 'merge' ? 'branch.merge' : 'branch.rebase'),
            }));
            try {
              if (action === 'merge') {
                if (!target.isCurrent) await service.checkoutBranch(getDir(), target.name);
                await service.mergeBranch(getDir(), source.name);
                void host.toast({ kind: 'success', message: t('op.mergeDone', { name: source.name }) }).catch(() => {});
              } else {
                if (!source.isCurrent) await service.checkoutBranch(getDir(), source.name);
                await service.rebaseBranch(getDir(), target.name);
                void host.toast({ kind: 'success', message: t('op.rebaseDone', { name: target.name }) }).catch(() => {});
              }
              await loadBranches();
              await refreshCommits(service, getDir());
              window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
            } catch (e) {
              const raw = e instanceof Error ? e.message : String(e);
              await loadBranches();
              await refreshCommits(service, getDir());
              window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
              const status = await service.getWorkspaceStatus(getDir()).catch(() => null);
              if (status && status.conflicted.length > 0) {
                showConflictDialog(service, getDir(), action, status.conflicted);
              } else {
                showOperationError(e, 'op.failed', '[branch-drag]', 'drag_action_error');
              }
              console.error(JSON.stringify({ prefix: '[main]', event: 'branch_drop_error', action, error: raw }));
            } finally {
              endOperation();
            }
          },
        });
      },
    );
    disposables.push(branchPanelComp);

    // 外部 Git 操作监听：轮询 service 变更序号，发现变化后自动刷新仓库数据
    let changePollActive = true;
    let changePollTimer: number | null = null;
    let repoChangeId: string | null = null;
    let externalRefreshBusy = false;
    let checksSinceRefresh = 0;
    const supportsChangeId = typeof (service as unknown as { getRepoChangeId?: unknown }).getRepoChangeId === 'function';
    const refreshFromExternalChange = async (reason: string): Promise<void> => {
      if (!changePollActive || externalRefreshBusy || loadingData || rendering) return;
      externalRefreshBusy = true;
      try {
        await loadBranches();
        await branchPanelComp.refreshWorktrees?.();
        await refreshCommits(service, getDir());
        window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
        console.debug(JSON.stringify({ prefix: '[main]', event: 'external_refresh', reason }));
      } catch (e) {
        console.error(JSON.stringify({ prefix: '[main]', event: 'external_refresh_error', reason, error: String(e) }));
      } finally {
        externalRefreshBusy = false;
      }
    };
    const checkRepoChanges = async (options: { forceIfStale?: boolean } = {}): Promise<void> => {
      if (!changePollActive || !supportsChangeId) return;
      if (loadingData || rendering || document.visibilityState !== 'visible') return;
      let id: string | null = null;
      try {
        const res = await service.getRepoChangeId(getDir());
        id = res?.id ?? null;
      } catch {
        return;
      }
      if (!changePollActive || id === null) return;
      // 长轮询 watcher 模式：首次只记录基线，后续由 waitForRepoChange 推送变化
      const supportsWatch = typeof service.waitForRepoChange === 'function';
      if (repoChangeId === null) {
        repoChangeId = id;
      } else if (id !== repoChangeId) {
        repoChangeId = id;
        checksSinceRefresh = 0;
        await refreshFromExternalChange(supportsWatch ? 'watch-focus' : 'change-id');
        return;
      }
      const last = getState().lastRefreshedAt;
      if (options.forceIfStale && (!last || Date.now() - last > 60_000)) {
        checksSinceRefresh = 0;
        await refreshFromExternalChange('focus-stale');
        return;
      }
      checksSinceRefresh += 1;
      if (checksSinceRefresh >= 15 && (!last || Date.now() - last > 60_000)) {
        checksSinceRefresh = 0;
        await refreshFromExternalChange('periodic-fallback');
      }
    };
    const startRepoWatchLoop = async (): Promise<void> => {
      while (changePollActive) {
        if (loadingData || rendering || document.visibilityState !== 'visible') {
          await new Promise(resolve => window.setTimeout(resolve, 1000));
          continue;
        }
        let result: { id: string | null; changed: boolean } | null = null;
        try {
          result = await service.waitForRepoChange(getDir(), repoChangeId, 8000);
        } catch {
          result = null;
        }
        if (!changePollActive) return;
        if (!result || result.id === null) {
          await new Promise(resolve => window.setTimeout(resolve, 1500));
          continue;
        }
        if (repoChangeId === null) {
          repoChangeId = result.id;
          continue;
        }
        if (result.id !== repoChangeId) {
          repoChangeId = result.id;
          checksSinceRefresh = 0;
          await refreshFromExternalChange('watch');
        } else {
          checksSinceRefresh += 1;
          const last = getState().lastRefreshedAt;
          if (checksSinceRefresh >= 15 && (!last || Date.now() - last > 60_000)) {
            checksSinceRefresh = 0;
            await refreshFromExternalChange('periodic-fallback');
          }
        }
      }
    };
    const scheduleChangePoll = (): void => {
      if (!changePollActive) return;
      changePollTimer = window.setTimeout(() => {
        changePollTimer = null;
        void checkRepoChanges().finally(scheduleChangePoll);
      }, 4_000);
    };
    const onRepoWindowFocus = (): void => { void checkRepoChanges({ forceIfStale: true }); };
    const onRepoVisibility = (): void => {
      if (document.visibilityState === 'visible') void checkRepoChanges({ forceIfStale: true });
    };
    if (supportsChangeId) {
      window.addEventListener('focus', onRepoWindowFocus);
      document.addEventListener('visibilitychange', onRepoVisibility);
      disposables.push({
        dispose: () => {
          changePollActive = false;
          if (changePollTimer !== null) window.clearTimeout(changePollTimer);
          changePollTimer = null;
          window.removeEventListener('focus', onRepoWindowFocus);
          document.removeEventListener('visibilitychange', onRepoVisibility);
        },
      });
      const supportsWatch = typeof service.waitForRepoChange === 'function';
      if (supportsWatch) {
        // 文件系统 watcher 长轮询：首次同步一次基线后进入等待循环
        void checkRepoChanges().then(() => startRepoWatchLoop());
      } else {
        void checkRepoChanges().finally(scheduleChangePoll);
      }
    }

    // 后台 fetch（每 5 分钟，静默更新远程引用；不可见/忙时跳过），让全部分支 ahead/behind 与 last fetch 保持新鲜
    const AUTO_FETCH_INTERVAL_MS = 5 * 60 * 1000;
    const canBackgroundFetch = (): boolean => (
      typeof service.fetch === 'function'
      && typeof service.getBranchSyncStatuses === 'function'
    );
    const autoFetchTimer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      if (getState().fetching || isOperationActive() || loadingData || rendering) return;
      if (!canBackgroundFetch()) return;
      void runSidebarFetch({ background: true });
    }, AUTO_FETCH_INTERVAL_MS);
    disposables.push({ dispose: () => window.clearInterval(autoFetchTimer) });
    // 打开面板后延迟一次后台 fetch，尽快刷新全部分支的 ahead/behind 与 last fetch
    const initialAutoFetchTimer = window.setTimeout(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      if (getState().fetching || isOperationActive() || loadingData || rendering) return;
      if (!canBackgroundFetch()) return;
      void runSidebarFetch({ background: true });
    }, 2500);
    disposables.push({ dispose: () => window.clearTimeout(initialAutoFetchTimer) });

    // B 区域: 提交列表 (中间 - 占大部分空间)
    const commitListPanel = html`
      <div class="gm-pane-commits" id="gm-pane-commits" role="tabpanel" aria-labelledby="gm-view-tab-history"></div>
    `;
    contentArea.appendChild(commitListPanel);

    const commitListComp = createCommitListPanel(commitListPanel, service, getDir(), (commit) => {
      loadCommitDetail(commit.hash);
    });
    disposables.push(commitListComp);

    // B2 区域: 工作区（本地更改）——与提交列表互斥显示，不来回销毁
    const workspacePanel = html`
      <div class="gm-workspace-pane" id="gm-pane-workspace" role="tabpanel"
        aria-labelledby="gm-view-tab-workspace" hidden></div>
    `;
    contentArea.appendChild(workspacePanel);

    // 左侧图标工具栏：10 个图标全部接线（刷新 / 获取远程已收口到状态栏，避免重复入口）
    const sidebarComp = createSidebar(sidebarHost, {
      onToggleBranchPanel: () => {
        toggleBranchDrawer();
      },
      onNewBranch: () => {
        try {
          // 选中提交时基于该提交建分支（IDEA 语义），否则基于当前 HEAD
          const selected = getState().selectedCommit?.hash ?? null;
          void service.debugLog('new-branch-dialog-open', { selectedCommit: selected });
          showCreateBranchDialog({
            service,
            directory: getDir(),
            startPoint: selected ?? undefined,
            entry: 'sidebar',
            onCreated: async () => {
              // 检出新分支后清掉旧分支过滤并刷新提交/工作区状态
              setState(s => {
                s.logBranch = null;
                s.selectedBranch = s.branches.find(b => b.isCurrent) ?? null;
                s.selectedCommits = new Set<string>();
              });
              window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
              await loadData();
            },
          });
        } catch (e) {
          console.error(JSON.stringify({ prefix: '[sidebar]', event: 'new_branch_error', error: String(e) }));
        }
      },
      onDeleteBranch: () => {
        // 对齐 IDEA DeleteBranchAction：多选时批量删除所有选中分支，未多选时只删单选分支。
        // IDEA 在多选包含当前分支时整体置灰，这里改为明确提示并中止，避免删掉一半才失败
        const state = getState();
        const resolved = resolveDeleteTargets(state.branches, state.selectedBranch, state.selectedBranches);

        if (resolved.kind === 'none') {
          void host.toast({ kind: 'error', message: t('branch.selectBranch') }).catch((toastErr) => {
            console.error(JSON.stringify({ prefix: '[sidebar]', event: 'delete_branch_toast_error', error: String(toastErr) }));
          });
          return;
        }

        if (resolved.kind === 'current') {
          // 当前分支不可删除：多选场景下整体中止，与 IDEA 动作置灰语义一致
          void host.toast({ kind: 'error', message: t('branch.deleteCurrent') }).catch((toastErr) => {
            console.error(JSON.stringify({ prefix: '[sidebar]', event: 'delete_branch_toast_error', error: String(toastErr) }));
          });
          return;
        }

        if (resolved.kind === 'remote') {
          // 远程分支不参与批量本地删除（需单独走远程删除流程显式确认）
          void host.toast({ kind: 'error', message: t('branch.deleteFailed') }).catch((toastErr) => {
            console.error(JSON.stringify({ prefix: '[sidebar]', event: 'delete_branch_toast_error', error: String(toastErr) }));
          });
          return;
        }

        const runDelete = async (): Promise<void> => {
          await deleteBranches(service, host, getDir(), resolved.targets);
          // 删除后清空多选集合，避免下次操作仍指向已删除分支
          setState(s => { s.selectedBranches = new Set<string>(); });
          // 刷新分支/标签/worktree，反映删除结果
          try {
            await loadBranches();
            window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
          } catch (err) {
            console.error(JSON.stringify({ prefix: '[sidebar]', event: 'reload_branches_error', error: String(err) }));
          }
        };
        if (resolved.targets.length > 1) {
          showConfirmDialog(
            t('branch.batchDeleteConfirm', { n: resolved.targets.length }),
            runDelete,
            true,
            undefined,
            { confirmLabel: t('branch.delete') },
          );
        } else {
          void runDelete();
        }
      },
      onCompareBranch: () => {
        // 分支来源优先级：Cmd 多选的两个分支 > 单选分支 + 当前分支
        const state = getState();
        const multi = [...state.selectedBranches];
        const selectedName = state.selectedBranch?.name ?? null;
        const branch = selectedName
          ? state.branches.find(b => b.name === selectedName) ?? state.selectedBranch
          : null;
        console.debug(JSON.stringify({
          prefix: '[sidebar]',
          event: 'compare_branch_click',
          selectedName,
          multiSelected: multi,
          branchCount: state.branches.length,
          branchesWithIsCurrent: state.branches.filter(b => b.isCurrent).map(b => b.name),
          logBranch: state.logBranch,
        }));

        // 已多选两个分支：直接比较这两个，不再依赖当前分支
        if (multi.length === 2) {
          const [left, right] = multi;
          void service.debugLog('compare-branch-open', { left, right, via: 'multi' });
          showCompareBranchesView(service, getDir(), getState().branches, left, right);
          return;
        }
        if (multi.length > 2) {
          void host.toast({ kind: 'error', message: t('compare.tooMany') }).catch((toastErr) => {
            console.error(JSON.stringify({ prefix: '[sidebar]', event: 'compare_toast_error', error: String(toastErr) }));
          });
          return;
        }

        if (!branch) {
          void host.toast({ kind: 'error', message: t('compare.selectBranch') }).catch((toastErr) => {
            console.error(JSON.stringify({ prefix: '[sidebar]', event: 'compare_toast_error', error: String(toastErr) }));
          });
          return;
        }
        void (async () => {
          // 当前分支优先取 branches 里的 isCurrent；列表未带该标记时实时查 git status 兜底
          let current = getState().branches.find(b => b.isCurrent)?.name ?? '';
          if (!current) {
            try {
              const status = await service.getStatus(getDir());
              current = status.currentBranch ?? '';
            } catch (statusErr) {
              console.error(JSON.stringify({
                prefix: '[sidebar]',
                event: 'compare_get_status_error',
                error: String(statusErr),
              }));
            }
          }
          console.debug(JSON.stringify({
            prefix: '[sidebar]',
            event: 'compare_resolve_current',
            currentBranch: current || null,
          }));
          if (!current) {
            console.error(JSON.stringify({ prefix: '[sidebar]', event: 'compare_no_current_branch', branch: branch.name }));
            void host.toast({ kind: 'error', message: t('compare.noCurrentBranch') }).catch((toastErr) => {
              console.error(JSON.stringify({ prefix: '[sidebar]', event: 'compare_toast_error', error: String(toastErr) }));
            });
            return;
          }
          if (branch.name === current) {
            void host.toast({ kind: 'error', message: t('compare.currentBranch') }).catch((toastErr) => {
              console.error(JSON.stringify({ prefix: '[sidebar]', event: 'compare_toast_error', error: String(toastErr) }));
            });
            return;
          }
          void service.debugLog('compare-branch-open', { branch: branch.name, current });
          showCompareBranchesView(service, getDir(), getState().branches, branch.name, current);
        })();
      },
      onToggleMyBranches: () => { void toggleMyBranches(); },
      onFavorite: () => { void runSidebarFavorite(); },
      onLocateBranch: () => { void runSidebarLocateBranch(); },
      onSettings: (e) => { showSettingsMenu(e); },
      onExpandAll: () => { branchPanelComp.expandAll(); },
      onCollapseAll: () => { branchPanelComp.collapseAll(); },
    });
    disposables.push(sidebarComp);

    // 窄宽下分支树以浮层展开：点击下方内容或按 Esc 收起，侧栏图标按钮自身负责切换
    const onContentPointerDown = (event: PointerEvent): void => {
      if (!isNarrowLayout() || getState().branchPanelHidden) return;
      const target = event.target as Node | null;
      if (target && (branchPanel.contains(target) || sidebarHost.contains(target))) return;
      setState(s => { s.branchPanelHidden = true; });
      applyBranchPanelVisibility();
    };
    contentArea.addEventListener('pointerdown', onContentPointerDown);
    disposables.push({ dispose: () => contentArea.removeEventListener('pointerdown', onContentPointerDown) });

    // C 区域: 右侧详情面板 (自适应宽度，可拖动左侧分隔条调整)
    const detailResizer = html`
      <div class="gm-detail-resizer" role="separator" aria-orientation="vertical" tabindex="0"
        aria-label="${t('detail.resizePanel')}" title="${t('detail.resizePanel')}"></div>
    `;
    contentArea.appendChild(detailResizer);

    const detailPanel = html`
      <div class="gm-pane-detail"></div>
    `;
    contentArea.appendChild(detailPanel);

    // 分支栏 / 详情栏宽度：未手动拖动时使用 CSS 自适应；拖动过则按像素宽度并随窗口夹取
    const BRANCH_MIN_WIDTH = 220;
    const DETAIL_MIN_WIDTH = 280;
    /** 中栏最小可用宽度（含两侧分隔条），避免任一栏拖满后列表不可用 */
    const MIDDLE_MIN_WIDTH = 266;
    /** 左侧分支栏默认宽度（与 .gm-pane-branch 的 clamp(220px, 18vw, 300px) 一致） */
    const defaultBranchPaneWidth = (): number => Math.min(300, Math.max(220, window.innerWidth * 0.18));
    /** 详情栏默认宽度（按当前视图估算，与 CSS 默认宽度一致） */
    const defaultDetailPaneWidth = (): number => {
      const vw = window.innerWidth;
      return detailPanel.classList.contains('gm-pane-detail--workspace')
        ? Math.min(900, Math.max(360, vw * 0.45))
        : Math.min(700, Math.max(380, vw * 0.35));
    };
    /** 详情栏当前占用宽度（隐藏时为 0，优先实测，测试环境用估算兜底） */
    const detailReservedWidth = (): number => {
      if (detailPanel.hidden) return 0;
      const measured = detailPanel.getBoundingClientRect().width;
      if (measured > 0) return measured;
      if (detailWidth !== null) {
        return Math.min(detailWidth, Math.max(DETAIL_MIN_WIDTH, window.innerWidth * 0.62));
      }
      return defaultDetailPaneWidth();
    };
    /** 分支栏上限：给中栏（至少 266px）与详情栏留空间，避免拖满后挤压列表 */
    const branchMaxWidth = (): number => Math.max(
      BRANCH_MIN_WIDTH,
      window.innerWidth - MIDDLE_MIN_WIDTH - detailReservedWidth(),
    );
    const clampBranchWidth = (width: number): number => Math.min(branchMaxWidth(), Math.max(BRANCH_MIN_WIDTH, width));
    /** 左侧分支栏当前宽度：拖动后按像素夹取，否则回退 CSS 默认 */
    const currentBranchWidth = (): number => (
      branchWidth === null ? defaultBranchPaneWidth() : clampBranchWidth(branchWidth)
    );
    const applyBranchWidth = (): void => {
      branchPanel.style.width = branchWidth === null
        ? ''
        : `${clampBranchWidth(branchWidth)}px`;
    };
    applyBranchWidth();
    /** 详情栏上限：给分支栏（当前宽度）与中间列表至少 266px（含分隔条）留空间 */
    const detailMaxWidth = (): number => Math.max(
      DETAIL_MIN_WIDTH,
      Math.min(
        window.innerWidth * 0.62,
        window.innerWidth - currentBranchWidth() - MIDDLE_MIN_WIDTH,
      ),
    );
    const clampDetailWidth = (width: number): number => Math.min(detailMaxWidth(), Math.max(DETAIL_MIN_WIDTH, width));
    const applyDetailWidth = (): void => {
      detailPanel.style.width = detailWidth === null
        ? ''
        : `${clampDetailWidth(detailWidth)}px`;
    };
    applyDetailWidth();

    /** 窄宽上下堆叠：详情区最小高度、中栏最小高度与分隔条高度 */
    const NARROW_DETAIL_MIN_HEIGHT = 160;
    const NARROW_MAIN_MIN_HEIGHT = 160;
    const NARROW_RESIZER_HEIGHT = 9;
    /** 窄宽堆叠区（中栏 + 详情栏）可分配的总高度；隐藏/测试环境无布局尺寸时按窗口高度估算 */
    const narrowStackHeight = (): number => {
      const areaHeight = contentArea.getBoundingClientRect().height;
      const topHeight = branchPanel.getBoundingClientRect().height;
      if (areaHeight > 0) return Math.max(0, areaHeight - topHeight - NARROW_RESIZER_HEIGHT);
      return Math.max(0, window.innerHeight - (topHeight || 120) - NARROW_RESIZER_HEIGHT);
    };
    const defaultNarrowDetailHeight = (): number => {
      const ratio = detailPanel.classList.contains('gm-pane-detail--workspace') ? 1 / 2.15 : 0.5;
      return narrowStackHeight() * ratio;
    };
    const narrowDetailHeightBounds = (): { min: number; max: number } => {
      const stack = narrowStackHeight();
      const min = Math.min(NARROW_DETAIL_MIN_HEIGHT, Math.max(0, stack * 0.3));
      return { min, max: Math.max(min, stack - NARROW_MAIN_MIN_HEIGHT) };
    };
    const clampNarrowDetailHeight = (height: number): number => {
      const { min, max } = narrowDetailHeightBounds();
      return Math.min(max, Math.max(min, height));
    };
    const currentNarrowDetailHeight = (): number => {
      const measured = detailPanel.getBoundingClientRect().height;
      if (measured > 0) return measured;
      if (narrowDetailHeight !== null) return narrowDetailHeight;
      return defaultNarrowDetailHeight();
    };
    /** 应用窄宽上下堆叠的详情区高度；宽屏或详情栏隐藏时交回 CSS 默认比例 */
    const applyNarrowSplit = (): void => {
      if (!isNarrowLayout() || detailPanel.hidden || narrowDetailHeight === null) {
        contentArea.style.gridTemplateRows = '';
        return;
      }
      const detailPx = Math.round(clampNarrowDetailHeight(narrowDetailHeight));
      contentArea.style.gridTemplateRows = `auto minmax(0, 1fr) ${NARROW_RESIZER_HEIGHT}px ${detailPx}px`;
    };
    applyNarrowSplit();

    /** 宽窄布局切换时同步分支抽屉：窄宽自动收起，回到宽屏时恢复自动收起前的状态 */
    const syncBranchDrawerWithViewport = (): void => {
      if (isNarrowLayout()) {
        if (!branchPanelUserToggled) {
          if (!getState().branchPanelHidden) {
            setState(s => { s.branchPanelHidden = true; });
          }
          branchDrawerAutoHidden = true;
        }
      } else if (branchDrawerAutoHidden && !branchPanelUserToggled) {
        branchDrawerAutoHidden = false;
        setState(s => { s.branchPanelHidden = false; });
      }
      applyBranchPanelVisibility();
    };

    // 详情栏分隔条：宽屏拖动调宽度（纵向分隔条），窄宽堆叠时改为上下拖动调高度
    let resizeStartWidth = 0;
    let resizeStartNarrowHeight = 0;
    let detailResizerHandle: ReturnType<typeof bindResizer> | null = null;
    let detailResizerNarrow = false;
    const bindDetailResizer = (): void => {
      const narrow = isNarrowLayout();
      if (detailResizerHandle && detailResizerNarrow === narrow) return;
      detailResizerHandle?.dispose();
      detailResizerHandle = null;
      detailResizerNarrow = narrow;
      if (narrow) {
        detailResizer.setAttribute('aria-orientation', 'horizontal');
        detailResizer.setAttribute('aria-label', t('detail.resizeHeight'));
        detailResizer.title = t('detail.resizeHeight');
        detailResizerHandle = bindResizer(detailResizer, {
          axis: 'y',
          activeClass: 'gm-resizing-v',
          min: NARROW_DETAIL_MIN_HEIGHT,
          max: () => narrowDetailHeightBounds().max,
          getValue: () => narrowDetailHeight ?? currentNarrowDetailHeight(),
          onStart: () => {
            resizeStartNarrowHeight = currentNarrowDetailHeight();
          },
          onDrag: (delta) => {
            narrowDetailHeight = clampNarrowDetailHeight(resizeStartNarrowHeight - delta);
            applyNarrowSplit();
            schedulePersistPreferences();
          },
          onReset: () => {
            narrowDetailHeight = null;
            applyNarrowSplit();
            schedulePersistPreferences();
          },
        });
      } else {
        detailResizer.setAttribute('aria-orientation', 'vertical');
        detailResizer.setAttribute('aria-label', t('detail.resizePanel'));
        detailResizer.title = t('detail.resizePanel');
        detailResizerHandle = bindResizer(detailResizer, {
          axis: 'x',
          activeClass: 'gm-resizing-h',
          min: DETAIL_MIN_WIDTH,
          max: detailMaxWidth,
          getValue: () => detailWidth ?? detailPanel.getBoundingClientRect().width,
          onStart: () => {
            resizeStartWidth = detailPanel.getBoundingClientRect().width;
          },
          onDrag: (delta) => {
            detailWidth = clampDetailWidth(resizeStartWidth - delta);
            applyDetailWidth();
            schedulePersistPreferences();
          },
          onReset: () => {
            detailWidth = null;
            applyDetailWidth();
            schedulePersistPreferences();
          },
        });
      }
    };
    bindDetailResizer();
    disposables.push({
      dispose: () => {
        detailResizerHandle?.dispose();
        detailResizerHandle = null;
      },
    });

    // 窗口尺寸变化后重新夹取人为设置的宽高，避免溢出；窄宽下同步切换分隔条拖动方向
    const onWindowResize = (): void => {
      if (branchWidth !== null) branchWidth = clampBranchWidth(branchWidth);
      if (detailWidth !== null) detailWidth = clampDetailWidth(detailWidth);
      if (narrowDetailHeight !== null) narrowDetailHeight = clampNarrowDetailHeight(narrowDetailHeight);
      applyBranchWidth();
      applyDetailWidth();
      applyNarrowSplit();
      bindDetailResizer();
      syncBranchDrawerWithViewport();
    };
    window.addEventListener('resize', onWindowResize);
    disposables.push({ dispose: () => window.removeEventListener('resize', onWindowResize) });

    // 分支栏宽度拖动：向右拖变宽；双击复位；键盘 ←/→ 每次 16px
    let resizeStartBranchWidth = 0;
    disposables.push(bindResizer(branchResizer, {
      axis: 'x',
      activeClass: 'gm-resizing-h',
      min: BRANCH_MIN_WIDTH,
      max: branchMaxWidth,
      getValue: () => branchWidth ?? (branchPanel.getBoundingClientRect().width || currentBranchWidth()),
      onStart: () => {
        resizeStartBranchWidth = branchPanel.getBoundingClientRect().width || currentBranchWidth();
      },
      onDrag: (delta) => {
        branchWidth = clampBranchWidth(resizeStartBranchWidth + delta);
        applyBranchWidth();
        // 分支栏变宽挤压详情栏时，重新夹取详情栏保留的像素宽度
        if (detailWidth !== null) {
          detailWidth = clampDetailWidth(detailWidth);
          applyDetailWidth();
        }
        schedulePersistPreferences();
      },
      onReset: () => {
        branchWidth = null;
        applyBranchWidth();
        schedulePersistPreferences();
      },
    }));

    // 右侧检查器页签：变更文件 / 提交详情 各自占满面板高度
    const detailTabs = html`
      <div class="gm-detail-tabs" role="tablist">
        <button type="button" id="gm-detail-tab-changes" class="gm-detail-tab gm-detail-tab-active" role="tab"
          aria-selected="true" aria-controls="gm-detail-changes" data-tab="changes">${t('file.changedFiles')}</button>
        <button type="button" id="gm-detail-tab-details" class="gm-detail-tab" role="tab"
          aria-selected="false" aria-controls="gm-detail-details" data-tab="details">${t('detail.title')}</button>
      </div>
    `;
    detailPanel.appendChild(detailTabs);

    // C1: 变更文件（页签一）
    const fileDiffPanel = html`
      <div class="gm-pane-filediff" id="gm-detail-changes" role="tabpanel" aria-labelledby="gm-detail-tab-changes"></div>
    `;
    detailPanel.appendChild(fileDiffPanel);

    const fileDiffComp = createFileDiffPanel(fileDiffPanel, service, getDir(), {
      allowHostFiles: canUseHostFiles(),
    });
    disposables.push(fileDiffComp);

    // C2: 提交详情（页签二）
    const commitDetailPanel = html`
      <div class="gm-pane-commitdetail" id="gm-detail-details" role="tabpanel"
        aria-labelledby="gm-detail-tab-details" hidden></div>
    `;
    detailPanel.appendChild(commitDetailPanel);

    const commitDetailComp = createCommitDetailPanel(commitDetailPanel, service, getDir());
    disposables.push(commitDetailComp);

    // C3: 工作区差异预览（与历史视图的检查器互斥显示）
    const workspacePreview = html`
      <div class="gm-workspace-preview" hidden></div>
    `;
    detailPanel.appendChild(workspacePreview);

    // 工作区是否整体干净：干净时收起右侧差异预览与拖动条，只保留中栏一处居中提示
    let workspaceClean = false;

    /** setView 在 workspaceComp 之后定义；干净态「查看所有提交」经此引用回调 */
    let setViewRef: ((view: 'history' | 'workspace') => void) | null = null;
    const workspaceComp = createWorkspaceView(workspacePanel, workspacePreview, {
      service,
      directory: getDir(),
      allowHostFiles: canUseHostFiles(),
      progress: {
        start: () => progress.start(),
        done: () => progress.done(),
      },
      // 现有确认框只有确认回调，包一层 Promise 以便工作区逻辑按分支处理
      confirm: (message, danger, confirmLabel) => new Promise<boolean>((resolve) => {
        showConfirmDialog(
          message,
          () => resolve(true),
          danger ?? false,
          () => resolve(false),
          confirmLabel ? { confirmLabel } : undefined,
        );
      }),
      alert: (message, opts) => {
        showAlertDialog(message, opts?.titleKey ?? 'dialog.error', opts?.copyText);
      },
      toast: (kind, message, copy) => {
        void host.toast({ kind, message, ...(copy ? { copy } : {}) }).catch(() => {});
      },
      onCommitted: async () => { await loadData(); },
      onViewHistory: () => { setViewRef?.('history'); },
      onCleanChange: (clean) => {
        workspaceClean = clean;
        if (getState().view === 'workspace') setView('workspace');
      },
    });
    disposables.push(workspaceComp);

    // 历史视图下低频刷新工作区状态：让左栏「本地更改 N」徽标随外部/编辑器改动更新
    const historyStatusTimer = window.setInterval(() => {
      if (loadingData || rendering) return;
      if (getState().view !== 'history' || document.visibilityState !== 'visible') return;
      if (isOperationActive()) return;
      void workspaceComp.refreshNow();
    }, 15_000);
    disposables.push({ dispose: () => window.clearInterval(historyStatusTimer) });

    /** 在历史视图与工作区之间切换（互斥显示，组件常驻避免丢失滚动与选中） */
    const setView = (view: 'history' | 'workspace'): void => {
      setState(s => { s.view = view; });
      const cleanWorkspace = view === 'workspace' && workspaceClean;
      commitListPanel.hidden = view !== 'history';
      workspacePanel.hidden = view !== 'workspace';
      detailTabs.hidden = view !== 'history';
      fileDiffPanel.hidden = view !== 'history' || activeDetailTab !== 'changes';
      commitDetailPanel.hidden = view !== 'history' || activeDetailTab !== 'details';
      workspacePreview.hidden = view !== 'workspace' || cleanWorkspace;
      detailPanel.hidden = cleanWorkspace;
      detailPanel.classList.toggle('gm-pane-detail--workspace', view === 'workspace');
      // 窄宽堆叠布局据此收起详情栏对应的网格行 / 调整本地更改视图的上下比例
      contentArea.classList.toggle('gm-content-area--detail-hidden', cleanWorkspace);
      contentArea.classList.toggle('gm-content-area--workspace', view === 'workspace');
      detailResizer.hidden = cleanWorkspace;
      applyNarrowSplit();
      bindDetailResizer();
      workspaceComp.setActive(view === 'workspace');
    };
    setViewRef = setView;
    // 供分支面板「查看本地更改」在同目录场景直接切视图并刷新（无需整体重建）
    openWorkspaceView = () => {
      setView('workspace');
      void workspaceComp.refreshNow();
    };

    // 冲突对话框等外部入口请求打开本地更改中的指定文件：切视图、刷新状态并选中该文件
    const onOpenWorkspaceFile = (event: Event): void => {
      const path = (event as CustomEvent<{ path?: string }>).detail?.path;
      if (!path) return;
      setView('workspace');
      void (async () => {
        await workspaceComp.refreshNow();
        workspaceComp.selectFile(path);
      })();
    };
    window.addEventListener('gm:open-workspace-file', onOpenWorkspaceFile);
    disposables.push({
      dispose: () => window.removeEventListener('gm:open-workspace-file', onOpenWorkspaceFile),
    });

    /** 切换右侧页签（本次会话内记忆） */
    const setDetailTab = (tab: 'changes' | 'details'): void => {
      if (activeDetailTab !== tab) schedulePersistPreferences();
      activeDetailTab = tab;
      fileDiffPanel.hidden = tab !== 'changes';
      commitDetailPanel.hidden = tab !== 'details';
      for (const btn of Array.from(detailTabs.querySelectorAll<HTMLElement>('[data-tab]'))) {
        const active = btn.getAttribute('data-tab') === tab;
        btn.classList.toggle('gm-detail-tab-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.setAttribute('tabindex', active ? '0' : '-1');
      }
    };
    detailTabs.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-tab]');
      const tab = btn?.getAttribute('data-tab');
      if (tab === 'changes' || tab === 'details') setDetailTab(tab);
    });
    // 页签键盘交互：←/→/Home/End 切换并同步焦点与 tabindex
    detailTabs.addEventListener('keydown', (event) => {
      const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-tab]');
      if (!btn) return;
      event.preventDefault();
      const nextTab = event.key === 'Home'
        ? 'changes'
        : event.key === 'End'
          ? 'details'
          : btn.getAttribute('data-tab') === 'changes' ? 'details' : 'changes';
      setDetailTab(nextTab);
      detailTabs.querySelector<HTMLElement>(`[data-tab="${nextTab}"]`)?.focus();
    });
    setDetailTab(activeDetailTab);

    // 先按当前视图挂载，不在 render 临界区 await；首次加载再异步探测改动后切换
    setView(getState().view);
    if (!viewInitialized) {
      viewInitialized = true;
      const viewBeforeProbe = getState().view;
      void (async () => {
        const initialStatus = await workspaceComp.refreshNow();
        // 打开工作树：即使工作区干净也停在本地更改视图（空态由工作区视图展示）
        if (openWorkspaceOnInit) {
          if (!initialStatus) {
            void host.toast({ kind: 'error', message: t('workspace.refreshFailed') }).catch(() => {});
          }
          setView('workspace');
          return;
        }
        // 探测期间用户已手动切换视图（例如点了「本地更改」或打开了工作树）：不覆盖用户选择
        if (getState().view !== viewBeforeProbe) return;
        if (!initialStatus) return;
        const dirty = initialStatus.staged.length + initialStatus.unstaged.length > 0
          || Boolean(initialStatus.operation);
        setView(dirty ? 'workspace' : 'history');
      })();
    } else if (openWorkspaceOnInit) {
      setView('workspace');
    }

    root.appendChild(mainLayout);

    // 底部区域：拖动条 + 可折叠的面板容器 + Tab 栏
    // Worktrees 已移到左栏分支树顶部，底部只保留 Git（收起）与控制台两个页签
    const bottomResizer = html`
      <div class="gm-bottom-resizer" role="separator" aria-orientation="horizontal" tabindex="0"
        aria-label="${t('bottom.resizePanel')}" title="${t('bottom.resizePanel')}"></div>
    `;
    root.appendChild(bottomResizer);
    // 初始为 Git（收起）页签：拖动条不占位
    bottomResizer.style.display = 'none';

    const bottomPanel = html`
      <div data-bottom-panel class="gm-bottom-panel"></div>
    `;
    root.appendChild(bottomPanel);

    /** 底部面板最小高度 */
    const bottomMinHeight = (): number => 120;
    /** 底部面板上限：窗口高度的 60%，同时至少给内容区留 320px */
    const bottomMaxHeight = (): number => Math.max(
      120,
      Math.min(window.innerHeight * 0.6, window.innerHeight - 320),
    );
    const clampBottomHeight = (height: number): number => Math.min(
      bottomMaxHeight(),
      Math.max(bottomMinHeight(), height),
    );
    const applyBottomHeight = (): void => {
      bottomPanel.style.height = bottomPanelHeight === null
        ? ''
        : `${clampBottomHeight(bottomPanelHeight)}px`;
    };
    applyBottomHeight();

    // 窗口尺寸变化后重新夹取人为设置的高度，避免溢出
    const onBottomWindowResize = (): void => {
      if (bottomPanelHeight !== null) bottomPanelHeight = clampBottomHeight(bottomPanelHeight);
      applyBottomHeight();
    };
    window.addEventListener('resize', onBottomWindowResize);
    disposables.push({ dispose: () => window.removeEventListener('resize', onBottomWindowResize) });

    // 底栏高度拖动：向上拖变高；双击/Home 复位到 CSS 默认；键盘 ↑/↓ 每次 16px
    let bottomResizeStart = 0;
    disposables.push(bindResizer(bottomResizer, {
      axis: 'y',
      activeClass: 'gm-resizing-v',
      min: 120,
      max: bottomMaxHeight,
      getValue: () => bottomPanelHeight ?? bottomPanel.getBoundingClientRect().height,
      onStart: () => {
        bottomResizeStart = bottomPanel.getBoundingClientRect().height;
      },
      onDrag: (delta) => {
        bottomPanelHeight = clampBottomHeight(bottomResizeStart - delta);
        applyBottomHeight();
        schedulePersistPreferences();
      },
      onReset: () => {
        bottomPanelHeight = null;
        applyBottomHeight();
        schedulePersistPreferences();
      },
    }));

    let bottomHandle: { dispose: () => void } | null = null;
    /** 当前激活的底部页签（模块级，跨重建保留） */
    let activeTab = activeBottomTab;

    /**
     * 切换到指定页签
     * 由 Kit mountTabs 的 onChange 驱动（activeId + onChange）。
     * Git 页签为收起入口：切到 Git 即隐藏底部面板；控制台显示对应面板。
     * 注：旧自绘页签支持“再次点击已激活页签收起”，Kit mountTabs 对激活页签点击
     * 不触发 onChange，故该快捷收起不再保留，收起统一通过点击 Git 页签完成。
     * @param tab 页签名
     */
    const switchTab = (tab: 'git' | 'console'): void => {
      activeTab = tab;
      // 写回模块级，重建后仍停留在同一页签
      if (activeBottomTab !== activeTab) schedulePersistPreferences();
      activeBottomTab = activeTab;
      bottomHandle?.dispose();
      bottomHandle = null;
      bottomPanel.innerHTML = '';

      if (activeTab === 'git') {
        bottomPanel.style.display = 'none';
        // 面板收起时拖动条不占位
        bottomResizer.style.display = 'none';
      } else {
        bottomPanel.style.display = 'block';
        bottomResizer.style.display = 'block';
        bottomHandle = createConsolePanel(bottomPanel, service, getDir());
      }
      // 由 activeId 驱动 Kit 页签激活态（替代旧的 class 切换）
      tabsHandle?.update({ activeId: activeTab });
    };

    // Tab 栏：底部两个页签改用 SDK UI Kit mountTabs（activeId + onChange 驱动）
    const tabsHandle: TabsHandle = mountTabs(root, {
      items: [
        { id: 'git', label: 'Git' },
        { id: 'console', label: t('main.tabConsole') },
      ],
      activeId: activeTab,
      onChange: (id) => { switchTab(id as 'git' | 'console'); },
    });
    disposables.push(tabsHandle);
    // 明确「Git」页签点击即收起底部面板，避免页签名与行为脱节
    const tabButtons = Array.from(root.querySelectorAll<HTMLElement>('.oc-sdk-tab'));
    const gitTabButton = tabButtons.find(btn => btn.textContent?.trim() === 'Git') ?? tabButtons[0];
    if (gitTabButton) gitTabButton.setAttribute('title', t('main.tabGitHint'));

    disposables.push({
      dispose: () => { bottomHandle?.dispose(); },
    });

    // 重建后恢复上次激活的页签（目录事件会无条件触发重建）
    if (activeBottomTab !== 'git') {
      switchTab(activeBottomTab);
    }

    /** 聚焦当前可见视图的搜索：历史视图聚焦提交搜索，工作区聚焦文件筛选（小列表按需显示筛选行） */
    const focusCurrentSearch = (): void => {
      if (getState().view === 'workspace') {
        workspaceComp.focusFilter();
        return;
      }
      const input = document.querySelector<HTMLInputElement>('.gm-commit-search-slot .oc-sdk-input');
      if (input) {
        input.focus();
        input.select?.();
      }
    };

    /** 当前视图刷新：与 F5 及状态栏刷新共用 */
    const refreshCurrentView = async (): Promise<void> => {
      if (getState().view === 'workspace') {
        await loadBranches();
        window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
      } else {
        // 先刷新引用清掉已删除的 logBranch，再拉提交；避免并发把失效分支传给 git log
        await loadBranches();
        await refreshCommits(service, getDir());
      }
      setState(s => { s.lastRefreshedAt = Date.now(); });
    };

    /** 按当前状态生成命令面板条目（每次打开时重建，禁用原因实时） */
    const buildPaletteCommands = (): CommandPaletteItem[] => {
      const state = getState();
      const current = state.branches.find(b => b.isCurrent) ?? null;
      const hasRemote = state.branches.some(b => b.isRemote);
      const hasLocalBranch = state.branches.some(b => !b.isRemote);
      const operationBusy = Boolean(statusBusy || state.fetching || isOperationActive());
      const busyReason = operationBusy ? t('op.inProgressBusy') : null;
      const clickStatusAction = (action: string): void => {
        statusBar.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)?.click();
      };
      const switchableBranches = state.branches.filter(b => !b.isRemote && !b.isCurrent);
      /** 二级面板：选择要切换到的本地分支（复用命令面板的搜索与键盘导航） */
      const openBranchSwitcher = (): void => {
        if (switchableBranches.length === 0) return;
        const items: CommandPaletteItem[] = switchableBranches.map((b) => ({
          id: `switch-branch:${b.name}`,
          category: 'repository',
          label: b.name,
          keywords: ['switch', 'checkout', 'branch', '切换', '检出', '分支'],
          run: () => {
            performBranchCheckout(b, service, getDir());
            collapseBranchDrawerIfNarrow();
          },
        }));
        showCommandPalette({ items });
      };
      return [
        {
          id: 'view-workspace',
          category: 'navigate',
          label: t('workspace.localChanges'),
          keywords: ['local changes', 'workspace', 'diff', '本地更改', '工作区'],
          run: () => {
            setView('workspace');
            collapseBranchDrawerIfNarrow();
          },
        },
        {
          id: 'view-history',
          category: 'navigate',
          label: t('workspace.allCommits'),
          keywords: ['all commits', 'history', 'log', '所有提交', '历史'],
          run: () => {
            setView('history');
            collapseBranchDrawerIfNarrow();
          },
        },
        {
          id: 'focus-search',
          category: 'navigate',
          label: t('shortcuts.search'),
          keywords: ['focus', 'filter', 'find', 'search', '搜索', '筛选'],
          shortcut: 'Ctrl/Cmd + F',
          run: focusCurrentSearch,
        },
        {
          id: 'goto',
          category: 'navigate',
          label: t('shortcuts.goto'),
          keywords: ['jump', 'go to', 'reference', 'commit', 'branch', '跳转'],
          shortcut: 'Ctrl/Cmd + L',
          run: () => {
            document.querySelector<HTMLButtonElement>('[data-action="btn-goto"]')?.click();
          },
        },
        {
          id: 'refresh',
          category: 'repository',
          label: t('sidebar.refresh'),
          keywords: ['reload', 'refresh', '刷新'],
          shortcut: 'F5 / Ctrl/Cmd + R',
          run: refreshCurrentView,
        },
        {
          id: 'stash-create',
          category: 'repository',
          label: t('stash.create'),
          keywords: ['stash', 'shelve', '贮藏', '暂存'],
          disabledReason: busyReason,
          run: () => {
            showStashDialog({
              service,
              directory: getDir(),
              onDone: async () => {
                window.dispatchEvent(new Event(STASHES_REFRESH_EVENT));
                await loadBranches();
                await refreshCommits(service, getDir());
                window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
              },
            });
          },
        },
        {
          id: 'fetch',
          category: 'repository',
          label: t('sidebar.fetch'),
          keywords: ['remote', 'sync', 'fetch', '获取', '远程'],
          disabledReason: state.fetching
            ? t('sidebar.fetchInProgress')
            : hasRemote ? null : t('sidebar.updateUnavailable'),
          run: openFetchDialog,
        },
        {
          id: 'pull',
          category: 'repository',
          label: t('branch.pull'),
          keywords: ['sync', 'merge', 'pull', '拉取'],
          disabledReason: busyReason,
          run: () => { clickStatusAction('status-pull'); },
        },
        {
          id: 'push',
          category: 'repository',
          label: t('branch.push'),
          keywords: ['publish', 'push', '推送'],
          disabledReason: busyReason,
          run: () => { clickStatusAction('status-push'); },
        },
        {
          id: 'new-branch',
          category: 'repository',
          label: t('sidebar.newBranch'),
          keywords: ['create', 'new', 'branch', '新建分支'],
          disabledReason: hasLocalBranch ? null : t('sidebar.newBranchUnavailable'),
          run: () => {
            document.querySelector<HTMLButtonElement>('[data-sidebar="newBranch"]')?.click();
          },
        },
        {
          id: 'switch-branch',
          category: 'repository',
          label: t('command.switchBranch'),
          keywords: ['switch', 'checkout', 'branch', '切换', '检出', '分支'],
          disabledReason: busyReason ?? (switchableBranches.length === 0 ? t('command.noOtherBranches') : null),
          run: openBranchSwitcher,
        },
        {
          id: 'open-commit-dialog',
          category: 'repository',
          label: t('workspace.commitTitle'),
          keywords: ['commit', 'dialog', 'message', '提交', '提交信息'],
          disabledReason: busyReason,
          run: () => {
            setView('workspace');
            collapseBranchDrawerIfNarrow();
            document.querySelector<HTMLButtonElement>('.gm-workspace-commit-open')?.click();
          },
        },
        {
          id: 'stage-all',
          category: 'repository',
          label: t('workspace.stageAll'),
          keywords: ['stage', 'add', 'all', '暂存', '全部'],
          disabledReason: busyReason,
          run: async () => {
            if (isOperationActive()) return;
            const endOperation = beginOperation(t('op.inProgress', { action: t('workspace.stageAll') }));
            try {
              await service.stageAll(getDir());
              window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
            } catch (e) {
              showOperationError(e, 'op.failed', '[palette]', 'stage_all_error');
            } finally {
              endOperation();
            }
          },
        },
        {
          id: 'unstage-all',
          category: 'repository',
          label: t('workspace.unstageAll'),
          keywords: ['unstage', 'reset', 'all', '取消暂存', '全部'],
          disabledReason: busyReason,
          run: async () => {
            if (isOperationActive()) return;
            const endOperation = beginOperation(t('op.inProgress', { action: t('workspace.unstageAll') }));
            try {
              await service.unstageAll(getDir());
              window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
            } catch (e) {
              showOperationError(e, 'op.failed', '[palette]', 'unstage_all_error');
            } finally {
              endOperation();
            }
          },
        },
        {
          id: 'stash-pop-latest',
          category: 'repository',
          label: t('command.popStash'),
          keywords: ['stash', 'pop', 'apply', '贮藏', '应用'],
          disabledReason: busyReason,
          run: async () => {
            if (isOperationActive()) return;
            const endOperation = beginOperation(t('op.inProgress', { action: t('stash.pop') }));
            try {
              const list = await service.listStashes(getDir());
              if (!Array.isArray(list) || list.length === 0) {
                void host.toast({ kind: 'info', message: t('stash.empty') }).catch(() => {});
                return;
              }
              await service.popStash(getDir(), 0);
              void host.toast({ kind: 'success', message: t('stash.popped') }).catch(() => {});
              window.dispatchEvent(new Event(STASHES_REFRESH_EVENT));
              window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
              await loadBranches();
              await refreshCommits(service, getDir());
            } catch (e) {
              const raw = e instanceof Error ? e.message : String(e);
              const fallbackKey = classifyGitError(raw) === 'op.conflict' ? 'stash.conflict' : 'stash.actionFailed';
              showOperationError(e, fallbackKey, '[palette]', 'stash_pop_error');
            } finally {
              endOperation();
            }
          },
        },
        {
          id: 'interactive-rebase',
          category: 'repository',
          label: t('commit.interactiveRebase'),
          keywords: ['rebase', 'interactive', 'squash', 'fixup', 'reword', '变基', '交互'],
          disabledReason: busyReason ?? (!state.selectedCommit ? t('commit.selectCommitFirst') : null),
          run: () => {
            const commit = state.selectedCommit;
            if (!commit) return;
            showInteractiveRebaseDialog({
              service,
              directory: getDir(),
              base: commit.parents[0] ?? null,
              onDone: async () => {
                await loadBranches();
                await refreshCommits(service, getDir());
                window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
              },
            });
          },
        },
        {
          id: 'merge-editor',
          category: 'repository',
          label: t('merge.open'),
          keywords: ['merge', 'conflict', 'three way', '合并', '冲突', '三方'],
          disabledReason: busyReason ?? (state.workspace.status && state.workspace.status.conflicted.length > 0
            ? null
            : t('merge.noConflicts')),
          run: () => {
            const conflictPath = getState().workspace.status?.conflicted?.[0];
            if (!conflictPath) return;
            showThreeWayMergeDialog({
              service,
              directory: getDir(),
              path: conflictPath,
              onResolved: async () => {
                await loadBranches();
                await refreshCommits(service, getDir());
                window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
              },
            });
          },
        },
        {
          id: 'copy-branch',
          category: 'repository',
          label: t('command.copyBranch'),
          keywords: ['copy', 'branch name', 'clipboard', '复制', '分支名'],
          disabledReason: current ? null : t('branch.selectBranch'),
          run: async () => {
            if (!current) return;
            try {
              await host.writeClipboard(current.name);
              void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
            } catch {
              void host.toast({ kind: 'error', message: t('commit.copyFailed') }).catch(() => {});
            }
          },
        },
        {
          id: 'toggle-branches',
          category: 'view',
          label: state.branchPanelHidden ? t('sidebar.showBranches') : t('sidebar.hideBranches'),
          keywords: ['branch panel', 'sidebar', 'toggle', '分支面板', '侧栏'],
          run: toggleBranchDrawer,
        },
        {
          id: 'toggle-ignore-untracked',
          category: 'view',
          label: state.ignoreUntrackedFiles
            ? t('workspace.showUntrackedFiles')
            : t('settings.ignoreUntrackedFiles'),
          keywords: ['untracked', 'ignore', 'hidden files', '未跟踪', '忽略'],
          run: () => {
            setState(s => { s.ignoreUntrackedFiles = !s.ignoreUntrackedFiles; });
          },
        },
        {
          id: 'toggle-console',
          category: 'view',
          label: t('command.toggleConsole'),
          keywords: ['console', 'output', 'log', '控制台', '输出'],
          run: () => { switchTab(activeBottomTab === 'console' ? 'git' : 'console'); },
        },
        {
          id: 'shortcuts',
          category: 'help',
          label: t('shortcuts.title'),
          keywords: ['keyboard', 'help', 'shortcuts', '快捷键', '帮助'],
          shortcut: '?',
          run: showShortcutsDialog,
        },
      ];
    };

    /** 打开命令面板：不叠在其他对话框/大窗口上，已有命令面板时复用焦点 */
    const openCommandPalette = (): void => {
      // 提交对话框等覆盖层常驻 DOM 并以 hidden 收起，必须只把可见覆盖层视为阻塞
      const blockingOverlay = Array.from(document.querySelectorAll<HTMLElement>(
        '.gm-dialog-overlay, .gm-filediff-overlay, .gm-compare-overlay, .gm-textview-overlay',
      )).find((element) => (
        !element.classList.contains('gm-command-overlay')
        && !element.hidden
        && element.getAttribute('aria-hidden') !== 'true'
      ));
      if (blockingOverlay) return;
      showCommandPalette({ items: buildPaletteCommands() });
    };

    statusBar.querySelector('[data-action="status-command-palette"]')?.addEventListener('click', openCommandPalette);

    /** 面板级快捷键 */
    const onDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target && (
        target.isContentEditable
        || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
      ));
      if (event.key === 'Escape') {
        collapseBranchDrawerIfNarrow({ restoreFocus: true });
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openCommandPalette();
        return;
      }
      if (mod && event.key.toLowerCase() === 'f') {
        // 对话框 / 大窗口等可见遮罩打开时，不把焦点抢到遮罩背后的搜索框
        const blockingOverlay = Array.from(document.querySelectorAll<HTMLElement>(
          '.gm-dialog-overlay, .gm-filediff-overlay, .gm-compare-overlay, .gm-textview-overlay',
        )).find((element) => (
          !element.classList.contains('gm-command-overlay')
          && !element.hidden
          && element.getAttribute('aria-hidden') !== 'true'
        ));
        if (blockingOverlay) return;
        event.preventDefault();
        focusCurrentSearch();
        return;
      }
      if (event.key === 'F5' || (mod && event.key.toLowerCase() === 'r')) {
        event.preventDefault();
        void refreshCurrentView();
        return;
      }
      if (mod && event.key.toLowerCase() === 'l') {
        const gotoBtn = document.querySelector<HTMLButtonElement>('[data-action="btn-goto"]');
        if (gotoBtn) {
          event.preventDefault();
          gotoBtn.click();
        }
        return;
      }
      if (event.altKey && !mod && !typing && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent(NAV_DIFF_FILE_EVENT, {
          detail: { delta: event.key === 'ArrowDown' ? 1 : -1 },
        }));
        return;
      }
      if (!typing && !mod && !event.altKey && event.key === 'F7') {
        // F7 / Shift+F7：文件内下一处/上一处更改（对齐 IntelliJ IDEA / VS Code 差异查看器）
        const request = new CustomEvent(NAV_DIFF_CHANGE_EVENT, {
          detail: { delta: event.shiftKey ? -1 : 1 },
          cancelable: true,
        });
        window.dispatchEvent(request);
        if (request.defaultPrevented) event.preventDefault();
        return;
      }
      if (!typing && !mod && !event.altKey && event.key === '?') {
        event.preventDefault();
        showShortcutsDialog();
        return;
      }
      if (!typing && !mod && !event.altKey && event.key.toLowerCase() === 'c') {
        // 本地更改视图：c 打开提交对话框（提交表单内仍用 Ctrl/Cmd+Enter 提交）
        const blockingOverlay = Array.from(document.querySelectorAll<HTMLElement>(
          '.gm-dialog-overlay, .gm-filediff-overlay, .gm-compare-overlay, .gm-textview-overlay',
        )).find((element) => (
          !element.classList.contains('gm-command-overlay')
          && !element.hidden
          && element.getAttribute('aria-hidden') !== 'true'
        ));
        if (getState().view !== 'workspace' || blockingOverlay) return;
        const openButton = document.querySelector<HTMLButtonElement>('.gm-workspace-commit-open');
        if (openButton && !openButton.disabled) {
          event.preventDefault();
          openButton.click();
        }
      }
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    disposables.push({ dispose: () => document.removeEventListener('keydown', onDocumentKeyDown) });
  } finally {
    rendering = false;
  }
}

/** 进度条控制器 */
interface ProgressBar {
  /** 开始显示进度（引用计数：嵌套调用只在最外层结束后隐藏） */
  start: () => void;
  /** 结束一次进度 */
  done: () => void;
}

/**
 * 创建顶部细进度条控制器
 * 显示时高度展开为 2px 并播放往复动画；引用计数归零后收起
 * @param element 进度条容器（需包含 [data-progress-inner] 内部条）
 * @returns 控制器
 */
function createProgressBar(element: HTMLElement): ProgressBar {
  const inner = element.querySelector('[data-progress-inner]') as HTMLElement | null;
  let pending = 0;
  let animation: Animation | null = null;

  const start = (): void => {
    pending += 1;
    if (pending > 1) return;
    element.style.height = '2px';
    if (inner) {
      inner.style.opacity = '1';
      const reduceMotion = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduceMotion && typeof inner.animate === 'function') {
        // 左右往复的流动效果：从左侧滑到右侧再返回（减少动效时保持静态细条）
        animation = inner.animate(
          [
            { transform: 'translateX(-100%)' },
            { transform: 'translateX(340%)' },
          ],
          { duration: 1100, iterations: Infinity, easing: 'ease-in-out' },
        );
      }
    }
  };

  const done = (): void => {
    if (pending === 0) return;
    pending -= 1;
    if (pending > 0) return;
    animation?.cancel();
    animation = null;
    if (inner) inner.style.opacity = '0';
    element.style.height = '0';
  };

  return { start, done };
}

/**
 * 侧边栏收藏切换：作用于所有选中项（对齐 IDEA ToggleFavoriteAction）
 * 多选时先判断是否已全部收藏：全部已收藏则全部取消，否则全部收藏
 */
async function runSidebarFavorite(): Promise<void> {
  const state = getState();
  // 选中项来源：多选集合优先，其次单选分支
  const names = state.selectedBranches.size > 0
    ? [...state.selectedBranches]
    : (state.selectedBranch ? [state.selectedBranch.name] : []);
  if (names.length === 0) {
    console.error(JSON.stringify({ prefix: '[sidebar]', event: 'favorite_no_branch' }));
    void host.toast({ kind: 'error', message: t('branch.selectBranch') }).catch(() => {});
    return;
  }

  const next = new Set(state.favorites);
  // 全部已收藏 → 统一取消；否则统一收藏（与 IDEA 的批量切换语义一致）
  const allFavorited = names.every(n => next.has(n));
  for (const name of names) {
    if (allFavorited) next.delete(name);
    else next.add(name);
  }

  console.debug(JSON.stringify({
    prefix: '[sidebar]',
    event: 'favorite_toggle',
    branches: names,
    favorited: !allFavorited,
  }));
  const previous = state.favorites;
  setState(s => { s.favorites = next; });
  try {
    await saveFavoritesToStorage(host, getDir(), [...next]);
  } catch (e) {
    // 保存失败需回滚本地状态，否则界面显示已收藏但实际未落盘
    setState(s => { s.favorites = previous; });
    showOperationError(e, 'branch.favoriteSaveFailed', '[sidebar]', 'save_favorites_error');
  }
}

/** 侧边栏 Fetch：只获取远程引用并刷新分支列表，不重载提交历史 */

/** 顶部进度条控制器（界面初始化时赋值，未初始化时为空操作） */
let progress: ProgressBar = { start: () => {}, done: () => {} };

/**
 * 按 git 错误内容归类失败原因（导出以便单元测试覆盖分类规则）
 * @param message 原始错误信息
 * @returns 用于提示的文案键
 */
export function classifyFetchError(message: string): string {
  const text = message.toLowerCase();
  // 认证失败：凭据缺失或被拒绝
  if (
    text.includes('authentication failed')
    || text.includes('could not read username')
    || text.includes('permission denied')
    || text.includes('access denied')
    || text.includes('host key verification failed')
    || text.includes('401')
    || text.includes('403')
  ) {
    return 'sidebar.fetchAuthFailed';
  }
  // 网络不可达 / DNS / 连接被拒 / SSH 连接被关闭或无法访问远程仓库
  if (
    text.includes('could not resolve host')
    || text.includes('connection refused')
    || text.includes('connection timed out')
    || text.includes('connection closed')
    || text.includes('connection reset')
    || text.includes('could not read from remote repository')
    || text.includes('kex_exchange_identification')
    || text.includes('ssh: connect')
    || text.includes('network is unreachable')
    || text.includes('failed to connect')
    || text.includes('remote end hung up')
  ) {
    return 'sidebar.fetchUnreachable';
  }
  // 远程不存在 / 地址无效
  if (
    text.includes('does not appear to be a git repository')
    || text.includes('no such remote')
    || text.includes('repository not found')
    || text.includes('repository does not exist')
    || text.includes('returned error: 404')
  ) {
    return 'sidebar.fetchNoRemote';
  }
  // 其余归为通用失败
  return 'sidebar.fetchFailed';
}

async function runSidebarFetch(options: { background?: boolean } = {}): Promise<void> {
  const background = options.background === true;
  // 防重入：进行中再次点击直接忽略
  if (getState().fetching) {
    console.debug(JSON.stringify({ prefix: '[sidebar]', event: 'fetch_skipped_running' }));
    return;
  }
  if (isOperationActive()) {
    if (!background) {
      void host.toast({ kind: 'info', message: t('op.inProgressBusy') }).catch(() => {});
    }
    return;
  }
  setState(s => { s.fetching = true; });
  const endFetchOperation = beginOperation(t('op.inProgress', { action: t('sidebar.fetch') }));
  const startedAt = Date.now();
  console.debug(JSON.stringify({ prefix: '[sidebar]', event: 'fetch_start' }));

  try {
    await service.fetch(getDir());
    await loadBranches();
    setState(s => { s.lastFetchAt = Date.now(); });

    // 统计 fetch 后存在待拉取提交的分支数量，用于成功提示
    const unpulledBranches = getState().branches
      .filter(b => b.hasUnpulled && (b.unpulledCount ?? 0) > 0)
      .map(b => b.name);
    console.debug(JSON.stringify({
      prefix: '[sidebar]',
      event: 'fetch_done',
      elapsedMs: Date.now() - startedAt,
      unpulledCount: unpulledBranches.length,
      background,
    }));

    // 成功提示：区分「有新提交待拉取」与「已是最新」；后台静默 fetch 不打扰用户
    if (!background) {
      void host.toast({
        kind: 'success',
        message: unpulledBranches.length > 0
          ? t('sidebar.fetchSuccessUpdates', { count: unpulledBranches.length })
          : t('sidebar.fetchSuccessNoUpdates'),
      }).catch((toastErr) => {
        console.error(JSON.stringify({ prefix: '[sidebar]', event: 'fetch_toast_error', error: String(toastErr) }));
      });
    } else if (unpulledBranches.length > 0) {
      window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const reasonKey = classifyFetchError(message);
    console.error(JSON.stringify({
      prefix: '[sidebar]',
      event: 'fetch_error',
      elapsedMs: Date.now() - startedAt,
      reasonKey,
      error: message,
    }));
    // 只展示归类后的友好文案；原始错误放入复制内容，避免把整段 git/SSH 输出直接甩给用户
    if (!background) {
      void host.toast({
        kind: 'error',
        message: t(reasonKey),
        copy: { text: message },
        dismiss: true,
      }).catch((toastErr) => {
        console.error(JSON.stringify({ prefix: '[sidebar]', event: 'fetch_toast_error', error: String(toastErr) }));
      });
    }
  } finally {
    endFetchOperation();
    setState(s => { s.fetching = false; });
  }
}

/**
 * 在提交日志中定位所选分支：把提交列表切到该分支并选中其最新提交
 * 对齐 IDEA Navigate Log To Selected Branch
 */
async function runSidebarLocateBranch(): Promise<void> {
  const state = getState();
  const selected = state.selectedBranch
    ?? (state.selectedBranches.size === 1
      ? state.branches.find(b => b.name === [...state.selectedBranches][0]) ?? null
      : null);
  if (!selected) {
    console.debug(JSON.stringify({ prefix: '[sidebar]', event: 'locate_no_branch' }));
    return;
  }

  // 该分支最新提交即分支头；分支数据带有 commit 字段时直接用它
  const headHash = selected.commit
    ?? (await service.getLog(getDir(), selected.name)).at(0)?.hash;
  if (!headHash) {
    console.debug(JSON.stringify({ prefix: '[sidebar]', event: 'locate_no_commit', branchName: selected.name }));
    return;
  }

  // 只在当前列表中定位并选中该提交，不改变过滤条件（对齐 IDEA jumpToBranch）
  // 分支数据里的 commit 是短哈希，列表中为完整哈希：用前缀匹配兼容两种形式
  const found = getState().allCommits.find(
    c => c.hash === headHash || c.shortHash === headHash || c.hash.startsWith(headHash),
  );
  console.debug(JSON.stringify({
    prefix: '[sidebar]',
    event: 'locate_branch',
    branchName: selected.name,
    headHash,
    visible: Boolean(found),
  }));

  if (!found) {
    // 当前过滤条件下该提交不在列表中：保持列表不变，仅提示
    void host.toast({ kind: 'info', message: t('sidebar.locateNotInView', { branch: selected.name }) })
      .catch((toastErr) => {
        console.error(JSON.stringify({ prefix: '[sidebar]', event: 'locate_toast_error', error: String(toastErr) }));
      });
    return;
  }

  setState(s => {
    s.selectedCommit = found;
    s.selectedCommits = new Set([found.hash]);
  });
  await loadCommitDetail(found.hash);
}

async function loadCommitsForBranch(branchName: string): Promise<void> {
  console.debug(JSON.stringify({ prefix: '[main]', event: 'load_branch_start', branchName }));
  const seq = ++commitListSeq;
  setState(s => {
    s.logBranch = branchName;
    s.selectedCommits = new Set<string>(); // 切换分支过滤时清空多选
  });
  console.debug(JSON.stringify({ prefix: '[main]', event: 'log_branch_set', branchName }));
  try {
    const page = await fetchCommitPageWithRecovery(service, getDir(), {
      branch: branchName,
      paths: getState().filterPaths.length ? getState().filterPaths : undefined,
    });
    // 期间又切了分支/清除了过滤/刷新：丢弃过期响应，避免旧列表覆盖新状态
    if (seq !== commitListSeq) return;
    console.debug(JSON.stringify({ prefix: '[main]', event: 'get_log_done', count: page.commits.length }));
    setState(s => {
      s.allCommits = page.commits;
      s.filteredCommits = page.commits;
      s.commitsHasMore = page.hasMore;
      s.commitsError = false;
    });
    filterCommits();
    console.debug(JSON.stringify({ prefix: '[main]', event: 'commits_set', count: page.commits.length }));
  } catch (e) {
    if (seq !== commitListSeq) return;
    // 切换分支失败：清掉旧分支列表并展示错误态，避免旧提交挂在当前分支选择下
    setState(s => {
      s.allCommits = [];
      s.filteredCommits = [];
      s.commitsHasMore = false;
      s.commitsError = true;
    });
    showOperationError(e, 'commit.loadListFailed', '[main]', 'load_branch_error');
  }
}

/**
 * 清除分支过滤：点击分支面板空白区域时触发（对齐 IntelliJ IDEA 取消选中行为）
 * 流程：
 * 1. 防抖：进行中重复触发直接跳过并打 skipped 日志
 * 2. 清空 selectedBranch/logBranch 与多选（与 loadCommitsForBranch 设过滤时的清理对称）
 * 3. 不带分支参数拉取全部提交
 * 4. 调 filterCommits 重应用搜索/作者/日期/路径过滤与排序，保留用户其他过滤条件
 * 5. selectedCommit/commitDetail 不动：选中提交仍在新列表中
 * @returns Promise
 */
async function clearBranchFilter(): Promise<void> {
  if (clearingBranchFilter) {
    console.debug(JSON.stringify({ prefix: '[main]', event: 'clear_branch_filter_skipped' }));
    return;
  }
  clearingBranchFilter = true;
  const seq = ++commitListSeq;
  try {
    setState(s => {
      s.selectedBranch = null;
      s.logBranch = null;
      s.selectedCommits = new Set<string>(); // 与设置分支过滤时的多选清理对称
    });
    // 分支已清空（第 2 参 undefined），但保留用户已设置的路径过滤
    const page = await fetchCommitPageWithRecovery(service, getDir(), {
      paths: getState().filterPaths.length ? getState().filterPaths : undefined,
    });
    // 期间重新选了分支或触发了刷新：丢弃过期响应
    if (seq !== commitListSeq) return;
    setState(s => {
      s.allCommits = page.commits;
      s.filteredCommits = page.commits;
      s.commitsHasMore = page.hasMore;
      s.commitsError = false;
    });
    // 重应用活动过滤与排序，清除分支过滤不丢失用户的搜索/作者/日期/路径条件
    filterCommits();
    console.debug(JSON.stringify({ prefix: '[main]', event: 'branch_filter_cleared', count: page.commits.length }));
  } catch (e) {
    if (seq !== commitListSeq) return;
    setState(s => {
      s.allCommits = [];
      s.filteredCommits = [];
      s.commitsHasMore = false;
      s.commitsError = true;
    });
    showOperationError(e, 'commit.loadListFailed', '[main]', 'clear_branch_filter_error');
  } finally {
    clearingBranchFilter = false;
  }
}

async function loadCommitDetail(hash: string): Promise<void> {
  const seq = ++commitDetailSeq;
  try {
    const directory = getDir();
    const ignoreWhitespace = getState().diffIgnoreWhitespace;
    const detail = ignoreWhitespace
      ? await service.getCommitDetail(directory, hash, true)
      : await service.getCommitDetail(directory, hash);
    // core 的 git-commit-detail 已带回 diffs，复用同一响应，不再重复计算一次提交差异
    const diffs = detail?.diffs ?? [];
    // 快速连点不同提交：旧请求的响应晚到时丢弃，避免覆盖新选中提交的详情
    if (seq !== commitDetailSeq) return;
    setState(s => {
      s.commitDetail = detail;
      s.diffs = diffs;
      // 选择/刷新提交详情时清除「与本地比较」来源标识
      s.diffsSource = null;
    });
  } catch (e) {
    if (seq !== commitDetailSeq) return;
    showOperationError(e, 'commit.loadDetailFailed', '[main]', 'load_commit_detail_error');
  }
}

async function loadBranches(): Promise<void> {
  const dir = getDir();
  try {
    const branches = await service.getBranches(dir);
    let tags: Array<{ name: string; commit: string }> | null = null;
    if (typeof service.getTags === 'function') {
      tags = await service.getTags(dir).catch(() => null);
    }
    applyRefSnapshot(branches, tags);
    // 全部分支同步状态与最近 fetch 时间（旧版 service/测试替身没有该接口时静默跳过）
    if (typeof service.getBranchSyncStatuses === 'function') {
      void service.getBranchSyncStatuses(dir).then((sync) => {
        if (getDir() !== dir) return;
        const current = getState();
        const byName = new Map(sync.branches.map(item => [item.name, item]));
        const nextBranches = current.branches.map(branch => {
          const status = byName.get(branch.name);
          if (!status || branch.isRemote) return branch;
          const hasUnpushed = status.ahead > 0;
          const hasUnpulled = status.behind > 0;
          if (
            branch.hasUnpushed === hasUnpushed
            && (branch.unpushedCount ?? 0) === status.ahead
            && branch.hasUnpulled === hasUnpulled
            && (branch.unpulledCount ?? 0) === status.behind
          ) {
            return branch;
          }
          return {
            ...branch,
            hasUnpushed,
            unpushedCount: status.ahead,
            hasUnpulled,
            unpulledCount: status.behind,
          };
        });
        const branchesChanged = !areBranchListsEqual(current.branches, nextBranches);
        const fetchAtChanged = current.lastFetchAt !== sync.lastFetchAt;
        if (!branchesChanged && !fetchAtChanged) return;
        setState(s => {
          if (fetchAtChanged) s.lastFetchAt = sync.lastFetchAt;
          if (branchesChanged) s.branches = nextBranches;
        });
      }).catch(() => {});
    }
  } catch (e) {
    setState(s => { s.branchesError = true; });
    showOperationError(e, 'branch.loadFailed', '[main]', 'load_branches_error');
  }
}

/**
 * 切换「只显示我的分支」筛选
 * 首次开启时向服务端查询我的分支集合（独有提交全部由当前作者创作的分支），
 * 之后复用缓存；关闭筛选只改标志位，不清缓存
 */
async function toggleMyBranches(): Promise<void> {
  const next = !getState().showOnlyMyBranches;
  console.debug(JSON.stringify({ prefix: '[sidebar]', event: 'toggle_my_branches', enabled: next }));

  if (!next) {
    setState(s => { s.showOnlyMyBranches = false; });
    return;
  }

  const currentDir = getDir();
  // 同一项目已查询过「我的分支」：直接复用缓存，避免每次开启重复扫描提交图
  if (myBranchesLoadedFor === currentDir) {
    setState(s => { s.showOnlyMyBranches = true; });
    return;
  }
  // 开启：先标记开启（空集合会短暂把所有分支过滤掉），再异步填充
  setState(s => { s.showOnlyMyBranches = true; });
  try {
    const mine = await service.getMyBranches(currentDir);
    myBranchesLoadedFor = currentDir;
    console.debug(JSON.stringify({ prefix: '[sidebar]', event: 'my_branches_loaded', count: mine.length, names: mine }));
    setState(s => {
      s.myBranches = new Set(mine);
      // 查询期间用户可能已再次点击关闭，此时不回填标志位
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ prefix: '[sidebar]', event: 'my_branches_error', error: message }));
    setState(s => { s.showOnlyMyBranches = false; });
    void host.toast({
      kind: 'error',
      ...formatOperationError(message, 'sidebar.myBranchesFailed'),
      dismiss: true,
    }).catch((toastErr) => {
      console.error(JSON.stringify({ prefix: '[sidebar]', event: 'my_branches_toast_error', error: String(toastErr) }));
    });
  }
}

async function loadFavorites(): Promise<void> {
  const dir = getDir();
  try {
    const favorites = await loadFavoritesFromStorage(host, dir, () => service.getLegacyFavorites(dir));
    setState(s => { s.favorites = new Set(favorites); });
  } catch (e) {
    console.error("[git-manager] 加载收藏失败:", e);
  }
}

/** 仓库探测结果：可用 / 不是仓库 / 本地服务未批准 / 探测请求失败 */
type RepoProbe = 'repo' | 'not-repo' | 'service-unavailable' | 'error';

/**
 * 判断错误是否来自「本地服务不可用」
 * 未批准服务时宿主返回 NO_SERVICE，如果当成「不是 Git 仓库」会误导用户
 */
function isServiceUnavailable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'NO_SERVICE' || code === 'DISABLED' || code === 'SERVICE_FAILED') return true;
  const text = error instanceof Error ? error.message : String(error);
  return text.includes('local service');
}

async function probeGitRepository(): Promise<RepoProbe> {
  try {
    return await service.isGitRepository(getDir()) ? 'repo' : 'not-repo';
  } catch (e) {
    // 服务不可用与请求失败都不能当成「不是 Git 仓库」：前者提示授权，后者给出重试入口
    return isServiceUnavailable(e) ? 'service-unavailable' : 'error';
  }
}

/**
 * 用空态替换面板内容
 * @param titleKey 标题文案键
 * @param bodyKey 正文文案键
 * @param action 可选操作（例如「切换项目」）
 */
function renderEmptyState(
  titleKey: string,
  bodyKey: string,
  action?: { label: string; onClick: () => void },
): void {
  clearAll();
  const empty = mountEmpty(root, {
    title: t(titleKey),
    body: t(bodyKey),
    ...(action ? { action } : {}),
  });
  disposables.push(empty);
}

/**
 * 首屏可见性兜底：面板在首个 ready 到达前隐藏，避免以默认配色先闪一下；
 * 若宿主静默（1.5s 内无 ready），强制显示以保证面板可用。
 */
const FIRST_PAINT_FALLBACK_MS = 800;
let firstPaintDone = false;
let firstPaintTimer: ReturnType<typeof setTimeout> | null = null;

/** 标记首屏已就绪：显示根节点并取消兜底计时器（幂等） */
function revealPanel(): void {
  if (firstPaintDone) return;
  firstPaintDone = true;
  if (firstPaintTimer !== null) {
    clearTimeout(firstPaintTimer);
    firstPaintTimer = null;
  }
  // 单测环境在模块销毁后可能仍有兜底定时器回调，避免访问已不存在的 document
  if (typeof document === 'undefined') return;
  document.documentElement.style.visibility = 'visible';
}

async function init(): Promise<void> {
  if (!root) return;
  if (!operationSubscribed) {
    operationSubscribed = true;
    subscribeOperation(({ busy, label }) => {
      if (operationStatusEl) operationStatusEl.textContent = label ?? '';
      if (busy && !operationProgressShown) {
        operationProgressShown = true;
        progress.start();
      } else if (!busy && operationProgressShown) {
        operationProgressShown = false;
        progress.done();
      }
    });
  }
  // 状态类显示偏好变化后自动落盘（布局尺寸/页签在交互处单独安排保存）
  subscribeState(() => {
    if (!preferencesHydrated || !directory) return;
    const signature = persistableStateSignature();
    if (signature === preferenceStateSignature) return;
    preferenceStateSignature = signature;
    schedulePersistPreferences();
  });
  window.addEventListener('pagehide', flushPersistPreferences);
  // 先画加载提示：宿主 ready 与首个 git 往返期间用户能看到明确进度
  renderBootScreen();
  // 首屏隐藏，等首个 ready 注入主题后再显示；兜底计时器防宿主静默
  document.documentElement.style.visibility = 'hidden';
  firstPaintTimer = setTimeout(revealPanel, FIRST_PAINT_FALLBACK_MS);

  // 语言与主题跟随宿主 ready 上下文；每次 ready 都重绘主题，
  // 覆盖宿主主题切换后重推 ready 的场景（SDK 未文档化，需实测）
  host.onReady((context) => {
    setLocale(context.locale);
    applyHostReady(context, document.documentElement);
    refreshBootText();
    revealPanel();
  });
  host.onDirectory((dir) => {
    console.debug(JSON.stringify({
      prefix: '[main]',
      event: 'on_directory',
      dir,
      prevDir: directory,
      prevSession: sessionDirectory,
      same: dir === sessionDirectory,
      overridden: activeOverrideName !== null,
    }));

    if (!dir) {
      sessionDirectory = null;
      directory = null;
      activeOverrideName = null;
      lastProbe = null;
      forceWorkspaceView = false;
      return;
    }

    // 同一会话目录的重复推送不重建；若当前跟随会话，同步为宿主最新字符串
    if (sessionDirectory && sameDirectory(dir, sessionDirectory)) {
      sessionDirectory = dir;
      if (!activeOverrideName || !directory || sameDirectory(directory, sessionDirectory)) {
        directory = dir;
      }
      console.debug(JSON.stringify({ prefix: '[main]', event: 'on_directory_same_skip', dir }));
      return;
    }

    // 新会话目录：清除手动覆盖，回到跟随会话；目录切换后整体重建
    sessionDirectory = dir;
    directory = dir;
    activeOverrideName = null;
    lastProbe = null;
    forceWorkspaceView = false;
    loadData({ reset: true });
  });
}

/**
 * 加载面板数据
 * @param options reset=true 为目录切换场景：清空全部状态、校验仓库并整体重建布局（render）；
 *               默认 false 为刷新场景（刷新/签出/合并/拉取）：只替换数据并由订阅组件局部渲染，
 *               保留用户的过滤条件与选中项，不调用 render() 以免整个三栏布局被销毁重建产生闪烁
 * @returns Promise
 */
async function loadData(options: { reset?: boolean } = {}): Promise<void> {
  if (!directory) return;
  if (loadingData) {
    // 加载期间又收到目录切换：记下来，当前加载结束后补一次 reset，避免切换被丢弃
    if (options.reset === true) pendingReset = true;
    console.debug(JSON.stringify({ prefix: '[main]', event: 'load_data_skipped' }));
    return;
  }
  loadingData = true;
  try {
    const reset = options.reset === true;
    const mode = reset ? 'reset' : 'refresh';
    console.debug(JSON.stringify({ prefix: '[main]', event: 'load_data_start', directory, mode }));

    if (reset) {
      // 首屏渲染前恢复跨会话布局与显示偏好；存储失败时使用默认值
      await ensurePreferencesHydrated();
      // 切换项目后旧仓库在途的提交/详情请求全部失效
      commitListSeq += 1;
      commitDetailSeq += 1;
      // 切换项目时重置旧状态，避免上一个仓库的提交/过滤条件残留
      myBranchesLoadedFor = null;
      setState(s => {
        s.branches = [];
        s.tags = [];
        s.lastRefreshedAt = null;
        s.branchesError = false;
        s.allCommits = [];
        s.filteredCommits = [];
        s.commitsHasMore = false;
        s.commitsError = false;
        s.historySearchActive = false;
        s.historySearchCount = null;
        s.logBranch = null;
        s.selectedBranch = null;
        s.selectedCommit = null;
        s.selectedCommits = new Set<string>();
        s.commitDetail = null;
        s.diffs = [];
        s.branchFilter = '';
        s.commitSearch = '';
        s.filterAuthor = '';
        s.filterDateFrom = '';
        s.filterDateTo = '';
        s.filterPaths = [];
        // 工作区切片随目录一起清空：否则旧仓库的 status/diff/表单会带到新仓库
        s.workspace = createInitialState().workspace;
        s.view = 'history';
      });
      // 目录切换后重新按新仓库是否有改动决定落地视图
      viewInitialized = false;

      updateBootStep('boot.readingRepo');
      const probeStarted = performance.now();
      const probe = await probeGitRepository();
      lastProbe = probe;
      console.debug(JSON.stringify({
        prefix: '[main]',
        event: 'load_probe_done',
        probe,
        ms: Math.round(performance.now() - probeStarted),
      }));
      if (probe === 'service-unavailable') {
        renderServiceUnavailableState();
        return;
      }
      if (probe === 'not-repo') {
        renderNotGitEmptyState();
        return;
      }
      if (probe === 'error') {
        renderProbeErrorEmptyState();
        return;
      }
    }
    // 刷新场景跳过 checkGitRepository：界面已存在，省一次往返

    // 引用与收藏并行加载；提交查询依赖引用快照（先清掉已删除的 logBranch），
    // 否则外部删除分支后刷新会把失效引用当 revision 传给 git log
    const dataStarted = performance.now();
    updateBootStep('boot.loadingCommits');
    const loadSeq = ++commitListSeq;
    const refsTask = loadBranches();
    const favoritesTask = loadFavorites();
    const commitTask = refsTask.then(() => {
      const branch = getState().logBranch || undefined;
      // reset 分支已在上方清空 filterPaths，此处取值发生在清空之后（刷新场景保留路径过滤）
      const paths = getState().filterPaths.length ? getState().filterPaths : undefined;
      return fetchCommitPageWithRecovery(service, getDir(), { branch, paths }).catch((e) => {
        if (loadSeq === commitListSeq) {
          showOperationError(e, 'commit.loadListFailed', '[main]', 'load_data_commits_error');
          // 加载失败必须进入显式错误态，避免提交列表以「暂无提交」空态误导用户
          setState(s => { s.commitsError = true; });
        }
        return null;
      });
    });
    const [, page] = await Promise.all([favoritesTask, commitTask]);

    // 加载期间用户选了分支（已发起新的提交列表请求）：丢弃本次刷新结果
    if (page && loadSeq === commitListSeq) {
      const commits = page.commits;
      console.debug(JSON.stringify({ prefix: '[main]', event: 'load_data_commits', count: commits.length }));
      setState(s => {
        s.allCommits = commits;
        s.filteredCommits = commits;
        s.commitsHasMore = page.hasMore;
        s.commitsError = false;
        // 清理悬空选择：新列表里已不存在的选中项一并移除，仍在的保留
        const hashes = new Set(commits.map(c => c.hash));
        if (s.selectedCommit && !hashes.has(s.selectedCommit.hash)) {
          s.selectedCommit = null;
          s.commitDetail = null;
          s.diffs = [];
        }
        if (s.selectedCommits.size > 0) {
          s.selectedCommits = new Set([...s.selectedCommits].filter(h => hashes.has(h)));
        }
      });
      // 重应用活动过滤与排序（reset 场景过滤条件已清空，等价于按当前排序模式输出）
      filterCommits();
      // 首次加载 / 切换仓库后若尚未选中任何提交，自动选中最新的 HEAD，避免右栏大片空态
      if (reset && !getState().selectedCommit) {
        const head = commits[0];
        if (head) {
          setState(s => {
            s.selectedCommit = head;
            s.selectedCommits = new Set([head.hash]);
          });
          void loadCommitDetail(head.hash);
        }
      }
    }
    console.debug(JSON.stringify({
      prefix: '[main]',
      event: 'load_data_timing',
      ms: Math.round(performance.now() - dataStarted),
    }));

    if (reset) {
      await render();
    }
    console.debug(JSON.stringify({ prefix: '[main]', event: 'load_data_done' }));
  } finally {
    loadingData = false;
    if (pendingReset) {
      pendingReset = false;
      console.debug(JSON.stringify({ prefix: '[main]', event: 'load_data_pending_reset' }));
      void loadData({ reset: true });
    }
  }
}

document.addEventListener("click", () => {
  hideContextMenu();
});

void init().catch((error) => {
  console.error(JSON.stringify({ prefix: '[main]', event: 'init_failed', error: String(error) }));
});

// 调试日志：页面加载新 bundle 即上报（日志文件中出现此条 = 页面已刷新为新版 JS）
void service.debugLog('panel-loaded', { ts: new Date().toISOString() });

// 导出内部加载函数供乱序响应与引用刷新单元测试直接驱动
export { loadBranches, loadCommitDetail, loadCommitsForBranch, clearBranchFilter, toggleMyBranches };
