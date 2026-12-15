import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ServiceClient } from '../service';
import {
  createProjectSwitcher,
  hideProjectMenu,
  sameDirectory,
} from '../components/project-switcher';
import { setLocale } from '../i18n';

const { listProjectsMock, onProjectsMock, getProjectIconMock, toastMock } = vi.hoisted(() => ({
  listProjectsMock: vi.fn(),
  onProjectsMock: vi.fn(),
  getProjectIconMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('../host', () => ({
  host: {
    listProjects: listProjectsMock,
    onProjects: onProjectsMock,
    getProjectIcon: getProjectIconMock,
    toast: toastMock,
  },
}));

const checkGitReposMock = vi.fn();
const service = { checkGitRepos: checkGitReposMock } as unknown as ServiceClient;

const PROJECTS = [
  { id: 'p1', name: 'Repo One', directory: '/repo' },
  { id: 'p2', name: 'Other Repo', directory: '/other' },
  { id: 'p3', name: 'Docs', directory: '/docs' },
  { id: 'p4', name: 'Second Repo', directory: '/second' },
];

/** 等待异步加载（listProjects → checkGitRepos → 渲染）完成 */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** 构造带 code 的宿主错误 */
function hostError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

interface SwitcherState {
  sessionDirectory: string | null;
  activeDirectory: string;
  activeName: string | null;
  busy: boolean;
}

/**
 * 挂载切换条并暴露可变状态，便于测试覆盖态与 update
 */
function mountSwitcher(overrides: Partial<SwitcherState> = {}): {
  container: HTMLDivElement;
  state: SwitcherState;
  onSelect: ReturnType<typeof vi.fn>;
  onReturnToSession: ReturnType<typeof vi.fn>;
  handle: ReturnType<typeof createProjectSwitcher>;
  trigger: () => HTMLButtonElement;
} {
  const state: SwitcherState = {
    sessionDirectory: '/repo',
    activeDirectory: '/repo',
    activeName: null,
    busy: false,
    ...overrides,
  };
  const onSelect = vi.fn();
  const onReturnToSession = vi.fn();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const handle = createProjectSwitcher(container, {
    service,
    getSessionDirectory: () => state.sessionDirectory,
    getActiveDirectory: () => state.activeDirectory,
    getActiveName: () => state.activeName,
    isBusy: () => state.busy,
    onSelect,
    onReturnToSession,
  });
  return {
    container,
    state,
    onSelect,
    onReturnToSession,
    handle,
    trigger: () => container.querySelector('.gm-project-trigger') as HTMLButtonElement,
  };
}

/** 打开菜单并等待项目列表就绪 */
async function openMenu(trigger: HTMLButtonElement): Promise<void> {
  trigger.click();
  await flush();
  await flush();
}

/** 取菜单里的项目行名称 */
function rowNames(): string[] {
  return [...document.querySelectorAll('.gm-project-item-name')]
    .map((element) => element.textContent ?? '');
}

describe('project-switcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hideProjectMenu();
    document.body.innerHTML = '';
    setLocale('zh-CN');
    listProjectsMock.mockResolvedValue({ kind: 'projects', state: 'ready', projects: PROJECTS });
    onProjectsMock.mockResolvedValue(() => {});
    getProjectIconMock.mockResolvedValue({ kind: 'symbol', symbol: 'code', color: 'rgb(1, 2, 3)' });
    toastMock.mockResolvedValue(undefined);
    checkGitReposMock.mockImplementation(async (directories: string[]) => (
      Object.fromEntries(directories.map((directory) => [directory, directory !== '/docs']))
    ));
  });

  afterEach(() => {
    hideProjectMenu();
    document.body.innerHTML = '';
  });

  it('触发条解析宿主项目名，菜单只列出 Git 项目并支持选择', async () => {
    const { container, trigger, onSelect } = mountSwitcher();
    await flush();

    expect(container.querySelector('.gm-project-name')?.textContent).toBe('Repo One');
    expect(trigger().title).toContain('/repo');
    expect(container.querySelector('.gm-project-tag')).toBeNull();
    expect(container.querySelector('.gm-project-return')).toBeNull();

    await openMenu(trigger());
    expect(document.getElementById('gm-project-menu')).toBeTruthy();
    expect(rowNames()).toEqual(['Repo One', 'Other Repo', 'Second Repo']);
    // 当前行带选中标记
    const activeRow = document.querySelector<HTMLElement>('.gm-project-item-active');
    expect(activeRow?.getAttribute('aria-checked')).toBe('true');
    expect(activeRow?.textContent).toContain('Repo One');
    // 非 Git 项目被过滤，并提示隐藏数量
    expect(document.body.textContent).not.toContain('Docs');
    expect(document.querySelector('.gm-project-footer')?.textContent).toContain('已隐藏 1 个非 Git 项目');

    const otherRow = [...document.querySelectorAll<HTMLButtonElement>('.gm-project-item')]
      .find((row) => row.textContent?.includes('Other Repo'));
    otherRow?.click();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/other',
      name: 'Other Repo',
    }));
    expect(document.getElementById('gm-project-menu')).toBeNull();
  });

  it('点击当前项目行只关闭菜单，不触发切换', async () => {
    const { trigger, onSelect } = mountSwitcher();
    await openMenu(trigger());

    document.querySelector<HTMLButtonElement>('.gm-project-item-active')?.click();
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.getElementById('gm-project-menu')).toBeNull();
  });

  it('覆盖态显示已切换标签与回到会话按钮，回到会话项目后可恢复跟随态', async () => {
    const { container, state, onReturnToSession, handle } = mountSwitcher({
      sessionDirectory: '/repo',
      activeDirectory: '/other',
      activeName: 'Other Repo',
    });
    await flush();

    expect(container.querySelector('.gm-project-name')?.textContent).toBe('Other Repo');
    expect(container.querySelector('.gm-project-tag')?.textContent).toBe('已切换');
    const returnButton = container.querySelector<HTMLButtonElement>('.gm-project-return');
    expect(returnButton).toBeTruthy();
    // 会话项目名从宿主列表解析出来，而不是显示目录名
    expect(returnButton?.title).toBe('回到会话项目：Repo One');
    expect(returnButton?.getAttribute('aria-label')).toBe('回到会话项目：Repo One');

    returnButton?.click();
    expect(onReturnToSession).toHaveBeenCalledTimes(1);

    // 模拟 main 回到会话目录后更新切换条
    state.sessionDirectory = '/repo';
    state.activeDirectory = '/repo';
    state.activeName = null;
    handle.update();
    await flush();
    expect(container.querySelector('.gm-project-tag')).toBeNull();
    expect(container.querySelector('.gm-project-return')).toBeNull();
    expect(container.querySelector('.gm-project-name')?.textContent).toBe('Repo One');
  });

  it('忙碌时点击触发按钮只提示，不打开菜单', async () => {
    const { state, trigger } = mountSwitcher();
    state.busy = true;
    trigger().click();
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'info', message: '正在加载，请稍候…' }),
    );
    expect(document.getElementById('gm-project-menu')).toBeNull();
  });

  it('未授权时显示权限指引，授权后可重试加载', async () => {
    const { trigger } = mountSwitcher();
    await flush();
    listProjectsMock.mockRejectedValueOnce(hostError('NOT_GRANTED'));
    await openMenu(trigger());

    expect(document.querySelector('.gm-project-state')?.textContent).toContain('会话');
    const retry = document.querySelector<HTMLButtonElement>('.gm-project-retry');
    expect(retry).toBeTruthy();

    retry?.click();
    await flush();
    await flush();
    expect(rowNames()).toEqual(['Repo One', 'Other Repo', 'Second Repo']);
  });

  it('旧宿主不支持时给出说明且不提供重试', async () => {
    const { trigger } = mountSwitcher();
    await flush();
    listProjectsMock.mockRejectedValueOnce(hostError('UNSUPPORTED'));
    await openMenu(trigger());

    expect(document.querySelector('.gm-project-state')?.textContent).toContain('不支持切换项目');
    expect(document.querySelector('.gm-project-retry')).toBeNull();
  });

  it('目录探测失败时显示加载失败并可重试', async () => {
    checkGitReposMock.mockRejectedValueOnce(new Error('boom'));
    const { trigger } = mountSwitcher();
    await openMenu(trigger());

    expect(document.querySelector('.gm-project-state')?.textContent).toContain('无法加载项目列表');
    const retry = document.querySelector<HTMLButtonElement>('.gm-project-retry');
    expect(retry).toBeTruthy();
    retry?.click();
    await flush();
    await flush();
    expect(rowNames()).toEqual(['Repo One', 'Other Repo', 'Second Repo']);
  });

  it('候选超过阈值时显示搜索框，并按名称/路径过滤', async () => {
    listProjectsMock.mockResolvedValue({
      kind: 'projects',
      state: 'ready',
      projects: [
        ...PROJECTS,
        { id: 'p5', name: 'Third Repo', directory: '/third' },
        { id: 'p6', name: 'Fourth Repo', directory: '/fourth' },
        { id: 'p7', name: 'Fifth Repo', directory: '/fifth' },
      ],
    });
    checkGitReposMock.mockImplementation(async (directories: string[]) => (
      Object.fromEntries(directories.map((directory) => [directory, directory !== '/docs']))
    ));
    const { trigger } = mountSwitcher();
    await openMenu(trigger());

    const search = document.querySelector<HTMLElement>('.gm-project-search');
    expect(search?.hidden).toBe(false);
    const input = document.querySelector<HTMLInputElement>('.gm-project-search-input')!;

    input.value = 'other';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(rowNames()).toEqual(['Other Repo']);

    input.value = 'zzz';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.body.textContent).toContain('没有匹配的项目');

    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(rowNames()).toHaveLength(6);
  });

  it('Escape 关闭菜单并把焦点还给触发按钮，点击外部也会关闭', async () => {
    const { trigger } = mountSwitcher();
    const button = trigger();
    await openMenu(button);
    button.focus();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('gm-project-menu')).toBeNull();
    expect(document.activeElement).toBe(button);

    // 第二次打开后点击外部关闭（等待延迟注册的 outside 监听）
    await openMenu(button);
    await flush();
    document.body.click();
    expect(document.getElementById('gm-project-menu')).toBeNull();
  });

  it('键盘上下移动高亮并用 Enter 选择项目', async () => {
    const { trigger, onSelect } = mountSwitcher();
    await openMenu(trigger());

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    let highlighted = document.querySelector('.gm-project-item.gm-menu-active');
    expect(highlighted?.textContent).toContain('Repo One');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    highlighted = document.querySelector('.gm-project-item.gm-menu-active');
    expect(highlighted?.textContent).toContain('Other Repo');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ directory: '/other' }));
  });

  it('sameDirectory 兼容分隔符、尾斜杠与 Windows 大小写', () => {
    expect(sameDirectory('/repo/', '/repo')).toBe(true);
    expect(sameDirectory('C:\\Work\\Repo', 'c:/work/repo')).toBe(true);
    expect(sameDirectory('C:\\Work\\Repo\\', 'c:/work/repo')).toBe(true);
    expect(sameDirectory('/repo', '/other')).toBe(false);
    expect(sameDirectory(null, '/repo')).toBe(false);
  });
});
