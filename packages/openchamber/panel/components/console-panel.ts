/**
 * 控制台面板
 * 展示扩展自身执行过的 git 命令日志（命令、耗时、退出码、输出）。
 *
 * 能力边界：本扩展的 git 命令由 service 进程通过 execFile 直接执行，
 * 不经过宿主 shell 体系，因此订阅宿主 shell 看不到这些命令，
 * 改由 core 层在 gitExec 中记录环形缓冲、面板定时轮询增量。
 */

import { html } from '../html';
import { t } from '../i18n';
import { formatOperationError } from './errors';
import type { GitCommandLogEntry, ServiceClient } from '../service';
import type { HostClient } from '@openchamber/sdk';
import { host } from '../host';
import { getIcon } from '../icons';
import { mountButton, type ButtonHandle } from '@openchamber/sdk/ui';
import { showConfirmDialog } from './dialogs';

/** 轮询基础间隔（有新日志时） */
const POLL_INTERVAL_MS = 1000;
/** 空闲退避上限：无新日志时 1s → 2s → 4s → 5s */
const POLL_IDLE_MAX_INTERVAL_MS = 5000;

/** 控制台面板用到的宿主能力（测试可注入替身） */
type ConsoleHost = Pick<HostClient, 'toast' | 'writeClipboard'>;

/** 面板句柄 */
export interface ConsolePanelHandle {
  /** 释放定时器 */
  dispose: () => void;
}

/**
 * 格式化时间戳为本地时分秒
 * @param ts 毫秒时间戳
 * @returns 展示文本
 */
function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/**
 * 统计文本行数（忽略末尾换行带来的空行）
 * @param text 文本内容
 * @returns 行数
 */
function countLines(text: string): number {
  if (text.length === 0) return 0;
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text;
  return normalized.split(/\r?\n/).length;
}

/**
 * 复制文本到剪贴板：宿主通道优先，失败回退浏览器 Clipboard API 与 execCommand
 * @param text 待复制文本
 * @param hostClient 宿主客户端
 * @returns 是否复制成功
 */
async function copyText(text: string, hostClient: ConsoleHost): Promise<boolean> {
  try {
    await hostClient.writeClipboard(text);
    return true;
  } catch {
    // 继续回退
  }

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 继续回退
  }

  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * 创建控制台面板
 * @param container 挂载容器
 * @param service service 客户端
 * @param directory 仓库目录；为空则展示所有仓库的命令
 * @param hostClient 宿主客户端（复制 / toast 提示）
 * @returns 面板句柄
 */
export function createConsolePanel(
  container: HTMLElement,
  service: ServiceClient,
  directory: string,
  hostClient: ConsoleHost = host,
): ConsolePanelHandle {
  let disposed = false;
  /** 定时轮询器 */
  let pollTimer: number | null = null;
  /** 当前轮询间隔（无新日志时退避） */
  let pollDelay = POLL_INTERVAL_MS;
  /** 已拉取到的最大日志 id，用于增量拉取 */
  let lastId = 0;
  /** 当前展示的日志（旧→新） */
  let entries: GitCommandLogEntry[] = [];
  /** 当前展开查看输出的日志 id */
  let selectedId: number | null = null;
  /** 轮询请求是否在途，避免重叠请求重复追加日志 */
  let refreshing = false;
  /** 清空操作是否在途 */
  let clearing = false;
  /** 日志代次：清空后丢弃此前发出的刷新响应 */
  let generation = 0;
  /** 加载失败信息；成功刷新后清空 */
  let loadError: string | null = null;
  /** 上一次渲染输出对应的选中项，用于判断是否切换了命令 */
  let lastRenderedId: number | null = null;
  /** 清空按钮句柄（SDK UI Kit） */
  let clearHandle: ButtonHandle | null = null;
  /** 列表搜索词（小写） */
  let filterQuery = '';
  /** 是否只看失败命令 */
  let failedOnly = false;

  container.innerHTML = '';
  // 不覆盖容器尺寸：由调用方控制，面板自身占满下层
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.minHeight = '0';

  const header = html`
    <div class="gm-console-header">
      <span data-log-count class="gm-console-count">0</span>
      <span>${t('console.commandCount')}</span>
      <span class="gm-console-header-spacer"></span>
      <div data-log-clear class="gm-console-clear-slot"></div>
    </div>
  `;
  container.appendChild(header);

  const body = html`
    <div class="gm-console-body"></div>
  `;
  container.appendChild(body);

  // 左侧：筛选工具条 + 命令列表
  const side = html`
    <div class="gm-console-side">
      <div class="gm-console-filters">
        <div class="gm-console-search">
          <span class="gm-console-search-icon" aria-hidden="true">${getIcon('search')}</span>
          <input type="search" class="gm-console-filter-input" data-log-filter
            placeholder="${t('console.filterPlaceholder')}" aria-label="${t('console.filterLabel')}"
            spellcheck="false" autocomplete="off" />
          <button type="button" class="gm-console-filter-clear" data-log-filter-clear hidden
            title="${t('console.clearSearch')}" aria-label="${t('console.clearSearch')}">${getIcon('close')}</button>
        </div>
        <button type="button" class="gm-console-failed-toggle" data-log-failed-toggle hidden
          aria-pressed="false"></button>
      </div>
      <div data-log-list class="gm-console-list" role="listbox" tabindex="0"
        aria-label="${t('console.commandList')}"></div>
    </div>
  `;
  body.appendChild(side);

  // 右侧：选中命令的完整输出
  const outputEl = html`
    <div data-log-output class="gm-console-output"></div>
  `;
  body.appendChild(outputEl);

  const countEl = header.querySelector('[data-log-count]') as HTMLElement;
  const filterInput = side.querySelector('[data-log-filter]') as HTMLInputElement;
  const filterClearBtn = side.querySelector('[data-log-filter-clear]') as HTMLButtonElement;
  const failedToggleBtn = side.querySelector('[data-log-failed-toggle]') as HTMLButtonElement;
  const listEl = side.querySelector('[data-log-list]') as HTMLElement;

  /** 同步清空按钮的可用 / 加载态 */
  const updateClearState = (): void => {
    clearHandle?.update({ disabled: clearing || entries.length === 0, loading: clearing });
  };

  /** 构造一行列表项 */
  const buildRow = (entry: GitCommandLogEntry): HTMLElement => {
    const row = document.createElement('div');
    row.id = `gm-console-log-${entry.id}`;
    row.dataset.logId = String(entry.id);
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', selectedId === entry.id ? 'true' : 'false');
    row.className = 'gm-console-row'
      + (selectedId === entry.id ? ' gm-console-row-selected' : '')
      + (entry.ok ? '' : ' gm-console-row-fail');

    const cmd = document.createElement('div');
    cmd.className = 'gm-console-cmd';
    cmd.textContent = entry.command;
    cmd.title = entry.command;
    row.appendChild(cmd);

    const meta = document.createElement('div');
    meta.className = 'gm-console-meta';

    const status = document.createElement('span');
    status.className = `gm-console-status ${entry.ok ? 'gm-console-status-ok' : 'gm-console-status-fail'}`;
    const dot = document.createElement('span');
    dot.className = 'gm-console-status-dot';
    dot.setAttribute('aria-hidden', 'true');
    status.append(dot, document.createTextNode(entry.ok ? t('console.statusSuccess') : t('console.statusFailed')));
    meta.appendChild(status);

    const appendSep = (): void => {
      const sep = document.createElement('span');
      sep.className = 'gm-console-meta-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      meta.appendChild(sep);
    };
    const appendMeta = (cls: string, text: string): void => {
      const el = document.createElement('span');
      el.className = cls;
      el.textContent = text;
      meta.appendChild(el);
    };

    appendSep();
    appendMeta('gm-console-meta-time', formatTime(entry.startedAt));
    appendSep();
    appendMeta('gm-console-meta-duration', `${entry.durationMs}ms`);
    appendSep();
    appendMeta('gm-console-meta-exit', t('console.exitCode', { code: entry.exitCode }));

    row.appendChild(meta);
    row.addEventListener('click', () => {
      selectedId = entry.id;
      renderList();
      renderOutput();
    });
    return row;
  };

  /**
   * 判断单条命令是否匹配当前筛选条件
   * @param entry 命令日志
   * @returns 是否显示
   */
  const entryMatchesFilter = (entry: GitCommandLogEntry): boolean => {
    if (failedOnly && entry.ok) return false;
    if (!filterQuery) return true;
    const haystack = [
      entry.command,
      entry.cwd,
      entry.stdout,
      entry.stderr,
      String(entry.exitCode),
      entry.ok ? t('console.statusSuccess') : t('console.statusFailed'),
    ].join('\n').toLowerCase();
    return haystack.includes(filterQuery);
  };

  /** 当前筛选后可见的命令（旧→新） */
  const visibleEntries = (): GitCommandLogEntry[] => entries.filter(entryMatchesFilter);

  /** 同步筛选控件的隐藏/选中态与失败计数 */
  const syncFilterControls = (): void => {
    const failedCount = entries.filter(entry => !entry.ok).length;
    failedToggleBtn.hidden = failedCount === 0 && !failedOnly;
    failedToggleBtn.textContent = t('console.onlyFailed', { n: failedCount });
    failedToggleBtn.setAttribute('aria-pressed', failedOnly ? 'true' : 'false');
    filterClearBtn.hidden = filterQuery.length === 0;
  };

  /**
   * 筛选变化后校正选中项：保留仍可见的选中；否则选中最新可见命令
   * @param visible 当前可见命令（旧→新）
   */
  const reconcileSelection = (visible: GitCommandLogEntry[]): void => {
    if (visible.length === 0) {
      selectedId = null;
      return;
    }
    if (selectedId !== null && visible.some(entry => entry.id === selectedId)) return;
    selectedId = visible[visible.length - 1]!.id;
  };

  /** 清空筛选状态（不触发渲染） */
  const resetFilterState = (): void => {
    filterQuery = '';
    failedOnly = false;
    filterInput.value = '';
  };

  /**
   * 重置搜索与失败筛选并重绘
   * @param focus 是否把焦点放回搜索框
   */
  const resetFilters = (focus = false): void => {
    resetFilterState();
    reconcileSelection(visibleEntries());
    renderList(true);
    renderOutput();
    if (focus) filterInput.focus();
  };

  /**
   * 渲染左侧命令列表
   * @param resetScroll 是否把列表滚动归零（筛选变化时）
   */
  const renderList = (resetScroll = false): void => {
    const visible = visibleEntries();
    const filtered = filterQuery.length > 0 || failedOnly;
    countEl.textContent = filtered ? `${visible.length}/${entries.length}` : String(entries.length);
    syncFilterControls();
    const prevScrollTop = resetScroll ? 0 : listEl.scrollTop;
    listEl.setAttribute('aria-label', t('console.commandList'));
    listEl.innerHTML = '';

    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gm-console-empty' + (loadError ? ' gm-console-empty-error' : '');
      empty.textContent = loadError ? t('console.loadFailed') : t('console.noCommands');
      listEl.appendChild(empty);
      listEl.removeAttribute('aria-activedescendant');
    } else if (visible.length === 0) {
      const noMatch = html`
        <div class="gm-console-empty gm-console-no-match">
          <span>${t('console.noMatch')}</span>
          <button type="button" class="gm-console-action" data-log-clear-filter>${t('console.clearFilter')}</button>
        </div>
      `;
      noMatch.querySelector('[data-log-clear-filter]')?.addEventListener('click', () => resetFilters(true));
      listEl.appendChild(noMatch);
      listEl.removeAttribute('aria-activedescendant');
    } else {
      // 新命令在顶部，便于直接看到最近一次操作
      for (const entry of [...visible].reverse()) {
        listEl.appendChild(buildRow(entry));
      }
      if (selectedId !== null && visible.some(entry => entry.id === selectedId)) {
        listEl.setAttribute('aria-activedescendant', `gm-console-log-${selectedId}`);
      } else {
        listEl.removeAttribute('aria-activedescendant');
      }
    }

    listEl.scrollTop = prevScrollTop;
    updateClearState();
  };

  /** 复制文本并给出 toast 反馈 */
  const handleCopy = async (text: string): Promise<void> => {
    const ok = await copyText(text, hostClient);
    console.debug(JSON.stringify({
      prefix: '[console]',
      event: ok ? 'clipboard_copied' : 'clipboard_failed',
    }));
    void Promise.resolve(hostClient.toast({
      kind: ok ? 'success' : 'error',
      message: ok ? t('console.copied') : t('console.copyFailed'),
    })).catch(() => {});
  };

  /** 渲染加载失败状态（列表无数据时由输出区给出完整错误与重试） */
  const renderLoadError = (): HTMLElement => {
    const errorBox = html`
      <div class="gm-console-error" role="alert">
        <div class="gm-console-error-title">${t('console.loadFailed')}</div>
        <div class="gm-console-error-detail">${loadError ?? ''}</div>
        <button type="button" class="gm-console-action" data-log-retry>${t('console.retry')}</button>
      </div>
    `;
    errorBox.querySelector('[data-log-retry]')?.addEventListener('click', () => {
      void refresh();
    });
    return errorBox;
  };

  /**
   * 渲染右侧选中命令的输出
   */
  const renderOutput = (): void => {
    const sameSelection = selectedId !== null && selectedId === lastRenderedId;
    const prevScrollTop = outputEl.scrollTop;
    outputEl.innerHTML = '';

    if (entries.length === 0 && loadError) {
      lastRenderedId = null;
      outputEl.appendChild(renderLoadError());
      return;
    }

    if (selectedId === null) {
      const visible = visibleEntries();
      const placeholder = document.createElement('div');
      placeholder.className = 'gm-console-placeholder';
      placeholder.textContent = entries.length > 0 && visible.length === 0
        ? t('console.noMatch')
        : t('console.selectCommand');
      outputEl.appendChild(placeholder);
      lastRenderedId = null;
      return;
    }
    const entry = entries.find(e => e.id === selectedId);
    if (!entry) {
      const visible = visibleEntries();
      const placeholder = document.createElement('div');
      placeholder.className = 'gm-console-placeholder';
      placeholder.textContent = entries.length > 0 && visible.length === 0
        ? t('console.noMatch')
        : t('console.selectCommand');
      outputEl.appendChild(placeholder);
      lastRenderedId = null;
      return;
    }

    const hasOutput = entry.stdout.length > 0 || entry.stderr.length > 0;
    const detail = html`
      <div class="gm-console-detail">
        <div class="gm-console-command-head">
          <div class="gm-console-command-row">
            <div class="gm-console-command-line">
              <span class="gm-console-prompt" aria-hidden="true">$</span> <span class="gm-console-command-text">${entry.command}</span>
            </div>
            <button type="button" class="gm-console-action" data-action="copy-command"
              title="${t('console.copyCommand')}" aria-label="${t('console.copyCommand')}">
              ${getIcon('copy')}<span>${t('console.copyCommand')}</span>
            </button>
          </div>
          <div class="gm-console-info">
            <span class="gm-console-status ${entry.ok ? 'gm-console-status-ok' : 'gm-console-status-fail'}">
              <span class="gm-console-status-dot" aria-hidden="true"></span>
              ${entry.ok ? t('console.statusSuccess') : t('console.statusFailed')}
            </span>
            <span class="gm-console-meta-sep" aria-hidden="true">·</span>
            <span class="gm-console-meta-time">${formatTime(entry.startedAt)}</span>
            <span class="gm-console-meta-sep" aria-hidden="true">·</span>
            <span class="gm-console-meta-duration">${entry.durationMs}ms</span>
            <span class="gm-console-meta-sep" aria-hidden="true">·</span>
            <span class="gm-console-meta-exit">${t('console.exitCode', { code: entry.exitCode })}</span>
          </div>
          <div class="gm-console-cwd-row">
            <span class="gm-console-cwd-label">${t('console.cwd')}</span>
            <code class="gm-console-cwd" title="${entry.cwd}">${entry.cwd}</code>
            <button type="button" class="gm-console-action gm-console-action-icon" data-action="copy-cwd"
              title="${t('console.copyCwd')}" aria-label="${t('console.copyCwd')}">
              ${getIcon('copy')}
            </button>
          </div>
        </div>
        ${hasOutput ? html`
          <div class="gm-console-sections">
            <div class="gm-console-output-head">
              <span class="gm-console-output-title">${t('console.output')}</span>
              <button type="button" class="gm-console-action" data-action="copy-output"
                title="${t('console.copyOutput')}" aria-label="${t('console.copyOutput')}">
                ${getIcon('copy')}<span>${t('console.copyOutput')}</span>
              </button>
            </div>
            ${entry.stdout ? html`
              <section class="gm-console-section">
                <div class="gm-console-section-title">
                  <span>${t('console.stdout')}</span>
                  <span class="gm-console-section-count">${t('console.lines', { n: countLines(entry.stdout) })}</span>
                </div>
                <pre class="gm-console-block">${entry.stdout}</pre>
              </section>
            ` : ''}
            ${entry.stderr ? html`
              <section class="gm-console-section gm-console-section-error">
                <div class="gm-console-section-title">
                  <span>${t('console.stderr')}</span>
                  <span class="gm-console-section-count">${t('console.lines', { n: countLines(entry.stderr) })}</span>
                </div>
                <pre class="gm-console-block gm-console-block-stderr">${entry.stderr}</pre>
              </section>
            ` : ''}
          </div>
        ` : html`
          <div class="gm-console-empty-output">${t('console.noOutput')}</div>
        `}
      </div>
    `;

    detail.querySelector('[data-action="copy-command"]')?.addEventListener('click', () => {
      void handleCopy(entry.command);
    });
    detail.querySelector('[data-action="copy-cwd"]')?.addEventListener('click', () => {
      void handleCopy(entry.cwd);
    });
    detail.querySelector('[data-action="copy-output"]')?.addEventListener('click', () => {
      const combined = [entry.stdout, entry.stderr].filter(part => part.length > 0).join('\n');
      void handleCopy(combined);
    });

    outputEl.appendChild(detail);
    lastRenderedId = selectedId;
    outputEl.scrollTop = sameSelection ? prevScrollTop : 0;
  };

  /**
   * 拉取增量日志
   */
  /** 拉取增量日志，返回本次新增条数（用于空闲退避） */
  const refresh = async (): Promise<number> => {
    if (disposed || refreshing || clearing) return 0;
    refreshing = true;
    const gen = generation;
    const hadError = loadError !== null;
    let added = 0;
    try {
      const logs = await service.getCommandLogs(directory, lastId);
      if (disposed || gen !== generation) return 0;
      loadError = null;
      if (logs.length > 0) {
        added = logs.length;
        const visibleBefore = visibleEntries();
        const newestVisibleBefore = visibleBefore.length > 0
          ? visibleBefore[visibleBefore.length - 1]!.id
          : null;
        // 只有当前停留在最新一条可见命令（或尚未选中）时才跟随新日志，查看历史命令时不打断
        const followingNewest = selectedId === null || selectedId === newestVisibleBefore;
        lastId = Math.max(lastId, ...logs.map(l => l.id));
        entries = [...entries, ...logs];
        // 保持缓冲上限与 core 一致，避免长时间运行无限增长
        if (entries.length > 200) entries = entries.slice(-200);
        const visibleAfter = visibleEntries();
        if (visibleAfter.length === 0) {
          selectedId = null;
        } else if (
          followingNewest
          || selectedId === null
          || !visibleAfter.some(e => e.id === selectedId)
        ) {
          selectedId = visibleAfter[visibleAfter.length - 1]!.id;
        }
        renderList();
        renderOutput();
        console.debug(JSON.stringify({
          prefix: '[console]',
          event: 'logs_loaded',
          added: logs.length,
          total: entries.length,
        }));
      } else if (hadError) {
        // 失败后恢复正常：清掉错误态
        renderList();
        renderOutput();
      }
      return added;
    } catch (err) {
      if (disposed || gen !== generation) return 0;
      loadError = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ prefix: '[console]', event: 'load_error', error: loadError }));
      if (entries.length === 0) {
        renderList();
        renderOutput();
      }
      return 0;
    } finally {
      refreshing = false;
    }
  };

  /** 清空日志（同时清 service 端缓冲，否则下一轮又会拉回来） */
  const clearLogs = async (): Promise<void> => {
    generation += 1;
    clearing = true;
    updateClearState();
    try {
      await service.clearCommandLogs(directory);
      if (disposed) return;
      entries = [];
      selectedId = null;
      loadError = null;
      lastRenderedId = null;
      resetFilterState();
      renderList(true);
      renderOutput();
    } catch (err) {
      if (disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ prefix: '[console]', event: 'clear_error', error: message }));
      void Promise.resolve(hostClient.toast({
        kind: 'error',
        ...formatOperationError(message, 'console.clearFailed'),
        dismiss: true,
      })).catch(() => {});
    } finally {
      clearing = false;
      if (!disposed) updateClearState();
    }
  };

  /** 搜索框输入：实时过滤并保留可见选中项，否则跳到最新可见命令 */
  filterInput.addEventListener('input', () => {
    filterQuery = filterInput.value.trim().toLowerCase();
    reconcileSelection(visibleEntries());
    renderList(true);
    renderOutput();
  });

  filterInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (filterInput.value !== '' || failedOnly)) {
      event.preventDefault();
      resetFilters(true);
    } else if (event.key === 'ArrowDown' && entries.length > 0) {
      event.preventDefault();
      listEl.focus();
    }
  });

  filterClearBtn.addEventListener('click', () => {
    filterQuery = '';
    filterInput.value = '';
    reconcileSelection(visibleEntries());
    renderList(true);
    renderOutput();
    filterInput.focus();
  });

  failedToggleBtn.addEventListener('click', () => {
    failedOnly = !failedOnly;
    reconcileSelection(visibleEntries());
    renderList(true);
    renderOutput();
  });

  /** 键盘导航：↑/↓/Home/End 切换选中命令 */
  listEl.addEventListener('keydown', (event) => {
    if (entries.length === 0) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const ids = Array.from(listEl.querySelectorAll<HTMLElement>('[data-log-id]'))
      .map(el => Number(el.dataset.logId));
    if (ids.length === 0) return;
    const currentIndex = selectedId !== null ? ids.indexOf(selectedId) : -1;
    let nextIndex = currentIndex;
    if (event.key === 'ArrowDown') nextIndex = currentIndex < 0 ? 0 : Math.min(ids.length - 1, currentIndex + 1);
    else if (event.key === 'ArrowUp') nextIndex = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1);
    else if (event.key === 'Home') nextIndex = 0;
    else nextIndex = ids.length - 1;
    if (nextIndex < 0) return;
    selectedId = ids[nextIndex]!;
    renderList();
    renderOutput();
    listEl.querySelector<HTMLElement>(`[data-log-id="${selectedId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  });

  // 清空按钮改用 SDK UI Kit（handle 纳入 dispose 流程）
  clearHandle = mountButton(header.querySelector('[data-log-clear]') as HTMLElement, {
    label: t('console.clear'),
    variant: 'secondary',
    size: 'sm',
    disabled: true,
    onClick: () => {
      if (clearing || entries.length === 0) return;
      showConfirmDialog(t('console.clearConfirm'), () => {
        void clearLogs();
      }, true, undefined, { confirmLabel: t('console.clear') });
    },
  });

  /** 安排下一次轮询：有新增恢复基础间隔，空闲按指数退避到上限 */
  const schedulePoll = (delay: number): void => {
    if (disposed) return;
    pollTimer = window.setTimeout(() => {
      pollTimer = null;
      if (disposed) return;
      // 页面不可见时跳过请求，保持当前退避节奏
      if (document.visibilityState !== 'visible') {
        schedulePoll(pollDelay);
        return;
      }
      void refresh().then((added) => {
        if (disposed) return;
        pollDelay = added > 0
          ? POLL_INTERVAL_MS
          : Math.min(pollDelay * 2, POLL_IDLE_MAX_INTERVAL_MS);
        schedulePoll(pollDelay);
      });
    }, delay);
  };

  // 首屏拉全量，之后拉增量（git 命令没有推送通道；空闲自动退避）
  void refresh().then(() => {
    if (disposed) return;
    schedulePoll(pollDelay);
  });

  renderList();
  renderOutput();

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      pollTimer = null;
      clearHandle?.dispose();
      clearHandle = null;
      container.innerHTML = '';
    },
  };
}
