/**
 * 文件右键菜单组件
 *
 * 菜单项全部对应真实 Git 操作（不再只写 console）：
 * - 显示差异 / 新窗口显示差异
 * - 与本地比较 / 比较改动前与本地
 * - 编辑源文件（宿主 files 能力）/ 打开仓库版本（只读）
 * - 回滚选中更改 / 摘取选中更改
 * - 创建补丁 / 从版本获取 / 此处为止的历史
 */

import { html } from '../html';
import { FileDiff } from '../state';
import { t } from '../i18n';
import { getState } from '../state';
import { ServiceClient } from '../service';
import { host } from '../host';
import { showConfirmDialog, showPromptDialog } from './dialogs';
import { showOperationError } from './errors';
import { showFileDiffWindow } from './file-diff-window';
import { showFileHistoryDialog, showTextDialog } from './file-dialogs';
import { bindMenuKeyboard } from './menu-keyboard';
import { canEditSource, looksBinaryContent } from './file-diff-actions';

/** 菜单项类型 */
interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  /** 禁用态（仅展示，不可点击执行） */
  disabled?: boolean;
  /** 禁用原因（鼠标悬停提示） */
  title?: string;
  action: () => void | Promise<void>;
}

interface MenuSeparator {
  type: 'separator';
}

/** 文件右键菜单上下文（当前提交与内联选中回调） */
export interface FileContextMenuOptions {
  /** 当前查看的提交哈希；为空时版本相关项禁用 */
  commitHash?: string | null;
  /** 当前提交的父提交哈希；比较改动前 / 从版本获取的默认值 */
  baseHash?: string | null;
  /** 当前右侧列表展示的差异（新窗口打开时使用） */
  diffs?: FileDiff[];
  /** 侧栏内联「显示差异」回调（参数为被操作文件路径） */
  onShowDiff?: (path: string) => void;
  /**
   * 是否允许通过宿主 files 能力读写源文件
   * 手动切到其他项目时为 false：宿主 files 始终指向会话项目
   */
  allowHostFiles?: boolean;
}

/** 隐藏文件右键菜单 */
let disposeKeyboard: (() => void) | null = null;
let disposeOutsideClick: (() => void) | null = null;
let outsideTimer: ReturnType<typeof setTimeout> | null = null;

export function hideFileContextMenu(): void {
  disposeKeyboard?.();
  disposeKeyboard = null;
  disposeOutsideClick?.();
  disposeOutsideClick = null;
  if (outsideTimer !== null) {
    clearTimeout(outsideTimer);
    outsideTimer = null;
  }
  const existing = document.getElementById('git-file-context-menu');
  if (!existing) return;
  existing.remove();
}

/**
 * 取短哈希
 * @param hash 完整哈希
 * @returns 前 7 位
 */
function shortHash(hash: string | null | undefined): string {
  return hash ? hash.slice(0, 7) : '';
}

/**
 * 以成功 toast 收尾（失败由调用方 showOperationError 处理）
 * @param message 提示文案
 */
function toastSuccess(message: string): void {
  void host.toast({ kind: 'success', message }).catch(() => {});
}

/** 显示文件右键菜单 */
export function showFileContextMenu(
  e: MouseEvent,
  fileDiff: FileDiff,
  service: ServiceClient,
  directory: string,
  options: FileContextMenuOptions = {}
): void {
  hideFileContextMenu();

  const commit = options.commitHash ?? null;
  const base = options.baseHash ?? null;
  const allowHostFiles = options.allowHostFiles !== false;
  const openWindow = (
    diffs: FileDiff[],
    selectedPath: string,
    title: string,
    extra: {
      getDiffs?: () => FileDiff[];
      reloadDiffs?: (ignoreWhitespace: boolean) => Promise<FileDiff[]>;
      loadFullContext?: (diff: FileDiff) => Promise<FileDiff>;
    } = {},
  ): void => {
    showFileDiffWindow({
      title,
      diffs,
      selectedPath,
      service,
      directory,
      commitHash: commit,
      baseHash: base,
      allowHostFiles,
      onShowDiff: options.onShowDiff,
      ...extra,
      // 大窗口里继续右键时复用同一菜单；「显示差异」回到当前窗口选中
      onFileContextMenu: (event, diff, select) => {
        showFileContextMenu(event, diff, service, directory, {
          ...options,
          diffs,
          onShowDiff: select,
        });
      },
    });
  };

  const items: (MenuItem | MenuSeparator)[] = [
    {
      label: t('file.showDiff'),
      action: () => {
        options.onShowDiff?.(fileDiff.path);
      },
    },
    {
      label: t('file.showDiffNew'),
      action: () => {
        const diffs = options.diffs?.length ? options.diffs : [fileDiff];
        // 仅当传入列表就是全局状态中的差异时跟随其刷新（忽略空白切换后 state.diffs 会更新）
        const followsState = getState().diffs === diffs;
        openWindow(diffs, fileDiff.path, t('file.changedFiles'), {
          ...(commit && followsState ? { getDiffs: () => getState().diffs } : {}),
          ...(commit
            ? {
                loadFullContext: (diff: FileDiff) => service.getFileDiff(
                  directory,
                  diff.path,
                  base ?? '',
                  commit,
                  diff.oldPath,
                  getState().diffIgnoreWhitespace,
                  true,
                ),
              }
            : {}),
        });
      },
    },
    { type: 'separator' },
    {
      label: t('file.compareLocal'),
      disabled: !commit,
      action: async () => {
        if (!commit) return;
        try {
          const ignoreWs = getState().diffIgnoreWhitespace;
          const diffs = ignoreWs
            ? await service.diffVsLocal(directory, commit, true)
            : await service.diffVsLocal(directory, commit);
          if (diffs.length === 0) {
            void host.toast({ kind: 'info', message: t('file.localNoDiff') }).catch(() => {});
            return;
          }
          const target = diffs.find(d => d.path === fileDiff.path || d.oldPath === fileDiff.path) ?? diffs[0]!;
          openWindow(diffs, target.path, `${t('file.compareLocal')} · ${shortHash(commit)}`, {
            reloadDiffs: (ignoreWhitespace) => service.diffVsLocal(directory, commit, ignoreWhitespace),
            loadFullContext: (diff) => service.getFileDiff(
              directory,
              diff.path,
              commit,
              '',
              diff.oldPath,
              getState().diffIgnoreWhitespace,
              true,
            ),
          });
        } catch (error) {
          showOperationError(error, 'file.compareFailed', '[file-context-menu]', 'compare_local_error');
        }
      },
    },
    {
      label: t('file.compareBeforeLocal'),
      disabled: !commit || !base,
      action: async () => {
        if (!commit || !base) return;
        try {
          const ignoreWs = getState().diffIgnoreWhitespace;
          const diff = ignoreWs
            ? await service.getFileDiff(directory, fileDiff.path, base, '', fileDiff.oldPath, true)
            : await service.getFileDiff(directory, fileDiff.path, base, '', fileDiff.oldPath);
          openWindow([diff], diff.path, `${t('file.compareBeforeLocal')} · ${shortHash(base)}`, {
            reloadDiffs: async (ignoreWhitespace) => [
              await service.getFileDiff(directory, fileDiff.path, base, '', fileDiff.oldPath, ignoreWhitespace),
            ],
            loadFullContext: (target) => service.getFileDiff(
              directory,
              target.path,
              base,
              '',
              target.oldPath,
              getState().diffIgnoreWhitespace,
              true,
            ),
          });
        } catch (error) {
          showOperationError(error, 'file.compareFailed', '[file-context-menu]', 'compare_before_local_error');
        }
      },
    },
    { type: 'separator' },
    ...(canEditSource(fileDiff) ? [{
      label: t('file.editSource'),
      disabled: !allowHostFiles,
      title: allowHostFiles ? undefined : t('project.editSourceSessionOnly'),
      action: async () => {
        if (!allowHostFiles) return;
        try {
          // 通过宿主 files 能力读取工作区文件；路径相对当前打开的项目
          const file = await host.readFile(fileDiff.path);
          // 兜底：二进制内容不进入文本编辑器
          if (looksBinaryContent(file.content)) {
            void host.toast({ kind: 'error', message: t('file.binaryFile') }).catch(() => {});
            return;
          }
          showTextDialog({
            title: t('file.editSource'),
            subtitle: fileDiff.path,
            path: fileDiff.path,
            content: file.content,
            onSave: async (next) => {
              await host.writeFile(fileDiff.path, next);
            },
          });
        } catch (error) {
          showOperationError(error, 'file.editFailed', '[file-context-menu]', 'edit_source_error');
        }
      },
    }] : []),
    {
      label: t('file.openRepoVersion'),
      disabled: !commit,
      action: async () => {
        if (!commit) return;
        try {
          const result = await service.getFileContent(directory, fileDiff.path, commit);
          if (result.binary) {
            void host.toast({ kind: 'error', message: t('file.binaryFile') }).catch(() => {});
            return;
          }
          showTextDialog({
            title: t('file.openRepoVersion'),
            subtitle: `${fileDiff.path} @ ${shortHash(commit)}`,
            path: fileDiff.path,
            content: result.content,
            readOnly: true,
            truncated: result.truncated,
          });
        } catch (error) {
          showOperationError(error, 'file.loadFailed', '[file-context-menu]', 'open_repo_version_error');
        }
      },
    },
    { type: 'separator' },
    {
      label: t('file.revertChanges'),
      danger: true,
      disabled: !commit,
      action: () => {
        if (!commit) return;
        showConfirmDialog(t('file.revertConfirm', { path: fileDiff.path }), async () => {
          try {
            await service.revertFile(directory, fileDiff.path, commit, fileDiff.oldPath);
            toastSuccess(t('file.revertDone', { path: fileDiff.path }));
          } catch (error) {
            showOperationError(error, 'file.revertFailed', '[file-context-menu]', 'revert_file_error');
          }
        }, true);
      },
    },
    {
      label: t('file.cherryPickChanges'),
      disabled: !commit,
      action: () => {
        if (!commit) return;
        showConfirmDialog(t('file.applyConfirm', { path: fileDiff.path }), async () => {
          try {
            await service.applyFileChanges(directory, fileDiff.path, commit, fileDiff.oldPath);
            toastSuccess(t('file.applyDone', { path: fileDiff.path }));
          } catch (error) {
            showOperationError(error, 'file.applyFailed', '[file-context-menu]', 'apply_file_error');
          }
        });
      },
    },
    { type: 'separator' },
    {
      label: t('file.createPatch'),
      disabled: !commit,
      action: async () => {
        if (!commit) return;
        try {
          const result = await service.getFilePatch(
            directory,
            fileDiff.path,
            base ?? '',
            commit,
            fileDiff.oldPath,
          );
          if (!result.patch.trim()) {
            void host.toast({ kind: 'info', message: t('file.noDiff') }).catch(() => {});
            return;
          }
          showTextDialog({
            title: t('file.createPatch'),
            subtitle: fileDiff.path,
            language: 'diff',
            content: result.patch,
            readOnly: true,
            note: allowHostFiles ? undefined : t('project.patchSessionOnly'),
            onSaveAs: allowHostFiles
              ? (content) => {
                const fileName = fileDiff.path.split('/').pop() || 'changes';
                showPromptDialog(
                  t('file.saveAs'),
                  [{ label: t('file.patchSavePath'), value: `${fileName}.patch` }],
                  async ([target]) => {
                    if (!target) return;
                    try {
                      await host.writeFile(target, content);
                      toastSuccess(t('file.saveDone'));
                    } catch (saveError) {
                      showOperationError(saveError, 'file.saveFailed', '[file-context-menu]', 'save_patch_error');
                    }
                  },
                );
              }
              : undefined,
          });
        } catch (error) {
          showOperationError(error, 'file.patchFailed', '[file-context-menu]', 'create_patch_error');
        }
      },
    },
    {
      label: t('file.getFromRevision'),
      disabled: !commit,
      action: () => {
        if (!commit) return;
        showPromptDialog(
          t('file.getFromRevision'),
          [{
            label: t('file.revisionLabel'),
            value: base ? shortHash(base) : '',
            placeholder: 'HEAD~1',
          }],
          ([revision]) => {
            if (!revision) return;
            showConfirmDialog(
              t('file.checkoutConfirm', { path: fileDiff.path, revision }),
              async () => {
                try {
                  await service.checkoutFile(directory, fileDiff.path, revision);
                  toastSuccess(t('file.checkoutDone', { path: fileDiff.path }));
                } catch (error) {
                  showOperationError(error, 'file.checkoutFailed', '[file-context-menu]', 'checkout_file_error');
                }
              },
              true,
            );
          },
        );
      },
    },
    {
      label: t('file.historyUpTo'),
      disabled: !commit,
      action: async () => {
        if (!commit) return;
        try {
          const commits = await service.getFileHistory(directory, fileDiff.path, commit, 50);
          showFileHistoryDialog({ path: fileDiff.path, revision: commit, commits });
        } catch (error) {
          showOperationError(error, 'file.historyFailed', '[file-context-menu]', 'file_history_error');
        }
      },
    },
  ];

  const menu = html`
    <div id="git-file-context-menu" class="gm-filectx-menu gm-menu" role="menu" style="
      left: ${e.clientX}px;
      top: ${e.clientY}px;
    "></div>
  `;

  for (const item of items) {
    if ('type' in item && item.type === 'separator') {
      const sep = document.createElement('div');
      sep.className = 'gm-filectx-sep';
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);
      continue;
    }

    const menuItem = item as MenuItem;
    const el = document.createElement('div');
    el.textContent = menuItem.label;
    el.className = menuItem.disabled
      ? 'gm-filectx-item gm-filectx-item-disabled'
      : menuItem.danger
        ? 'gm-filectx-item gm-filectx-item-danger'
        : 'gm-filectx-item';
    el.setAttribute('role', 'menuitem');
    if (menuItem.disabled) el.setAttribute('aria-disabled', 'true');
    if (menuItem.title) el.title = menuItem.title;
    menu.appendChild(el);
  }

  menu.addEventListener('mouseenter', (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu && !findItem(items, target.textContent)?.disabled) {
      target.classList.add('gm-filectx-item-hover');
    }
  }, true);

  menu.addEventListener('mouseleave', (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (target && target.parentElement === menu) {
      target.classList.remove('gm-filectx-item-hover');
    }
  }, true);

  menu.addEventListener('click', async (ev) => {
    const target = (ev.target as HTMLElement).closest('div');
    if (!target || target.parentElement !== menu) return;

    const item = findItem(items, target.textContent);
    // 禁用项（如缺少提交上下文时的版本操作）点击不执行也不关闭菜单
    if (!item || item.disabled) return;
    hideFileContextMenu();
    await item.action();
  });

  document.body.appendChild(menu);

  // 超出视口时向左/上收，避免菜单被裁掉
  const rect = menu.getBoundingClientRect();
  if (rect.width > 0 && e.clientX + rect.width > window.innerWidth) {
    menu.style.left = `${Math.max(0, window.innerWidth - rect.width)}px`;
  }
  if (rect.height > 0 && e.clientY + rect.height > window.innerHeight) {
    menu.style.top = `${Math.max(0, window.innerHeight - rect.height)}px`;
  }

  disposeKeyboard = bindMenuKeyboard({
    container: menu,
    itemSelector: '.gm-filectx-item',
    isDisabled: (item) => item.classList.contains('gm-filectx-item-disabled'),
    onClose: hideFileContextMenu,
  });

  outsideTimer = setTimeout(() => {
    outsideTimer = null;
    const closeHandler = (ev: MouseEvent) => {
      if (!menu.contains(ev.target as Node)) hideFileContextMenu();
    };
    document.addEventListener('click', closeHandler);
    disposeOutsideClick = () => document.removeEventListener('click', closeHandler);
  }, 0);
}

/**
 * 按文案查找菜单项
 * @param items 菜单项列表
 * @param label 文案
 * @returns 命中的菜单项
 */
function findItem(
  items: (MenuItem | MenuSeparator)[],
  label: string | null,
): MenuItem | undefined {
  return items.find(item => !('type' in item) && (item as MenuItem).label === label) as MenuItem | undefined;
}
