/**
 * 分支与提交相关命令
 * 所有 git 操作都委托给 core，本层只负责用户交互与错误提示。
 */

import * as vscode from 'vscode';
import {
  checkout,
  checkoutNew,
  createBranch,
  deleteBranch,
  deleteRemoteBranch,
  getBranches,
  isBranchMerged,
  renameBranch,
} from '@git-manage/core';
import { requireRepository } from '../repository';

/** 分支树节点的最小形状（避免与视图模块互相引用） */
interface BranchNodeLike {
  kind: 'branch';
  branch: { name: string; isCurrent: boolean; isRemote: boolean; remote?: string };
}

/** 从命令参数解析出的分支信息 */
interface BranchArg {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  remote?: string;
}

/**
 * 从命令参数中取出分支信息
 * 支持从树节点或命令面板直接传入
 * @param arg 命令参数
 * @returns 分支信息；无法解析时返回 null
 */
function readBranchArg(arg: unknown): BranchArg | null {
  if (!arg || typeof arg !== 'object') return null;
  const node = arg as BranchNodeLike;
  if (node.kind !== 'branch' || !node.branch) return null;
  return {
    name: node.branch.name,
    isCurrent: node.branch.isCurrent,
    isRemote: node.branch.isRemote,
    remote: node.branch.remote,
  };
}

/**
 * 判断错误信息是否表示分支未合并（兼容中英文 git 输出）
 * @param message 错误信息
 * @returns 是否未合并
 */
function isNotMergedMessage(message: string): boolean {
  return /not fully merged/i.test(message) || /未完全合并|尚未合并|未合并/.test(message);
}

/**
 * 判断删除本地分支失败是否因为未合并
 * 优先匹配错误文案；本地化文案不匹配时回退到 core 的 merge-base 判定
 * @param message 错误信息
 * @param name 分支名
 * @param root 仓库根目录
 * @returns 是否未合并
 */
async function isUnmergedBranchError(message: string, name: string, root: string): Promise<boolean> {
  if (isNotMergedMessage(message)) return true;
  try {
    return !(await isBranchMerged(name, { cwd: root }));
  } catch {
    return false;
  }
}

/**
 * 拆分远程跟踪分支名为远程名与远程分支路径
 * @param name 分支名（如 origin/feature/x）
 * @param remote 已知远程名（可选，含 / 时依赖该字段）
 * @returns 远程名与远程分支路径
 */
function splitRemoteBranch(name: string, remote?: string): { remote: string; branch: string } | null {
  const remoteName = remote || name.split('/')[0];
  if (!remoteName) return null;
  const prefix = `${remoteName}/`;
  if (!name.startsWith(prefix) || name.length === prefix.length) return null;
  return { remote: remoteName, branch: name.slice(prefix.length) };
}

/**
 * 切换分支
 * @param arg 分支树节点
 */
export async function checkoutBranchCommand(arg?: unknown): Promise<void> {
  const root = await requireRepository();
  if (!root) return;

  const fromTree = readBranchArg(arg);
  let target = fromTree?.name;
  let targetIsRemote = fromTree?.isRemote ?? false;
  let targetRemote = fromTree?.remote;

  if (!target) {
    // 命令面板调用：让用户从分支列表中选
    try {
      const all = await getBranches(root);
      const picked = await vscode.window.showQuickPick(
        all.map(b => ({
          label: b.name,
          description: b.isRemote ? '远程' : '本地',
          isRemote: b.isRemote,
          remote: b.remote,
        })),
        { placeHolder: '选择要切换的分支' },
      );
      target = picked?.label;
      targetIsRemote = picked?.isRemote ?? false;
      targetRemote = picked?.remote;
    } catch (err) {
      void vscode.window.showErrorMessage(`读取分支失败：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }
  if (!target) return;

  if (fromTree?.isCurrent) {
    void vscode.window.showInformationMessage(`已经是当前分支：${target}`);
    return;
  }

  try {
    let infoTarget = target;
    if (targetIsRemote) {
      // 远程跟踪分支：优先切换同名本地分支，否则基于远程分支创建本地跟踪分支
      const parsed = splitRemoteBranch(target, targetRemote);
      if (!parsed) {
        void vscode.window.showErrorMessage(`无法解析远程分支：${target}`);
        return;
      }
      const localName = parsed.branch;
      const all = await getBranches(root);
      const localExists = all.some(b => !b.isRemote && b.name === localName);
      if (localExists) await checkout(localName, { cwd: root });
      else await checkoutNew(localName, { cwd: root }, target);
      infoTarget = localName;
    } else {
      await checkout(target, { cwd: root });
    }
    void vscode.window.showInformationMessage(`已切换到 ${infoTarget}`);
    void vscode.commands.executeCommand('gitManager.refresh');
  } catch (err) {
    void vscode.window.showErrorMessage(`切换分支失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 新建分支
 * 对齐 IDEA：可选择是否在创建后检出
 */
export async function createBranchCommand(): Promise<void> {
  const root = await requireRepository();
  if (!root) return;

  const name = await vscode.window.showInputBox({
    prompt: '新分支名称',
    placeHolder: '例如 feature/login',
    validateInput: (value) => (value.trim() ? undefined : '分支名不能为空'),
  });
  if (!name) return;

  // 与 OpenChamber 面板一致：默认检出，用户可取消
  const checkoutAfter = await vscode.window.showQuickPick(
    [
      { label: '创建并检出', description: '创建后立即切换', value: true },
      { label: '仅创建', description: '不切换当前分支', value: false },
    ],
    { placeHolder: '创建后是否切换到新分支？' },
  );
  if (!checkoutAfter) return;

  try {
    if (checkoutAfter.value) {
      await checkoutNew(name, { cwd: root });
    } else {
      await createBranch(name, { cwd: root });
    }
    void vscode.window.showInformationMessage(
      checkoutAfter.value ? `已创建并切换到 ${name}` : `已创建分支 ${name}`,
    );
    void vscode.commands.executeCommand('gitManager.refresh');
  } catch (err) {
    void vscode.window.showErrorMessage(`创建分支失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 删除分支
 * 未合并时询问是否强制删除，与 IDEA 一致
 * @param arg 分支树节点
 */
export async function deleteBranchCommand(arg?: unknown): Promise<void> {
  const root = await requireRepository();
  if (!root) return;

  const target = readBranchArg(arg);
  if (!target) {
    void vscode.window.showWarningMessage('请从分支列表中右键选择要删除的分支');
    return;
  }
  if (target.isCurrent) {
    void vscode.window.showWarningMessage('当前分支不能删除');
    return;
  }

  if (target.isRemote) {
    try {
      const parsed = splitRemoteBranch(target.name, target.remote);
      if (!parsed) {
        void vscode.window.showErrorMessage(`无法解析远程分支：${target.name}`);
        return;
      }
      await deleteRemoteBranch(parsed.remote, parsed.branch, { cwd: root });
      void vscode.window.showInformationMessage(`已删除远程分支 ${target.name}`);
      void vscode.commands.executeCommand('gitManager.refresh');
    } catch (err) {
      void vscode.window.showErrorMessage(`删除远程分支失败：${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }

  try {
    await deleteBranch(target.name, { cwd: root });
    void vscode.window.showInformationMessage(`已删除分支 ${target.name}`);
    void vscode.commands.executeCommand('gitManager.refresh');
    return;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 未合并：git 用 -d 会拒绝，询问是否强制删除（兼容中英文输出）
    if (await isUnmergedBranchError(message, target.name, root)) {
      const force = await vscode.window.showWarningMessage(
        `${target.name} 尚未合并，强制删除将丢失其提交`,
        { modal: true },
        '强制删除',
      );
      if (force !== '强制删除') return;
      try {
        await deleteBranch(target.name, { cwd: root }, true);
        void vscode.window.showInformationMessage(`已强制删除分支 ${target.name}`);
        void vscode.commands.executeCommand('gitManager.refresh');
      } catch (forceErr) {
        void vscode.window.showErrorMessage(
          `强制删除失败：${forceErr instanceof Error ? forceErr.message : String(forceErr)}`,
        );
      }
      return;
    }
    void vscode.window.showErrorMessage(`删除分支失败：${message}`);
  }
}

/**
 * 重命名分支
 * @param arg 分支树节点
 */
export async function renameBranchCommand(arg?: unknown): Promise<void> {
  const root = await requireRepository();
  if (!root) return;

  const target = readBranchArg(arg);
  if (!target) {
    void vscode.window.showWarningMessage('请从分支列表中右键选择要重命名的分支');
    return;
  }
  if (target.isRemote) {
    void vscode.window.showWarningMessage('远程分支不能重命名');
    return;
  }

  const newName = await vscode.window.showInputBox({
    prompt: `重命名 ${target.name}`,
    value: target.name,
    validateInput: (value) => (value.trim() ? undefined : '分支名不能为空'),
  });
  if (!newName || newName === target.name) return;

  try {
    await renameBranch(target.name, newName, { cwd: root });
    void vscode.window.showInformationMessage(`已重命名为 ${newName}`);
    void vscode.commands.executeCommand('gitManager.refresh');
  } catch (err) {
    void vscode.window.showErrorMessage(`重命名失败：${err instanceof Error ? err.message : String(err)}`);
  }
}
