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
