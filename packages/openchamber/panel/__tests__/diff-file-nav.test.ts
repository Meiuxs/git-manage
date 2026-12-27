/**
 * 文件级导航控件测试：← 1/2 files → 计数、上/下一个文件回调、禁用/隐藏态与文案占位符。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createDiffFileNav } from '../components/diff-file-nav';
import { setLocale, t } from '../i18n';

describe('diff-file-nav 文件级步进器', () => {
  beforeEach(() => {
    setLocale('en');
    document.body.innerHTML = '';
  });

  it('渲染 ← 1/2 files →，点击左右箭头触发上/下一个文件回调', () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const nav = createDiffFileNav({ onPrev, onNext });
    document.body.appendChild(nav.element);
    nav.update(0, 2);

    const prev = nav.element.querySelector<HTMLButtonElement>('[data-action="prev-file"]')!;
    const next = nav.element.querySelector<HTMLButtonElement>('[data-action="next-file"]')!;
    const count = () => nav.element.querySelector('[data-role="file-count"]')?.textContent;
    expect(nav.element.hidden).toBe(false);
    expect(nav.element.getAttribute('role')).toBe('group');
    expect(nav.element.getAttribute('aria-label')).toBe('File navigation');
    expect(prev.textContent).toBe('');
    expect(next.textContent).toBe('');
    expect(prev.querySelector('svg')).toBeTruthy();
    expect(next.querySelector('svg')).toBeTruthy();
    expect(prev.title).toBe('Previous file');
    expect(next.title).toBe('Next file');
    expect(prev.classList.contains('gm-file-diff-wrap')).toBe(true);
    expect(next.classList.contains('gm-file-diff-wrap')).toBe(true);
    expect(count()).toBe('1/2 files');
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);

    prev.click();
    next.click();
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);

    nav.update(1, 2);
    expect(count()).toBe('2/2 files');
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);
  });

  it('只有 1 个文件且已选中时禁用两个箭头暂不响应点击，过滤导致未选中时仍可跳转', () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const nav = createDiffFileNav({ onPrev, onNext });
    document.body.appendChild(nav.element);
    nav.update(0, 1);
    const prev = nav.element.querySelector<HTMLButtonElement>('[data-action="prev-file"]')!;
    const next = nav.element.querySelector<HTMLButtonElement>('[data-action="next-file"]')!;
    const count = () => nav.element.querySelector('[data-role="file-count"]')?.textContent;
    expect(nav.element.hidden).toBe(false);
    expect(count()).toBe('1/1 files');
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    prev.click();
    next.click();
    expect(onPrev).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();

    // 选中的文件不在可见列表内（大窗口过滤后）：允许跳到唯一可见文件
    nav.update(-1, 1);
    expect(count()).toBe('–/1 files');
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);
    next.click();
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('没有文件时隐藏并禁用，位置越界按未选中展示', () => {
    const nav = createDiffFileNav({ onPrev: vi.fn(), onNext: vi.fn() });
    document.body.appendChild(nav.element);
    nav.update(-1, 0);
    const prev = nav.element.querySelector<HTMLButtonElement>('[data-action="prev-file"]')!;
    const next = nav.element.querySelector<HTMLButtonElement>('[data-action="next-file"]')!;
    const count = () => nav.element.querySelector('[data-role="file-count"]')?.textContent;
    expect(nav.element.hidden).toBe(true);
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    expect(count()).toBe('–/0 files');

    nav.update(5, 2);
    expect(nav.element.hidden).toBe(false);
    expect(count()).toBe('–/2 files');
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);
  });

  it('计数文案在多种语言下正确替换占位符', () => {
    setLocale('zh-CN');
    expect(t('file.fileNavigation')).toBe('文件导航');
    expect(t('file.filePosition', { current: 1, total: 2 })).toBe('1/2 个文件');
    setLocale('ja');
    expect(t('file.filePosition', { current: 1, total: 2 })).toBe('1/2 ファイル');
    setLocale('de');
    expect(t('file.filePosition', { current: 1, total: 2 })).toBe('1/2 Dateien');
    setLocale('tr');
    expect(t('file.filePosition', { current: 1, total: 2 })).toBe('1/2 dosya');
    setLocale('en');
  });
});
