/**
 * 提交详情组件
 *
 * 右侧检查器「提交详情」页签的内容：元信息（哈希 / 作者 / 日期）与提交信息。
 * 页签本身已经给出标题，面板内不再重复渲染「提交详情」字样。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t, getLang } from '../i18n';
import { getState, subscribeFields, CommitInfo } from '../state';
import { ServiceClient } from '../service';
import { host } from '../host';

/** 复制文本并给出 1.2s 的按钮反馈；宿主剪贴板不可用时退回浏览器剪贴板 */
async function copyText(text: string, button: HTMLElement): Promise<void> {
  try {
    await host.writeClipboard(text);
  } catch {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
  }
  const original = button.textContent;
  button.textContent = t('detail.copied');
  setTimeout(() => {
    button.textContent = original;
  }, 1200);
}

export function createCommitDetailPanel(
  container: HTMLElement,
  // service/directory 为组件构造契约参数，当前实现体未消费（订阅 state 渲染），保留下划线前缀占位
  _service: ServiceClient,
  _directory: string
): { dispose: () => void } {
  let disposed = false;
  let unsubscribe: (() => void) | null = null;

  const render = () => {
    if (disposed) return;
    container.innerHTML = '';

    const state = getState();

    // 内容
    const content = html`
      <div class="gm-detail-content"></div>
    `;

    if (!state.commitDetail) {
      content.innerHTML = `
        <div class="gm-detail-empty">
          <span class="gm-detail-empty-icon" aria-hidden="true">${getIcon('history').value}</span>
          <span class="gm-detail-empty-title">${t('commit.noSelection')}</span>
          <span class="gm-detail-empty-hint">${t('commit.noSelectionHint')}</span>
        </div>`;
    } else {
      renderCommitDetail(content, state.commitDetail);
    }

    container.appendChild(content);

    // 订阅 commitDetail，变化时局部重建内容区
    if (unsubscribe) unsubscribe();
    unsubscribe = subscribeFields(['commitDetail'], () => {
      if (disposed) return;
      render();
    });
  };

  const renderCommitDetail = (content: HTMLElement, commit: CommitInfo) => {
    content.innerHTML = '';

    const fields = [
      { label: t('detail.hash'), value: commit.hash, mono: true },
      { label: t('detail.author'), value: `${commit.authorName} <${commit.authorEmail}>` },
      { label: t('detail.date'), value: new Date(commit.date).toLocaleString(getLang()) },
    ];

    const hashField = html`
      <div class="gm-detail-field">
        <div class="gm-detail-label">${fields[0].label}</div>
        <div class="gm-detail-value gm-detail-value-mono">
          <span class="gm-detail-hash" title="${commit.hash}">${fields[0].value}</span>
          <button type="button" class="gm-detail-copy" data-copy="hash"
            title="${t('detail.copy')}">${t('detail.copy')}</button>
        </div>
      </div>
    `;
    hashField.querySelector('[data-copy="hash"]')?.addEventListener('click', (event) => {
      void copyText(commit.hash, event.currentTarget as HTMLElement);
    });
    content.appendChild(hashField);

    // 作者：首字母头像 + 姓名 / 邮箱分色显示，邮箱沿用等宽体
    const avatarInitial = commit.authorName.trim().charAt(0).toUpperCase() || '?';
    const authorField = html`
      <div class="gm-detail-field">
        <div class="gm-detail-label">${fields[1].label}</div>
        <div class="gm-detail-value gm-detail-author">
          <span class="gm-detail-avatar" aria-hidden="true">${avatarInitial}</span>
          <span class="gm-detail-author-text">${commit.authorName}</span><span class="gm-detail-author-email"> &lt;${commit.authorEmail}&gt;</span>
        </div>
      </div>
    `;
    content.appendChild(authorField);

    const dateField = html`
      <div class="gm-detail-field">
        <div class="gm-detail-label">${fields[2].label}</div>
        <div class="gm-detail-value">${fields[2].value}</div>
      </div>
    `;
    content.appendChild(dateField);

    // 提交信息：主体内容，独立成块
    const messageBlock = html`
      <div class="gm-detail-message-block">
        <div class="gm-detail-message-head">
          <button type="button" class="gm-detail-copy" data-copy="message"
            title="${t('detail.copy')}">${t('detail.copy')}</button>
        </div>
        <div class="gm-detail-message">${commit.message}</div>
      </div>
    `;
    messageBlock.querySelector('[data-copy="message"]')?.addEventListener('click', (event) => {
      void copyText(commit.message, event.currentTarget as HTMLElement);
    });
    content.appendChild(messageBlock);
  };

  const dispose = () => {
    disposed = true;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
  render();
  return { dispose };
}
