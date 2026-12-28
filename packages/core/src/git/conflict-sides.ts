/**
 * 冲突文件三方内容读取与合并结果写回
 */

import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { assertRepoRelativePath } from './file-ops.js';
import type { GitCommandOptions } from './types.js';

/** 冲突文件三方内容（缺失阶段为 null） */
export interface ConflictSides {
  path: string;
  /** 共同祖先（stage 1） */
  base: string | null;
  /** 当前分支版本（stage 2） */
  ours: string | null;
  /** 传入版本（stage 3） */
  theirs: string | null;
  /** 工作区当前内容（可能包含冲突标记） */
  working: string;
  /** 任一内容含 NUL 视为二进制 */
  binary: boolean;
}

/** 读取指定 stage 的文本内容；不存在返回 null */
async function readStageContent(
  path: string,
  stage: 1 | 2 | 3,
  options: GitCommandOptions,
): Promise<{ content: string | null; binary: boolean }> {
  const result = await gitExec(['show', `:${stage}:${path}`], { ...options, rawOutput: true });
  if (result.exitCode !== 0) return { content: null, binary: false };
  const binary = result.stdout.includes('\0');
  return { content: binary ? null : result.stdout, binary };
}

/**
 * 读取冲突文件的 base / ours / theirs 与工作区内容
 * @param path - 仓库相对路径
 * @param options - Git 命令选项
 */
export async function getConflictSides(
  path: string,
  options: GitCommandOptions,
): Promise<ConflictSides> {
  assertRepoRelativePath(path);
  const [base, ours, theirs] = await Promise.all([
    readStageContent(path, 1, options),
    readStageContent(path, 2, options),
    readStageContent(path, 3, options),
  ]);
  let working = '';
  let workingBinary = false;
  try {
    const buffer = await readFile(resolve(options.cwd, path));
    workingBinary = buffer.includes(0);
    working = workingBinary ? '' : buffer.toString('utf8');
  } catch {
    // 工作区文件可能已被删除（both deleted）；返回空串
  }
  return {
    path,
    base: base.content,
    ours: ours.content,
    theirs: theirs.content,
    working,
    binary: base.binary || ours.binary || theirs.binary || workingBinary,
  };
}

/**
 * 写入合并结果并标记冲突已解决（git add）
 * @param path - 仓库相对路径
 * @param content - 合并后的完整内容
 * @param options - Git 命令选项
 */
export async function resolveConflictWithContent(
  path: string,
  content: string,
  options: GitCommandOptions,
): Promise<void> {
  assertRepoRelativePath(path);
  const absolute = resolve(options.cwd, path);
  const root = resolve(options.cwd);
  const rootPrefix = root.endsWith('\\') || root.endsWith('/') ? root : `${root}${join('/', '')}`;
  if (absolute !== root && !absolute.startsWith(rootPrefix)) {
    throw new Error(`路径超出仓库范围: ${path}`);
  }
  await writeFile(absolute, content, 'utf8');
  await gitExecStrict(['add', '--', path], options);
}
