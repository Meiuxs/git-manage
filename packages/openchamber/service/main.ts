import { createHash, timingSafeEqual } from "node:crypto";
import { getRepoChangeId, waitForRepoChange } from "./repo-watch";
import { realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import {
  getBranches,
  getLog,
  countLog,
  resolveRevision,
  getCommitDetail,
  getCommitFileDiffs,
  getStatus,
  checkout,
  checkoutNew,
  checkoutSmart,
  stashCreate,
  stashApply,
  stashPopAt,
  stashDropAt,
  getStashFiles,
  listStashes,
  merge,
  deleteBranch,
  localBranchExists,
  isBranchMerged,
  deleteRemoteBranch,
  getBranchTip,
  getBranchUpstream,
  hasOtherLocalBranchTracking,
  setBranchUpstream,
  listRemotes,
  createBranch,
  createTag,
  deleteTag,
  checkoutTag,
  listTags,
  renameBranch,
  rebase,
  rebaseAbort,
  rebaseContinue,
  abortMerge,
  continueMerge,
  getBranchDiffFiles,
  getCommitDiff,
  getFileDiffBetween,
  getFilePatch,
  getFileContentAtRevision,
  checkoutFileFromRevision,
  pathExistsAtRevision,
  getCommitParent,
  removeTrackedFile,
  applyPatchToWorktree,
  getFileHistoryUpTo,
  assertRepoRelativePath,
  assertSafeRevision,
  fetchWithOptions,
  pull,
  updateBranches,
  pullRemoteIntoCurrent,
  pushWithOptions,
  forcePush,
  getBranchSyncStatuses,
  listTrackedFiles,
  findMyBranches,
  isHeadCommit,
  isMergeCommit,
  isWorkingTreeClean,
  isRepository,
  uncommitHead,
  rewordCommit,
  dropCommit,
  pushUpToCommit,
  resetToCommit,
  cherryPickCommit,
  revertCommit,
  listWorktrees,
  addWorktree,
  removeWorktree,
  pruneWorktrees,
  getGitCommandLogs,
  clearGitCommandLogs,
  GitError,
  getGitVersion,
  isGitVersionAtLeast,
  MIN_GIT_VERSION,
  getWorkspaceStatus,
  getWorkspaceFileDiff,
  add,
  addAll,
  unstage,
  unstageAll,
  discardFiles,
  createCommit,
  getOperationProgress,
  continueOperation,
  abortOperation,
  skipOperation,
  isSequenceOperation,
  getConflictDiff,
  getConflictSides,
  resolveConflictWithContent,
  resolveWithCurrent,
  resolveWithIncoming,
  markResolved,
  applyPartialStage,
  getRebasePlan,
  executeInteractiveRebase,
} from "../../core/dist/index.js";
import type { ConflictDiffSide, LogOptions, SequenceOperation, RebasePlanEntry } from "../../core/dist/index.js";

/** 获取环境变量 */
const PORT = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || "0", 10);
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
/** 调试日志大小上限（字节），超限后截断重写，避免无限增长 */
const DEBUG_LOG_MAX_BYTES = 1024 * 1024;
/** 长耗时 git 操作（fetch/pull/push/rebase）的进程内超时 */
const LONG_OP_TIMEOUT_MS = 10 * 60 * 1000;
/** 已结束任务在内存中的保留时长，过期后清理 */
const JOB_RETENTION_MS = 10 * 60 * 1000;
/** 同时保留的任务上限，防止异常情况下无限增长 */
const JOB_MAX_ENTRIES = 32;
/** 批量仓库探测的目录上限，避免一次请求拉起过多 git 进程 */
const MAX_CHECK_REPOS = 200;
/** /git-check-repos 并发探测上限 */
const CHECK_REPOS_CONCURRENCY = 8;
/** 单次请求体上限，防止异常请求耗尽内存 */
const MAX_REQUEST_BODY_BYTES = 1024 * 1024;

/** 后台任务状态 */
interface JobRecord {
  state: "running" | "done" | "failed";
  startedAt: number;
  finishedAt?: number;
  error?: string;
  result?: unknown;
}

const jobs = new Map<string, JobRecord>();
let jobSeq = 0;

/** 清理过期与超额任务，保持内存占用有界 */
function pruneJobs(): void {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.state !== "running" && job.finishedAt && now - job.finishedAt > JOB_RETENTION_MS) {
      jobs.delete(id);
    }
  }
  while (jobs.size > JOB_MAX_ENTRIES) {
    // 只淘汰已结束的旧任务：仍在运行的任务被删会导致面板轮询时误报 Job not found
    let evicted = false;
    for (const [id, job] of jobs) {
      if (job.state !== "running") {
        jobs.delete(id);
        evicted = true;
        break;
      }
    }
    if (!evicted) break;
  }
}

/**
 * 启动一个后台任务并立即返回任务 id
 * 长耗时操作在面板的 20 秒请求超时之外继续执行，面板随后轮询状态
 * @param run - 任务实现
 * @returns 任务 id
 */
function startJob(run: () => Promise<unknown>): string {
  pruneJobs();
  jobSeq += 1;
  const id = `job-${jobSeq}-${Date.now()}`;
  const job: JobRecord = { state: "running", startedAt: Date.now() };
  jobs.set(id, job);
  void run().then(
    (result) => {
      const current = jobs.get(id);
      if (!current) return;
      current.state = "done";
      current.result = result;
      current.finishedAt = Date.now();
    },
    (error: unknown) => {
      const current = jobs.get(id);
      if (!current) return;
      current.state = "failed";
      current.error = error instanceof Error ? error.message : String(error);
      current.finishedAt = Date.now();
    },
  );
  return id;
}

/** 请求体超过上限（统一转 413） */
class PayloadTooLargeError extends Error {}

/**
 * 计算仓库互斥锁 key：规范化路径，避免同一仓库因路径别名绕过互斥
 * - realpath 解析符号链接；路径不存在时回退到 resolve
 * - Windows 下大小写不敏感，统一小写
 * - 去掉尾部路径分隔符（保留根目录）
 * @param directory 请求传入的仓库目录
 * @returns 互斥 key
 */
const REPO_LOCK_KEY_CACHE_LIMIT = 64;
/** directory 原始文本 → 规范化锁 key 的小缓存，避免轮询/并发请求反复 realpath */
const repoLockKeyCache = new Map<string, string>();

export function repoLockKey(directory: string): string {
  const cached = repoLockKeyCache.get(directory);
  if (cached !== undefined) return cached;
  let normalized: string;
  try {
    normalized = realpathSync.native(directory);
  } catch {
    normalized = resolvePath(directory);
  }
  if (process.platform === "win32") normalized = normalized.toLowerCase();
  const trimmed = normalized.replace(/[\\/]+$/, "");
  const key = trimmed.length > 0 ? trimmed : normalized;
  if (repoLockKeyCache.size >= REPO_LOCK_KEY_CACHE_LIMIT) {
    const oldest = repoLockKeyCache.keys().next().value;
    if (oldest !== undefined) repoLockKeyCache.delete(oldest);
  }
  repoLockKeyCache.set(directory, key);
  return key;
}

/** 当前正在执行写操作的仓库 key（同一仓库的写操作串行执行） */
const activeRepoOps = new Set<string>();
/** 等待仓库锁的条目 */
interface RepoWaiter {
  cancelled: boolean;
  wake: () => void;
}
/** 等待仓库锁的队列：key → 等待条目列表 */
const repoWaiters = new Map<string, RepoWaiter[]>();

/** 写路由排队默认超时（毫秒）：超时返回 409，避免 HTTP 先超时后操作又延迟生效 */
const DEFAULT_REPO_LOCK_TIMEOUT_MS = 15000;
/** 可通过环境变量覆盖排队超时，便于测试与特殊部署 */
const REPO_LOCK_TIMEOUT_ENV = "GIT_MANAGE_REPO_LOCK_TIMEOUT_MS";

/** 排队等待仓库锁超时错误 */
export class RepoLockTimeoutError extends Error {
  readonly directory: string;
  constructor(directory: string) {
    super("Timed out waiting for repository lock");
    this.name = "RepoLockTimeoutError";
    this.directory = directory;
  }
}

/** 读取排队超时（毫秒） */
function readRepoLockTimeoutMs(): number {
  const raw = Number(process.env[REPO_LOCK_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_REPO_LOCK_TIMEOUT_MS;
}

/**
 * 释放仓库锁；有等待者时把锁直接转交队首，避免惊群与插队
 * @param key 仓库互斥 key
 */
function releaseRepoLock(key: string): void {
  const waiters = repoWaiters.get(key);
  let next: RepoWaiter | undefined;
  while (waiters && waiters.length > 0) {
    const candidate = waiters.shift()!;
    if (!candidate.cancelled) {
      next = candidate;
      break;
    }
  }
  if (waiters && waiters.length === 0) repoWaiters.delete(key);
  if (next) {
    next.wake();
    return;
  }
  activeRepoOps.delete(key);
}

/**
 * 非阻塞尝试获取仓库锁
 * @param directory 仓库目录
 * @returns 释放函数；已有操作进行中返回 null
 */
function tryAcquireRepoLock(directory: string): (() => void) | null {
  const key = repoLockKey(directory);
  if (activeRepoOps.has(key)) return null;
  activeRepoOps.add(key);
  return () => releaseRepoLock(key);
}

/**
 * 等待并获取仓库锁（先到先得）
 * @param directory 仓库目录
 * @returns 释放函数
 */
async function acquireRepoLock(directory: string): Promise<() => void> {
  const key = repoLockKey(directory);
  if (!activeRepoOps.has(key)) {
    activeRepoOps.add(key);
    return () => releaseRepoLock(key);
  }
  const timeoutMs = readRepoLockTimeoutMs();
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const waiter: RepoWaiter = {
      cancelled: false,
      wake: () => {
        if (timer !== null) clearTimeout(timer);
        resolve();
      },
    };
    timer = setTimeout(() => {
      timer = null;
      waiter.cancelled = true;
      const list = repoWaiters.get(key);
      if (list) {
        const index = list.indexOf(waiter);
        if (index >= 0) list.splice(index, 1);
        if (list.length === 0) repoWaiters.delete(key);
      }
      reject(new RepoLockTimeoutError(directory));
    }, timeoutMs);
    const list = repoWaiters.get(key) ?? [];
    list.push(waiter);
    repoWaiters.set(key, list);
  });
  // 锁已由 releaseRepoLock 直接转交，无需再次检查 activeRepoOps
  return () => releaseRepoLock(key);
}

/**
 * 在仓库互斥锁内执行异步写操作（等待前一个写操作完成后再执行）
 * @param directory 仓库目录
 * @param run 操作实现
 * @returns 操作结果
 */
export async function withRepoLock<T>(directory: string, run: () => Promise<T>): Promise<T> {
  const release = await acquireRepoLock(directory);
  try {
    return await run();
  } finally {
    release();
  }
}

/**
 * 启动按仓库互斥的后台任务：同一仓库同时只允许一个写操作任务
 * @param directory 仓库目录
 * @param run 任务实现
 * @returns 任务 id；已有任务运行时返回 null
 */
function startExclusiveRepoJob(
  directory: string,
  run: () => Promise<unknown>,
): string | null {
  const release = tryAcquireRepoLock(directory);
  if (!release) return null;
  return startJob(() => run().finally(release));
}

/** 仓库忙时统一 409 响应 */
function repoBusyResponse(code = "REPO_BUSY"): Response {
  return Response.json(
    {
      code,
      message: "Another git operation is already running for this repository.",
    },
    { status: 409 },
  );
}

/**
 * 带体积上限读取请求体并解析为 JSON
 * 不依赖 Content-Length（chunked / 无该头也能拦截），Node 与 Bun 路径行为一致。
 * @param request HTTP 请求
 * @returns 解析后的 JSON 对象；空请求体返回 {}
 * @throws PayloadTooLargeError 超过 MAX_REQUEST_BODY_BYTES 时抛出
 */
async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get("Content-Length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
    throw new PayloadTooLargeError();
  }
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_REQUEST_BODY_BYTES) {
      try {
        await reader.cancel();
      } catch {
        // 取消失败不影响拒绝结果
      }
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }
  if (total === 0) return {};
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(combined);
  if (!text.trim()) return {};
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

/**
 * 解析并校验分支更新请求里的分支名数组
 * @param value 原始请求值
 * @returns 去重后的分支名列表；非法返回 null
 */
function readBranchUpdateList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const branches: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) return null;
    // 分支名不能以选项前缀开头或包含控制字符
    if (item.startsWith("-") || /[\0\r\n]/.test(item)) return null;
    if (!seen.has(item)) {
      seen.add(item);
      branches.push(item);
    }
  }
  return branches.length > 0 ? branches : null;
}

/** 读取路径数组参数：只接受非空字符串，其余过滤 */
function readPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

/** 读取进行中操作类型：只接受 merge / rebase / cherry-pick / revert（值会作为 git 子命令） */
function readSequenceOperation(value: unknown): SequenceOperation | null {
  return isSequenceOperation(value) ? value : null;
}

/** 读取冲突差异视图：只接受 working / ours / theirs */
function readConflictDiffSide(value: unknown): ConflictDiffSide | null {
  return value === "working" || value === "ours" || value === "theirs" ? value : null;
}

/** 冲突解决动作：采用当前版本 / 采用传入版本 / 保留工作区内容并标记已解决 */
type ConflictResolveAction = "ours" | "theirs" | "mark-resolved";

/** 读取冲突解决动作：只接受 ours / theirs / mark-resolved */
function readConflictResolveAction(value: unknown): ConflictResolveAction | null {
  return value === "ours" || value === "theirs" || value === "mark-resolved" ? value : null;
}

/** 读取逐行/按块暂存选择：hunks 与 lines 为非负整数数组 */
function readPartialSelection(value: unknown): { hunks?: number[]; lines?: number[] } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const parse = (raw: unknown): number[] | null | undefined => {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw) || raw.length > 5000) return null;
    const out: number[] = [];
    for (const item of raw) {
      if (typeof item !== "number" || !Number.isSafeInteger(item) || item < 0) return null;
      out.push(item);
    }
    return out;
  };
  const hunks = parse(record.hunks);
  if (hunks === null) return null;
  const lines = parse(record.lines);
  if (lines === null) return null;
  if ((!hunks || hunks.length === 0) && (!lines || lines.length === 0)) return null;
  return {
    ...(hunks && hunks.length > 0 ? { hunks } : {}),
    ...(lines && lines.length > 0 ? { lines } : {}),
  };
}

/** 读取交互式变基计划条目 */
function readRebaseEntries(value: unknown): RebasePlanEntry[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1000) return null;
  const allowed = new Set(['pick', 'reword', 'edit', 'squash', 'fixup', 'drop']);
  const entries: RebasePlanEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    const hash = record.hash;
    const action = record.action;
    if (typeof hash !== "string" || !/^[0-9a-fA-F]{4,40}$/.test(hash)) return null;
    if (typeof action !== "string" || !allowed.has(action)) return null;
    const message = record.message;
    if (message !== undefined && (typeof message !== "string" || message.length > 10000)) return null;
    entries.push({
      hash,
      action: action as RebasePlanEntry['action'],
      ...(typeof message === "string" ? { message } : {}),
    });
  }
  return entries;
}

/** /git-log 单次请求的条数上限：需覆盖面板「按已加载条数重取」与跳转分页查找的用量（2000 条） */
const MAX_LOG_LIMIT = 5000;
/** 日志查询文本类参数（搜索词 / 作者 / 日期）的长度上限 */
const MAX_LOG_TEXT_LENGTH = 512;

/**
 * 读取并校验 /git-log、/git-log-count 的查询选项（排序 / 图选项 / 全历史搜索条件）
 * 非法值一律拒绝为 400 而不静默忽略：忽略会让用户以为筛选已生效而结果却对不上
 * @param body 请求体
 * @returns 合法选项；或第一个非法字段名（invalid 标记）
 */
function readLogOptions(body: Record<string, unknown>): { value: LogOptions } | { invalid: string } {
  const value: LogOptions = {};
  if (body.order !== undefined) {
    if (body.order !== "date" && body.order !== "topo") return { invalid: "order" };
    value.order = body.order;
  }
  for (const flag of ["firstParent", "noMerges", "grepIgnoreCase"] as const) {
    const raw = body[flag];
    if (raw === undefined) continue;
    if (typeof raw !== "boolean") return { invalid: flag };
    value[flag] = raw;
  }
  if (body.grepMode !== undefined) {
    if (body.grepMode !== "literal" && body.grepMode !== "regex") return { invalid: "grepMode" };
    value.grepMode = body.grepMode;
  }
  for (const field of ["grep", "author", "since", "until"] as const) {
    const raw = body[field];
    // 空串等价于不过滤（与面板「未设置」的语义一致）
    if (raw === undefined || raw === "") continue;
    if (typeof raw !== "string" || raw.length > MAX_LOG_TEXT_LENGTH || /[\0\r\n]/.test(raw)) {
      return { invalid: field };
    }
    value[field] = raw;
  }
  return { value };
}

/**
 * 读取分页数值参数：缺省回落默认值，出现负数 / 小数 / 非数值时判为非法
 * @param raw 请求值
 * @param fallback 缺省值
 * @returns 合法数值；或 invalid 标记
 */
function readLogNumber(raw: unknown, fallback: number): { value: number } | { invalid: true } {
  if (raw === undefined) return { value: fallback };
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || !Number.isInteger(raw)) {
    return { invalid: true };
  }
  return { value: raw };
}

/**
 * 校验路径都是仓库相对路径
 * @param paths 路径列表
 * @returns 第一个非法路径；全部合法返回 null
 */
function invalidRepoPath(paths: string[]): string | null {
  for (const path of paths) {
    try {
      assertRepoRelativePath(path);
    } catch {
      return path;
    }
  }
  return null;
}

/**
 * 解析并校验贮藏序号：只接受非负整数（数字或纯数字字符串），其余返回 null
 * @param value 原始请求值
 * @returns 序号；非法返回 null
 */
function readStashIndex(value: unknown): number | null {
  const raw = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

/**
 * 记录贮藏写操作失败（与 delete-branch 等路由的 GIT_ERROR 日志格式一致），再交由上层统一回传
 * @param op 操作名
 * @param index 贮藏序号；创建时为 null
 * @param error 捕获到的异常
 */
function logStashError(op: "create" | "apply" | "pop" | "drop", index: number | null, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[git-manager-service] ${JSON.stringify({ event: `stash-${op}`, code: "GIT_ERROR", index, message })}`);
}

/**
 * 调试日志是否开启
 * @returns GIT_MANAGE_DEBUG=1（或 true）时开启，其余情况关闭
 */
function isDebugLogEnabled(): boolean {
  const flag = process.env.GIT_MANAGE_DEBUG || "";
  return flag === "1" || flag.toLowerCase() === "true";
}

/**
 * 追加一行调试日志
 * 宿主启动服务时会传入 OPENCHAMBER_SERVICE_DATA_DIR，日志留在扩展自己的数据目录里，
 * 卸载扩展时随目录一起清理；独立运行（如黑盒测试）没有该变量时才回退到平台目录
 * 超过大小上限时截断重写，防止日志无限增长
 * @param line 日志行（含换行符）
 */
async function appendDebugLog(line: string): Promise<void> {
  const { appendFile, mkdir, stat, writeFile } = await import("fs/promises");
  const { dirname, join } = await import("path");
  const { homedir } = await import("os");
  const platform = process.platform;
  const hostDataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR;
  let path: string;
  if (hostDataDir) {
    path = join(hostDataDir, "gitpanel-debug.log");
  } else {
    let baseDir: string;
    if (platform === "win32") {
      // Windows：%APPDATA%\git-manage
      baseDir = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
    } else if (platform === "darwin") {
      // macOS：~/Library/Logs/git-manage
      baseDir = join(homedir(), "Library", "Logs");
    } else {
      // Linux：$XDG_CONFIG_HOME/git-manage，未设置则 ~/.config/git-manage
      baseDir = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    }
    path = join(baseDir, "git-manage", "gitpanel-debug.log");
  }
  await mkdir(dirname(path), { recursive: true });
  // 超限时截断重写，防止日志无限增长
  let overflow = false;
  try {
    overflow = (await stat(path)).size + Buffer.byteLength(line) > DEBUG_LOG_MAX_BYTES;
  } catch {
    // 文件不存在视为未超限，交给 appendFile 创建
  }
  if (overflow) {
    await writeFile(path, line, "utf8");
  } else {
    await appendFile(path, line, "utf8");
  }
}

/**
 * 验证请求 Token
 * - TOKEN 未配置/为空时拒绝所有请求（避免空 token 被 `Bearer ` 绕过）
 * - 用 SHA-256 摘要 + timingSafeEqual 做恒定时间比较，避免逐字节比较泄露前缀
 * @param request HTTP 请求
 * @returns 是否通过
 */
/** 期望 Token 摘要：启动时预计算一次，避免每次请求重复哈希配置值 */
const EXPECTED_TOKEN_DIGEST = TOKEN
  ? createHash("sha256").update(`Bearer ${TOKEN}`, "utf8").digest()
  : null;

function verifyToken(request: Request): boolean {
  if (!EXPECTED_TOKEN_DIGEST) return false;
  const auth = request.headers.get("Authorization");
  if (!auth) return false;
  const actual = createHash("sha256").update(auth, "utf8").digest();
  return timingSafeEqual(actual, EXPECTED_TOKEN_DIGEST);
}

/** 不需要 directory 参数的路由 */
const NO_DIRECTORY_ROUTES = new Set([
  "/git-job-status",
  "/git-debug-log",
  "/git-command-logs",
  "/git-command-logs-clear",
  "/git-check-repos",
]);

/** 需要串行执行的写路由（同步等待结果，共享仓库互斥锁） */
const LOCKED_WRITE_ROUTES = new Set([
  "/git-stage",
  "/git-unstage",
  "/git-discard",
  "/git-checkout",
  "/git-checkout-smart",
  "/git-checkout-new",
  "/git-stash",
  "/git-stash-now",
  "/git-stash-create",
  "/git-stash-apply",
  "/git-stash-pop",
  "/git-stash-drop",
  "/git-merge",
  "/git-delete-branch",
  "/git-create-branch",
  "/git-tag-create",
  "/git-tag-delete",
  "/git-tag-checkout",
  "/git-restore-branch",
  "/git-delete-remote-branch",
  "/git-rename-branch",
  "/git-rebase-abort",
  "/git-merge-abort",
  "/git-merge-continue",
  "/git-cherry-pick",
  "/git-file-checkout",
  "/git-file-revert",
  "/git-file-apply",
  "/git-reset",
  "/git-reword-commit",
  "/git-drop-commit",
  "/git-push-up-to",
  "/git-worktree-add",
  "/git-worktree-remove",
  "/git-worktree-prune",
  "/git-revert",
  "/git-undo-commit",
  "/git-operation-abort",
  "/git-operation-skip",
  "/git-conflict-resolve",
  "/git-conflict-apply",
  "/git-partial-stage",
]);

/** 需要引用安全校验的路由字段：值会作为 revision/分支名传给 git */
const REVISION_FIELDS: Record<string, string[]> = {
  "/git-checkout": ["branch"],
  "/git-checkout-smart": ["branch"],
  "/git-checkout-new": ["name", "startPoint"],
  "/git-merge": ["branch"],
  "/git-rebase": ["branch"],
  "/git-delete-branch": ["branch"],
  "/git-create-branch": ["name", "startPoint"],
  "/git-tag-create": ["name", "hash"],
  "/git-tag-delete": ["name"],
  "/git-tag-checkout": ["name"],
  "/git-restore-branch": ["branch", "tip"],
  "/git-delete-remote-branch": ["remote", "branch"],
  "/git-rename-branch": ["oldName", "newName"],
  "/git-cherry-pick": ["hash"],
  "/git-reset": ["hash"],
  "/git-commit-edit-info": ["hash"],
  "/git-reword-commit": ["hash"],
  "/git-drop-commit": ["hash"],
  "/git-push-up-to": ["hash", "branch"],
  "/git-revert": ["hash"],
  "/git-undo-commit": ["hash"],
  "/git-branch-diff": ["from", "to"],
  "/git-log": ["branch"],
  "/git-log-count": ["branch"],
  "/git-resolve-revision": ["revision"],
  "/git-show": ["hash"],
  "/git-commit-detail": ["hash"],
  "/git-diff": ["hash"],
  "/git-commit-diffs": ["hash"],
  "/git-diff-vs-local": ["hash"],
  "/git-file-diff": ["from", "to"],
  "/git-file-patch": ["from", "to"],
  "/git-file-content": ["revision"],
  "/git-file-checkout": ["revision"],
  "/git-file-history": ["revision"],
  "/git-file-revert": ["hash"],
  "/git-file-apply": ["hash"],
  "/git-worktree-add": ["branch", "startPoint"],
  "/git-push": ["remote", "branch", "localBranch"],
  "/git-fetch": ["remote", "branch"],
  "/git-rebase-execute": ["base"],
  "/git-pull-into-current": ["remote", "branch"],
};

/**
 * 校验路由的引用字段：非空字符串必须通过 assertSafeRevision
 * @param path 路由路径
 * @param body 请求体
 * @returns 第一个非法字段名；全部合法返回 null
 */
function invalidRevisionField(path: string, body: Record<string, unknown>): string | null {
  const fields = REVISION_FIELDS[path];
  if (fields) {
    for (const field of fields) {
      const value = body[field];
      if (value === undefined || value === null || value === "") continue;
      if (typeof value !== "string") return field;
      try {
        assertSafeRevision(value);
      } catch {
        return field;
      }
    }
  }
  if (path === "/git-restore-branch" && body.upstream && typeof body.upstream === "object") {
    const upstream = body.upstream as Record<string, unknown>;
    for (const field of ["remote", "branch"]) {
      const value = upstream[field];
      if (value === undefined || value === null || value === "") continue;
      if (typeof value !== "string") return `upstream.${field}`;
      try {
        assertSafeRevision(value);
      } catch {
        return `upstream.${field}`;
      }
    }
  }
  if (path === "/git-update-branch" && Array.isArray(body.branches)) {
    for (const item of body.branches) {
      if (typeof item !== "string") return "branches";
      try {
        assertSafeRevision(item);
      } catch {
        return "branches";
      }
    }
  }
  return null;
}

/**
 * 删除本地分支前捕获还原所需数据
 * @param branch - 本地分支名称
 * @param options - Git 命令选项
 * @returns tip（分支指向的提交哈希）、upstream（未配置为 null）、
 *   canDeleteTracking（是否有其他本地分支跟踪同一上游）
 * @throws GitError tip 获取失败时抛出（拿不到还原数据则不删）
 */
async function captureLocalRestoreData(
  branch: string,
  options: { cwd: string }
): Promise<{
  tip: string;
  upstream: { remote: string; branch: string } | null;
  canDeleteTracking: boolean;
}> {
  const tip = await getBranchTip(`refs/heads/${branch}`, options);
  const upstream = await getBranchUpstream(branch, options);
  const canDeleteTracking = upstream
    ? await hasOtherLocalBranchTracking(branch, `${upstream.remote}/${upstream.branch}`, options)
    : false;
  return { tip, upstream, canDeleteTracking };
}

/**
 * 执行具体路由逻辑（请求体解析、参数校验与仓库互斥锁由 handleRequest 统一处理）
 * @param path 路由路径
 * @param body 已解析的请求体
 * @param directory 仓库目录（不需要目录的路由为空串）
 * @returns HTTP 响应
 */
async function dispatchRoute(
  path: string,
  body: Record<string, unknown>,
  directory: string,
): Promise<Response> {
    switch (path) {
      case "/git-job-status": {
        // 长耗时任务的轮询入口：未知任务按失败处理，避免面板一直等到超时
        const jobId = body.jobId as string;
        const job = jobs.get(jobId);
        if (!job) {
          return Response.json({ state: "failed", error: "Job not found." });
        }
        return Response.json({
          state: job.state,
          ...(job.error ? { error: job.error } : {}),
          ...(job.state === "done" && job.result !== undefined ? { result: job.result } : {}),
        });
      }
      case "/git-change-id": {
        // 外部 git 操作监听：面板低频轮询变更序号，变化后再刷新数据
        return Response.json(await getRepoChangeId(directory));
      }
      case "/git-watch": {
        // 文件系统 watcher 长轮询：since 与当前一致时挂起等待变更（最长 timeoutMs，默认 8s）
        const since = typeof body.since === "string" ? body.since : null;
        const rawTimeout = typeof body.timeoutMs === "number" ? body.timeoutMs : 8000;
        const timeoutMs = Math.max(0, Math.min(25000, Math.floor(rawTimeout)));
        return Response.json(await waitForRepoChange(directory, since, timeoutMs));
      }
      case "/git-branch-sync": {
        return Response.json(await getBranchSyncStatuses({ cwd: directory }));
      }
      case "/git-version": {
        // 供面板核对本机 git 是否满足最低版本（UOS 自带 2.20.1）
        const version = await getGitVersion({ cwd: directory });
        return Response.json({
          version: version?.raw ?? null,
          supported: isGitVersionAtLeast(version),
          minimum: MIN_GIT_VERSION,
        });
      }
      case "/git-status": {
        const status = await getStatus({ cwd: directory });
        return Response.json(status);
      }
      case "/git-workspace-status": {
        const workspaceStatus = await getWorkspaceStatus({ cwd: directory });
        // 仅在确有进行中操作时补读进度（状态文件检查，不额外 spawn git），干净仓库零开销
        if (workspaceStatus.operation) {
          workspaceStatus.operationProgress = await getOperationProgress({ cwd: directory });
        }
        return Response.json(workspaceStatus);
      }
      case "/git-workspace-diff": {
        const section = body.section;
        if (section !== "staged" && section !== "unstaged" && section !== "untracked") {
          return new Response("Invalid section", { status: 400 });
        }
        const oldPath = typeof body.oldPath === "string" && body.oldPath.length > 0 ? body.oldPath : undefined;
        if (oldPath) {
          const invalid = invalidRepoPath([oldPath]);
          if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        }
        return Response.json(await getWorkspaceFileDiff(
          String(body.path ?? ""),
          section,
          { cwd: directory },
          oldPath,
          body.ignoreWhitespace === true,
          body.fullContext === true,
        ));
      }
      case "/git-stage": {
        const paths = readPaths(body.paths);
        if (body.all === true) {
          await addAll({ cwd: directory });
        } else {
          const invalid = invalidRepoPath(paths);
          if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
          await add(paths, { cwd: directory });
        }
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-unstage": {
        const paths = readPaths(body.paths);
        if (body.all === true) {
          await unstageAll({ cwd: directory });
        } else {
          const invalid = invalidRepoPath(paths);
          if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
          await unstage(paths, { cwd: directory });
        }
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-partial-stage": {
        const path = typeof body.path === "string" ? body.path : "";
        if (!path) return new Response("Invalid path", { status: 400 });
        const invalid = invalidRepoPath([path]);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        const section = body.section === "staged" || body.section === "unstaged" ? body.section : null;
        if (!section) return new Response("Invalid section", { status: 400 });
        const selection = readPartialSelection(body.selection);
        if (!selection) return new Response("Invalid selection", { status: 400 });
        await applyPartialStage(path, section, selection, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-discard": {
        const paths = readPaths(body.paths);
        const invalid = invalidRepoPath(paths);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        await discardFiles(paths, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-commit": {
        const jobId = startExclusiveRepoJob(directory, async () => {
          const hash = await createCommit(
            {
              subject: String(body.subject ?? ""),
              body: typeof body.body === "string" ? body.body : undefined,
              amend: body.amend === true,
            },
            { cwd: directory },
          );
          return { hash };
        });
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-branches": {
        const branches = await getBranches(directory);
        return Response.json(branches);
      }
      case "/git-my-branches": {
        const mine = await findMyBranches({ cwd: directory });
        return Response.json(mine);
      }
      case "/git-checkout": {
        await checkout(body.branch as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-checkout-smart": {
        const result = await checkoutSmart(body.branch as string, { cwd: directory });
        return Response.json({ success: true, ...result });
      }
      case "/git-stash": {
        // 兼容旧客户端：不带选项的贮藏，响应形状保持 { success: true }
        await stashCreate({}, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-merge": {
        await merge(body.branch as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-delete-branch": {
        const branch = body.branch as string;
        const force = body.force === true;
        const options = { cwd: directory };

        try {
          // 1) 强制删除且为本地分支：跳过合并预检直接 -D（删除前先捕获还原数据）
          if (force && (await localBranchExists(branch, options))) {
            const restore = await captureLocalRestoreData(branch, options);
            await deleteBranch(branch, options, true);
            return Response.json({ success: true, kind: "local", ...restore });
          }

          // 2) 本地分支不存在：按最长远程名前缀匹配远程分支，否则本地与远程均不存在
          if (!(await localBranchExists(branch, options))) {
            const remoteNames = (await listRemotes(options))
              .map((r) => r.name)
              .sort((a, b) => b.length - a.length);
            const remoteName = remoteNames.find((name) => branch.startsWith(`${name}/`));
            const remotePath = remoteName ? branch.slice(remoteName.length + 1) : "";

            if (remoteName && remotePath) {
              // 删除前捕获远程分支 tip（<remote>/<name> 跟踪引用），失败保守不删
              const tip = await getBranchTip(branch, options);
              await deleteRemoteBranch(remoteName, remotePath, options);
              return Response.json({
                success: true,
                kind: "remote",
                tip,
                upstream: null,
                canDeleteTracking: false,
              });
            }

            console.log(`[git-manager-service] ${JSON.stringify({ event: "delete-branch", code: "NOT_FOUND", branch })}`);
            return Response.json(
              { code: "NOT_FOUND", message: `Branch not found: ${branch}` },
              { status: 404 }
            );
          }

          // 3) 本地存在且非强制：合并预检，未合并返回 409
          if (!(await isBranchMerged(branch, options))) {
            console.log(`[git-manager-service] ${JSON.stringify({ event: "delete-branch", code: "NOT_MERGED", branch })}`);
            return Response.json(
              { code: "NOT_MERGED", message: `Branch not merged into HEAD: ${branch}` },
              { status: 409 }
            );
          }

          // 删除前捕获还原所需数据，删除成功后随响应返回
          const restore = await captureLocalRestoreData(branch, options);
          await deleteBranch(branch, options);
          return Response.json({ success: true, kind: "local", ...restore });
        } catch (error) {
          // git 执行失败统一 500 结构化错误，message 取 git stderr
          const stderr = error instanceof GitError && error.result.stderr
            ? error.result.stderr
            : error instanceof Error ? error.message : String(error);
          console.error(`[git-manager-service] ${JSON.stringify({ event: "delete-branch", code: "GIT_ERROR", message: stderr })}`);
          return Response.json({ code: "GIT_ERROR", message: stderr }, { status: 500 });
        }
      }
      case "/git-debug-log": {
        // 面板调试日志落盘：仅 GIT_MANAGE_DEBUG 开启时写入用户目录，关闭时直接返回成功
        if (!isDebugLogEnabled()) {
          return Response.json({ success: true });
        }
        const line = JSON.stringify({ ts: new Date().toISOString(), event: body.event, data: body.data }) + "\n";
        try {
          await appendDebugLog(line);
        } catch (e) {
          console.error(`[git-manager-service] ${JSON.stringify({ event: "debug-log-write-error", message: String(e) })}`);
        }
        return Response.json({ success: true });
      }
      case "/git-tag-create": {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const hash = typeof body.hash === "string" ? body.hash.trim() : "";
        if (!name || !hash) return new Response("Invalid tag name or hash", { status: 400 });
        await createTag(name, hash, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-tags": {
        return Response.json(await listTags({ cwd: directory }));
      }
      case "/git-tag-delete": {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) return new Response("Invalid tag name", { status: 400 });
        await deleteTag(name, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-tag-checkout": {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) return new Response("Invalid tag name", { status: 400 });
        await checkoutTag(name, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-create-branch": {
        // startPoint 可选：选中提交时基于该提交建分支，省略则基于当前 HEAD
        const startPoint = body.startPoint as string | undefined;
        await createBranch(body.name as string, { cwd: directory }, startPoint);
        return Response.json({ success: true });
      }
      case "/git-restore-branch": {
        const branch = body.branch as string;
        const tip = body.tip as string;
        const upstream = body.upstream as { remote: string; branch: string } | undefined;
        const options = { cwd: directory };

        try {
          // 按删除前捕获的 tip 重建分支
          await createBranch(branch, options, tip);

          // 恢复 upstream 失败仅告警不回抛：分支已还原即算成功（对齐 IDEA restoreUpstream）
          if (upstream) {
            try {
              await setBranchUpstream(branch, `${upstream.remote}/${upstream.branch}`, options);
            } catch (upstreamError) {
              const message = upstreamError instanceof Error ? upstreamError.message : String(upstreamError);
              console.warn(`[git-manager-service] ${JSON.stringify({ event: "restore-branch", code: "UPSTREAM_RESTORE_FAILED", branch, message })}`);
            }
          }

          return Response.json({ success: true });
        } catch (error) {
          // 重建失败（同名分支已存在、tip 无效等）统一 500 结构化错误
          const stderr = error instanceof GitError && error.result.stderr
            ? error.result.stderr
            : error instanceof Error ? error.message : String(error);
          console.error(`[git-manager-service] ${JSON.stringify({ event: "restore-branch", code: "GIT_ERROR", message: stderr })}`);
          return Response.json({ code: "GIT_ERROR", message: stderr }, { status: 500 });
        }
      }
      case "/git-delete-remote-branch": {
        const remote = body.remote as string;
        const branch = body.branch as string;
        const options = { cwd: directory };

        try {
          await deleteRemoteBranch(remote, branch, options);
          return Response.json({ success: true });
        } catch (error) {
          // git 执行失败统一 500 结构化错误，message 取 git stderr
          const stderr = error instanceof GitError && error.result.stderr
            ? error.result.stderr
            : error instanceof Error ? error.message : String(error);
          console.error(`[git-manager-service] ${JSON.stringify({ event: "delete-remote-branch", code: "GIT_ERROR", message: stderr })}`);
          return Response.json({ code: "GIT_ERROR", message: stderr }, { status: 500 });
        }
      }
      case "/git-checkout-new": {
        // startPoint 可选：从右键选中的提交创建并切换，省略则基于当前 HEAD
        const startPoint = body.startPoint as string | undefined;
        await checkoutNew(body.name as string, { cwd: directory }, startPoint);
        return Response.json({ success: true });
      }
      case "/git-rename-branch": {
        await renameBranch(body.oldName as string, body.newName as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-rebase": {
        // 变基到指定分支（后台任务，前端轮询 /git-job-status）
        const jobId = startExclusiveRepoJob(directory, () => rebase(body.branch as string, { cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-rebase-plan": {
        const base = typeof body.base === "string" && body.base ? body.base : null;
        if (base) {
          try {
            assertSafeRevision(base);
          } catch {
            return new Response("Invalid base", { status: 400 });
          }
        }
        return Response.json(await getRebasePlan(base, { cwd: directory }));
      }
      case "/git-rebase-execute": {
        const base = typeof body.base === "string" && body.base ? body.base : null;
        if (base) {
          try {
            assertSafeRevision(base);
          } catch {
            return new Response("Invalid base", { status: 400 });
          }
        }
        const entries = readRebaseEntries(body.entries);
        if (!entries) return new Response("Invalid entries", { status: 400 });
        const jobId = startExclusiveRepoJob(directory, () =>
          executeInteractiveRebase(base, entries, { cwd: directory, timeout: LONG_OP_TIMEOUT_MS }),
        );
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-rebase-abort": {
        await rebaseAbort({ cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-rebase-continue": {
        const jobId = startExclusiveRepoJob(directory, () => rebaseContinue({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-merge-abort": {
        await abortMerge({ cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-merge-continue": {
        await continueMerge({ cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-cherry-pick": {
        await cherryPickCommit(body.hash as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-operation-progress": {
        // 进行中操作（merge / rebase / cherry-pick / revert）的进度：变基第 n / m 个、是否停在 edit、序列剩余数
        return Response.json(await getOperationProgress({ cwd: directory }));
      }
      case "/git-operation-continue": {
        // 统一的「继续」：operation 决定 git 子命令；继续变基可能要应用后续提交，按后台任务执行
        const operation = readSequenceOperation(body.operation);
        if (!operation) return new Response("Invalid operation", { status: 400 });
        const jobId = startExclusiveRepoJob(directory, () =>
          continueOperation(operation, { cwd: directory, timeout: LONG_OP_TIMEOUT_MS })
        );
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-operation-abort": {
        const operation = readSequenceOperation(body.operation);
        if (!operation) return new Response("Invalid operation", { status: 400 });
        await abortOperation(operation, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-operation-skip": {
        const operation = readSequenceOperation(body.operation);
        if (!operation) return new Response("Invalid operation", { status: 400 });
        await skipOperation(operation, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-conflict-diff": {
        // 冲突文件的差异视图：working=当前版本与含冲突标记的工作区文件，ours / theirs=各版本相对共同祖先
        const side = readConflictDiffSide(body.side);
        if (!side) return new Response("Invalid side", { status: 400 });
        const conflictPath = typeof body.path === "string" ? body.path : "";
        if (!conflictPath) return new Response("Invalid path", { status: 400 });
        const invalidConflictPath = invalidRepoPath([conflictPath]);
        if (invalidConflictPath) return new Response(`Invalid path: ${invalidConflictPath}`, { status: 400 });
        return Response.json(await getConflictDiff(
          conflictPath,
          side,
          { cwd: directory },
          body.ignoreWhitespace === true,
          body.fullContext === true,
        ));
      }
      case "/git-conflict-resolve": {
        // 单文件解决冲突：ours / theirs=采用某一版本并标记已解决，mark-resolved=保留工作区内容并暂存
        const action = readConflictResolveAction(body.action);
        if (!action) return new Response("Invalid action", { status: 400 });
        const path = typeof body.path === "string" ? body.path : "";
        if (!path) return new Response("Invalid path", { status: 400 });
        const invalid = invalidRepoPath([path]);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        if (action === "ours") await resolveWithCurrent(path, { cwd: directory });
        else if (action === "theirs") await resolveWithIncoming(path, { cwd: directory });
        else await markResolved(path, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-conflict-sides": {
        const conflictPath = typeof body.path === "string" ? body.path : "";
        if (!conflictPath) return new Response("Invalid path", { status: 400 });
        const invalid = invalidRepoPath([conflictPath]);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        return Response.json(await getConflictSides(conflictPath, { cwd: directory }));
      }
      case "/git-conflict-apply": {
        const path = typeof body.path === "string" ? body.path : "";
        if (!path) return new Response("Invalid path", { status: 400 });
        const invalid = invalidRepoPath([path]);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        if (typeof body.content !== "string" || body.content.length > 2 * 1024 * 1024) {
          return new Response("Invalid content", { status: 400 });
        }
        await resolveConflictWithContent(path, body.content, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-branch-diff": {
        const diffs = await getBranchDiffFiles(
          body.from as string,
          body.to as string,
          { cwd: directory },
          body.ignoreWhitespace === true,
        );
        return Response.json(diffs);
      }
      case "/git-log": {
        const branch = body.branch as string | undefined;
        const path = body.path as string | string[] | undefined;
        // 分页数值非法（负数 / 小数）直接 400；limit 夹取到 [1, MAX_LOG_LIMIT]，limit=0 不再被当成「不限制」
        const limitIn = readLogNumber(body.limit, 50);
        if ("invalid" in limitIn) return new Response("Invalid limit", { status: 400 });
        const skipIn = readLogNumber(body.skip, 0);
        if ("invalid" in skipIn) return new Response("Invalid skip", { status: 400 });
        const limit = Math.min(MAX_LOG_LIMIT, Math.max(1, limitIn.value));
        // 排序 / first-parent / no-merges 与全历史搜索条件（grep / author / since / until）透传给 git log
        const options = readLogOptions(body);
        if ("invalid" in options) return new Response(`Invalid ${options.invalid}`, { status: 400 });
        const commits = await getLog(
          { ...options.value, maxCount: limit, skip: skipIn.value, branch, path },
          { cwd: directory },
        );
        return Response.json(commits);
      }
      case "/git-log-count": {
        // 统计满足条件的提交总数（不受分页影响），供「全历史搜索结果 · N 条」横幅使用
        const branch = body.branch as string | undefined;
        const path = body.path as string | string[] | undefined;
        const options = readLogOptions(body);
        if ("invalid" in options) return new Response(`Invalid ${options.invalid}`, { status: 400 });
        const count = await countLog({ ...options.value, branch, path }, { cwd: directory });
        return Response.json({ count });
      }
      case "/git-resolve-revision": {
        // 把分支 / 标签 / 哈希前缀解析为完整提交哈希；无法解析返回 null（不是错误）
        const revision = typeof body.revision === "string" ? body.revision.trim() : "";
        if (!revision || revision.length > 256) {
          return new Response("Invalid revision", { status: 400 });
        }
        return Response.json({ hash: await resolveRevision(revision, { cwd: directory }) });
      }
      case "/git-files": {
        const files = await listTrackedFiles(directory);
        return Response.json(files);
      }
      case "/git-show":
      case "/git-commit-detail": {
        const detail = await getCommitDetail(
          directory,
          body.hash as string,
          body.ignoreWhitespace === true,
        );
        return Response.json(detail);
      }
      case "/git-diff":
      case "/git-commit-diffs": {
        const diffs = await getCommitFileDiffs(
          directory,
          body.hash as string,
          body.ignoreWhitespace === true,
        );
        return Response.json(diffs);
      }
      case "/git-diff-vs-local": {
        // 与本地（工作区）比较：from=提交哈希，to=空串，等价 git diff <hash>
        const diffs = await getCommitDiff(
          body.hash as string,
          "",
          { cwd: directory },
          body.ignoreWhitespace === true,
        );
        return Response.json(diffs);
      }
      case "/git-file-diff": {
        // 单文件差异：from 为空表示取 to 的改动，to 为空表示与工作区比较
        const diff = await getFileDiffBetween(
          body.path as string,
          typeof body.from === "string" ? body.from : "",
          typeof body.to === "string" ? body.to : "",
          { cwd: directory },
          typeof body.oldPath === "string" ? body.oldPath : undefined,
          body.ignoreWhitespace === true,
          body.fullContext === true,
        );
        return Response.json(diff);
      }
      case "/git-file-content": {
        // 读取文件在指定版本下的内容；面板的只读查看器与编辑前置读取共用
        const result = await getFileContentAtRevision(
          body.path as string,
          body.revision as string,
          { cwd: directory },
        );
        // 面板 IPC 与渲染都不适合一次性塞入超大文本，截断并显式告知
        const MAX_CONTENT_CHARS = 1000000;
        const truncated = result.content.length > MAX_CONTENT_CHARS;
        return Response.json({
          content: truncated ? result.content.slice(0, MAX_CONTENT_CHARS) : result.content,
          binary: result.binary,
          truncated,
        });
      }
      case "/git-file-history": {
        const limit = typeof body.limit === "number"
          ? Math.min(200, Math.max(1, body.limit))
          : 50;
        const revision = typeof body.revision === "string" && body.revision ? body.revision : "HEAD";
        assertRepoRelativePath(body.path as string);
        assertSafeRevision(revision);
        const commits = await getFileHistoryUpTo(
          body.path as string,
          revision,
          limit,
          { cwd: directory },
        );
        return Response.json(commits);
      }
      case "/git-file-patch": {
        const patch = await getFilePatch(
          body.path as string,
          typeof body.from === "string" ? body.from : "",
          typeof body.to === "string" ? body.to : "",
          { cwd: directory },
          typeof body.oldPath === "string" ? body.oldPath : undefined,
        );
        return Response.json({ patch });
      }
      case "/git-file-checkout": {
        // 用指定版本覆盖工作区/暂存区（右键「从版本获取」）
        await checkoutFileFromRevision(
          body.path as string,
          body.revision as string,
          { cwd: directory },
        );
        return Response.json({ success: true });
      }
      case "/git-file-revert": {
        // 回滚选中提交对该文件的修改：还原父版本；新增文件则删除
        const options = { cwd: directory };
        const path = body.path as string;
        const oldPath = typeof body.oldPath === "string" ? body.oldPath : undefined;
        const parent = await getCommitParent(body.hash as string, options);

        if (!parent) {
          await removeTrackedFile(path, options);
          return Response.json({ success: true });
        }

        if (!(await pathExistsAtRevision(path, parent, options))) {
          // 重命名：先把旧路径从父版本还原，再移除当前新路径
          if (oldPath && (await pathExistsAtRevision(oldPath, parent, options))) {
            await checkoutFileFromRevision(oldPath, parent, options);
          }
          await removeTrackedFile(path, options);
          return Response.json({ success: true });
        }

        await checkoutFileFromRevision(path, parent, options);
        return Response.json({ success: true });
      }
      case "/git-file-apply": {
        // 按文件摘取提交改动：取父版本到该提交的单文件 patch 应用到工作区
        const options = { cwd: directory };
        const path = body.path as string;
        const oldPath = typeof body.oldPath === "string" ? body.oldPath : undefined;
        const parent = await getCommitParent(body.hash as string, options);
        const patch = await getFilePatch(path, parent, body.hash as string, options, oldPath);
        await applyPatchToWorktree(patch, options);
        return Response.json({ success: true });
      }
      case "/git-pull": {
        const jobId = startExclusiveRepoJob(directory, () => pull({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-update-branch": {
        if (typeof directory !== "string" || !directory) {
          return new Response("Invalid directory", { status: 400 });
        }
        const branches = readBranchUpdateList(body.branches);
        if (!branches) {
          return new Response("Invalid branches", { status: 400 });
        }
        const mode = body.mode === undefined ? "auto" : body.mode;
        if (mode !== "auto" && mode !== "merge" && mode !== "rebase") {
          return new Response("Invalid mode", { status: 400 });
        }
        const jobId = startExclusiveRepoJob(directory, () =>
          updateBranches(branches, { cwd: directory, mode, timeout: LONG_OP_TIMEOUT_MS })
        );
        if (!jobId) {
          return Response.json(
            { code: "UPDATE_IN_PROGRESS", message: "Another branch update is already running for this repository." },
            { status: 409 },
          );
        }
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-pull-into-current": {
        if (typeof directory !== "string" || !directory) {
          return new Response("Invalid directory", { status: 400 });
        }
        const remote = typeof body.remote === "string" ? body.remote : "";
        const branch = typeof body.branch === "string" ? body.branch : "";
        const mode = body.mode;
        if (!remote || !branch) {
          return new Response("Invalid remote or branch", { status: 400 });
        }
        if (mode !== "merge" && mode !== "rebase") {
          return new Response("Invalid mode", { status: 400 });
        }
        try {
          assertSafeRevision(remote);
          assertSafeRevision(branch);
        } catch {
          return new Response("Invalid remote or branch", { status: 400 });
        }
        const jobId = startExclusiveRepoJob(directory, () =>
          pullRemoteIntoCurrent(remote, branch, mode, { cwd: directory, timeout: LONG_OP_TIMEOUT_MS })
        );
        if (!jobId) {
          return Response.json(
            { code: "UPDATE_IN_PROGRESS", message: "Another branch update is already running for this repository." },
            { status: 409 },
          );
        }
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-push": {
        const remote = typeof body.remote === "string" && body.remote ? body.remote : undefined;
        const branch = typeof body.branch === "string" && body.branch ? body.branch : undefined;
        const localBranch = typeof body.localBranch === "string" && body.localBranch ? body.localBranch : undefined;
        const setUpstream = body.setUpstream === true;
        const dryRun = body.dryRun === true;
        const forceWithLease = body.forceWithLease === true;
        if (remote) assertSafeRevision(remote);
        if (branch) assertSafeRevision(branch);
        if (localBranch) assertSafeRevision(localBranch);
        let tags: boolean | string[] | undefined;
        if (body.tags === true) {
          tags = true;
        } else if (Array.isArray(body.tags)) {
          const tagList: string[] = [];
          for (const item of body.tags) {
            if (typeof item !== "string" || !item || item.length > 200) {
              return new Response("Invalid tags", { status: 400 });
            }
            try {
              assertSafeRevision(item);
            } catch {
              return new Response("Invalid tags", { status: 400 });
            }
            tagList.push(item);
          }
          if (tagList.length > 0) tags = tagList;
        } else if (body.tags !== undefined) {
          return new Response("Invalid tags", { status: 400 });
        }
        const jobId = startExclusiveRepoJob(directory, () => pushWithOptions(
          { cwd: directory, timeout: LONG_OP_TIMEOUT_MS },
          {
            ...(remote ? { remote } : {}),
            ...(branch ? { branch } : {}),
            ...(localBranch ? { localBranch } : {}),
            ...(setUpstream ? { setUpstream: true } : {}),
            ...(tags !== undefined ? { tags } : {}),
            ...(dryRun ? { dryRun: true } : {}),
            ...(forceWithLease ? { forceWithLease: true } : {}),
          },
        ));
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-force-push": {
        const remote = typeof body.remote === "string" && body.remote ? body.remote : undefined;
        const branch = typeof body.branch === "string" && body.branch ? body.branch : undefined;
        const dryRun = body.dryRun === true;
        if (remote) assertSafeRevision(remote);
        if (branch) assertSafeRevision(branch);
        const jobId = startExclusiveRepoJob(directory, () =>
          forcePush({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }, remote, branch, { ...(dryRun ? { dryRun: true } : {}) }),
        );
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-favorites-get": {
        // 旧版本把收藏写在仓库 .git 目录下；这里只读一次用于迁移到扩展存储，
        // 新版本不再写入仓库元数据
        const { readFileSync, existsSync } = await import("fs");
        const { join } = await import("path");
        const favPath = join(directory, ".git", "git-manager-favorites.json");
        if (existsSync(favPath)) {
          const content = readFileSync(favPath, "utf-8");
          return Response.json(JSON.parse(content));
        }
        return Response.json([]);
      }
      case "/git-stash-now": {
        // 兼容旧客户端：不带选项的「立即贮藏」，响应形状保持 { success: true }
        await stashCreate({}, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-stash-list": {
        // 最近一条在前；加载失败由 GitError 走 500，不以空列表掩盖
        return Response.json(await listStashes({ cwd: directory }));
      }
      case "/git-stash-create": {
        const message = typeof body.message === "string" ? body.message.trim() : "";
        if (message.includes("\0")) return new Response("Invalid message", { status: 400 });
        try {
          const result = await stashCreate(
            {
              message: message || undefined,
              includeUntracked: body.includeUntracked === true,
              keepIndex: body.keepIndex === true,
            },
            { cwd: directory },
          );
          // 工作区没有可贮藏的改动时 created=false（退出码为 0，不算失败）
          return Response.json({ success: true, ...result });
        } catch (error) {
          logStashError("create", null, error);
          throw error;
        }
      }
      case "/git-stash-apply":
      case "/git-stash-pop": {
        const index = readStashIndex(body.index);
        if (index === null) return new Response("Invalid stash index", { status: 400 });
        const input = { index, reinstateIndex: body.reinstateIndex === true };
        try {
          if (path === "/git-stash-apply") await stashApply(input, { cwd: directory });
          else await stashPopAt(input, { cwd: directory });
        } catch (error) {
          logStashError(path === "/git-stash-apply" ? "apply" : "pop", index, error);
          // Git 以退出码 1 报告冲突 / 本地改动会被覆盖（贮藏条目已保留）：按 409 回传原始说明
          if (error instanceof GitError && error.result.exitCode === 1) {
            return new Response(error.message, { status: 409 });
          }
          throw error;
        }
        return Response.json({ success: true });
      }
      case "/git-stash-drop": {
        const index = readStashIndex(body.index);
        if (index === null) return new Response("Invalid stash index", { status: 400 });
        let hash: string;
        try {
          hash = await stashDropAt(index, { cwd: directory });
        } catch (error) {
          logStashError("drop", index, error);
          throw error;
        }
        // 回传被删条目的提交哈希，供面板提示与后续恢复入口使用
        return Response.json({ success: true, hash });
      }
      case "/git-stash-show": {
        const index = readStashIndex(body.index);
        if (index === null) return new Response("Invalid stash index", { status: 400 });
        return Response.json(await getStashFiles(index, { cwd: directory }));
      }
      case "/git-fetch": {
        // 不写死 origin：按当前分支 upstream 所属远程解析；支持 prune/tags/all/dryRun 选项
        const remote = typeof body.remote === "string" && body.remote ? body.remote : undefined;
        const branch = typeof body.branch === "string" && body.branch ? body.branch : undefined;
        if (remote) assertSafeRevision(remote);
        if (branch) assertSafeRevision(branch);
        const prune = body.prune !== false;
        const tags = body.tags === true;
        const all = body.all === true;
        const dryRun = body.dryRun === true;
        const jobId = startExclusiveRepoJob(directory, () => fetchWithOptions(
          { cwd: directory, timeout: LONG_OP_TIMEOUT_MS },
          {
            ...(remote ? { remote } : {}),
            ...(branch ? { branch } : {}),
            prune,
            ...(tags ? { tags: true } : {}),
            ...(all ? { all: true } : {}),
            ...(dryRun ? { dryRun: true } : {}),
          },
        ));
        if (!jobId) return repoBusyResponse();
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-reset": {
        const mode = body.mode as "soft" | "mixed" | "hard";
        await resetToCommit(body.hash as string, mode, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-commit-edit-info": {
        // 提交是否可用于编辑/删除（是否为 HEAD、是否为合并提交）
        const hash = body.hash as string;
        const head = await isHeadCommit(hash, { cwd: directory });
        const merge = await isMergeCommit(hash, { cwd: directory });
        return Response.json({ isHead: head, isMerge: merge });
      }
      case "/git-working-tree-clean": {
        const clean = await isWorkingTreeClean({ cwd: directory });
        return Response.json(clean);
      }
      case "/git-reword-commit": {
        await rewordCommit(body.hash as string, body.message as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-drop-commit": {
        await dropCommit(body.hash as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-push-up-to": {
        const ref = await pushUpToCommit(body.hash as string, body.branch as string, { cwd: directory });
        return Response.json({ success: true, ref });
      }
      case "/git-worktree-list": {
        const worktrees = await listWorktrees({ cwd: directory });
        return Response.json(worktrees);
      }
      case "/git-worktree-add": {
        // createBranch 为 true 时以 -b 新建分支并检出
        await addWorktree(
          body.path as string,
          body.branch as string,
          body.createBranch === true,
          body.startPoint as string | undefined,
          { cwd: directory },
        );
        return Response.json({ success: true });
      }
      case "/git-worktree-remove": {
        await removeWorktree(body.path as string, body.force === true, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-worktree-prune": {
        await pruneWorktrees({ cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-command-logs": {
        // since 传上次获取到的最大 id，只回增量；directory 可选，用于过滤仓库
        const since = typeof body.since === "number" ? body.since : 0;
        const logs = getGitCommandLogs(since);
        const filtered = directory ? logs.filter((l) => l.cwd === directory) : logs;
        return Response.json(filtered);
      }
      case "/git-command-logs-clear": {
        clearGitCommandLogs();
        return Response.json({ success: true });
      }
      case "/git-revert": {
        await revertCommit(body.hash as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-undo-commit": {
        // 撤销提交：校验目标确为当前 HEAD 且工作区干净（对齐 IDEA Uncommit）
        await uncommitHead(body.hash as string, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-is-repo": {
        // 与 /git-check-repos 保持一致：bare 仓库没有工作树，不能作为面板仓库
        return Response.json(await isRepository(directory));
      }
      case "/git-check-repos": {
        // 项目切换只展示可操作的工作树：bare 仓库没有工作区，不能进入面板
        const raw = Array.isArray(body.directories) ? body.directories : [];
        const seen = new Set<string>();
        const directories: string[] = [];
        for (const dir of raw) {
          if (typeof dir !== "string" || dir.length === 0 || seen.has(dir)) continue;
          seen.add(dir);
          directories.push(dir);
          if (directories.length >= MAX_CHECK_REPOS) break;
        }
        // 并发池上限：避免一次切换项目向数百个目录同时 spawn git
        const entries: Array<readonly [string, boolean]> = new Array(directories.length);
        let nextIndex = 0;
        const workers = Array.from(
          { length: Math.min(CHECK_REPOS_CONCURRENCY, directories.length) },
          async () => {
            for (;;) {
              const index = nextIndex;
              nextIndex += 1;
              if (index >= directories.length) return;
              const dir = directories[index]!;
              entries[index] = [dir, await isRepository(dir)];
            }
          },
        );
        await Promise.all(workers);
        return Response.json(Object.fromEntries(entries));
      }
      default:
        return new Response("Not Found", { status: 404 });
    }
}

/**
 * 处理一次 service 请求
 * 导出以便单元测试直接调用，无需启动真实服务器
 * @param request HTTP 请求
 * @returns HTTP 响应
 */
export async function handleRequest(request: Request): Promise<Response> {
  if (!verifyToken(request)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const url = new URL(request.url);
  const path = url.pathname;

  // 健康检查
  if (path === "/health") {
    return new Response("ok", { status: 200 });
  }

  try {
    // 流式限制请求体（不依赖 Content-Length，Node / Bun 行为一致）
    const body = await readJsonBody(request);
    const rawDirectory = body.directory;
    if (!NO_DIRECTORY_ROUTES.has(path) && (typeof rawDirectory !== "string" || rawDirectory.length === 0)) {
      return new Response("Invalid directory", { status: 400 });
    }
    const directory = typeof rawDirectory === "string" ? rawDirectory : "";
    const invalidField = invalidRevisionField(path, body);
    if (invalidField) {
      return new Response(`Invalid ${invalidField}`, { status: 400 });
    }
    if (LOCKED_WRITE_ROUTES.has(path)) {
      // 同一仓库的写操作串行执行；等待期间不阻塞事件循环
      return await withRepoLock(directory, () => dispatchRoute(path, body, directory));
    }
    return await dispatchRoute(path, body, directory);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return new Response("Payload Too Large", { status: 413 });
    }
    if (error instanceof RepoLockTimeoutError) {
      return repoBusyResponse("REPO_BUSY_TIMEOUT");
    }
    // 只回传错误文本：Error 取 message（不含堆栈），其余值经模板字符串转文本，避免异常细节外泄
    const message = error instanceof Error ? error.message : `Unexpected error: ${error}`;
    return new Response(message, { status: 500 });
  }
}

// 仅在作为入口脚本直接运行时启动服务器；被测试 import 时不启动
// 产物是 CJS，Node 与宿主使用的 Electron RUN_AS_NODE 都按 require.main 判断
const isMainModule =
  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;

if (isMainModule) {
  // 启动时核对 git 版本：低于下限时提前告警，而不是等到某个命令报 unknown option
  void getGitVersion().then((version) => {
    if (!isGitVersionAtLeast(version)) {
      console.warn(
        `[git-manager-service] git ${version?.raw ?? 'not found'}; minimum supported is ${MIN_GIT_VERSION}`
      );
    }
  });

  if (typeof Bun !== 'undefined') {
    // 仅监听回环地址，避免服务暴露到局域网；部分 Bun 类型声明未包含 hostname，用 Object.assign 绕过新鲜对象检查
    Bun.serve(Object.assign({ hostname: '127.0.0.1', port: PORT, fetch: handleRequest }));
    console.log(`Service running on port ${PORT}`);
  } else {
    // Node 运行时：用 http 模块适配 handleRequest，便于脱离 Bun 做黑盒测试
    void import('node:http').then(({ createServer }) => {
      createServer((req, res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let tooLarge = false;
        req.on('data', (c: Buffer) => {
          if (tooLarge) return;
          totalBytes += c.length;
          if (totalBytes > MAX_REQUEST_BODY_BYTES) {
            tooLarge = true;
            chunks.length = 0;
            if (!res.headersSent) {
              res.writeHead(413);
              res.end('Payload Too Large');
            }
            return;
          }
          chunks.push(c);
        });
        req.on('end', () => {
          if (tooLarge) return;
          const body = Buffer.concat(chunks);
          const url = `http://127.0.0.1:${PORT}${req.url ?? '/'}`;
          const request = new Request(url, {
            method: req.method,
            headers: req.headers as Record<string, string>,
            body: body.length > 0 ? body : undefined,
          });
          void handleRequest(request).then(async (response) => {
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(await response.text());
          }).catch(() => {
            res.writeHead(500);
            res.end('internal error');
          });
        });
      }).listen(PORT, '127.0.0.1');
      console.log(`Service running on port ${PORT} (node)`);
    });
  }
}
