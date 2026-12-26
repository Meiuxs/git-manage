import { gitExec, gitExecStrict } from './executor.js';
import type { GitCommandOptions } from './types.js';

/** 标签信息（指向其最终提交哈希） */
export interface TagInfo {
  /** 标签名（不含 refs/tags/ 前缀） */
  name: string;
  /** 标签指向的提交完整哈希（附注标签解引用后） */
  commit: string;
}

/**
 * 列出仓库全部标签并解析到对应提交
 * @param options Git 命令选项
 * @returns 标签列表
 */
export async function listTags(options: GitCommandOptions): Promise<TagInfo[]> {
  const result = await gitExec(
    ['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(*objectname)', 'refs/tags'],
    options,
  );
  if (result.exitCode !== 0) return [];
  const tags: TagInfo[] = [];
  for (const line of result.stdout.split('\n')) {
    if (!line) continue;
    const [name, objectName, deref] = line.split('\t');
    if (!name) continue;
    const commit = ((deref && deref.trim()) || (objectName ?? '').trim());
    if (commit) tags.push({ name, commit });
  }
  return tags;
}

/**
 * 在指定提交上创建轻量标签
 * @param name 标签名
 * @param commit 目标提交哈希或引用
 * @param options Git 命令选项
 */
export async function createTag(
  name: string,
  commit: string,
  options: GitCommandOptions,
): Promise<void> {
  const tag = name.trim();
  if (!tag) throw new Error('Tag name is required.');
  if (tag.startsWith('-')) throw new Error('Invalid tag name.');
  await gitExecStrict(['check-ref-format', `refs/tags/${tag}`], options);
  await gitExecStrict(['tag', tag, commit], options);
}

/**
 * 删除标签
 * @param name 标签名
 * @param options Git 命令选项
 */
export async function deleteTag(name: string, options: GitCommandOptions): Promise<void> {
  const tag = name.trim();
  if (!tag) throw new Error('Tag name is required.');
  if (tag.startsWith('-')) throw new Error('Invalid tag name.');
  await gitExecStrict(['check-ref-format', `refs/tags/${tag}`], options);
  await gitExecStrict(['tag', '-d', tag], options);
}

/**
 * 检出标签（分离 HEAD）
 * @param name 标签名
 * @param options Git 命令选项
 */
export async function checkoutTag(name: string, options: GitCommandOptions): Promise<void> {
  const tag = name.trim();
  if (!tag) throw new Error('Tag name is required.');
  if (tag.startsWith('-')) throw new Error('Invalid tag name.');
  await gitExecStrict(['check-ref-format', `refs/tags/${tag}`], options);
  await gitExecStrict(['checkout', tag], options);
}
