/**
 * 面板偏好持久化
 *
 * 布局尺寸、页签、差异/提交显示选项属于跨会话的工作现场，保存到宿主扩展存储；
 * 过滤词、选中项、分支抽屉和仓库状态属于上下文，不在这里持久化。
 * 读取时逐项校验并回退默认值，避免旧版本或损坏数据影响首屏。
 */

import type { HostClient, JsonValue } from '@openchamber/sdk';
import type { DiffViewMode, LogDisplayOptions, PanelState } from './state';

/** 扩展存储键（全局，不按仓库区分） */
export const PANEL_PREFERENCES_KEY = 'preferences:panel:v1';

/** 跨会话保留的面板偏好 */
export interface PanelPreferences {
  /** 左侧分支栏宽度（px，null 表示跟随主题/视口自适应） */
  branchWidth: number | null;
  /** 右侧详情栏宽度（px，null 表示自适应） */
  detailWidth: number | null;
  /** 窄宽上下堆叠时详情区高度（px，null 表示按默认比例） */
  narrowDetailHeight: number | null;
  /** 底部控制台高度（px，null 表示默认高度） */
  bottomPanelHeight: number | null;
  activeBottomTab: 'git' | 'console';
  activeDetailTab: 'changes' | 'details';
  diffWrapLines: boolean;
  diffIgnoreWhitespace: boolean;
  diffFullContext: boolean;
  diffViewMode: DiffViewMode;
  ignoreUntrackedFiles: boolean;
  sortMode: PanelState['sortMode'];
  displaySettings: PanelState['displaySettings'];
  /** 提交日志选项：排序方式 / 仅第一父 / 隐藏合并提交 */
  logOptions: LogDisplayOptions;
}

/** 默认偏好（每次返回新对象，调用方可以安全修改） */
export function defaultPanelPreferences(): PanelPreferences {
  return {
    branchWidth: null,
    detailWidth: null,
    narrowDetailHeight: null,
    bottomPanelHeight: null,
    activeBottomTab: 'git',
    activeDetailTab: 'changes',
    diffWrapLines: true,
    diffIgnoreWhitespace: false,
    diffFullContext: false,
    diffViewMode: 'auto',
    ignoreUntrackedFiles: false,
    sortMode: 'default',
    displaySettings: {
      showAuthor: true,
      showDate: true,
      showHash: true,
      showTagNames: true,
      compactReferences: false,
      preferCommitDate: false,
      referencesOnLeft: false,
    },
    logOptions: { order: 'date', firstParent: false, noMerges: false },
  };
}

/** 把不可信输入收敛为合法数值或 null（保证有限且处于合理区间） */
function sanitizeDimension(
  value: unknown,
  min: number,
  max: number,
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * 校验并归一化持久化数据
 * 缺失、类型错误或越界值均静默回退，不向用户报错（偏好不是关键数据）
 * @param raw 宿主存储读到的原始值
 * @returns 完整且合法的偏好
 */
export function normalizePanelPreferences(raw: unknown): PanelPreferences {
  const defaults = defaultPanelPreferences();
  if (!raw || typeof raw !== 'object') return defaults;
  const data = raw as Record<string, unknown>;

  const display = data.displaySettings && typeof data.displaySettings === 'object'
    ? data.displaySettings as Record<string, unknown>
    : {};
  const logOptions = data.logOptions && typeof data.logOptions === 'object'
    ? data.logOptions as Record<string, unknown>
    : {};
  const booleanOr = (value: unknown, fallback: boolean): boolean => (
    typeof value === 'boolean' ? value : fallback
  );

  return {
    branchWidth: sanitizeDimension(data.branchWidth, 220, 800),
    detailWidth: sanitizeDimension(data.detailWidth, 280, 1400),
    narrowDetailHeight: sanitizeDimension(data.narrowDetailHeight, 160, 1200),
    bottomPanelHeight: sanitizeDimension(data.bottomPanelHeight, 120, 1200),
    activeBottomTab: data.activeBottomTab === 'console' || data.activeBottomTab === 'git'
      ? data.activeBottomTab
      : defaults.activeBottomTab,
    activeDetailTab: data.activeDetailTab === 'details' || data.activeDetailTab === 'changes'
      ? data.activeDetailTab
      : defaults.activeDetailTab,
    diffWrapLines: booleanOr(data.diffWrapLines, defaults.diffWrapLines),
    diffIgnoreWhitespace: booleanOr(data.diffIgnoreWhitespace, defaults.diffIgnoreWhitespace),
    diffFullContext: booleanOr(data.diffFullContext, defaults.diffFullContext),
    diffViewMode: data.diffViewMode === 'flat' || data.diffViewMode === 'tree' || data.diffViewMode === 'auto'
      ? data.diffViewMode
      : defaults.diffViewMode,
    ignoreUntrackedFiles: booleanOr(data.ignoreUntrackedFiles, defaults.ignoreUntrackedFiles),
    sortMode: data.sortMode === 'date-asc'
      || data.sortMode === 'author-asc'
      || data.sortMode === 'message-asc'
      || data.sortMode === 'default'
      ? data.sortMode
      : defaults.sortMode,
    displaySettings: {
      showAuthor: booleanOr(display.showAuthor, defaults.displaySettings.showAuthor),
      showDate: booleanOr(display.showDate, defaults.displaySettings.showDate),
      showHash: booleanOr(display.showHash, defaults.displaySettings.showHash),
      showTagNames: booleanOr(display.showTagNames, defaults.displaySettings.showTagNames),
      compactReferences: booleanOr(display.compactReferences, defaults.displaySettings.compactReferences),
      preferCommitDate: booleanOr(display.preferCommitDate, defaults.displaySettings.preferCommitDate),
      referencesOnLeft: booleanOr(display.referencesOnLeft, defaults.displaySettings.referencesOnLeft),
    },
    // 日志选项：排序方式只认 topo，其余（缺失 / 旧值 / 损坏）一律回退默认的提交日期顺序
    logOptions: {
      order: logOptions.order === 'topo' ? 'topo' : defaults.logOptions.order,
      firstParent: booleanOr(logOptions.firstParent, defaults.logOptions.firstParent),
      noMerges: booleanOr(logOptions.noMerges, defaults.logOptions.noMerges),
    },
  };
}

/**
 * 读取偏好：存储不可用或数据损坏时回退默认值
 * @param host 宿主客户端
 * @returns 合法偏好
 */
export async function loadPanelPreferences(host: Pick<HostClient, 'storage'>): Promise<PanelPreferences> {
  try {
    return normalizePanelPreferences(await host.storage.get(PANEL_PREFERENCES_KEY));
  } catch (error) {
    console.debug(JSON.stringify({
      prefix: '[preferences]',
      event: 'load_failed',
      error: String(error),
    }));
    return defaultPanelPreferences();
  }
}

/**
 * 保存偏好
 * @param host 宿主客户端
 * @param preferences 当前偏好快照
 */
export async function savePanelPreferences(
  host: Pick<HostClient, 'storage'>,
  preferences: PanelPreferences,
): Promise<void> {
  // 运行时结构是纯 JSON；接口缺少索引签名，显式收敛到 SDK 的 JSON 值类型
  await host.storage.set(PANEL_PREFERENCES_KEY, preferences as unknown as JsonValue);
}
