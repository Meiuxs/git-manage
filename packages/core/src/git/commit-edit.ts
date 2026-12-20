/**
 * 提交改写操作
 * 提供编辑提交信息、删除提交与推送至指定提交的能力。
 * 非 HEAD 提交通过交互式 rebase 实现，需保证目标提交在当前分支线性历史中。
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { assertSafeRevision } from './file-ops.js';
import { getBranchUpstream } from './branches.js';
import type { GitCommandOptions } from './types.js';

/**
 * 组装交给 git 的编辑器命令
 *
 * git 通过 shell 执行 GIT_SEQUENCE_EDITOR / GIT_EDITOR，直接传裸路径在 Windows 上会被
 * shell 吃掉反斜杠（C:\Users\... 变成 C:Users...），脚本根本执行不到。
 * 这里显式用运行本进程的 node 加引号调用：
 * - 路径含空格、反斜杠都能正确传递；
 * - 不依赖 PATH 里是否有 node（OpenChamber 宿主可能没有全局 node）。
 *
 * @param scriptPath - 脚本绝对路径
 * @returns 可直接交给 git 的命令字符串
 */
function editorCommand(scriptPath: string): string {
  return `"${process.execPath}" "${scriptPath}"`;
}

/**
 * 生成交互式 rebase 的待办列表编辑器脚本
 *
 * 不复用 `core.abbrev` / `rebase.abbreviateCommands` / `rebase.instructionFormat`
 * 的默认值，避免用户配置不同导致匹配不到目标提交（改写会静默失效）：
 * - 拿到的哈希只要求是目标哈希的前缀（缩写长度任意）；
 * - 动作词兼容 pick/p 以及 fixup/squash 等缩写形式，统一替换为目标动作。
 *
 * @param targetHash - 目标提交完整哈希
 * @param action - 要替换成的动作：reword 或 drop
 * @returns 脚本内容
 */
function sequenceEditorScript(targetHash: string, action: 'reword' | 'drop'): string {
  return `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.argv[2];
const target = ${JSON.stringify(targetHash)};
const action = ${JSON.stringify(action)};
const lines = readFileSync(file, 'utf8').split('\\n');
const pattern = /^(pick|p|reword|r|edit|e|squash|s|fixup|f|drop|d)\\s+([0-9a-fA-F]+)\\b/;
let done = false;
for (let i = 0; i < lines.length; i++) {
  const matched = pattern.exec(lines[i]);
  if (!matched || matched[2].length < 4) continue;
  if (!done && target.startsWith(matched[2].toLowerCase())) {
    lines[i] = lines[i].replace(/^\\S+/, action);
    done = true;
  }
}
if (!done) {
  process.stderr.write('target commit not found in rebase todo list\\n');
  process.exit(1);
}
writeFileSync(file, lines.join('\\n'));
`;
}

/**
 * 交互式 rebase 的公共参数
 *
 * 固定 abbrev=40 且关闭动作缩写，保证待办列表里是 `pick <完整哈希>`，
 * 与序列编辑器脚本的匹配规则一致。
 *
 * @param hash - 目标提交哈希
 * @returns git 参数数组
 */
function rebaseArgs(hash: string, isRoot = false): string[] {
  return [
    '-c',
    'core.abbrev=40',
    '-c',
    'rebase.abbreviateCommands=false',
    'rebase',
    '-i',
    ...(isRoot ? ['--root'] : [`${hash}^`]),
  ];
}

/**
 * 把提交哈希解析为完整提交哈希；不存在时抛出可读错误
 * @param hash 提交哈希或引用
 * @param options Git 命令选项
 * @returns 完整提交哈希
 */
async function resolveCommitHash(hash: string, options: GitCommandOptions): Promise<string> {
  assertSafeRevision(hash);
  const result = await gitExec(['rev-parse', '--verify', `${hash}^{commit}`], options);
  const full = result.stdout.trim();
  if (result.exitCode !== 0 || !full) {
    throw new Error(`提交不存在: ${hash}`);
  }
  return full;
}

/**
 * 读取提交的父提交数量
 * @param fullHash 完整提交哈希
 * @param options Git 命令选项
 * @returns 父提交数量
 */
async function parentCount(fullHash: string, options: GitCommandOptions): Promise<number> {
  const result = await gitExec(['rev-list', '--parents', '-n', '1', fullHash], options);
  if (result.exitCode !== 0) return 0;
  return Math.max(0, result.stdout.trim().split(/\s+/).filter(Boolean).length - 1);
}

/**
 * 校验非 HEAD 提交可安全用于交互式 rebase 改写
 * 必须位于当前分支历史内，且目标与其后提交都不包含合并提交
 * @param fullHash 完整提交哈希
 * @param options Git 命令选项
 * @returns 是否为根提交
 */
async function assertSafeForRebase(fullHash: string, options: GitCommandOptions): Promise<boolean> {
  const ancestor = await gitExec(['merge-base', '--is-ancestor', fullHash, 'HEAD'], options);
  if (ancestor.exitCode !== 0) {
    throw new Error('只能编辑当前分支历史中的提交；请先切换到包含该提交的分支');
  }
  const parents = await parentCount(fullHash, options);
  if (parents > 1) {
    throw new Error('无法改写或删除合并提交，请使用 Reset 指定父提交');
  }
  const isRoot = parents === 0;
  const mergeRange = isRoot ? 'HEAD' : `${fullHash}^..HEAD`;
  const merges = await gitExec(['rev-list', '--merges', mergeRange], options);
  if (merges.exitCode !== 0) {
    throw new Error('无法检查当前分支历史，操作已取消');
  }
  if (merges.stdout.trim()) {
    throw new Error('该提交之后的历史包含合并提交，无法自动 rebase；请手动处理');
  }
  return isRoot;
}

/**
 * 执行交互式 rebase，失败时自动 abort，避免仓库停留在 rebase 中间态
 * @param args rebase 参数
 * @param options Git 命令选项
 */
async function runInteractiveRebase(args: string[], options: GitCommandOptions): Promise<void> {
  try {
    await gitExecStrict(args, options);
  } catch (error) {
    await gitExec(['rebase', '--abort'], options);
    throw error;
  }
}

/**
 * 检查工作区与暂存区是否干净
 * 改写历史（rebase / reset）前必须无未提交改动，否则 git 会拒绝执行
 * @param options Git 命令选项
 * @returns 干净返回 true
 */
export async function isWorkingTreeClean(options: GitCommandOptions): Promise<boolean> {
  const result = await gitExec('status --porcelain=v1', options);
  return result.stdout.trim() === '';
}

/**
 * 断言工作区干净，否则抛出带提示的错误
 * @param options Git 命令选项
 */
async function assertWorkingTreeClean(options: GitCommandOptions): Promise<void> {
  if (await isWorkingTreeClean(options)) return;
  throw new Error('工作区有未提交的改动，请先提交或暂存后再编辑/删除提交');
}

/**
 * 判断目标提交是否为当前 HEAD
 * @param hash 提交哈希
 * @param options Git 命令选项
 * @returns 是 HEAD 返回 true
 */
export async function isHeadCommit(hash: string, options: GitCommandOptions): Promise<boolean> {
  const result = await gitExec('rev-parse HEAD', options);
  if (result.exitCode !== 0) return false;
  const head = result.stdout.trim();
  if (head === hash) return true;
  try {
    return (await resolveCommitHash(hash, options)) === head;
  } catch {
    return false;
  }
}

/**
 * 判断提交是否为合并提交（父提交多于一个）
 * @param hash 提交哈希
 * @param options Git 命令选项
 * @returns 合并提交返回 true
 */
export async function isMergeCommit(hash: string, options: GitCommandOptions): Promise<boolean> {
  try {
    const full = await resolveCommitHash(hash, options);
    return (await parentCount(full, options)) > 1;
  } catch {
    return false;
  }
}

/**
 * 在临时目录执行一段处理，结束后清理
 * @param fn 接收临时目录路径的回调
 * @returns 回调返回值
 */
async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'git-manage-rebase-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 撤销提交（保留改动到暂存区）
 * 对齐 IDEA Uncommit：仅允许撤销当前分支的 HEAD 提交，
 * 且工作区必须干净，避免把用户未提交的改动一起带走。
 * @param hash 目标提交哈希
 * @param options Git 命令选项
 * @throws 目标不是 HEAD 或工作区不干净时抛出带说明的错误
 */
export async function uncommitHead(hash: string, options: GitCommandOptions): Promise<void> {
  await assertWorkingTreeClean(options);

  // 统一走安全校验与完整哈希解析：拒绝以 - 开头/含特殊字符的输入，并给出可读错误
  const fullHash = await resolveCommitHash(hash, options);
  if (!await isHeadCommit(fullHash, options)) {
    throw new Error('只能撤销当前分支的最新提交；请先切换到包含该提交的分支');
  }
  if (await isMergeCommit(fullHash, options)) {
    throw new Error('无法撤销合并提交，请使用 Reset 指定父提交');
  }
  if (await parentCount(fullHash, options) === 0) {
    throw new Error('无法撤销根提交：它没有父提交可回退（可使用交互式变基修改提交信息）');
  }

  // 用解析后的完整 hash 明确指定，避免并发或 HEAD 变动导致撤销错误的提交
  await gitExecStrict(['reset', '--soft', `${fullHash}^`], options);
}

/**
 * 修改提交信息
 * HEAD 提交使用 commit --amend；非 HEAD 提交走交互式 rebase 的 reword。
 * @param hash 目标提交哈希
 * @param message 新提交信息
 * @param options Git 命令选项
 */
export async function rewordCommit(
  hash: string,
  message: string,
  options: GitCommandOptions
): Promise<void> {
  await assertWorkingTreeClean(options);
  const fullHash = await resolveCommitHash(hash, options);
  if (await isHeadCommit(fullHash, options)) {
    await gitExecStrict(['commit', '--amend', '-m', message], options);
    return;
  }
  const isRoot = await assertSafeForRebase(fullHash, options);

  await withTempDir(async (dir) => {
    // 序列编辑器：把目标提交的 pick 行改为 reword
    // 用 node 脚本而非 sed：BSD sed 不支持 `0,/re/` 地址形式，macOS 上会静默失败
    const sequenceScript = join(dir, 'sequence-editor.mjs');
    await writeFile(sequenceScript, sequenceEditorScript(fullHash, 'reword'), { mode: 0o755 });

    // 提交信息编辑器：用预设文本覆盖提交信息文件
    const messageFile = join(dir, 'message.txt');
    await writeFile(messageFile, message, 'utf8');
    const editorScript = join(dir, 'editor.mjs');
    await writeFile(
      editorScript,
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(process.argv[2], readFileSync(${JSON.stringify(messageFile)}, 'utf8'));
`,
      { mode: 0o755 },
    );

    await runInteractiveRebase(rebaseArgs(fullHash, isRoot), {
      ...options,
      env: {
        ...options.env,
        GIT_SEQUENCE_EDITOR: editorCommand(sequenceScript),
        GIT_EDITOR: editorCommand(editorScript),
      },
    });
  });
}

/**
 * 删除指定提交
 * HEAD 提交使用 reset --soft HEAD~1（改动保留在暂存区）；
 * 非 HEAD 提交走交互式 rebase 的 drop。
 * @param hash 目标提交哈希
 * @param options Git 命令选项
 */
export async function dropCommit(hash: string, options: GitCommandOptions): Promise<void> {
  await assertWorkingTreeClean(options);
  const fullHash = await resolveCommitHash(hash, options);
  if (await isHeadCommit(fullHash, options)) {
    if (await parentCount(fullHash, options) === 0) {
      throw new Error('无法删除仓库的根提交');
    }
    if (await isMergeCommit(fullHash, options)) {
      throw new Error('无法删除合并提交，请使用 Reset 指定父提交');
    }
    await gitExecStrict(['reset', '--soft', 'HEAD~1'], options);
    return;
  }
  const isRoot = await assertSafeForRebase(fullHash, options);

  await withTempDir(async (dir) => {
    const sequenceScript = join(dir, 'sequence-editor.mjs');
    await writeFile(sequenceScript, sequenceEditorScript(fullHash, 'drop'), { mode: 0o755 });

    await runInteractiveRebase(rebaseArgs(fullHash, isRoot), {
      ...options,
      env: {
        ...options.env,
        GIT_SEQUENCE_EDITOR: editorCommand(sequenceScript),
      },
    });
  });
}

/**
 * 推送当前分支到指定提交为止的所有提交
 * 仅推送包含该提交的本地分支；非快进时抛错提示需先拉取。
 * @param hash 目标提交哈希
 * @param branch 当前分支名
 * @param options Git 命令选项
 * @returns 推送的引用说明，如 "main -> origin/main"
 */
export async function pushUpToCommit(
  hash: string,
  branch: string,
  options: GitCommandOptions
): Promise<string> {
  assertSafeRevision(hash);
  assertSafeRevision(branch);
  // 校验目标提交确实是该分支的祖先，避免推送无关提交
  const ancestorCheck = await gitExec(
    ['merge-base', '--is-ancestor', hash, branch],
    options
  );
  if (ancestorCheck.exitCode !== 0) {
    throw new Error(`提交 ${hash.slice(0, 7)} 不在分支 ${branch} 的历史中`);
  }

  // 按真实 upstream 推送；本地分支名与远端分支名可能不同，必须用 refspec
  let remote: string | undefined;
  let remoteBranch = branch;
  const upstream = await getBranchUpstream(branch, options);
  if (upstream) {
    remote = upstream.remote;
    remoteBranch = upstream.branch;
  } else {
    const remotesResult = await gitExec(['remote'], options);
    const remotes = remotesResult.stdout
      .split('\n')
      .map((name) => name.trim())
      .filter(Boolean);
    remote = remotes.includes('origin')
      ? 'origin'
      : remotes.length === 1
        ? remotes[0]
        : undefined;
    if (!remote) {
      throw new Error('当前分支未配置上游且无法确定推送的远程仓库，请先配置 upstream');
    }
  }

  await gitExecStrict(['push', remote, `${branch}:${remoteBranch}`], options);
  return `${branch} -> ${remote}/${remoteBranch}`;
}

/**
 * 撤销提交 / 移动当前分支引用（git reset）
 * @param hash 目标提交
 * @param mode reset 模式（只允许 soft/mixed/hard）
 * @param options Git 命令选项
 */
export async function resetToCommit(
  hash: string,
  mode: 'soft' | 'mixed' | 'hard',
  options: GitCommandOptions
): Promise<void> {
  if (mode !== 'soft' && mode !== 'mixed' && mode !== 'hard') {
    throw new Error(`不支持的 reset 模式: ${String(mode)}`);
  }
  const fullHash = await resolveCommitHash(hash, options);
  await gitExecStrict(['reset', `--${mode}`, fullHash], options);
}

/**
 * 摘取指定提交（git cherry-pick）
 * @param hash 目标提交
 * @param options Git 命令选项
 */
export async function cherryPickCommit(hash: string, options: GitCommandOptions): Promise<void> {
  const fullHash = await resolveCommitHash(hash, options);
  await gitExecStrict(['cherry-pick', fullHash], options);
}

/**
 * 反向应用指定提交（git revert，自动使用原提交信息）
 * @param hash 目标提交
 * @param options Git 命令选项
 */
export async function revertCommit(hash: string, options: GitCommandOptions): Promise<void> {
  const fullHash = await resolveCommitHash(hash, options);
  await gitExecStrict(['revert', '--no-edit', fullHash], options);
}
