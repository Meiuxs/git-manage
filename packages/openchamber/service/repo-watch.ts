/**
 * 仓库变更检测（service 侧）
 *
 * 使用文件系统 watcher 感知 .git 元数据与工作区变更，并在面板通过 /git-watch
 * 长轮询时即时唤醒；无法创建 watcher 的环境仍可由指纹计算兜底，行为不退化。
 * 返回的 id 仍由文件指纹派生，兼容旧 /git-change-id。
 */

import { statSync, readdirSync, realpathSync, watch as fsWatch, type Dirent, type FSWatcher, type Stats } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { gitExec } from '../../core/dist/index.js';

/** 当前 service 实例标识：service 重启后 id 变化，面板据此强制刷新一次 */
const INSTANCE_ID = `${process.pid.toString(36)}-${Date.now().toString(36)}`;
/** 指纹遍历的目录数量上限，避免异常目录结构拖慢轮询 */
const MAX_WATCHED_DIRS = 256;
/** fs 事件去抖：一次 git 操作会触发多个文件事件 */
const WATCH_DEBOUNCE_MS = 150;

interface GitDirs {
  gitDir: string;
  commonDir: string;
}

interface RepoWatch {
  watchers: FSWatcher[];
  /** 变更通知等待者 */
  listeners: Set<() => void>;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  watching: boolean;
}

const gitDirsCache = new Map<string, GitDirs | null>();
const repoWatches = new Map<string, RepoWatch>();

/** 取 stat 结果，失败返回 null */
function safeStat(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/** 解析仓库的 git 目录与公共 git 目录（linked worktree 两者不同） */
async function resolveGitDirs(directory: string): Promise<GitDirs | null> {
  const key = resolve(directory);
  if (gitDirsCache.has(key)) return gitDirsCache.get(key) ?? null;
  const result = await gitExec(['rev-parse', '--git-dir', '--git-common-dir'], { cwd: directory });
  if (result.exitCode !== 0) {
    gitDirsCache.set(key, null);
    return null;
  }
  const lines = result.stdout.trim().split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length < 2) {
    gitDirsCache.set(key, null);
    return null;
  }
  const dirs: GitDirs = {
    gitDir: resolve(directory, lines[0]!),
    commonDir: resolve(directory, lines[1]!),
  };
  gitDirsCache.set(key, dirs);
  return dirs;
}

/** 记录文件/目录的 mtime 与大小（缺失时记录 missing，创建时指纹也会变化） */
function pushStat(parts: string[], path: string): void {
  const st = safeStat(path);
  parts.push(st ? `${path}|${st.mtimeMs}|${st.size}` : `${path}|missing`);
}

/** 递归收集目录树的 stat（仅目录，用于 refs 与新目录创建感知） */
function collectDirStats(parts: string[], root: string, depth = 0): void {
  if (depth > 4 || parts.length > MAX_WATCHED_DIRS) return;
  pushStat(parts, root);
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    collectDirStats(parts, join(root, String(entry.name)), depth + 1);
  }
}

/** 计算仓库文件指纹 */
async function computeRepoFingerprint(directory: string): Promise<string | null> {
  const dirs = await resolveGitDirs(directory);
  if (!dirs) return null;
  const { gitDir, commonDir } = dirs;
  const parts: string[] = [];
  const roots = gitDir === commonDir ? [gitDir] : [gitDir, commonDir];

  // 关键文件：HEAD / index / packed-refs / 进行中的 merge/rebase/cherry-pick 状态
  const keyFiles = [
    'HEAD',
    'index',
    'packed-refs',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_LOG',
    'rebase-merge',
    'rebase-apply',
  ];
  for (const root of roots) {
    pushStat(parts, root);
    for (const file of keyFiles) pushStat(parts, join(root, file));
    collectDirStats(parts, join(root, 'refs'));
    collectDirStats(parts, join(root, 'worktrees'));
  }
  const digest = createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);
  return `${INSTANCE_ID}:${digest}`;
}

/** 触发一次去抖后的变更通知 */
function notifyWatchers(entry: RepoWatch): void {
  if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
  entry.debounceTimer = setTimeout(() => {
    entry.debounceTimer = null;
    for (const listener of [...entry.listeners]) {
      try {
        listener();
      } catch {
        // 单个等待者失败不影响其它请求
      }
    }
    entry.listeners.clear();
  }, WATCH_DEBOUNCE_MS);
}

/** 安全创建 watcher，失败时返回 null
 * Windows 上 Node/libuv 对 8.3 短路径（如 C:\Users\NAME~1\...）的 fs.watch 会触发断言崩溃，
 * 先用 realpathSync.native 解析为长路径；仍失败时退回指纹轮询，不影响功能。
 */
function safeWatch(path: string, recursive: boolean, entry: RepoWatch): FSWatcher | null {
  let longPath: string;
  try {
    longPath = realpathSync.native(path);
  } catch {
    return null;
  }
  try {
    const watcher = fsWatch(longPath, recursive ? { recursive: true } : {}, () => notifyWatchers(entry));
    watcher.on('error', () => {
      try { watcher.close(); } catch { /* ignore */ }
      const index = entry.watchers.indexOf(watcher);
      if (index >= 0) entry.watchers.splice(index, 1);
    });
    return watcher;
  } catch {
    return null;
  }
}

/** 启动仓库 watcher（每个仓库仅一组） */
async function ensureRepoWatch(directory: string): Promise<RepoWatch> {
  const key = resolve(directory);
  const existing = repoWatches.get(key);
  if (existing) return existing;
  const entry: RepoWatch = { watchers: [], listeners: new Set(), debounceTimer: null, watching: false };
  repoWatches.set(key, entry);
  const dirs = await resolveGitDirs(directory);
  if (!dirs) return entry;
  for (const root of [dirs.gitDir, dirs.commonDir]) {
    const watcher = safeWatch(root, true, entry) ?? safeWatch(root, false, entry);
    if (watcher) entry.watchers.push(watcher);
  }
  const worktree = safeWatch(directory, true, entry) ?? safeWatch(directory, false, entry);
  if (worktree) entry.watchers.push(worktree);
  entry.watching = entry.watchers.length > 0;
  return entry;
}

/**
 * 读取仓库变更标识：仓库文件指纹变化即表示外部执行了 git 操作
 * @param directory 仓库目录
 * @returns 变更标识；非仓库返回 null
 */
export async function getRepoChangeId(
  directory: string,
): Promise<{ id: string | null }> {
  try {
    const id = await computeRepoFingerprint(directory);
    return { id };
  } catch {
    return { id: null };
  }
}

/**
 * 等待仓库变更（长轮询）：id 与 since 不同立即返回；否则等待 watcher 事件或超时
 * @param directory 仓库目录
 * @param since 上次已知 id（null 表示首次探测，立即返回当前 id）
 * @param timeoutMs 最长等待毫秒
 * @returns 最新 id 与是否发生变更
 */
export async function waitForRepoChange(
  directory: string,
  since: string | null,
  timeoutMs: number,
): Promise<{ id: string | null; changed: boolean }> {
  const entry = await ensureRepoWatch(directory);
  const current = await computeRepoFingerprint(directory).catch(() => null);
  if (current === null) return { id: null, changed: false };
  if (since === null || since !== current || timeoutMs <= 0) {
    return { id: current, changed: since !== null && since !== current };
  }
  const changed = await new Promise<boolean>((resolvePromise) => {
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.listeners.delete(onChange);
      resolvePromise(value);
    };
    const onChange = (): void => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    entry.listeners.add(onChange);
  });
  const next = await computeRepoFingerprint(directory).catch(() => null);
  return { id: next, changed: changed && next !== since };
}

/** 供测试/诊断使用：清空缓存的 git 目录解析结果并关闭全部 watcher */
export function closeAllRepoWatches(): void {
  gitDirsCache.clear();
  for (const entry of repoWatches.values()) {
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    for (const watcher of entry.watchers) {
      try { watcher.close(); } catch { /* ignore */ }
    }
    entry.watchers.length = 0;
    entry.listeners.clear();
  }
  repoWatches.clear();
}
