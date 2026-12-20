import { gitExec, gitExecStrict } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import { listWorktrees } from './worktree.js';
import { splitNul } from './paths.js';
import { GitError, type GitCommandOptions, type Branch } from './types.js';

/** 单个本地分支的上游差距（ahead = 未推送，behind = 未拉取） */
type BranchTrack = {
  unpushedCount: number;
  unpulledCount: number;
};

/** ahead/behind 结果缓存上限（按仓库 + ref 快照指纹命中） */
const TRACK_CACHE_LIMIT = 4;
/** 仓库 refs 快照 → 本地分支 ahead/behind 缓存 */
const trackCache = new Map<string, Map<string, BranchTrack>>();

/**
 * 从 base for-each-ref 输出里按制表符切出固定数量字段与剩余文本
 * @param line 单行输出
 * @param fixedCount 固定字段数
 * @returns 固定字段数组（最后一项为剩余文本）；字段不足返回 null
 */
function splitTabFields(line: string, fixedCount: number): string[] | null {
  const fields: string[] = [];
  let pos = 0;
  for (let i = 0; i < fixedCount; i += 1) {
    const tab = line.indexOf('\t', pos);
    if (tab < 0) return null;
    fields.push(line.slice(pos, tab));
    pos = tab + 1;
  }
  fields.push(line.slice(pos));
  return fields;
}

/**
 * 解析 `for-each-ref --format=%(refname:short)%09%(upstream:track,nobracket) refs/heads` 的输出
 * @param stdout 多行文本（无差距的分支不会写入，按 0 处理）
 * @returns 本地分支名 → ahead/behind 数量
 */
function parseBranchTracks(stdout: string): Map<string, BranchTrack> {
  const tracks = new Map<string, BranchTrack>();
  for (const line of stdout.split('\n')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const name = line.slice(0, tab);
    const track = line.slice(tab + 1);
    const ahead = /ahead (\d+)/.exec(track);
    const behind = /behind (\d+)/.exec(track);
    const unpushedCount = ahead ? Number(ahead[1]) : 0;
    const unpulledCount = behind ? Number(behind[1]) : 0;
    if (unpushedCount > 0 || unpulledCount > 0) {
      tracks.set(name, { unpushedCount, unpulledCount });
    }
  }
  return tracks;
}

/**
 * 读取本地分支 ahead/behind（带 refs 快照缓存）
 *
 * `%(upstream:track)` 需要为每个本地分支计算与上游的领先/落后提交数，
 * 数百分支时是最贵的分支列表步骤。缓存以完整 ref 列表（含各 ref oid 与上游）为 key：
 * 任何分支或远程引用变化都会生成新 key 自动失效，未变化时重复刷新不再执行该命令。
 * @param options Git 命令选项
 * @param refsFingerprint 来自 base for-each-ref 的完整输出
 * @returns 本地分支名 → ahead/behind
 */
async function readBranchTracks(
  options: GitCommandOptions,
  refsFingerprint: string,
): Promise<Map<string, BranchTrack>> {
  const cacheKey = `${options.cwd}\u0000${refsFingerprint}`;
  const cached = trackCache.get(cacheKey);
  if (cached) return cached;
  const trackResult = await gitExec(
    ['for-each-ref', '--format=%(refname:short)%09%(upstream:track,nobracket)', 'refs/heads'],
    options,
  ).catch(() => null);
  const tracks = parseBranchTracks(trackResult?.stdout ?? '');
  if (trackCache.size >= TRACK_CACHE_LIMIT) {
    const oldest = trackCache.keys().next().value;
    if (oldest !== undefined) trackCache.delete(oldest);
  }
  trackCache.set(cacheKey, tracks);
  return tracks;
}

/**
 * 获取所有分支列表
 *
 * 一次 `for-each-ref refs/heads refs/remotes` 同时拿到本地/远程分支、当前提交、
 * subject 与上游简称（替代 `branch -a` + 两次 `for-each-ref` + 当前分支判定），
 * 与 `git remote`、`worktree list`、`symbolic-ref` 并行；ahead/behind 单独走带缓存的查询。
 * @param options - Git 命令选项
 * @returns 分支列表
 */
export async function listBranches(options: GitCommandOptions): Promise<Branch[]> {
  const baseFormat = [
    '%(refname)',
    '%(refname:short)',
    '%(objectname:short)',
    '%(upstream:short)',
    '%(subject)',
  ].join('%09');
  const [baseResult, currentBranch, remotesResult, worktrees] = await Promise.all([
    gitExecStrict(['for-each-ref', `--format=${baseFormat}`, 'refs/heads', 'refs/remotes'], options),
    getCurrentBranch(options),
    gitExec(['remote'], options).catch(() => null),
    // worktree 列表失败不影响分支列表展示，仅缺少检出位置信息
    listWorktrees(options).catch(() => []),
  ]);
  const tracks = await readBranchTracks(options, baseResult.stdout);

  // 本地分支 → 检出它的 worktree 路径（branch 为 refs/heads/<name>，detached 为 null）
  const worktreeByBranch = new Map<string, string>();
  for (const worktree of worktrees) {
    if (!worktree.branch || !worktree.branch.startsWith('refs/heads/')) continue;
    worktreeByBranch.set(worktree.branch.slice('refs/heads/'.length), worktree.path);
  }

  const branches: Branch[] = [];
  const seen = new Set<string>();

  // 远程名本身可能包含 `/`，不能按第一个 / 切分；按名称长度降序做最长前缀匹配
  const remoteNames = (remotesResult?.stdout ?? '')
    .split('\n')
    .map((name) => name.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  for (const line of (baseResult.stdout ?? '').split('\n')) {
    if (!line.trim()) continue;
    const fields = splitTabFields(line, 4);
    if (!fields) continue;
    const [fullRef, name, commit, upstreamShort, message] = fields as [string, string, string, string, string];
    if (!fullRef || !name) continue;

    const isRemote = fullRef.startsWith('refs/remotes/');
    // 跳过远程符号引用 refs/remotes/<remote>/HEAD（简称可能是裸的 <remote>）
    if (isRemote && fullRef.endsWith('/HEAD')) continue;

    let remote: string | undefined;
    if (isRemote) {
      const matchedRemote = remoteNames.find((candidate) => name.startsWith(`${candidate}/`));
      remote = matchedRemote ?? name.split('/')[0];
      if (!remote) continue;
    }

    const isCurrent = name === currentBranch;
    const upstream = !isRemote ? (upstreamShort.trim() || undefined) : undefined;
    const track = tracks.get(name);

    branches.push({
      name,
      isCurrent,
      isRemote,
      remote,
      upstream,
      worktreePath: !isRemote ? worktreeByBranch.get(name) : undefined,
      commit: commit || undefined,
      message: message || undefined,
      hasUnpushed: (track?.unpushedCount ?? 0) > 0,
      unpushedCount: track?.unpushedCount ?? 0,
      hasUnpulled: (track?.unpulledCount ?? 0) > 0,
      unpulledCount: track?.unpulledCount ?? 0,
    });
    seen.add(name);
  }

  // 未出生分支（orphan branch）：HEAD 指向它但 refs/heads 下还没有引用，
  // 直接由 symbolic-ref 的结果（currentBranch）补出，无需额外 spawn
  if (currentBranch && !seen.has(currentBranch) && !currentBranch.startsWith('HEAD')) {
    branches.unshift({
      name: currentBranch,
      isCurrent: true,
      isRemote: false,
      upstream: undefined,
      worktreePath: worktreeByBranch.get(currentBranch),
      commit: undefined,
      message: undefined,
      hasUnpushed: false,
      unpushedCount: 0,
      hasUnpulled: false,
      unpulledCount: 0,
    });
  }

  return branches;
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
 *
 * 用一次 `config --get-regexp '^user\.(name|email)$'` 同时取两个键，替代两次串行 config；
 * 仓库未配置时回退到 git 的全局/系统配置合并结果（与 `git config user.name` 一致）。
 * @param options - Git 命令选项
 * @returns 作者信息；未配置时对应字段为空字符串
 */
export async function getCurrentAuthor(
  options: GitCommandOptions
): Promise<{ name: string; email: string }> {
  const result = await gitExec(
    ['config', '--get-regexp', '^user\\.(name|email)$'],
    options
  ).catch(() => null);
  let name = '';
  let email = '';
  for (const line of (result?.stdout ?? '').split('\n')) {
    const space = line.indexOf(' ');
    if (space <= 0) continue;
    const key = line.slice(0, space).toLowerCase();
    const value = line.slice(space + 1).trim();
    if (key === 'user.name') name = value;
    else if (key === 'user.email') email = value;
  }
  return { name, email };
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
/** 我的分支结果缓存上限 */
const MY_BRANCHES_CACHE_LIMIT = 8;
/** findMyBranches 提交图输出上限（100k 提交约 11 MB，留足余量） */
const MY_BRANCHES_MAX_BUFFER = 64 * 1024 * 1024;
/** 仓库目录 → 最近一次「我的分支」结果（按 refs 与作者配置指纹命中） */
const myBranchesCache = new Map<string, { fingerprint: string; result: string[] }>();

/**
 * 找出「我的分支」：分支的独有提交全部由当前作者创作，且至少有一条独有提交
 * 独有提交指该分支相对其他本地分支独有的提交（对齐 IDEA Show My Branches 语义）
 * 本地与远程分支都参与判定；远程分支按 upstream 归属关系独立计算
 *
 * 性能口径：
 * - 单次 `git log --all --topo-order` 同时收集提交图与全部作者（原先图扫描 + 作者索引两次全量扫描）；
 * - 紧凑数据结构：提交按行号编号，父索引/作者 id 用 TypedArray，仅位掩码保留 BigInt；
 * - 单条 log 使用更大的 maxBuffer（64 MB）；仍失败时抛出明确 GitError，绝不静默返回空；
 * - 结果按 ref 快照 + 作者配置指纹缓存，refs/作者不变时直接命中。
 *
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

  const fingerprint = `${current.name}\u0000${current.email}\u0000${branchResult.stdout}`;
  const cached = myBranchesCache.get(options.cwd);
  if (cached && cached.fingerprint === fingerprint) return [...cached.result];

  // 一次 `git log --all --topo-order` 拉全部提交（含标签可达历史）的父关系与作者：
  // 图用 --all 是 --branches --remotes 的超集，仅被标签可达的提交掩码为 0 会被忽略，
  // 作者索引口径也与原先 `log --all` 完全一致；`--topo-order` 保证子提交先于父提交，
  // 掩码从 tip 向根方向累积即可。
  const graphResult = await gitExec(
    ['log', '--all', '--topo-order', '--format=%H%x09%P%x09%ae%x09%an'],
    { ...options, maxBuffer: MY_BRANCHES_MAX_BUFFER }
  );
  if (graphResult.exitCode !== 0) {
    throw new GitError(
      `读取提交图失败（可能仓库历史过大或输出超过上限）: ${graphResult.stderr || `退出码 ${graphResult.exitCode}`}`,
      graphResult
    );
  }

  const lines = graphResult.stdout ? graphResult.stdout.split('\n') : [];
  const hashIndex = new Map<string, number>();
  const authorIdByKey = new Map<string, number>();
  const authorKeys: string[] = [];
  const uniqueAuthors: Author[] = [];
  let count = 0;

  // 第一遍：提交 hash → 行号、作者 → id（紧凑索引）
  for (const line of lines) {
    if (!line) continue;
    const tab1 = line.indexOf('\t');
    const tab2 = tab1 >= 0 ? line.indexOf('\t', tab1 + 1) : -1;
    const tab3 = tab2 >= 0 ? line.indexOf('\t', tab2 + 1) : -1;
    if (tab1 <= 0 || tab2 < 0 || tab3 < 0) continue;
    const hash = line.slice(0, tab1);
    if (hashIndex.has(hash)) continue;
    hashIndex.set(hash, count);
    count += 1;

    const email = line.slice(tab2 + 1, tab3);
    const name = line.slice(tab3 + 1);
    const authorKey = `${name}\u0000${email.toLowerCase()}`;
    if (!authorIdByKey.has(authorKey)) {
      authorIdByKey.set(authorKey, authorKeys.length);
      authorKeys.push(authorKey);
      uniqueAuthors.push({ name, email });
    }
  }

  const index = buildAuthorIndex(uniqueAuthors);
  // 当前用户可能对应的作者集合（姓名/邮箱两种口径，已过滤同名不同人）
  const meKeySet = resolveCurrentUsers(current, index);
  const meIdSet = new Set<number>();
  for (let id = 0; id < authorKeys.length; id += 1) {
    if (meKeySet.has(authorKeys[id]!)) meIdSet.add(id);
  }

  // 第二遍：解析父提交索引与作者 id
  const parentStart = new Uint32Array(count + 1);
  const parentIdx: number[] = [];
  const authorIds = new Uint32Array(count);
  for (const line of lines) {
    if (!line) continue;
    const tab1 = line.indexOf('\t');
    const tab2 = tab1 >= 0 ? line.indexOf('\t', tab1 + 1) : -1;
    const tab3 = tab2 >= 0 ? line.indexOf('\t', tab2 + 1) : -1;
    if (tab1 <= 0 || tab2 < 0 || tab3 < 0) continue;
    const hash = line.slice(0, tab1);
    const idx = hashIndex.get(hash);
    if (idx === undefined) continue;
    parentStart[idx] = parentIdx.length;
    const parentsText = line.slice(tab1 + 1, tab2);
    if (parentsText) {
      for (const parentHash of parentsText.split(' ')) {
        if (!parentHash) continue;
        const parent = hashIndex.get(parentHash);
        if (parent !== undefined) parentIdx.push(parent);
      }
    }
    const email = line.slice(tab2 + 1, tab3);
    const name = line.slice(tab3 + 1);
    authorIds[idx] = authorIdByKey.get(`${name}\u0000${email.toLowerCase()}`) ?? 0;
  }
  parentStart[count] = parentIdx.length;

  // 给每个 ref 分配一个位：本地分支在前，远程分支在后
  const refs = [...local, ...remote];
  const masks: bigint[] = new Array<bigint>(count).fill(0n);
  refs.forEach((entry, bit) => {
    const idx = hashIndex.get(entry.tip);
    if (idx !== undefined) masks[idx] = masks[idx]! | (1n << BigInt(bit));
  });

  // 子 → 父传播可达分支位集合（topo-order 保证父提交行号更大，正序扫描即可）
  for (let i = 0; i < count; i += 1) {
    const mask = masks[i]!;
    if (mask === 0n) continue;
    const end = parentStart[i + 1]!;
    for (let p = parentStart[i]!; p < end; p += 1) {
      const parent = parentIdx[p]!;
      masks[parent] = masks[parent]! | mask;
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

  for (let i = 0; i < count; i += 1) {
    const mask = masks[i]!;
    if (mask === 0n) continue;
    const mine = meIdSet.has(authorIds[i]!);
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

  if (myBranchesCache.size >= MY_BRANCHES_CACHE_LIMIT) {
    const oldest = myBranchesCache.keys().next().value;
    if (oldest !== undefined) myBranchesCache.delete(oldest);
  }
  myBranchesCache.set(options.cwd, { fingerprint, result });
  return [...result];
}
