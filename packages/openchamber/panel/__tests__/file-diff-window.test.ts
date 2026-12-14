/**
 * 变更文件大窗口单元测试
 * 覆盖树/列表切换、过滤、选中预览、换行、右键回调与关闭。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { showFileDiffWindow } from '../components/file-diff-window';
import { showTextDialog } from '../components/file-dialogs';
import type { FileDiff } from '../state';
import type { ServiceClient } from '../service';
import { setLocale } from '../i18n';

/** 测试差异 */
const diffs: FileDiff[] = [
  {
    path: 'src/app.ts',
    additions: 3,
    deletions: 1,
    lines: [
      { type: 'context', content: 'const a = 1;', oldLine: 1, newLine: 1 },
      { type: 'add', content: 'const b = 2;', newLine: 2 },
    ],
  },
  { path: 'src/lib/util.ts', additions: 1, deletions: 0, lines: [] },
  { path: 'README.md', additions: 2, deletions: 2, lines: [] },
];

/** 打开窗口 */
function openWindow(overrides: Partial<Parameters<typeof showFileDiffWindow>[0]> = {}) {
  return showFileDiffWindow({
    title: '变更文件',
    diffs,
    selectedPath: 'src/app.ts',
    service: {} as ServiceClient,
    directory: '/repo',
    ...overrides,
  });
}

describe('file-diff-window', () => {
  afterEach(() => {
    setLocale('zh-CN');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.innerHTML = '';
  });

  it('默认树状展示全部文件，并渲染初始选中文件的差异', () => {
    setLocale('zh-CN');
    const handle = openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;

    expect(overlay.querySelector('[data-dir-path="src"]')).toBeTruthy();
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(3);
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('src/app.ts');
    expect(overlay.querySelectorAll('.gm-diff-line')).toHaveLength(2);
    expect(handle).toBeTruthy();
  });

  it('点击文件更新预览；过滤框按路径筛选；可切换列表视图', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;

    (overlay.querySelector('[data-path="README.md"]') as HTMLElement).click();
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('README.md');

    const filter = overlay.querySelector('[data-role="filter"]') as HTMLInputElement;
    filter.value = 'util';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(overlay.querySelectorAll('[data-path]')).toHaveLength(1);

    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    (overlay.querySelector('[data-view="flat"]') as HTMLElement).click();
    expect(overlay.querySelector('.gm-file-tree')).toBeNull();
    expect(overlay.querySelector('[data-path="src/app.ts"]')?.textContent).toContain('src/app.ts');
  });

  it('换行按钮切换内容 class 与按下态', () => {
    openWindow();
    const overlay = document.getElementById('git-file-diff-window')!;
    const content = overlay.querySelector('[data-role="content"]') as HTMLElement;
    const wrap = overlay.querySelector('[data-action="wrap"]') as HTMLElement;

    wrap.click();
    expect(content.classList.contains('gm-wrap-lines')).toBe(true);
    expect(wrap.getAttribute('aria-pressed')).toBe('true');

    wrap.click();
    expect(content.classList.contains('gm-wrap-lines')).toBe(false);
  });

  it('右键文件回调携带选中函数，关闭按钮与 Escape 都能关闭', () => {
    const onFileContextMenu = vi.fn();
    openWindow({ onFileContextMenu });
    const overlay = document.getElementById('git-file-diff-window')!;

    const file = overlay.querySelector('[data-path="src/lib/util.ts"]') as HTMLElement;
    file.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(onFileContextMenu).toHaveBeenCalledTimes(1);
    const select = onFileContextMenu.mock.calls[0]![2] as () => void;
    select();
    expect(overlay.querySelector('[data-role="preview-path"]')?.textContent).toBe('src/lib/util.ts');

    (overlay.querySelector('[data-action="close"]') as HTMLElement).click();
    expect(document.getElementById('git-file-diff-window')).toBeNull();

    openWindow();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('重复打开只保留一个窗口，旧窗口的 document 监听被清理', () => {
    const first = openWindow();
    const second = openWindow({ title: '第二次' });

    expect(document.querySelectorAll('#git-file-diff-window')).toHaveLength(1);
    expect(document.getElementById('git-file-diff-window')?.textContent).toContain('第二次');
    // 关闭其中一个句柄不会误删新窗口
    first.close();
    expect(document.getElementById('git-file-diff-window')).toBeTruthy();
    second.close();
    expect(document.getElementById('git-file-diff-window')).toBeNull();
  });

  it('Escape 只关闭最上层对话框，底层大窗口保持打开', () => {
    openWindow();
    showTextDialog({ title: '查看', content: 'text', readOnly: true });

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(document.getElementById('git-file-text-dialog')).toBeNull();
    expect(document.getElementById('git-file-diff-window')).toBeTruthy();
  });
});
