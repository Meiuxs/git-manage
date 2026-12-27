import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { showCommandPalette, type CommandPaletteItem } from '../components/command-palette';
import { setLocale, t } from '../i18n';
import { expectThemedClass } from './theme-helpers';

vi.mock('../host', () => ({
  host: { toast: vi.fn().mockResolvedValue(undefined) },
}));

/** 取当前命令面板 */
function palette(): HTMLElement {
  return document.querySelector('.gm-command-overlay') as HTMLElement;
}

/** 取命令搜索框 */
function searchInput(): HTMLInputElement {
  return document.querySelector('.gm-command-input') as HTMLInputElement;
}

/** 输入搜索词并触发过滤 */
function typeQuery(value: string): void {
  const input = searchInput();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 构造一组命令 */
function makeItems(overrides: Partial<Record<string, Partial<CommandPaletteItem>>> = {}) {
  const runRefresh = vi.fn();
  const runWorkspace = vi.fn();
  const runPull = vi.fn();
  const items: CommandPaletteItem[] = [
    {
      id: 'refresh',
      category: 'repository',
      label: '刷新',
      keywords: ['reload'],
      shortcut: 'F5',
      run: runRefresh,
      ...overrides.refresh,
    },
    {
      id: 'workspace',
      category: 'navigate',
      label: '本地更改',
      run: runWorkspace,
      ...overrides.workspace,
    },
    {
      id: 'pull',
      category: 'repository',
      label: '拉取',
      disabledReason: '没有可拉取的远程分支',
      run: runPull,
      ...overrides.pull,
    },
  ];
  return { items, runRefresh, runWorkspace, runPull };
}

describe('showCommandPalette', () => {
  beforeEach(() => {
    setLocale('zh-CN');
    document.body.innerHTML = '<button id="trigger" type="button">open</button>';
    (document.getElementById('trigger') as HTMLButtonElement).focus();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    setLocale('zh-CN');
  });

  it('具备对话框与 combobox/listbox 语义，打开后聚焦搜索框且只展示可用结果', () => {
    showCommandPalette({ items: makeItems().items });
    const overlay = palette();
    expectThemedClass(overlay, 'gm-command-overlay');
    expect(overlay.getAttribute('role')).toBe('dialog');
    expect(overlay.getAttribute('aria-modal')).toBe('true');
    expect(overlay.getAttribute('aria-labelledby')).toBeTruthy();

    const input = searchInput();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('placeholder')).toBe(t('command.placeholder'));
    const list = document.getElementById(input.getAttribute('aria-controls')!);
    expect(list?.getAttribute('role')).toBe('listbox');
    expect(list?.getAttribute('aria-label')).toBe(t('command.listLabel'));

    const options = Array.from(list!.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options).toHaveLength(3);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    expect(options[2]?.getAttribute('aria-disabled')).toBe('true');
    expect(options[2]?.querySelector('.gm-command-reason')?.textContent).toBe('没有可拉取的远程分支');
    expect(options[0]?.querySelector('.gm-command-shortcut')?.textContent).toBe('F5');
    expect(options[1]?.querySelector('.gm-command-category')?.textContent).toBe(t('command.groupNavigate'));
    // 状态区供读屏播报结果数量
    expect(document.querySelector('.gm-command-status')?.textContent).toBe(
      t('command.resultCount', { count: 3, total: 3 }),
    );
  });

  it('键盘上下循环、Home/End 定位，Enter 执行并关闭、归还焦点', () => {
    const { items, runRefresh, runWorkspace } = makeItems();
    showCommandPalette({ items });
    const input = searchInput();

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(input.getAttribute('aria-activedescendant')).toContain('workspace');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(input.getAttribute('aria-activedescendant')).toContain('pull');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(input.getAttribute('aria-activedescendant')).toContain('refresh');

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(runRefresh).toHaveBeenCalledTimes(1);
    expect(runWorkspace).not.toHaveBeenCalled();
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(document.getElementById('trigger'));
  });

  it('禁用项 Enter 不执行、不关闭，并就地说明原因；Esc 关闭后归还焦点', () => {
    const { items, runPull } = makeItems();
    showCommandPalette({ items });
    const input = searchInput();
    typeQuery('拉取');
    expect(document.querySelectorAll('.gm-command-item')).toHaveLength(1);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(runPull).not.toHaveBeenCalled();
    expect(palette()).not.toBeNull();
    expect(document.querySelector('.gm-command-status')?.textContent).toBe('没有可拉取的远程分支');
    expect(document.activeElement).toBe(input);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(document.getElementById('trigger'));
  });

  it('支持别名搜索；无结果时显示空态与清除入口，清除后恢复全部命令', () => {
    const { items } = makeItems();
    showCommandPalette({ items });
    typeQuery('reload');
    expect(document.querySelectorAll('.gm-command-item')).toHaveLength(1);
    expect(document.querySelector('.gm-command-label')?.textContent).toBe('刷新');

    typeQuery('not-a-command');
    const empty = document.querySelector('[data-command-empty]') as HTMLElement;
    expect(empty.hidden).toBe(false);
    expect((document.querySelector('.gm-command-list') as HTMLElement).hidden).toBe(true);
    expect(empty.querySelector('.gm-command-empty-title')?.textContent).toBe(t('command.empty'));
    expect((document.querySelector('[data-command-clear]') as HTMLElement).hidden).toBe(false);

    (document.querySelector('[data-command-empty-clear]') as HTMLButtonElement).click();
    expect(searchInput().value).toBe('');
    expect(searchInput().getAttribute('aria-activedescendant')).toContain('refresh');
    expect(empty.hidden).toBe(true);
    expect((document.querySelector('.gm-command-list') as HTMLElement).hidden).toBe(false);
    expect(document.querySelectorAll('.gm-command-item')).toHaveLength(3);
  });

  it('点击禁用项给出原因且保持打开，点击可用项则执行并关闭', () => {
    const { items, runWorkspace, runPull } = makeItems();
    showCommandPalette({ items });
    const options = Array.from(document.querySelectorAll<HTMLButtonElement>('.gm-command-item'));
    options[2]!.click();
    expect(runPull).not.toHaveBeenCalled();
    expect(palette()).not.toBeNull();
    expect(document.querySelector('.gm-command-status')?.textContent).toBe('没有可拉取的远程分支');

    options[1]!.click();
    expect(runWorkspace).toHaveBeenCalledTimes(1);
    expect(palette()).toBeNull();
  });

  it('重复打开只保留一个面板并复用搜索焦点，点击遮罩关闭', () => {
    const { items } = makeItems();
    showCommandPalette({ items });
    const input = searchInput();
    (document.activeElement as HTMLElement | null)?.blur();
    showCommandPalette({ items });
    expect(document.querySelectorAll('.gm-command-overlay')).toHaveLength(1);
    expect(document.activeElement).toBe(input);

    palette().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(palette()).toBeNull();
  });
});
