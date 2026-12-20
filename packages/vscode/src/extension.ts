/**
 * VS Code 插件入口
 * 注册分支/提交两个侧边栏视图与相关命令，并提供打开完整面板的入口。
 *
 * 说明：完整面板（Webview）在后续迭代实现，当前版本先用原生 TreeView 覆盖
 * 分支浏览与切换等高频操作。
 */

import * as vscode from 'vscode';
import { BranchesProvider } from './views/branches-view';
import { CommitsProvider } from './views/commits-view';
import { requireRepository, resolveRepository, sameRepositoryPath } from './repository';
import { GitPanelView, setPanelRoot, setPanelStore, focusPanel, focusCommitInPanel } from './webview/panel';
import { handleRequest as handlePanelRequest } from './webview/handler';
import { initLogger, info, warn, getLogChannel } from './logger';
import { ensureGitAvailable } from './git-locator';
import { getGitVersion, isGitVersionAtLeast, MIN_GIT_VERSION } from '@git-manage/core';
import {
  checkoutBranchCommand,
  createBranchCommand,
  deleteBranchCommand,
  renameBranchCommand,
} from './commands/branches';

/** 当前仓库根目录缓存，随工作区变化失效 */
let currentRoot: string | null = null;

/** 当前激活编辑器所在工作区文件夹（用于过滤同一文件夹内的标签切换） */
let activeFolderPath: string | null = null;

/**
 * 插件激活
 * @param context 扩展上下文
 */
/**
 * 激活时返回的测试接口
 * 生产环境不依赖此返回值；集成测试用它直接驱动全部功能点
 */
export interface ExtensionTestApi {
  /** 同 webview 请求入口 */
  handleRequest: (method: string, params: Record<string, unknown>, root: string) => Promise<unknown>;
  /** 收藏存储 */
  store: { getFavorites: () => string[]; setFavorites: (names: string[]) => void };
}

export async function activate(context: vscode.ExtensionContext): Promise<ExtensionTestApi> {
  // 日志通道尽早初始化，后续任何失败都能查到
  initLogger({ debug: true });
  const logChannel = getLogChannel();
  if (logChannel) context.subscriptions.push(logChannel);
  // 版本号以扩展 package.json 为准，避免升级后日志仍显示旧版本
  const extensionVersion =
    (context as unknown as { extension?: { packageJSON?: { version?: string } } })
      .extension?.packageJSON?.version ?? 'unknown';
  info('extension', 'activate', { version: extensionVersion });

  // GUI 启动的 VS Code 往往找不到用户级安装的 git，先补齐 PATH
  const gitPath = ensureGitAvailable();
  if (!gitPath) {
    void vscode.window.showErrorMessage('未找到 git，请先安装 git 后重试');
  } else {
    // UOS 等发行版自带的 git 可能偏旧：提前提示，避免后续命令报 unknown option
    const gitVersion = await getGitVersion({ cwd: process.cwd() });
    info('extension', 'git_version', {
      version: gitVersion?.raw ?? 'unknown',
      minimum: MIN_GIT_VERSION,
    });
    if (gitVersion && !isGitVersionAtLeast(gitVersion)) {
      void vscode.window.showWarningMessage(
        `当前 git 版本 ${gitVersion.raw} 低于最低要求 ${MIN_GIT_VERSION}，部分 Git 功能可能不可用，请升级 git`
      );
    }
  }
  // 注册「显示日志」命令，便于用户与排查者直接打开
  context.subscriptions.push(
    vscode.commands.registerCommand('gitManager.showLogs', () => { logChannel?.show(true); }),
  );

  currentRoot = await resolveRepository();
  info('extension', 'repository_resolved', { root: currentRoot });

  // 收藏分支存在工作区状态里，不写进仓库
  const FAVORITES_KEY = 'gitManager.favorites';
  const store = {
    getFavorites: () => context.workspaceState.get<string[]>(FAVORITES_KEY, []),
    setFavorites: (names: string[]) => { void context.workspaceState.update(FAVORITES_KEY, names); },
  };
  setPanelStore(store);
  setPanelRoot(currentRoot);

  // 完整面板注册为底部面板视图（与问题/输出/终端同区），不是编辑器标签页
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('gitManager.panelView', new GitPanelView(), {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  const branchesProvider = new BranchesProvider(() => currentRoot);
  const commitsProvider = new CommitsProvider(() => currentRoot);

  const commitsView = vscode.window.createTreeView('gitManager.commits', {
    treeDataProvider: commitsProvider,
  });

  context.subscriptions.push(
    vscode.window.createTreeView('gitManager.branches', {
      treeDataProvider: branchesProvider,
      showCollapseAll: false,
    }),
    commitsView,
  );

  /** 刷新两个视图（同一仓库内保留提交列表的分支筛选，根目录变化时重置） */
  const refresh = async (): Promise<void> => {
    const previousRoot = currentRoot;
    currentRoot = await resolveRepository();
    info('extension', 'refresh', { root: currentRoot });
    setPanelRoot(currentRoot);
    branchesProvider.refresh();
    if (!sameRepositoryPath(previousRoot, currentRoot)) {
      commitsProvider.setBranch(undefined);
      commitsView.description = undefined;
    } else {
      commitsProvider.refresh();
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('gitManager.refresh', refresh),
    // 单击分支只筛选提交列表，不切换工作区分支
    vscode.commands.registerCommand('gitManager.selectBranch', (arg?: unknown) => {
      const name = readBranchName(arg);
      if (!name) return;
      commitsProvider.setBranch(name);
      // 标题标明当前筛选的分支，避免误以为列表是当前分支的
      commitsView.description = name;
    }),
    vscode.commands.registerCommand('gitManager.checkoutBranch', checkoutBranchCommand),
    vscode.commands.registerCommand('gitManager.createBranch', createBranchCommand),
    vscode.commands.registerCommand('gitManager.deleteBranch', deleteBranchCommand),
    vscode.commands.registerCommand('gitManager.renameBranch', renameBranchCommand),
    vscode.commands.registerCommand('gitManager.openPanel', async (commitHash?: unknown) => {
      info('extension', 'open_panel', { commitHash });
      const root = await requireRepository();
      if (!root) {
        warn('extension', 'open_panel_no_repo');
        return;
      }
      currentRoot = root;
      setPanelRoot(root);
      await focusPanel(typeof commitHash === 'string' ? commitHash : undefined);
    }),
    // 供焦点命令转发的提交定位请求
    vscode.commands.registerCommand('gitManager.focusCommit', (commitHash?: unknown) => {
      if (typeof commitHash === 'string' && commitHash) focusCommitInPanel(commitHash);
    }),
  );

  // 记录激活时的活动文件夹，避免启动后首次编辑器事件造成无谓刷新
  const activeEditor = vscode.window.activeTextEditor;
  if (activeEditor) {
    const folder = vscode.workspace.getWorkspaceFolder(activeEditor.document.uri);
    if (folder) activeFolderPath = folder.uri.fsPath;
  }

  // 工作区切换或活动编辑器切换仓库时刷新，保证视图与仓库状态一致
  let activeEditorSeq = 0;
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      activeFolderPath = null;
      void refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) return;
      const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
      if (!folder) return;
      const folderPath = folder.uri.fsPath;
      // 同一工作区文件夹内的标签切换无需重新解析仓库
      if (activeFolderPath && sameRepositoryPath(folderPath, activeFolderPath)) return;
      activeFolderPath = folderPath;
      const seq = ++activeEditorSeq;
      void (async () => {
        const root = await resolveRepository();
        if (seq !== activeEditorSeq) return;
        // 规范化比较路径：Windows 下 git 返回正斜杠，fsPath 是反斜杠
        if (sameRepositoryPath(root, currentRoot)) return;
        currentRoot = root;
        info('extension', 'active_editor_repository_changed', { root });
        setPanelRoot(root);
        branchesProvider.refresh();
        commitsProvider.setBranch(undefined);
        commitsView.description = undefined;
      })();
    }),
  );

  // 启动时若当前不在仓库中，给一次明确提示，避免用户面对空视图无从判断
  if (!currentRoot) {
    warn('extension', 'no_repository');
    void vscode.window.showInformationMessage('当前工作区不是 Git 仓库，Git Manager for VS Code 暂时没有可用内容');
  }

  // 暴露请求处理器供集成测试直接驱动全部功能点；
  // 正式使用时不依赖此返回值，导出仅为可测试性
  return {
    handleRequest: (method: string, params: Record<string, unknown>, root: string) =>
      handlePanelRequest(method as never, params as never, root, store),
    store: store,
  };
}

/**
 * 插件停用
 */
export function deactivate(): void {
  info('extension', 'deactivate');
  currentRoot = null;
  activeFolderPath = null;
}

/**
 * 从树节点参数中取出分支名
 * @param arg 命令参数
 * @returns 分支名；无法解析时返回 null
 */
function readBranchName(arg: unknown): string | null {
  if (!arg || typeof arg !== 'object') return null;
  const node = arg as { kind?: string; branch?: { name?: string } };
  if (node.kind !== 'branch' || !node.branch?.name) return null;
  return node.branch.name;
}
