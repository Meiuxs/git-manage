/**
 * 左侧视图导航：「本地更改 / 所有提交」
 *
 * 两个入口是互斥的目的地：本地更改进入工作区，所有提交回到历史视图。
 * 徽标显示去重后的改动文件数（同一文件既有暂存又有未暂存改动时只算 1）。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { getState, subscribeFields } from '../state';
import { t } from '../i18n';

export interface ViewNavHandle {
  dispose: () => void;
}

/**
 * 创建视图导航
 * @param container 挂载容器
 * @param onSelect 选中某个视图时的回调
 * @returns 句柄
 */
export function createViewNav(
  container: HTMLElement,
  onSelect: (view: 'history' | 'workspace') => void,
): ViewNavHandle {
  let disposed = false;

  const changedFileCount = (): number => {
    const status = getState().workspace.status;
    if (!status) return 0;
    return new Set([...status.staged, ...status.unstaged].map(entry => entry.path)).size;
  };

  let renderedView: 'history' | 'workspace' | null = null;
  let renderedCount = -1;

  const render = (): void => {
    if (disposed) return;
    const state = getState();
    const count = changedFileCount();
    // 仅影响按钮展示的值变化时才重建 DOM，避免状态轮询导致按钮失焦
    if (state.view === renderedView && count === renderedCount) return;
    renderedView = state.view;
    renderedCount = count;
    container.innerHTML = '';

    const nav = html`
      <div class="gm-view-nav" role="tablist">
        <button type="button" class="gm-view-nav-item${state.view === 'workspace' ? ' gm-view-nav-active' : ''}"
          role="tab" aria-selected="${state.view === 'workspace' ? 'true' : 'false'}" data-view="workspace">
          <span class="gm-view-nav-icon" aria-hidden="true">${getIcon('changes')}</span>
          <span class="gm-view-nav-label">${t('workspace.localChanges')}</span>
          <span class="gm-view-nav-badge" data-badge>${count}</span>
        </button>
        <button type="button" class="gm-view-nav-item${state.view === 'history' ? ' gm-view-nav-active' : ''}"
          role="tab" aria-selected="${state.view === 'history' ? 'true' : 'false'}" data-view="history">
          <span class="gm-view-nav-icon" aria-hidden="true">${getIcon('history')}</span>
          <span class="gm-view-nav-label">${t('workspace.allCommits')}</span>
        </button>
      </div>
    `;

    const badge = nav.querySelector<HTMLElement>('[data-badge]');
    if (badge && count === 0) badge.hidden = true;

    nav.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>('[data-view]');
      const view = button?.getAttribute('data-view');
      if (view === 'history' || view === 'workspace') onSelect(view);
    });

    container.appendChild(nav);
  };

  const unsubscribe = subscribeFields(['view', 'workspace'], () => render());
  render();

  return {
    dispose: () => {
      disposed = true;
      unsubscribe();
      container.innerHTML = '';
    },
  };
}
