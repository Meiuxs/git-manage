import { gitExec } from './executor.js';
import type { GitCommandOptions } from './types.js';

/**
 * 获取当前分支名称（兼容 git 2.20 及更早版本）
 *
 * 不使用 `git branch --show-current`：该选项自 git 2.22 才引入，
 * 统信 UOS 等发行版自带的 git 2.20.1 会直接报 `unknown option 'show-current'`。
 *
 * 改用 `git symbolic-ref --short HEAD`：
 * - 自 git 1.x 起可用；
 * - 未出生分支（仓库还没有首个提交）也能返回分支名；
 * - 分离 HEAD 时命令失败，按既有约定回落为 "HEAD"。
 *
 * @param options - Git 命令选项
 * @returns 当前分支名称；分离 HEAD 或非仓库目录时返回 "HEAD"
 */
export async function resolveCurrentBranch(options: GitCommandOptions): Promise<string> {
  const result = await gitExec(['symbolic-ref', '--short', 'HEAD'], options);
  const name = result.stdout.trim();
  if (result.exitCode === 0 && name) return name;
  return 'HEAD';
}
