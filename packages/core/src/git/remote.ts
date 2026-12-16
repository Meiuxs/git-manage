import { gitExec, gitExecStrict } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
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
 * 拉取远程更改
 * @param options - Git 命令选项
 * @param remote - 远程名称（默认 origin）
 * @param branch - 分支名称（默认当前分支）
 * @param prune - 是否删除已不存在的远程跟踪分支（--prune）
 */
export async function fetch(
  options: GitCommandOptions,
  remote: string = 'origin',
  branch?: string,
  prune: boolean = false
): Promise<void> {
  const args = [
    'fetch',
    ...(prune ? ['--prune'] : []),
    remote,
    ...(branch ? [branch] : []),
  ];
  await gitExecStrict(args, options);
}

/**
 * 拉取并合并
 * @param options - Git 命令选项
 * @param remote - 远程名称（默认 origin）
 * @param branch - 分支名称（默认当前分支）
 */
export async function pull(
  options: GitCommandOptions,
  remote: string = 'origin',
  branch?: string
): Promise<void> {
  const args = ['pull', remote, ...(branch ? [branch] : [])];
  await gitExecStrict(args, options);
}

/**
 * 推送到远程
 * @param options - Git 命令选项
 * @param remote - 远程名称（默认 origin）
 * @param branch - 分支名称（默认当前分支）
 * @param setUpstream - 是否用 `-u` 建立 upstream 跟踪关系（需同时指定 branch）
 */
export async function push(
  options: GitCommandOptions,
  remote: string = 'origin',
  branch?: string,
  setUpstream: boolean = false
): Promise<void> {
  // `-u` 只对显式分支有意义：`git push -u origin` 无法确定要跟踪哪个分支
  if (setUpstream && !branch) throw new Error('设置 upstream 时必须指定分支');
  const args = ['push', ...(setUpstream ? ['-u'] : []), remote, ...(branch ? [branch] : [])];
  await gitExecStrict(args, options);
}

/**
 * 强制推送到远程
 * @param options - Git 命令选项
 * @param remote - 远程名称（默认 origin）
 * @param branch - 分支名称（默认当前分支）
 */
export async function forcePush(
  options: GitCommandOptions,
  remote: string = 'origin',
  branch?: string
): Promise<void> {
  const args = ['push', '--force', remote, ...(branch ? [branch] : [])];
  await gitExecStrict(args, options);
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
