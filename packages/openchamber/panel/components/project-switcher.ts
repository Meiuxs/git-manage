/**
 * 项目切换器
 *
 * 左栏顶部的项目入口：默认跟随当前会话所在项目，展开后可切到宿主里
 * 其他已登记的 Git 项目。菜单只读宿主的工作区项目列表（sessions 能力），
 * 并用 service 批量探测目录，过滤掉普通目录与 bare 仓库。
 *
 * 交互约定：
 * - 点击触发按钮打开菜单，再次点击关闭；点击外部 / Escape 关闭
 * - 菜单打开时异步加载项目列表，加载完成后再显示「当前会话 / 其他项目」
 * - 手动切到其他项目后为「覆盖态」，触发条显示“已切换”和“回到会话项目”按钮
 * - 未授权 / 旧宿主 / 加载失败都有明确的空态与重试入口
 */

import type { GuestProject, GuestProjectIcon, GuestProjectsSnapshot } from '@openchamber/sdk';
import { html } from '../html';
import { createIconElement, getIcon } from '../icons';
import { t } from '../i18n';
import { host } from '../host';
import type { ServiceClient } from '../service';
import { bindMenuKeyboard } from './menu-keyboard';

/** 菜单里可选的项目 */
export interface ProjectChoice {
  directory: string;
  name: string;
  /** 宿主项目 id；合成条目（当前会话目录不在宿主项目列表里）没有 id */
  id?: string;
}

/** 菜单上下文：左栏切换条与 not-repo 空态按钮共用 */
export interface ProjectMenuOptions {
  service: ServiceClient;
  /** 当前会话所在目录（宿主推送） */
  getSessionDirectory: () => string | null;
  /** 当前面板正在查看的目录（会话目录或手动切换后的覆盖目录） */
  getActiveDirectory: () => string;
  /** 是否正在加载/渲染，忙碌时禁止切换 */
  isBusy: () => boolean;
  /** 选中某个项目（由 main 负责切换与重新加载） */
  onSelect: (choice: ProjectChoice) => void;
}

/** 左栏切换条参数 */
export interface ProjectSwitcherOptions extends ProjectMenuOptions {
  /** 手动覆盖项目的显示名（菜单里选中的名字，避免等待宿主列表返回） */
  getActiveName: () => string | null;
  /** 回到当前会话项目 */
  onReturnToSession: () => void;
}

/** 切换条句柄 */
export interface ProjectSwitcherHandle {
  update: () => void;
  dispose: () => void;
}

/** 搜索框出现阈值：候选超过该数量才显示搜索 */
const SEARCH_THRESHOLD = 5;
/** 拉取项目列表的超时（宿主没有响应时尽早给出错误态） */
const LIST_TIMEOUT_MS = 4000;
/** listProjects 返回 loading 时，等待 onProjects 推送完整结果的时间 */
const HYDRATION_TIMEOUT_MS = 2500;
/** 菜单与视口边缘的最小间距 */
const VIEWPORT_MARGIN = 8;
/** 菜单与触发按钮之间的间隙 */
const ANCHOR_GAP = 4;
/** 单次批量探测的目录数量（与 service 上限保持一致） */
const CHECK_CHUNK_SIZE = 100;

type MenuState =
  | { kind: 'loading' }
  | { kind: 'ready'; session: ProjectChoice | null; others: ProjectChoice[]; hiddenNonGit: number }
  | { kind: 'error' }
  | { kind: 'denied' }
  | { kind: 'unsupported' };

interface ProjectMenuInstance {
  anchor: HTMLElement;
  menu: HTMLElement;
  options: ProjectMenuOptions;
  state: MenuState;
  query: string;
  closed: boolean;
  loadSeq: number;
  icons: Map<string, GuestProjectIcon | null>;
  headerEl: HTMLElement;
  searchEl: HTMLElement;
  searchInput: HTMLInputElement;
  listEl: HTMLElement;
  footerEl: HTMLElement;
  disposeKeyboard: (() => void) | null;
  outsideTimer: ReturnType<typeof setTimeout> | null;
  onOutsideClick: (event: MouseEvent) => void;
  onKeydown: (event: KeyboardEvent) => void;
  onViewportChange: () => void;
}

let currentMenu: ProjectMenuInstance | null = null;

/**
 * 目录归一化：统一分隔符、去尾部斜杠；Windows 路径大小写不敏感
 * @param directory - 原始目录
 * @returns 用于比较的键
 */
export function normalizeDirectory(directory: string): string {
  let normalized = directory.trim().replace(/\\/g, '/');
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  if (/^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('//')) {
    normalized = normalized.toLowerCase();
  }
  return normalized;
}

/**
 * 判断两个目录是否指向同一位置
 * @param left - 目录 A
 * @param right - 目录 B
 * @returns 是否相同
 */
export function sameDirectory(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  if (!left || !right) return false;
  return normalizeDirectory(left) === normalizeDirectory(right);
}

/**
 * 取目录的最后一段作为项目显示名（宿主列表不可用时兜底）
 * @param directory - 目录
 * @returns 目录名
 */
export function basenameOfDirectory(directory: string): string {
  const normalized = directory.trim().replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? directory;
}

/** 带错误码的异常（兼容 HostRequestError.code 与旧宿主） */
type CodedError = Error & { code?: string };

/**
 * 提取错误码
 * @param error - 未知异常
 * @returns 可识别的错误码（无则 null）
 */
function errorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  const message = error instanceof Error ? error.message : String(error);
  for (const known of ['NOT_GRANTED', 'UNSUPPORTED', 'HOST_TIMEOUT', 'HOST_REJECTED', 'NO_SERVICE']) {
    if (message.includes(known)) return known;
  }
  return null;
}

/**
 * 创建带错误码的异常
 * @param message - 错误文本
 * @param code - 错误码
 * @returns 异常
 */
function codedError(message: string, code: string): CodedError {
  const error = new Error(message) as CodedError;
  error.code = code;
  return error;
}

/**
 * 给宿主调用加超时，避免旧宿主/异常环境让菜单一直转圈
 * @param promise - 宿主 promise
 * @param timeoutMs - 超时毫秒
 * @returns 结果或 HOST_TIMEOUT 异常
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(codedError('Host request timed out.', 'HOST_TIMEOUT'));
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 读取宿主项目列表；snapshot 仍在 loading 时等待一次 onProjects 推送
 * @returns 项目快照（ready 或 error）
 */
async function loadProjectsSnapshot(): Promise<GuestProjectsSnapshot> {
  if (typeof host.listProjects !== 'function') {
    throw codedError('Project switching is not supported.', 'UNSUPPORTED');
  }
  const first = await withTimeout(host.listProjects(), LIST_TIMEOUT_MS);
  if (first.state !== 'loading' || typeof host.onProjects !== 'function') return first;

  // 宿主先给 loading、随后通过订阅推送完整列表；只等一次，超时按失败处理
  return new Promise<GuestProjectsSnapshot>((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (snapshot: GuestProjectsSnapshot): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      try {
        unsubscribe?.();
      } catch {
        // 订阅已失效时忽略
      }
      resolve(snapshot);
    };

    timer = setTimeout(() => finish(first), HYDRATION_TIMEOUT_MS);
    host.onProjects((snapshot) => {
      if (snapshot.state !== 'loading') finish(snapshot);
    }).then((dispose) => {
      unsubscribe = dispose;
      if (settled) dispose();
    }).catch(() => {
      // 订阅失败时交给超时兜底，菜单会显示加载失败
    });
  });
}

/**
 * 去重并剔除空目录
 * @param projects - 宿主项目
 * @returns 保留原顺序的项目
 */
function normalizeProjects(projects: GuestProject[]): GuestProject[] {
  const seen = new Set<string>();
  const result: GuestProject[] = [];
  for (const project of projects) {
    if (!project || typeof project.directory !== 'string' || !project.directory.trim()) continue;
    const key = normalizeDirectory(project.directory);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(project);
  }
  return result;
}

/**
 * 批量探测 Git 工作区（按 service 上限分批）
 * @param service - service 客户端
 * @param directories - 目录列表
 * @returns 归一化目录 → 是否 Git 工作区
 */
async function checkGitDirectories(
  service: ServiceClient,
  directories: string[],
): Promise<Map<string, boolean>> {
  const checks = new Map<string, boolean>();
  const unique = [...new Set(directories)];
  for (let index = 0; index < unique.length; index += CHECK_CHUNK_SIZE) {
    const chunk = unique.slice(index, index + CHECK_CHUNK_SIZE);
    const result = await service.checkGitRepos(chunk);
    for (const [directory, isGit] of Object.entries(result)) {
      checks.set(normalizeDirectory(directory), isGit === true);
    }
  }
  return checks;
}

/**
 * 把宿主图标应用到容器（图片走 img，symbol 用宿主颜色）
 * @param container - 图标容器
 * @param icon - 宿主图标
 */
function applyProjectIcon(container: HTMLElement, icon: GuestProjectIcon | null): void {
  if (!icon) return;
  if (icon.kind === 'image') {
    // 只接受 data:image/，防止宿主返回可执行内容
    if (!icon.dataUrl.startsWith('data:image/')) return;
    const image = document.createElement('img');
    image.className = 'gm-project-icon-img';
    image.src = icon.dataUrl;
    image.alt = '';
    if (icon.background) image.style.backgroundColor = icon.background;
    container.replaceChildren(image);
    return;
  }
  if (icon.color) container.style.color = icon.color;
}

/**
 * 渲染默认文件夹图标，并异步替换为宿主项目图标
 * @param container - 图标容器
 * @param project - 项目（可只有 id）
 * @param cache - 可选图标缓存（菜单内搜索重绘时避免重复请求）
 */
function decorateIcon(
  container: HTMLElement,
  project: { id?: string } | null,
  cache?: Map<string, GuestProjectIcon | null>,
): void {
  container.replaceChildren(createIconElement('folder'));
  container.style.color = '';
  if (!project?.id) return;
  if (cache?.has(project.id)) {
    applyProjectIcon(container, cache.get(project.id) ?? null);
    return;
  }
  if (typeof host.getProjectIcon !== 'function') return;
  const projectId = project.id;
  void host.getProjectIcon(projectId).then((icon) => {
    cache?.set(projectId, icon);
    if (!container.isConnected) return;
    applyProjectIcon(container, icon);
  }).catch(() => {
    // 图标失败不影响项目切换，保留文件夹图标
  });
}

/**
 * 更新菜单坐标（先挂载后测量；空间不足时向上翻转并夹在视口内）
 * @param instance - 菜单实例
 */
function positionMenu(instance: ProjectMenuInstance): void {
  if (instance.closed) return;
  const rect = instance.anchor.getBoundingClientRect();
  const width = instance.menu.offsetWidth || 300;
  const height = instance.menu.offsetHeight || 200;
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, maxLeft));
  const below = rect.bottom + ANCHOR_GAP;
  const above = rect.top - ANCHOR_GAP - height;
  let top = below;
  if (below + height > window.innerHeight - VIEWPORT_MARGIN) {
    top = above >= VIEWPORT_MARGIN
      ? above
      : Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  }
  instance.menu.style.left = `${Math.round(left)}px`;
  instance.menu.style.top = `${Math.round(top)}px`;
}

/**
 * 加载完成/错误后把焦点移到可操作的控件上
 * 仅在焦点仍属于菜单（或刚打开时仍在锚点/body）时移动，避免抢走用户焦点
 * @param instance - 菜单实例
 */
function focusMenuContent(instance: ProjectMenuInstance): void {
  const active = document.activeElement;
  const focusStillInMenu = active instanceof Node && instance.menu.contains(active);
  const focusOnAnchorOrBody = active === instance.anchor || active === document.body || active === null;
  if (!focusStillInMenu && !focusOnAnchorOrBody) return;

  if (!instance.searchEl.hidden) {
    instance.searchInput.focus({ preventScroll: true });
    return;
  }
  const items = Array.from(instance.listEl.querySelectorAll<HTMLElement>('.gm-project-item'))
    .filter((item) => !item.hidden);
  const selected = items.find((item) => item.getAttribute('aria-checked') === 'true');
  const target = selected ?? items[0];
  if (target) {
    target.focus({ preventScroll: true });
    return;
  }
  const retry = instance.listEl.querySelector<HTMLElement>('.gm-project-retry');
  if (retry) {
    retry.focus({ preventScroll: true });
    return;
  }
  instance.menu.focus({ preventScroll: true });
}

/**
 * 创建项目行
 * @param instance - 菜单实例
 * @param project - 项目
 * @param active - 是否为当前目录
 * @returns 行按钮
 */
function createProjectRow(
  instance: ProjectMenuInstance,
  project: ProjectChoice,
  active: boolean,
): HTMLButtonElement {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = active
    ? 'gm-project-item gm-project-item-active'
    : 'gm-project-item';
  row.setAttribute('role', 'menuitemradio');
  row.setAttribute('aria-checked', active ? 'true' : 'false');
  row.dataset.directory = project.directory;
  row.title = `${project.name}\n${project.directory}`;

  const icon = document.createElement('span');
  icon.className = 'gm-project-item-icon';
  icon.setAttribute('aria-hidden', 'true');
  decorateIcon(icon, project, instance.icons);

  const text = document.createElement('span');
  text.className = 'gm-project-item-text';
  const name = document.createElement('span');
  name.className = 'gm-project-item-name';
  name.textContent = project.name;
  const directory = document.createElement('span');
  directory.className = 'gm-project-item-path';
  directory.textContent = project.directory;
  text.append(name, directory);

  const check = document.createElement('span');
  check.className = 'gm-project-item-check';
  check.setAttribute('aria-hidden', 'true');
  check.innerHTML = active ? getIcon('check').value : '';

  row.append(icon, text, check);
  row.addEventListener('click', (event) => {
    event.stopPropagation();
    selectProject(instance, project);
  });
  return row;
}

/**
 * 选中项目：忙碌时只提示；当前项目只关闭菜单；其他项目先关菜单再切换
 * @param instance - 菜单实例
 * @param project - 项目
 */
function selectProject(instance: ProjectMenuInstance, project: ProjectChoice): void {
  if (instance.options.isBusy()) {
    void host.toast({ kind: 'info', message: t('project.switchBusy') }).catch(() => {});
    return;
  }
  const activeDirectory = instance.options.getActiveDirectory();
  const isActive = sameDirectory(project.directory, activeDirectory);
  hideProjectMenu();
  if (isActive) return;
  instance.options.onSelect(project);
}

/**
 * 创建分组
 * @param instance - 菜单实例
 * @param title - 分组标题
 * @param projects - 项目
 * @param activeDirectory - 当前目录
 * @param emptyHint - 无项目时的占位文案（null 表示不渲染占位）
 * @returns 分组元素
 */
function createProjectSection(
  instance: ProjectMenuInstance,
  title: string,
  projects: ProjectChoice[],
  activeDirectory: string,
  emptyHint: string | null,
): HTMLElement {
  const section = document.createElement('div');
  section.className = 'gm-project-section';
  const heading = document.createElement('div');
  heading.className = 'gm-project-section-title';
  heading.textContent = title;
  section.appendChild(heading);

  if (projects.length === 0) {
    if (emptyHint !== null) {
      const empty = document.createElement('div');
      empty.className = 'gm-project-section-empty';
      empty.textContent = emptyHint;
      section.appendChild(empty);
    }
    return section;
  }

  for (const project of projects) {
    section.appendChild(createProjectRow(
      instance,
      project,
      sameDirectory(project.directory, activeDirectory),
    ));
  }
  return section;
}

/**
 * 渲染菜单正文（加载态 / 错误态 / 项目分组 / 搜索过滤）
 * @param instance - 菜单实例
 * @param moveFocus - 是否在渲染后移动焦点（初次加载完成、重试完成时）
 */
function renderMenuContents(instance: ProjectMenuInstance, moveFocus: boolean): void {
  if (instance.closed) return;
  const { state } = instance;
  const choiceCount = state.kind === 'ready'
    ? (state.session ? 1 : 0) + state.others.length
    : 0;
  instance.searchEl.hidden = state.kind !== 'ready' || choiceCount <= SEARCH_THRESHOLD;

  if (state.kind === 'loading') {
    instance.listEl.replaceChildren(html`
      <div class="gm-project-state gm-project-state--row" role="status">
        <span class="gm-project-spinner" aria-hidden="true"></span>
        <span class="gm-project-state-text">${t('project.loading')}</span>
      </div>
    `);
    instance.footerEl.hidden = true;
    instance.footerEl.textContent = '';
  } else if (state.kind === 'ready') {
    renderReadyContents(instance, state);
  } else {
    renderErrorContents(instance, state.kind);
  }

  if (instance.footerEl.hidden) {
    instance.footerEl.textContent = '';
  }

  instance.disposeKeyboard?.();
  instance.disposeKeyboard = bindMenuKeyboard({
    container: instance.menu,
    itemSelector: '.gm-project-item',
    isDisabled: (item) => item.hasAttribute('disabled') || item.hidden,
    onClose: () => hideProjectMenu(),
    onEscape: () => hideProjectMenu(true),
  });
  positionMenu(instance);
  if (moveFocus) focusMenuContent(instance);
}

/**
 * 渲染 ready 态的项目分组
 * @param instance - 菜单实例
 * @param state - ready 状态
 */
function renderReadyContents(
  instance: ProjectMenuInstance,
  state: Extract<MenuState, { kind: 'ready' }>,
): void {
  const query = instance.query.trim().toLowerCase();
  const matches = (project: ProjectChoice): boolean => (
    query.length === 0
    || project.name.toLowerCase().includes(query)
    || project.directory.toLowerCase().includes(query)
  );
  const session = state.session && matches(state.session) ? state.session : null;
  const others = state.others.filter(matches);
  const activeDirectory = instance.options.getActiveDirectory();

  if (query.length > 0 && !session && others.length === 0) {
    instance.listEl.replaceChildren(html`
      <div class="gm-project-state" role="status">
        <div class="gm-project-state-text">${t('project.noMatch')}</div>
      </div>
    `);
    return;
  }

  if (query.length === 0 && !session && others.length === 0) {
    instance.listEl.replaceChildren(html`
      <div class="gm-project-state" role="status">
        <div class="gm-project-state-text">${t('project.empty')}</div>
      </div>
    `);
  } else {
    const sectionList: HTMLElement[] = [];
    if (session) {
      sectionList.push(createProjectSection(
        instance,
        t('project.currentSession'),
        [session],
        activeDirectory,
        null,
      ));
    }
    if (others.length > 0 || (query.length === 0 && session)) {
      sectionList.push(createProjectSection(
        instance,
        t('project.otherProjects'),
        others,
        activeDirectory,
        query.length === 0 ? t('project.empty') : null,
      ));
    }
    instance.listEl.replaceChildren(...sectionList);
  }

  if (state.hiddenNonGit > 0) {
    instance.footerEl.hidden = false;
    instance.footerEl.textContent = t('project.hiddenNonGit', { n: state.hiddenNonGit });
  } else {
    instance.footerEl.hidden = true;
    instance.footerEl.textContent = '';
  }
}

/**
 * 渲染加载失败 / 未授权 / 不支持
 * @param instance - 菜单实例
 * @param kind - 状态类型
 */
function renderErrorContents(
  instance: ProjectMenuInstance,
  kind: 'error' | 'denied' | 'unsupported',
): void {
  const message = kind === 'denied'
    ? t('project.denied')
    : kind === 'unsupported'
      ? t('project.unsupported')
      : t('project.loadFailed');
  const root = html`
    <div class="gm-project-state${kind === 'error' ? ' gm-project-state--error' : ''}" role="status">
      <div class="gm-project-state-text">${message}</div>
      ${kind === 'unsupported'
        ? ''
        : html`<button type="button" class="gm-project-retry">${t('project.retry')}</button>`}
    </div>
  `;
  const retry = root.querySelector<HTMLButtonElement>('.gm-project-retry');
  retry?.addEventListener('click', () => {
    void loadMenuProjects(instance);
  });
  instance.listEl.replaceChildren(root);
  instance.footerEl.hidden = true;
  instance.footerEl.textContent = '';
}

/**
 * 加载项目列表：宿主列表 → 目录探测 → 分组
 * @param instance - 菜单实例
 */
async function loadMenuProjects(instance: ProjectMenuInstance): Promise<void> {
  const seq = ++instance.loadSeq;
  instance.state = { kind: 'loading' };
  renderMenuContents(instance, false);
  try {
    const snapshot = await loadProjectsSnapshot();
    if (instance.closed || seq !== instance.loadSeq) return;
    if (snapshot.state !== 'ready') {
      throw codedError(
        snapshot.state === 'error' ? 'Projects snapshot error.' : 'Projects snapshot is still loading.',
        snapshot.state === 'error' ? 'PROJECTS_ERROR' : 'PROJECTS_LOADING',
      );
    }

    const projects = normalizeProjects(snapshot.projects);
    const sessionDirectory = instance.options.getSessionDirectory();
    const directories = projects.map((project) => project.directory);
    if (sessionDirectory && !directories.some((dir) => sameDirectory(dir, sessionDirectory))) {
      directories.push(sessionDirectory);
    }
    const checks = await checkGitDirectories(instance.options.service, directories);
    if (instance.closed || seq !== instance.loadSeq) return;

    const isGit = (directory: string): boolean => (
      checks.get(normalizeDirectory(directory)) === true
    );
    const gitProjects = projects.filter((project) => isGit(project.directory));
    const toChoice = (project: GuestProject): ProjectChoice => ({
      id: project.id,
      name: project.name.trim() ? project.name : basenameOfDirectory(project.directory),
      directory: project.directory,
    });
    const gitChoices = gitProjects.map(toChoice);
    const session = sessionDirectory && isGit(sessionDirectory)
      ? (gitChoices.find((project) => sameDirectory(project.directory, sessionDirectory))
        ?? { name: basenameOfDirectory(sessionDirectory), directory: sessionDirectory })
      : null;
    const others = gitChoices.filter((project) => (
      !(sessionDirectory && sameDirectory(project.directory, sessionDirectory))
    ));

    instance.state = {
      kind: 'ready',
      session,
      others,
      hiddenNonGit: projects.length - gitProjects.length,
    };
    renderMenuContents(instance, true);
  } catch (error) {
    if (instance.closed || seq !== instance.loadSeq) return;
    const code = errorCode(error);
    instance.state = code === 'NOT_GRANTED'
      ? { kind: 'denied' }
      : code === 'UNSUPPORTED'
        ? { kind: 'unsupported' }
        : { kind: 'error' };
    renderMenuContents(instance, true);
    console.debug(JSON.stringify({
      prefix: '[project-switcher]',
      event: 'load_failed',
      code,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

/**
 * 关闭项目菜单
 * @param focusAnchor - 是否把焦点还给触发按钮（Escape 关闭时）
 */
export function hideProjectMenu(focusAnchor = false): void {
  const instance = currentMenu;
  if (!instance) return;
  currentMenu = null;
  if (instance.closed) return;
  instance.closed = true;
  instance.loadSeq += 1;

  if (instance.outsideTimer !== null) {
    clearTimeout(instance.outsideTimer);
    instance.outsideTimer = null;
  }
  document.removeEventListener('click', instance.onOutsideClick);
  document.removeEventListener('keydown', instance.onKeydown);
  window.removeEventListener('resize', instance.onViewportChange);
  window.removeEventListener('scroll', instance.onViewportChange, true);
  instance.disposeKeyboard?.();
  instance.disposeKeyboard = null;
  instance.menu.remove();
  if (instance.anchor.getAttribute('aria-expanded') === 'true') {
    instance.anchor.setAttribute('aria-expanded', 'false');
  }
  if (focusAnchor && instance.anchor.isConnected) {
    instance.anchor.focus({ preventScroll: true });
  }
}

/**
 * 打开项目菜单（同一锚点再次调用 = 关闭）
 * @param anchor - 触发按钮
 * @param options - 菜单上下文
 */
export function showProjectMenu(anchor: HTMLElement, options: ProjectMenuOptions): void {
  if (currentMenu) {
    const sameAnchor = currentMenu.anchor === anchor;
    hideProjectMenu();
    if (sameAnchor) return;
  }

  const menu = html`
    <div id="gm-project-menu" class="gm-project-menu gm-menu" role="menu" aria-label="${t('project.switch')}" tabindex="-1">
      <div class="gm-project-menu-head">
        <div class="gm-project-menu-title">${t('project.switch')}</div>
        <div class="gm-project-menu-subtitle">${t('project.gitOnly')}</div>
      </div>
      <div class="gm-project-search" hidden>
        <span class="gm-project-search-icon" aria-hidden="true">${getIcon('search')}</span>
        <input type="search" class="gm-project-search-input"
          placeholder="${t('project.searchPlaceholder')}"
          aria-label="${t('project.searchPlaceholder')}"
          autocomplete="off" spellcheck="false" />
      </div>
      <div class="gm-project-menu-list"></div>
      <div class="gm-project-footer" hidden></div>
    </div>
  `;
  const headerEl = menu.querySelector<HTMLElement>('.gm-project-menu-head');
  const searchEl = menu.querySelector<HTMLElement>('.gm-project-search');
  const searchInput = menu.querySelector<HTMLInputElement>('.gm-project-search-input');
  const listEl = menu.querySelector<HTMLElement>('.gm-project-menu-list');
  const footerEl = menu.querySelector<HTMLElement>('.gm-project-footer');
  if (!headerEl || !searchEl || !searchInput || !listEl || !footerEl) return;

  const instance: ProjectMenuInstance = {
    anchor,
    menu,
    options,
    state: { kind: 'loading' },
    query: '',
    closed: false,
    loadSeq: 0,
    icons: new Map(),
    headerEl,
    searchEl,
    searchInput,
    listEl,
    footerEl,
    disposeKeyboard: null,
    outsideTimer: null,
    onOutsideClick: () => {},
    onKeydown: () => {},
    onViewportChange: () => positionMenu(instance),
  };

  searchInput.addEventListener('input', () => {
    instance.query = searchInput.value;
    renderMenuContents(instance, false);
  });

  instance.onOutsideClick = (event: MouseEvent): void => {
    if (instance.closed) return;
    if (!menu.isConnected) {
      hideProjectMenu();
      return;
    }
    // 用事件路径判断：点击「重试」会同步重绘菜单内容，事件冒泡到 document 时
    // 原按钮已脱离 DOM，单看 target.contains 会误判成外部点击
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(menu) || path.includes(anchor)) return;
    const target = event.target as Node | null;
    if (target && (menu.contains(target) || anchor.contains(target))) return;
    hideProjectMenu();
  };
  instance.onKeydown = (event: KeyboardEvent): void => {
    // 列表为空（加载中/无项目）时 bindMenuKeyboard 不处理 Escape，这里兜底
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    hideProjectMenu(true);
  };

  document.body.appendChild(menu);
  anchor.setAttribute('aria-expanded', 'true');
  currentMenu = instance;
  renderMenuContents(instance, false);
  positionMenu(instance);
  menu.focus({ preventScroll: true });

  document.addEventListener('keydown', instance.onKeydown);
  window.addEventListener('resize', instance.onViewportChange);
  window.addEventListener('scroll', instance.onViewportChange, true);
  instance.outsideTimer = setTimeout(() => {
    instance.outsideTimer = null;
    if (!instance.closed) document.addEventListener('click', instance.onOutsideClick);
  }, 0);

  void loadMenuProjects(instance);
}

/**
 * 创建左栏顶部项目切换条
 * @param container - 挂载容器
 * @param options - 切换条上下文
 * @returns 句柄（update 重建显示状态，dispose 清理异步与菜单）
 */
export function createProjectSwitcher(
  container: HTMLElement,
  options: ProjectSwitcherOptions,
): ProjectSwitcherHandle {
  let disposed = false;
  let resolveSeq = 0;
  let resolvedForKey: string | null = null;
  let resolvedActiveProject: GuestProject | null = null;
  let resolvedSessionProject: GuestProject | null = null;
  let triggerEl: HTMLButtonElement | null = null;
  let nameEl: HTMLElement | null = null;
  let iconEl: HTMLElement | null = null;

  const overridden = (): boolean => {
    const activeDirectory = options.getActiveDirectory();
    const sessionDirectory = options.getSessionDirectory();
    return Boolean(
      activeDirectory
      && sessionDirectory
      && !sameDirectory(activeDirectory, sessionDirectory),
    );
  };

  const activeDisplayName = (): string => {
    const activeDirectory = options.getActiveDirectory();
    const overrideName = options.getActiveName();
    if (overrideName) return overrideName;
    if (resolvedActiveProject && sameDirectory(resolvedActiveProject.directory, activeDirectory)) {
      return resolvedActiveProject.name.trim() || basenameOfDirectory(activeDirectory);
    }
    return activeDirectory ? basenameOfDirectory(activeDirectory) : '';
  };

  const sessionDisplayName = (): string => {
    const sessionDirectory = options.getSessionDirectory();
    if (!sessionDirectory) return '';
    if (resolvedSessionProject && sameDirectory(resolvedSessionProject.directory, sessionDirectory)) {
      return resolvedSessionProject.name.trim() || basenameOfDirectory(sessionDirectory);
    }
    return basenameOfDirectory(sessionDirectory);
  };

  const updateText = (): void => {
    if (disposed) return;
    const activeDirectory = options.getActiveDirectory();
    const name = activeDisplayName();
    if (nameEl) nameEl.textContent = name;
    if (triggerEl) {
      triggerEl.title = activeDirectory
        ? `${t('project.switch')}\n${activeDirectory}`
        : t('project.switch');
    }
    const returnButton = container.querySelector<HTMLButtonElement>('.gm-project-return');
    const sessionDirectory = options.getSessionDirectory();
    if (returnButton && sessionDirectory) {
      const tooltip = t('project.returnTooltip', { name: sessionDisplayName() });
      returnButton.title = tooltip;
      returnButton.setAttribute('aria-label', tooltip);
    }
  };

  /**
   * 解析当前目录（以及会话目录）在宿主里的名称与图标
   * 失败时静默保留目录名/文件夹图标，不影响手动覆盖名
   */
  const resolveProjects = (): void => {
    if (disposed) return;
    const activeDirectory = options.getActiveDirectory();
    if (!activeDirectory) return;
    const sessionDirectory = options.getSessionDirectory() ?? '';
    const key = `${activeDirectory}\u0000${sessionDirectory}`;
    if (resolvedForKey === key) {
      if (iconEl) decorateIcon(iconEl, resolvedActiveProject);
      updateText();
      return;
    }
    resolvedForKey = key;
    resolvedActiveProject = null;
    resolvedSessionProject = null;
    const seq = ++resolveSeq;

    void loadProjectsSnapshot().then((snapshot) => {
      if (disposed || seq !== resolveSeq || resolvedForKey !== key) return;
      if (snapshot.state !== 'ready') return;
      const projects = normalizeProjects(snapshot.projects);
      resolvedActiveProject = projects.find((project) => (
        sameDirectory(project.directory, activeDirectory)
      )) ?? null;
      resolvedSessionProject = sessionDirectory
        ? projects.find((project) => sameDirectory(project.directory, sessionDirectory)) ?? null
        : null;
      if (iconEl && iconEl.isConnected) decorateIcon(iconEl, resolvedActiveProject);
      updateText();
    }).catch(() => {
      // 未授权/旧宿主时静默降级为目录名；菜单里会给出明确提示
    });
  };

  const render = (): void => {
    if (disposed) return;
    // 重建触发条前关闭挂在旧按钮上的菜单，避免悬空锚点
    if (currentMenu && (currentMenu.anchor === triggerEl || container.contains(currentMenu.anchor))) {
      hideProjectMenu();
    }

    const activeDirectory = options.getActiveDirectory();
    const isOverride = overridden();
    const bar = html`
      <div class="gm-project-bar">
        <button type="button" class="gm-project-trigger" aria-haspopup="menu" aria-expanded="false"
          title="${t('project.switch')}${activeDirectory ? `\n${activeDirectory}` : ''}">
          <span class="gm-project-icon" aria-hidden="true"></span>
          <span class="gm-project-name"></span>
          <span class="gm-project-chevron" aria-hidden="true">${getIcon('chevronDown')}</span>
        </button>
        ${isOverride ? html`
          <div class="gm-project-override-row">
            <button type="button" class="gm-project-return">
              <span class="gm-project-return-icon" aria-hidden="true">${getIcon('returnArrow')}</span>
              <span class="gm-project-return-label">${t('project.returnToSession')}</span>
            </button>
            <span class="gm-project-tag">${t('project.switchedTag')}</span>
          </div>
        ` : ''}
      </div>
    `;
    const trigger = bar.querySelector<HTMLButtonElement>('.gm-project-trigger');
    const name = bar.querySelector<HTMLElement>('.gm-project-name');
    const icon = bar.querySelector<HTMLElement>('.gm-project-icon');
    const returnButton = bar.querySelector<HTMLButtonElement>('.gm-project-return');
    if (!trigger || !name || !icon) return;

    name.textContent = activeDisplayName();
    triggerEl = trigger;
    nameEl = name;
    iconEl = icon;

    trigger.addEventListener('click', (event) => {
      event.stopPropagation();
      if (options.isBusy()) {
        void host.toast({ kind: 'info', message: t('project.switchBusy') }).catch(() => {});
        return;
      }
      showProjectMenu(trigger, {
        service: options.service,
        getSessionDirectory: options.getSessionDirectory,
        getActiveDirectory: options.getActiveDirectory,
        isBusy: options.isBusy,
        onSelect: options.onSelect,
      });
    });

    returnButton?.addEventListener('click', (event) => {
      event.stopPropagation();
      if (options.isBusy()) {
        void host.toast({ kind: 'info', message: t('project.switchBusy') }).catch(() => {});
        return;
      }
      options.onReturnToSession();
    });

    container.replaceChildren(bar);
    if (returnButton) {
      const tooltip = t('project.returnTooltip', { name: sessionDisplayName() });
      returnButton.title = tooltip;
      returnButton.setAttribute('aria-label', tooltip);
    }
    resolveProjects();
  };

  const handle: ProjectSwitcherHandle = {
    update: () => {
      render();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      resolveSeq += 1;
      if (currentMenu && (currentMenu.anchor === triggerEl || container.contains(currentMenu.anchor))) {
        hideProjectMenu();
      }
      container.replaceChildren();
      triggerEl = null;
      nameEl = null;
      iconEl = null;
    },
  };

  render();
  return handle;
}
