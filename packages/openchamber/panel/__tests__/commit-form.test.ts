/**
 * commit-form 组件测试：禁用矩阵、Cmd/Ctrl+Enter、Amend 警告与外部同步
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createCommitForm, type CommitFormOptions, type CommitFormValues } from '../components/commit-form';
import { setLocale } from '../i18n';

function setup(overrides: Partial<CommitFormOptions> = {}) {
  const container = document.createElement('div');
  const submits: boolean[] = [];
  const changes: CommitFormValues[] = [];
  const options: CommitFormOptions = {
    initial: { subject: '', body: '', amend: false },
    hasStaged: true,
    canAmend: true,
    busy: false,
    onChange: (values) => { changes.push(values); },
    onSubmit: (push) => { submits.push(push); },
    ...overrides,
  };
  const form = createCommitForm(container, options);
  const subject = container.querySelector('[data-role="subject"]') as HTMLInputElement;
  const body = container.querySelector('[data-role="body"]') as HTMLTextAreaElement;
  const amend = container.querySelector('[data-role="amend"]') as HTMLInputElement;
  const commit = container.querySelector('[data-action="commit"]') as HTMLButtonElement;
  const commitPush = container.querySelector('[data-action="commit-push"]') as HTMLButtonElement;
  const cancel = container.querySelector('[data-action="cancel"]') as HTMLButtonElement | null;
  const warning = container.querySelector('.gm-commit-amend-warning') as HTMLElement;
  return { container, form, options, submits, changes, subject, body, amend, commit, commitPush, cancel, warning };
}

/** 在输入框里输入并派发 input 事件（模拟用户键入） */
function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 派发 Ctrl/Cmd+Enter 键盘事件 */
function ctrlEnter(target: HTMLElement, init: KeyboardEventInit = { ctrlKey: true }): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }));
}

beforeEach(() => {
  setLocale('en');
});

describe('createCommitForm', () => {
  it('渲染 Subject / Description / Amend 与两个提交按钮', () => {
    const { container, subject, body, amend, commit, commitPush } = setup();
    expect(subject.placeholder).toBe('Commit subject');
    expect(body.placeholder).toBe('Description');
    expect(body.rows).toBe(3);
    expect(amend.type).toBe('checkbox');
    expect(container.textContent).toContain('Amend');
    expect(commit.textContent).toBe('Commit');
    expect(commitPush.textContent).toBe('Commit & Push');
    expect(container.querySelector('.gm-commit-form')).not.toBeNull();
  });

  it('初始值回填到输入框与 Amend 勾选态', () => {
    const { subject, body, amend, warning, commit } = setup({
      initial: { subject: '标题', body: '第一行\n第二行', amend: true },
    });
    expect(subject.value).toBe('标题');
    expect(body.value).toBe('第一行\n第二行');
    expect(body.rows).toBe(3);
    expect(amend.checked).toBe(true);
    expect(warning.hidden).toBe(false);
    expect(commit.disabled).toBe(false);
  });

  it('Subject 为空或仅空白时两个提交按钮禁用，输入后启用', () => {
    const { subject, commit, commitPush } = setup();
    expect(commit.disabled).toBe(true);
    expect(commitPush.disabled).toBe(true);

    typeInto(subject, '   ');
    expect(commit.disabled).toBe(true);
    expect(commitPush.disabled).toBe(true);

    typeInto(subject, '标题');
    expect(commit.disabled).toBe(false);
    expect(commitPush.disabled).toBe(false);

    typeInto(subject, '');
    expect(commit.disabled).toBe(true);
    expect(commitPush.disabled).toBe(true);
  });

  it('无已暂存且未勾 Amend 时禁用，勾选 Amend 后启用', () => {
    const { subject, amend, commit, commitPush } = setup({ hasStaged: false });
    typeInto(subject, '标题');
    expect(commit.disabled).toBe(true);
    expect(commitPush.disabled).toBe(true);

    amend.click();
    expect(amend.checked).toBe(true);
    expect(commit.disabled).toBe(false);
    expect(commitPush.disabled).toBe(false);

    amend.click();
    expect(commit.disabled).toBe(true);
    expect(commitPush.disabled).toBe(true);
  });

  it('Amend 勾选时显示警告，取消勾选后隐藏', () => {
    const { amend, warning } = setup();
    expect(warning.hidden).toBe(true);
    expect(warning.textContent).toBe('This rewrites the latest commit');

    amend.click();
    expect(warning.hidden).toBe(false);

    amend.click();
    expect(warning.hidden).toBe(true);
  });

  it('busy 时两个按钮禁用且快捷键不提交，update 后恢复', () => {
    const { form, subject, commit, commitPush, submits } = setup({ busy: true });
    typeInto(subject, '标题');
    expect(commit.disabled).toBe(true);
    expect(commitPush.disabled).toBe(true);
    ctrlEnter(subject);
    expect(submits).toEqual([]);

    form.update({ busy: false });
    expect(commit.disabled).toBe(false);
    expect(commitPush.disabled).toBe(false);
    ctrlEnter(subject);
    expect(submits).toEqual([false]);

    form.update({ busy: true });
    expect(commit.disabled).toBe(true);
    expect(commitPush.disabled).toBe(true);
  });

  it('canAmend=false 时禁用并取消勾选 Amend，恢复后不自动重新勾选', () => {
    const { form, amend, warning, changes } = setup();
    amend.click();
    expect(amend.checked).toBe(true);
    expect(warning.hidden).toBe(false);

    form.update({ canAmend: false });
    expect(amend.disabled).toBe(true);
    expect(amend.checked).toBe(false);
    expect(warning.hidden).toBe(true);
    // 强制取消勾选要通知父级，避免状态里残留 amend=true
    expect(changes.at(-1)?.amend).toBe(false);

    form.update({ canAmend: true });
    expect(amend.disabled).toBe(false);
    expect(amend.checked).toBe(false);
  });

  it('初始 canAmend=false 时即使 initial.amend=true 也取消勾选并禁用', () => {
    const { amend, warning } = setup({
      initial: { subject: '', body: '', amend: true },
      canAmend: false,
    });
    expect(amend.disabled).toBe(true);
    expect(amend.checked).toBe(false);
    expect(warning.hidden).toBe(true);
  });

  it('update({ hasStaged }) 重算禁用态', () => {
    const { form, subject, commit, amend } = setup({ hasStaged: false });
    typeInto(subject, '标题');
    expect(commit.disabled).toBe(true);

    form.update({ hasStaged: true });
    expect(commit.disabled).toBe(false);

    form.update({ hasStaged: false });
    expect(commit.disabled).toBe(true);

    amend.click();
    expect(commit.disabled).toBe(false);
  });

  it('传入 onCancel 时渲染取消按钮，点击触发回调且 busy 时禁用', () => {
    let cancelled = 0;
    const { form, subject, cancel, commit } = setup({ onCancel: () => { cancelled += 1; } });
    expect(cancel).not.toBeNull();
    expect(cancel!.textContent).toBe('Cancel');
    cancel!.click();
    expect(cancelled).toBe(1);

    form.update({ busy: true });
    expect(cancel!.disabled).toBe(true);
    cancel!.click();
    expect(cancelled).toBe(1);
    form.update({ busy: false });
    typeInto(subject, 'x');
    expect(commit.disabled).toBe(false);
  });

  it('点击「提交」与「提交并推送」分别以 false / true 触发 onSubmit', () => {
    const { subject, commit, commitPush, submits } = setup();
    typeInto(subject, '标题');
    commit.click();
    commitPush.click();
    expect(submits).toEqual([false, true]);
  });

  it('禁用状态下点击按钮或派发事件不会触发 onSubmit', () => {
    const { subject, commit, commitPush, submits } = setup({ hasStaged: false });
    typeInto(subject, '标题');
    commit.click();
    commitPush.click();
    commit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(submits).toEqual([]);
  });

  it('Subject 上 Ctrl+Enter / Meta+Enter 等价点击提交', () => {
    const { subject, submits } = setup();
    typeInto(subject, 'x');
    ctrlEnter(subject, { ctrlKey: true });
    ctrlEnter(subject, { metaKey: true });
    expect(submits).toEqual([false, false]);
  });

  it('Description 上 Ctrl+Enter / Meta+Enter 等价点击提交', () => {
    const { subject, body, submits } = setup();
    typeInto(subject, 'x');
    ctrlEnter(body, { ctrlKey: true });
    ctrlEnter(body, { metaKey: true });
    expect(submits).toEqual([false, false]);
  });

  it('Enter 或 Shift+Enter 不触发提交，Amend 上 Ctrl+Enter 也不触发', () => {
    const { subject, body, amend, submits } = setup();
    typeInto(subject, 'x');
    subject.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    subject.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    ctrlEnter(amend);
    expect(submits).toEqual([]);
  });

  it('禁用条件（空 Subject / 无已暂存 / busy）下 Ctrl+Enter 不提交', () => {
    {
      const { subject, submits } = setup();
      typeInto(subject, '   ');
      ctrlEnter(subject);
      expect(submits).toEqual([]);
    }
    {
      const { subject, submits } = setup({ hasStaged: false });
      typeInto(subject, 'x');
      ctrlEnter(subject);
      expect(submits).toEqual([]);
    }
    {
      const { subject, submits } = setup({ busy: true });
      typeInto(subject, 'x');
      ctrlEnter(subject);
      expect(submits).toEqual([]);
    }
  });

  it('无已暂存但勾选 Amend 时 Ctrl+Enter 可以提交', () => {
    const { subject, amend, submits } = setup({ hasStaged: false });
    typeInto(subject, 'x');
    amend.click();
    ctrlEnter(subject);
    expect(submits).toEqual([false]);
  });

  it('输入 Subject / Description / Amend 时上报完整表单值', () => {
    const { subject, body, amend, changes } = setup();
    typeInto(subject, 'feat: x');
    typeInto(body, '第一行\n第二行');
    amend.click();
    expect(changes).toEqual([
      { subject: 'feat: x', body: '', amend: false },
      { subject: 'feat: x', body: '第一行\n第二行', amend: false },
      { subject: 'feat: x', body: '第一行\n第二行', amend: true },
    ]);
  });

  it('Description 超过 3 行时增高，最多 8 行', () => {
    const { body } = setup();
    typeInto(body, '1\n2\n3\n4');
    expect(body.rows).toBe(4);
    typeInto(body, Array.from({ length: 12 }, (_, i) => String(i)).join('\n'));
    expect(body.rows).toBe(8);
    expect(body.style.overflowY).toBe('auto');
    typeInto(body, '1\n2');
    expect(body.rows).toBe(3);
    expect(body.style.overflowY).toBe('');
  });

  it('getValues 返回当前值，update({ values }) 可清空表单（提交成功后使用）', () => {
    const { form, subject, body, amend, changes } = setup();
    typeInto(subject, '标题');
    typeInto(body, '正文');
    amend.click();
    expect(form.getValues()).toEqual({ subject: '标题', body: '正文', amend: true });

    const before = changes.length;
    form.update({ values: { subject: '', body: '', amend: false } });
    expect(subject.value).toBe('');
    expect(body.value).toBe('');
    expect(amend.checked).toBe(false);
    expect(form.getValues()).toEqual({ subject: '', body: '', amend: false });
    // 外部同步不应回环触发 onChange
    expect(changes.length).toBe(before);
  });

  it('update({ values }) 在 canAmend=false 时不接受 amend=true，并通知父级修正状态', () => {
    const { form, amend, changes } = setup({ canAmend: false });
    form.update({ values: { subject: 's', body: '', amend: true } });
    expect(amend.checked).toBe(false);
    expect(form.getValues()).toEqual({ subject: 's', body: '', amend: false });
    expect(changes.at(-1)?.amend).toBe(false);
  });


  it('窄宽「更多选项」按钮具备 aria-expanded / aria-controls 并折叠 Description 与 Amend', () => {
    const { container, body, amend } = setup();
    const more = container.querySelector('[data-action="more"]') as HTMLButtonElement;
    const advanced = container.querySelector('[data-role="advanced"]') as HTMLElement;
    expect(more).toBeTruthy();
    expect(advanced).toBeTruthy();
    expect(more.getAttribute('aria-controls')).toBe(advanced.id);
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.textContent).toBe('More options');
    expect(advanced.contains(body)).toBe(true);
    expect(advanced.contains(amend)).toBe(true);
    expect(container.querySelector('.gm-commit-form')!.classList.contains('gm-commit-form--expanded')).toBe(false);

    more.click();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(more.textContent).toBe('Fewer options');
    expect(container.querySelector('.gm-commit-form')!.classList.contains('gm-commit-form--expanded')).toBe(true);

    more.click();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.textContent).toBe('More options');
    expect(container.querySelector('.gm-commit-form')!.classList.contains('gm-commit-form--expanded')).toBe(false);
  });

  it('窄宽环境下 Description 默认 2 行、最多 6 行，dispose 时解绑媒体查询监听', () => {
    const listeners: Array<() => void> = [];
    const mql = {
      matches: true,
      media: '(max-width: 480px)',
      addEventListener: (_type: string, cb: () => void) => { listeners.push(cb); },
      removeEventListener: (_type: string, cb: () => void) => {
        const idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    };
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => mql,
    });
    try {
      const { body, form } = setup();
      expect(body.rows).toBe(2);
      typeInto(body, '1\n2\n3\n4\n5\n6\n7\n8');
      expect(body.rows).toBe(6);
      expect(body.style.overflowY).toBe('auto');
      typeInto(body, '1');
      expect(body.rows).toBe(2);
      expect(body.style.overflowY).toBe('');
      expect(listeners.length).toBe(1);
      form.dispose();
      expect(listeners.length).toBe(0);
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('dispose 清空容器，之后的 update 不再渲染', () => {
    const { container, form } = setup();
    form.dispose();
    expect(container.children.length).toBe(0);
    expect(() => form.update({ busy: true })).not.toThrow();
    expect(container.children.length).toBe(0);
  });

  it('表单禁用时通过 title 与可见提示行说明原因，可提交时展示快捷键', () => {
    const { container, subject, commit, commitPush } = setup();
    const hint = container.querySelector('.gm-commit-hint') as HTMLElement;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe('Commit message cannot be empty');
    expect(commit.title).toBe('Commit message cannot be empty');
    expect(commitPush.title).toBe('Commit message cannot be empty');

    typeInto(subject, '标题');
    expect(hint.hidden).toBe(true);
    expect(commit.title).toBe('Ctrl/Cmd+Enter to commit');
  });

  it('canPush=false 时仅禁用提交并推送并展示原因，普通提交仍可用', () => {
    const { container, subject, commit, commitPush, submits } = setup({
      canPush: false,
      pushDisabledReason: 'No remote repository configured',
    });
    typeInto(subject, '标题');
    const hint = container.querySelector('.gm-commit-hint') as HTMLElement;
    expect(commit.disabled).toBe(false);
    expect(commitPush.disabled).toBe(true);
    expect(commitPush.title).toBe('No remote repository configured');
    expect(hint.textContent).toBe('No remote repository configured');
    commitPush.click();
    expect(submits).toEqual([]);
  });

});
