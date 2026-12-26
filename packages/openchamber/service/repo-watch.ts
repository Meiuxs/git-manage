/**
 * 仓库变更检测（service 侧）
 *
 * 面板低频轮询 /git-change-id，service 用轻量文件指纹判断仓库是否被外部操作改动：
 * 统计 HEAD、index、packed-refs、rebase/merge 状态文件与 refs/worktrees 目录树的
 * mtime/size，无需 fs.watch（Windows 上 Node 的 fs.watch 在短路径/临时目录存在
 * libuv 断言崩溃风险），也无需反复 spawn git。
 */

import { statSync, readdirSync, type Dirent, type Stats } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { gitExec } from '../../core/dist/index.js';

/** 当前 service 实例标识：service 重启后 id 变化，面板据此强制刷新一次 */
const INSTANCE_ID = `${process.pid.toString(36)}-${Date.now().toString(36)}`;
/** 指纹遍历的目录数量上限，避免异常目录结构拖慢轮询 */
const MAX_WATCHED_DIRS = 256;

interface GitDirs {
  gitDir: string;
  commonDir: string;
}

const gitDirsCache = new Map<string, GitDirs | null>();

/** 取 stat 结果，失败返回 null */
function safeStat(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/**
 * 解析仓库的 git 目录与公共 git 目录（linked worktree 两者不同）
 */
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

/**
 * 记录文件/目录的 mtime 与大小（缺失时记录 missing，创建时指纹也会变化）
 */
function pushStat(parts: string[], path: string): void {
  const st = safeStat(path);
  parts.push(st ? `${path}|${st.mtimeMs}|${st.size}` : `${path}|missing`);
}

/**
 * 递归收集目录树的 stat（仅目录，用于 refs 与新目录创建感知）
 */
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
    // 仅记录子目录路径的 stat 会随 dir mtime 变化；数量受上限约束
    collectDirStats(parts, join(root, String(entry.name)), depth + 1);
  }
}

/**
 * 计算仓库文件指纹
 */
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

/** 供测试/诊断使用：清空缓存的 git 目录解析结果 */
export function closeAllRepoWatches(): void {
  gitDirsCache.clear();
}
