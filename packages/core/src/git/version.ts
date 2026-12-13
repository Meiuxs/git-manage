import { gitExec } from './executor.js';
import type { GitCommandOptions } from './types.js';

/**
 * 支持的最低 git 版本
 *
 * 定在 2.20：统信 UOS 20 等国产发行版自带 git 2.20.1；
 * 本库实际用到的选项里，最新的是 `git worktree remove`（2.17）与
 * `git stash push`（2.13），2.20 均已覆盖。
 */
export const MIN_GIT_VERSION = '2.20.0';

/** 解析后的 git 版本 */
export interface GitVersion {
  /** 主版本号 */
  major: number;
  /** 次版本号 */
  minor: number;
  /** 修订号 */
  patch: number;
  /** 原始版本串，如 "git version 2.20.1" */
  raw: string;
}

/**
 * 解析 `git --version` 输出
 *
 * 兼容 "git version 2.20.1"、"git version 2.20.1.windows.1"、
 * "git version 2.39.2 (Apple Git-143)" 等形态：只取前三段数字。
 *
 * @param raw - 原始输出
 * @returns 解析结果；无法解析时返回 null
 */
export function parseGitVersion(raw: string): GitVersion | null {
  const matched = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
  if (!matched) return null;
  return {
    major: Number(matched[1]),
    minor: Number(matched[2]),
    patch: Number(matched[3]),
    raw: raw.trim(),
  };
}

/**
 * 比较两个版本
 *
 * @param a - 版本 A
 * @param b - 版本 B
 * @returns A 小于 B 返回负数，相等返回 0，大于返回正数
 */
export function compareGitVersion(a: GitVersion, b: GitVersion): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/**
 * 判断版本是否不低于给定下限
 *
 * @param version - 待判断版本
 * @param minimum - 下限版本串，默认取 MIN_GIT_VERSION
 * @returns 满足下限返回 true；版本未知一律返回 false
 */
export function isGitVersionAtLeast(
  version: GitVersion | null,
  minimum: string = MIN_GIT_VERSION
): boolean {
  const floor = parseGitVersion(minimum);
  if (!version || !floor) return false;
  return compareGitVersion(version, floor) >= 0;
}

/**
 * 读取本机 git 版本
 *
 * 失败（git 缺失、命令执行异常）时返回 null，调用方据此给出安装/升级提示。
 *
 * @param options - Git 命令选项（cwd 缺省为当前进程目录）
 * @returns 版本信息；读取失败返回 null
 */
export async function getGitVersion(
  options: Partial<GitCommandOptions> = {}
): Promise<GitVersion | null> {
  const result = await gitExec(['--version'], {
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    timeout: options.timeout,
  });
  if (result.exitCode !== 0) return null;
  return parseGitVersion(result.stdout);
}
