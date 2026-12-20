import { gitExec, gitExecStrict } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import { listWorktrees } from './worktree.js';
import { splitNul } from './paths.js';
import { GitError, type GitCommandOptions, type Branch } from './types.js';

/**
 * 判断分支简称是否为远程符号引用（如 refs/remotes/origin/HEAD 会显示为裸的 "origin"）
 * 通过远程 HEAD 的简称集合精确判定，避免误伤同名本地分支
 * @param name 分支简称
 * @param headAliases 远程 HEAD 简称集合
 * @returns 是远程符号引用返回 true
 */
function isRemoteHeadAlias(name: string, headAliases: Set<string>): boolean {
  return headAliases.has(name);
}

/**
 * 获取所有分支列表
 * @param options - Git 命令选项
 * @returns 分支列表
 */
export async function listBranches(options: GitCommandOptions): Promise<Branch[]> {
  // 四次查询互不依赖，并行执行：分支列表、当前分支、远程 HEAD 别名、ahead/behind。
  // ahead/behind 用一次 for-each-ref 取全部本地分支的上游差距，
  // 不再逐分支 spawn `git rev-list --count`（分支多时首屏会慢上几秒）。
  const [result, currentBranch, remotesResult, remoteNamesResult, tracks, worktrees] = await Promise.all([
    gitExecStrict('branch -a --format=%(refname:short)%09%(objectname:short)%09%(subject)', options),
    getCurrentBranch(options),
    gitExec(['for-each-ref', '--format=%(refname)%09%(refname:short)', 'refs/remotes'], options).catch(() => null),
    gitExec(['remote'], options).catch(() => null),
    gitExec(
      ['for-each-ref', '--format=%(refname:short)%09%(upstream:track,nobracket)%09%(upstream:short)', 'refs/heads'],
      options,
    )
      .then((trackResult) => parseBranchTracks(trackResult.stdout))
      .catch(() => new Map<string, BranchTrack>()),
    // worktree 列表失败不影响分支列表展示，仅缺少检出位置信息
    listWorktrees(options).catch(() => []),
  ]);

  // 本地分支 → 检出它的 worktree 路径（branch 为 refs/heads/<name>，detached 为 null）
  const worktreeByBranch = new Map<string, string>();
  for (const worktree of worktrees) {
    if (!worktree.branch || !worktree.branch.startsWith('refs/heads/')) continue;
    worktreeByBranch.set(worktree.branch.slice('refs/heads/'.length), worktree.path);
  }

  const branches: Branch[] = [];
  const seen = new Set<string>();

  // 远程名与远程跟踪分支映射：远程名本身可能包含 `/`，不能按第一个 / 切分
  const remoteNames = (remoteNamesResult?.stdout ?? '')
    .split('\n')
    .map((name) => name.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const remoteByShortName = new Map<string, string>();
  // 远程 HEAD 简称集合：refs/remotes/origin/HEAD → "origin"（远程名含 / 时同样适用）
  const headAliases = new Set<string>();
  for (const line of (remotesResult?.stdout ?? '').split('\n')) {
    if (!line.trim()) continue;
    const separator = line.indexOf('\t');
    if (separator <= 0) continue;
    const fullRef = line.slice(0, separator).trim();
    const shortName = line.slice(separator + 1).trim();
    if (!shortName) continue;
    if (fullRef.endsWith('/HEAD')) {
      headAliases.add(shortName);
      continue;
    }
    const matchedRemote = remoteNames.find((remote) => shortName.startsWith(`${remote}/`));
    const remote = matchedRemote ?? shortName.split('/')[0];
    if (remote) remoteByShortName.set(shortName, remote);
  }

  // 解析 git branch 输出（用制表符分隔：分支名与 subject 都可能包含 `|`）
  if (result.stdout) {
    for (const line of result.stdout.split('\n')) {
      if (!line.trim()) continue;

      const firstTab = line.indexOf('\t');
      const secondTab = firstTab >= 0 ? line.indexOf('\t', firstTab + 1) : -1;
      if (firstTab <= 0 || secondTab < 0) continue;
      const name = line.slice(0, firstTab);
      const commit = line.slice(firstTab + 1, secondTab);
      const message = line.slice(secondTab + 1);
      if (!name) continue;
      // 跳过远程符号引用：git 会把 refs/remotes/<remote>/HEAD 简称为裸的 <remote>
      // （例如 "origin"），它不是真实分支，显示出来会误导
      if (isRemoteHeadAlias(name, headAliases)) continue;

      const isCurrent = name === currentBranch;
      const isRemote = remoteByShortName.has(name);
      const remote = isRemote ? remoteByShortName.get(name) : undefined;
      
      // 上游差距（单次 for-each-ref 的结果）
      const track = tracks.get(name);

      branches.push({
        name,
        isCurrent,
        isRemote,
        remote,
        upstream: !isRemote ? track?.upstream : undefined,
        worktreePath: !isRemote ? worktreeByBranch.get(name) : undefined,
        commit,
        message,
        hasUnpushed: (track?.unpushedCount ?? 0) > 0,
        unpushedCount: track?.unpushedCount ?? 0,
        hasUnpulled: (track?.unpulledCount ?? 0) > 0,
        unpulledCount: track?.unpulledCount ?? 0,
      });
      seen.add(name);
    }
  }

  // 处理没有提交的分支（orphan branch）
  // 当分支没有任何提交时，git branch 不会显示它，但 HEAD 可能指向它
  if (currentBranch && !seen.has(currentBranch) && !currentBranch.startsWith('HEAD')) {
    // 从 HEAD 文件读取分支信息
    const headContent = await gitExec('symbolic-ref HEAD', options);
    if (headContent.stdout) {
      branches.unshift({
        name: currentBranch,
        isCurrent: true,
        isRemote: false,
        upstream: tracks.get(currentBranch)?.upstream,
        worktreePath: worktreeByBranch.get(currentBranch),
        commit: undefined,
        message: undefined,
        hasUnpushed: false,
        unpushedCount: 0,
      });
    }
  }

  return branches;
}

/** 单个分支的上游差距（ahead = 未推送，behind = 未拉取）与上游简称 */
type BranchTrack = {
  unpushedCount: number;
  unpulledCount: number;
  upstream?: string;
};

/**
 * 解析 `for-each-ref --format=%(refname:short)%09%(upstream:track,nobracket)%09%(upstream:short)` 的输出
 * @param stdout 形如 `main|ahead 2, behind 1|origin/main` 的多行文本（无上游时后两列为空）
 * @returns 本地分支名 → ahead/behind 数量与 upstream 简称
 */
function parseBranchTracks(stdout: string): Map<string, BranchTrack> {
  const tracks = new Map<string, BranchTrack>();
  for (const line of stdout.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    const name = parts[0];
    if (!name) continue;
    const track = parts[1] ?? '';
    // 兼容旧格式（仅两列？第三列可能不存在于异常输出），空值保留为 undefined
    const upstream = parts[2]?.trim() || undefined;
    const ahead = /ahead (\d+)/.exec(track);
    const behind = /behind (\d+)/.exec(track);
    const unpushedCount = ahead ? Number(ahead[1]) : 0;
    const unpulledCount = behind ? Number(behind[1]) : 0;
    // 即使没有 ahead/behind 差距也要记录 upstream，供分支更新菜单/上游解析使用
    if (unpushedCount > 0 || unpulledCount > 0 || upstream) {
      tracks.set(name, { unpushedCount, unpulledCount, upstream });
    }
  }
  return tracks;
}

/**
 * 获取当前分支名称
 * @param options - Git 命令选项
 * @returns 当前分支名称
 */
export async function getCurrentBranch(options: GitCommandOptions): Promise<string> {
  return resolveCurrentBranch(options);
}

/**
 * 创建新分支
 * @param name - 分支名称
 * @param options - Git 命令选项
 * @param startPoint - 起点引用（如提交 sha），指定后从该起点创建；
 *   省略时行为不变（基于当前 HEAD）
 */
export async function createBranch(
  name: string,
  options: GitCommandOptions,
  startPoint?: string
): Promise<void> {
  const args = startPoint ? ['branch', name, startPoint] : ['branch', name];
  await gitExecStrict(args, options);
}

/**
 * 删除分支
 * @param name - 分支名称
 * @param options - Git 命令选项
 * @param force - 是否强制删除
 */
export async function deleteBranch(name: string, options: GitCommandOptions, force = false): Promise<void> {
  const flag = force ? '-D' : '-d';
  await gitExecStrict(['branch', flag, name], options);
}

/**
 * 判断本地分支是否精确存在（防 glob 模式误匹配）
 *
 * git branch --list <pattern> 会把参数当 glob 模式匹配（如 feat* 会命中
 * feature/login），因此这里不向 --list 传分支名，而是列出全部本地分支后
 * 做精确相等比对
 * @param name - 分支名称
 * @param options - Git 命令选项
 * @returns 是否存在同名本地分支
 */
export async function localBranchExists(name: string, options: GitCommandOptions): Promise<boolean> {
  const result = await gitExecStrict(['branch', '--list', '--format=%(refname:short)'], options);
  return result.stdout.split('\n').some((line) => line === name);
}

/**
 * 判断分支是否已合并到 HEAD（merge-base 祖先判定）
 * @param branch - 分支名称
 * @param options - Git 命令选项
 * @returns 已合并返回 true，未合并返回 false
 * @throws GitError 分支不存在等其他非 0 退出码时抛出
 */
export async function isBranchMerged(branch: string, options: GitCommandOptions): Promise<boolean> {
  const result = await gitExec(['merge-base', '--is-ancestor', branch, 'HEAD'], options);

  // exit 0 = 是 HEAD 祖先（已合并）；exit 1 = 不是祖先（未合并，属正常语义而非执行失败）
  if (result.exitCode === 0) {
    return true;
  }
  if (result.exitCode === 1) {
    return false;
  }

  // 其他非 0 退出码（如分支不存在 exit 128）按执行失败抛错
  throw new GitError(
    `Git 命令执行失败: merge-base --is-ancestor ${branch} HEAD\n${result.stderr}`,
    result
  );
}

/**
 * 删除远程分支
 * @param remote - 远程仓库名称（如 origin）
 * @param name - 远程分支名称（远程名首段之后的剩余部分）
 * @param options - Git 命令选项
 */
export async function deleteRemoteBranch(
  remote: string,
  name: string,
  options: GitCommandOptions
): Promise<void> {
  await gitExecStrict(['push', remote, '--delete', name], options);
}

/**
 * 获取引用指向的提交哈希（删除分支前捕获还原数据用）
 * @param ref - 引用名（本地分支传 refs/heads/<name>，远程跟踪引用传 <remote>/<name>）
 * @param options - Git 命令选项
 * @returns 完整提交哈希
 * @throws GitError 引用不存在等执行失败时抛出（调用方据此中止删除，保证拿不到还原数据就不删）
 */
export async function getBranchTip(ref: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExecStrict(['rev-parse', ref], options);
  return result.stdout;
}

/**
 * 获取本地分支的上游跟踪信息
 *
 * 不用 `rev-parse @{upstream}` 后匹配本地化错误文本来判断「未配置上游」：
 * 中英文以外的 git locale 下错误文案不同，会误抛异常。
 * 改用 `for-each-ref` 只读取 refs/heads/<branch> 的上游字段，未配置时输出为空，
 * 结果与 locale 无关（Git 2.20 起支持 upstream:short / upstream:remotename）。
 *
 * @param branch - 本地分支名称
 * @param options - Git 命令选项
 * @returns 上游 {remote, branch}；未配置上游或无法解析时返回 null
 * @throws GitError 读取引用失败时抛出
 */
export async function getBranchUpstream(
  branch: string,
  options: GitCommandOptions
): Promise<{ remote: string; branch: string } | null> {
  const result = await gitExecStrict(
    [
      'for-each-ref',
      '--format=%(upstream:short)%09%(upstream:remotename)',
      `refs/heads/${branch}`,
    ],
    options
  );

  const line = result.stdout.split('\n').find((entry) => entry.trim().length > 0) ?? '';
  const [upstream = '', remoteName = ''] = line.split('\t');
  const upstreamName = upstream.trim();
  const remote = remoteName.trim();
  if (!upstreamName) return null;

  // 远程名本身可能包含 `/`（如 a/b），用 upstream:remotename 精确剥离前缀
  if (remote) {
    const prefix = `${remote}/`;
    if (upstreamName.startsWith(prefix) && upstreamName.length > prefix.length) {
      return { remote, branch: upstreamName.slice(prefix.length) };
    }
  }
  // 兜底：按第一个 `/` 切分（remote 含 `/` 时依赖上面的精确匹配）
  const sepIndex = upstreamName.indexOf('/');
  if (sepIndex <= 0 || sepIndex === upstreamName.length - 1) {
    return null;
  }
  return { remote: upstreamName.slice(0, sepIndex), branch: upstreamName.slice(sepIndex + 1) };
}

/**
 * 判断是否存在其他本地分支跟踪同一上游（判定 tracking 分支是否可删）
 * @param branch - 待判定的本地分支（扫描时排除自身）
 * @param upstream - 上游引用简称（remote/branch 形式，如 origin/dev）
 * @param options - Git 命令选项
 * @returns 排除自身后存在分支跟踪同一上游时返回 true
 */
export async function hasOtherLocalBranchTracking(
  branch: string,
  upstream: string,
  options: GitCommandOptions
): Promise<boolean> {
  const result = await gitExecStrict(
    ['for-each-ref', 'refs/heads', '--format=%(refname:short)%09%(upstream:short)'],
    options
  );

  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;
    const [name, trackedUpstream] = line.split('\t');
    if (name && name !== branch && trackedUpstream === upstream) {
      return true;
    }
  }
  return false;
}

/**
 * 设置本地分支的上游跟踪关系（还原分支时恢复 upstream）
 * @param branch - 本地分支名称
 * @param upstream - 上游引用（remote/branch 形式，如 origin/dev）
 * @param options - Git 命令选项
 */
export async function setBranchUpstream(
  branch: string,
  upstream: string,
  options: GitCommandOptions
): Promise<void> {
  await gitExecStrict(['branch', `--set-upstream-to=${upstream}`, branch], options);
}

/**
 * 重命名分支
 * @param oldName - 原分支名称
 * @param newName - 新分支名称
 * @param options - Git 命令选项
 */
export async function renameBranch(oldName: string, newName: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['branch', '-m', oldName, newName], options);
}

/**
 * 切换分支
 * @param branch - 分支名称
 * @param options - Git 命令选项
 */
export async function checkout(branch: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['checkout', branch], options);
}

/**
 * 创建并切换到新分支
 * @param branch - 分支名称
 * @param options - Git 命令选项
 * @param startPoint - 起点引用（如提交 sha），指定后从该起点创建；
 *   省略时行为不变（基于当前 HEAD）
 */
export async function checkoutNew(
  branch: string,
  options: GitCommandOptions,
  startPoint?: string
): Promise<void> {
  const args = startPoint ? ['checkout', '-b', branch, startPoint] : ['checkout', '-b', branch];
  await gitExecStrict(args, options);
}

/**
 * 合并分支
 * @param branch - 要合并的分支名称
 * @param options - Git 命令选项
 */
export async function merge(branch: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['merge', branch], options);
}

/**
 * 变基到指定分支
 * @param branch - 目标分支名称
 * @param options - Git 命令选项
 */
export async function rebase(branch: string, options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['rebase', branch], options);
}

/**
 * 中止变基
 * @param options - Git 命令选项
 */
export async function rebaseAbort(options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['rebase', '--abort'], options);
}

/**
 * 继续变基（解决冲突后）
 * @param options - Git 命令选项
 */
export async function rebaseContinue(options: GitCommandOptions): Promise<void> {
  // 无 TTY 环境（扩展服务/自动化测试）下给编辑器走 true，避免 `rebase --continue` 停在提交信息
  await gitExecStrict(['rebase', '--continue'], {
    ...options,
    env: {
      ...options.env,
      GIT_EDITOR: 'true',
      GIT_SEQUENCE_EDITOR: 'true',
    },
  });
}

/**
 * 获取分支差异（与主分支比较）
 * @param branch - 分支名称
 * @param base - 基准分支（默认 main/master）
 * @param options - Git 命令选项
 * @returns 差异文件列表
 */
export async function getBranchDiff(
  branch: string,
  base: string,
  options: GitCommandOptions
): Promise<string[]> {
  // -z 避免含空格/中文的路径被转义或按行拆断
  const result = await gitExecStrict(['diff', '--name-only', '-z', `${base}...${branch}`], options);
  return result.stdout ? splitNul(result.stdout).filter(Boolean) : [];
}

/**
 * 获取当前 Git 作者的名称与邮箱（git config user.name / user.email）
 * @param options - Git 命令选项
 * @returns 作者信息；未配置时对应字段为空字符串
 */
export async function getCurrentAuthor(
  options: GitCommandOptions
): Promise<{ name: string; email: string }> {
  const name = await gitExec('config user.name', options).catch(() => null);
  const email = await gitExec('config user.email', options).catch(() => null);
  return {
    name: (name?.stdout ?? '').trim(),
    email: (email?.stdout ?? '').trim(),
  };
}

/**
 * 姓名标准化用的两段式模式：两个单词由标点或空白分隔（对齐 IDEA VcsUserUtil.NAME_PATTERN）
 * 使用显式字符类代替 \p{Punct}，兼容当前编译目标
 */
const NAME_PATTERN = /^(\w+)[!-/:-@[-`{-~\s](\w+)$/;

/** 可打印 ASCII 判定（对齐 IDEA PRINTABLE_ASCII_PATTERN） */
const PRINTABLE_ASCII = /^[ -~]*$/;

/**
 * 取姓名中的「名 姓」两段（仅当恰好两个单词时成立）
 * @param name 原始姓名
 * @returns 两段姓名，或 null 表示不适用
 */
function getFirstAndLastName(name: string): [string, string] | null {
  const m = NAME_PATTERN.exec(name);
  return m ? [m[1], m[2]] : null;
}

/**
 * 姓名转小写（仅对纯可打印 ASCII 生效，中文等保持原样）
 * @param name 姓名
 * @returns 小写后的姓名
 */
function nameToLowerCase(name: string): string {
  return PRINTABLE_ASCII.test(name) ? name.toLowerCase() : name;
}

/**
 * 姓名标准化：两段式姓名统一为「名 姓」小写，其余整体小写
 * 用于容忍「Zhang San」「zhang.san」「zhang-s#an」等写法差异
 * @param name 姓名
 * @returns 标准化后的姓名
 */
function getNameInStandardForm(name: string): string {
  const pair = getFirstAndLastName(name);
  if (pair) return `${pair[0].toLowerCase()} ${pair[1].toLowerCase()}`;
  return nameToLowerCase(name);
}

/**
 * 从邮箱取用户名部分（@ 之前）
 * @param email 邮箱
 * @returns 用户名部分；无 @ 时返回 null
 */
function getNameFromEmail(email: string): string | null {
  const at = email.indexOf('@');
  return at > 0 ? email.slice(0, at) : null;
}

/** 一位作者（姓名 + 邮箱） */
interface Author {
  name: string;
  email: string;
}

/**
 * 导入所有提交作者并按姓名标准化建立索引
 * 同时建立「邮箱用户名部分 → 作者」索引，用于容忍姓名写法差异
 * @param commits 提交作者列表（每条含 name/email）
 * @returns 按标准化姓名与邮箱用户名索引的作者集合
 */
function buildAuthorIndex(commits: Author[]): {
  byName: Map<string, Author[]>;
  byEmailName: Map<string, Author[]>;
} {
  const byName = new Map<string, Author[]>();
  const byEmailName = new Map<string, Author[]>();
  const push = (map: Map<string, Author[]>, key: string, value: Author): void => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const commit of commits) {
    if (commit.name) push(byName, getNameInStandardForm(commit.name), commit);
    const emailName = getNameFromEmail(commit.email);
    if (emailName) push(byEmailName, getNameInStandardForm(emailName), commit);
  }
  return { byName, byEmailName };
}

/**
 * 按姓名解析出「可能是我」的作者集合（对齐 IDEA resolveUserName）
 * 姓名标准化后在姓名索引与邮箱用户名索引中都查一遍并取并集
 * @param name 姓名或邮箱用户名
 * @param index 全部作者索引
 * @returns 匹配到的作者集合
 */
function resolveUsersByName(
  name: string,
  index: { byName: Map<string, Author[]>; byEmailName: Map<string, Author[]> },
): Author[] {
  const key = getNameInStandardForm(name);
  return [...(index.byName.get(key) ?? []), ...(index.byEmailName.get(key) ?? [])];
}

/**
 * 构造当前用户可能对应的作者集合（对齐 IDEA VcsLogUserResolver.resolveCurrentUser）
 * ① 用配置姓名解析出的作者集合
 * ② 再用邮箱用户名解析；结果要过滤掉同名不同人——
 *    只保留邮箱出现在 ① 集合中的候选（如 ivan@ivanov.com 与 ivan@petrov.com 不是同一人）
 * @param current 当前 Git 配置的作者
 * @param index 全部作者索引
 * @returns 可能属于当前用户的作者集合
 */
function resolveCurrentUsers(
  current: Author,
  index: { byName: Map<string, Author[]>; byEmailName: Map<string, Author[]> },
): Set<string> {
  const result = new Set<string>();
  const usersByName = current.name ? resolveUsersByName(current.name, index) : [];
  for (const user of usersByName) result.add(`${user.name}\u0000${user.email.toLowerCase()}`);

  const emailName = getNameFromEmail(current.email);
  if (emailName) {
    const knownEmails = new Set(usersByName.map(u => u.email.toLowerCase()));
    for (const candidate of resolveUsersByName(emailName, index)) {
      // 同名不同人过滤：候选邮箱必须在姓名匹配出的邮箱集合内
      if (knownEmails.has(candidate.email.toLowerCase())) {
        result.add(`${candidate.name}\u0000${candidate.email.toLowerCase()}`);
      }
    }
  }
  return result;
}

/**
 * 找出「我的分支」：分支的独有提交全部由当前作者创作，且至少有一条独有提交
 * 独有提交指该分支相对其他本地分支独有的提交（对齐 IDEA Show My Branches 语义）
 * 本地与远程分支都参与判定；远程分支按 upstream 归属关系独立计算
 * @param options - Git 命令选项
 * @returns 属于当前作者的分支名列表（本地为短名，远程为 remote/name 形式）
 */
export async function findMyBranches(options: GitCommandOptions): Promise<string[]> {
  const current = await getCurrentAuthor(options);
  if (!current.email && !current.name) return [];

  // 本地分支（严格 refs/heads）与远程分支（refs/remotes，排除 */HEAD）
  const branchResult = await gitExec(
    ['for-each-ref', '--format=%(refname:short)%09%(refname)%09%(objectname)', 'refs/heads', 'refs/remotes'],
    options
  );
  const local: Array<{ name: string; ref: string; tip: string }> = [];
  const remote: Array<{ name: string; ref: string; tip: string }> = [];
  for (const line of (branchResult.stdout ?? '').split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [shortName = '', fullRef = '', tip = ''] = parts;
    if (!shortName || !fullRef || !tip) continue;
    if (fullRef.startsWith('refs/heads/')) local.push({ name: shortName, ref: fullRef, tip });
    else if (fullRef.startsWith('refs/remotes/') && !fullRef.endsWith('/HEAD')) {
      remote.push({ name: shortName, ref: fullRef, tip });
    }
  }
  if (local.length === 0 && remote.length === 0) return [];

  // 一次 `git log --branches --remotes --topo-order` 拉全部提交的父关系与作者，
  // 在内存里用位掩码反向传播「哪些分支可达该提交」，替代逐分支 spawn `git log --not`。
  // `--topo-order` 保证子提交先于父提交出现，掩码从 tip 向根方向累积即可。
  const graphResult = await gitExec(
    ['log', '--topo-order', '--format=%H%x09%P%x09%ae%x09%an', '--branches', '--remotes'],
    options
  ).catch(() => null);
  if (!graphResult || graphResult.exitCode !== 0) return [];

  // 收集仓库全部提交作者，用于姓名/邮箱口径匹配（保留 --all 口径，含标签上的历史）
  const allAuthorsResult = await gitExec(
    ['log', '--all', '--format=%ae%n%an'],
    options
  ).catch(() => null);
  const authorLines = (allAuthorsResult?.stdout ?? '').split('\n').map(l => l.trim()).filter(Boolean);
  const allAuthors: Author[] = [];
  for (let i = 0; i < authorLines.length; i += 2) {
    allAuthors.push({ email: authorLines[i] ?? '', name: authorLines[i + 1] ?? '' });
  }
  const index = buildAuthorIndex(allAuthors);
  // 当前用户可能对应的作者集合（姓名/邮箱两种口径，已过滤同名不同人）
  const meKeySet = resolveCurrentUsers(current, index);

  interface GraphNode {
    parents: string[];
    authorKey: string;
    mask: bigint;
  }
  const nodes = new Map<string, GraphNode>();
  const order: string[] = [];
  for (const line of graphResult.stdout.split('\n')) {
    if (!line) continue;
    const tab1 = line.indexOf('\t');
    const tab2 = tab1 >= 0 ? line.indexOf('\t', tab1 + 1) : -1;
    const tab3 = tab2 >= 0 ? line.indexOf('\t', tab2 + 1) : -1;
    if (tab1 <= 0 || tab2 < 0 || tab3 < 0) continue;
    const hash = line.slice(0, tab1);
    const parents = line.slice(tab1 + 1, tab2).split(' ').filter(Boolean);
    const email = line.slice(tab2 + 1, tab3);
    const name = line.slice(tab3 + 1);
    nodes.set(hash, {
      parents,
      authorKey: `${name}\u0000${email.toLowerCase()}`,
      mask: 0n,
    });
    order.push(hash);
  }

  // 给每个 ref 分配一个位：本地分支在前，远程分支在后
  const refs = [...local, ...remote];
  refs.forEach((entry, bit) => {
    const node = nodes.get(entry.tip);
    if (node) node.mask |= (1n << BigInt(bit));
  });

  // 子 → 父传播可达分支位集合
  for (const hash of order) {
    const node = nodes.get(hash)!;
    if (node.mask === 0n) continue;
    for (const parent of node.parents) {
      const parentNode = nodes.get(parent);
      if (parentNode) parentNode.mask |= node.mask;
    }
  }

  const localCount = local.length;
  const remoteMask = ((1n << BigInt(remote.length)) - 1n) << BigInt(localCount);
  const bitIndex = (single: bigint): number => single.toString(2).length - 1;
  const stats = refs.map(() => ({ count: 0, allMine: true }));
  const mark = (bit: number, mine: boolean): void => {
    const stat = stats[bit]!;
    stat.count += 1;
    if (!mine) stat.allMine = false;
  };

  for (const node of nodes.values()) {
    const { mask } = node;
    if (mask === 0n) continue;
    const mine = meKeySet.has(node.authorKey);
    // 本地分支：相对其他本地分支与全部远程分支独有（仅该位被置位）
    if ((mask & (mask - 1n)) === 0n) {
      const bit = bitIndex(mask);
      if (bit < localCount) mark(bit, mine);
    }
    // 远程分支：仅与其他远程分支比较（忽略本地分支位）
    const remoteBits = mask & remoteMask;
    if (remoteBits !== 0n && (remoteBits & (remoteBits - 1n)) === 0n) {
      mark(bitIndex(remoteBits), mine);
    }
  }

  const result: string[] = [];
  refs.forEach((entry, bit) => {
    const stat = stats[bit]!;
    if (stat.count > 0 && stat.allMine) result.push(entry.name);
  });
  return result;
}
