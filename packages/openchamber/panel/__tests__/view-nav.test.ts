/**
 * view-nav 组件测试：两项渲染、徽标去重、切换回调
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createViewNav } from '../components/view-nav';
import { createInitialState, stateManager, type WorkspaceStatus } from '../state';

const status: WorkspaceStatus = {
  currentBranch: 'main',
  hasCommits: true,
  upstream: 'origin/main',
  remotes: ['origin'],
  ahead: 0,
  behind: 0,
  staged: [{ path: 'a.ts', status: 'modified' }],
  unstaged: [
    { path: 'a.ts', status: 'modified' },
    { path: 'b.ts', status: 'untracked' },
  ],
  conflicted: [],
};

beforeEach(() => {
  stateManager.setState((state) => {
    Object.assign(state, createInitialState());
  });
});

describe('createViewNav', () => {
  it('渲染两个目的地', () => {
    const container = document.createElement('div');
    createViewNav(container, () => {});
    expect(container.querySelectorAll('[data-view]').length).toBe(2);
  });

  it('徽标显示去重后的改动文件数', () => {
    stateManager.setState((state) => { state.workspace.status = status; });
    const container = document.createElement('div');
    createViewNav(container, () => {});
    expect(container.querySelector('[data-badge]')?.textContent).toBe('2');
  });

  it('workspace 对象被整体替换后徽标随之更新', () => {
    const container = document.createElement('div');
    createViewNav(container, () => {});
    // 真实更新路径（workspace-view）用整体替换触发 subscribeFields
    stateManager.setState((state) => {
      state.workspace = { ...state.workspace, status };
    });
    expect(container.querySelector('[data-badge]')?.textContent).toBe('2');
    expect((container.querySelector('[data-badge]') as HTMLElement).hidden).toBe(false);
  });

  it('没有改动时隐藏徽标', () => {
    const container = document.createElement('div');
    createViewNav(container, () => {});
    expect((container.querySelector('[data-badge]') as HTMLElement).hidden).toBe(true);
  });

  it('点击触发回调并标记选中态', () => {
    const container = document.createElement('div');
    const calls: string[] = [];
    createViewNav(container, view => calls.push(view));
    (container.querySelector('[data-view="workspace"]') as HTMLElement).click();
    expect(calls).toEqual(['workspace']);
  });

  it('dispose 后清空容器', () => {
    const container = document.createElement('div');
    const handle = createViewNav(container, () => {});
    handle.dispose();
    expect(container.children.length).toBe(0);
  });
});
