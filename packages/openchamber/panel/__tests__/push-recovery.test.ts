/**
 * 推送失败恢复动作测试
 * 覆盖：失败归类（被拒 / 无 upstream / 其它）、动作通知卡片、拉取/变基/强推/设置 upstream 调用。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createInitialState, setState } from '../state';
import { setLocale, t } from '../i18n';
import { classifyPushFailure, handlePushFailureRecovery } from '../components/push-recovery';

vi.mock('../host', () => ({
  host: { toast: vi.fn().mockResolvedValue(undefined) },
}));

import { host } from '../host';

const DIRECTORY = '/repo';

function setupState(upstream: string | null = 'origin/main') {
  setState(s => Object.assign(s, createInitialState()));
  setState(s => {
    s.branches = [{ name: 'main', isCurrent: true, isRemote: false }];
    s.workspace.status = {
      currentBranch: 'main',
      hasCommits: true,
      upstream,
      remotes: ['origin'],
      ahead: 1,
      behind: 0,
      staged: [],
      unstaged: [],
      conflicted: [],
    };
  });
}

function createService() {
  return {
    pull: vi.fn().mockResolvedValue(undefined),
    push: vi.fn().mockResolvedValue(undefined),
    updateBranches: vi.fn().mockResolvedValue({ results: [{ branch: 'main', status: 'success' }] }),
    forcePush: vi.fn().mockResolvedValue(undefined),
  };
}

function findButton(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('#git-push-recovery-notify button'))
    .find(btn => btn.textContent === label);
}

describe('push-recovery', () => {
  beforeEach(() => {
    setLocale('zh-CN');
    document.body.innerHTML = '';
    vi.mocked(host.toast).mockReset();
    vi.mocked(host.toast).mockResolvedValue(undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('归类被拒 / 无 upstream / 其它错误', () => {
    expect(classifyPushFailure('! [rejected] main -> main (non-fast-forward)')).toBe('rejected');
    expect(classifyPushFailure('error: failed to push some refs')).toBe('rejected');
    expect(classifyPushFailure('fatal: The current branch main has no upstream branch')).toBe('no-upstream');
    expect(classifyPushFailure('fatal: authentication failed')).toBeNull();
  });

  it('非可恢复错误返回 false 且不显示通知', () => {
    setupState();
    const service = createService();
    const handled = handlePushFailureRecovery({
      service: service as never,
      directory: DIRECTORY,
      rawError: 'Permission denied',
      onDone: vi.fn(),
    });
    expect(handled).toBe(false);
    expect(document.getElementById('git-push-recovery-notify')).toBeNull();
  });

  it('被拒推送展示拉取 / 变基拉取 / 强制推送动作，并调用对应服务', async () => {
    setupState();
    const service = createService();
    const onDone = vi.fn();
    const handled = handlePushFailureRecovery({
      service: service as never,
      directory: DIRECTORY,
      rawError: '! [rejected] main -> main (fetch first)',
      onDone,
    });
    expect(handled).toBe(true);
    const card = document.getElementById('git-push-recovery-notify')!;
    expect(card.textContent).toContain(t('workspace.pushRejected'));
    expect(findButton(t('branch.pull'))).toBeTruthy();
    expect(findButton(t('workspace.pullRebase'))).toBeTruthy();
    expect(findButton(t('workspace.forcePush'))).toBeTruthy();

    findButton(t('branch.pull'))!.click();
    await vi.waitFor(() => {
      expect(service.pull).toHaveBeenCalledWith(DIRECTORY);
      expect(onDone).toHaveBeenCalled();
    });
  });

  it('拉取并变基失败时保留卡片并可重试', async () => {
    setupState();
    const service = createService();
    service.updateBranches.mockResolvedValueOnce({ results: [{ branch: 'main', status: 'failed', reason: '冲突' }] });
    handlePushFailureRecovery({
      service: service as never,
      directory: DIRECTORY,
      rawError: 'non-fast-forward',
      onDone: vi.fn(),
    });
    findButton(t('workspace.pullRebase'))!.click();
    await vi.waitFor(() => {
      expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });
    expect(document.getElementById('git-push-recovery-notify')).toBeTruthy();
  });

  it('强制推送前弹出二次确认，确认后调用 forcePush', async () => {
    setupState();
    const service = createService();
    const onDone = vi.fn();
    handlePushFailureRecovery({
      service: service as never,
      directory: DIRECTORY,
      rawError: 'rejected',
      onDone,
    });
    findButton(t('workspace.forcePush'))!.click();
    expect(document.querySelector('.gm-dialog-overlay')).toBeTruthy();
    const ok = document.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLElement;
    ok.click();
    await vi.waitFor(() => {
      expect(service.forcePush).toHaveBeenCalledWith(DIRECTORY);
      expect(onDone).toHaveBeenCalled();
    });
  });

  it('无 upstream 推送展示设置 upstream 动作并调用 setUpstream 推送', async () => {
    setupState(null);
    const service = createService();
    const onDone = vi.fn();
    const handled = handlePushFailureRecovery({
      service: service as never,
      directory: DIRECTORY,
      rawError: 'fatal: The current branch main has no upstream branch',
      onDone,
    });
    expect(handled).toBe(true);
    const card = document.getElementById('git-push-recovery-notify')!;
    expect(card.textContent).toContain(t('workspace.noUpstreamBody', { target: 'origin/main' }));
    findButton(t('workspace.pushSetUpstream'))!.click();
    await vi.waitFor(() => {
      expect(service.push).toHaveBeenCalledWith(DIRECTORY, { remote: 'origin', branch: 'main', setUpstream: true });
      expect(onDone).toHaveBeenCalled();
    });
  });
});
