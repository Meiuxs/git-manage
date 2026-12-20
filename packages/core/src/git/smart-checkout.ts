import { gitExec, gitExecStrict } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import { splitNul } from './paths.js';
import { isRebasing } from './conflict.js';
import type { GitCommandOptions, SmartCheckoutResult } from './types.js';

/** 智能签出创建的临时 stash 消息前缀 */
const STASH_MARKER_PREFIX = 'git-manage-smart-checkout';

/** 工作区快照（仅保留智能签出需要的信息） */
interface WorktreeSnapshot {
  /** 是否有已跟踪文件改动（暂存或未暂存） */
  trackedChanged: boolean;
  /** 未跟踪文件路径 */
  untracked: string[];
  /** 是否存在未合并/冲突条目 */
  unmerged: boolean;
}

/**
 * 读取工作区快照
 * @param options - Git 命令选项
 * @returns 工作区快照
 */
async function inspectWorktree(options: GitCommandOptions): Promise<WorktreeSnapshot> {
  const result = await gitExecStrict(['status', '--porcelain=v1', '-z', '-uall'], options);
  const tokens = result.stdout.split('\0');
  let trackedChanged = false;
  let unmerged = false;
  const untracked: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]!;
    if (!entry.trim() || entry.length < 4) continue;

    const indexStatus = entry[0]!;
    const worktreeStatus = entry[1]!;
    const path = entry.slice(3);

    // 重命名/复制条目后面紧跟旧路径，跳过避免误判
    if (indexStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'R' || worktreeStatus === 'C') {
      i += 1;
    }

    if (indexStatus === '?' && worktreeStatus === '?') {
      if (path) untracked.push(path);
      continue;
    }

    if (
      indexStatus === 'U'
      || worktreeStatus === 'U'
      || (indexStatus === 'A' && worktreeStatus === 'A')
      || (indexStatus === 'D' && worktreeStatus === 'D')
    ) {
      unmerged = true;
      continue;
    }

    if (indexStatus !== ' ' || worktreeStatus !== ' ') trackedChanged = true;
  }

  return { trackedChanged, untracked, unmerged };
}

/**
 * 判断是否存在指定状态的引用文件（MERGE_HEAD / CHERRY_PICK_HEAD 等）
 * @param ref - 引用名
 * @param options - Git 命令选项
 * @returns 存在返回 true
 */
async function refExists(ref: string, options: GitCommandOptions): Promise<boolean> {
  const result = await gitExec(['rev-parse', '--verify', '--quiet', ref], options);
  return result.exitCode === 0;
}

/**
 * 根据 stash 消息查找新建的 stash 提交哈希
 * @param marker - 唯一消息标记
 * @param options - Git 命令选项
 * @returns stash 提交哈希；找不到返回 null
 */
async function findStashByMarker(marker: string, options: GitCommandOptions): Promise<string | null> {
  const result = await gitExec(['stash', 'list', '--format=%H%x09%gs'], options);
  if (result.exitCode !== 0) return null;
  for (const line of result.stdout.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const sha = line.slice(0, tab).trim();
    const subject = line.slice(tab + 1);
    if (sha && subject.endsWith(marker)) return sha;
  }
  return null;
}

/**
 * 按提交哈希删除指定 stash 条目
 *
 * 不用 `git stash drop` 的隐式栈顶，始终先按哈希定位下标；
 * 其他会话同时 push 过 stash 时也不会误删别人的条目。
 * @param sha - stash 提交哈希
 * @param options - Git 命令选项
 */
async function dropStashBySha(sha: string, options: GitCommandOptions): Promise<void> {
  const list = await gitExec(['stash', 'list', '--format=%H'], options);
  if (list.exitCode !== 0) return;
  const index = list.stdout
    .split('\n')
    .map((line) => line.trim())
    .indexOf(sha);
  if (index < 0) return;
  // 清理失败不阻断签出结果：stash 留在栈里不影响仓库状态
  await gitExec(['stash', 'drop', `stash@{${index}}`], options);
}

/**
 * 获取当前所有未合并（冲突）路径
 * @param options - Git 命令选项
 * @returns 去重并排序后的路径列表
 */
async function getUnmergedPaths(options: GitCommandOptions): Promise<string[]> {
  const result = await gitExec(['ls-files', '-u', '-z'], options);
  if (result.exitCode !== 0 || !result.stdout) return [];
  const paths = new Set<string>();
  for (const token of splitNul(result.stdout)) {
    const tab = token.indexOf('\t');
    if (tab < 0) continue;
    const path = token.slice(tab + 1);
    if (path) paths.add(path);
  }
  return [...paths].sort();
}

/**
 * 把 stash 恢复到原分支（回滚场景），恢复成功则清理对应 stash
 * @param sha - stash 提交哈希
 * @param options - Git 命令选项
 * @returns 是否恢复成功
 */
async function restoreStashAfterRollback(
  sha: string,
  options: GitCommandOptions
): Promise<boolean> {
  const withIndex = await gitExec(['stash', 'apply', '--index', sha], options);
  if (withIndex.exitCode === 0) {
    await dropStashBySha(sha, options);
    return true;
  }
  const plain = await gitExec(['stash', 'apply', sha], options);
  if (plain.exitCode === 0) {
    await dropStashBySha(sha, options);
    return true;
  }
  return false;
}

/**
 * checkout 失败后回到原分支并恢复工作区改动
 * @param originalBranch - 原分支名
 * @param stashSha - stash 提交哈希
 * @param options - Git 命令选项
 * @returns 工作区改动是否成功恢复
 */
async function rollbackCheckoutFailure(
  originalBranch: string,
  stashSha: string,
  options: GitCommandOptions
): Promise<boolean> {
  const current = await resolveCurrentBranch(options);
  if (current !== originalBranch) {
    const back = await gitExec(['checkout', originalBranch], options);
    if (back.exitCode !== 0) {
      // 目标分支上没有用户改动，reset --hard 只丢弃切换过程中的残留；
      // 未跟踪文件不受 reset --hard 影响
      await gitExec(['reset', '--hard', 'HEAD'], options);
      await gitExec(['checkout', originalBranch], options);
    }
  }
  return restoreStashAfterRollback(stashSha, options);
}

/**
 * stash 恢复失败（且没有冲突）后回退到原分支并恢复改动
 * @param originalBranch - 原分支名
 * @param stashSha - stash 提交哈希
 * @param options - Git 命令选项
 * @returns 工作区改动是否成功恢复
 */
async function rollbackApplyFailure(
  originalBranch: string,
  stashSha: string,
  options: GitCommandOptions
): Promise<boolean> {
  // 丢弃部分应用的改动；stash 仍完整保留，不会丢数据
  await gitExec(['reset', '--hard', 'HEAD'], options);
  const current = await resolveCurrentBranch(options);
  if (current !== originalBranch) {
    const back = await gitExec(['checkout', originalBranch], options);
    if (back.exitCode !== 0) {
      await gitExec(['reset', '--hard', 'HEAD'], options);
      await gitExec(['checkout', originalBranch], options);
    }
  }
  return restoreStashAfterRollback(stashSha, options);
}

/**
 * 读取两个版本之间变化的路径（禁用重命名检测，删除与新增路径都会列出）
 * @param from - 起始版本
 * @param to - 目标版本
 * @param options - Git 命令选项
 * @returns 路径集合；命令失败返回 null
 */
async function getChangedPaths(
  from: string,
  to: string,
  options: GitCommandOptions
): Promise<Set<string> | null> {
  const result = await gitExec(
    ['diff', '--name-only', '--no-renames', '-z', from, to],
    options
  );
  if (result.exitCode !== 0) return null;
  return new Set(splitNul(result.stdout));
}

/**
 * 判断两组路径是否存在交集
 * @param a - 路径集合 A
 * @param b - 路径集合 B
 * @returns 存在交集返回 true
 */
function pathsOverlap(a: Set<string>, b: Set<string>): boolean {
  for (const path of a) {
    if (b.has(path)) return true;
  }
  return false;
}

/**
 * 检查目标分支上会覆盖本地未跟踪文件的路径
 *
 * 未跟踪文件无法用 stash 做三方合并，切换到包含同名路径的目标分支会被 Git 拒绝；
 * 这里在 stash 之前先预检，避免无意义地 stash/恢复一轮。
 * @param target - 目标分支
 * @param untracked - 未跟踪路径列表
 * @param options - Git 命令选项
 * @returns 发生冲突的本地未跟踪路径
 */
async function findUntrackedCollisions(
  target: string,
  untracked: string[],
  options: GitCommandOptions
): Promise<string[]> {
  if (untracked.length === 0) return [];
  const tree = await gitExecStrict(['ls-tree', '-r', '--name-only', '-z', target], options);
  const untrackedSet = new Set(untracked);
  const untrackedDirs = new Set<string>();
  for (const path of untracked) {
    let slash = path.indexOf('/');
    while (slash > 0) {
      untrackedDirs.add(path.slice(0, slash));
      slash = path.indexOf('/', slash + 1);
    }
  }

  const collisions = new Set<string>();
  for (const targetPath of splitNul(tree.stdout)) {
    if (untrackedSet.has(targetPath) || untrackedDirs.has(targetPath)) {
      collisions.add(targetPath);
      continue;
    }
    // 目标路径的祖先目录是本地未跟踪文件（如本地文件 foo，目标分支有 foo/bar）
    let slash = targetPath.indexOf('/');
    while (slash > 0) {
      const ancestor = targetPath.slice(0, slash);
      if (untrackedSet.has(ancestor)) {
        collisions.add(ancestor);
        break;
      }
      slash = targetPath.indexOf('/', slash + 1);
    }
  }
  return [...collisions].sort();
}

/**
 * 生成唯一的智能签出 stash 消息
 * @returns 消息文本
 */
function createStashMarker(): string {
  return `${STASH_MARKER_PREFIX}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 智能签出分支（兼容 IDEA Smart Checkout 语义，兼容 Git 2.20）
 *
 * 工作区有未提交改动、普通 checkout 会被拦截时：
 * 1. 先用带唯一消息的 `git stash push -m` 保存已跟踪改动（不碰未跟踪文件）；
 * 2. 切换到目标分支；
 * 3. 用 `git stash apply` 恢复改动；目标分支修改了同一文件时保留冲突标记并返回冲突列表；
 * 4. 成功恢复（无冲突）后按 SHA 清理本次创建的 stash；有冲突或恢复失败时保留 stash。
 *
 * 暂存/未暂存区分通过优先使用 `stash apply --index` 保留；若目标分支修改了相同路径
 * 导致索引无法合并，则退回普通 `stash apply` 让 Git 输出冲突标记。
 *
 * 不使用 `git checkout -m` / `git switch` / `git restore` 等行为或版本依赖较高的命令，
 * 确保统信 UOS 自带的 Git 2.20.1 可用。
 *
 * @param branch - 目标分支名
 * @param options - Git 命令选项
 * @returns 冲突列表与 stash 保留信息
 */
export async function checkoutSmart(
  branch: string,
  options: GitCommandOptions
): Promise<SmartCheckoutResult> {
  // 目标分支不存在时直接失败，避免先 stash 再回滚
  const verify = await gitExec(['rev-parse', '--verify', '--quiet', `${branch}^{commit}`], options);
  if (verify.exitCode !== 0) {
    throw new Error(`目标分支不存在或无法切换到 ${branch}`);
  }

  const snapshot = await inspectWorktree(options);
  if (snapshot.unmerged) {
    throw new Error('当前存在未解决的合并冲突，请先解决冲突后再切换分支');
  }
  // 变基状态用 rebase-merge / rebase-apply 目录判断（Git 2.20 同样可用），
  // 不依赖 REBASE_HEAD 伪引用：旧版本在部分停顿点（如 edit/刚起步）可能尚未生成，
  // 且变基结束后 Git 有时会残留该引用导致误判。
  if (
    await refExists('MERGE_HEAD', options)
    || await isRebasing(options)
    || await refExists('CHERRY_PICK_HEAD', options)
    || await refExists('REVERT_HEAD', options)
  ) {
    throw new Error('当前正在进行合并、变基、遴选或还原操作，请先完成或中止后再切换分支');
  }

  if (snapshot.untracked.length > 0) {
    const collisions = await findUntrackedCollisions(branch, snapshot.untracked, options);
    if (collisions.length > 0) {
      throw new Error(
        `目标分支 ${branch} 会覆盖未跟踪的本地文件：${collisions.join(', ')}。请先移动或删除这些文件后再切换分支`
      );
    }
  }

  const originalBranch = await resolveCurrentBranch(options);

  // 没有已跟踪改动：普通 checkout 即可（未跟踪文件保持在工作区）
  if (!snapshot.trackedChanged) {
    await gitExecStrict(['checkout', branch], options);
    return { conflicts: [], stashed: false };
  }

  // 目标分支相对当前 HEAD 修改过的路径；与 stash 路径重叠时直接走普通 apply 做三方合并，
  // 避免依赖 `stash apply --index` 冲突失败时不同 Git 版本的中间态行为
  const targetChanged = await getChangedPaths('HEAD', branch, options);

  const marker = createStashMarker();
  const pushed = await gitExec(['stash', 'push', '-m', marker], options);
  if (pushed.exitCode !== 0) {
    throw new Error(`暂存工作区改动失败: ${pushed.stderr.trim() || pushed.stdout.trim()}`);
  }
  const stashSha = await findStashByMarker(marker, options);
  if (!stashSha) {
    throw new Error('暂存工作区改动失败：未找到本次创建的 stash 条目');
  }

  const checkoutResult = await gitExec(['checkout', branch], options);
  if (checkoutResult.exitCode !== 0) {
    const detail = checkoutResult.stderr.trim() || checkoutResult.stdout.trim();
    const restored = await rollbackCheckoutFailure(originalBranch, stashSha, options);
    if (restored) {
      throw new Error(`无法切换到分支 ${branch}，已保留原分支 ${originalBranch} 的工作区改动: ${detail}`);
    }
    throw new Error(
      `无法切换到分支 ${branch}，且工作区改动未能自动恢复，已安全保存在 stash（${stashSha}）中: ${detail}`
    );
  }

  const stashChanged = await getChangedPaths(`${stashSha}^1`, stashSha, options);
  const canRestoreIndex = Boolean(
    targetChanged && stashChanged && !pathsOverlap(targetChanged, stashChanged)
  );

  let indexedError = '';
  if (canRestoreIndex) {
    const indexed = await gitExec(['stash', 'apply', '--index', stashSha], options);
    if (indexed.exitCode === 0) {
      const conflicts = await getUnmergedPaths(options);
      if (conflicts.length === 0) {
        await dropStashBySha(stashSha, options);
        return { conflicts: [], stashed: true };
      }
      return { conflicts, stashed: true, stashRef: stashSha };
    }
    indexedError = indexed.stderr.trim();
  }

  // 路径有重叠或索引恢复失败：使用普通 apply 以三方合并方式恢复并产生冲突标记
  const plain = await gitExec(['stash', 'apply', stashSha], options);
  const conflicts = await getUnmergedPaths(options);
  if (conflicts.length > 0) {
    // 冲突时保留 stash，便于用户在解决冲突后对照或恢复
    return { conflicts, stashed: true, stashRef: stashSha };
  }
  if (plain.exitCode === 0) {
    await dropStashBySha(stashSha, options);
    return { conflicts: [], stashed: true };
  }

  const detail = plain.stderr.trim() || indexedError || 'stash 恢复失败';
  const restored = await rollbackApplyFailure(originalBranch, stashSha, options);
  if (restored) {
    throw new Error(`智能签出到 ${branch} 失败，已恢复到原分支 ${originalBranch}: ${detail}`);
  }
  throw new Error(
    `智能签出到 ${branch} 失败，已回到原分支 ${originalBranch}，但工作区改动未能自动恢复，已安全保存在 stash（${stashSha}）中: ${detail}`
  );
}
