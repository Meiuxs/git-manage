/**
 * 分支更新（对齐 IDEA Update Branch 语义）
 *
 * 支持三类更新目标：
 * - 当前分支：fetch 后按配置/显式策略 merge 或 rebase；
 * - 其它 worktree 检出的分支：只能 fast-forward，分叉时不改写历史；
 * - 未检出的本地分支：仅允许 fast-forward，直接移动分支引用。
 *
 * 更新策略默认跟随 git 配置（branch.<name>.rebase → pull.rebase → merge），
 * 面板可显式传入 merge/rebase 覆盖。
 */

import { existsSync } from 'node:fs';
import { gitExec, gitExecStrict } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import { getOperationState } from './conflict.js';
import { listWorktrees } from './worktree.js';
import { assertSafeRevision } from './file-ops.js';
import { splitNul } from './paths.js';
import type { GitCommandOptions } from './types.js';

/** 面板可传入的更新模式；auto 表示按 git 配置解析 */
export type UpdateMode = 'auto' | 'merge' | 'rebase';

/** 最终实际执行的更新方式（其它 worktree 与未检出分支固定按 fast-forward 语义更新） */
export type ResolvedUpdateMethod = 'merge' | 'rebase';

/** 更新策略来源 */
export type UpdateMethodSource = 'explicit' | 'branch-config' | 'pull-config' | 'default';

/** 单个分支的更新结果状态 */
export type BranchUpdateStatus = 'updated' | 'up-to-date' | 'failed';

/** 分支被检出的位置类别 */
export type BranchUpdateLocation = 'current' | 'worktree' | 'ref';

/** 更新失败的结构化原因（面板据此映射 i18n，不依赖本地化报错文本） */
export type BranchUpdateReason =
  | 'no-upstream'
  | 'no-branch'
  | 'fetch-failed'
  | 'upstream-missing'
  | 'not-ready'
  | 'conflict'
  | 'diverged'
  | 'local-changes'
  | 'worktree-missing'
  | 'failed';

/** 单个分支的更新结果 */
export interface BranchUpdateResultItem {
  /** 目标分支名称（pull 到当前分支时为当前分支名） */
  branch: string;
  /** 更新结果 */
  status: BranchUpdateStatus;
  /** 分支所在位置 */
  location: BranchUpdateLocation;
  /** 本次解析/指定的更新方式 */
  method: ResolvedUpdateMethod;
  /** 分支被其它 worktree 检出时的 worktree 路径 */
  worktreePath?: string;
  /** 失败原因 */
  reason?: BranchUpdateReason;
  /** 原始错误/提示信息（用于复制排查） */
  message?: string;
  /** 冲突文件路径（reason=conflict 时） */
  conflicts?: string[];
}

/** 批量更新报告 */
export interface BranchUpdateReport {
  results: BranchUpdateResultItem[];
}

/** updateBranches 选项 */
export interface UpdateBranchesOptions extends GitCommandOptions {
  /** 更新模式；省略或 auto 时按 git 配置解析 */
  mode?: UpdateMode;
}

/** git 配置中表示变基的取值（对齐 IDEA isRebaseValue） */
const REBASE_CONFIG_VALUES = new Set(['true', 'yes', 'on', '1', 'interactive', 'preserve']);
/** git 配置中表示合并的取值 */
const MERGE_CONFIG_VALUES = new Set(['false', 'no', 'off', '0']);

/**
 * 只保留 GitCommandOptions 字段，避免把 mode 等自定义选项误传给其它函数
 * @param options 更新选项
 * @returns 纯 Git 命令选项
 */
function toGitOptions(options: UpdateBranchesOptions): GitCommandOptions {
  return {
    cwd: options.cwd,
    timeout: options.timeout,
    env: options.env,
    rawOutput: options.rawOutput,
  };
}

/**
 * 将异常转为可展示的错误文本
 * @param error 捕获的异常
 * @returns 错误文本
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 读取单个 git 配置值（不存在或空值返回 undefined）
 * @param key 配置键
 * @param options Git 命令选项
 * @returns 小写化后的配置值
 */
async function readConfigValue(key: string, options: GitCommandOptions): Promise<string | undefined> {
  const result = await gitExec(['config', '--get', key], options);
  if (result.exitCode !== 0) return undefined;
  const value = result.stdout.trim().toLowerCase();
  return value || undefined;
}

/**
 * 解析 branch.<name>.rebase 或 pull.rebase 的取值
 * @param key 配置键
 * @param options Git 命令选项
 * @returns 可识别的更新方式；未知/未配置返回 undefined
 */
async function readRebaseConfig(
  key: string,
  options: GitCommandOptions,
): Promise<ResolvedUpdateMethod | undefined> {
  const value = await readConfigValue(key, options).catch(() => undefined);
  if (value === undefined) return undefined;
  if (REBASE_CONFIG_VALUES.has(value)) return 'rebase';
  if (MERGE_CONFIG_VALUES.has(value)) return 'merge';
  // 未知值（如拼写错误或未来新增模式）按 IDEA 行为忽略并回退到下一层配置
  return undefined;
}

/**
 * 解析分支的更新方式
 *
 * 优先级：显式指定 → branch.<name>.rebase → pull.rebase → 默认 merge。
 * branch.<name>.rebase=false 会显式覆盖 pull.rebase=true。
 *
 * @param branch 本地分支名
 * @param options Git 命令选项
 * @param override 显式模式（auto/未传时按配置解析）
 * @returns 更新方式与来源
 */
export async function resolveBranchUpdateMethod(
  branch: string,
  options: GitCommandOptions,
  override?: UpdateMode,
): Promise<{ method: ResolvedUpdateMethod; source: UpdateMethodSource }> {
  if (override === 'merge' || override === 'rebase') {
    return { method: override, source: 'explicit' };
  }

  const branchValue = await readRebaseConfig(`branch.${branch}.rebase`, options);
  if (branchValue) {
    return { method: branchValue, source: 'branch-config' };
  }

  const pullValue = await readRebaseConfig('pull.rebase', options);
  if (pullValue) {
    return { method: pullValue, source: 'pull-config' };
  }

  return { method: 'merge', source: 'default' };
}

/**
 * 解析引用为提交哈希
 * @param ref 引用或提交
 * @param options Git 命令选项
 * @returns 提交哈希；解析失败返回 null
 */
async function revParseOid(ref: string, options: GitCommandOptions): Promise<string | null> {
  const result = await gitExec(['rev-parse', '--verify', '--quiet', ref], options);
  if (result.exitCode !== 0) return null;
  return result.stdout.trim() || null;
}

/**
 * 判断 ancestor 是否为 descendant 的祖先（含相等）
 * @param ancestor 祖先提交或引用
 * @param descendant 后代提交或引用
 * @param options Git 命令选项
 * @returns 是祖先返回 true；非祖先返回 false
 */
async function isAncestor(
  ancestor: string,
  descendant: string,
  options: GitCommandOptions,
): Promise<boolean> {
  const result = await gitExec(['merge-base', '--is-ancestor', ancestor, descendant], options);
  if (result.exitCode === 0) return true;
  if (result.exitCode === 1) return false;
  throw new Error(result.stderr || `git merge-base --is-ancestor 失败（退出码 ${result.exitCode}）`);
}

/**
 * 读取当前工作区未合并（冲突）文件路径
 * @param options Git 命令选项
 * @returns 去重排序后的路径列表
 */
async function listUnmergedPaths(options: GitCommandOptions): Promise<string[]> {
  const result = await gitExec(['diff', '--name-only', '--diff-filter=U', '-z'], options);
  if (result.exitCode !== 0 || !result.stdout) return [];
  return [...new Set(splitNul(result.stdout).filter(Boolean))].sort();
}

/**
 * 判断工作区是否存在未提交改动（含未跟踪）
 * @param options Git 命令选项
 * @returns 有改动返回 true
 */
async function isWorktreeDirty(options: GitCommandOptions): Promise<boolean> {
  const result = await gitExec(['status', '--porcelain=v1', '-z', '-uall'], options);
  if (result.exitCode !== 0) return false;
  return result.stdout.length > 0;
}

/**
 * 合并 git 文件输出的标准错误与标准输出作为可读消息
 * @param stderr 标准错误
 * @param stdout 标准输出
 * @param fallback 兜底文本
 * @returns 非空消息
 */
function buildFailureMessage(stderr: string, stdout: string, fallback: string): string {
  const text = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n');
  return text || fallback;
}

/**
 * 当前分支执行 merge/rebase 更新
 * @param params 更新参数
 * @returns 单个分支结果
 */
async function updateCurrentCheckout(params: {
  branch: string;
  targetRef: string;
  targetOid: string;
  method: ResolvedUpdateMethod;
  options: GitCommandOptions;
}): Promise<BranchUpdateResultItem> {
  const { branch, targetRef, targetOid, method, options } = params;

  const resultBase = {
    branch,
    location: 'current' as const,
    method,
  };

  const failed = (
    reason: BranchUpdateReason,
    extra: { message?: string; conflicts?: string[] } = {},
  ): BranchUpdateResultItem => ({
    ...resultBase,
    status: 'failed',
    reason,
    ...extra,
  });

  try {
    const operation = await getOperationState(options);
    if (operation) return failed('not-ready', { message: operation });

    const pending = await listUnmergedPaths(options);
    if (pending.length > 0) return failed('not-ready', { conflicts: pending });

    if (await isAncestor(targetOid, 'HEAD', options)) {
      return { ...resultBase, status: 'up-to-date' };
    }

    let commandResult;
    if (method === 'merge') {
      commandResult = await gitExec(['merge', '--no-edit', '--no-stat', targetRef], options);
    } else {
      commandResult = await gitExec(['rebase', '--autostash', targetRef], {
        ...options,
        env: {
          ...options.env,
          GIT_EDITOR: 'true',
          GIT_SEQUENCE_EDITOR: 'true',
        },
      });
    }

    if (commandResult.exitCode === 0) {
      return { ...resultBase, status: 'updated' };
    }

    // 先看仓库状态再归类原因，不依赖本地化错误文案
    const conflicts = await listUnmergedPaths(options);
    const state = await getOperationState(options);
    const message = buildFailureMessage(
      commandResult.stderr,
      commandResult.stdout,
      `git 命令失败（退出码 ${commandResult.exitCode}）`,
    );
    if (conflicts.length > 0 || state !== null) {
      return failed('conflict', { conflicts, message });
    }
    if (await isWorktreeDirty(options)) {
      return failed('local-changes', { message });
    }
    return failed('failed', { message });
  } catch (error) {
    return failed('failed', { message: errorMessage(error) });
  }
}

/**
 * 其他 worktree 中检出的分支：只能 fast-forward 更新
 * @param params 更新参数
 * @returns 单个分支结果
 */
async function updateWorktreeBranch(params: {
  branch: string;
  worktreePath: string;
  branchOid: string;
  targetRef: string;
  targetOid: string;
  method: ResolvedUpdateMethod;
  options: GitCommandOptions;
}): Promise<BranchUpdateResultItem> {
  const { branch, worktreePath, branchOid, targetRef, targetOid, method, options } = params;

  const resultBase = {
    branch,
    location: 'worktree' as const,
    method,
    worktreePath,
  };

  const failed = (
    reason: BranchUpdateReason,
    extra: { message?: string; conflicts?: string[] } = {},
  ): BranchUpdateResultItem => ({
    ...resultBase,
    status: 'failed',
    reason,
    ...extra,
  });

  try {
    if (!existsSync(worktreePath)) {
      return failed('worktree-missing');
    }

    const worktreeOptions: GitCommandOptions = { ...options, cwd: worktreePath };
    const operation = await getOperationState(worktreeOptions);
    if (operation) return failed('not-ready', { message: operation });

    const pending = await listUnmergedPaths(worktreeOptions);
    if (pending.length > 0) return failed('not-ready', { conflicts: pending });

    if (targetOid === branchOid || (await isAncestor(targetOid, branchOid, options))) {
      return { ...resultBase, status: 'up-to-date' };
    }
    if (!(await isAncestor(branchOid, targetOid, options))) {
      return failed('diverged');
    }

    const commandResult = await gitExec(['merge', '--ff-only', '--no-stat', targetRef], worktreeOptions);
    if (commandResult.exitCode === 0) {
      return { ...resultBase, status: 'updated' };
    }

    const message = buildFailureMessage(
      commandResult.stderr,
      commandResult.stdout,
      `git 命令失败（退出码 ${commandResult.exitCode}）`,
    );
    if (await isWorktreeDirty(worktreeOptions)) {
      return failed('local-changes', { message });
    }
    return failed('failed', { message });
  } catch (error) {
    return failed('failed', { message: errorMessage(error) });
  }
}

/**
 * 未检出分支：仅更新本地分支引用，允许 fast-forward，分叉时不动引用
 * @param params 更新参数
 * @returns 单个分支结果
 */
async function updateRefBranch(params: {
  branch: string;
  branchOid: string;
  targetOid: string;
  method: ResolvedUpdateMethod;
  options: GitCommandOptions;
}): Promise<BranchUpdateResultItem> {
  const { branch, branchOid, targetOid, method, options } = params;

  const resultBase = {
    branch,
    location: 'ref' as const,
    method,
  };

  const failed = (
    reason: BranchUpdateReason,
    extra: { message?: string } = {},
  ): BranchUpdateResultItem => ({
    ...resultBase,
    status: 'failed',
    reason,
    ...extra,
  });

  try {
    if (targetOid === branchOid || (await isAncestor(targetOid, branchOid, options))) {
      return { ...resultBase, status: 'up-to-date' };
    }
    if (!(await isAncestor(branchOid, targetOid, options))) {
      return failed('diverged');
    }

    const commandResult = await gitExec(
      ['update-ref', `refs/heads/${branch}`, targetOid, branchOid],
      options,
    );
    if (commandResult.exitCode === 0) {
      return { ...resultBase, status: 'updated' };
    }
    return failed('failed', {
      message: buildFailureMessage(
        commandResult.stderr,
        commandResult.stdout,
        `git 命令失败（退出码 ${commandResult.exitCode}）`,
      ),
    });
  } catch (error) {
    return failed('failed', { message: errorMessage(error) });
  }
}

/** 更新流程内部的单个分支状态 */
interface TargetState {
  branch: string;
  method: ResolvedUpdateMethod;
  location: BranchUpdateLocation;
  worktreePath?: string;
  remote?: string;
  branchOid?: string;
  upstreamRef?: string;
  upstreamOid?: string;
  earlyResult?: BranchUpdateResultItem;
}

/** 本地分支的 ref 快照信息 */
interface LocalHeadInfo {
  oid: string;
  upstreamRef: string;
  upstreamShort: string;
  upstreamRemote: string;
}

/** 批量读取的更新策略配置 */
interface UpdateConfigMap {
  branchRebase: Map<string, ResolvedUpdateMethod>;
  pullRebase?: ResolvedUpdateMethod;
}

/**
 * 一次 `config --get-regexp` 读取全部 branch.<name>.rebase 与 pull.rebase
 * @param options Git 命令选项
 * @returns 配置映射（未知取值按未配置忽略）
 */
async function readUpdateConfigMap(options: GitCommandOptions): Promise<UpdateConfigMap> {
  const result = await gitExec(
    ['config', '--get-regexp', '^(branch\\..*\\.rebase|pull\\.rebase)$'],
    options
  ).catch(() => null);
  const branchRebase = new Map<string, ResolvedUpdateMethod>();
  let pullRebase: ResolvedUpdateMethod | undefined;
  for (const line of (result?.stdout ?? '').split('\n')) {
    const space = line.indexOf(' ');
    if (space <= 0) continue;
    const key = line.slice(0, space);
    const value = line.slice(space + 1).trim().toLowerCase();
    let method: ResolvedUpdateMethod | undefined;
    if (REBASE_CONFIG_VALUES.has(value)) method = 'rebase';
    else if (MERGE_CONFIG_VALUES.has(value)) method = 'merge';
    if (!method) continue;
    if (key.toLowerCase() === 'pull.rebase') {
      pullRebase = method;
      continue;
    }
    if (key.startsWith('branch.') && key.endsWith('.rebase')) {
      // 分支名可能包含点，只能剥离固定前后缀
      branchRebase.set(key.slice('branch.'.length, key.length - '.rebase'.length), method);
    }
  }
  return { branchRebase, pullRebase };
}

/**
 * 按已读取的配置解析更新策略（优先级与 resolveBranchUpdateMethod 一致）
 * @param branch 分支名
 * @param mode 显式模式
 * @param config 批量配置映射
 * @returns 更新方式
 */
function resolveMethodFromConfig(
  branch: string,
  mode: UpdateMode,
  config: UpdateConfigMap,
): ResolvedUpdateMethod {
  if (mode === 'merge' || mode === 'rebase') return mode;
  return config.branchRebase.get(branch) ?? config.pullRebase ?? 'merge';
}

/**
 * 一次 for-each-ref 读取全部本地分支 tip、上游引用与上游简称
 * @param options Git 命令选项
 * @returns 分支名 → 引用信息
 */
async function readLocalHeads(options: GitCommandOptions): Promise<Map<string, LocalHeadInfo>> {
  const result = await gitExecStrict(
    [
      'for-each-ref',
      '--format=%(refname:short)%09%(objectname)%09%(upstream)%09%(upstream:short)%09%(upstream:remotename)',
      'refs/heads',
    ],
    options,
  );
  const heads = new Map<string, LocalHeadInfo>();
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const name = parts[0] ?? '';
    if (!name) continue;
    heads.set(name, {
      oid: parts[1] ?? '',
      upstreamRef: (parts[2] ?? '').trim(),
      upstreamShort: (parts[3] ?? '').trim(),
      upstreamRemote: (parts[4] ?? '').trim(),
    });
  }
  return heads;
}

/**
 * 把 upstream 简称与远程名解析为 remote/branch（与 getBranchUpstream 规则一致）
 * @param upstreamShort 上游简称（remote/branch）
 * @param remoteName 上游所属远程名
 * @returns 上游 {remote, branch}；未配置或无法解析返回 null
 */
function parseUpstreamInfo(
  upstreamShort: string,
  remoteName: string,
): { remote: string; branch: string } | null {
  if (!upstreamShort) return null;
  const remote = remoteName.trim();
  if (remote) {
    const prefix = `${remote}/`;
    if (upstreamShort.startsWith(prefix) && upstreamShort.length > prefix.length) {
      return { remote, branch: upstreamShort.slice(prefix.length) };
    }
  }
  const sepIndex = upstreamShort.indexOf('/');
  if (sepIndex <= 0 || sepIndex === upstreamShort.length - 1) return null;
  return { remote: upstreamShort.slice(0, sepIndex), branch: upstreamShort.slice(sepIndex + 1) };
}

/**
 * 一次 for-each-ref 读取全部本地与远程引用的 objectname
 * @param options Git 命令选项
 * @returns 完整引用名 → 提交哈希
 */
async function readRefOids(options: GitCommandOptions): Promise<Map<string, string>> {
  const result = await gitExec(
    ['for-each-ref', '--format=%(refname)%09%(objectname)', 'refs/heads', 'refs/remotes'],
    options,
  );
  const map = new Map<string, string>();
  if (result.exitCode !== 0) return map;
  for (const line of result.stdout.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const ref = line.slice(0, tab);
    const oid = line.slice(tab + 1).trim();
    if (ref && oid) map.set(ref, oid);
  }
  return map;
}

/**
 * 更新一个或多个本地分支
 *
 * 单个分支失败不会中断其它分支，结果按输入顺序返回；当前分支最后处理，
 * 避免当前工作区进入冲突状态后影响后续其它分支更新。
 *
 * 性能口径：只读阶段全部批量化——一次 for-each-ref 读分支/上游、一次 config --get-regexp
 * 读策略、fetch 后一次 for-each-ref 解析上游 oid；写阶段（fetch/merge/rebase/update-ref）保持顺序。
 *
 * @param branches 本地分支名列表
 * @param options 更新选项（cwd/mode/timeout 等）
 * @returns 批量更新报告
 */
export async function updateBranches(
  branches: string[],
  options: UpdateBranchesOptions,
): Promise<BranchUpdateReport> {
  const gitOptions = toGitOptions(options);
  const mode: UpdateMode = options.mode === 'merge' || options.mode === 'rebase' ? options.mode : 'auto';
  const uniqueBranches = [...new Set(
    branches.filter((branch): branch is string => typeof branch === 'string' && branch.length > 0),
  )];

  if (uniqueBranches.length === 0) {
    return { results: [] };
  }

  // 只读准备并行：本地分支全集 + 当前分支 + worktree 列表 + 更新策略配置
  let localHeads: Map<string, LocalHeadInfo>;
  let currentBranch = 'HEAD';
  let worktrees: Awaited<ReturnType<typeof listWorktrees>> = [];
  let configMap: UpdateConfigMap = { branchRebase: new Map() };
  try {
    const [heads, current, worktreeList, config] = await Promise.all([
      readLocalHeads(gitOptions),
      resolveCurrentBranch(gitOptions),
      listWorktrees(gitOptions).catch(() => []),
      readUpdateConfigMap(gitOptions),
    ]);
    localHeads = heads;
    currentBranch = current;
    worktrees = worktreeList;
    configMap = config;
  } catch (error) {
    const message = errorMessage(error);
    return {
      results: uniqueBranches.map((branch) => ({
        branch,
        status: 'failed',
        location: 'ref',
        method: mode === 'rebase' ? 'rebase' : 'merge',
        reason: 'failed',
        message,
      })),
    };
  }

  /** branch 名 → 检出该分支的 worktree 路径 */
  const worktreeByBranch = new Map<string, string>();
  for (const worktree of worktrees) {
    if (!worktree.branch || !worktree.branch.startsWith('refs/heads/')) continue;
    worktreeByBranch.set(worktree.branch.slice('refs/heads/'.length), worktree.path);
  }

  /**
   * 判断本地分支的检出位置
   * @param branch 分支名
   * @returns location 与可选 worktree 路径
   */
  const locate = (branch: string): { location: BranchUpdateLocation; worktreePath?: string } => {
    if (branch === currentBranch) return { location: 'current' };
    const worktreePath = worktreeByBranch.get(branch);
    if (worktreePath) return { location: 'worktree', worktreePath };
    return { location: 'ref' };
  };

  // 第一阶段：校验分支、解析上游与策略（全部来自批量读取结果，不再逐分支 spawn）
  const states: TargetState[] = [];
  for (const branch of uniqueBranches) {
    const method = resolveMethodFromConfig(branch, mode, configMap);
    const located = locate(branch);

    const makeEarlyFailure = (
      reason: BranchUpdateReason,
      extra: { message?: string; conflicts?: string[] } = {},
    ): TargetState => ({
      branch,
      method,
      ...located,
      earlyResult: {
        branch,
        status: 'failed',
        ...located,
        method,
        reason,
        ...extra,
      },
    });

    const head = localHeads.get(branch);
    if (!head) {
      states.push(makeEarlyFailure('no-branch'));
      continue;
    }

    const upstreamInfo = parseUpstreamInfo(head.upstreamShort, head.upstreamRemote);
    if (!upstreamInfo) {
      states.push(makeEarlyFailure('no-upstream'));
      continue;
    }

    if (!head.oid) {
      states.push(makeEarlyFailure('no-branch'));
      continue;
    }

    states.push({
      branch,
      method,
      ...located,
      remote: upstreamInfo.remote,
      branchOid: head.oid,
      upstreamRef: head.upstreamRef || undefined,
    });
  }

  // 第二阶段：按 remote 去重 fetch（同一 remote 只 fetch 一次）
  const fetchErrors = new Map<string, string>();
  const remotesToFetch = [
    ...new Set(
      states
        .filter((state) => !state.earlyResult && state.remote)
        .map((state) => state.remote!),
    ),
  ];
  for (const remote of remotesToFetch) {
    try {
      // 与 IDEA fetch 及面板「获取」一致带 --prune，远程已删除的分支会被识别为上游缺失
      const fetchResult = await gitExec(['fetch', '--prune', remote], gitOptions);
      if (fetchResult.exitCode !== 0) {
        fetchErrors.set(remote, buildFailureMessage(
          fetchResult.stderr,
          fetchResult.stdout,
          `git fetch ${remote} 失败（退出码 ${fetchResult.exitCode}）`,
        ));
      }
    } catch (error) {
      fetchErrors.set(remote, errorMessage(error));
    }
  }

  // 第三阶段：fetch 后批量解析上游 ref 对应的对象哈希
  const upstreamCandidates: TargetState[] = [];
  for (const state of states) {
    if (state.earlyResult) continue;
    if (state.remote && fetchErrors.has(state.remote)) {
      state.earlyResult = {
        branch: state.branch,
        status: 'failed',
        location: state.location,
        ...(state.worktreePath ? { worktreePath: state.worktreePath } : {}),
        method: state.method,
        reason: 'fetch-failed',
        message: fetchErrors.get(state.remote),
      };
      continue;
    }
    upstreamCandidates.push(state);
  }

  if (upstreamCandidates.length > 0) {
    const refOids = await readRefOids(gitOptions);
    for (const state of upstreamCandidates) {
      const upstreamRef = state.upstreamRef ?? '';
      const upstreamOid = upstreamRef ? refOids.get(upstreamRef) : undefined;
      if (!upstreamRef || !upstreamOid) {
        state.earlyResult = {
          branch: state.branch,
          status: 'failed',
          location: state.location,
          ...(state.worktreePath ? { worktreePath: state.worktreePath } : {}),
          method: state.method,
          reason: 'upstream-missing',
        };
        continue;
      }
      state.upstreamRef = upstreamRef;
      state.upstreamOid = upstreamOid;
    }
  }

  // 第四阶段：执行更新。未检出/其它 worktree 分支先更新，当前分支放最后。
  const resultByBranch = new Map<string, BranchUpdateResultItem>();
  for (const state of states) {
    if (state.earlyResult) resultByBranch.set(state.branch, state.earlyResult);
  }

  const pending = states.filter((state) => !state.earlyResult);
  const ordered = [
    ...pending.filter((state) => state.location !== 'current'),
    ...pending.filter((state) => state.location === 'current'),
  ];

  for (const state of ordered) {
    const { branch, method, location, worktreePath, branchOid } = state;
    const upstreamRef = state.upstreamRef ?? '';
    const upstreamOid = state.upstreamOid ?? '';
    try {
      let item: BranchUpdateResultItem;
      if (location === 'current') {
        item = await updateCurrentCheckout({
          branch,
          targetRef: upstreamRef,
          targetOid: upstreamOid,
          method,
          options: gitOptions,
        });
      } else if (location === 'worktree' && worktreePath && branchOid) {
        item = await updateWorktreeBranch({
          branch,
          worktreePath,
          branchOid,
          targetRef: upstreamRef,
          targetOid: upstreamOid,
          method,
          options: gitOptions,
        });
      } else if (branchOid) {
        item = await updateRefBranch({
          branch,
          branchOid,
          targetOid: upstreamOid,
          method,
          options: gitOptions,
        });
      } else {
        item = {
          branch,
          status: 'failed',
          location,
          method,
          reason: 'failed',
          message: '无法读取分支提交',
        };
      }
      resultByBranch.set(branch, item);
    } catch (error) {
      resultByBranch.set(branch, {
        branch,
        status: 'failed',
        location,
        ...(worktreePath ? { worktreePath } : {}),
        method,
        reason: 'failed',
        message: errorMessage(error),
      });
    }
  }

  return {
    results: uniqueBranches.map((branch) => resultByBranch.get(branch) ?? {
      branch,
      status: 'failed',
      location: 'ref',
      method: mode === 'rebase' ? 'rebase' : 'merge',
      reason: 'failed',
    }),
  };
}

/**
 * 将远程分支以 merge/rebase 方式拉取到当前分支（对齐 IDEA Pull into Current）
 *
 * @param remote 远程名称
 * @param branch 远程分支名称（不含远程名前缀）
 * @param method 合并或变基
 * @param options Git 命令选项
 * @returns 单分支更新报告
 */
export async function pullRemoteIntoCurrent(
  remote: string,
  branch: string,
  method: ResolvedUpdateMethod,
  options: GitCommandOptions,
): Promise<BranchUpdateReport> {
  const currentBranch = await resolveCurrentBranch(options).catch(() => 'HEAD');
  const reportBranch = currentBranch === 'HEAD'
    ? (remote && branch ? `${remote}/${branch}` : branch || remote || 'HEAD')
    : currentBranch;

  const failed = (
    reason: BranchUpdateReason,
    extra: { message?: string; conflicts?: string[] } = {},
  ): BranchUpdateReport => ({
    results: [{
      branch: reportBranch,
      status: 'failed',
      location: 'current',
      method: method === 'rebase' ? 'rebase' : 'merge',
      reason,
      ...extra,
    }],
  });

  if (method !== 'merge' && method !== 'rebase') {
    return failed('failed', { message: 'Invalid update method' });
  }

  try {
    assertSafeRevision(remote);
    assertSafeRevision(branch);

    const remotesResult = await gitExec(['remote'], options);
    const remoteNames = remotesResult.stdout
      .split('\n')
      .map((name) => name.trim())
      .filter(Boolean);
    if (remotesResult.exitCode !== 0 || !remoteNames.includes(remote)) {
      return failed('failed', { message: `Remote not found: ${remote}` });
    }

    const current = await resolveCurrentBranch(options);
    if (current === 'HEAD') {
      return failed('not-ready', { message: 'Detached HEAD' });
    }

    const operation = await getOperationState(options);
    if (operation) return failed('not-ready', { message: operation });

    const pending = await listUnmergedPaths(options);
    if (pending.length > 0) return failed('not-ready', { conflicts: pending });

    const fetchResult = await gitExec(['fetch', remote, branch], options);
    if (fetchResult.exitCode !== 0) {
      return failed('fetch-failed', {
        message: buildFailureMessage(
          fetchResult.stderr,
          fetchResult.stdout,
          `git fetch ${remote} ${branch} 失败（退出码 ${fetchResult.exitCode}）`,
        ),
      });
    }

    const fetchedOid = await revParseOid('FETCH_HEAD', options);
    if (!fetchedOid) {
      return failed('fetch-failed', { message: 'FETCH_HEAD is missing after fetch' });
    }

    const item = await updateCurrentCheckout({
      branch: current,
      targetRef: 'FETCH_HEAD',
      targetOid: fetchedOid,
      method,
      options,
    });
    return { results: [item] };
  } catch (error) {
    return failed('failed', { message: errorMessage(error) });
  }
}
