import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { getCommitDiff, getFileDiffAtCommit } from './diff.js';
import { assertRepoRelativePath } from './file-ops.js';
import { splitNul } from './paths.js';
import { getGitVersion, isGitVersionAtLeast } from './version.js';
import type {
  Conflict,
  ConflictDiff,
  ConflictDiffSide,
  GitCommandOptions,
  OperationProgress,
  OperationState,
  SequenceOperation,
} from './types.js';

/**
 * 获取冲突文件列表
 * @param options - Git 命令选项
 * @returns 冲突文件列表
 */
export async function getConflicts(options: GitCommandOptions): Promise<Conflict[]> {
  // -z：冲突文件名含空格/中文时不会被转义或拆行
  const result = await gitExec(['diff', '--name-only', '--diff-filter=U', '-z'], options);

  if (!result.stdout) {
    return [];
  }

  const conflicts: Conflict[] = [];

  for (const path of splitNul(result.stdout)) {
    if (!path.trim()) continue;

    // 简单判断冲突类型
    const type = await detectConflictType(path, options);

    conflicts.push({
      path,
      type,
    });
  }

  return conflicts;
}

/**
 * 检测冲突类型
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 冲突类型
 */
async function detectConflictType(
  path: string,
  options: GitCommandOptions
): Promise<Conflict['type']> {
  const result = await gitExec(['status', '--porcelain', '--', path], options);
  
  if (!result.stdout) return 'both-modified';

  const status = result.stdout.substring(0, 2);
  
  if (status === 'UU') return 'both-modified';
  if (status === 'AA') return 'both-added';
  if (status === 'DU') return 'deleted-by-us';
  if (status === 'UD') return 'deleted-by-them';
  
  return 'both-modified';
}

/** 把路径转换为字面量 pathspec，避免文件名里的 `[ ] * ?` 被 git 当成通配符 */
function literalPathspec(path: string): string {
  assertRepoRelativePath(path);
  return `:(literal)${path}`;
}

/**
 * 读取未合并条目各阶段（1=共同祖先，2=当前版本 ours，3=传入版本 theirs）
 *
 * 用 `ls-files --unmerged -z` 一次拿到该路径的全部阶段，兼容含空格/中文/通配符的文件名；
 * 路径不在冲突状态时返回空集合。
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 存在的阶段集合
 */
async function readUnmergedStages(path: string, options: GitCommandOptions): Promise<Set<number>> {
  const result = await gitExec(['ls-files', '--unmerged', '-z', '--', literalPathspec(path)], options);
  const stages = new Set<number>();
  if (result.exitCode !== 0) return stages;
  for (const entry of splitNul(result.stdout)) {
    // 条目形如 `<mode> <object> <stage>\t<path>`
    const tab = entry.lastIndexOf('\t');
    const meta = entry.slice(0, tab).split(' ');
    const stage = Number(meta[2]);
    if (stage >= 1 && stage <= 3) stages.add(stage);
  }
  return stages;
}

/**
 * 由存在的阶段推断冲突类型
 *
 * 与 `git status --porcelain` 的未合并状态码一一对应：
 * UU(1,2,3) 双方修改、AA(2,3) 双方新增、DU(1,3) 当前版本删除、UD(1,2) 传入版本删除。
 * @param stages - 存在的阶段集合
 * @returns 冲突类型
 */
function conflictTypeOf(stages: ReadonlySet<number>): Conflict['type'] {
  const hasBase = stages.has(1);
  const hasOurs = stages.has(2);
  const hasTheirs = stages.has(3);
  if (hasOurs && hasTheirs) return hasBase ? 'both-modified' : 'both-added';
  if (hasTheirs) return 'deleted-by-us';
  if (hasOurs) return 'deleted-by-them';
  return 'both-modified';
}

/**
 * 解决冲突（使用当前版本）
 *
 * 当前版本中文件不存在时（一方删除 / 未添加），采用当前版本即删除该文件。
 * @param path - 文件路径
 * @param options - Git 命令选项
 */
export async function resolveWithCurrent(path: string, options: GitCommandOptions): Promise<void> {
  await resolveWithSide(path, 2, options);
}

/**
 * 解决冲突（使用传入版本）
 *
 * 传入版本中文件不存在时（对方删除了该文件），采用传入版本即删除该文件。
 * @param path - 文件路径
 * @param options - Git 命令选项
 */
export async function resolveWithIncoming(path: string, options: GitCommandOptions): Promise<void> {
  await resolveWithSide(path, 3, options);
}

/**
 * 用指定阶段的版本覆盖工作区文件并标记为已解决
 * @param path - 文件路径
 * @param stage - 采用的阶段：2=当前版本，3=传入版本
 * @param options - Git 命令选项
 */
async function resolveWithSide(path: string, stage: 2 | 3, options: GitCommandOptions): Promise<void> {
  const pathspec = literalPathspec(path);
  const stages = await readUnmergedStages(path, options);
  if (stages.size === 0) {
    throw new Error(`文件不在冲突状态，无法选择版本: ${path}`);
  }
  if (stages.has(stage)) {
    await gitExecStrict(['checkout', stage === 2 ? '--ours' : '--theirs', '--', pathspec], options);
    await gitExecStrict(['add', '--', pathspec], options);
    return;
  }
  // 该版本中没有这个文件：采用该版本等于接受删除
  await gitExecStrict(['rm', '--force', '--', pathspec], options);
}

/**
 * 标记冲突已解决
 * @param path - 文件路径
 * @param options - Git 命令选项
 */
export async function markResolved(path: string, options: GitCommandOptions): Promise<void> {
  const pathspec = literalPathspec(path);
  const stages = await readUnmergedStages(path, options);
  if (stages.size === 0) {
    throw new Error(`文件不在冲突状态，无需标记为已解决: ${path}`);
  }
  await gitExecStrict(['add', '--', pathspec], options);
}

/**
 * 中止合并/变基
 * @param options - Git 命令选项
 */
export async function abortMerge(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('merge --abort', options);
}

/**
 * 继续合并（解决所有冲突后）
 * @param options - Git 命令选项
 */
export async function continueMerge(options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['merge', '--continue'], nonInteractiveEditorOptions(options));
}

/**
 * 中止变基
 * @param options - Git 命令选项
 */
export async function abortRebase(options: GitCommandOptions): Promise<void> {
  await gitExecStrict('rebase --abort', options);
}

/**
 * 继续变基（解决所有冲突后）
 * @param options - Git 命令选项
 */
export async function continueRebase(options: GitCommandOptions): Promise<void> {
  await gitExecStrict(['rebase', '--continue'], nonInteractiveEditorOptions(options));
}

/**
 * 为续跑类命令补充非交互编辑器环境，避免面板/服务进程中没有 TTY 时卡在提交信息编辑
 *
 * `git merge|rebase|cherry-pick|revert --continue` 在提交时都可能拉起编辑器；
 * Git 通过 sh 执行编辑器命令，`true` 是 shell 自带的空操作命令，Windows（Git for Windows 自带 sh）
 * 与 Linux/macOS 行为一致，不依赖 PATH 里是否有 node/vim。
 * @param options Git 命令选项
 * @returns 合并了编辑器环境变量的选项
 */
function nonInteractiveEditorOptions(options: GitCommandOptions): GitCommandOptions {
  return {
    ...options,
    env: {
      ...options.env,
      GIT_EDITOR: 'true',
      GIT_SEQUENCE_EDITOR: 'true',
    },
  };
}

/**
 * 获取冲突文件内容（包含冲突标记）
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件内容
 */
export async function getConflictContent(path: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['show', `:2:${path}`], options);
  return result.stdout;
}

/**
 * 获取当前分支的冲突文件内容
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件内容
 */
export async function getOursContent(path: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['show', `:2:${path}`], options);
  return result.stdout;
}

/**
 * 获取传入分支的冲突文件内容
 * @param path - 文件路径
 * @param options - Git 命令选项
 * @returns 文件内容
 */
export async function getTheirsContent(path: string, options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['show', `:3:${path}`], options);
  return result.stdout;
}

/**
 * 解析仓库 git 目录（兼容普通仓库与 linked worktree）
 *
 * 用一次 `rev-parse --git-dir` 拿到目录后直接检查状态文件，
 * 替代逐项 `rev-parse --verify MERGE_HEAD` / `--git-path rebase-*` 的多次串行 spawn。
 * @param options Git 命令选项
 * @returns 绝对路径；非仓库或失败返回 null
 */
async function resolveGitDir(options: GitCommandOptions): Promise<string | null> {
  const result = await gitExec(['rev-parse', '--git-dir'], options);
  if (result.exitCode !== 0) return null;
  const raw = result.stdout.trim();
  if (!raw) return null;
  return resolve(options.cwd, raw);
}

/** 读取状态文件并去掉首尾空白；不存在或读取失败返回 null */
function readStateText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

/** 读取状态文件里的正整数计数；不存在、为空或不是正整数返回 null */
function readStateCount(file: string): number | null {
  const text = readStateText(file);
  if (!text) return null;
  const value = Number(text);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * 序列待办（`.git/sequencer/todo`）里剩余的有效动作
 *
 * 忽略注释行与空行；动作行形如 `pick <sha> <subject>` 或 `revert <sha> <subject>`。
 * @param sequencerDir - sequencer 目录
 * @returns 有效动作行
 */
function readSequenceTodo(sequencerDir: string): string[] {
  let text: string;
  try {
    text = readFileSync(join(sequencerDir, 'todo'), 'utf8');
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** 仓库进行中操作的原始快照（由状态文件推断，不经过 git spawn 之外的系统调用） */
interface OperationSnapshot {
  /** 进行中的操作；无则 null */
  operation: SequenceOperation | null;
  /** 变基状态目录名：merge 后端为 rebase-merge，apply 后端为 rebase-apply */
  rebaseDir: 'rebase-merge' | 'rebase-apply' | null;
  /** cherry-pick / revert 序列目录；不在序列中为 null */
  sequencerDir: string | null;
  /** cherry-pick / revert 当前停在某个提交上（存在 CHERRY_PICK_HEAD / REVERT_HEAD） */
  sequenceStopped: boolean;
}

/**
 * 从 git 目录的状态文件推断进行中的操作
 *
 * 判定顺序：
 * 1. `MERGE_HEAD` → 合并；
 * 2. `rebase-merge` / `rebase-apply` 目录 → 变基（旧版本 Git 变基期间也可能留下 CHERRY_PICK_HEAD，
 *    因此变基优先于 cherry-pick）；
 * 3. `CHERRY_PICK_HEAD` / `REVERT_HEAD` → cherry-pick / revert 停在某个提交上；
 * 4. 只剩 `sequencer` 目录 → 多提交序列仍在进行（例如用户手动提交解决了冲突，尚未 `--continue`），
 *    由待办列表首个动作区分 cherry-pick 与 revert。
 * @param gitDir - git 目录绝对路径
 * @returns 操作快照
 */
function readOperation(gitDir: string): OperationSnapshot {
  const none: OperationSnapshot = {
    operation: null,
    rebaseDir: null,
    sequencerDir: null,
    sequenceStopped: false,
  };
  if (existsSync(join(gitDir, 'MERGE_HEAD'))) {
    return { ...none, operation: 'merge' };
  }
  if (existsSync(join(gitDir, 'rebase-merge'))) {
    return { ...none, operation: 'rebase', rebaseDir: 'rebase-merge' };
  }
  if (existsSync(join(gitDir, 'rebase-apply'))) {
    return { ...none, operation: 'rebase', rebaseDir: 'rebase-apply' };
  }
  const cherryPick = existsSync(join(gitDir, 'CHERRY_PICK_HEAD'));
  const revert = existsSync(join(gitDir, 'REVERT_HEAD'));
  const sequencerDir = join(gitDir, 'sequencer');
  const inSequence = existsSync(sequencerDir);
  if (cherryPick || revert) {
    return {
      ...none,
      operation: cherryPick ? 'cherry-pick' : 'revert',
      sequencerDir: inSequence ? sequencerDir : null,
      sequenceStopped: true,
    };
  }
  if (inSequence) {
    const first = readSequenceTodo(sequencerDir)[0];
    const operation: SequenceOperation = first?.startsWith('revert') ? 'revert' : 'cherry-pick';
    return { ...none, operation, sequencerDir, sequenceStopped: false };
  }
  return none;
}

/**
 * 检查是否处于合并状态
 * @param options - Git 命令选项
 * @returns 是否处于冲突状态
 */
export async function isMerging(options: GitCommandOptions): Promise<boolean> {
  const gitDir = await resolveGitDir(options);
  return gitDir !== null && existsSync(join(gitDir, 'MERGE_HEAD'));
}

/**
 * 检查是否处于变基状态
 *
 * 不仅检查 REBASE_HEAD：变基刚起步、停在 `edit` 或冲突前可能还没有 REBASE_HEAD，
 * 但 rebase-merge / rebase-apply 目录已经存在；这两个路径同样兼容 linked worktree。
 * @param options Git 命令选项
 * @returns 是否处于变基状态
 */
export async function isRebasing(options: GitCommandOptions): Promise<boolean> {
  // 变基完成后 Git 可能残留 REBASE_HEAD（如 Windows 上的 Git for Windows），
  // 因此只以 rebase-merge / rebase-apply 状态目录作为进行中的判据
  const gitDir = await resolveGitDir(options);
  if (!gitDir) return false;
  return existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'));
}

/**
 * 读取当前进行中的操作状态
 * @param options - Git 命令选项
 * @returns 'merge' / 'rebase' / 'cherry-pick' / 'revert'，无进行中操作返回 null
 */
export async function getOperationState(options: GitCommandOptions): Promise<OperationState> {
  const gitDir = await resolveGitDir(options);
  if (!gitDir) return null;
  return readOperation(gitDir).operation;
}

/**
 * 读取进行中操作的进度
 *
 * - 变基：`rebase-merge/msgnum`、`end`（apply 后端取 `next`、`last`）换算成「第 n / m 个提交」；
 *   `rebase-merge/amend` 存在表示停在 `edit` 动作，需要修改后继续；
 * - cherry-pick / revert：待办列表里的剩余提交数（含当前停在的提交；单提交为 1）。
 * @param options - Git 命令选项
 * @returns 进度信息；无进行中操作返回 null
 */
export async function getOperationProgress(options: GitCommandOptions): Promise<OperationProgress | null> {
  const gitDir = await resolveGitDir(options);
  if (!gitDir) return null;
  const snapshot = readOperation(gitDir);
  if (!snapshot.operation) return null;

  let step: number | null = null;
  let total: number | null = null;
  let edit = false;
  let remaining: number | null = null;

  if (snapshot.operation === 'rebase' && snapshot.rebaseDir) {
    const dir = join(gitDir, snapshot.rebaseDir);
    // merge 后端写 msgnum/end；apply 后端（am）写 next/last，语义相同
    step = readStateCount(join(dir, 'msgnum')) ?? readStateCount(join(dir, 'next'));
    total = readStateCount(join(dir, 'end')) ?? readStateCount(join(dir, 'last'));
    edit = snapshot.rebaseDir === 'rebase-merge' && existsSync(join(dir, 'amend'));
  }

  if (snapshot.operation === 'cherry-pick' || snapshot.operation === 'revert') {
    // 冲突停下时待办列表仍包含当前提交（`pick <sha> ...`），之后才是剩余提交；
    // 没有序列目录说明只挑了一个提交。未停在提交上时首行已由手动提交完成，不再计入。
    if (snapshot.sequenceStopped) {
      remaining = snapshot.sequencerDir
        ? Math.max(readSequenceTodo(snapshot.sequencerDir).length, 1)
        : 1;
    } else if (snapshot.sequencerDir) {
      remaining = Math.max(readSequenceTodo(snapshot.sequencerDir).length - 1, 0);
    }
  }

  return { operation: snapshot.operation, step, total, edit, remaining };
}

/** 可继续/放弃的操作类型（运行时校验用） */
const SEQUENCE_OPERATIONS: readonly SequenceOperation[] = ['merge', 'rebase', 'cherry-pick', 'revert'];

/** 操作类型的中文名（用于拼出面向用户的中文错误） */
const OPERATION_LABEL: Record<SequenceOperation, string> = {
  merge: '合并',
  rebase: '变基',
  'cherry-pick': 'cherry-pick',
  revert: 'revert',
};

/**
 * 判断值是否为可继续/放弃的操作类型
 * @param value - 待校验的值
 * @returns 是合法操作类型返回 true
 */
export function isSequenceOperation(value: unknown): value is SequenceOperation {
  return typeof value === 'string' && (SEQUENCE_OPERATIONS as readonly string[]).includes(value);
}

/**
 * 断言仓库正处于指定操作中
 *
 * 面板展示的状态可能落后于仓库（用户在终端里已经继续/放弃），执行前校验一次，
 * 把 Git 的「no cherry-pick or revert in progress」换成说明下一步的提示。
 * @param operation - 期望的操作类型
 * @param options - Git 命令选项
 * @returns 操作快照
 */
async function assertOperationInProgress(
  operation: SequenceOperation,
  options: GitCommandOptions
): Promise<OperationSnapshot> {
  const gitDir = await resolveGitDir(options);
  const snapshot = gitDir ? readOperation(gitDir) : null;
  if (!snapshot || snapshot.operation !== operation) {
    throw new Error(`没有进行中的${OPERATION_LABEL[operation]}操作；仓库状态可能已变化，请刷新后重试`);
  }
  return snapshot;
}

/**
 * 继续进行中的操作（解决全部冲突并暂存后调用）
 *
 * merge / rebase / cherry-pick / revert 统一走 `<子命令> --continue`，并使用非交互编辑器，
 * 避免服务进程没有 TTY 时停在提交信息编辑。
 * @param operation - 操作类型
 * @param options - Git 命令选项
 */
export async function continueOperation(
  operation: SequenceOperation,
  options: GitCommandOptions
): Promise<void> {
  const snapshot = await assertOperationInProgress(operation, options);
  if (
    (operation === 'cherry-pick' || operation === 'revert')
    && !snapshot.sequenceStopped
    && snapshot.sequencerDir
    && readSequenceTodo(snapshot.sequencerDir).length === 0
  ) {
    // 序列已无待办（例如手动提交完成了最后一个冲突提交），只剩状态残留：
    // 此时 `--continue` 会报 "no commits parsed"，只需清掉状态而不改动 HEAD 与工作区
    await gitExecStrict([operation, '--quit'], options);
    return;
  }
  await gitExecStrict([operation, '--continue'], nonInteractiveEditorOptions(options));
}

/**
 * 放弃进行中的操作，回到操作前的状态
 * @param operation - 操作类型
 * @param options - Git 命令选项
 */
export async function abortOperation(
  operation: SequenceOperation,
  options: GitCommandOptions
): Promise<void> {
  await assertOperationInProgress(operation, options);
  await gitExecStrict([operation, '--abort'], options);
}

/** cherry-pick / revert 的 `--skip` 自该版本起提供 */
const SKIP_MIN_GIT_VERSION = '2.23.0';

/**
 * 跳过当前提交并继续序列
 *
 * - rebase：`rebase --skip`；
 * - cherry-pick / revert：Git 2.23 起直接 `--skip`；更早的版本（含 UOS 自带 2.20.1）没有该选项，
 *   改为丢弃当前提交的改动（`reset --merge HEAD`，保留与冲突无关的未暂存改动）后 `--continue`；
 *   只有一个提交、没有序列目录时跳过等于放弃；
 * - merge：没有「跳过」语义，直接拒绝。
 * @param operation - 操作类型
 * @param options - Git 命令选项
 */
export async function skipOperation(
  operation: SequenceOperation,
  options: GitCommandOptions
): Promise<void> {
  const snapshot = await assertOperationInProgress(operation, options);
  if (operation === 'merge') {
    throw new Error('合并不支持跳过；请解决冲突后继续，或放弃合并');
  }
  if (operation === 'rebase') {
    await gitExecStrict(['rebase', '--skip'], nonInteractiveEditorOptions(options));
    return;
  }
  if (!snapshot.sequencerDir) {
    await gitExecStrict([operation, '--abort'], options);
    return;
  }
  const version = await getGitVersion(options);
  if (isGitVersionAtLeast(version, SKIP_MIN_GIT_VERSION)) {
    await gitExecStrict([operation, '--skip'], nonInteractiveEditorOptions(options));
    return;
  }
  await gitExecStrict(['reset', '--merge', '--quiet', 'HEAD'], options);
  await gitExecStrict([operation, '--continue'], nonInteractiveEditorOptions(options));
}

/**
 * 读取某个阶段的完整内容并合成「全新增」差异（没有共同祖先可比时使用）
 * @param path - 文件路径
 * @param stage - 阶段：2=当前版本，3=传入版本
 * @param options - Git 命令选项
 * @returns 全部为新增行的差异
 */
async function fullContentDiff(path: string, stage: 2 | 3, options: GitCommandOptions): Promise<FileDiffLike> {
  const result = await gitExec(['show', `:${stage}:${path}`], { ...options, rawOutput: true });
  if (result.exitCode !== 0) {
    throw new Error(`无法读取文件版本 :${stage}:${path}: ${result.stderr}`);
  }
  if (result.stdout.includes('\0')) {
    return { path, status: 'added', additions: 0, deletions: 0, lines: [], binary: true };
  }
  const rawLines = result.stdout.replace(/\r\n/g, '\n').split('\n');
  if (rawLines[rawLines.length - 1] === '') rawLines.pop();
  return {
    path,
    status: 'added',
    additions: rawLines.length,
    deletions: 0,
    lines: rawLines.map((content, index) => ({ type: 'add' as const, content, newLine: index + 1 })),
  };
}

/** fullContentDiff 的返回形状（与 FileDiff 一致，这里只用到的字段） */
interface FileDiffLike {
  path: string;
  status: 'added';
  additions: number;
  deletions: number;
  lines: Array<{ type: 'add'; content: string; newLine: number }>;
  binary?: boolean;
}

/**
 * 获取冲突文件在指定视图下的差异
 *
 * - `working`：`git diff HEAD -- <path>`。Git 对未合并路径固定取当前版本（stage 2）与工作区比较，
 *   冲突标记作为新增行呈现，不再退化成「整文件新增」；
 * - `ours` / `theirs`：该版本相对共同祖先（stage 1）的差异；没有共同祖先时为该版本的全部内容，
 *   该版本中文件不存在时返回 `unavailable: 'side-missing'`。
 * @param path - 文件路径（仓库内相对路径）
 * @param side - 视图
 * @param options - Git 命令选项
 * @param ignoreWhitespace - 忽略空白
 * @param fullContext - 输出完整文件上下文（仅 working 视图支持）
 * @returns 冲突差异；文件已不在冲突状态时 `unavailable: 'not-conflicted'`
 */
export async function getConflictDiff(
  path: string,
  side: ConflictDiffSide,
  options: GitCommandOptions,
  ignoreWhitespace = false,
  fullContext = false
): Promise<ConflictDiff> {
  assertRepoRelativePath(path);
  const stages = await readUnmergedStages(path, options);
  const empty = (status: ConflictDiff['status']): ConflictDiff => ({
    path,
    status,
    side,
    additions: 0,
    deletions: 0,
    lines: [],
  });
  if (stages.size === 0) {
    return { ...empty('conflicted'), unavailable: 'not-conflicted' };
  }
  const conflictType = conflictTypeOf(stages);

  if (side === 'working') {
    const diff = await getFileDiffAtCommit(path, 'HEAD', options, ignoreWhitespace, fullContext);
    return { ...diff, path, status: 'conflicted', side, conflictType };
  }

  const stage = side === 'ours' ? 2 : 3;
  if (!stages.has(stage)) {
    return { ...empty('deleted'), side, conflictType, unavailable: 'side-missing' };
  }
  if (stages.has(1)) {
    const diffs = await getCommitDiff(`:1:${path}`, `:${stage}:${path}`, options, ignoreWhitespace);
    const diff = diffs[0];
    if (!diff) return { ...empty('modified'), side, conflictType };
    return { ...diff, path, side, conflictType };
  }
  return { ...await fullContentDiff(path, stage, options), side, conflictType };
}
