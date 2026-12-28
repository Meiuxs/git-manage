/**
 * 交互式变基对话框测试
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../host', () => ({
  host: { toast: vi.fn().mockResolvedValue(undefined) },
}));

import { showInteractiveRebaseDialog } from '../components/interactive-rebase';
import { host } from '../host';
import { setLocale } from '../i18n';

const PLAN = [
  { hash: 'aaaaaaa1111111111111111111111111111111111', shortHash: 'aaaaaaa', parents: ['0000000'], subject: 'first', authorName: 'A', date: '2026-01-01' },
  { hash: 'bbbbbbb2222222222222222222222222222222222', shortHash: 'bbbbbbb', parents: ['aaaaaaa'], subject: 'second', authorName: 'A', date: '2026-01-02' },
  { hash: 'ccccccc3333333333333333333333333333333333', shortHash: 'ccccccc', parents: ['bbbbbbb'], subject: 'third', authorName: 'A', date: '2026-01-03' },
];

function flush(rounds = 6): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  });
}

describe('showInteractiveRebaseDialog', () => {
  beforeEach(() => {
    setLocale('zh-CN');
    document.body.innerHTML = '';
    vi.mocked(host.toast).mockReset();
    vi.mocked(host.toast).mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('加载提交计划、调整顺序/动作并提交执行', async () => {
    const service = {
      getRebasePlan: vi.fn().mockResolvedValue(PLAN),
      executeInteractiveRebase: vi.fn().mockResolvedValue(undefined),
    };
    const onDone = vi.fn();
    showInteractiveRebaseDialog({
      service: service as never,
      directory: '/repo',
      base: '0000000',
      onDone,
    });
    await vi.waitFor(() => expect(document.querySelectorAll('.gm-rebase-row').length).toBe(3));
    expect(service.getRebasePlan).toHaveBeenCalledWith('/repo', '0000000');

    // 把第三个提交上移到第二位
    const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.gm-rebase-row'));
    (rows()[2]!.querySelector('[data-role="rebase-up"]') as HTMLButtonElement).click();
    expect(rows().map(r => r.dataset.hash)).toEqual([
      PLAN[0]!.hash, PLAN[2]!.hash, PLAN[1]!.hash,
    ]);

    // 将第二个（现在为原 third）改为 reword 并填写新消息
    const second = rows()[1]!;
    const select = second.querySelector('[data-role="rebase-action"]') as HTMLSelectElement;
    select.value = 'reword';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const message = rows()[1]!.querySelector('[data-role="rebase-message"]') as HTMLTextAreaElement;
    expect(message).toBeTruthy();
    message.value = 'third reworded';
    message.dispatchEvent(new Event('input', { bubbles: true }));

    // 删除原第二个提交
    const third = rows()[2]!;
    const dropSelect = third.querySelector('[data-role="rebase-action"]') as HTMLSelectElement;
    dropSelect.value = 'drop';
    dropSelect.dispatchEvent(new Event('change', { bubbles: true }));

    (document.querySelector('[data-role="rebase-apply"]') as HTMLButtonElement).click();
    await flush();
    // 二次确认
    (document.querySelector('[data-confirm-ok] .oc-sdk-btn') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(service.executeInteractiveRebase).toHaveBeenCalledWith('/repo', '0000000', [
        { hash: PLAN[0]!.hash, action: 'pick' },
        { hash: PLAN[2]!.hash, action: 'reword', message: 'third reworded' },
        { hash: PLAN[1]!.hash, action: 'drop' },
      ]);
      expect(onDone).toHaveBeenCalled();
    });
    expect(document.querySelector('.gm-rebase-dialog')).toBeNull();
  });

  it('reword 空消息时阻止提交并提示', async () => {
    const service = {
      getRebasePlan: vi.fn().mockResolvedValue([PLAN[0]]),
      executeInteractiveRebase: vi.fn(),
    };
    showInteractiveRebaseDialog({ service: service as never, directory: '/repo', base: null });
    await vi.waitFor(() => expect(document.querySelectorAll('.gm-rebase-row').length).toBe(1));
    const select = document.querySelector('[data-role="rebase-action"]') as HTMLSelectElement;
    select.value = 'reword';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const message = document.querySelector('[data-role="rebase-message"]') as HTMLTextAreaElement;
    message.value = '   ';
    message.dispatchEvent(new Event('input', { bubbles: true }));
    (document.querySelector('[data-role="rebase-apply"]') as HTMLButtonElement).click();
    expect((document.querySelector('[data-role="rebase-error"]') as HTMLElement).hidden).toBe(false);
    expect(service.executeInteractiveRebase).not.toHaveBeenCalled();
  });
});
