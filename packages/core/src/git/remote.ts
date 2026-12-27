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
  const targetRemote = remote ?? await resolveCurrentRemote(options);
  if (!targetRemote) {
    const remoteNames = await listRemoteNames(options);
    if (remoteNames.length > 1) {
      await gitExecStrict(['fetch', ...(prune ? ['--prune'] : []), '--all'], options);
      return;
    }
    // 保持与 git 自身一致的错误语义，便于上层归类为「远程仓库不存在」
    throw new Error("no such remote: no remote repository configured");
  }
  const args = [
    'fetch',
    ...(prune ? ['--prune'] : []),
    targetRemote,
    ...(branch ? [branch] : []),
  ];
  await gitExecStrict(args, options);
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
  // `-u` 只对显式分支有意义：`git push -u origin` 无法确定要跟踪哪个分支
  if (setUpstream && !branch) throw new Error('设置 upstream 时必须指定分支');

  let targetRemote = remote;
  if (!targetRemote) {
    if (!branch && !setUpstream) {
      // 无任何显式参数：若有 upstream，直接交给 git 按 upstream（远程名与分支名都可不同）
      const currentBranch = await resolveCurrentBranch(options);
      if (currentBranch !== 'HEAD') {
        try {
          const upstream = await getBranchUpstream(currentBranch, options);
          if (upstream) {
            await gitExecStrict(['push'], options);
            return;
          }
        } catch {
          // 忽略解析失败，走远程回退
        }
      }
    }
    targetRemote = await resolveCurrentRemote(options) ?? undefined;
    if (!targetRemote) {
      throw new Error('no such remote: no remote repository configured');
    }
  }

  const args = ['push', ...(setUpstream ? ['-u'] : []), targetRemote, ...(branch ? [branch] : [])];
  await gitExecStrict(args, options);
}

/**
 * 强制推送到远程
 * @param options - Git 命令选项
 * @param remote - 远程名称；省略时按当前分支 upstream 解析
 * @param branch - 分支名称（默认当前分支 upstream 的分支）
 */
export async function forcePush(
  options: GitCommandOptions,
  remote?: string,
  branch?: string
): Promise<void> {
  let targetRemote = remote;
  if (!targetRemote && !branch) {
    const currentBranch = await resolveCurrentBranch(options);
    if (currentBranch !== 'HEAD') {
      try {
        const upstream = await getBranchUpstream(currentBranch, options);
        if (upstream) {
          // 优先使用 --force-with-lease：远端在本地 fetch 之后被他人更新时拒绝覆盖，避免静默丢失提交
          await gitExecStrict(['push', '--force-with-lease'], options);
          return;
        }
      } catch {
        // 忽略解析失败，走远程回退
      }
    }
  }
  if (!targetRemote) {
    targetRemote = await resolveCurrentRemote(options) ?? undefined;
    if (!targetRemote) {
      throw new Error('no such remote: no remote repository configured');
    }
  }
  // 与 upstream 路径一致：用 --force-with-lease 替代裸 --force，强推前校验远端未被他人推进
  const args = ['push', '--force-with-lease', targetRemote, ...(branch ? [branch] : [])];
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
