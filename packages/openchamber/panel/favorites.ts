/**
 * 分支收藏的持久化
 * 收藏属于扩展数据，存在扩展存储里，不写仓库的 .git 目录；
 * 旧版本写在 .git/git-manager-favorites.json 的数据读取时迁移一次。
 */

import type { HostClient } from '@openchamber/sdk';

/**
 * 收藏的存储键
 * 扩展存储是整个扩展共享的命名空间，按仓库目录哈希区分；
 * 目录可能超过键长上限，不直接拼进键
 * @param directory 仓库目录
 */
export function favoritesStorageKey(directory: string): string {
  let hash = 2166136261;
  for (let i = 0; i < directory.length; i += 1) {
    hash ^= directory.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `favorites:${(hash >>> 0).toString(36)}:${directory.length}`;
}

/**
 * 读取收藏
 * 优先读扩展存储；没有时读旧版本写在仓库 .git 下的列表并迁移
 * @param host 宿主客户端
 * @param directory 仓库目录
 * @param readLegacy 读取旧版本收藏的回调
 * @returns 收藏的分支名列表
 */
export async function loadFavorites(
  host: HostClient,
  directory: string,
  readLegacy: () => Promise<string[]>,
): Promise<string[]> {
  const key = favoritesStorageKey(directory);
  const stored = await host.storage.get(key);
  if (Array.isArray(stored)) {
    return stored.filter((name): name is string => typeof name === 'string');
  }
  const legacy = await readLegacy();
  if (legacy.length > 0) {
    await host.storage.set(key, legacy);
  }
  return legacy;
}

/**
 * 保存收藏到扩展存储
 * @param host 宿主客户端
 * @param directory 仓库目录
 * @param favorites 收藏的分支名列表
 */
export async function saveFavorites(
  host: HostClient,
  directory: string,
  favorites: string[],
): Promise<void> {
  await host.storage.set(favoritesStorageKey(directory), favorites);
}
