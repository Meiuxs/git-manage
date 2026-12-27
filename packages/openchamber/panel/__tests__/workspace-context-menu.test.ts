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

  it('手动切到其他项目时禁用编辑源文件并提示原因', () => {
    const callbacks = { ...actions(), canEditSource: false };
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'unstaged', 'modified', callbacks);

    const edit = document.querySelector<HTMLButtonElement>('[data-action="edit-source"]')!;
    expect(edit.disabled).toBe(true);
    expect(edit.title).toContain('仅当前会话项目可编辑源文件');
    edit.click();
    expect(callbacks.onEditSource).not.toHaveBeenCalled();
  });

  it('二进制/已删除文件不显示编辑源文件菜单项', () => {
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'unstaged', 'untracked', {
      ...actions(),
      sourceEditable: false,
    });
    expect(document.querySelector('[data-action="edit-source"]')).toBeNull();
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

  it('方向键移动高亮项，Enter 执行当前项并关闭菜单', () => {
    const callbacks = actions();
    showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'unstaged', 'modified', callbacks);
    const items = Array.from(document.querySelectorAll<HTMLElement>('.gm-ctx-item:not(:disabled)'));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(items[0]!.classList.contains('gm-menu-active')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(items[1]!.classList.contains('gm-menu-active')).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(callbacks.onDiscard).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#gm-workspace-menu')).toBeNull();
  });

  it('菜单靠近视口边缘时夹取在视口内', () => {
    showWorkspaceContextMenu(
      new MouseEvent('contextmenu', { clientX: 0, clientY: 0 }),
      'staged',
      'modified',
      actions(),
    );
    const menu = document.querySelector('#gm-workspace-menu') as HTMLElement;
    expect(parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8);
    expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(8);
    hideWorkspaceContextMenu();

    showWorkspaceContextMenu(
      new MouseEvent('contextmenu', { clientX: window.innerWidth, clientY: window.innerHeight }),
      'staged',
      'modified',
      actions(),
    );
    const clamped = document.querySelector('#gm-workspace-menu') as HTMLElement;
    expect(parseFloat(clamped.style.left)).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(parseFloat(clamped.style.top)).toBeLessThanOrEqual(window.innerHeight - 8);
  });
});
