/**
 * 工作区文件右键菜单
 *
 * 与历史视图的文件菜单分开：这里的动作是暂存/取消暂存/丢弃，
 * 不依赖提交上下文（commitHash/baseHash），避免把两套语义混在一个菜单里。
 */

import { html } from '../html';
import { t } from '../i18n';
import type { WorkspaceSection } from '../state';
import { bindMenuKeyboard } from './menu-keyboard';

/** 菜单与视口边缘的最小间距 */
const VIEWPORT_MARGIN = 8;

/** 菜单动作 */
export interface WorkspaceMenuActions {
  onStage: () => void;
  onUnstage: () => void;
  onDiscard: () => void;
  onShowDiff: () => void;
  onCopyPath: () => void;
  onEditSource: () => void;
  /** 手动切到其他项目时为 false：宿主文件能力仍指向会话项目 */
  canEditSource?: boolean;
  /** 当前文件是否为可编辑的文本源文件（二进制/已删除为 false，直接不显示该菜单项） */
  sourceEditable?: boolean;
  /** 冲突文件：使用当前版本（ours）并标记已解决 */
  onUseOurs?: () => void;
  /** 冲突文件：使用传入版本（theirs）并标记已解决 */
  onUseTheirs?: () => void;
  /** 冲突文件：保留工作区内容并标记已解决（git add） */
  onMarkResolved?: () => void;
}

/** 当前打开的菜单 */
let menuElement: HTMLElement | null = null;
/** 全局监听清理函数 */
let detachGlobal: (() => void) | null = null;

/** 关闭工作区菜单 */
export function hideWorkspaceContextMenu(): void {
  menuElement?.remove();
  menuElement = null;
  detachGlobal?.();
  detachGlobal = null;
}

/** 菜单项定义 */
interface MenuItem {
  action: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  run?: () => void;
}

/**
 * 打开工作区文件菜单
 * @param event 右键事件（用于定位）
 * @param section 文件所在侧
 * @param status 文件状态（冲突文件额外给提示项）
 * @param actions 动作回调
 */
export function showWorkspaceContextMenu(
  event: MouseEvent,
  section: WorkspaceSection,
  status: string,
  actions: WorkspaceMenuActions,
): void {
  hideWorkspaceContextMenu();

  const items: MenuItem[] = [];
  if (section === 'unstaged') {
    items.push({ action: 'stage', label: t('workspace.stage'), run: actions.onStage });
    // 冲突文件尚未 git add，checkout 无法丢弃（path is unmerged），不提供误导性入口
    if (status !== 'conflicted') {
      items.push({ action: 'discard', label: t('workspace.discard'), danger: true, run: actions.onDiscard });
    }
  } else {
    items.push({ action: 'unstage', label: t('workspace.unstage'), run: actions.onUnstage });
  }
  items.push({ action: 'show-diff', label: t('file.showDiff'), run: actions.onShowDiff });
  if (status === 'conflicted') {
    // 冲突文件提供逐文件解决动作；调用方未提供回调时退回原提示项
    const hasResolveActions = Boolean(
      actions.onUseOurs || actions.onUseTheirs || actions.onMarkResolved,
    );
    if (hasResolveActions) {
      if (actions.onUseOurs) {
        items.push({
          action: 'use-ours',
          label: t('workspace.useOurs'),
          title: t('workspace.useOursTitle'),
          run: actions.onUseOurs,
        });
      }
      if (actions.onUseTheirs) {
        items.push({
          action: 'use-theirs',
          label: t('workspace.useTheirs'),
          title: t('workspace.useTheirsTitle'),
          run: actions.onUseTheirs,
        });
      }
      if (actions.onMarkResolved) {
        items.push({
          action: 'mark-resolved',
          label: t('workspace.markResolved'),
          title: t('workspace.markResolvedTitle'),
          run: actions.onMarkResolved,
        });
      }
    } else {
      items.push({ action: 'conflict-hint', label: t('workspace.conflictStageHint'), disabled: true });
    }
  }
  items.push({ action: 'copy-path', label: t('workspace.copyPath'), run: actions.onCopyPath });
  const canEditSource = actions.canEditSource !== false;
  if (actions.sourceEditable !== false) {
    items.push({
      action: 'edit-source',
      label: t('file.editSource'),
      disabled: !canEditSource,
      title: canEditSource ? undefined : t('project.editSourceSessionOnly'),
      run: actions.onEditSource,
    });
  }

  const menu = html`
    <div class="gm-ctx-menu gm-workspace-menu gm-menu" role="menu" id="gm-workspace-menu"></div>
  `;
  menu.style.left = `${event.clientX}px`;
  menu.style.top = `${event.clientY}px`;

  for (const item of items) {
    const button = html`
      <button type="button" class="gm-ctx-item${item.danger ? ' gm-ctx-item-danger' : ''}${item.disabled ? ' gm-ctx-item-disabled' : ''}"
        role="menuitem" data-action="${item.action}" ${item.disabled ? 'disabled aria-disabled="true"' : ''}>${item.label}</button>
    `;
    if (item.title) button.title = item.title;
    button.addEventListener('click', () => {
      hideWorkspaceContextMenu();
      item.run?.();
    });
    menu.appendChild(button);
  }

  const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.appendChild(menu);
  menuElement = menu;

  // 菜单靠近视口右/下边缘时向内收，避免被裁掉
  const rect = menu.getBoundingClientRect();
  const width = rect.width || menu.offsetWidth;
  const height = rect.height || menu.offsetHeight;
  const left = Math.max(VIEWPORT_MARGIN, Math.min(event.clientX, window.innerWidth - width - VIEWPORT_MARGIN));
  const top = Math.max(VIEWPORT_MARGIN, Math.min(event.clientY, window.innerHeight - height - VIEWPORT_MARGIN));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const firstEnabled = menu.querySelector<HTMLElement>('.gm-ctx-item:not(:disabled)');
  firstEnabled?.focus({ preventScroll: true });

  const onPointerDown = (pointerEvent: MouseEvent): void => {
    if (!menu.contains(pointerEvent.target as Node)) hideWorkspaceContextMenu();
  };
  const disposeKeyboard = bindMenuKeyboard({
    container: menu,
    itemSelector: '.gm-ctx-item',
    isDisabled: item => (item as HTMLButtonElement).disabled,
    onClose: () => hideWorkspaceContextMenu(),
    onEscape: () => {
      hideWorkspaceContextMenu();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    },
  });
  document.addEventListener('mousedown', onPointerDown, true);
  detachGlobal = () => {
    document.removeEventListener('mousedown', onPointerDown, true);
    disposeKeyboard();
  };
}
