/**
 * 文件差异头部公共动作：复制路径 / 编辑源文件
 * 内联预览与大窗口共用，保证两处文件级操作行为与提示一致。
 */

import { host } from '../host';
import { t } from '../i18n';
import { showTextDialog } from './file-dialogs';

/**
 * 复制差异对应文件路径到剪贴板
 * @param path 文件路径
 */
export async function copyDiffPath(path: string): Promise<void> {
  try {
    await host.writeClipboard(path);
  } catch {
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      void host.toast({ kind: 'error', message: t('workspace.copyFailed') }).catch(() => {});
      return;
    }
  }
  void host.toast({ kind: 'success', message: t('commit.copied') }).catch(() => {});
}

/** 编辑源文件判断所需的最小字段（FileDiff / WorkspaceFileEntry 均适用） */
export interface SourceEditTarget {
  binary?: boolean;
  status?: string;
}

/**
 * 文件是否有可编辑的文本源文件
 * 二进制文件与已删除文件（工作区已不存在）不提供编辑入口，避免把二进制当作文本打开
 * @param target 文件差异或工作区条目
 * @returns 是否允许显示「编辑源文件」
 */
export function canEditSource(target: SourceEditTarget | null | undefined): boolean {
  if (!target) return false;
  if (target.binary === true) return false;
  if (target.status === 'deleted') return false;
  return true;
}

/**
 * 粗略判断读取到的内容是否为二进制，避免文件没有 NUL 但控制字符/解码替换字符很多时
 * 仍被当文本打开成乱码（兜底保护，正常入口已用 binary 标记提前隐藏）
 * @param content 文件内容
 * @returns 是否像二进制内容
 */
export function looksBinaryContent(content: string): boolean {
  if (content.includes('\u0000') || content.includes('\uFFFD')) return true;
  const sample = content.slice(0, 4096);
  if (sample.length === 0) return false;
  let control = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c) control += 1;
  }
  return control / sample.length > 0.05;
}

/**
 * 打开源文件编辑对话框
 * @param path 文件路径
 * @param allowHostFiles 是否允许调用宿主 files 能力（手动切到其他项目时为 false）
 */
export async function editDiffSource(path: string, allowHostFiles: boolean): Promise<void> {
  if (!allowHostFiles) {
    void host.toast({ kind: 'info', message: t('project.editSourceSessionOnly') }).catch(() => {});
    return;
  }
  try {
    const file = await host.readFile(path);
    // 兜底：即使未先拿到 binary 标记，也不把含 NUL 的二进制内容当文本编辑
    if (looksBinaryContent(file.content)) {
      void host.toast({ kind: 'error', message: t('file.binaryFile') }).catch(() => {});
      return;
    }
    showTextDialog({
      title: t('file.editSource'),
      subtitle: path,
      path,
      content: file.content,
      onSave: async (next) => { await host.writeFile(path, next); },
    });
  } catch (error) {
    void host.toast({
      kind: 'error',
      message: t('file.editFailed'),
      copy: { text: error instanceof Error ? error.message : String(error) },
      dismiss: true,
    }).catch(() => {});
  }
}
