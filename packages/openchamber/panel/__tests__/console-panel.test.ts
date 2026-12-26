/**
 * 控制台面板单元测试
 * 覆盖：空态、命令列表渲染、默认选中与输出、键盘与点击切换、增量轮询与跟随、
 * 清空确认与失败提示、加载失败与重试、复制按钮、dispose 清理
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createConsolePanel } from '../components/console-panel';
import { setLocale, t } from '../i18n';
import type { GitCommandLogEntry, ServiceClient } from '../service';
import type { HostClient } from '@openchamber/sdk';

/** 构造一条命令日志 */
function log(overrides: Partial<GitCommandLogEntry> = {}): GitCommandLogEntry {
  return {
    id: 1,
    startedAt: new Date(2026, 0, 1, 10, 30, 15).getTime(),
    durationMs: 12,
    command: 'git status',
    cwd: '/repo',
    exitCode: 0,
    ok: true,
    stdout: '',
    stderr: '',
    ...overrides,
  };
}

type FakeHost = Pick<HostClient, 'toast' | 'writeClipboard'>;

/** 构造宿主替身 */
function fakeHost(overrides: Partial<FakeHost> = {}): FakeHost {
  return {
    toast: vi.fn().mockResolvedValue(undefined),
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('console-panel', () => {
  let container: HTMLElement;
  let dispose: (() => void) | null = null;

  beforeEach(() => {
    setLocale('zh-CN');
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    dispose?.();
    dispose = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** 创建面板并登记清理 */
  function create(service: Partial<ServiceClient>, hostClient: FakeHost = fakeHost()) {
    const handle = createConsolePanel(container, service as ServiceClient, '/repo', hostClient as unknown as HostClient);
    dispose = handle.dispose;
    return handle;
  }

  /** 只保留首屏请求，轮询不触发 */
  function mockLogs(entries: GitCommandLogEntry[]) {
    return vi.fn().mockImplementation((_dir: string, since: number) =>
      Promise.resolve(entries.filter(e => e.id > since)),
    );
  }

  /** 点击扩展确认对话框按钮（Kit 控件） */
  function clickDialog(which: 'ok' | 'cancel'): void {
    const selector = which === 'ok' ? '[data-confirm-ok] .oc-sdk-btn' : '[data-confirm-cancel] .oc-sdk-btn';
    (document.querySelector(selector) as HTMLElement | null)?.click();
  }

  it('没有命令时应显示空态', async () => {
    create({ getCommandLogs: mockLogs([]) });
    await new Promise(r => setTimeout(r, 0));

    expect(container.textContent).toContain('暂无 git 命令');
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('0');
  });

  it('应渲染命令列表与数量，失败命令展示状态与退出码', async () => {
    create({
      getCommandLogs: mockLogs([
        log(),
        log({ id: 2, command: 'git checkout -b dr', ok: false, exitCode: 128 }),
      ]),
    });
    await new Promise(r => setTimeout(r, 0));

    const rows = container.querySelectorAll('[data-log-id]');
    expect(rows.length).toBe(2);
    // 新的在顶部
    expect(rows[0].textContent).toContain('git checkout -b dr');
    expect(rows[0].textContent).toContain(t('console.statusFailed'));
    expect(rows[0].textContent).toContain(t('console.exitCode', { code: 128 }));
    expect(rows[0].querySelector('.gm-console-status-fail')).toBeTruthy();
    expect(rows[1].textContent).toContain('git status');
    expect(rows[1].textContent).toContain(t('console.statusSuccess'));
    expect(rows[1].querySelector('.gm-console-status-ok')).toBeTruthy();
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('2');

    const list = container.querySelector('[data-log-list]') as HTMLElement;
    expect(list.getAttribute('role')).toBe('listbox');
    expect(rows[0].getAttribute('role')).toBe('option');
    expect(rows[0].getAttribute('aria-selected')).toBe('true');
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-2');
  });

  it('默认选中最新命令并展示命令、目录与输出', async () => {
    create({
      getCommandLogs: mockLogs([
        log({ id: 1, command: 'git log', stdout: 'commit aaa' }),
        log({ id: 2, command: 'git status', stdout: 'On branch main', stderr: 'warning: x' }),
      ]),
    });
    await new Promise(r => setTimeout(r, 0));

    const output = container.querySelector('[data-log-output]')!;
    expect(output.textContent).toContain('$ git status');
    expect(output.textContent).toContain('/repo');
    expect(output.textContent).toContain('On branch main');
    expect(output.textContent).toContain(t('console.stdout'));
    expect(output.textContent).toContain(t('console.stderr'));
    expect(output.querySelector('.gm-console-cwd')?.textContent).toBe('/repo');
    expect(output.querySelector('.gm-console-block-stderr')?.textContent).toBe('warning: x');
  });

  it('无输出命令显示无输出提示', async () => {
    create({ getCommandLogs: mockLogs([log()]) });
    await new Promise(r => setTimeout(r, 0));

    expect(container.querySelector('[data-log-output]')!.textContent).toContain(t('console.noOutput'));
  });

  it('点击某条命令应展示其 stderr', async () => {
    create({
      getCommandLogs: mockLogs([
        log({ id: 1, command: 'git checkout -b dr', ok: false, exitCode: 128, stderr: 'Your local changes would be overwritten' }),
        log({ id: 2, command: 'git status', stdout: 'clean' }),
      ]),
    });
    await new Promise(r => setTimeout(r, 0));

    (container.querySelector('[data-log-id="1"]') as HTMLElement).click();
    const output = container.querySelector('[data-log-output]')!;
    expect(output.textContent).toContain('would be overwritten');
  });

  it('键盘 ↑/↓/Home/End 切换选中命令并更新 aria-activedescendant', async () => {
    create({
      getCommandLogs: mockLogs([
        log({ id: 1, command: 'git one' }),
        log({ id: 2, command: 'git two' }),
        log({ id: 3, command: 'git three' }),
      ]),
    });
    await new Promise(r => setTimeout(r, 0));

    const list = container.querySelector('[data-log-list]') as HTMLElement;
    const output = container.querySelector('[data-log-output]')!;
    const selectedId = () => list.getAttribute('aria-activedescendant');
    const press = (key: string) => list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

    // 初始选中最新一条（顶部）
    expect(selectedId()).toBe('gm-console-log-3');

    press('ArrowDown');
    expect(selectedId()).toBe('gm-console-log-2');
    expect(output.textContent).toContain('$ git two');

    press('End');
    expect(selectedId()).toBe('gm-console-log-1');

    press('ArrowUp');
    expect(selectedId()).toBe('gm-console-log-2');

    press('Home');
    expect(selectedId()).toBe('gm-console-log-3');
    expect((container.querySelector('[data-log-id="3"]') as HTMLElement).getAttribute('aria-selected')).toBe('true');
  });

  it('轮询应只拉取增量并追加到列表', async () => {
    vi.useFakeTimers();
    const getCommandLogs = vi.fn()
      .mockResolvedValueOnce([log({ id: 1 })])
      .mockResolvedValueOnce([log({ id: 2, command: 'git fetch' })]);

    create({ getCommandLogs });
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelectorAll('[data-log-id]').length).toBe(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(container.querySelectorAll('[data-log-id]').length).toBe(2);
    // 第二次请求必须带上已拉取到的最大 id
    expect(getCommandLogs).toHaveBeenLastCalledWith('/repo', 1);
  });

  it('空闲轮询指数退避，有新日志后恢复 1s 间隔', async () => {
    vi.useFakeTimers();
    const getCommandLogs = vi.fn()
      .mockResolvedValueOnce([log({ id: 1 })])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([log({ id: 2, command: 'git fetch' })])
      .mockResolvedValue([]);
    create({ getCommandLogs });
    await vi.advanceTimersByTimeAsync(0);
    expect(getCommandLogs).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(getCommandLogs).toHaveBeenCalledTimes(2);
    // 第 2 次无新增：下一次间隔退避到 2s
    await vi.advanceTimersByTimeAsync(1999);
    expect(getCommandLogs).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(getCommandLogs).toHaveBeenCalledTimes(3);
    // 第 3 次仍无新增：下一次间隔退避到 4s
    await vi.advanceTimersByTimeAsync(3999);
    expect(getCommandLogs).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(getCommandLogs).toHaveBeenCalledTimes(4);
    // 有新日志：恢复 1s 间隔
    await vi.advanceTimersByTimeAsync(1000);
    expect(getCommandLogs).toHaveBeenCalledTimes(5);
  });

  it('停留在最新命令时跟随新日志，查看历史命令时不打断', async () => {
    vi.useFakeTimers();
    const getCommandLogs = vi.fn()
      .mockResolvedValueOnce([log({ id: 1, command: 'git one' }), log({ id: 2, command: 'git two' })])
      .mockResolvedValueOnce([log({ id: 3, command: 'git three' })])
      .mockResolvedValueOnce([log({ id: 4, command: 'git four' })]);

    create({ getCommandLogs });
    await vi.advanceTimersByTimeAsync(0);
    const list = container.querySelector('[data-log-list]') as HTMLElement;
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-2');

    // 原本次新命令处于选中态，新日志到达后跟随最新
    await vi.advanceTimersByTimeAsync(1000);
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-3');

    // 手动选中历史命令后，新日志到达不抢占选中
    (container.querySelector('[data-log-id="1"]') as HTMLElement).click();
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-1');
    expect(container.querySelector('[data-log-output]')!.textContent).toContain('$ git one');
    expect(container.querySelectorAll('[data-log-id]').length).toBe(4);
  });

  it('点击清空需确认，确认后调用 clearCommandLogs 并清空列表', async () => {
    const clearCommandLogs = vi.fn().mockResolvedValue({ success: true });
    create({ getCommandLogs: mockLogs([log()]), clearCommandLogs });
    await new Promise(r => setTimeout(r, 0));
    expect(container.querySelectorAll('[data-log-id]').length).toBe(1);

    // 清空按钮已改用 SDK UI Kit（oc-sdk-btn），点击其内部按钮触发 onClick
    const clearBtn = container.querySelector('[data-log-clear] .oc-sdk-btn') as HTMLButtonElement;
    expect(clearBtn).toBeTruthy();
    expect(clearBtn.disabled).toBe(false);
    clearBtn.click();
    expect(document.querySelector('[data-confirm-ok] .oc-sdk-btn')).toBeTruthy();
    expect(clearCommandLogs).not.toHaveBeenCalled();

    clickDialog('ok');
    await new Promise(r => setTimeout(r, 0));

    expect(clearCommandLogs).toHaveBeenCalledWith('/repo');
    expect(container.querySelectorAll('[data-log-id]').length).toBe(0);
    expect(container.textContent).toContain('暂无 git 命令');
  });

  it('取消清空确认不应调用 clearCommandLogs', async () => {
    const clearCommandLogs = vi.fn().mockResolvedValue({ success: true });
    create({ getCommandLogs: mockLogs([log()]), clearCommandLogs });
    await new Promise(r => setTimeout(r, 0));

    (container.querySelector('[data-log-clear] .oc-sdk-btn') as HTMLElement).click();
    clickDialog('cancel');
    await new Promise(r => setTimeout(r, 0));

    expect(clearCommandLogs).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-log-id]').length).toBe(1);
  });

  it('清空失败时保留列表并给出错误提示', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = fakeHost();
    const clearCommandLogs = vi.fn().mockRejectedValue(new Error('permission denied'));
    create({ getCommandLogs: mockLogs([log()]), clearCommandLogs }, host);
    await new Promise(r => setTimeout(r, 0));

    (container.querySelector('[data-log-clear] .oc-sdk-btn') as HTMLElement).click();
    clickDialog('ok');
    await new Promise(r => setTimeout(r, 0));

    expect(container.querySelectorAll('[data-log-id]').length).toBe(1);
    expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      copy: { text: 'permission denied' },
      message: t('op.permissionDenied'),
    }));
  });

  it('加载失败时应显示错误信息与重试入口，不伪装成空态', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const getCommandLogs = vi.fn()
      .mockRejectedValueOnce(new Error('service 未启动'))
      .mockResolvedValueOnce([log({ command: 'git status', stdout: 'ok' })]);

    create({ getCommandLogs });
    await new Promise(r => setTimeout(r, 0));

    const output = container.querySelector('[data-log-output]')!;
    expect(output.textContent).toContain('读取命令日志失败');
    expect(output.textContent).toContain('service 未启动');
    const list = container.querySelector('[data-log-list]')!;
    expect(list.textContent).toContain('读取命令日志失败');
    expect(list.textContent).not.toContain('暂无 git 命令');
    const retry = output.querySelector('[data-log-retry]') as HTMLElement;
    expect(retry).toBeTruthy();

    retry.click();
    await new Promise(r => setTimeout(r, 0));
    expect(getCommandLogs).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('[data-log-id]').length).toBe(1);
    expect(container.querySelector('[data-log-output]')!.textContent).toContain('ok');
  });

  it('复制命令、目录与输出应写入剪贴板并提示成功', async () => {
    const host = fakeHost();
    create({
      getCommandLogs: mockLogs([
        log({ command: 'git status', cwd: '/repo', stdout: 'out line', stderr: 'err line' }),
      ]),
    }, host);
    await new Promise(r => setTimeout(r, 0));

    const output = container.querySelector('[data-log-output]')!;
    (output.querySelector('[data-action="copy-command"]') as HTMLElement).click();
    await new Promise(r => setTimeout(r, 0));
    expect(host.writeClipboard).toHaveBeenLastCalledWith('git status');

    (output.querySelector('[data-action="copy-cwd"]') as HTMLElement).click();
    await new Promise(r => setTimeout(r, 0));
    expect(host.writeClipboard).toHaveBeenLastCalledWith('/repo');

    (output.querySelector('[data-action="copy-output"]') as HTMLElement).click();
    await new Promise(r => setTimeout(r, 0));
    expect(host.writeClipboard).toHaveBeenLastCalledWith('out line\nerr line');
    expect(host.toast).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'success',
      message: t('console.copied'),
    }));
  });

  it('复制失败时应给出错误提示', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    const host = fakeHost({ writeClipboard: vi.fn().mockRejectedValue(new Error('denied')) });
    create({ getCommandLogs: mockLogs([log()]) }, host);
    await new Promise(r => setTimeout(r, 0));

    (container.querySelector('[data-action="copy-command"]') as HTMLElement).click();
    await new Promise(r => setTimeout(r, 0));
    expect(host.toast).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'error',
      message: t('console.copyFailed'),
    }));
  });

  it('搜索框按命令、目录、输出与状态实时筛选，支持清除、Esc 与无匹配空态', async () => {
    create({
      getCommandLogs: mockLogs([
        log({ id: 1, command: 'git status', cwd: '/repo', stdout: 'clean' }),
        log({ id: 2, command: 'git push', cwd: '/repo/remote', stderr: 'rejected' }),
      ]),
    });
    await new Promise(r => setTimeout(r, 0));

    const filter = container.querySelector('[data-log-filter]') as HTMLInputElement;
    const clearBtn = container.querySelector('[data-log-filter-clear]') as HTMLButtonElement;
    const list = container.querySelector('[data-log-list]') as HTMLElement;
    const output = container.querySelector('[data-log-output]')!;
    const rows = () => container.querySelectorAll('[data-log-id]');
    const setFilter = (value: string) => {
      filter.value = value;
      filter.dispatchEvent(new Event('input', { bubbles: true }));
    };

    expect(filter.getAttribute('placeholder')).toBe(t('console.filterPlaceholder'));
    expect(filter.getAttribute('aria-label')).toBe(t('console.filterLabel'));
    expect(clearBtn.hidden).toBe(true);

    // 命令文本匹配：计数变为 匹配数/总数
    setFilter('push');
    expect(rows().length).toBe(1);
    expect(rows()[0]!.textContent).toContain('git push');
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('1/2');
    expect(clearBtn.hidden).toBe(false);
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-2');

    // 输出 / 目录同样参与匹配
    setFilter('rejected');
    expect(rows().length).toBe(1);
    expect(rows()[0]!.textContent).toContain('git push');
    setFilter('/repo/remote');
    expect(rows().length).toBe(1);

    // 选中项被筛掉时自动选中最新可见项并刷新右侧内容
    setFilter('status');
    expect(rows().length).toBe(1);
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-1');
    expect(output.textContent).toContain('$ git status');

    // 无匹配：列表与输出都给出明确空态，可一键清除筛选
    setFilter('no-such-command');
    expect(rows().length).toBe(0);
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('0/2');
    expect(list.textContent).toContain(t('console.noMatch'));
    expect(output.textContent).toContain(t('console.noMatch'));
    (list.querySelector('[data-log-clear-filter]') as HTMLElement).click();
    expect(filter.value).toBe('');
    expect(rows().length).toBe(2);
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('2');

    // 清除按钮只清空搜索词
    setFilter('push');
    clearBtn.click();
    expect(filter.value).toBe('');
    expect(rows().length).toBe(2);

    // Esc 复位搜索
    setFilter('status');
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(filter.value).toBe('');
    expect(rows().length).toBe(2);
  });

  it('失败筛选：无失败时隐藏，存在失败时可切换且与搜索叠加，清除筛选同时复位', async () => {
    create({
      getCommandLogs: mockLogs([
        log({ id: 1, command: 'git status' }),
        log({ id: 2, command: 'git merge feat', ok: false, exitCode: 1, stderr: 'conflict' }),
      ]),
    });
    await new Promise(r => setTimeout(r, 0));

    const toggle = container.querySelector('[data-log-failed-toggle]') as HTMLButtonElement;
    const filter = container.querySelector('[data-log-filter]') as HTMLInputElement;
    const list = container.querySelector('[data-log-list]') as HTMLElement;
    const rows = () => container.querySelectorAll('[data-log-id]');

    expect(toggle.hidden).toBe(false);
    expect(toggle.textContent).toBe(t('console.onlyFailed', { n: 1 }));
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.click();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(rows().length).toBe(1);
    expect(rows()[0]!.textContent).toContain('git merge feat');
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('1/2');
    expect(list.getAttribute('aria-activedescendant')).toBe('gm-console-log-2');

    // 与搜索叠加后无匹配
    filter.value = 'status';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(rows().length).toBe(0);
    expect(list.textContent).toContain(t('console.noMatch'));

    // 「清除筛选」同时复位搜索与仅失败
    (list.querySelector('[data-log-clear-filter]') as HTMLElement).click();
    expect(filter.value).toBe('');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(rows().length).toBe(2);
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('2');
  });

  it('没有失败命令时不显示失败筛选开关', async () => {
    create({ getCommandLogs: mockLogs([log()]) });
    await new Promise(r => setTimeout(r, 0));

    const toggle = container.querySelector('[data-log-failed-toggle]') as HTMLButtonElement;
    expect(toggle.hidden).toBe(true);
  });

  it('stdout / stderr 分区显示各自行数', async () => {
    create({
      getCommandLogs: mockLogs([
        log({ stdout: 'first\nsecond\n', stderr: 'warn\n' }),
      ]),
    });
    await new Promise(r => setTimeout(r, 0));

    const counts = Array.from(container.querySelectorAll('.gm-console-section-count'))
      .map(el => el.textContent);
    expect(counts).toEqual([
      t('console.lines', { n: 2 }),
      t('console.lines', { n: 1 }),
    ]);
  });

  it('清空日志后同时复位搜索与失败筛选', async () => {
    const clearCommandLogs = vi.fn().mockResolvedValue({ success: true });
    create({
      getCommandLogs: mockLogs([
        log({ id: 1, command: 'git status' }),
        log({ id: 2, command: 'git merge', ok: false, exitCode: 1 }),
      ]),
      clearCommandLogs,
    });
    await new Promise(r => setTimeout(r, 0));

    const filter = container.querySelector('[data-log-filter]') as HTMLInputElement;
    const toggle = container.querySelector('[data-log-failed-toggle]') as HTMLButtonElement;
    filter.value = 'merge';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    toggle.click();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    (container.querySelector('[data-log-clear] .oc-sdk-btn') as HTMLElement).click();
    clickDialog('ok');
    await new Promise(r => setTimeout(r, 0));

    expect(filter.value).toBe('');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.hidden).toBe(true);
    expect(container.querySelector('[data-log-count]')?.textContent).toBe('0');
    expect(container.textContent).toContain(t('console.noCommands'));
  });

  it('dispose 应清空容器并停止轮询', async () => {
    vi.useFakeTimers();
    const getCommandLogs = mockLogs([log()]);
    create({ getCommandLogs });
    await vi.advanceTimersByTimeAsync(0);

    const callsBefore = getCommandLogs.mock.calls.length;
    dispose!();
    dispose = null;
    await vi.advanceTimersByTimeAsync(3000);

    expect(container.innerHTML).toBe('');
    expect(getCommandLogs.mock.calls.length).toBe(callsBefore);
  });

  it('不应覆盖容器的高度（否则页签切换后面板不可见）', async () => {
    container.style.height = '220px';
    create({ getCommandLogs: mockLogs([]) });
    await new Promise(r => setTimeout(r, 0));

    expect(container.style.height).toBe('220px');
  });
});
