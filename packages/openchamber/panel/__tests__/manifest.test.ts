import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')) as {
  openchamber: {
    apiVersion: number;
    engines: { openchamber: string };
    contributes: {
      panel: { id: string; name: string; icon: string; entry?: string };
      page?: { entry: string; title?: string };
      service?: { entry: string };
      capabilities?: string[];
    };
  };
};

describe('扩展清单：侧栏面板与全屏页面并存', () => {
  it('同一份 HTML 同时注册侧栏面板与全屏页面', () => {
    const { panel, page } = pkg.openchamber.contributes;
    // panel.entry 让上下文栏显示 Git Manager 图标并打开侧栏面板
    expect(panel.entry).toBe('dist/panel/index.html');
    // 全屏页面仍从 Extension pages 菜单打开，使用同一份构建产物
    expect(page?.entry).toBe('dist/panel/index.html');
    // 页面标题显示在左侧栏的页面分区
    expect(page?.title).toBe('Git Manager');
    // 身份信息保留在 panel 内（2.14 仍读取 panel.id/name/icon）
    expect(panel.id).toBe('git-manager');
    expect(panel.icon).toBe('git-branch');
  });

  it('页面入口是构建产物里的 HTML，脚本已构建', () => {
    const pageEntry = pkg.openchamber.contributes.page?.entry;
    expect(pageEntry).toBeTruthy();
    const htmlPath = path.join(PKG_ROOT, pageEntry!);
    expect(existsSync(htmlPath)).toBe(true);

    const html = readFileSync(htmlPath, 'utf8');
    expect(html).toContain('<script src="main.js"></script>');
    expect(existsSync(path.join(path.dirname(htmlPath), 'main.js'))).toBe(true);
    // 主题样式表随包分发（旧版 zip 缺失它，导致面板不跟随宿主主题）
    expect(html).toContain('href="styles.css"');
    expect(existsSync(path.join(path.dirname(htmlPath), 'styles.css'))).toBe(true);
  });

  it('服务入口仍由清单声明并已构建', () => {
    const serviceEntry = pkg.openchamber.contributes.service?.entry;
    expect(serviceEntry).toBe('dist/service/main.js');
    expect(existsSync(path.join(PKG_ROOT, serviceEntry!))).toBe(true);
  });

  it('声明 files 能力：变更文件右键「编辑源文件」需要读写当前项目文件', () => {
    expect(pkg.openchamber.contributes.capabilities ?? []).toContain('files');
  });

  it('声明 sessions 能力：项目切换需要读取宿主工作区项目列表', () => {
    expect(pkg.openchamber.contributes.capabilities ?? []).toContain('sessions');
  });

  it('engines 覆盖 panel + page 并存的起始版本 2.7.1', () => {
    const minimum = pkg.openchamber.engines.openchamber.replace(/^>=\s*/, '');
    const [major, minor, patch] = minimum.split('.').map(Number);
    const atLeast = major > 2
      || (major === 2 && minor > 7)
      || (major === 2 && minor === 7 && patch >= 1);
    expect(atLeast).toBe(true);
  });
});
