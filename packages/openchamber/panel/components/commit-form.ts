/**
 * 工作区提交表单（Subject / Description / Amend / 提交 / 提交并推送）
 *
 * 纯展示组件：值由本组件持有，每次变化通过 `onChange` 上报；
 * 父级只负责传 `hasStaged/canAmend/busy` 并在提交成功后用 `update({ values })` 清空表单。
 * 禁用规则集中在 `canSubmit()`：
 * - Subject trim 后为空
 * - 没有已暂存改动且未勾 Amend
 * - busy（暂存/丢弃/提交/推送进行中）
 */

import { html } from '../html';
import { t } from '../i18n';

/**
 * 把完整提交信息拆成 Subject / Description
 * 第一行为 Subject，其余为 Description（去掉紧随其后的空行）
 * @param message 完整提交信息
 * @returns Subject 与 Description
 */
export function splitCommitMessage(message: string): { subject: string; body: string } {
  const normalized = message.replace(/\r\n/g, '\n');
  const newline = normalized.indexOf('\n');
  if (newline === -1) return { subject: normalized.trim(), body: '' };
  const subject = normalized.slice(0, newline).trim();
  const body = normalized.slice(newline + 1).replace(/^\n+/, '').replace(/\s+$/, '');
  return { subject, body };
}

/** 表单值 */
export interface CommitFormValues {
  subject: string;
  body: string;
  amend: boolean;
}

/** 创建表单的初始选项 */
export interface CommitFormOptions {
  initial: CommitFormValues;
  /** 已暂存列表是否非空（与 Amend 二选一即可提交） */
  hasStaged: boolean;
  /** 仓库是否已有 HEAD（空仓库不能 Amend） */
  canAmend: boolean;
  /** 当前是否可以推送（有远程且非分离 HEAD） */
  canPush?: boolean;
  /** 不可推送的原因（展示在按钮 title 与提示行） */
  pushDisabledReason?: string;
  /** 是否有工作区操作进行中 */
  busy: boolean;
  /** 表单值变化回调 */
  onChange: (values: CommitFormValues) => void;
  /** 提交回调；push=true 表示「提交并推送」 */
  onSubmit: (push: boolean) => void;
  /** 取消回调（提供时在操作行左侧/提交按钮前显示「取消」按钮） */
  onCancel?: () => void;
}

/** 可增量更新的状态 */
export interface CommitFormUpdate {
  hasStaged?: boolean;
  canAmend?: boolean;
  canPush?: boolean;
  pushDisabledReason?: string;
  busy?: boolean;
  /** 外部同步表单值（如提交成功后清空）；不传时保留用户当前输入 */
  values?: CommitFormValues;
}

/** 表单句柄 */
export interface CommitFormHandle {
  update: (next: CommitFormUpdate) => void;
  /** 读取当前表单值（无需依赖父级状态是否已同步） */
  getValues: () => CommitFormValues;
  dispose: () => void;
}

/** Description 自动增高的最大行数（超过后内部滚动） */
const MAX_BODY_ROWS = 8;
/** Description 默认行数 */
const MIN_BODY_ROWS = 3;
/** 窄宽下 Description 默认行数（≤480px 更多选项折叠，展开时更紧凑） */
const NARROW_MIN_BODY_ROWS = 2;
/** 窄宽断点（与 styles.css 中 480px 的提交表单折叠规则保持一致） */
const NARROW_FORM_MAX_WIDTH = 480;
/** 多个表单实例的控制区 id 去重 */
let formInstanceSeed = 0;

/** 当前是否处于提交表单窄宽折叠宽度 */
function isNarrowForm(): boolean {
  try {
    return typeof window.matchMedia === 'function'
      && window.matchMedia(`(max-width: ${NARROW_FORM_MAX_WIDTH}px)`).matches;
  } catch {
    return false;
  }
}

/**
 * 创建提交表单
 * @param container 挂载容器
 * @param options 初始选项
 * @returns 句柄
 */
export function createCommitForm(
  container: HTMLElement,
  options: CommitFormOptions,
): CommitFormHandle {
  const flags = {
    hasStaged: options.hasStaged,
    canAmend: options.canAmend,
    canPush: options.canPush !== false,
    busy: options.busy,
  };
  let pushDisabledReason = options.pushDisabledReason;
  const values: CommitFormValues = {
    subject: options.initial.subject ?? '',
    body: options.initial.body ?? '',
    // 空仓库（canAmend=false）时即使初始值带了 amend 也不能生效
    amend: options.canAmend && Boolean(options.initial.amend),
  };
  let disposed = false;
  let advancedExpanded = false;
  const advancedId = `gm-commit-advanced-${++formInstanceSeed}`;
  const subjectId = `gm-commit-subject-${formInstanceSeed}`;
  const bodyId = `gm-commit-body-${formInstanceSeed}`;
  const hintId = `gm-commit-hint-${formInstanceSeed}`;

  const form = html`
    <div class="gm-commit-form">
      <label class="gm-commit-label" for="${subjectId}">${t('workspace.commitSubject')}</label>
      <input id="${subjectId}" type="text" data-role="subject" autocomplete="off" spellcheck="false"
        placeholder="${t('workspace.commitSubject')}" aria-label="${t('workspace.commitSubject')}" />
      <div class="gm-commit-advanced" data-role="advanced" id="${advancedId}">
        <label class="gm-commit-label" for="${bodyId}">${t('workspace.commitDescription')}</label>
        <textarea id="${bodyId}" data-role="body" rows="${MIN_BODY_ROWS}"
          placeholder="${t('workspace.commitDescription')}" aria-label="${t('workspace.commitDescription')}"></textarea>
        <label class="gm-commit-amend">
          <input type="checkbox" data-role="amend" />
          <span>${t('workspace.amend')}</span>
          <span class="gm-commit-amend-warning" hidden>${t('workspace.amendWarning')}</span>
        </label>
      </div>
      <div class="gm-commit-actions">
        <button type="button" class="gm-commit-more" data-action="more"
          aria-expanded="false" aria-controls="${advancedId}">${t('workspace.moreOptions')}</button>
        ${options.onCancel
          ? html`<button type="button" class="gm-commit-btn gm-commit-cancel" data-action="cancel">${t('dialog.cancel')}</button>`
          : ''}
        <button type="button" class="gm-commit-btn gm-file-diff-viewbtn" data-action="commit">${t('workspace.commit')}</button>
        <button type="button" class="gm-commit-btn gm-file-diff-viewbtn" data-action="commit-push">${t('workspace.commitAndPush')}</button>
      </div>
      <div class="gm-commit-hint" data-role="hint" id="${hintId}" aria-live="polite"></div>
    </div>
  `;

  const subject = form.querySelector<HTMLInputElement>('[data-role="subject"]')!;
  const body = form.querySelector<HTMLTextAreaElement>('[data-role="body"]')!;
  const amend = form.querySelector<HTMLInputElement>('[data-role="amend"]')!;
  const warning = form.querySelector<HTMLElement>('.gm-commit-amend-warning')!;
  const commitButton = form.querySelector<HTMLButtonElement>('[data-action="commit"]')!;
  const commitPushButton = form.querySelector<HTMLButtonElement>('[data-action="commit-push"]')!;
  const cancelButton = form.querySelector<HTMLButtonElement>('[data-action="cancel"]');
  const hint = form.querySelector<HTMLElement>('[data-role="hint"]')!;
  const formEl = form;
  const moreButton = form.querySelector<HTMLButtonElement>('[data-action="more"]')!;

  /** Description 按换行数自动增高（窄宽 2~6 行、宽屏 3~8 行），超过上限后内部滚动 */
  const syncBodyRows = (): void => {
    const narrow = isNarrowForm();
    const minRows = narrow ? NARROW_MIN_BODY_ROWS : MIN_BODY_ROWS;
    const maxRows = narrow ? 6 : MAX_BODY_ROWS;
    const lines = values.body.split('\n').length;
    const target = Math.min(maxRows, Math.max(minRows, lines));
    if (body.rows !== target) body.rows = target;
    body.style.overflowY = lines > maxRows ? 'auto' : '';
  };

  /** 同步「更多选项」展开态：窄宽下折叠 Description/Amend，展开后保持 aria 状态 */
  const syncAdvanced = (): void => {
    formEl.classList.toggle('gm-commit-form--expanded', advancedExpanded);
    moreButton.setAttribute('aria-expanded', String(advancedExpanded));
    moreButton.textContent = t(advancedExpanded ? 'workspace.fewerOptions' : 'workspace.moreOptions');
    syncBodyRows();
  };

  /** 根据当前值同步 DOM 控件的值与警告显示 */
  const syncValues = (): void => {
    if (subject.value !== values.subject) subject.value = values.subject;
    if (body.value !== values.body) body.value = values.body;
    amend.checked = values.amend;
    warning.hidden = !values.amend;
    syncBodyRows();
  };

  /** 当前是否允许提交（两个按钮与快捷键共用的唯一判定） */
  const canSubmit = (): boolean => {
    if (flags.busy) return false;
    if (values.subject.trim() === '') return false;
    if (!flags.hasStaged && !values.amend) return false;
    return true;
  };

  /** 提交按钮当前不可用的原因（用于 title 与可见提示行） */
  const disabledReason = (): string => {
    if (values.subject.trim() === '') return t('workspace.commitEmpty');
    if (!flags.hasStaged && !values.amend) return t('workspace.nothingStaged');
    return '';
  };

  /** 重算按钮/Amend 的禁用态、禁用原因与提示行 */
  const syncDisabled = (): void => {
    const submitDisabled = !canSubmit();
    const reason = flags.busy ? '' : disabledReason();
    const shortcut = t('workspace.commitShortcut');
    commitButton.disabled = submitDisabled;
    commitButton.title = submitDisabled ? reason : shortcut;
    commitButton.setAttribute('aria-describedby', hintId);

    const pushDisabled = submitDisabled || !flags.canPush;
    commitPushButton.disabled = pushDisabled;
    const pushReason = !flags.canPush
      ? (pushDisabledReason ?? t('workspace.noRemotes'))
      : reason;
    commitPushButton.title = pushDisabled ? pushReason : shortcut;

    amend.disabled = !flags.canAmend || flags.busy;
    amend.title = !flags.canAmend ? t('workspace.noCommitsToAmend') : '';
    warning.hidden = !values.amend;
    if (cancelButton) cancelButton.disabled = flags.busy;

    // 可见提示行：优先说明提交按钮被禁用的原因；表单可提交但无法推送时说明推送条件
    let hintText = '';
    if (!flags.busy) {
      if (submitDisabled) hintText = reason;
      else if (!flags.canPush) hintText = pushDisabledReason ?? t('workspace.noRemotes');
    }
    hint.textContent = hintText;
    hint.hidden = hintText === '';
  };

  /** 上报当前值（浅拷贝，避免父级持有内部可变对象） */
  const emitChange = (): void => {
    options.onChange({ ...values });
  };

  /** 提交（带禁用兜底：键盘或程序化触发都不能绕过禁用规则） */
  const submit = (push: boolean): void => {
    if (disposed || !canSubmit()) return;
    if (push && !flags.canPush) return;
    options.onSubmit(push);
  };

  subject.addEventListener('input', () => {
    values.subject = subject.value;
    syncDisabled();
    emitChange();
  });

  body.addEventListener('input', () => {
    values.body = body.value;
    syncBodyRows();
    emitChange();
  });

  // 勾选态同步：比较值去重，兼容浏览器（click + change 都派发）与 jsdom（click 不派发 change）
  const onAmendToggle = (): void => {
    if (amend.disabled) return;
    if (values.amend === amend.checked) return;
    values.amend = amend.checked;
    syncDisabled();
    emitChange();
  };
  amend.addEventListener('change', onAmendToggle);
  amend.addEventListener('click', onAmendToggle);

  moreButton.addEventListener('click', () => {
    if (disposed) return;
    advancedExpanded = !advancedExpanded;
    syncAdvanced();
  });

  // 视口跨越窄宽断点时重算 Description 行数；不支持 matchMedia 的环境（jsdom 旧版）忽略
  const narrowMedia = typeof window.matchMedia === 'function'
    ? window.matchMedia(`(max-width: ${NARROW_FORM_MAX_WIDTH}px)`)
    : null;
  const onNarrowChange = (): void => {
    if (!disposed) syncBodyRows();
  };
  if (narrowMedia && typeof narrowMedia.addEventListener === 'function') {
    narrowMedia.addEventListener('change', onNarrowChange);
  }

  // Cmd/Ctrl+Enter 只在 Subject/Description 上等价于点击「提交」；Shift+Enter 等不触发
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter') return;
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    submit(false);
  };
  subject.addEventListener('keydown', onKeydown);
  body.addEventListener('keydown', onKeydown);

  commitButton.addEventListener('click', () => submit(false));
  commitPushButton.addEventListener('click', () => submit(true));
  cancelButton?.addEventListener('click', () => {
    if (disposed || flags.busy) return;
    options.onCancel?.();
  });

  syncValues();
  syncDisabled();
  syncAdvanced();
  container.appendChild(form);

  return {
    update: (next: CommitFormUpdate): void => {
      if (disposed) return;
      if (next.hasStaged !== undefined) flags.hasStaged = next.hasStaged;
      if (next.canAmend !== undefined) flags.canAmend = next.canAmend;
      if (next.canPush !== undefined) flags.canPush = next.canPush;
      if (next.pushDisabledReason !== undefined) pushDisabledReason = next.pushDisabledReason;
      if (next.busy !== undefined) flags.busy = next.busy;

      // 空仓库或外部要求不可 Amend 时，强制取消勾选并通知父级，避免状态里残留 amend=true
      let forcedUncheck = false;
      if (next.values) {
        values.subject = next.values.subject ?? '';
        values.body = next.values.body ?? '';
        const requestedAmend = Boolean(next.values.amend);
        values.amend = flags.canAmend && Boolean(next.values.amend);
        if (requestedAmend && !values.amend) forcedUncheck = true;
      } else if (!flags.canAmend && values.amend) {
        values.amend = false;
        forcedUncheck = true;
      }

      syncValues();
      syncDisabled();
      if (forcedUncheck) emitChange();
    },

    getValues: (): CommitFormValues => ({ ...values }),

    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      if (narrowMedia && typeof narrowMedia.removeEventListener === 'function') {
        narrowMedia.removeEventListener('change', onNarrowChange);
      }
      container.innerHTML = '';
    },
  };
}
