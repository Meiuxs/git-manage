/**
 * 分支收藏持久化测试
 * 收藏应写扩展存储，不再写仓库 .git；旧数据读取时迁移一次。
 */

import { describe, it, expect, vi } from 'vitest';
import { favoritesStorageKey, loadFavorites, saveFavorites } from '../favorites';
import type { HostClient } from '@openchamber/sdk';

/**
 * 构造只实现 storage 的宿主 mock
 * @param stored 存储中已有的值
 */
function hostWith(stored: unknown): {
  host: HostClient;
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
} {
  const get = vi.fn().mockResolvedValue(stored);
  const set = vi.fn().mockResolvedValue(undefined);
  return {
    host: { storage: { get, set } } as unknown as HostClient,
    get,
    set,
  };
}

describe('favorites', () => {
  it('同一目录生成稳定且带前缀的键，不同目录互不冲突', () => {
    const a = favoritesStorageKey('/repo/a');
    const b = favoritesStorageKey('/repo/b');
    expect(a).toBe(favoritesStorageKey('/repo/a'));
    expect(a.startsWith('favorites:')).toBe(true);
    expect(a).not.toBe(b);
  });

  it('优先读取扩展存储，不访问旧文件', async () => {
    const { host } = hostWith(['main', 'dev']);
    const readLegacy = vi.fn();

    const favorites = await loadFavorites(host, '/repo', readLegacy);

    expect(favorites).toEqual(['main', 'dev']);
    expect(readLegacy).not.toHaveBeenCalled();
  });

  it('存储为空时读取旧数据并迁移一次', async () => {
    const { host, set } = hostWith(undefined);
    const readLegacy = vi.fn().mockResolvedValue(['main']);

    const favorites = await loadFavorites(host, '/repo', readLegacy);

    expect(favorites).toEqual(['main']);
    expect(readLegacy).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(favoritesStorageKey('/repo'), ['main']);
  });

  it('旧数据为空时不做迁移写入', async () => {
    const { host, set } = hostWith(undefined);

    const favorites = await loadFavorites(host, '/repo', async () => []);

    expect(favorites).toEqual([]);
    expect(set).not.toHaveBeenCalled();
  });

  it('保存写入扩展存储', async () => {
    const { host, set } = hostWith(undefined);

    await saveFavorites(host, '/repo', ['main']);

    expect(set).toHaveBeenCalledWith(favoritesStorageKey('/repo'), ['main']);
  });
});
