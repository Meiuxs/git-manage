/**
 * 组件导出
 */

export { createBranchPanel } from './branch-panel';
export { createCommitListPanel } from './commit-list';
export { createFileDiffPanel } from './file-diff';
export { showFileDiffWindow } from './file-diff-window';
export type { FileDiffWindowHandle, FileDiffWindowOptions } from './file-diff-window';
export { showFileHistoryDialog, showTextDialog } from './file-dialogs';
export { buildFileTree, renderFileTree } from './file-tree';
export { createCommitDetailPanel } from './commit-detail';
export { createConsolePanel } from './console-panel';
export type { ConsolePanelHandle } from './console-panel';
export { createWorktreesGroup } from './worktrees-group';
export type { WorktreesGroupHandle, WorktreeInfo } from './worktrees-group';
export { createStashGroup, STASHES_REFRESH_EVENT } from './stash-group';
export type { StashGroupHandle } from './stash-group';
export { createSidebar } from './sidebar';
export type { SidebarHandlers } from './sidebar';
export { showCompareBranchesView } from './compare-view';
export type { CompareViewHandle } from './compare-view';
export { hideContextMenu, showContextMenu, performBranchDelete } from './context-menu';
export {
  createProjectSwitcher,
  hideProjectMenu,
  showProjectMenu,
  sameDirectory,
} from './project-switcher';
export type {
  ProjectChoice,
  ProjectMenuOptions,
  ProjectSwitcherHandle,
  ProjectSwitcherOptions,
} from './project-switcher';
export { deleteBranches, resolveDeleteTargets } from './batch-delete';
export { hideFileContextMenu, showFileContextMenu } from './file-context-menu';
export { hideSettingsMenu, showSettingsMenu } from './settings-menu';
export { showRenameDialog, showCreateBranchDialog, showDateFilterDialog, showResetDialog, showGotoDialog } from './dialogs';
export { showAlertDialog } from './dialogs';
export { createViewNav } from './view-nav';
export type { ViewNavHandle } from './view-nav';
export { createWorkspaceView } from './workspace-view';
export type { WorkspaceViewHandle, WorkspaceViewOptions } from './workspace-view';
export { createWorkspaceFileList } from './workspace-file-list';
export type { WorkspaceFileListHandle, WorkspaceFileListOptions } from './workspace-file-list';
export { createCommitForm } from './commit-form';
export { createWorkspaceDiffPreview } from './workspace-diff-preview';
export { hideWorkspaceContextMenu, showWorkspaceContextMenu } from './workspace-context-menu';
export type { WorkspaceMenuActions } from './workspace-context-menu';
