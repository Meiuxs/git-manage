/**
 * cherry-pick / revert 冲突对话框接线
 *
 * 冲突发生后刷新仓库视图并弹出与 merge / rebase 一致的冲突对话框：
 * 列出冲突文件、逐文件解决（接受当前版本 / 传入版本 / 标记已解决）、继续、
 * 跳过（仅 cherry-pick）或放弃。冲突状态下工作区顶部横幅同样提供继续/跳过/放弃入口。
 */

import type { ServiceClient } from '../service';
import { WORKSPACE_REFRESH_EVENT } from '../state';
import { showMergeConflictDialog } from './dialogs';
import { showThreeWayMergeDialog } from './three-way-merge';

/** 触发切换本地更改视图并选中文件的自定义事件名 */
export const OPEN_WORKSPACE_FILE_EVENT = 'gm:open-workspace-file';

/**
 * 展示 cherry-pick / revert 冲突对话框
 * @param service 服务客户端
 * @param directory 仓库目录
 * @param mode 进行中的操作类型
 * @param reloadCommits 刷新提交列表的回调（由调用方提供，避免循环依赖）
 */
export async function showSequenceConflictDialog(
  service: ServiceClient,
  directory: string,
  mode: 'cherry-pick' | 'revert',
  reloadCommits: () => Promise<void>,
): Promise<void> {
  const refresh = async (): Promise<void> => {
    await reloadCommits();
    window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
  };

  // 先刷新再读取冲突列表，确保拿到 git 刚写入的进行中状态
  await refresh().catch(() => {});
  let conflicts: string[] = [];
  try {
    const status = await service.getWorkspaceStatus(directory);
    conflicts = status.conflicted ?? [];
  } catch {
    conflicts = [];
  }

  /** 继续后若停在下一个冲突，重新展示最新的冲突列表 */
  const reopenIfStillConflicted = async (): Promise<void> => {
    const status = await service.getWorkspaceStatus(directory).catch(() => null);
    if (status && status.operation === mode && status.conflicted.length > 0) {
      void showSequenceConflictDialog(service, directory, mode, reloadCommits);
    }
  };

  showMergeConflictDialog({
    conflicts,
    mode,
    onAbort: async () => {
      await service.abortOperation(directory, mode);
      await refresh();
    },
    onContinue: async () => {
      try {
        await service.continueOperation(directory, mode);
      } catch (e) {
        await refresh().catch(() => {});
        throw e;
      }
      await refresh();
      await reopenIfStillConflicted();
    },
    ...(mode === 'cherry-pick'
      ? {
          onSkip: async () => {
            await service.skipOperation(directory, mode);
            await refresh();
            await reopenIfStillConflicted();
          },
        }
      : {}),
    onOpenFile: (path: string) => {
      window.dispatchEvent(new CustomEvent(OPEN_WORKSPACE_FILE_EVENT, { detail: { path } }));
    },
    onResolve: async (path, action) => {
      await service.resolveConflict(directory, path, action);
      await refresh();
    },
    onOpenMergeEditor: (path) => {
      showThreeWayMergeDialog({
        service,
        directory,
        path,
        onResolved: async () => {
          await refresh();
          await reopenIfStillConflicted();
        },
      });
    },
  });
}
