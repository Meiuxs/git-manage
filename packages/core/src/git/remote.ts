import { stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import { getBranchUpstream } from './branches.js';
import type { GitCommandOptions, Remote } from './types.js';

/**
 * 获取远程仓库列表
 * @param options - Git 命令选项
 * @returns 远程仓库列表
 */
export async function listRemotes(options: GitCommandOptions): Promise<Remote[]> {
  const result = await gitExec('remote -v', options);

  if (!result.stdout) {
    return [];
  }

  const remoteMap = new Map<string, Remote>();

  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;

    // URL 可能是含空格的本地路径，不能按空白切分；只有末尾的 (fetch)/(push) 是固定格式
    const matched = /^(\S+)\s+(.+?)\s+\((fetch|push)\)$/.exec(line);
    if (!matched) continue;

    const name = matched[1]!;
    const url = matched[2]!;
    const isPush = matched[3] === 'push';

    if (!remoteMap.has(name)) {
      remoteMap.set(name, { name, url });
    }

    if (isPush) {
      remoteMap.get(name)!.pushUrl = url;
    }
  }

  return Array.from(remoteMap.values());
}

/**
 * 添加远程仓库
 * @param name - 远程名称
 * @param url - 远程 URL
 * @param options - Git 命令选项
 */
export async function addRemote(
  name: string,
  url: string,
  options: GitCommandOptions
): Promise<void> {
  await gitExecStrict(['remote', 'add', name, url], options);
}

/**
 * 删除远程仓库
 * @param name - 远程名称
 * @param options - Git 命令选项
 */
export async function removeRemote(name: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['remote', 'remove', name], options);
}

/**
 * 重命名远程仓库
 * @param oldName - 原远程名称
 * @param newName - 新远程名称
 * @param options - Git 命令选项
 */
export async function renameRemote(
  oldName: string,
  newName: string,
  options: GitCommandOptions
): Promise<void> {
  await gitExecStrict(['remote', 'rename', oldName, newName], options);
}

/**
 * 获取远程仓库 URL
 * @param name - 远程名称
 * @param options - Git 命令选项
 * @returns 远程 URL
 */
export async function getRemoteUrl(name: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExecStrict(['remote', 'get-url', name], options);
  return result.stdout;
}

/**
 * 设置远程仓库 URL
 * @param name - 远程名称
 * @param url - 新 URL
 * @param options - Git 命令选项
 */
export async function setRemoteUrl(
  name: string,
  url: string,
  options: GitCommandOptions
): Promise<void> {
  await gitExecStrict(['remote', 'set-url', name, url], options);
}

/**
 * 获取远程仓库信息
 * @param name - 远程名称
 * @param options - Git 命令选项
 * @returns 远程信息
 */
export async function getRemoteInfo(
  name: string,
  options: GitCommandOptions
): Promise<{ url: string; pushUrl?: string }> {
  // 不再解析 `remote show` 的英文输出（"Fetch URL:"/"Push URL:"）：
  // 该输出随 LOCALE 本地化，zh_CN 环境下解析不到 URL。
  // `remote get-url` 自 git 2.7 起可用，2.20.1 已支持。
  const urlResult = await gitExecStrict(['remote', 'get-url', name], options);
  const url = urlResult.stdout.trim();

  const pushResult = await gitExecStrict(['remote', 'get-url', '--push', name], options);
  const pushUrl = pushResult.stdout.trim();

  return { url, pushUrl: pushUrl && pushUrl !== url ? pushUrl : undefined };
}

/**
 * 列出仓库已配置的远程名
 * @param options - Git 命令选项
 * @returns 远程名列表（无远程或执行失败时为空）
 */
async function listRemoteNames(options: GitCommandOptions): Promise<string[]> {
  const result = await gitExec(['remote'], options);
  if (result.exitCode !== 0) return [];
  return result.stdout
    .split('\n')
    .map(name => name.trim())
    .filter(Boolean);
}

/**
 * 解析当前分支应使用的远程名：优先当前分支 upstream 所属远程，
 * 其次 origin（若存在），再次唯一配置的远程；无可用远程时返回 null。
 *
 * 不能假定远程一定叫 origin：fork 工作流常见 upstream/fork/gitlab 等命名，
 * 硬编码 origin 会让 fetch/pull/push 在无 origin 的仓库里必然失败。
 *
 * @param options - Git 命令选项
 * @returns 远程名称；无可用远程时返回 null
 */
export async function resolveCurrentRemote(options: GitCommandOptions): Promise<string | null> {
  const remoteNames = await listRemoteNames(options);
  if (remoteNames.length === 0) return null;

  const currentBranch = await resolveCurrentBranch(options);
  if (currentBranch !== 'HEAD') {
    try {
      const upstream = await getBranchUpstream(currentBranch, options);
      if (upstream && remoteNames.includes(upstream.remote)) {
        return upstream.remote;
      }
    } catch {
      // 解析 upstream 失败时走回退逻辑
    }
  }

  if (remoteNames.includes('origin')) return 'origin';
  if (remoteNames.length === 1) return remoteNames[0]!;
  return null;
}

/** Fetch 选项：远程/分支/裁剪/标签/全部远程/演练 */
export interface FetchOptions {
  /** 目标远程名（省略时按 upstream/origin 解析；all=true 时忽略） */
  remote?: string;
  /** 目标分支名（可选，需要与 remote 一起使用） */
  branch?: string;
  /** 删除远端已不存在的跟踪分支（--prune） */
  prune?: boolean;
  /** 同时获取标签（--tags） */
  tags?: boolean;
  /** 抓取全部远程（--all） */
  all?: boolean;
  /** 仅演练不实际更新引用（--dry-run） */
  dryRun?: boolean;
}

/**
 * 拉取远程更改（可选项版本）
 * @param options - Git 命令选项
 * @param opts - Fetch 选项
 */
export async function fetchWithOptions(
  options: GitCommandOptions,
  opts: FetchOptions = {}
): Promise<void> {
  const args: string[] = ['fetch'];
  if (opts.all) args.push('--all');
  if (opts.prune) args.push('--prune');
  if (opts.tags) args.push('--tags');
  if (opts.dryRun) args.push('--dry-run');

  if (opts.all) {
    if (opts.remote || opts.branch) throw new Error('fetch --all 不能同时指定 remote/branch');
    await gitExecStrict(args, options);
    return;
  }

  const targetRemote = opts.remote || await resolveCurrentRemote(options);
  if (!targetRemote) {
    const remoteNames = await listRemoteNames(options);
    if (remoteNames.length > 1) {
      await gitExecStrict([...args, '--all'], options);
      return;
    }
    // 保持与 git 自身一致的错误语义，便于上层归类为「远程仓库不存在」
    throw new Error("no such remote: no remote repository configured");
  }
  if (opts.branch) await gitExecStrict(args.concat(targetRemote, opts.branch), options);
  else await gitExecStrict(args.concat(targetRemote), options);
}

/**
 * 拉取远程更改
 * @param options - Git 命令选项
 * @param remote - 远程名称；省略时按当前分支 upstream 所属远程解析，
 *   无 upstream 且配置了多个远程时抓取全部远程
 * @param branch - 分支名称（默认远程配置的 refspec）
 * @param prune - 是否删除已不存在的远程跟踪分支（--prune）
 */
export async function fetch(
  options: GitCommandOptions,
  remote?: string,
  branch?: string,
  prune: boolean = false
): Promise<void> {
  await fetchWithOptions(options, {
    ...(remote ? { remote } : {}),
    ...(branch ? { branch } : {}),
    prune,
  });
}

/**
 * 拉取并合并
 * @param options - Git 命令选项
 * @param remote - 远程名称；省略时不传 remote，由 git 按当前分支 upstream 配置决定
 * @param branch - 分支名称（默认当前分支 upstream 的分支）
 */
export async function pull(
  options: GitCommandOptions,
  remote?: string,
  branch?: string
): Promise<void> {
  const args = ['pull', ...(remote ? [remote] : []), ...(branch ? [branch] : [])];
  await gitExecStrict(args, options);
}

/** Push 选项：远程/分支/upstream/标签/演练/强推租约 */
export interface PushOptions {
  /** 目标远程名 */
  remote?: string;
  /** 远端目标分支名 */
  branch?: string;
  /** 本地来源分支名（与 branch 不同时生成 refspec） */
  localBranch?: string;
  /** 使用 -u 设置 upstream（需要 branch 或 localBranch） */
  setUpstream?: boolean;
  /** true 推送所有标签（--tags）；字符串数组推送指定标签 */
  tags?: boolean | string[];
  /** 仅演练不实际推送（--dry-run） */
  dryRun?: boolean;
  /** 使用 --force-with-lease 推送（需调用方先确认） */
  forceWithLease?: boolean;
}

/**
 * 推送到远程（可选项版本）
 * 始终使用 --force-with-lease 而不是裸 --force；无显式目标且已配置 upstream 时
 * 仍直接交给 git 按 upstream 推送，保持原有行为。
 */
export async function pushWithOptions(
  options: GitCommandOptions,
  opts: PushOptions = {}
): Promise<void> {
  const tagNames = Array.isArray(opts.tags) ? opts.tags.filter(Boolean) : [];
  const pushAllTags = opts.tags === true;
  const hasExplicitTarget = Boolean(opts.remote || opts.branch || opts.localBranch || opts.setUpstream || pushAllTags || tagNames.length > 0);
  if (opts.setUpstream && !opts.branch && !opts.localBranch) {
    throw new Error('设置 upstream 时必须指定分支');
  }

  const baseFlags: string[] = [];
  if (opts.dryRun) baseFlags.push('--dry-run');
  if (opts.forceWithLease) baseFlags.push('--force-with-lease');

  if (!hasExplicitTarget) {
    const currentBranch = await resolveCurrentBranch(options);
    if (currentBranch !== 'HEAD') {
      try {
        const upstream = await getBranchUpstream(currentBranch, options);
        if (upstream) {
          await gitExecStrict(['push', ...baseFlags], options);
          return;
        }
      } catch {
        // 忽略解析失败，走远程回退
      }
    }
  }

  let targetRemote = opts.remote;
  if (!targetRemote) {
    targetRemote = await resolveCurrentRemote(options) ?? undefined;
    if (!targetRemote) {
      throw new Error('no such remote: no remote repository configured');
    }
  }

  const args = ['push', ...baseFlags];
  if (opts.setUpstream) args.push('-u');
  if (pushAllTags) args.push('--tags');
  args.push(targetRemote);
  const remoteBranch = opts.branch || opts.localBranch;
  const refspec = opts.branch && opts.localBranch && opts.localBranch !== opts.branch
    ? `${opts.localBranch}:${opts.branch}`
    : remoteBranch;
  if (refspec) args.push(refspec);
  for (const tag of tagNames) args.push(`refs/tags/${tag}`);
  await gitExecStrict(args, options);
}

/**
 * 推送到远程
 * @param options - Git 命令选项
 * @param remote - 远程名称；省略时按当前分支 upstream 解析，无 upstream 时回退 origin/唯一远程
 * @param branch - 分支名称（默认当前分支 upstream 的分支）
 * @param setUpstream - 是否用 `-u` 建立 upstream 跟踪关系（需同时指定 branch）
 */
export async function push(
  options: GitCommandOptions,
  remote?: string,
  branch?: string,
  setUpstream: boolean = false
): Promise<void> {
  await pushWithOptions(options, {
    ...(remote ? { remote } : {}),
    ...(branch ? { branch } : {}),
    ...(setUpstream ? { setUpstream: true } : {}),
  });
}

/**
 * 强制推送到远程（使用 --force-with-lease，可指定 dry-run 等）
 */
export async function forcePush(
  options: GitCommandOptions,
  remote?: string,
  branch?: string,
  extra: { dryRun?: boolean } = {}
): Promise<void> {
  await pushWithOptions(options, {
    ...(remote ? { remote } : {}),
    ...(branch ? { branch } : {}),
    ...(extra.dryRun ? { dryRun: true } : {}),
    forceWithLease: true,
  });
}

/**
 * 设置上游分支
 * @param options - Git 命令选项
 * @param remote - 远程名称（默认 origin）
 * @param branch - 分支名称（默认当前分支）
 */
export async function setUpstream(
  options: GitCommandOptions,
  remote: string = 'origin',
  branch?: string
): Promise<void> {
  const currentBranch = branch || await resolveCurrentBranch(options);
  await gitExecStrict(
    ['branch', `--set-upstream-to=${remote}/${currentBranch}`, currentBranch],
    options
  );
}


/** 分支同步状态（全部分支的 ahead/behind） */
export interface BranchSyncStatus {
  name: string;
  isRemote: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
}

/** 读取全部本地/远程分支的跟踪 ahead/behind 与最近一次 fetch 时间 */
export async function getBranchSyncStatuses(
  options: GitCommandOptions
): Promise<{ branches: BranchSyncStatus[]; lastFetchAt: number | null }> {
  const [refsResult, fetchAt] = await Promise.all([
    gitExec(
      ['for-each-ref', '--format=%(refname:short)\t%(upstream:short)\t%(upstream:track,nobracket)', 'refs/heads', 'refs/remotes'],
      options
    ),
    getLastFetchAt(options),
  ]);
  const branches: BranchSyncStatus[] = [];
  for (const line of refsResult.stdout.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    const name = parts[0] || '';
    if (!name || name.endsWith('/HEAD')) continue;
    const upstream = parts[1] || undefined;
    const track = parts[2] || '';
    const aheadMatch = /ahead (\d+)/.exec(track);
    const behindMatch = /behind (\d+)/.exec(track);
    branches.push({
      name,
      isRemote: false,
      ...(upstream ? { upstream } : {}),
      ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
      behind: behindMatch ? Number(behindMatch[1]) : 0,
    });
  }
  const localResult = await gitExec(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], options);
  const locals = new Set(localResult.stdout.split('\n').filter(Boolean));
  for (const branch of branches) branch.isRemote = !locals.has(branch.name);
  return { branches, lastFetchAt: fetchAt };
}

/**
 * 读取最近一次 fetch 的时间（.git/FETCH_HEAD 修改时间）
 * @param options Git 命令选项
 * @returns 毫秒时间戳；未 fetch 过或读取失败返回 null
 */
export async function getLastFetchAt(options: GitCommandOptions): Promise<number | null> {
  try {
    const gitDirResult = await gitExec(['rev-parse', '--git-dir'], options);
    if (gitDirResult.exitCode !== 0 || !gitDirResult.stdout.trim()) return null;
    const raw = gitDirResult.stdout.trim();
    const gitDir = isAbsolute(raw) ? raw : resolve(options.cwd, raw);
    const info = await stat(join(gitDir, 'FETCH_HEAD'));
    return Number.isFinite(info.mtimeMs) ? info.mtimeMs : null;
  } catch {
    return null;
  }
}
