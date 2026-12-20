/**
 * Git 命令执行结果
 */
export interface GitResult {
  /** 标准输出 */
  stdout: string;
  /** 错误输出 */
  stderr: string;
  /** 退出码 */
  exitCode: number;
}

/**
 * Git 错误
 */
export class GitError extends Error {
  constructor(
    message: string,
    public readonly result: GitResult
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/**
 * Git 命令选项
 */
export interface GitCommandOptions {
  /** 工作目录 */
  cwd: string;
  /** 超时时间（毫秒） */
  timeout?: number;
  /** 额外环境变量 */
  env?: Record<string, string>;
  /**
   * 原样返回 stdout（不做 trimEnd）
   *
   * 仅用于对空白敏感的输出版本：patch 文本缺少末尾换行/行尾空格会被 git apply
   * 判为损坏；普通命令保留默认的 trimEnd 行为。
   */
  rawOutput?: boolean;
  /**
   * 子进程 stdout/stderr 缓冲上限（字节，默认 10 MB）
   *
   * 仅用于输出可能超过默认上限的只读全量扫描（如大仓库提交图）；超限时
   * gitExec 会返回带明确提示的非零结果，不会静默当作空输出。
   */
  maxBuffer?: number;
}

/**
 * 分支信息
 */
export interface Branch {
  /** 分支名称 */
  name: string;
  /** 是否为当前分支 */
  isCurrent: boolean;
  /** 是否为远程分支 */
  isRemote: boolean;
  /** 远程名称 */
  remote?: string;
  /** 远程跟踪分支 */
  upstream?: string;
  /** 该本地分支被检出的 worktree 路径（未检出时为空） */
  worktreePath?: string;
  /** 最后提交哈希 */
  commit?: string;
  /** 最后提交信息 */
  message?: string;
  /** 是否有未推送的提交 */
  hasUnpushed?: boolean;
  /** 未推送的提交数量 */
  unpushedCount?: number;
  /** 是否有未拉取的远程提交 */
  hasUnpulled?: boolean;
  /** 未拉取的远程提交数量 */
  unpulledCount?: number;
}

/**
 * 文件状态
 */
export type FileStatus = 
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'conflicted';

/**
 * 文件变更
 */
export interface FileChange {
  /** 文件路径 */
  path: string;
  /** 原始路径（重命名时） */
  oldPath?: string;
  /** 文件状态 */
  status: FileStatus;
  /** 是否已暂存 */
  staged: boolean;
}

/**
 * 工作区状态
 */
export interface StatusResult {
  /** 当前分支 */
  currentBranch: string;
  /** 文件变更列表 */
  changes: FileChange[];
  /** 是否有未提交的更改 */
  hasChanges: boolean;
  /** 是否有未暂存的更改 */
  hasUnstagedChanges: boolean;
  /** 是否有已暂存的更改 */
  hasStagedChanges: boolean;
}

/**
 * 智能签出结果
 */
export interface SmartCheckoutResult {
  /** 恢复未提交改动后产生合并冲突的文件路径 */
  conflicts: string[];
  /** 是否暂存并恢复了已跟踪文件的未提交改动 */
  stashed: boolean;
  /** 存在冲突或恢复失败时保留在 stash 栈中的提交哈希 */
  stashRef?: string;
}

/**
 * 差异行
 */
export interface DiffLine {
  /** 行类型：添加、删除、上下文 */
  type: 'add' | 'delete' | 'context';
  /** 行内容 */
  content: string;
  /** 新文件行号 */
  newLine?: number;
  /** 旧文件行号 */
  oldLine?: number;
}

/**
 * 文件差异
 */
export interface FileDiff {
  /** 文件路径 */
  path: string;
  /** 重命名/复制前的路径（仅 renamed/copied 时有值） */
  oldPath?: string;
  /** 变更类型 */
  status?: FileStatus;
  /** 变更行数 */
  additions: number;
  /** 删除行数 */
  deletions: number;
  /** 差异内容 */
  lines: DiffLine[];
  /** 二进制文件（无法逐行预览） */
  binary?: boolean;
  /** 内容过大，未返回逐行差异 */
  truncated?: boolean;
}

/**
 * 提交信息
 */
export interface Commit {
  /** 提交哈希 */
  hash: string;
  /** 短哈希 */
  shortHash: string;
  /** 提交信息 */
  message: string;
  /** 作者姓名 */
  authorName: string;
  /** 作者邮箱 */
  authorEmail: string;
  /** 作者创作时间（%ai） */
  date: string;
  /** 提交时间（%ci），可能晚于创作时间（rebase、cherry-pick 后） */
  commitDate?: string;
  /** 父提交哈希 */
  parents: string[];
}

/**
 * 提交详情
 */
export interface CommitDetail extends Commit {
  /** 提交差异 */
  diffs: FileDiff[];
}

/**
 * Blame 行信息
 */
export interface BlameLine {
  /** 提交哈希 */
  hash: string;
  /** 作者姓名 */
  authorName: string;
  /** 作者邮箱 */
  authorEmail: string;
  /** 提交时间 */
  date: string;
  /** 提交信息 */
  message: string;
  /** 原始行号 */
  originalLine: number;
  /** 当前行号 */
  currentLine: number;
  /** 行内容 */
  content: string;
}

/**
 * 远程仓库
 */
export interface Remote {
  /** 远程名称 */
  name: string;
  /** 远程 URL */
  url: string;
  /** 推送 URL */
  pushUrl?: string;
}

/**
 * 冲突文件
 */
export interface Conflict {
  /** 文件路径 */
  path: string;
  /** 冲突类型 */
  type: 'both-modified' | 'both-added' | 'deleted-by-them' | 'deleted-by-us';
}

/**
 * 日志选项
 */
export interface LogOptions {
  /** 最大返回数量 */
  maxCount?: number;
  /** 跳过最近的若干条提交，用于分页 */
  skip?: number;
  /** 起始提交 */
  since?: string;
  /** 结束提交 */
  until?: string;
  /** 文件路径（单个或多个，多选时为 pathspec 数组，多个路径为并集语义） */
  path?: string | string[];
  /** 分支名称 */
  branch?: string;
  /** 是否显示图表 */
  graph?: boolean;
}

/** 工作区一侧：已暂存 / 未暂存 */
export type WorkspaceSection = 'staged' | 'unstaged';
/** 差异请求的 section：未跟踪文件单独取值 */
export type WorkspaceDiffSection = WorkspaceSection | 'untracked';

/** 工作区文件条目（某侧） */
export interface WorkspaceFileEntry {
  /** 文件路径（仓库内相对路径） */
  path: string;
  /** 重命名/复制前的路径 */
  oldPath?: string;
  /** 该侧的文件状态 */
  status: FileStatus;
  /** 已知时为该侧增删行数；未跟踪文件首次打开差异前为空 */
  additions?: number;
  /** 已知时为该侧删除行数；未跟踪文件首次打开差异前为空 */
  deletions?: number;
  /** 二进制文件不参与逐行统计 */
  binary?: boolean;
}

/** 当前进行中的可续操作；无进行中操作时为 null */
export type OperationState = 'merge' | 'rebase' | null;

/** 工作区状态快照 */
export interface WorkspaceStatus {
  /** 当前分支（分离 HEAD 时为 "HEAD"） */
  currentBranch: string;
  /** 是否已有 HEAD（空仓库为 false，Amend 需禁用） */
  hasCommits: boolean;
  /** 当前进行中的合并/变基操作（无则为 null） */
  operation: OperationState;
  /** 当前分支的 upstream，如 origin/main；没有则为 null */
  upstream: string | null;
  /** 已配置的远程名，用于无 upstream 时选择推送目标 */
  remotes: string[];
  /** 当前分支领先 upstream 的提交数 */
  ahead: number;
  /** 当前分支落后 upstream 的提交数 */
  behind: number;
  /** 已暂存文件 */
  staged: WorkspaceFileEntry[];
  /** 未暂存文件（含未跟踪与冲突） */
  unstaged: WorkspaceFileEntry[];
  /** 冲突文件路径（UU/AA/DD/AU/UA/DU/UD） */
  conflicted: string[];
}
