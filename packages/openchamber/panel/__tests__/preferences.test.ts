import { describe, it, expect, vi } from 'vitest';
import {
  PANEL_PREFERENCES_KEY,
  defaultPanelPreferences,
  loadPanelPreferences,
  normalizePanelPreferences,
  savePanelPreferences,
} from '../preferences';

describe('panel preferences', () => {
  it('非对象/损坏数据回退完整默认值，且默认对象互不共享引用', () => {
    expect(normalizePanelPreferences(undefined)).toEqual(defaultPanelPreferences());
    expect(normalizePanelPreferences('broken')).toEqual(defaultPanelPreferences());
    expect(normalizePanelPreferences({})).toEqual(defaultPanelPreferences());
    const first = defaultPanelPreferences();
    first.displaySettings.showAuthor = false;
    expect(defaultPanelPreferences().displaySettings.showAuthor).toBe(true);
  });

  it('数值收敛到合理范围，枚举/布尔值逐项校验，缺失的显示项保留默认值', () => {
    const normalized = normalizePanelPreferences({
      branchWidth: 10,
      detailWidth: 99999,
      narrowDetailHeight: Number.NaN,
      bottomPanelHeight: '420',
      activeBottomTab: 'console',
      activeDetailTab: 'nope',
      diffWrapLines: false,
      diffIgnoreWhitespace: 'yes',
      diffFullContext: 'yes',
      diffViewMode: 'flat',
      sortMode: 'author-asc',
      displaySettings: {
        showAuthor: false,
        showTagNames: false,
      },
    });

    expect(normalized.branchWidth).toBe(220);
    expect(normalized.detailWidth).toBe(1400);
    expect(normalized.narrowDetailHeight).toBeNull();
    expect(normalized.bottomPanelHeight).toBeNull();
    expect(normalized.activeBottomTab).toBe('console');
    expect(normalized.activeDetailTab).toBe('changes');
    expect(normalized.diffWrapLines).toBe(false);
    expect(normalized.diffIgnoreWhitespace).toBe(false);
    expect(normalized.diffFullContext).toBe(false);
    expect(normalized.diffViewMode).toBe('flat');
    expect(normalized.sortMode).toBe('author-asc');
    expect(normalized.displaySettings).toEqual({
      showAuthor: false,
      showDate: true,
      showHash: true,
      showTagNames: false,
      compactReferences: false,
      preferCommitDate: false,
      referencesOnLeft: false,
    });
  });

  it('完整文件上下文与视图模式按默认值归一化，合法值保留', () => {
    const defaults = defaultPanelPreferences();
    expect(defaults.diffFullContext).toBe(false);
    expect(defaults.diffViewMode).toBe('auto');

    const enabled = normalizePanelPreferences({ diffFullContext: true, diffViewMode: 'auto' });
    expect(enabled.diffFullContext).toBe(true);
    expect(enabled.diffViewMode).toBe('auto');
    expect(normalizePanelPreferences({ diffViewMode: 'tree' }).diffViewMode).toBe('tree');
    expect(normalizePanelPreferences({ diffViewMode: 'bogus' }).diffViewMode).toBe('auto');
    expect(normalizePanelPreferences({ diffFullContext: 1 }).diffFullContext).toBe(false);
  });

  it('读取使用扩展存储键，存储异常时回退默认值', async () => {
    const get = vi.fn().mockResolvedValueOnce({
      branchWidth: 360,
      activeBottomTab: 'console',
      displaySettings: { showAuthor: false },
    });
    const loaded = await loadPanelPreferences({ storage: { get } } as never);
    expect(get).toHaveBeenCalledWith(PANEL_PREFERENCES_KEY);
    expect(loaded.branchWidth).toBe(360);
    expect(loaded.activeBottomTab).toBe('console');
    expect(loaded.displaySettings.showAuthor).toBe(false);

    const failing = vi.fn().mockRejectedValue(new Error('storage unavailable'));
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await expect(loadPanelPreferences({ storage: { get: failing } } as never))
      .resolves.toEqual(defaultPanelPreferences());
    debug.mockRestore();
  });

  it('保存写回同一键且使用快照对象', async () => {
    const set = vi.fn().mockResolvedValue(undefined);
    const prefs = defaultPanelPreferences();
    prefs.branchWidth = 480;
    await savePanelPreferences({ storage: { set } } as never, prefs);
    expect(set).toHaveBeenCalledWith(PANEL_PREFERENCES_KEY, prefs);
  });
});
