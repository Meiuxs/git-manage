/**
 * 文件路径展示 helper 单元测试
 * 覆盖拆分边界、文件名优先/目录弱化后置、后缀与树状模式差异。
 */
import { describe, it, expect } from 'vitest';
import {
  createFilePathElement,
  fillFilePathElement,
  splitFilePath,
} from '../components/file-path';

describe('splitFilePath', () => {
  it('拆出文件名与目录路径', () => {
    expect(splitFilePath('src/components/panel/app.ts')).toEqual({
      fileName: 'app.ts',
      dirPath: 'src/components/panel',
    });
  });

  it('根目录文件没有目录路径', () => {
    expect(splitFilePath('README.md')).toEqual({ fileName: 'README.md', dirPath: '' });
  });

  it('处理深层目录、末尾斜杠与反斜杠分隔', () => {
    expect(splitFilePath('a/b/c/d/file.tsx')).toEqual({
      fileName: 'file.tsx',
      dirPath: 'a/b/c/d',
    });
    expect(splitFilePath('dir/file.ts/')).toEqual({ fileName: 'file.ts', dirPath: 'dir' });
    expect(splitFilePath('src\\lib\\util.ts')).toEqual({
      fileName: 'util.ts',
      dirPath: 'src\\lib',
    });
  });
});

describe('createFilePathElement', () => {
  it('文件名在前、目录弱化后置，支持后缀附着在文件名上', () => {
    const el = createFilePathElement('src/lib/util.ts', { suffix: ' · 已暂存' });
    expect(el.className).toBe('gm-file-diff-path');
    expect(el.children).toHaveLength(2);
    expect(el.children[0]?.className).toBe('gm-file-path-name');
    expect(el.children[0]?.textContent).toBe('util.ts · 已暂存');
    expect(el.children[1]?.className).toBe('gm-file-path-dir');
    expect(el.children[1]?.textContent).toBe('src/lib');
  });

  it('树状模式（showDir: false）只渲染文件名', () => {
    const el = createFilePathElement('src/lib/util.ts', { showDir: false });
    expect(el.children).toHaveLength(1);
    expect(el.querySelector('.gm-file-path-name')?.textContent).toBe('util.ts');
    expect(el.querySelector('.gm-file-path-dir')).toBeNull();
  });

  it('根目录文件不渲染空目录段', () => {
    const el = createFilePathElement('a.ts');
    expect(el.children).toHaveLength(1);
    expect(el.querySelector('.gm-file-path-dir')).toBeNull();
  });

  it('raw 模式保留重命名等组合标签原文，不拆目录', () => {
    const el = createFilePathElement('old.ts → new.ts', { raw: true });
    expect(el.children).toHaveLength(1);
    expect(el.textContent).toBe('old.ts → new.ts');
    expect(el.querySelector('.gm-file-path-dir')).toBeNull();
  });

  it('按文本写入，不把路径里的尖括号解析为 HTML', () => {
    const el = createFilePathElement('weird/<img src=x>.ts');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('.gm-file-path-name')?.textContent).toBe('<img src=x>.ts');
    expect(el.querySelector('.gm-file-path-dir')?.textContent).toBe('weird');
  });
});

describe('fillFilePathElement', () => {
  it('清空旧内容并重建，支持自定义外层 class', () => {
    const host = document.createElement('span');
    host.className = 'gm-compare-file-path';
    host.textContent = 'stale';
    fillFilePathElement(host, 'packages/ui/src/index.ts');
    expect(host.textContent).not.toContain('stale');
    expect(host.querySelector('.gm-file-path-name')?.textContent).toBe('index.ts');
    expect(host.querySelector('.gm-file-path-dir')?.textContent).toBe('packages/ui/src');
  });
});
