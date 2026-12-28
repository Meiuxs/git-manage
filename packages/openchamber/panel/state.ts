/**
 * 面板状态管理
 * 集中管理所有 UI 状态
 */

/** 请求工作区视图立即刷新状态的窗口事件名 */
export const WORKSPACE_REFRESH_EVENT = 'git-manager:refresh-workspace';

/** 文件间快捷跳转事件：Alt+↑/↓ 请求当前差异视图切换到上/下一个文件 */
export const NAV_DIFF_FILE_EVENT = 'git-manager:nav-diff-file';

/** 文件内更改块跳转事件：F7 / Shift+F7 请求当前差异视图跳到下一处/上一处更改 */
export const NAV_DIFF_CHANGE_EVENT = 'git-manager:nav-diff-change';

/** 请求 worktree 分组重新加载列表的事件名 */
export const WORKTREES_REFRESH_EVENT = 'git-manager:refresh-worktrees';

/** 分支信息 */
export interface Branch {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  remote?: string;
  upstream?: string;
  /** 该本地分支被检出的 worktree 路径（未检出时为空） */
  worktreePath?: string;
  commit?: string;
  message?: string;
  hasUnpushed?: boolean;
  unpushedCount?: number;
  hasUnpulled?: boolean;
  unpulledCount?: number;
}

/** 提交信息 */
export interface CommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  authorName: string;
  authorEmail: string;
  /** 作者创作时间 */
  date: string;
  /** 提交时间（可能晚于创作时间） */
  commitDate?: string;
  parents: string[];
}

/** 差异行 */
export interface DiffLine {
  type: "add" | "delete" | "context";
  content: string;
  newLine?: number;
  oldLine?: number;
  /** 所属 git hunk 序号（0 起） */
  hunkIndex?: number;
}

/** 变更文件列表视图模式：auto 按文件集合大小/目录结构自动选择 */
export type DiffViewMode = 'auto' | 'tree' | 'flat';

/** 提交日志排序方式：date=按提交日期（git 默认顺序），topo=拓扑顺序（--topo-order） */
export type LogOrder = 'date' | 'topo';

/** 提交日志选项（图选项）：随每次 git log 请求下发，跨会话持久化 */
export interface LogDisplayOptions {
  /** 排序方式 */
  order: LogOrder;
  /** 仅显示第一父提交（--first-parent） */
  firstParent: boolean;
  /** 隐藏合并提交（--no-merges） */
  noMerges: boolean;
}

/** 右侧「变更文件」列表的数据来源标识（非 null 时表示不是所选提交自身的改动） */
export interface DiffsSource {
  /** local = 与本地（工作区）比较的结果 */
  kind: 'local';
  /** 参与比较的提交完整哈希 */
  hash: string;
}

/** 文件差异 */
export interface FileDiff {
  path: string;
  /** 可选：列表唯一标识（本地更改中同一路径可同时出现在未暂存/已暂存两侧） */
  id?: string;
  /** 可选：列表展示附加后缀（如标注所在侧），不改变路径本身 */
  listSuffix?: string;
  /** 重命名/复制前的路径（仅 renamed/copied 时由 core 返回） */
  oldPath?: string;
  /** 变更类型（core 从 patch 头部识别；旧数据可能为空） */
  status?: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'conflicted';
  additions: number;
  deletions: number;
  lines: DiffLine[];
  /** 二进制文件（无法逐行预览） */
  binary?: boolean;
  /** 内容过大，未返回逐行差异 */
  truncated?: boolean;
}

/** Git 状态文件 */
export interface GitStatusFile {
  path: string;
  /** 重命名/复制前的路径 */
  oldPath?: string;
  status: string;
  staged: boolean;
}

/** Git 状态结果（与 core StatusResult 保持一致） */
export interface GitStatusResult {
  currentBranch: string;
  changes: GitStatusFile[];
  hasChanges: boolean;
  hasStagedChanges: boolean;
  hasUnstagedChanges: boolean;
}

/** 工作区一侧：已暂存 / 未暂存 */
export type WorkspaceSection = 'staged' | 'unstaged';

/** 差异请求的 section：未跟踪文件单独取值 */
export type WorkspaceDiffSection = WorkspaceSection | 'untracked';

/** 进行中的操作类型（与 core OperationState 去掉 null 对齐） */
export type SequenceOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

/** 当前进行中的可续操作；无进行中操作为 null */
export type OperationState = SequenceOperation | null;

/** 进行中操作的进度（与 core OperationProgress 对齐） */
export interface OperationProgress {
  operation: SequenceOperation;
  /** 变基：当前处理到的提交序号（从 1 开始）；无法得知时为 null */
  step: number | null;
  /** 变基：本次变基的提交总数；无法得知时为 null */
  total: number | null;
  /** 变基：停在 edit 动作，需要修改后继续 */
  edit: boolean;
  /** cherry-pick / revert：序列剩余提交数（含当前停在的提交）；无法得知时为 null */
  remaining: number | null;
}

/** 冲突文件差异视图：含冲突标记的工作区文件 / 当前版本 / 传入版本 */
export type ConflictDiffSide = 'working' | 'ours' | 'theirs';

/** 冲突文件的差异（在 FileDiff 上附带视图、冲突类型与不可用原因） */
export interface ConflictDiff extends FileDiff {
  side: ConflictDiffSide;
  /** 冲突类型：双方修改 / 双方新增 / 当前版本删除 / 传入版本删除 */
  conflictType?: 'both-modified' | 'both-added' | 'deleted-by-us' | 'deleted-by-them';
  /** 无法呈现差异的原因：该版本中文件不存在，或文件已不在冲突状态 */
  unavailable?: 'side-missing' | 'not-conflicted';
}

/** 工作区文件条目（某侧） */
export interface WorkspaceFileEntry {
  path: string;
  /** 重命名/复制前的路径 */
  oldPath?: string;
  status: string;
  /** 已知时为该侧增删行数；未跟踪文件在首次加载差异前为空 */
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

/** 工作区状态快照 */
export interface WorkspaceStatus {
  currentBranch: string;
  /** 是否已有 HEAD（空仓库为 false，Amend 需禁用） */
  hasCommits: boolean;
  /** 当前进行中的合并/变基/cherry-pick/revert 操作（无则为 null） */
  operation?: OperationState;
  /** 进行中操作的进度（仅 operation 非 null 时由 service 附带） */
  operationProgress?: OperationProgress | null;
  /** 当前分支的 upstream，如 origin/main；没有则为 null */
  upstream: string | null;
  /** 已配置的远程名，用于无 upstream 时选择推送目标 */
  remotes: string[];
  ahead: number;
  behind: number;
  staged: WorkspaceFileEntry[];
  unstaged: WorkspaceFileEntry[];
  /** 冲突文件路径 */
  conflicted: string[];
}

/** 当前选中的工作区条目（路径 + 所在侧） */
export interface WorkspaceEntryRef {
  path: string;
  section: WorkspaceSection;
}

/** 工作区（本地更改）状态切片 */
export interface WorkspaceState {
  status: WorkspaceStatus | null;
  loading: boolean;
  /** 最近一次状态刷新是否失败（连续失败后由视图展示重试条） */
  refreshFailed: boolean;
  selected: WorkspaceEntryRef | null;
  diff: FileDiff | null;
  diffLoading: boolean;
  /** 选中文件差异加载失败（与「无差异」区分开） */
  diffError: boolean;
  form: { subject: string; body: string; amend: boolean };
  /** 暂存/丢弃/提交/推送进行中 */
  busy: boolean;
}

/** 面板状态 */
export interface PanelState {
  /** 当前主导航视图：本地更改 / 所有提交（历史） */
  view: 'history' | 'workspace';
  /** 工作区（本地更改）切片；与历史视图字段互不影响 */
  workspace: WorkspaceState;
  branches: Branch[];
  /** 标签列表（名称 + 指向的提交哈希），用于提交列表引用徽标与新建标签后刷新 */
  tags: Array<{ name: string; commit: string }>;
  /** 最近一次成功刷新仓库数据的时间戳（状态栏展示） */
  lastRefreshedAt: number | null;
  /** 最近一次成功 fetch 的时间戳（来自 .git/FETCH_HEAD mtime） */
  lastFetchAt: number | null;
  /** 差异视图是否忽略空白改动（git diff -w） */
  diffIgnoreWhitespace: boolean;
  /** 差异视图是否加载完整文件上下文（git diff -U 大值，按文件懒加载） */
  diffFullContext: boolean;
  /** 差异视图是否自动换行长行（跨内联预览 / 大窗口共享） */
  diffWrapLines: boolean;
  /** 变更文件列表视图：自动 / 树状 / 扁平（跨内联预览 / 大窗口共享） */
  diffViewMode: DiffViewMode;
  /** 本地更改视图忽略未跟踪文件（隐藏未跟踪条目，不影响 Git 实际状态） */
  ignoreUntrackedFiles: boolean;
  /** 最近一次分支列表加载是否失败（视图展示错误条与重试，不伪装成空树） */
  branchesError: boolean;
  allCommits: CommitInfo[];
  filteredCommits: CommitInfo[];
  /** 提交历史是否还有下一页（底部「加载更多」按钮的显示条件） */
  commitsHasMore: boolean;
  /** 最近一次提交列表加载是否失败（与「暂无提交」空态区分，视图展示错误条与重试） */
  commitsError: boolean;
  /** 全历史搜索模式：true 时 allCommits 为服务端按当前搜索/过滤条件查询的结果 */
  historySearchActive: boolean;
  /** 全历史搜索命中的提交总数（null 表示未知） */
  historySearchCount: number | null;
  selectedCommit: CommitInfo | null;
  /** 多选提交哈希集合（不可变替换） */
  selectedCommits: Set<string>;
  selectedBranch: Branch | null;
  /** 多选分支名集合（Cmd/Ctrl 点击累加，用于两分支比较；不可变替换） */
  selectedBranches: Set<string>;
  /** Fetch 进行中（用于禁用按钮与防重入） */
  fetching: boolean;
  /** 分支更新/拉取到当前分支进行中（用于禁用菜单与防重入） */
  updatingBranches: boolean;
  /** 是否只显示我的分支（分支独有提交全部由当前作者创作） */
  showOnlyMyBranches: boolean;
  /** 我的分支名集合（按需异步计算，未启用筛选时为空） */
  myBranches: Set<string>;
  commitDetail: CommitInfo | null;
  diffs: FileDiff[];
  gitStatus: GitStatusResult | null;
  branchFilter: string;
  commitSearch: string;
  logBranch: string | null;
  loading: boolean;
  favorites: Set<string>;
  filterAuthor: string;
  filterDateFrom: string;
  filterDateTo: string;
  /** 路径过滤（仓库相对路径，多选；对齐 IDEA Paths 过滤，空数组 = 不过滤 */
  filterPaths: string[];
  /** 分支面板是否被侧边栏"隐藏 Git 分支"按钮收起 */
  branchPanelHidden: boolean;
  /** 提交列表排序模式：default=原始日期降序 */
  sortMode: 'default' | 'date-asc' | 'author-asc' | 'message-asc';
  /** 显示设置（spec 3.3 Columns 最小集） */
  displaySettings: {
    showAuthor: boolean;
    showDate: boolean;
    showHash: boolean;
    /** 显示标签名（对齐 IDEA Tag Names） */
    showTagNames: boolean;
    /** 紧凑引用视图：每个提交只显示第一个引用（对齐 IDEA Compact References View） */
    compactReferences: boolean;
    /** 显示提交时间戳而非创作时间（对齐 IDEA Commit Timestamp） */
    preferCommitDate: boolean;
    /** 引用显示在提交消息左侧（对齐 IDEA References on the Left） */
    referencesOnLeft: boolean;
  };
  /** 搜索是否使用正则表达式模式 */
  searchRegex: boolean;
  /** 搜索是否大小写敏感 */
  searchCaseSensitive: boolean;
  /** 提交日志选项：排序方式 / 仅第一父 / 隐藏合并提交（服务端 git log 参数，跨会话持久化） */
  logOptions: LogDisplayOptions;
  /** 右侧「变更文件」列表的来源：null = 所选提交自身的改动；否则为比较结果的来源标识 */
  diffsSource: DiffsSource | null;
}

/** 创建初始状态 */
export function createInitialState(): PanelState {
  return {
    view: "history",
    workspace: {
      status: null,
      loading: false,
      refreshFailed: false,
      selected: null,
      diff: null,
      diffLoading: false,
      diffError: false,
      form: { subject: "", body: "", amend: false },
      busy: false,
    },
    branches: [],
    tags: [],
    lastRefreshedAt: null,
    lastFetchAt: null,
    diffIgnoreWhitespace: false,
    diffFullContext: false,
    diffWrapLines: true,
    diffViewMode: 'auto',
    ignoreUntrackedFiles: false,
    branchesError: false,
    allCommits: [],
    filteredCommits: [],
    commitsHasMore: false,
    commitsError: false,
    historySearchActive: false,
    historySearchCount: null,
    selectedCommit: null,
    selectedCommits: new Set<string>(),
    selectedBranch: null,
    selectedBranches: new Set<string>(),
    fetching: false,
    updatingBranches: false,
    showOnlyMyBranches: false,
    myBranches: new Set<string>(),
    commitDetail: null,
    diffs: [],
    gitStatus: null,
    branchFilter: "",
    commitSearch: "",
    logBranch: null,
    loading: false,
    favorites: new Set<string>(),
    filterAuthor: "",
    filterDateFrom: "",
    filterDateTo: "",
    filterPaths: [],
    branchPanelHidden: false,
    sortMode: "default",
    displaySettings: {
      showAuthor: true,
      showDate: true,
      showHash: true,
      showTagNames: true,
      compactReferences: false,
      preferCommitDate: false,
      referencesOnLeft: false,
    },
    searchRegex: false,
    searchCaseSensitive: false,
    logOptions: defaultLogOptions(),
    diffsSource: null,
  };
}

/** 默认提交日志选项：按提交日期、包含合并提交与全部父链（即此前的默认行为） */
export function defaultLogOptions(): LogDisplayOptions {
  return { order: 'date', firstParent: false, noMerges: false };
}

/** 状态变更回调 */
type StateChangeCallback = (state: PanelState) => void;

/** 状态管理器 */
class StateManager {
  private state: PanelState;
  private listeners: Set<StateChangeCallback> = new Set();

  constructor(initialState: PanelState) {
    this.state = initialState;
  }

  /** 获取当前状态 */
  getState(): PanelState {
    return this.state;
  }

  /** 更新状态 */
  setState(updater: (state: PanelState) => void): void {
    updater(this.state);
    this.notifyListeners();
  }

  /** 订阅状态变更 */
  subscribe(callback: StateChangeCallback): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  /** 通知监听器 */
  private notifyListeners(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

/** 导出单例状态管理器 */
export const stateManager = new StateManager(createInitialState());

/** 便捷获取状态 */
export const getState = () => stateManager.getState();

/** 便捷更新状态 */
export const setState = (updater: (state: PanelState) => void) => stateManager.setState(updater);

/** 便捷订阅状态 */
export const subscribeState = (callback: StateChangeCallback) => stateManager.subscribe(callback);

/** 指定字段快照 */
function pickFields<K extends keyof PanelState>(fields: readonly K[]): Pick<PanelState, K> {
  const state = getState();
  const snap = {} as Pick<PanelState, K>;
  for (const field of fields) {
    snap[field] = state[field];
  }
  return snap;
}

/**
 * 订阅指定字段的变化
 * 仅当被订阅字段发生引用/值变化时触发回调，用于组件局部渲染
 * @param fields - 要监听的字段名列表
 * @param callback - 字段变化时的回调，参数为发生变化的字段列表
 * @returns 取消订阅函数
 */
export function subscribeFields<K extends keyof PanelState>(
  fields: readonly K[],
  callback: (changedFields: K[]) => void
): () => void {
  let prev = pickFields(fields);
  return subscribeState((state) => {
    const changed: K[] = [];
    for (const field of fields) {
      if (prev[field] !== state[field]) {
        changed.push(field);
      }
    }
    if (changed.length === 0) return;
    prev = pickFields(fields);
    callback(changed);
  });
}
