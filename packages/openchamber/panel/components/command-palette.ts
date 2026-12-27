/**
 * 命令面板（Ctrl/Cmd+K）
 *
 * 提供一条不依赖图标识别与记忆快捷键的统一入口：
 * 搜索命令、显示禁用原因、方向键选择、Enter 执行、Esc 关闭。
 * 复用对话框壳的焦点陷阱/归还与顶层遮罩判断，不重复实现危险操作。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import { matchesSearch } from '../search-match';
import {
  focusFirstDialogControl,
  registerDialogClose,
  setupDialogShell,
  type DialogShellHandle,
} from './dialogs';

/** 命令分组 */
export type CommandCategory = 'navigate' | 'repository' | 'view' | 'help';

/** 单条命令 */
export interface CommandPaletteItem {
  /** 稳定标识（用于 DOM id 与测试定位） */
  id: string;
  /** 当前语言下的可读名称 */
  label: string;
  /** 命令分组 */
  category: CommandCategory;
  /** 只在搜索时使用的别名/关键词（不会直接展示） */
  keywords?: readonly string[];
  /** 快捷键提示（只展示，不负责注册） */
  shortcut?: string;
  /** 非空表示不可用，并在行内展示原因 */
  disabledReason?: string | null;
  /** 执行命令；调用前面板已关闭并归还焦点 */
  run: () => void | Promise<void>;
}

/** 打开参数 */
export interface CommandPaletteOptions {
  items: readonly CommandPaletteItem[];
}

const CATEGORY_LABEL_KEYS: Record<CommandCategory, string> = {
  navigate: 'command.groupNavigate',
  repository: 'command.groupRepository',
  view: 'command.groupView',
  help: 'command.groupHelp',
};

/** 只允许同时打开一个命令面板；已存在时把焦点还给搜索框 */
function focusExistingPalette(): boolean {
  const existing = document.querySelector<HTMLElement>('.gm-command-overlay');
  if (!existing) return false;
  existing.querySelector<HTMLInputElement>('.gm-command-input')?.focus();
  return true;
}

/**
 * 打开命令面板
 * @param options 命令列表（每次打开时按当前状态重新生成）
 */
export function showCommandPalette(options: CommandPaletteOptions): void {
  if (focusExistingPalette()) return;
  const items = options.items;
  const overlay = html`
    <div class="gm-dialog-overlay gm-command-overlay">
      <div class="gm-dialog-panel gm-command-panel">
        <div class="gm-dialog-title gm-command-title">${t('command.title')}</div>
        <div class="gm-command-search-row">
          <span class="gm-command-search-icon" aria-hidden="true">${getIcon('search')}</span>
          <input type="search" class="gm-command-input" role="combobox"
            aria-autocomplete="list" aria-expanded="true" aria-controls="gm-command-list"
            aria-label="${t('command.placeholder')}" placeholder="${t('command.placeholder')}"
            autocomplete="off" spellcheck="false" />
          <button type="button" class="gm-command-clear" data-command-clear hidden></button>
        </div>
        <div id="gm-command-list" class="gm-command-list" role="listbox"
          aria-label="${t('command.listLabel')}"></div>
        <div class="gm-command-empty" data-command-empty hidden>
          <div class="gm-command-empty-title">${t('command.empty')}</div>
          <div class="gm-command-empty-hint">${t('command.emptyHint')}</div>
          <button type="button" class="gm-command-empty-clear" data-command-empty-clear>
            ${t('command.clear')}
          </button>
        </div>
        <div class="gm-command-footer" aria-hidden="true">
          <span class="gm-command-hint"><kbd>↑</kbd><kbd>↓</kbd>${t('command.hintNavigate')}</span>
          <span class="gm-command-hint"><kbd>Enter</kbd>${t('command.hintRun')}</span>
          <span class="gm-command-hint"><kbd>Esc</kbd>${t('command.hintClose')}</span>
        </div>
        <div class="gm-command-status" role="status" aria-live="polite"></div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const input = overlay.querySelector<HTMLInputElement>('.gm-command-input')!;
  const clearButton = overlay.querySelector<HTMLButtonElement>('[data-command-clear]')!;
  const list = overlay.querySelector<HTMLElement>('.gm-command-list')!;
  const empty = overlay.querySelector<HTMLElement>('[data-command-empty]')!;
  const emptyClear = overlay.querySelector<HTMLButtonElement>('[data-command-empty-clear]')!;
  const status = overlay.querySelector<HTMLElement>('.gm-command-status')!;
  clearButton.textContent = t('command.clear');

  let shell: DialogShellHandle | null = null;
  let untrack: (() => void) | null = null;
  let closed = false;
  let query = '';
  let filtered: CommandPaletteItem[] = [];
  let activeIndex = -1;

  /** 关闭面板并归还焦点到打开前的元素（由对话框壳负责） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** 把活动项滚动到可视区，并同步 combobox 的 aria-activedescendant */
  const syncActive = (scroll: boolean): void => {
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('.gm-command-item'));
    buttons.forEach((button, index) => {
      const active = index === activeIndex;
      button.dataset.active = active ? 'true' : 'false';
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        input.setAttribute('aria-activedescendant', button.id);
        if (scroll) button.scrollIntoView?.({ block: 'nearest' });
      }
    });
    if (activeIndex < 0) input.removeAttribute('aria-activedescendant');
  };

  /** 执行命令：关闭面板、归还焦点后再触发，避免状态变化影响对话框壳 */
  const execute = (item: CommandPaletteItem | undefined): void => {
    if (!item) return;
    if (item.disabledReason) {
      status.textContent = item.disabledReason;
      input.focus({ preventScroll: true });
      return;
    }
    close();
    try {
      const result = item.run();
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch((error) => {
          console.error(JSON.stringify({
            prefix: '[command-palette]',
            event: 'run_failed',
            command: item.id,
            error: String(error),
          }));
        });
      }
    } catch (error) {
      console.error(JSON.stringify({
        prefix: '[command-palette]',
        event: 'run_failed',
        command: item.id,
        error: String(error),
      }));
    }
  };

  /** 按查询重新过滤并渲染列表 */
  const render = (): void => {
    filtered = items.filter((item) => matchesSearch(
      [item.label, ...(item.keywords ?? [])].join(' '),
      query,
    ));
    activeIndex = filtered.length > 0 ? 0 : -1;
    list.innerHTML = '';
    clearButton.hidden = query.length === 0;
    empty.hidden = filtered.length > 0;
    list.hidden = filtered.length === 0;
    status.textContent = t('command.resultCount', { count: filtered.length, total: items.length });

    for (const item of filtered) {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = `gm-command-option-${item.id}`;
      button.className = 'gm-command-item';
      button.dataset.commandId = item.id;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', 'false');
      button.tabIndex = -1;
      if (item.disabledReason) button.setAttribute('aria-disabled', 'true');

      const main = document.createElement('span');
      main.className = 'gm-command-main';
      const label = document.createElement('span');
      label.className = 'gm-command-label';
      label.textContent = item.label;
      main.appendChild(label);
      if (item.disabledReason) {
        const reason = document.createElement('span');
        reason.className = 'gm-command-reason';
        reason.textContent = item.disabledReason;
        main.appendChild(reason);
      }

      const meta = document.createElement('span');
      meta.className = 'gm-command-meta';
      const category = document.createElement('span');
      category.className = 'gm-command-category';
      category.textContent = t(CATEGORY_LABEL_KEYS[item.category]);
      meta.appendChild(category);
      if (item.shortcut) {
        const shortcut = document.createElement('kbd');
        shortcut.className = 'gm-command-shortcut';
        shortcut.textContent = item.shortcut;
        meta.appendChild(shortcut);
      }

      button.append(main, meta);
      const index = filtered.indexOf(item);
      button.addEventListener('mousedown', (event) => {
        // 保持焦点在搜索框，方向键可继续使用
        event.preventDefault();
      });
      button.addEventListener('mousemove', () => {
        if (activeIndex !== index) {
          activeIndex = index;
          syncActive(false);
        }
      });
      button.addEventListener('click', () => { execute(item); });
      list.appendChild(button);
    }
    syncActive(true);
  };

  /** 移动活动项（循环，不由方向键跳过禁用项，便于读取行内原因） */
  const moveActive = (delta: number): void => {
    if (filtered.length === 0) return;
    activeIndex = (activeIndex + delta + filtered.length) % filtered.length;
    syncActive(true);
  };

  const setQuery = (value: string): void => {
    query = value;
    input.value = value;
    render();
  };

  input.addEventListener('input', () => {
    query = input.value;
    render();
  });
  clearButton.addEventListener('click', () => {
    setQuery('');
    input.focus({ preventScroll: true });
  });
  emptyClear.addEventListener('click', () => {
    setQuery('');
    input.focus({ preventScroll: true });
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === 'Home' && filtered.length > 0) {
      event.preventDefault();
      activeIndex = 0;
      syncActive(true);
    } else if (event.key === 'End' && filtered.length > 0) {
      event.preventDefault();
      activeIndex = filtered.length - 1;
      syncActive(true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(filtered[activeIndex]);
    }
  });

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });

  shell = setupDialogShell(overlay, { onEscape: close });
  render();
  focusFirstDialogControl(overlay, input);
  input.select();
}
