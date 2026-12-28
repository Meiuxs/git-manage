/**
 * 弹窗组件
 * 各种对话框：新建分支、重命名、日期过滤等
 *
 * 结构约定（issue 决策）：
 * - 对话框内部的**表单控件**（文本输入、按钮、复选框、加载、错误横幅）改用 SDK UI Kit：
 *   mountTextField / mountButton / mountCheckbox / mountSpinner / mountBanner。
 *   Kit 控件自带样式与类名（oc-sdk-*），不再套 gm-* 主题类或内联色。
 * - 对话框的**容器壳**（遮罩/面板/标题/说明/列表/路径树）与 Kit 不覆盖的控件
 *   （date 输入、reset 模式 radio）保留自绘并继续走 --gm-* 主题变量。
 * - 每个 Kit handle 的 dispose 都要在对话框关闭时统一调用（close() 是唯一出口）。
 */

import { html } from '../html';
import { getState, setState, Branch, WORKSPACE_REFRESH_EVENT, type SequenceOperation } from '../state';
import { ServiceClient } from '../service';
import { t } from '../i18n';
import {
  mountBanner,
  mountButton,
  mountCheckbox,
  mountSpinner,
  mountTextField,
  type BannerHandle,
  type ButtonHandle,
  type CheckboxHandle,
  type SpinnerHandle,
  type TextFieldHandle,
} from '@openchamber/sdk/ui';
import { classifyCreateBranchError, errorText, formatOperationError, showOperationError } from './errors';
import { host } from '../host';
import { saveFavorites } from '../favorites';
import { isTopmostOverlay } from './overlay-stack';
import { getIcon } from '../icons';

/**
 * 对话框内 Kit 控件句柄收集器
 * 所有 mountXxx 返回的 handle 登记进来，close() 时统一 dispose，避免监听器泄漏
 */
/** 当前打开中的模态对话框关闭函数 */
const activeDialogClosers = new Set<() => void>();

/**
 * 关闭全部打开的模态对话框
 * 目录切换/重新初始化时调用，避免旧对话框回调继续操作旧目录或污染新状态
 */
export function closeAllDialogs(): void {
  for (const close of [...activeDialogClosers]) {
    try {
      close();
    } catch {
      // 单个对话框关闭失败不应阻断其它对话框清理
    }
  }
  activeDialogClosers.clear();
}

/** 登记对话框关闭函数，返回注销函数（供本文件的弹窗与命令面板等复用） */
export function registerDialogClose(close: () => void): () => void {
  activeDialogClosers.add(close);
  return () => {
    activeDialogClosers.delete(close);
  };
}

class KitHandles {
  /** 已登记的 handle（按登记逆序 dispose） */
  private readonly items: Array<{ dispose: () => void }> = [];

  /** 登记一个 Kit handle */
  add(handle: { dispose: () => void }): void {
    this.items.push(handle);
  }

  /** 一次性 dispose 全部 handle（幂等） */
  disposeAll(): void {
    while (this.items.length > 0) {
      const handle = this.items.pop();
      try {
        handle?.dispose();
      } catch {
        // dispose 不应阻断关闭流程
      }
    }
  }
}

/** 可聚焦元素选择器（Dialog 焦点陷阱与初始焦点共用） */
const DIALOG_FOCUSABLE = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** 对话框壳句柄 */
export interface DialogShellHandle {
  dispose: () => void;
}

/**
 * 判断弹窗内元素是否可聚焦且可见（隐藏容器内的控件不参与 Tab 循环）
 * @param el 目标元素
 * @returns 是否可聚焦
 */
function isDialogFocusable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.closest('[hidden]')) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  return true;
}

/** 取弹窗内当前可聚焦元素列表 */
function dialogFocusables(overlay: HTMLElement): HTMLElement[] {
  return Array.from(overlay.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE))
    .filter(isDialogFocusable);
}

/**
 * 统一对话框壳行为：aria 语义、Tab 焦点陷阱、Escape 关闭与关闭后焦点归还
 * @param overlay 遮罩根元素（role="dialog" 加在它上面）
 * @param options.onEscape 提供时接管 Esc 关闭（不提供则保留调用方自己的 Esc 监听）
 * @returns dispose：关闭时必须调用，恢复触发元素焦点
 */
export function setupDialogShell(
  overlay: HTMLElement,
  options: { onEscape?: () => void } = {},
): DialogShellHandle {
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  const title = overlay.querySelector<HTMLElement>('.gm-dialog-title');
  if (title) {
    if (!title.id) title.id = `gm-dialog-title-${Math.random().toString(36).slice(2, 10)}`;
    overlay.setAttribute('aria-labelledby', title.id);
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let disposed = false;

  const onKeydown = (event: KeyboardEvent): void => {
    if (disposed || !isTopmostOverlay(overlay)) return;
    if (event.key === 'Escape' && options.onEscape) {
      event.preventDefault();
      event.stopPropagation();
      options.onEscape();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = dialogFocusables(overlay);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !overlay.contains(active)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', onKeydown);

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      document.removeEventListener('keydown', onKeydown);
      if (previous && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    },
  };
}

/** 把弹窗内的第一个可聚焦元素设为首个焦点 */
export function focusFirstDialogControl(overlay: HTMLElement, preferred?: HTMLElement | null): void {
  const target = preferred ?? dialogFocusables(overlay)[0] ?? null;
  target?.focus({ preventScroll: true });
}

/**
 * 在容器内挂载 Kit 文本输入并登记 handle
 * @param kit 句柄收集器
 * @param container 挂载容器（保留 data-* 标记供测试/焦点定位）
 * @param props 输入控件属性
 * @returns Kit 文本输入句柄（可 update 联动 error/disabled 等）
 */
function mountField(
  kit: KitHandles,
  container: HTMLElement,
  props: Parameters<typeof mountTextField>[1],
): TextFieldHandle {
  const handle = mountTextField(container, props);
  kit.add(handle);
  return handle;
}

/**
 * 在容器内挂载 Kit 按钮并登记 handle
 * @param kit 句柄收集器
 * @param container 挂载容器
 * @param props 按钮属性
 * @returns Kit 按钮句柄（可 update 联动 disabled/loading）
 */
function mountBtn(
  kit: KitHandles,
  container: HTMLElement,
  props: Parameters<typeof mountButton>[1],
): ButtonHandle {
  const handle = mountButton(container, props);
  kit.add(handle);
  return handle;
}

/**
 * 在容器内挂载 Kit 复选框并登记 handle
 * @param kit 句柄收集器
 * @param container 挂载容器
 * @param props 复选框属性
 * @returns Kit 复选框句柄
 */
function mountCheck(
  kit: KitHandles,
  container: HTMLElement,
  props: Parameters<typeof mountCheckbox>[1],
): CheckboxHandle {
  const handle = mountCheckbox(container, props);
  kit.add(handle);
  return handle;
}

/**
 * 在容器内挂载 Kit 加载指示器并登记 handle
 * @param kit 句柄收集器
 * @param container 挂载容器
 * @param props 加载指示器属性
 * @returns Kit 加载句柄
 */
function mountLoading(
  kit: KitHandles,
  container: HTMLElement,
  props: Parameters<typeof mountSpinner>[1],
): SpinnerHandle {
  const handle = mountSpinner(container, props);
  kit.add(handle);
  return handle;
}

/**
 * 在容器内挂载 Kit 错误横幅并登记 handle
 * @param kit 句柄收集器
 * @param container 挂载容器
 * @param props 横幅属性
 * @returns Kit 横幅句柄
 */
function mountErrorBanner(
  kit: KitHandles,
  container: HTMLElement,
  props: Parameters<typeof mountBanner>[1],
): BannerHandle {
  const handle = mountBanner(container, props);
  kit.add(handle);
  return handle;
}

/**
 * 由挂载容器取出 Kit 渲染的输入节点（mountTextField 内部的 .oc-sdk-input）
 * 用于对话框打开时聚焦/全选等 DOM 级行为（Kit 不暴露原始 input）
 * @param container 挂载容器
 * @returns 输入节点；找不到返回 null
 */
function kitInputOf(container: HTMLElement): HTMLInputElement | HTMLTextAreaElement | null {
  return container.querySelector<HTMLElement>('.oc-sdk-input') as
    | HTMLInputElement
    | HTMLTextAreaElement
    | null;
}

/** 显示重命名对话框 */
export function showRenameDialog(branch: Branch, service: ServiceClient, directory: string): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w320">
        <div class="gm-dialog-title">${t('dialog.renameBranch')}: ${branch.name}</div>
        <div data-rename-input class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div data-rename-error class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div class="gm-dialog-actions">
          <div data-rename-cancel class="gm-dialog-slot"></div>
          <div data-rename-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  // 当前输入值（Kit 为单向受控，值由闭包持有，避免读 DOM）
  let value = branch.name;
  let errorText = '';
  let errorBanner: BannerHandle | null = null;
  const errorHost = overlay.querySelector('[data-rename-error]') as HTMLElement;

  /** 渲染输入校验/失败提示（空串时移除） */
  const renderError = (): void => {
    if (!errorText) {
      errorBanner?.dispose();
      errorBanner = null;
      errorHost.replaceChildren();
      return;
    }
    if (errorBanner) {
      errorBanner.update({ title: errorText });
    } else {
      errorBanner = mountErrorBanner(kit, errorHost, { tone: 'error', title: errorText });
    }
  };

  const inputHost = overlay.querySelector('[data-rename-input]') as HTMLElement;
  mountField(kit, inputHost, {
    value,
    onChange: (next) => {
      value = next;
      if (errorText) {
        errorText = '';
        renderError();
      }
    },
  });

  const input = kitInputOf(inputHost);
  input?.focus();
  if (input instanceof HTMLInputElement) input.select();

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  const close = () => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  mountBtn(kit, overlay.querySelector('[data-rename-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  let pending = false;
  let okHandle: ButtonHandle | null = null;
  const submit = async (): Promise<void> => {
    if (pending) return;
    const newName = value.trim();
    if (!newName) {
      errorText = t('dialog.nameRequired');
      renderError();
      input?.focus();
      return;
    }
    if (newName === branch.name) {
      close();
      return;
    }
    pending = true;
    okHandle?.update({ disabled: true, loading: true });
    errorText = '';
    renderError();
    try {
      await service.renameBranch(directory, branch.name, newName);
      if (!overlay.isConnected) return;
      const branches = await service.getBranches(directory);
      if (!overlay.isConnected) return;
      let favoritesRenamed: string[] | null = null;
      setState(s => {
        s.branches = branches;
        if (s.selectedBranch?.name === branch.name) {
          s.selectedBranch = branches.find(b => b.name === newName) ?? s.selectedBranch;
        }
        if (s.selectedBranches.has(branch.name)) {
          const next = new Set(s.selectedBranches);
          next.delete(branch.name);
          next.add(newName);
          s.selectedBranches = next;
        }
        if (s.logBranch === branch.name) s.logBranch = newName;
        if (s.favorites.has(branch.name)) {
          const next = new Set(s.favorites);
          next.delete(branch.name);
          next.add(newName);
          s.favorites = next;
          favoritesRenamed = [...next];
        }
      });
      if (favoritesRenamed) {
        await saveFavorites(host, directory, favoritesRenamed).catch((err: unknown) => {
          console.error(JSON.stringify({ prefix: '[dialog]', event: 'rename_favorite_save_error', error: String(err) }));
        });
      }
    } catch (e) {
      pending = false;
      if (!overlay.isConnected) return;
      okHandle?.update({ disabled: false, loading: false });
      // 失败时保持对话框打开并提示，便于用户改名重试
      showOperationError(e, 'dialog.renameFailed', '[dialog]', 'rename_branch_error');
      return;
    }
    close();
  };
  okHandle = mountBtn(kit, overlay.querySelector('[data-rename-ok]') as HTMLElement, {
    label: t('dialog.ok'),
    onClick: () => { void submit(); },
  });

  input?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter' && !(e as KeyboardEvent).isComposing) {
      e.preventDefault();
      void submit();
    }
  });

  shell = setupDialogShell(overlay, { onEscape: close });
  focusFirstDialogControl(overlay, input);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/**
 * 新建分支对话框参数
 * 两个入口（侧栏按钮、提交右键）结构完全一致，差异仅在标题、起点说明与创建成功后的回调
 */
export interface CreateBranchDialogOptions {
  /** 服务客户端 */
  service: ServiceClient;
  /** 仓库目录 */
  directory: string;
  /** 起点提交哈希；省略表示基于当前 HEAD */
  startPoint?: string;
  /** 起点说明文案，覆盖默认的「起点：短哈希」展示 */
  startPointLabel?: string;
  /** 标题文案键，默认 dialog.createBranchTitle */
  titleKey?: string;
  /** 创建成功后的额外处理（如从提交创建时需重载提交列表） */
  onCreated?: () => Promise<void>;
  /** 调试日志中标识入口来源 */
  entry: string;
}

/**
 * 显示新建分支对话框
 * 侧栏与提交右键共用，避免两处实现漂移（历史上补复选框时只改了一处）
 * @param options 对话框参数
 */
export function showCreateBranchDialog(options: CreateBranchDialogOptions): void {
  const { service, directory, startPoint, startPointLabel, titleKey, onCreated, entry } = options;
  const startText = startPointLabel
    ?? `${t('dialog.startPoint')}：${startPoint ? startPoint.slice(0, 8) : t('dialog.currentHead')}`;

  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w320">
        <div class="gm-dialog-title">${t(titleKey ?? 'dialog.createBranchTitle')}</div>
        <div class="gm-dialog-desc--sm">${startText}</div>
        <div data-branch-input class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div data-branch-error class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div data-branch-checkout class="gm-dialog-slot gm-dialog-slot--mb12"></div>
        <div class="gm-dialog-actions">
          <div data-create-cancel class="gm-dialog-slot"></div>
          <div data-create-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  let value = '';
  // 对齐 IDEA 新建分支对话框的「检出分支」复选框，默认勾选
  let checkout = true;
  let validationError = '';
  let errorBanner: BannerHandle | null = null;
  const errorHost = overlay.querySelector('[data-branch-error]') as HTMLElement;
  const renderError = (): void => {
    if (!validationError) {
      errorBanner?.dispose();
      errorBanner = null;
      errorHost.replaceChildren();
      return;
    }
    if (errorBanner) {
      errorBanner.update({ title: validationError });
    } else {
      errorBanner = mountErrorBanner(kit, errorHost, { tone: 'error', title: validationError });
    }
  };

  const inputHost = overlay.querySelector('[data-branch-input]') as HTMLElement;
  mountField(kit, inputHost, {
    value: '',
    placeholder: t('dialog.inputBranchName'),
    onChange: (next) => {
      value = next;
      if (validationError) {
        validationError = '';
        renderError();
      }
    },
  });
  const branchInput = kitInputOf(inputHost);
  branchInput?.focus();

  const checkoutHandle = mountCheck(kit, overlay.querySelector('[data-branch-checkout]') as HTMLElement, {
    label: t('dialog.checkoutAfterCreate'),
    checked: true,
    onChange: (next) => {
      checkout = next;
      // 回写 Kit 复选框状态，保证 aria-checked 与后续点击取反正确
      checkoutHandle.update({ checked: next });
    },
  });

  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  let pending = false;
  let okHandle: ButtonHandle | null = null;
  const doCreate = async () => {
    if (pending) return;
    const name = value.trim();
    if (!name) {
      validationError = t('dialog.nameRequired');
      renderError();
      branchInput?.focus();
      return;
    }
    validationError = '';
    renderError();
    pending = true;
    okHandle?.update({ disabled: true, loading: true });
    void service.debugLog?.('create-branch-submit', { name, startPoint: startPoint ?? null, checkout, entry });
    try {
      // 勾选：创建并检出（git checkout -b）；不勾选：仅创建（git branch）
      if (checkout) {
        await service.checkoutNewBranch(directory, name, startPoint);
      } else {
        await service.createNewBranch(directory, name, startPoint);
      }
      if (!overlay.isConnected) return;
      const branches = await service.getBranches(directory);
      if (!overlay.isConnected) return;
      setState(s => { s.branches = branches; });
      if (checkout) {
        window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
      }
      await onCreated?.();
    } catch (e) {
      pending = false;
      if (!overlay.isConnected) return;
      okHandle?.update({ disabled: false, loading: false });
      // 失败时保持对话框打开并提示，便于用户改名重试。
      // 建分支失败最常见原因是工作区有改动或分支重名，按原因给出可读文案，
      // 原始错误由 showOperationError 保留在可复制的详情里
      const reason = classifyCreateBranchError(errorText(e));
      const fallbackKey = reason === 'op.branchCreateGeneric' ? 'op.newBranchFailed' : reason;
      showOperationError(e, fallbackKey, '[dialog]', 'create_branch_error');
      return;
    }
    close();
  };

  mountBtn(kit, overlay.querySelector('[data-create-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  okHandle = mountBtn(kit, overlay.querySelector('[data-create-ok]') as HTMLElement, {
    label: t('dialog.create'),
    onClick: () => { void doCreate(); },
  });

  branchInput?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter' && !(e as KeyboardEvent).isComposing) {
      e.preventDefault();
      void doCreate();
    }
  });

  shell = setupDialogShell(overlay, { onEscape: close });
  focusFirstDialogControl(overlay, branchInput);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/** 显示日期过滤对话框 */
export function showDateFilterDialog(): void {
  const state = getState();

  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w320">
        <div class="gm-dialog-title">${t('dialog.dateFilter')}</div>
        <div class="gm-dialog-field">
          <div class="gm-dialog-note">${t('dialog.startDate')}</div>
          <input id="date-from" type="date" value="${state.filterDateFrom}" class="gm-dialog-input" />
        </div>
        <div class="gm-dialog-field gm-dialog-field--mb12">
          <div class="gm-dialog-note">${t('dialog.endDate')}</div>
          <input id="date-to" type="date" value="${state.filterDateTo}" class="gm-dialog-input" />
        </div>
        <div class="gm-dialog-actions">
          <div data-date-cancel class="gm-dialog-slot"></div>
          <div data-date-clear class="gm-dialog-slot"></div>
          <div data-date-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  // date 类型输入 Kit 不支持（仅 text/password），保留自绘原生 input
  mountBtn(kit, overlay.querySelector('[data-date-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  mountBtn(kit, overlay.querySelector('[data-date-clear]') as HTMLElement, {
    label: t('dialog.clear'),
    variant: 'secondary',
    onClick: () => {
      setState(s => {
        s.filterDateFrom = '';
        s.filterDateTo = '';
      });
      close();
    },
  });
  mountBtn(kit, overlay.querySelector('[data-date-ok]') as HTMLElement, {
    label: t('dialog.ok'),
    onClick: () => {
      const from = (overlay.querySelector('#date-from') as HTMLInputElement).value;
      const to = (overlay.querySelector('#date-to') as HTMLInputElement).value;
      setState(s => {
        s.filterDateFrom = from;
        s.filterDateTo = to;
      });
      close();
    },
  });

  shell = setupDialogShell(overlay, { onEscape: close });
  focusFirstDialogControl(overlay, overlay.querySelector<HTMLInputElement>('#date-from'));

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/**
 * 显示重置对话框
 * @param onDone 重置成功并刷新分支后的回调（例如刷新提交列表）
 */
export function showResetDialog(
  hash: string,
  service: ServiceClient,
  directory: string,
  onDone?: () => void | Promise<void>,
): void {
  // 重置模式限定为 git reset 的三种模式字面量，与 service.reset 的 mode 参数联合类型对齐
  let selectedMode: 'soft' | 'mixed' | 'hard' = 'mixed';

  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w360">
        <div class="gm-dialog-title">${t('dialog.resetTo', { hash })}</div>
        <div class="gm-dialog-desc">${t('dialog.selectResetMode')}</div>
        <div id="reset-modes" class="gm-dialog-modes">
          <label class="gm-dialog-mode-label">
            <input type="radio" name="reset-mode" value="soft" class="gm-dialog-check" />
            ${t('dialog.resetSoft')}
          </label>
          <label class="gm-dialog-mode-label">
            <input type="radio" name="reset-mode" value="mixed" checked class="gm-dialog-check" />
            ${t('dialog.resetMixed')}
          </label>
          <label class="gm-dialog-mode-label">
            <input type="radio" name="reset-mode" value="hard" class="gm-dialog-check" />
            ${t('dialog.resetHard')}
          </label>
        </div>
        <div data-reset-warning class="gm-dialog-warning" role="alert" hidden>${t('dialog.resetHardWarning')}</div>
        <div class="gm-dialog-actions">
          <div data-reset-cancel class="gm-dialog-slot"></div>
          <div data-reset-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  const hardWarning = overlay.querySelector('[data-reset-warning]') as HTMLElement | null;
  const syncHardWarning = (): void => {
    if (hardWarning) hardWarning.hidden = selectedMode !== 'hard';
  };

  // 模式选择为 radio（Kit 无 radio 原语），保留自绘
  const onResetMode = (e: Event): void => {
    const target = e.target as HTMLInputElement;
    if (target.name === 'reset-mode') {
      // radio 的 value 由本对话框模板固定为三种模式之一，运行时断言收窄为联合类型
      selectedMode = target.value as 'soft' | 'mixed' | 'hard';
      syncHardWarning();
    }
  };
  overlay.querySelector('#reset-modes')?.addEventListener('click', onResetMode);
  overlay.querySelector('#reset-modes')?.addEventListener('change', onResetMode);

  mountBtn(kit, overlay.querySelector('[data-reset-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  const runReset = (): void => {
    void (async () => {
      try {
        await service.reset(directory, hash, selectedMode);
        if (!overlay.isConnected) return;
        const branches = await service.getBranches(directory);
        if (!overlay.isConnected) return;
        setState(s => { s.branches = branches; });
        // 重置会移动分支指针，通知调用方刷新提交列表等派生视图
        if (onDone) await onDone();
      } catch (e) {
        // 失败时保持对话框打开并提示，用户可换模式重试
        showOperationError(e, 'op.resetFailed', '[dialog]', 'reset_branch_error');
        return;
      }
      close();
    })();
  };

  mountBtn(kit, overlay.querySelector('[data-reset-ok]') as HTMLElement, {
    label: t('dialog.reset'),
    variant: 'destructive',
    onClick: () => {
      if (selectedMode === 'hard') {
        // Hard reset 会永久丢弃未提交改动，必须二次确认
        showConfirmDialog(
          t('dialog.resetHardConfirm', { hash }),
          runReset,
          true,
          undefined,
          { confirmLabel: t('dialog.reset') },
        );
        return;
      }
      runReset();
    },
  });

  shell = setupDialogShell(overlay, { onEscape: close });
  focusFirstDialogControl(overlay, overlay.querySelector<HTMLElement>('input[name="reset-mode"]:checked'));

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/**
 * 显示"跳转到引用"对话框
 * 跳转逻辑由调用方通过 onSubmit 注入，本函数只负责输入收集与结果反馈：
 * onSubmit 返回 true 关闭对话框；返回 false 在对话框内显示未找到提示且保持打开；
 * 返回 Promise 时等待其完成（期间显示「查找中」并禁用确定按钮，防止重复提交）
 * @param onSubmit 提交查询的回调，入参为去除首尾空白后的查询串，返回是否跳转成功（可异步）
 */
export function showGotoDialog(onSubmit: (query: string) => boolean | Promise<boolean>): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w320">
        <div class="gm-dialog-title">${t('goto.title')}</div>
        <div data-goto-input class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div data-goto-error class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div class="gm-dialog-actions">
          <div data-goto-cancel class="gm-dialog-slot"></div>
          <div data-goto-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const inputHost = overlay.querySelector('[data-goto-input]') as HTMLElement;
  const errorHost = overlay.querySelector('[data-goto-error]') as HTMLElement;

  // 当前输入值与提示（Kit 单向受控 + Banner update 联动）
  let value = '';
  let noticeText = '';
  // 提示色调：未找到为 error，异步查找进行中为 info
  let noticeTone: 'error' | 'info' = 'error';

  // 提示用 Kit Banner，noticeText 为空时移除节点、非空时重新挂载
  let noticeBanner: BannerHandle | null = null;
  const renderNotice = (): void => {
    if (!noticeText) {
      noticeBanner?.dispose();
      noticeBanner = null;
      errorHost.replaceChildren();
      return;
    }
    if (noticeBanner) {
      noticeBanner.update({ tone: noticeTone, title: noticeText });
    } else {
      noticeBanner = mountErrorBanner(kit, errorHost, { tone: noticeTone, title: noticeText });
    }
  };

  mountField(kit, inputHost, {
    value: '',
    placeholder: t('goto.placeholder'),
    onChange: (next) => {
      value = next;
      // 输入变化后清除上一次的失败提示（查找进行中除外）
      if (pending) return;
      noticeText = '';
      renderNotice();
    },
  });

  const input = kitInputOf(inputHost);
  input?.focus();

  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  let closed = false;
  /** 异步查找进行中：期间禁用确定按钮并忽略重复提交 */
  let pending = false;
  const close = () => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** 显示「未找到」并保持对话框打开 */
  const showNotFound = (): void => {
    noticeTone = 'error';
    noticeText = t('goto.notFound');
    renderNotice();
  };

  /** 确认跳转：空输入不提交，失败时显示提示且不关闭；异步结果出来前保持打开 */
  const submit = () => {
    const query = value.trim();
    if (!query || pending) return;
    let result: boolean | Promise<boolean>;
    try {
      result = onSubmit(query);
    } catch {
      showNotFound();
      return;
    }
    if (typeof result === 'boolean') {
      if (result) close();
      else showNotFound();
      return;
    }
    pending = true;
    okButton.update({ disabled: true, loading: true });
    noticeTone = 'info';
    noticeText = t('goto.searching');
    renderNotice();
    result.then(
      (ok) => {
        pending = false;
        if (closed) return;
        okButton.update({ disabled: false, loading: false });
        noticeText = '';
        renderNotice();
        if (ok) close();
        else showNotFound();
      },
      () => {
        pending = false;
        if (closed) return;
        okButton.update({ disabled: false, loading: false });
        noticeText = '';
        showNotFound();
      },
    );
  };

  mountBtn(kit, overlay.querySelector('[data-goto-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  const okButton = mountBtn(kit, overlay.querySelector('[data-goto-ok]') as HTMLElement, {
    label: t('goto.ok'),
    onClick: submit,
  });

  input?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') submit();
  });

  shell = setupDialogShell(overlay, { onEscape: close });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/**
 * 显示自定义日期范围对话框
 * 确定：from > to 时自动交换顺序（输出 [dialog] 前缀结构化日志），空值表示该侧不限；
 * 清除：以空串区间回调（两侧都不限）；
 * 取消 / Escape / 点遮罩：关闭且不回调
 * @param onApply 应用区间的回调（确定或清除时触发，入参为 ISO 日期或空串）
 * @returns 关闭函数（幂等，可提前关闭对话框）
 */
export function showDateRangeDialog(
  onApply: (range: { from: string; to: string }) => void,
): () => void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w320">
        <div class="gm-dialog-title">${t('filter.date')}</div>
        <div class="gm-dialog-field">
          <div class="gm-dialog-note">${t('filter.dateFrom')}</div>
          <input id="daterange-from" type="date" class="gm-dialog-input" />
        </div>
        <div class="gm-dialog-field gm-dialog-field--mb12">
          <div class="gm-dialog-note">${t('filter.dateTo')}</div>
          <input id="daterange-to" type="date" class="gm-dialog-input" />
        </div>
        <div class="gm-dialog-actions">
          <div data-daterange-ok class="gm-dialog-slot"></div>
          <div data-daterange-clear class="gm-dialog-slot"></div>
          <div data-daterange-cancel class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;

  /** 关闭对话框并注销 Escape 监听（幂等：重复调用无副作用） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    document.removeEventListener('keydown', onKeydown);
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** Escape 键关闭（不回调） */
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!isTopmostOverlay(overlay)) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKeydown);
  shell = setupDialogShell(overlay);
  focusFirstDialogControl(overlay, overlay.querySelector<HTMLInputElement>('#daterange-from'));

  // date 类型输入 Kit 不支持，保留自绘原生 input
  mountBtn(kit, overlay.querySelector('[data-daterange-ok]') as HTMLElement, {
    label: t('filter.ok'),
    onClick: () => {
      const fromInput = overlay.querySelector('#daterange-from') as HTMLInputElement;
      const toInput = overlay.querySelector('#daterange-to') as HTMLInputElement;
      let from = fromInput.value;
      let to = toInput.value;
      if (from && to && from > to) {
        console.debug(JSON.stringify({ prefix: '[dialog]', event: 'date_range_swap', from, to }));
        [from, to] = [to, from];
      }
      onApply({ from, to });
      close();
    },
  });
  mountBtn(kit, overlay.querySelector('[data-daterange-clear]') as HTMLElement, {
    label: t('filter.clear'),
    variant: 'secondary',
    onClick: () => {
      onApply({ from: '', to: '' });
      close();
    },
  });
  mountBtn(kit, overlay.querySelector('[data-daterange-cancel]') as HTMLElement, {
    label: t('filter.cancel'),
    variant: 'secondary',
    onClick: close,
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  return close;
}

/** 路径选择数量上限（对齐 IDEA MAX_FOLDERS=100） */
const MAX_SELECTABLE_PATHS = 100;

/**
 * 解析多行路径文本：按行拆分 → trim → 过滤空串 → 保序去重
 * @param raw 多行原始文本（每行一个仓库相对路径）
 * @returns 去重后的路径数组（可能为空数组）
 */
function parsePathLines(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of raw.split('\n')) {
    const path = line.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    result.push(path);
  }
  return result;
}

/**
 * 多行路径编辑对话框（对齐 IDEA "Edit Folders…"）
 * 结构与 showDateRangeDialog 一致：遮罩 + 居中卡片，Escape / 点遮罩关闭且不回调
 * 确定：解析后回调（去空行、trim、去重），超过 100 项时行内提示且不回调不关闭；
 * 清除：以空数组回调后关闭；取消：仅关闭不回调
 * @param selected 当前已选路径（textarea 预填，每行一个）
 * @param onApply 确定：解析后的路径数组（去空行、trim、去重）；清除：空数组；取消：不回调
 */
export function showPathFilterDialog(
  selected: string[],
  onApply: (paths: string[]) => void,
): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w320">
        <div class="gm-dialog-title">${t('filter.path')}</div>
        <div class="gm-dialog-note">${t('filter.editPaths')}</div>
        <div data-pathfilter-input class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div data-pathfilter-hint class="gm-dialog-slot"></div>
        <div class="gm-dialog-actions">
          <div data-pathfilter-ok class="gm-dialog-slot"></div>
          <div data-pathfilter-clear class="gm-dialog-slot"></div>
          <div data-pathfilter-cancel class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;

  /** 关闭对话框并注销 Escape 监听（幂等：重复调用无副作用） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    document.removeEventListener('keydown', onKeydown);
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** Escape 键关闭（不回调） */
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!isTopmostOverlay(overlay)) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKeydown);
  shell = setupDialogShell(overlay);

  const inputHost = overlay.querySelector('[data-pathfilter-input]') as HTMLElement;
  const hintHost = overlay.querySelector('[data-pathfilter-hint]') as HTMLElement;

  // 当前输入值与超限提示
  let value = selected.join('\n');
  let hint = '';

  // 行内提示用 Kit Banner（tone=warning），hint 为空时移除节点
  let hintBanner: BannerHandle | null = null;
  const renderHint = (): void => {
    if (!hint) {
      hintBanner?.dispose();
      hintBanner = null;
      hintHost.replaceChildren();
      return;
    }
    if (hintBanner) {
      hintBanner.update({ title: hint });
    } else {
      hintBanner = mountErrorBanner(kit, hintHost, { tone: 'warning', title: hint });
    }
  };

  mountField(kit, inputHost, {
    value,
    multiline: true,
    rows: 6,
    placeholder: t('dialog.pathPlaceholder'),
    onChange: (next) => {
      value = next;
      // 输入变化后清除上一次的超限提示
      hint = '';
      renderHint();
    },
  });

  mountBtn(kit, overlay.querySelector('[data-pathfilter-cancel]') as HTMLElement, {
    label: t('filter.cancel'),
    variant: 'secondary',
    onClick: close,
  });

  // 确定：解析多行输入后回调；超过 100 项仅行内提示（不回调、不关闭）
  mountBtn(kit, overlay.querySelector('[data-pathfilter-ok]') as HTMLElement, {
    label: t('filter.ok'),
    onClick: () => {
      const paths = parsePathLines(value);
      if (paths.length > MAX_SELECTABLE_PATHS) {
        hint = t('filter.maxPaths');
        renderHint();
        console.debug(JSON.stringify({ prefix: '[dialog]', event: 'path_filter_overflow', count: paths.length }));
        return;
      }
      console.debug(JSON.stringify({ prefix: '[dialog]', event: 'path_filter_apply', paths }));
      onApply(paths);
      close();
    },
  });

  // 清除：回调空数组（等价于取消路径过滤）
  mountBtn(kit, overlay.querySelector('[data-pathfilter-clear]') as HTMLElement, {
    label: t('filter.clear'),
    variant: 'secondary',
    onClick: () => {
      console.debug(JSON.stringify({ prefix: '[dialog]', event: 'path_filter_clear' }));
      onApply([]);
      close();
    },
  });

  focusFirstDialogControl(overlay, kitInputOf(inputHost));

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/** 路径勾选树节点（目录 / 文件） */
interface PathTreeNode {
  /** 完整相对路径，同时作为过滤 pathspec */
  path: string;
  /** 展示名（最后一段；孤儿路径为原串） */
  name: string;
  /** 是否目录 */
  isDir: boolean;
  /** 子节点（仅目录有） */
  children: PathTreeNode[];
}

/** 节点三态显示：on 全勾 / half 半选 / off 未勾 */
type PathCheckState = 'on' | 'half' | 'off';

/**
 * 由已跟踪文件列表构建目录树
 * 按 '/' 切分段逐层建节点；排序为目录在前、文件在后，各自字母序（码元序）
 * 兼容"同一路径先作文件、后又被更深层路径当作目录前缀"的冲突：后到的目录用途会把节点升级为目录
 * @param files 仓库相对路径列表（listFiles / git ls-files 输出）
 * @returns 根节点数组与 path→节点 索引
 */
function buildPathTree(files: string[]): { roots: PathTreeNode[]; byPath: Map<string, PathTreeNode> } {
  const roots: PathTreeNode[] = [];
  const byPath = new Map<string, PathTreeNode>();

  for (const file of files) {
    if (!file) continue;
    const segments = file.split('/');
    let parentNode: PathTreeNode | null = null;
    let currentPath = '';
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (!segment) continue; // 容错：连续 '/' 产生的空段
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      const isLast = i === segments.length - 1;
      let node = byPath.get(currentPath);
      if (!node) {
        node = { path: currentPath, name: segment, isDir: !isLast, children: [] };
        byPath.set(currentPath, node);
        if (parentNode) parentNode.children.push(node);
        else roots.push(node);
      } else if (!isLast) {
        node.isDir = true; // 该路径被更深文件用作目录前缀 → 升级为目录
      }
      parentNode = node;
    }
  }

  sortPathNodes(roots);
  return { roots, byPath };
}

/**
 * 目录在前、同组按字母序（码元序）递归排序
 * @param nodes ���排序节点数组（就地修改）
 */
function sortPathNodes(nodes: PathTreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  for (const node of nodes) {
    if (node.children.length > 0) sortPathNodes(node.children);
  }
}

/**
 * 列出路径的全部祖先路径（由外到内，不含自身）
 * @param path 仓库相对路径
 * @returns 祖先路径数组，如 'a/b/c' → ['a', 'a/b']
 */
function ancestorPathsOf(path: string): string[] {
  const segments = path.split('/');
  const result: string[] = [];
  let acc = '';
  for (let i = 0; i < segments.length - 1; i++) {
    if (!segments[i]) continue;
    acc = acc ? `${acc}/${segments[i]}` : segments[i];
    result.push(acc);
  }
  return result;
}

/**
 * 自底向上一次遍历计算整棵树的三态显示
 * "已勾" = 自身在集合中 或 任意祖先在集合中（派生勾选）；
 * 目录仅部分子项勾中 → 半选；全部子项均为全勾 → 显示为全勾
 * @param roots 根节点数组（含渲染到根层的孤儿路径）
 * @param selected 当前已选集合
 * @returns path → 显示状态
 */
function computeCheckStates(
  roots: PathTreeNode[],
  selected: Set<string>,
): Map<string, PathCheckState> {
  const states = new Map<string, PathCheckState>();

  const walk = (node: PathTreeNode): PathCheckState => {
    const covered = selected.has(node.path)
      || ancestorPathsOf(node.path).some(p => selected.has(p));
    let state: PathCheckState;
    if (covered) {
      state = 'on';
    } else if (node.children.length === 0) {
      state = 'off';
    } else {
      const childStates = node.children.map(walk);
      const checkedCount = childStates.filter(s => s !== 'off').length;
      if (checkedCount === 0) state = 'off';
      else if (checkedCount === childStates.length && childStates.every(s => s === 'on')) state = 'on';
      else state = 'half';
    }
    states.set(node.path, state);
    if (covered) {
      // 被祖先覆盖的子树：子节点派生为"勾"，仍需逐个登记状态供渲染取用
      node.children.forEach(walk);
    }
    return state;
  };

  roots.forEach(walk);
  return states;
}

/**
 * 沿 祖先→目标 路径逐层补齐兄弟节点（IDEA 反选规则的补集部分）
 * 每层把除"路径下一跳"外的兄弟全部入集合，最后一层除目标外全部入集合，
 * 从而在移除最近已勾祖先后，除目标节点外全部保持勾选显示
 * @param selected 当前已选集合（就地修改）
 * @param byPath path→节点 索引（中间层缺失时提前终止）
 * @param ancestor 被移除的最近已勾祖先
 * @param target 被点击的目标节点路径
 */
function fillSiblingsAlongPath(
  selected: Set<string>,
  byPath: Map<string, PathTreeNode>,
  ancestor: string,
  target: string,
): void {
  const segments = target.slice(ancestor.length + 1).split('/').filter(Boolean);
  let parentPath = ancestor;
  for (const segment of segments) {
    const parentNode = byPath.get(parentPath);
    if (!parentNode) break; // 中间层在树中缺失（孤儿路径）→ 无兄弟可补
    const nextHop = `${parentPath}/${segment}`;
    for (const child of parentNode.children) {
      if (child.path !== nextHop) selected.add(child.path);
    }
    parentPath = nextHop;
  }
}

/**
 * 路径勾选树对话框（对齐 IntelliJ IDEA VcsStructureChooser，标题 filter.selectPaths）
 * 数据源：service.listFiles = `git ls-files`，仅返回已跟踪文件——
 * 未跟踪文件没有提交历史，`git log -- 路径` 对其过滤本就无意义，故不在候选内
 * 勾选集合值即过滤 pathspec：目录整勾只存目录本身，不展开为海量子项
 * 三态显示：节点"已勾" = 自身在集合 或 任意祖先在集合（派生勾选）；仅部分子项勾中时父目录显示半选
 * 点击规则（IDEA）：
 * - 点未勾节点 → 整节点入集合
 * - 点在集合中的节点 → 出集合
 * - 点"被祖先覆盖而显示为勾"的节点 X（自身不在集合）→ 移除最近已勾祖先 A，
 *   再沿 A→X 路径逐层补齐兄弟（除下一跳外全部入集合），保证除 X 外全部保持勾选
 * 每次点击后集合大小 > 100（IDEA MAX_FOLDERS）→ 行内提示 filter.maxPaths 并回滚本次点击
 * 打开即调 listFiles 构建目录树；目录可展开/折叠（▸/▾），只渲染展开分支以控制大仓库 DOM
 *
 * 树本体（行、勾选框、展开箭头）保留自绘（Kit 无树/三态原语）；按钮与加载/提示态用 Kit。
 * @param service 服务客户端（用 listFiles 拉仓库已跟踪文件）
 * @param directory 仓库目录
 * @param selected 当前已选路径（预勾选/预派生；不在列表中的路径渲染到根层，保证不丢值）
 * @param onApply 确定：选中数组（≤100）；清除：空数组；取消：不回调
 */
export function showPathTreeDialog(
  service: ServiceClient,
  directory: string,
  selected: string[],
  onApply: (paths: string[]) => void,
): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w360">
        <div class="gm-dialog-title">${t('filter.selectPaths')}</div>
        <div id="pathtree-list" class="gm-dialog-list"></div>
        <div data-pathtree-hint class="gm-dialog-slot"></div>
        <div class="gm-dialog-actions gm-dialog-actions--top">
          <div data-pathtree-ok class="gm-dialog-slot"></div>
          <div data-pathtree-clear class="gm-dialog-slot"></div>
          <div data-pathtree-cancel class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  /** 已选集合：值即过滤 pathspec（目录整勾只存目录本身） */
  const selectedSet = new Set<string>(selected);
  /** 展开中的目录路径集合（只渲染展开分支） */
  const expanded = new Set<string>();
  let roots: PathTreeNode[] = [];
  let byPath = new Map<string, PathTreeNode>();
  /** selected 中不在列表中的路径：常驻渲染到根层，保证不丢值 */
  let orphanPaths: string[] = [];
  let loaded = false;
  let failed = false;
  let closed = false;
  let shell: DialogShellHandle | null = null;
  /** 当前行内提示文案（超限回滚时） */
  let hint = '';

  const listEl = overlay.querySelector('#pathtree-list') as HTMLElement;
  const hintHost = overlay.querySelector('[data-pathtree-hint]') as HTMLElement;

  // 行内提示用 Kit Banner（tone=warning）
  let hintBanner: BannerHandle | null = null;
  const renderHint = (): void => {
    if (!hint) {
      hintBanner?.dispose();
      hintBanner = null;
      hintHost.replaceChildren();
      return;
    }
    if (hintBanner) {
      hintBanner.update({ title: hint });
    } else {
      hintBanner = mountErrorBanner(kit, hintHost, { tone: 'warning', title: hint });
    }
  };

  let untrack: (() => void) | null = null;

  /** 关闭对话框并注销 Escape 监听（幂等：重复调用无副作用） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    document.removeEventListener('keydown', onKeydown);
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** Escape 键关闭（不回调） */
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!isTopmostOverlay(overlay)) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKeydown);
  shell = setupDialogShell(overlay);
  focusFirstDialogControl(overlay);

  /** 显示行内提示（超限回滚时） */
  const showHint = (message: string): void => {
    hint = message;
    renderHint();
  };

  /** 隐藏行内提示 */
  const hideHint = (): void => {
    hint = '';
    renderHint();
  };

  // 确定按钮（Kit）：初始禁用（数据未到 / 空列表），随渲染更新 disabled
  let okHandle: ButtonHandle | null = null;
  const updateOkDisabled = (disabled: boolean): void => {
    okHandle?.update({ disabled });
  };

  /** 点击勾选区：按 IDEA 规则增删集合，超 100 行内提示并回滚本次点击 */
  const handleCheckClick = (path: string): void => {
    const snapshot = new Set(selectedSet);
    if (selectedSet.has(path)) {
      selectedSet.delete(path);
    } else {
      // 由外到内排列，reverse 后取最近（最深）的已勾祖先
      const coveredAncestor = ancestorPathsOf(path).reverse().find(p => selectedSet.has(p));
      if (coveredAncestor) {
        // 被祖先覆盖而显示为勾：移除最近已勾祖先，再沿路径补齐兄弟，仅目标取消勾选
        selectedSet.delete(coveredAncestor);
        fillSiblingsAlongPath(selectedSet, byPath, coveredAncestor, path);
      } else {
        selectedSet.add(path);
      }
    }
    if (selectedSet.size > MAX_SELECTABLE_PATHS) {
      // 回滚本次点击（IDEA MAX_FOLDERS=100）
      selectedSet.clear();
      for (const value of snapshot) selectedSet.add(value);
      showHint(t('filter.maxPaths'));
      console.debug(JSON.stringify({ prefix: '[dialog]', event: 'path_tree_overflow', size: snapshot.size }));
    } else {
      hideHint();
    }
    render();
  };

  /** 渲染单个节点行及其展开的子行 */
  const renderNode = (
    node: PathTreeNode,
    depth: number,
    states: Map<string, PathCheckState>,
    container: HTMLElement,
  ): void => {
    const state = states.get(node.path) ?? 'off';
    const expandable = node.isDir && node.children.length > 0;
    const isExpanded = expanded.has(node.path);

    const row = document.createElement('div');
    row.className = 'pathtree-row gm-dialog-row';
    row.dataset.path = node.path;
    row.dataset.depth = String(depth);
    // 左缩进随层级运行时计算（主题/布局在 .gm-dialog-row，仅缩进内联）
    row.style.paddingLeft = `${6 + depth * 14}px`;

    const toggle = document.createElement('span');
    toggle.className = 'pathtree-toggle gm-dialog-toggle';
    toggle.setAttribute('aria-hidden', 'true');
    if (expandable && isExpanded) toggle.classList.add('gm-dialog-toggle-open');
    toggle.innerHTML = expandable ? getIcon('chevronRight').value : '';
    row.appendChild(toggle);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state === 'on';
    checkbox.indeterminate = state === 'half';
    row.appendChild(checkbox);

    const label = document.createElement('span');
    label.textContent = node.name; // textContent 赋值天然转义，路径不含注入风险
    row.appendChild(label);

    row.addEventListener('click', (e) => {
      const target = e.target as Element;
      if (target.closest('.pathtree-toggle')) {
        if (!expandable) return;
        if (expanded.has(node.path)) expanded.delete(node.path);
        else expanded.add(node.path);
        render();
        return;
      }
      handleCheckClick(node.path);
    });

    container.appendChild(row);
    if (expandable && isExpanded) {
      for (const child of node.children) renderNode(child, depth + 1, states, container);
    }
  };

  /** 重渲染列表：每次交互后整表重建，只包含展开分支 */
  const render = (): void => {
    if (closed) return;
    listEl.innerHTML = '';
    if (failed) {
      clearSpinner();
      const error = document.createElement('div');
      error.id = 'pathtree-error';
      error.className = 'gm-dialog-load-error';
      error.textContent = t('filter.loadPathsFailed');
      listEl.appendChild(error);
      return;
    }
    if (!loaded) return; // 加载中：容器留空（spinner 在外侧槽位）
    clearSpinner();

    // 根层 = 树根 + 孤儿路径（选中但不在列表中的值），同一规则排序
    const nodes: PathTreeNode[] = [...roots];
    for (const path of orphanPaths) {
      nodes.push({ path, name: path, isDir: false, children: [] });
    }
    sortPathNodes(nodes);

    if (nodes.length === 0) {
      const empty = document.createElement('div');
      empty.id = 'pathtree-empty';
      empty.className = 'gm-dialog-empty';
      empty.textContent = t('filter.noPaths');
      listEl.appendChild(empty);
      updateOkDisabled(true);
      return;
    }
    updateOkDisabled(false);
    const states = computeCheckStates(nodes, selectedSet);
    for (const node of nodes) renderNode(node, 0, states, listEl);
  };

  okHandle = mountBtn(kit, overlay.querySelector('[data-pathtree-ok]') as HTMLElement, {
    label: t('filter.ok'),
    disabled: true,
    onClick: () => {
      const paths = [...selectedSet];
      console.debug(JSON.stringify({ prefix: '[dialog]', event: 'path_tree_apply', count: paths.length }));
      onApply(paths);
      close();
    },
  });

  // 清除：集合清空并回调空数组后关闭
  mountBtn(kit, overlay.querySelector('[data-pathtree-clear]') as HTMLElement, {
    label: t('filter.clear'),
    variant: 'secondary',
    onClick: () => {
      selectedSet.clear();
      console.debug(JSON.stringify({ prefix: '[dialog]', event: 'path_tree_clear' }));
      onApply([]);
      close();
    },
  });

  mountBtn(kit, overlay.querySelector('[data-pathtree-cancel]') as HTMLElement, {
    label: t('filter.cancel'),
    variant: 'secondary',
    onClick: close,
  });

  // 加载中占位（Kit Spinner）：数据到达前 listEl 留空是既有行为契约，
  // spinner 挂在列表容器之外的独立槽位，失败/加载完成后由 render 移除
  const spinnerHost = document.createElement('div');
  spinnerHost.className = 'gm-dialog-slot';
  listEl.parentElement?.insertBefore(spinnerHost, listEl);
  const spinnerHandle = mountLoading(kit, spinnerHost, { size: 'sm' });
  const clearSpinner = (): void => {
    spinnerHandle.dispose();
    spinnerHost.remove();
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  render(); // 初始占位（加载中留空），数据到达后重渲染

  // 打开即拉取已跟踪文件列表（git ls-files）并构建目录树
  service.listFiles(directory)
    .then((files) => {
      if (closed) return;
      const tree = buildPathTree(files ?? []);
      roots = tree.roots;
      byPath = tree.byPath;
      orphanPaths = [...selected].filter(p => !byPath.has(p));
      // 顶层目录默认展开：首屏可见一层层级，更深目录按需展开以控制 DOM
      for (const node of roots) {
        if (node.isDir && node.children.length > 0) expanded.add(node.path);
      }
      loaded = true;
      render();
    })
    .catch((e) => {
      if (closed) return;
      failed = true;
      console.error(JSON.stringify({ prefix: '[dialog]', event: 'list_files_error', directory, error: String(e) }));
      render();
    });
}

/**
 * 解析删除分支失败的错误信息（dialogs 与 context-menu 共用）
 * service 调用失败时 e.message 为 JSON 字符串（如 {"code":"NOT_MERGED","message":"..."}）；
 * 非 JSON（如网络层错误）时原样透出
 * @param e service.deleteBranch / onConfirm reject 的错误值
 * @returns 结构化 code（可缺省）与就地展示的文案
 */
export function parseDeleteBranchError(e: unknown): { code?: string; message: string } {
  const raw = e instanceof Error ? e.message : String(e);
  try {
    const parsed = JSON.parse(raw) as { code?: unknown; message?: unknown };
    if (parsed && typeof parsed === 'object') {
      return {
        code: typeof parsed.code === 'string' ? parsed.code : undefined,
        message: typeof parsed.message === 'string' ? parsed.message : raw,
      };
    }
  } catch {
    // 非 JSON（网络层错误等）→ 原样显示
  }
  return { message: raw };
}

/**
 * 未合并强制删除分支对话框（对齐 IDEA GitDeleteBranchOperation）
 * 仅在服务端返回 NOT_MERGED 时由调用方打开，打开即强制模式（正文 forceDelete、按钮强制删除）：
 * 确认 → onConfirm(true)；resolve = 成功（对话框关闭）；
 * reject = 失败按 code 就地显示（NOT_FOUND / GIT_ERROR / 非 JSON 原样），对话框保持打开
 * @param branchName 分支名
 * @param onConfirm 执行强制删除；resolve = 成功（对话框关闭）；reject = 失败（错误就地显示，对话框保持打开）
 */
export function showDeleteBranchDialog(
  branchName: string,
  onConfirm: (force: boolean) => Promise<void>,
): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w320">
        <div id="delete-branch-message" class="gm-dialog-title">${t('branch.forceDelete', { name: branchName })}</div>
        <div data-delete-branch-error class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div class="gm-dialog-actions">
          <div data-delete-branch-cancel class="gm-dialog-slot"></div>
          <div data-delete-branch-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  /** 确认进行中（防重复提交：按钮禁用 + 哨兵） */
  let pending = false;
  let closed = false;
  /** 就地错误文案（Kit Banner 承载） */
  let errorText = '';

  const errorHost = overlay.querySelector('[data-delete-branch-error]') as HTMLElement;

  let errorBanner: BannerHandle | null = null;
  const renderError = (): void => {
    if (!errorText) {
      errorBanner?.dispose();
      errorBanner = null;
      errorHost.replaceChildren();
      return;
    }
    if (errorBanner) {
      errorBanner.update({ title: errorText });
    } else {
      errorBanner = mountErrorBanner(kit, errorHost, { tone: 'error', title: errorText });
    }
  };

  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;

  /** 关闭对话框并注销 Escape 监听（幂等：重复调用无副作用） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    document.removeEventListener('keydown', onKeydown);
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** Escape 键关闭（不回调） */
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!isTopmostOverlay(overlay)) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKeydown);
  shell = setupDialogShell(overlay);

  /** 错误区就地显示 */
  const showError = (message: string): void => {
    errorText = message;
    renderError();
  };

  /** 隐藏错误提示 */
  const hideError = (): void => {
    errorText = '';
    renderError();
  };

  // 确认按钮（Kit）：pending 期间 disabled + loading 防重复提交
  let okHandle: ButtonHandle | null = null;

  /** 确认强制删除：先禁用按钮防重复；成功关闭，失败按 code 就地呈现且保持打开 */
  const submit = async (): Promise<void> => {
    if (pending) return;
    pending = true;
    okHandle?.update({ disabled: true, loading: true });
    hideError();
    console.debug(JSON.stringify({ prefix: '[dialog]', event: 'branch_delete_confirm', branch: branchName, force: true }));
    try {
      await onConfirm(true);
      close();
    } catch (e) {
      const { code, message } = parseDeleteBranchError(e);
      if (code === 'NOT_FOUND') {
        showError(t('branch.notFound', { name: branchName }));
      } else {
        const payload = formatOperationError(message, 'branch.deleteFailed');
        showError(payload.message);
        // 友好文案就地显示；完整原始日志通过 toast 的复制按钮提供
        void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
      }
      console.debug(JSON.stringify({
        prefix: '[dialog]',
        event: 'branch_delete_failed',
        branch: branchName,
        code: code ?? null,
        message,
      }));
    } finally {
      pending = false;
      if (!closed) okHandle?.update({ disabled: false, loading: false });
    }
  };

  mountBtn(kit, overlay.querySelector('[data-delete-branch-cancel]') as HTMLElement, {
    label: t('filter.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  okHandle = mountBtn(kit, overlay.querySelector('[data-delete-branch-ok]') as HTMLElement, {
    label: t('branch.forceDeleteButton'),
    variant: 'destructive',
    onClick: () => { void submit(); },
  });

  focusFirstDialogControl(overlay, overlay.querySelector<HTMLElement>('[data-delete-branch-cancel] button'));

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/**
 * 编辑提交信息对话框
 * 预填原提交信息，确定后回调新文本；与其它对话框一致支持 Escape / 点遮罩关闭
 * @param currentMessage 原提交信息
 * @param onConfirm 确认回调，入参为去除首尾空白的新信息
 */
export function showRewordCommitDialog(
  currentMessage: string,
  onConfirm: (message: string) => Promise<void>,
): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w420">
        <div class="gm-dialog-title">${t('commit.rewordTitle')}</div>
        <div data-reword-input class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div data-reword-error class="gm-dialog-slot gm-dialog-slot--mb8"></div>
        <div class="gm-dialog-actions">
          <div data-reword-cancel class="gm-dialog-slot"></div>
          <div data-reword-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  let closed = false;
  let value = currentMessage;
  let errorText = '';

  const inputHost = overlay.querySelector('[data-reword-input]') as HTMLElement;
  const errorHost = overlay.querySelector('[data-reword-error]') as HTMLElement;

  let errorBanner: BannerHandle | null = null;
  const renderError = (): void => {
    if (!errorText) {
      errorBanner?.dispose();
      errorBanner = null;
      errorHost.replaceChildren();
      return;
    }
    if (errorBanner) {
      errorBanner.update({ title: errorText });
    } else {
      errorBanner = mountErrorBanner(kit, errorHost, { tone: 'error', title: errorText });
    }
  };

  mountField(kit, inputHost, {
    value: currentMessage,
    multiline: true,
    rows: 6,
    onChange: (next) => { value = next; },
  });

  const input = kitInputOf(inputHost);
  input?.focus();
  if (input instanceof HTMLTextAreaElement) {
    input.setSelectionRange(input.value.length, input.value.length);
  }

  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;

  /** 关闭对话框并注销 Escape 监听（幂等） */
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    document.removeEventListener('keydown', onKeydown);
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** Escape 关闭 */
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!isTopmostOverlay(overlay)) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKeydown);
  shell = setupDialogShell(overlay);

  let pending = false;
  let okHandle: ButtonHandle | null = null;

  okHandle = mountBtn(kit, overlay.querySelector('[data-reword-ok]') as HTMLElement, {
    label: t('dialog.ok'),
    onClick: () => {
      if (pending) return;
      const next = value.trim();
      if (!next) {
        errorText = t('commit.rewordEmpty');
        renderError();
        return;
      }
      pending = true;
      okHandle?.update({ disabled: true });
      errorText = '';
      renderError();
      void onConfirm(next)
        .then(() => { close(); })
        .catch((e: unknown) => {
          // 失败就地展示友好文案，完整原始日志通过 toast 复制按钮提供
          const message = e instanceof Error ? e.message : String(e);
          const payload = formatOperationError(message, 'op.failed');
          errorText = payload.message;
          renderError();
          void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
        })
        .finally(() => {
          pending = false;
          if (!closed) okHandle?.update({ disabled: false });
        });
    },
  });

  mountBtn(kit, overlay.querySelector('[data-reword-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/** 确认对话框自定义按钮文案（省略时使用通用确定/取消） */
export interface ConfirmDialogOptions {
  /** 确认按钮文案 */
  confirmLabel?: string;
  /** 取消按钮文案 */
  cancelLabel?: string;
}

/**
 * 通用确认对话框
 * 沙箱 iframe 中 window.confirm 会被浏览器拦截并直接返回 false，
 * 导致依赖它的操作静默失效，故统一改用本对话框。
 * @param message 确认文案
 * @param onConfirm 用户点击确认后的回调
 * @param danger 是否为危险操作（确认按钮显示为红色）
 * @param onCancel 用户取消后的回调
 * @param options 自定义按钮文案
 */
export function showConfirmDialog(
  message: string,
  onConfirm: () => void | Promise<void>,
  danger = false,
  onCancel?: () => void,
  options?: ConfirmDialogOptions,
): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w360">
        <div id="confirm-message" class="gm-dialog-confirm-msg"></div>
        <div class="gm-dialog-actions">
          <div data-confirm-cancel class="gm-dialog-slot"></div>
          <div data-confirm-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;
  // 文案用 textContent 赋值：可能含用户数据（路径、分支名）
  // 用专用 id 定位，避免选择器误命中按钮容器而覆盖整个对话框内容
  (overlay.querySelector('#confirm-message') as HTMLElement).textContent = message;
  overlay.setAttribute('aria-describedby', 'confirm-message');
  document.body.appendChild(overlay);

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  const close = (reason: 'confirm' | 'cancel'): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
    if (reason === 'cancel') onCancel?.();
  };
  untrack = registerDialogClose(() => close('cancel'));

  mountBtn(kit, overlay.querySelector('[data-confirm-cancel]') as HTMLElement, {
    label: options?.cancelLabel ?? t('dialog.cancel'),
    variant: 'secondary',
    onClick: () => close('cancel'),
  });
  const okHandle = mountBtn(kit, overlay.querySelector('[data-confirm-ok]') as HTMLElement, {
    label: options?.confirmLabel ?? t('dialog.ok'),
    variant: danger ? 'destructive' : 'default',
    onClick: () => {
      close('confirm');
      void onConfirm();
    },
  });
  shell = setupDialogShell(overlay, { onEscape: () => close('cancel') });
  // 危险操作默认聚焦取消，避免回车误触发；普通确认默认聚焦确定
  const cancelButton = overlay.querySelector<HTMLElement>('[data-confirm-cancel] button');
  const okButton = overlay.querySelector<HTMLElement>('[data-confirm-ok] button');
  focusFirstDialogControl(overlay, danger ? cancelButton : okButton ?? cancelButton);
  void okHandle;

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close('cancel'); });
}

/**
 * 单按钮提示框
 * 用于需要完整展示多行文本（如提交钩子 stderr）的场景，toast 空间不够
 * @param message 正文（按纯文本渲染，保留换行）
 * @param titleKey 标题文案键
 */
export function showAlertDialog(message: string, titleKey = 'dialog.error', copyText?: string): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w480">
        <div class="gm-dialog-title">${t(titleKey)}</div>
        <pre class="gm-dialog-pre"></pre>
        <div class="gm-dialog-actions">
          <div data-alert-copy class="gm-dialog-slot"></div>
          <div data-alert-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;
  // 内容可能含 git 输出（不可信），用 textContent 保留原文而不解析 HTML
  (overlay.querySelector('.gm-dialog-pre') as HTMLElement).textContent = message;
  document.body.appendChild(overlay);

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);
  if (copyText) {
    let copyHandle: ButtonHandle | null = null;
    copyHandle = mountBtn(kit, overlay.querySelector('[data-alert-copy]') as HTMLElement, {
      label: t('detail.copy'),
      variant: 'secondary',
      onClick: () => {
        void Promise.resolve()
          .then(() => host.writeClipboard(copyText))
          .then(() => { copyHandle?.update({ label: t('detail.copied') }); })
          .catch(() => {
            console.error(JSON.stringify({ prefix: '[dialog]', event: 'alert_copy_failed' }));
          });
      },
    });
  } else {
    overlay.querySelector('[data-alert-copy]')?.remove();
  }
  mountBtn(kit, overlay.querySelector('[data-alert-ok]') as HTMLElement, {
    label: t('dialog.ok'),
    variant: 'default',
    onClick: close,
  });
  shell = setupDialogShell(overlay, { onEscape: close });
  focusFirstDialogControl(overlay, overlay.querySelector<HTMLElement>('[data-alert-ok] button'));
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
}

/** 每种进行中操作在冲突对话框里的文案与提示键 */
const CONFLICT_MODE_TEXT: Record<SequenceOperation, {
  title: string;
  desc: string;
  hint: string;
  abort: string;
  aborted: string;
  abortFailed: string;
  continueLabel?: string;
  continued?: string;
  continueFailed?: string;
}> = {
  merge: {
    title: 'conflict.title',
    desc: 'conflict.desc',
    hint: 'conflict.resolveHint',
    abort: 'conflict.abort',
    aborted: 'conflict.aborted',
    abortFailed: 'conflict.abortFailed',
  },
  rebase: {
    title: 'conflict.rebaseTitle',
    desc: 'conflict.rebaseDesc',
    hint: 'conflict.rebaseHint',
    abort: 'conflict.abortRebase',
    aborted: 'conflict.abortedRebase',
    abortFailed: 'conflict.abortRebaseFailed',
    continueLabel: 'conflict.continueRebase',
    continued: 'conflict.continuedRebase',
    continueFailed: 'conflict.continueRebaseFailed',
  },
  'cherry-pick': {
    title: 'conflict.cherryPickTitle',
    desc: 'conflict.cherryPickDesc',
    hint: 'conflict.sequenceHint',
    abort: 'conflict.abortCherryPick',
    aborted: 'conflict.abortedCherryPick',
    abortFailed: 'conflict.abortCherryPickFailed',
    continueLabel: 'conflict.continueCherryPick',
    continued: 'conflict.continuedCherryPick',
    continueFailed: 'conflict.continueCherryPickFailed',
  },
  revert: {
    title: 'conflict.revertTitle',
    desc: 'conflict.revertDesc',
    hint: 'conflict.sequenceHint',
    abort: 'conflict.abortRevert',
    aborted: 'conflict.abortedRevert',
    abortFailed: 'conflict.abortRevertFailed',
    continueLabel: 'conflict.continueRevert',
    continued: 'conflict.continuedRevert',
    continueFailed: 'conflict.continueRevertFailed',
  },
};

/** 合并/变基/cherry-pick/revert 冲突对话框参数 */
export interface MergeConflictDialogOptions {
  /** 冲突文件路径列表（仓库相对路径） */
  conflicts: string[];
  /** 冲突来源操作：merge（默认，兼容旧调用）、rebase、cherry-pick 或 revert */
  mode?: SequenceOperation;
  /** 放弃操作回调：执行对应 --abort 并刷新界面；失败时抛出异常由对话框提示 */
  onAbort: () => Promise<void>;
  /** 继续操作回调：传入时显示继续按钮（等价于各子命令的 --continue） */
  onContinue?: () => Promise<void>;
  /** 跳过当前提交回调：仅 rebase / cherry-pick 传入时显示跳过按钮 */
  onSkip?: () => Promise<void>;
  /** 点击冲突文件路径的回调（通常是切到本地更改视图并选中该文件） */
  onOpenFile?: (path: string) => void;
  /** 逐文件解决回调（当前版本 / 传入版本 / 标记已解决）；成功后该行从列表移除 */
  onResolve?: (path: string, action: 'ours' | 'theirs' | 'mark-resolved') => Promise<void>;
  /** 打开三方合并编辑器回调（逐块选择 ours/theirs/both 并预览结果） */
  onOpenMergeEditor?: (path: string) => void;
}

/**
 * 合并/变基/cherry-pick/revert 冲突对话框
 * 对齐 IDEA 的冲突提示：列出具体冲突文件，引导用户解决后提交/继续操作，
 * 或直接放弃恢复到操作前状态。
 * @param options 冲突文件、模式与放弃/继续/跳过/逐文件解决回调
 */
export function showMergeConflictDialog(options: MergeConflictDialogOptions): void {
  const mode: SequenceOperation = options.mode ?? 'merge';
  const text = CONFLICT_MODE_TEXT[mode];
  const titleKey = text.title;
  const descKey = text.desc;
  const hintKey = text.hint;
  const abortLabelKey = text.abort;
  const abortedKey = text.aborted;
  const abortFailedKey = text.abortFailed;

  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w480">
        <div class="gm-dialog-title">${t(titleKey)}</div>
        <div id="conflict-desc" class="gm-dialog-desc"></div>
        <div data-conflict-list class="gm-conflict-list"></div>
        <div class="gm-dialog-note">${t(hintKey)}</div>
        <div class="gm-dialog-actions gm-dialog-actions--top">
          <div data-conflict-close class="gm-dialog-slot"></div>
          <div data-conflict-abort class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;
  (overlay.querySelector('#conflict-desc') as HTMLElement).textContent = t(descKey, {
    count: options.conflicts.length,
  });
  const list = overlay.querySelector('[data-conflict-list]') as HTMLElement;
  const resolveRow = async (
    row: HTMLElement,
    file: string,
    action: 'ours' | 'theirs' | 'mark-resolved',
  ): Promise<void> => {
    if (!options.onResolve) return;
    const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>('.gm-conflict-action'));
    for (const button of buttons) button.disabled = true;
    try {
      await options.onResolve(file, action);
      row.remove();
      if (list.querySelector('.gm-conflict-row') === null) list.hidden = true;
    } catch (e: unknown) {
      const message = errorText(e);
      const payload = formatOperationError(message, 'workspace.resolveFailed');
      void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
      for (const button of buttons) button.disabled = false;
    }
  };
  if (options.conflicts.length > 0) {
    for (const file of options.conflicts) {
      const row = document.createElement('div');
      row.className = 'gm-conflict-row';
      row.dataset.path = file;
      // 路径可点击时用按钮语义，键盘与读屏都能到达
      const pathEl = options.onOpenFile
        ? document.createElement('button')
        : document.createElement('span');
      pathEl.className = options.onOpenFile
        ? 'gm-conflict-path gm-conflict-path--link'
        : 'gm-conflict-path';
      if (pathEl instanceof HTMLButtonElement) {
        pathEl.type = 'button';
        pathEl.addEventListener('click', () => options.onOpenFile?.(file));
      }
      pathEl.title = file;
      pathEl.textContent = file;
      row.appendChild(pathEl);
      if (options.onResolve) {
        const actionsEl = document.createElement('span');
        actionsEl.className = 'gm-conflict-actions';
        if (options.onOpenMergeEditor) {
          const mergeButton = document.createElement('button');
          mergeButton.type = 'button';
          mergeButton.className = 'gm-conflict-action gm-conflict-action--merge';
          mergeButton.dataset.conflictAction = 'merge-editor';
          mergeButton.textContent = t('merge.open');
          mergeButton.addEventListener('click', () => {
            const path = file;
            close();
            options.onOpenMergeEditor?.(path);
          });
          actionsEl.appendChild(mergeButton);
        }
        const actionDefs: Array<{ action: 'ours' | 'theirs' | 'mark-resolved'; labelKey: string }> = [
          { action: 'ours', labelKey: 'workspace.useOurs' },
          { action: 'theirs', labelKey: 'workspace.useTheirs' },
          { action: 'mark-resolved', labelKey: 'workspace.markResolved' },
        ];
        for (const def of actionDefs) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'gm-conflict-action';
          button.dataset.conflictAction = def.action;
          button.textContent = t(def.labelKey);
          button.addEventListener('click', () => {
            void resolveRow(row, file, def.action);
          });
          actionsEl.appendChild(button);
        }
        row.appendChild(actionsEl);
      }
      list.appendChild(row);
    }
  } else {
    list.hidden = true;
  }
  document.body.appendChild(overlay);

  // 提供了继续/跳过回调时，在「放弃」按钮左侧动态插入对应按钮
  const addActionSlot = (datasetKey: string): HTMLElement => {
    const actions = overlay.querySelector('.gm-dialog-actions') as HTMLElement;
    const abortSlot = overlay.querySelector('[data-conflict-abort]') as HTMLElement;
    const slot = document.createElement('div');
    slot.className = 'gm-dialog-slot';
    slot.dataset[datasetKey] = '';
    actions.insertBefore(slot, abortSlot);
    return slot;
  };
  const continueSlot: HTMLElement | null = options.onContinue ? addActionSlot('conflictContinue') : null;
  const skipSlot: HTMLElement | null = options.onSkip ? addActionSlot('conflictSkip') : null;

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    document.removeEventListener('keydown', onKeydown);
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  /** Escape 关闭 */
  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!isTopmostOverlay(overlay)) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKeydown);
  shell = setupDialogShell(overlay);

  mountBtn(kit, overlay.querySelector('[data-conflict-close]') as HTMLElement, {
    label: t('conflict.close'),
    variant: 'secondary',
    onClick: close,
  });

  let pending = false;
  let abortHandle: ButtonHandle | null = null;
  let continueHandle: ButtonHandle | null = null;
  let skipHandle: ButtonHandle | null = null;
  const setPending = (value: boolean): void => {
    pending = value;
    abortHandle?.update({ disabled: value });
    continueHandle?.update({ disabled: value });
    skipHandle?.update({ disabled: value });
  };

  if (continueSlot && options.onContinue) {
    const onContinue = options.onContinue;
    const continueLabel = text.continueLabel ?? 'conflict.continueRebase';
    const continuedKey = text.continued ?? 'conflict.continuedRebase';
    const continueFailedKey = text.continueFailed ?? 'conflict.continueRebaseFailed';
    continueHandle = mountBtn(kit, continueSlot, {
      label: t(continueLabel),
      variant: 'default',
      onClick: () => {
        if (pending) return;
        setPending(true);
        void onContinue()
          .then(() => {
            close();
            void host.toast({ kind: 'success', message: t(continuedKey) }).catch(() => {});
          })
          .catch((e: unknown) => {
            const message = errorText(e);
            console.error(JSON.stringify({ prefix: '[dialog]', event: `${mode}_continue_error`, error: message }));
            const payload = formatOperationError(message, continueFailedKey);
            void host.toast({
              kind: 'error',
              ...payload,
              dismiss: true,
            }).catch(() => {});
          })
          .finally(() => {
            if (!closed) setPending(false);
            else pending = false;
          });
      },
    });
  }

  if (skipSlot && options.onSkip) {
    const onSkip = options.onSkip;
    skipHandle = mountBtn(kit, skipSlot, {
      label: t('conflict.skip'),
      variant: 'secondary',
      onClick: () => {
        if (pending) return;
        setPending(true);
        void onSkip()
          .then(() => {
            close();
            void host.toast({ kind: 'info', message: t('conflict.skipped') }).catch(() => {});
          })
          .catch((e: unknown) => {
            const message = errorText(e);
            console.error(JSON.stringify({ prefix: '[dialog]', event: `${mode}_skip_error`, error: message }));
            const payload = formatOperationError(message, 'conflict.skipFailed');
            void host.toast({
              kind: 'error',
              ...payload,
              dismiss: true,
            }).catch(() => {});
          })
          .finally(() => {
            if (!closed) setPending(false);
            else pending = false;
          });
      },
    });
  }

  abortHandle = mountBtn(kit, overlay.querySelector('[data-conflict-abort]') as HTMLElement, {
    label: t(abortLabelKey),
    variant: 'destructive',
    onClick: () => {
      if (pending) return;
      setPending(true);
      const errorEvent = `${mode}_abort_error`;
      void options.onAbort()
        .then(() => {
          close();
          void host.toast({ kind: 'success', message: t(abortedKey) }).catch(() => {});
        })
        .catch((e: unknown) => {
          const message = errorText(e);
          console.error(JSON.stringify({ prefix: '[dialog]', event: errorEvent, error: message }));
          const payload = formatOperationError(message, abortFailedKey);
          void host.toast({
            kind: 'error',
            ...payload,
            dismiss: true,
          }).catch(() => {});
        })
        .finally(() => {
          if (!closed) setPending(false);
          else pending = false;
        });
    },
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/** 输入对话框的字段定义 */
export interface PromptField {
  /** 字段标签 */
  label: string;
  /** 预填值 */
  value?: string;
  /** 占位文案 */
  placeholder?: string;
}

/**
 * 通用多字段输入对话框
 * 替代沙箱中不可用的 window.prompt。
 * @param title 标题
 * @param fields 字段定义列表
 * @param onConfirm 确认回调，入参为按 fields 顺序去除首尾空白后的值
 */
export function showPromptDialog(
  title: string,
  fields: PromptField[],
  onConfirm: (values: string[]) => void | Promise<void>,
): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w380">
        <div id="prompt-title" class="gm-dialog-title"></div>
        <div id="prompt-fields"></div>
        <div class="gm-dialog-actions gm-dialog-actions--top">
          <div data-prompt-cancel class="gm-dialog-slot"></div>
          <div data-prompt-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;
  (overlay.querySelector('#prompt-title') as HTMLElement).textContent = title;

  const fieldsEl = overlay.querySelector('#prompt-fields') as HTMLElement;
  // 各字段当前值（Kit 单向受控，值由闭包持有）
  const values: string[] = fields.map(f => f.value ?? '');
  for (const [index, field] of fields.entries()) {
    const label = document.createElement('div');
    label.className = 'gm-dialog-label';
    label.textContent = field.label;
    fieldsEl.appendChild(label);

    const host = document.createElement('div');
    host.className = 'gm-dialog-slot';
    host.dataset.promptIndex = String(index);
    fieldsEl.appendChild(host);

    mountField(kit, host, {
      value: field.value ?? '',
      placeholder: field.placeholder ?? '',
      onChange: (next) => { values[index] = next; },
    });
  }

  document.body.appendChild(overlay);
  kitInputOf(fieldsEl)?.focus();

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);
  const submit = (): void => {
    const next = values.map(v => v.trim());
    close();
    void onConfirm(next);
  };

  mountBtn(kit, overlay.querySelector('[data-prompt-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  mountBtn(kit, overlay.querySelector('[data-prompt-ok]') as HTMLElement, {
    label: t('dialog.ok'),
    onClick: submit,
  });

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.addEventListener('keydown', (e) => {
    const ev = e as KeyboardEvent;
    if (ev.key !== 'Enter' || ev.isComposing || ev.defaultPrevented) return;
    const target = ev.target;
    // 仅输入框内回车提交；焦点在取消/确定按钮上时交给按钮自身处理
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    ev.preventDefault();
    submit();
  });
  shell = setupDialogShell(overlay, { onEscape: close });
  focusFirstDialogControl(overlay, kitInputOf(fieldsEl));
}


/** 贮藏更改对话框参数 */
export interface StashDialogOptions {
  service: ServiceClient;
  directory: string;
  /** 创建完成（含工作区无可贮藏内容）后的回调 */
  onDone?: () => void | Promise<void>;
}

/**
 * 「贮藏更改」对话框：消息、包含未跟踪文件、保留已暂存内容
 * 成功后提示并派发工作区刷新事件；失败保留对话框并给出可读原因。
 */
export function showStashDialog(options: StashDialogOptions): void {
  const kit = new KitHandles();
  let message = '';
  let includeUntracked = false;
  let keepIndex = false;
  const overlay = html`
    <div class="gm-dialog-overlay">
      <div class="gm-dialog-panel gm-dialog-panel--w360">
        <div class="gm-dialog-title">${t('stash.create')}</div>
        <div class="gm-dialog-label">${t('stash.messageLabel')}</div>
        <div data-stash-message class="gm-dialog-slot gm-dialog-slot--mb12"></div>
        <div class="gm-dialog-options">
          <div data-stash-untracked class="gm-dialog-slot"></div>
          <div data-stash-keep class="gm-dialog-slot"></div>
        </div>
        <div class="gm-dialog-actions">
          <div data-stash-cancel class="gm-dialog-slot"></div>
          <div data-stash-ok class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: DialogShellHandle | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);

  mountField(kit, overlay.querySelector('[data-stash-message]') as HTMLElement, {
    value: '',
    placeholder: t('stash.messagePlaceholder'),
    onChange: (next) => { message = next; },
  });
  mountCheck(kit, overlay.querySelector('[data-stash-untracked]') as HTMLElement, {
    label: t('stash.includeUntracked'),
    checked: false,
    onChange: (next) => { includeUntracked = next; },
  });
  mountCheck(kit, overlay.querySelector('[data-stash-keep]') as HTMLElement, {
    label: t('stash.keepIndex'),
    checked: false,
    onChange: (next) => { keepIndex = next; },
  });
  mountBtn(kit, overlay.querySelector('[data-stash-cancel]') as HTMLElement, {
    label: t('dialog.cancel'),
    variant: 'secondary',
    onClick: close,
  });
  let pending = false;
  const okHandle = mountBtn(kit, overlay.querySelector('[data-stash-ok]') as HTMLElement, {
    label: t('stash.create'),
    variant: 'default',
    onClick: () => {
      if (pending) return;
      pending = true;
      okHandle.update({ disabled: true, loading: true });
      void (async () => {
        try {
          const result = await options.service.createStash(options.directory, {
            ...(message.trim() ? { message: message.trim() } : {}),
            ...(includeUntracked ? { includeUntracked: true } : {}),
            ...(keepIndex ? { keepIndex: true } : {}),
          });
          if (!overlay.isConnected) return;
          close();
          void host.toast({
            kind: result.created ? 'success' : 'info',
            message: t(result.created ? 'stash.created' : 'stash.noneCreated'),
          }).catch(() => {});
          window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
          if (options.onDone) await options.onDone();
        } catch (e) {
          const raw = errorText(e);
          console.error(JSON.stringify({ prefix: '[dialog]', event: 'stash_create_error', error: raw }));
          const payload = formatOperationError(raw, 'stash.actionFailed');
          void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
          if (!closed) {
            pending = false;
            okHandle.update({ disabled: false, loading: false });
          }
        }
      })();
    },
  });

  shell = setupDialogShell(overlay, { onEscape: close });
  focusFirstDialogControl(overlay, kitInputOf(overlay));
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/**
 * 快捷键帮助面板
 * 列出面板内支持的快捷键；Esc / 点击遮罩 / 关闭按钮均可关闭
 */
export function showShortcutsDialog(): void {
  const kit = new KitHandles();
  const rows: Array<[string, string]> = [
    ['Ctrl/Cmd + K', t('command.open')],
    ['Ctrl/Cmd + F', t('shortcuts.search')],
    ['F5 / Ctrl/Cmd + R', t('shortcuts.refresh')],
    ['Ctrl/Cmd + L', t('shortcuts.goto')],
    ['c', t('shortcuts.openCommit')],
    ['Ctrl/Cmd + Enter', t('shortcuts.commit')],
    ['↑ / ↓ / Home / End', t('shortcuts.listNav')],
    ['Shift + ↑/↓ · Ctrl/Cmd + Click', t('shortcuts.rangeSelect')],
    ['Ctrl/Cmd + A', t('shortcuts.selectAll')],
    ['Shift + F10 / ContextMenu', t('shortcuts.contextMenu')],
    ['← / →', t('shortcuts.branchTree')],
    ['Space / Enter / Delete', t('shortcuts.workspace')],
    ['Alt + ↑ / ↓', `${t('file.prevFile')} / ${t('file.nextFile')}`],
    ['F7 / Shift+F7', `${t('file.nextChange')} / ${t('file.prevChange')}`],
    ['⤢ / 2×', t('shortcuts.expandDiff')],
    ['2×', t('shortcuts.maximizeWindow')],
    ['?', t('shortcuts.help')],
    ['Esc', t('shortcuts.close')],
  ];
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w480">
        <div class="gm-dialog-title">${t('shortcuts.title')}</div>
        <div class="gm-shortcuts-list"></div>
        <div class="gm-dialog-actions">
          <div data-shortcuts-close class="gm-dialog-slot"></div>
        </div>
      </div>
    </div>
  `;
  const list = overlay.querySelector('.gm-shortcuts-list') as HTMLElement;
  for (const [keys, label] of rows) {
    const row = document.createElement('div');
    row.className = 'gm-shortcuts-row';
    const keysEl = document.createElement('kbd');
    keysEl.className = 'gm-shortcuts-keys';
    keysEl.textContent = keys;
    const labelEl = document.createElement('span');
    labelEl.className = 'gm-shortcuts-label';
    labelEl.textContent = label;
    row.append(keysEl, labelEl);
    list.appendChild(row);
  }
  document.body.appendChild(overlay);
  const shell = setupDialogShell(overlay, { onEscape: () => close() });
  let untrack: (() => void) | null = null;
  const close = (): void => {
    untrack?.();
    untrack = null;
    shell.dispose();
    kit.disposeAll();
    overlay.remove();
  };
  untrack = registerDialogClose(close);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  mountBtn(kit, overlay.querySelector('[data-shortcuts-close]') as HTMLElement, {
    label: t('dialog.ok'),
    onClick: close,
  });
  focusFirstDialogControl(overlay);
}
