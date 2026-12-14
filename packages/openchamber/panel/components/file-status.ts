/**
 * 变更文件状态标记
 *
 * core 会在 FileDiff.status 上返回从 patch 头部识别的真实状态；
 * 旧数据没有该字段时按行类型兜底推断，避免历史缓存显示错误。
 */

import type { FileDiff } from '../state';

/** 状态标记字符 */
export type FileStatusLabel = 'A' | 'D' | 'M' | 'R' | 'C';

/**
 * 取文件状态标记字符
 * @param diff - 文件差异
 * @returns A/D/M/R/C
 */
export function getStatusLabel(diff: FileDiff): FileStatusLabel {
  switch (diff.status) {
    case 'added':
    case 'untracked':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'copied':
      return 'C';
    case 'modified':
    case 'conflicted':
      return 'M';
    default:
      break;
  }

  // 兜底：没有 status 的旧数据按增删行判断（全部新增=A、全部删除=D）
  if (diff.additions > 0 && diff.deletions === 0) return 'A';
  if (diff.deletions > 0 && diff.additions === 0) return 'D';
  return 'M';
}

/**
 * 取状态标记对应的主题类
 * @param label - 状态标记字符
 * @returns 语义 class
 */
export function getStatusClass(label: FileStatusLabel): string {
  switch (label) {
    case 'A': return 'gm-file-diff-status-add';
    case 'D': return 'gm-file-diff-status-del';
    case 'R': return 'gm-file-diff-status-ren';
    case 'C': return 'gm-file-diff-status-ren';
    case 'M':
    default:
      return 'gm-file-diff-status-mod';
  }
}
