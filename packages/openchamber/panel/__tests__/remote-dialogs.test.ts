/**
 * 推送 / 获取远程选项对话框测试
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../host', () => ({
  host: { toast: vi.fn().mockResolvedValue(undefined) },
}));

import { showPushDialog, showFetchDialog } from '../components/remote-dialogs';
import { host } from '../host';
import { setLocale } from '../i18n';

function flush(rounds = 6): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  });
}

function clickCheckbox(role: string): void {
  const el = document.querySelector(`[data-role="${role}"] .oc-sdk-check`) as HTMLElement;
  expect(el).toBeTruthy();
  el.click();
}

describe('remote-dialogs', () => {
  beforeEach(() => {
    setLocale('zh-CN');
    document.body.innerHTML = '';
    vi.mocked(host.toast).mockReset();
    vi.mocked(host.toast).mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('推送对话框按选项调用 push（标签 / dry-run / force-with-lease 确认）', async () => {
    const service = { push: vi.fn().mockResolvedValue(undefined) };
    const onDone = vi.fn();
    showPushDialog({
      service: service as never,
      directory: '/repo',
      remotes: ['origin'],
      currentBranch: 'main',
      onDone,
    });
    expect(document.querySelector('.gm-dialog-overlay')).toBeTruthy();
    const input = document.querySelector('[data-role="push-local"] input') as HTMLInputElement;
    expect(input.value).toBe('main');

    clickCheckbox('push-tags');
    clickCheckbox('push-dry');
    clickCheckbox('push-force');
    expect((document.querySelector('[data-role="push-force-note"]') as HTMLElement).hidden).toBe(false);

    (document.querySelector('[data-role="push-ok"] .oc-sdk-btn') as HTMLElement).click();
    await flush();
    // 强推前二次确认
    expect(service.push).not.toHaveBeenCalled();
    (document.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.push).toHaveBeenCalledWith('/repo', {
        remote: 'origin',
        localBranch: 'main',
        branch: 'main',
        tags: true,
        dryRun: true,
        forceWithLease: true,
      });
    });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(document.querySelector('[data-role="push-ok"]')).toBeNull();
  });

  it('推送失败时保留对话框并展示错误', async () => {
    const service = { push: vi.fn().mockRejectedValue(new Error('rejected: non-fast-forward')) };
    showPushDialog({
      service: service as never,
      directory: '/repo',
      remotes: ['origin'],
      currentBranch: 'main',
    });
    (document.querySelector('[data-role="push-ok"] .oc-sdk-btn') as HTMLElement).click();
    await vi.waitFor(() => {
      const error = document.querySelector('[data-role="push-error"]') as HTMLElement;
      expect(error.hidden).toBe(false);
      expect(error.textContent).toContain('推送被拒绝');
    });
    expect(document.querySelector('[data-role="push-ok"] .oc-sdk-btn')).toBeTruthy();
  });

  it('获取对话框支持全部远程 / prune / tags / dry-run', async () => {
    const service = { fetch: vi.fn().mockResolvedValue(undefined) };
    const onDone = vi.fn();
    showFetchDialog({
      service: service as never,
      directory: '/repo',
      remotes: ['origin'],
      currentBranch: 'main',
      onDone,
    });
    clickCheckbox('fetch-all');
    clickCheckbox('fetch-tags');
    clickCheckbox('fetch-dry');
    (document.querySelector('[data-role="fetch-ok"] .oc-sdk-btn') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.fetch).toHaveBeenCalledWith('/repo', { all: true, prune: true, tags: true, dryRun: true });
    });
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('按远程/分支获取时传 remote 与可选 branch，并允许关闭 prune', async () => {
    const service = { fetch: vi.fn().mockResolvedValue(undefined) };
    showFetchDialog({
      service: service as never,
      directory: '/repo',
      remotes: ['origin'],
      currentBranch: 'main',
    });
    const input = document.querySelector('[data-role="fetch-branch"] input') as HTMLInputElement;
    input.value = 'dev';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    clickCheckbox('fetch-prune');
    (document.querySelector('[data-role="fetch-ok"] .oc-sdk-btn') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.fetch).toHaveBeenCalledWith('/repo', { remote: 'origin', branch: 'dev', prune: false });
    });
  });
});
