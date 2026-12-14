/**
 * workspace-context-menu 测试：按侧裁剪菜单、冲突提示、点击关闭
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { hideWorkspaceContextMenu, showWorkspaceContextMenu } from '../components/workspace-context-menu';

function actions() {
  return {
    onStage: vi.fn(),
    onUnstage: vi.fn(),
    onDiscard: vi.fn(),
    onShowDiff: vi.fn(),
    onCopyPath: vi.fn(),
    onEditSource: vi.fn(),
  };
}

afterEach(() => hideWorkspaceContextMenu());

describe('showWorkspaceContextMenu', () => {
  it('未暂存文件提供暂存与丢弃，不提供取消暂存', () => {
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'unstaged', 'modified', actions());
    expect(document.querySelector('[data-action="stage"]')).not.toBeNull();
    expect(document.querySelector('[data-action="discard"]')).not.toBeNull();
    expect(document.querySelector('[data-action="unstage"]')).toBeNull();
  });

  it('已暂存文件提供取消暂存，不提供暂存与丢弃', () => {
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'staged', 'modified', actions());
    expect(document.querySelector('[data-action="unstage"]')).not.toBeNull();
    expect(document.querySelector('[data-action="stage"]')).toBeNull();
    expect(document.querySelector('[data-action="discard"]')).toBeNull();
  });

  it('冲突文件额外显示一条禁用提示', () => {
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'unstaged', 'conflicted', actions());
    expect((document.querySelector('[data-action="conflict-hint"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('点击菜单项执行动作并关闭菜单', () => {
    const callbacks = actions();
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'unstaged', 'modified', callbacks);
    (document.querySelector('[data-action="stage"]') as HTMLElement).click();
    expect(callbacks.onStage).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#gm-workspace-menu')).toBeNull();
  });

  it('Escape 关闭菜单', () => {
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'staged', 'modified', actions());
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('#gm-workspace-menu')).toBeNull();
  });
});
