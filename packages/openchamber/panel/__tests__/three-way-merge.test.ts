/**
 * 三方合并编辑器测试
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../host', () => ({
  host: { toast: vi.fn().mockResolvedValue(undefined) },
}));

import {
  parseMergeConflicts,
  buildMergeResult,
  countMergeConflicts,
  showThreeWayMergeDialog,
} from '../components/three-way-merge';
import { host } from '../host';
import { setLocale } from '../i18n';

const CONFLICT = [
  'line1',
  '<<<<<<< HEAD',
  'ours-a',
  'ours-b',
  '=======',
  'theirs-a',
  '>>>>>>> feature',
  'line2',
  '<<<<<<< HEAD',
  'ours2',
  '||||||| base',
  'base2',
  '=======',
  'theirs2',
  '>>>>>>> feature',
].join('\n');

describe('three-way-merge utils', () => {
  it('解析冲突块并保留 base/ours/theirs 内容', () => {
    const segments = parseMergeConflicts(CONFLICT);
    expect(countMergeConflicts(segments)).toBe(2);
    expect(segments[0]).toEqual({ kind: 'context', text: 'line1' });
    expect(segments[1]).toMatchObject({ kind: 'conflict', ours: 'ours-a\nours-b', theirs: 'theirs-a', base: '' });
    expect(segments[3]).toMatchObject({ kind: 'conflict', ours: 'ours2', theirs: 'theirs2', base: 'base2' });
  });

  it('按逐块选择生成结果（ours / theirs / both）', () => {
    const segments = parseMergeConflicts(CONFLICT);
    expect(buildMergeResult(segments, ['ours', 'theirs'])).toBe('line1\nours-a\nours-b\nline2\ntheirs2');
    expect(buildMergeResult(segments, ['theirs', 'both'])).toBe('line1\ntheirs-a\nline2\nours2\ntheirs2');
  });
});

describe('showThreeWayMergeDialog', () => {
  beforeEach(() => {
    setLocale('zh-CN');
    document.body.innerHTML = '';
    vi.mocked(host.toast).mockReset();
    vi.mocked(host.toast).mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('逐块选择后实时预览并写回冲突解决结果', async () => {
    const service = {
      getConflictSides: vi.fn().mockResolvedValue({
        path: 'a.txt',
        base: 'base\ntext',
        ours: 'ours-a\nours-b',
        theirs: 'theirs-a',
        working: CONFLICT,
        binary: false,
      }),
      applyConflictResolution: vi.fn().mockResolvedValue({ success: true, status: {} }),
    };
    const onResolved = vi.fn();
    showThreeWayMergeDialog({
      service: service as never,
      directory: '/repo',
      path: 'a.txt',
      onResolved,
    });
    await vi.waitFor(() => expect(document.querySelectorAll('.gm-merge-block').length).toBe(2));
    const apply = document.querySelector('[data-role="merge-apply"]') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    const blocks = Array.from(document.querySelectorAll<HTMLElement>('.gm-merge-block'));
    (blocks[0]!.querySelector('[data-merge-choice="both"]') as HTMLButtonElement).click();
    (blocks[1]!.querySelector('[data-merge-choice="theirs"]') as HTMLButtonElement).click();
    expect(apply.disabled).toBe(false);
    const preview = document.querySelector('[data-role="merge-preview"]') as HTMLElement;
    expect(preview.textContent).toBe('line1\nours-a\nours-b\ntheirs-a\nline2\ntheirs2');

    apply.click();
    await vi.waitFor(() => {
      expect(service.applyConflictResolution).toHaveBeenCalledWith(
        '/repo',
        'a.txt',
        'line1\nours-a\nours-b\ntheirs-a\nline2\ntheirs2',
      );
      expect(onResolved).toHaveBeenCalled();
    });
    expect(document.querySelector('.gm-merge-editor')).toBeNull();
  });

  it('无冲突标记时可直接应用当前内容', async () => {
    const service = {
      getConflictSides: vi.fn().mockResolvedValue({
        path: 'a.txt', base: null, ours: 'x', theirs: 'y', working: 'plain content', binary: false,
      }),
      applyConflictResolution: vi.fn().mockResolvedValue({ success: true, status: {} }),
    };
    showThreeWayMergeDialog({ service: service as never, directory: '/repo', path: 'a.txt' });
    await vi.waitFor(() => expect((document.querySelector('[data-role="merge-apply"]') as HTMLButtonElement).disabled).toBe(false));
    expect(document.querySelector('[data-role="merge-preview"]')?.textContent).toBe('plain content');
    (document.querySelector('[data-role="merge-apply"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(service.applyConflictResolution).toHaveBeenCalledWith('/repo', 'a.txt', 'plain content');
    });
  });
});
