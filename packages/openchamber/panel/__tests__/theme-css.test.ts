import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CSS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../styles.css');
const css = readFileSync(CSS_PATH, 'utf8');

// 宿主注入的主题变量与回退值集中在文件头部的 token 块；组件规则在其后
const RULES = css.slice(css.indexOf('/* 根容器默认应用主题背景/前景/字体 */'));

describe('面板样式：跟随 OpenChamber 主题', () => {
  it('字号使用 rem 变量，跟随宿主的界面字号', () => {
    expect(css).not.toMatch(/font-size:\s*\d+px/);
    expect(css).toContain('font-size: var(--gm-text-sm)');
    // 1rem = 宿主正文内容字号（默认 14px）；正文对齐宿主 UI 文字 13px，标签 12px
    expect(css).toContain('--gm-text-sm: 0.929rem');
    expect(css).toContain('--gm-text-base: 0.929rem');
    expect(css).toContain('--gm-text-label: 0.857rem');
    expect(css).toContain('--gm-text-lg: 1.143rem');
    // 组件规则不再直接写死 rem 字号，统一消费 --gm-text-* 语义变量
    expect(RULES.match(/font-size:\s*[\d.]+rem/g) ?? []).toEqual([]);
    // 刻度最小值为 12px（0.857rem），避免又回到 10px 级
    const tokens = Array.from(css.matchAll(/--gm-text-[a-z0-9]+:\s*([\d.]+)rem/g), m => Number(m[1]));
    expect(Math.min(...tokens)).toBeGreaterThanOrEqual(0.857);
  });

  it('颜色语义层映射宿主 --oc-* 变量', () => {
    expect(css).toContain('--gm-bg: var(--oc-bg');
    expect(css).toContain('--gm-fg: var(--oc-fg');
    expect(css).toContain('--gm-selection: var(--oc-selection');
    expect(css).toContain('--gm-radius: var(--oc-radius');
  });

  it('默认回退主题的元信息文字对比度达到 WCAG AA（4.5:1）', () => {
    const blockAt = (startMarker: string): string => {
      const start = css.indexOf(startMarker);
      return css.slice(start, css.indexOf('}', start));
    };
    const light = blockAt(':root {');
    const dark = blockAt(':root[data-oc-theme="dark"] {');
    const fallback = (block: string, name: string): [number, number, number] | null => {
      const match = block.match(new RegExp(`${name}: var\\(--oc-[a-z-]+, (#[0-9a-fA-F]{6})\\)`));
      if (!match) return null;
      const hex = match[1]!.slice(1);
      return [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16)) as [number, number, number];
    };
    const mix = (a: number[], b: number[], percent: number): number[] => (
      a.map((value, index) => Math.round(value * percent / 100 + b[index]! * (100 - percent) / 100))
    );
    const luminance = (color: number[]): number => {
      const channels = color.map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
    };
    const contrast = (a: number[], b: number[]): number => {
      const l1 = luminance(a);
      const l2 = luminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const subtlePercent = Number(css.match(/--gm-subtle: color-mix\(in srgb, var\(--gm-muted\) (\d+)%, var\(--gm-bg\)\)/)?.[1]);
    expect(subtlePercent).toBeGreaterThan(0);
    for (const block of [light, dark]) {
      const bg = fallback(block, '--gm-bg');
      const muted = fallback(block, '--gm-muted');
      expect(bg).not.toBeNull();
      expect(muted).not.toBeNull();
      expect(contrast(muted!, bg!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(mix(muted!, bg!, subtlePercent), bg!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('深色回退跟随宿主 data-oc-theme，而不是只看系统偏好', () => {
    expect(css).toContain(':root[data-oc-theme="dark"]');
    // 宿主缺失 data-oc-theme 时才退回系统偏好
    expect(css).toMatch(/:root:not\(\[data-oc-theme\]\)/);
  });

  it('浮层使用玻璃表面与只动 opacity/transform 的入场动效', () => {
    expect(css).toContain('--gm-popup-bg');
    expect(css).toContain('--gm-popup-shadow');
    expect(css).toContain('gm-popup-in');
    expect(css).toMatch(/@keyframes gm-popup-in \{[^}]*opacity[^}]*transform/);
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
  });

  it('组件规则不写死十六进制颜色（回退值只允许出现在 token 块）', () => {
    const offenders = RULES.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(offenders).toEqual([]);
  });

  it('布局面靠色阶与半像素线分层，不堆 1px 边框', () => {
    // 列表行不再逐行画边框
    expect(css).toMatch(/\.gm-commit-row \{[^}]*border-bottom: none/);
    // 分区线使用 hairline 变量
    expect(css).toContain('border-bottom: 1px solid var(--gm-hairline)');
    // 控件使用半像素描边
    expect(css).toContain('--gm-edge: inset 0 0 0 0.5px');
  });

  it('工作区回归：刷新失败条遵守 hidden、状态徽标不换行、分区独立滚动、导航字号统一', () => {
    expect(css).toMatch(/\.gm-workspace-refresh-error\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-file-diff-status\s*\{[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.gm-workspace-section-list\s*\{[^}]*overflow:\s*auto/);
    expect(css).toMatch(/\.gm-view-nav-item\s*\{[^}]*font-size:\s*var\(--gm-text-label\)/);
    expect(css).toMatch(/\.gm-workspace-resizer\s*\{[^}]*cursor:\s*row-resize/);
    expect(css).toMatch(/\.gm-workspace-resizer\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-pane-detail\.gm-pane-detail--workspace\s*\{[^}]*width:\s*clamp\(360px,\s*45vw,\s*900px\)/);
  });

  it('提交历史视图把更多默认空间让给差异对比：中栏收紧，宽屏详情栏放宽到约 40%', () => {
    expect(css).toMatch(/\.gm-pane-detail\s*\{[^}]*width:\s*clamp\(380px,\s*35vw,\s*700px\)/);
    expect(css).toMatch(/@media \(min-width: 1500px\)\s*\{\s*\.gm-pane-detail\s*\{\s*width:\s*clamp\(560px,\s*40vw,\s*860px\);/);
  });

  it('分支搜索命中计数落在输入框内部，且为清除按钮与计数预留右侧空间', () => {
    // 外层有 10px 水平 padding，计数 right 需大于该内边距并避开清除按钮（6+24px），否则会压出圆角边框
    expect(css).toMatch(/\.gm-branch-search-count\s*\{[^}]*right:\s*44px/);
    expect(css).toMatch(/\.gm-branch-search-count\s*\{[^}]*pointer-events:\s*none/);
    expect(css).toMatch(/\.gm-branch-search-slot \.oc-sdk-input\s*\{[^}]*padding-right:\s*72px/);
  });

  it('左栏树形层级字号统一：分组计数同一规格，文件夹标题与分支项同为正文刻度', () => {
    // 所有分组计数共用 .gm-branch-group-count：12px、常规字重、等宽数字
    expect(css).toMatch(/\.gm-branch-group-count\s*\{[^}]*font-size:\s*var\(--gm-text-2xs\)/);
    expect(css).toMatch(/\.gm-branch-group-count\s*\{[^}]*font-weight:\s*400/);
    expect(css).toMatch(/\.gm-branch-group-count\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
    // 文件夹标题不靠缩小字号区分层级，与分支项同为 --gm-text-sm（14px）
    expect(css).toMatch(/\.gm-branch-folder-header\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
    expect(css).toMatch(/\.gm-branch-remote-header\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
    // 工作树计数不再另起一套样式，避免与分支分组计数出现字重/字号漂移
    expect(css).not.toMatch(/\.gm-worktree-count\s*\{/);
  });

  it('交互可访问性：键盘焦点环、收起左栏整体隐藏、差异错误态与选中行操作可见', () => {
    expect(css).toContain(':focus-visible');
    expect(css).toMatch(/\.gm-pane-branch--collapsed\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-workspace-diff-error\s*\{/);
    expect(css).toMatch(/\.gm-workspace-file\[aria-selected="true"\]\s+\.gm-workspace-file-action/);
    // 左栏拖动条与详情栏拖动条共用纵向拖动样式，收起左栏时隐藏
    expect(css).toMatch(/\.gm-branch-resizer,\s*\.gm-detail-resizer\s*\{[^}]*cursor:\s*col-resize/);
    expect(css).toMatch(/\.gm-branch-resizer\[hidden\]\s*\{[^}]*display:\s*none/);
  });

  it('差异大窗口放大至接近视口，并排长行不折行时保持两栏等分并横向滚动代码', () => {
    expect(css).toMatch(/\.gm-filediff-dialog\s*\{[^}]*width:\s*min\(1920px,\s*96vw\)/);
    expect(css).toMatch(/\.gm-filediff-dialog\s*\{[^}]*height:\s*min\(1180px,\s*94vh\)/);
    expect(css).toMatch(/\.gm-split-stage\s*\{[^}]*position:\s*sticky[^}]*left:\s*0/);
    expect(css).toMatch(/\.gm-file-diff-content:not\(\.gm-wrap-lines\)\.gm-split-diff\s*\{[^}]*--gm-split-code-width/);
    expect(css).toMatch(/\.gm-file-diff-content:not\(\.gm-wrap-lines\)\.gm-split-diff::after\s*\{[^}]*width:/);
    expect(css).toMatch(/\.gm-file-diff-content:not\(\.gm-wrap-lines\) \.gm-split-code-inner\s*\{[^}]*transform:\s*translateX/);
  });

  it('差异显示选项菜单复用统一下拉样式，工具栏按钮字号与其余菜单一致', () => {
    // 工作区预览标题第二行只保留一组操作区：所在侧标签在左（第 1 列），
    // 复制/编辑/上下切换/显示选项统一靠右（第 2 列起），不再有独立的左侧文件操作组与之重叠
    expect(css).toMatch(/\.gm-workspace-diff-section\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*2;/);
    expect(css).toMatch(/\.gm-file-diff-preview-actions\s*\{[^}]*grid-column:\s*2 \/ -1;[^}]*grid-row:\s*2;/);
    expect(css).not.toContain('.gm-file-diff-preview-file-actions');
    // 所有自绘菜单共享 .gm-menu 玻璃浮层原语；下拉菜单只保留层级与滚动约束
    expect(css).toMatch(/\.gm-menu\s*\{[^}]*font-family:\s*var\(--gm-font\)/);
    expect(css).toMatch(/\.gm-menu\s*\{[^}]*background:\s*var\(--gm-popup-bg\)/);
    expect(css).toMatch(/\.gm-dropdown-menu\s*\{[^}]*z-index:\s*var\(--gm-z-dropdown\)/);
    expect(css).toMatch(/\.gm-dropdown-item\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
    expect(css).toMatch(/\.gm-file-diff-wrap\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
    expect(css).toMatch(/\.gm-file-diff-expand\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
    // 下拉菜单需显示在差异大窗口与文本查看浮层之上（z-index 解析支持刻度 token）
    const zIndexOf = (selector: string): number => {
      const match = css.match(new RegExp(`\\.${selector}\\s*\\{[^}]*z-index:\\s*(?:(\\d+)|var\\((--gm-z-[a-z-]+)\\))`));
      if (!match) return NaN;
      if (match[1]) return Number(match[1]);
      const token = css.match(new RegExp(`${match[2]}:\\s*(\\d+)`))?.[1];
      return Number(token ?? NaN);
    };
    expect(zIndexOf('gm-dropdown-menu')).toBeGreaterThan(zIndexOf('gm-filediff-overlay'));
    expect(zIndexOf('gm-dropdown-menu')).toBeGreaterThan(zIndexOf('gm-textview-overlay'));
    // 工作区右键菜单需高于差异大窗口遮罩，放大后菜单才能显示
    expect(css).toMatch(/\.gm-workspace-menu\s*\{[^}]*z-index:\s*var\(--gm-z-menu-raised\)/);
    expect(zIndexOf('gm-workspace-menu')).toBeGreaterThan(zIndexOf('gm-filediff-overlay'));
  });

  it('设计系统原语：z-index 走刻度 token，菜单共享 .gm-menu，紧凑控件使用 rem', () => {
    expect(css).toContain('--gm-z-menu: 1000;');
    expect(css).toContain('--gm-z-tooltip: 1400;');
    expect(css).toContain('--gm-control-h: 2.143rem;');
    expect(css).toMatch(/\.gm-menu\s*\{[^}]*z-index:\s*var\(--gm-z-menu\)/);
    expect(css).toMatch(/\.gm-tooltip\s*\{[^}]*z-index:\s*var\(--gm-z-tooltip\)/);
    expect(css).toMatch(/\.gm-icon-btn,\s*\.gm-row-menu-btn,\s*\.gm-file-diff-iconbtn,\s*\.gm-detail-copy\s*\{/);
    expect(css).toMatch(/\.gm-status-btn\s*\{[^}]*min-height:\s*1\.714rem/);
    expect(css).toMatch(/\.gm-detail-field\s*\{[^}]*grid-template-columns:\s*max-content/);
  });

  it('顶部状态栏不常驻仓库路径，窄栏不再为路径保留整行', () => {
    expect(css).not.toContain('.gm-status-repo');
  });

  it('空态与待命态：未选提交时隐藏文件差异标题与列表，空态图标统一主色着色', () => {
    expect(css).toMatch(/\.gm-file-diff-title\[hidden\][\s\S]*?display:\s*none/);
    expect(css).toMatch(/\.gm-file-diff-standby\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-detail-empty-icon\s*\{[^}]*background:\s*var\(--gm-accent-tint\)/);
    expect(css).toMatch(/\.gm-commit-empty-icon\s*\{[^}]*background:\s*var\(--gm-accent-tint\)/);
    // 引用组在窄列表里可收缩裁切
    expect(css).toMatch(/\.gm-commit-refs\s*\{[^}]*overflow:\s*hidden/);
  });

  it('合并冲突对话框：冲突列表可滚动、路径单行省略、隐藏态生效', () => {
    expect(css).toMatch(/\.gm-conflict-list\s*\{[^}]*overflow:\s*auto/);
    expect(css).toMatch(/\.gm-conflict-list\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-conflict-path\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/\.gm-conflict-row\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
  });

  it('侧栏面板窄宽：≤1040px 上下堆叠，分支树改浮层抽屉，顶部项目条与视图导航常驻', () => {
    // 主区域由三栏 flex 改为「图标栏 + 顶部条 + 上下两行」网格
    expect(css).toMatch(/@media \(max-width: 1040px\)\s*\{[\s\S]*?\.gm-content-area\s*\{[^}]*display:\s*grid/);
    expect(css).toMatch(/grid-template-areas:\s*"sidebar top"\s*"sidebar main"\s*"sidebar resizer"\s*"sidebar detail"/);
    // 窄宽中栏与详情栏之间保留上下拖动分隔条（8–9px 高、横向拖动、键盘 ↑↓ 调高度），宽屏才隐藏横向分支条
    expect(css).toMatch(/\.gm-detail-resizer\s*\{[^}]*grid-area:\s*resizer/);
    expect(css).toMatch(/\.gm-detail-resizer\s*\{[^}]*cursor:\s*row-resize/);
    expect(css).toMatch(/\.gm-detail-resizer\s*\{[^}]*height:\s*9px/);
    // 顶部视图导航横向等分并常驻；窄宽下分支面板「收起」不再隐藏整个左栏
    expect(css).toMatch(/\.gm-view-nav\s*\{[^}]*flex-direction:\s*row/);
    expect(css).toMatch(/\.gm-pane-branch--collapsed\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.gm-pane-branch--collapsed\s+\.gm-branch-panel-host\s*\{[^}]*display:\s*none/);
    // 顶部条分支按钮：宽屏隐藏，窄宽显示为当前分支入口（aria-expanded 驱动展开态与箭头旋转）
    expect(css).toMatch(/\.gm-branch-chip\s*\{\s*display:\s*none;\s*\}/);
    expect(css).toMatch(/@media \(max-width: 1040px\)\s*\{[\s\S]*?\.gm-branch-chip\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.gm-branch-chip\[aria-expanded="true"\]\s*\{[^}]*background:\s*var\(--gm-accent-tint\)/);
    expect(css).toMatch(/\.gm-branch-chip-name\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/\.gm-branch-chip-caret\s*\{[^}]*transition:\s*transform/);
    // 分支树浮层抽屉：高度随内容收缩，最高 min(60vh, 420px)，不再固定占满 420px 留白
    expect(css).toMatch(/\.gm-branch-panel-host\s*\{[^}]*position:\s*absolute/);
    expect(css).toMatch(/\.gm-branch-panel-host\s*\{[^}]*height:\s*auto[^}]*max-height:\s*min\(60vh,\s*420px\)/);
    expect(css).toMatch(/\.gm-branch-panel-host\s*>\s*\.gm-branch-list\s*\{[^}]*flex:\s*1 1 auto/);
    // 中栏与详情栏宽度交给网格，忽略拖动内联宽度；横向分支条隐藏
    expect(css).toMatch(/\.gm-pane-detail\s*\{[^}]*width:\s*auto\s*!important/);
    expect(css).toMatch(/\.gm-branch-resizer\s*\{[^}]*display:\s*none/);
    // 工作区视图默认仍保留上下 1.15fr / 1fr 比例，并预留分隔条行
    expect(css).toMatch(/\.gm-content-area--workspace\s*\{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1\.15fr\) 9px minmax\(0,\s*1fr\)/);
    // 工作区干净隐藏详情栏时不留空行
    expect(css).toMatch(/\.gm-content-area--detail-hidden\s*\{[^}]*grid-template-areas:\s*"sidebar top"\s*"sidebar main"/);
    // 更窄面板隐藏日期与引用徽标，把宽度留给提交信息；工具栏换行避免尾部动作被挤出
    expect(css).toMatch(/@media \(max-width: 420px\)\s*\{[\s\S]*?\.gm-commit-col-date,\s*\.gm-commit-refs\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 420px\)\s*\{[\s\S]*?\.gm-commit-toolbar\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/@media \(max-width: 420px\)\s*\{[\s\S]*?\.gm-commit-search-cluster\s*\{[^}]*flex:\s*1 1 100%/);
  });

  it('控制台与工作树：侧栏/搜索工具条、输出自动换行、错误状态语义色、工作树两行与折叠', () => {
    expect(css).toMatch(/\.gm-console-side\s*\{[^}]*width:\s*clamp\(220px,\s*28%,\s*320px\)/);
    expect(css).toMatch(/\.gm-console-list\s*\{[^}]*overflow-y:\s*auto/);
    expect(css).toMatch(/\.gm-console-list:focus-visible\s*\{[^}]*outline:/);
    expect(css).toMatch(/\.gm-console-search:focus-within\s*\{[^}]*box-shadow:/);
    expect(css).toMatch(/\.gm-console-filter-clear\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-console-failed-toggle\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--gm-accent-tint\)/);
    expect(css).toMatch(/\.gm-console-failed-toggle\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-console-no-match\s*\{[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.gm-console-output\s*\{[^}]*overflow:\s*auto/);
    expect(css).toMatch(/\.gm-console-command-head\s*\{[^}]*position:\s*sticky/);
    expect(css).toMatch(/\.gm-console-row-selected\s*\{[^}]*box-shadow:\s*inset 2px 0 0 var\(--gm-primary\)/);
    expect(css).toMatch(/\.gm-console-status-ok\s*\{[^}]*color:\s*var\(--gm-success-text\)/);
    expect(css).toMatch(/\.gm-console-status-fail\s*\{[^}]*color:\s*var\(--gm-error-text\)/);
    expect(css).toMatch(/\.gm-console-block\s*\{[^}]*white-space:\s*pre-wrap/);
    expect(css).toMatch(/\.gm-console-block\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.gm-console-block-stderr\s*\{[^}]*color:\s*var\(--gm-error-text\)/);
    expect(css).toMatch(/\.gm-console-action:focus-visible\s*\{[^}]*outline:/);
    expect(css).toMatch(/\.gm-console-section-title\s*\{[^}]*justify-content:\s*space-between/);
    expect(css).toMatch(/\.gm-worktree-info\s*\{[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.gm-worktree-row\s*\{[^}]*cursor:\s*pointer/);
    expect(css).toMatch(/\.gm-worktree-row\s*\{[^}]*user-select:\s*none/);
    expect(css).toMatch(/\.gm-branch-item\s*\{[^}]*user-select:\s*none/);
    expect(css).toMatch(/\.gm-worktree-row:focus-visible\s*\{[^}]*outline:/);
    expect(css).toMatch(/\.gm-worktree-line\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-worktree-name\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/\.gm-worktree-branch\s*\{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/\.gm-worktree-branch\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  it('体验升级组件样式：行内菜单、空态清除、多选操作条、操作状态与表单提示使用语义 token', () => {
    // 行菜单按钮的基础外观由 .gm-icon-btn 原语共享（透明背景 + muted 文字色）
    expect(css).toMatch(/\.gm-icon-btn,\s*\.gm-row-menu-btn,\s*\.gm-file-diff-iconbtn,\s*\.gm-detail-copy\s*\{[^}]*background:\s*transparent/);
    expect(css).toMatch(/\.gm-icon-btn,\s*\.gm-row-menu-btn,\s*\.gm-file-diff-iconbtn,\s*\.gm-detail-copy\s*\{[^}]*color:\s*var\(--gm-muted\)/);
    expect(css).toMatch(/\.gm-commit-filter-chip\s*\{[^}]*background:\s*var\(--gm-accent-soft\)/);
    expect(css).toMatch(/\.gm-commit-selection-bar\s*\{[^}]*background:\s*var\(--gm-accent-soft\)/);
    expect(css).toMatch(/\.gm-commit-selection-bar\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-operation-status\s*\{[^}]*background:\s*var\(--gm-popup-bg\)/);
    expect(css).toMatch(/\.gm-operation-status:empty\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-commit-hint\s*\{[^}]*color:\s*var\(--gm-subtle\)/);
    expect(css).toMatch(/\.gm-workspace-clean-action--primary\s*\{[^}]*background:\s*var\(--gm-primary\)/);
    // 提交表单不再常驻：底部只保留一行提交入口，表单按需在对话框中展开
    expect(css).toMatch(/\.gm-workspace-commit-bar\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.gm-workspace-commit-open\s*\{[^}]*background:\s*var\(--gm-primary\)/);
    expect(css).toMatch(/\.gm-commit-dialog\s*\{[^}]*overflow-y:\s*auto/);
    expect(css).toMatch(/\.gm-dialog-overlay\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-commit-actions\s+\.gm-commit-cancel\s*\{[^}]*color:\s*var\(--gm-muted\)/);
    // 不可编辑文件（二进制等）隐藏编辑源文件图标按钮
    expect(css).toMatch(/\.gm-file-diff-iconbtn\[hidden\]\s*\{[^}]*display:\s*none/);
  });

  it('窄宽提交表单折叠：≤480px 折叠 Description/Amend 到「更多选项」，对话框限高可滚动', () => {
    expect(css).toMatch(/\.gm-commit-advanced\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.gm-commit-more\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 480px\)\s*\{[\s\S]*?\.gm-commit-dialog-form\s*\{[^}]*max-height:\s*55vh[^}]*overflow-y:\s*auto/);
    expect(css).toMatch(/@media \(max-width: 480px\)\s*\{[\s\S]*?\.gm-commit-form:not\(\.gm-commit-form--expanded\)\s+\.gm-commit-advanced\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 480px\)\s*\{[\s\S]*?\.gm-commit-more\s*\{[^}]*display:\s*inline-flex/);
    expect(css).toMatch(/@media \(max-width: 480px\)\s*\{[\s\S]*?\.gm-commit-actions\s+\.gm-commit-btn\s*\{[^}]*flex:\s*1 1 auto/);
    // 窄宽断点统一为 1040px，不再残留 960px 的布局规则
    expect(css).not.toMatch(/@media \(max-width: 960px\)/);
  });

  it('分支树键盘焦点与加载错误条：treeitem focus-visible、错误/重试样式', () => {
    expect(css).toMatch(/\[role="treeitem"\]:focus-visible\s*\{[^}]*outline:\s*2px solid [^;]*var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-commit-error\s*\{[^}]*color:\s*var\(--gm-warning-text\)/);
    expect(css).toMatch(/\.gm-commit-error-retry\s*\{[^}]*color:\s*var\(--gm-primary-text\)/);
    expect(css).toMatch(/\.gm-branch-error\s*\{[^}]*color:\s*var\(--gm-warning-text\)/);
    expect(css).toMatch(/\.gm-branch-error-retry\s*\{[^}]*color:\s*var\(--gm-primary-text\)/);
  });

  it('工作区筛选、虚拟滚动、多选批量与大窗口键盘/最大化样式使用语义 token', () => {
    expect(css).toMatch(/\.gm-workspace-filter\s*\{[^}]*background:\s*var\(--gm-muted-surface\)/);
    expect(css).toMatch(/\.gm-workspace-filter:focus\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-workspace-section-list--virtual\s+\.gm-workspace-file[\s\S]*?height:\s*32px/);
    expect(css).toMatch(/\.gm-workspace-selection-bar\s*\{[^}]*background:\s*var\(--gm-accent-soft\)/);
    expect(css).toMatch(/\.gm-workspace-selection-bar\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-workspace-selection-btn--danger\s*\{[^}]*color:\s*var\(--gm-error-text\)/);
    expect(css).toMatch(/\.gm-file-diff-item--active\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-filediff-dialog--maximized\s*\{[^}]*width:\s*100vw[^}]*height:\s*100vh/);
    expect(css).toMatch(/\.gm-filediff-window-list:focus-visible\s*\{[^}]*outline:\s*2px solid [^;]*var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-file-diff-list:focus-visible\s*\{[^}]*outline:\s*2px solid [^;]*var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-filediff-side-filter\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@container \(min-width: 520px\)\s*\{[\s\S]*?\.gm-file-diff-expand-label\s*\{[^}]*display:\s*inline/);
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{[\s\S]*?\.gm-file-diff-iconbtn[\s\S]*?min-width:\s*32px/);
    expect(css).toMatch(/\.gm-file-diff-skeleton-bar\s*\{[^}]*background:\s*var\(--gm-muted-surface\)/);
  });

  it('差异查找条、命中高亮与符号跳转使用语义变量并支持隐藏态', () => {
    expect(css).toMatch(/\.gm-diff-search-bar\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-diff-search-bar\s*\{[^}]*background:\s*var\(--gm-panel-bg/);
    expect(css).toMatch(/\.gm-diff-search-hit\s*\{[^}]*var\(--gm-warning/);
    expect(css).toMatch(/\.gm-diff-search-hit-active\s*\{[^}]*var\(--gm-primary/);
    expect(css).toMatch(/\.gm-diff-symbol-target[^{]*\{[^}]*var\(--gm-primary/);
    expect(css).toMatch(/\.gm-file-diff-content:focus-visible\s*\{[^}]*outline:\s*2px solid [^;]*var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-compare-detail:focus,\s*\.gm-compare-file-content:focus\s*\{[^}]*outline:\s*none/);
    expect(css).toMatch(/\.gm-compare-detail:focus-visible,\s*\.gm-compare-file-content:focus-visible\s*\{[^}]*outline:\s*2px solid [^;]*var\(--gm-focus\)/);
  });

  it('图标与图标按钮：统一尺寸、旋转与线性图标容器规范', () => {
    expect(css).toMatch(/\.gm-workspace-file-action\s*\{[^}]*width:\s*1\.571rem[^}]*height:\s*1\.571rem/);
    expect(css).toMatch(/\.gm-workspace-file-action svg\s*\{[^}]*width:\s*14px[^}]*height:\s*14px/);
    expect(css).toMatch(/\.gm-commit-sort-tag-close\s*\{[^}]*width:\s*16px[^}]*height:\s*16px/);
    expect(css).toMatch(/\.gm-branch-row-btn\s*\{[^}]*width:\s*1\.571rem[^}]*height:\s*1\.571rem/);
    expect(css).toMatch(/\.gm-compare-close\s*\{[^}]*width:\s*26px[^}]*height:\s*26px/);
    expect(css).toMatch(/\.gm-diff-change-nav \.gm-file-diff-wrap,\s*\.gm-diff-file-nav \.gm-file-diff-wrap\s*\{[^}]*width:\s*24px[^}]*padding:\s*0/);
    expect(css).toMatch(/\.gm-dialog-toggle\s*\{[^}]*display:\s*inline-flex/);
    expect(css).toMatch(/\.gm-dialog-toggle-open svg\s*\{[^}]*transform:\s*rotate\(90deg\)/);
    expect(css).toMatch(/\.gm-file-tree-caret-open svg\s*\{[^}]*transform:\s*rotate\(90deg\)/);
    expect(css).toMatch(/\.gm-compare-file-row\[aria-expanded="true"\]\s+\.gm-compare-caret svg\s*\{[^}]*transform:\s*rotate\(90deg\)/);
  });

  it('文本输入框不使用全局 outline 焦点框，由组件焦点规则表达', () => {
    const focusBlock = css.slice(css.indexOf('button:focus-visible'), css.indexOf('::selection'));
    expect(focusBlock).not.toContain('input:focus-visible');
    expect(focusBlock).not.toContain('textarea:focus-visible');
    expect(focusBlock).not.toContain('select:focus-visible');
    expect(focusBlock).toContain('input[type="checkbox"]:focus-visible');
    expect(focusBlock).toContain('input[type="radio"]:focus-visible');
  });

  it('命令面板：顶部对齐、语义选中态、隐藏态与窄宽收敛', () => {
    expect(css).toMatch(/\.gm-command-overlay\s*\{[^}]*align-items:\s*flex-start/);
    expect(css).toMatch(/\.gm-command-panel\s*\{[\s\S]*?width:\s*min\(620px,\s*calc\(100vw - 24px\)\)/);
    expect(css).toMatch(/\.gm-command-item\[data-active="true"\]\s*\{[^}]*background:\s*var\(--gm-accent-tint\)/);
    expect(css).toMatch(/\.gm-command-list\[hidden\][^{]*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-command-input::-webkit-search-cancel-button/);
    expect(css).toMatch(/\.gm-command-search-row:focus-within\s*\{[^}]*box-shadow:\s*inset 0 -1\.5px 0 var\(--gm-focus\)/);
    expect(css).toMatch(/@media \(max-width: 520px\)\s*\{[\s\S]*?\.gm-command-category\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 1200px\)\s*\{[\s\S]*?\.gm-status-command-btn span\s*\{[^}]*display:\s*none/);
  });

  it('快捷键帮助：键位与说明共享网格列宽，长说明可换行不挤乱对齐', () => {
    expect(css).toMatch(/\.gm-shortcuts-list\s*\{[^}]*display:\s*grid/);
    expect(css).toMatch(/\.gm-shortcuts-list\s*\{[^}]*grid-template-columns:\s*max-content minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.gm-shortcuts-row\s*\{[^}]*display:\s*contents/);
    expect(css).toMatch(/\.gm-shortcuts-keys\s*\{[^}]*justify-self:\s*start/);
    expect(css).toMatch(/\.gm-shortcuts-keys\s*\{[^}]*color:\s*var\(--gm-fg\)/);
    expect(css).toMatch(/\.gm-shortcuts-label\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });

  it('对话框间距、侧栏空态与变更文件列表字号：纵向节奏统一且窄栏不挤压', () => {
    // 对话框：标签下 6px、选项组 8px、按钮行上方 16px，输入框到选项组由槽位间距承担
    expect(css).toMatch(/\.gm-dialog-label\s*\{[^}]*margin:\s*8px 0 6px/);
    expect(css).toMatch(/\.gm-dialog-options\s*\{[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.gm-dialog-options\s*\{[^}]*gap:\s*8px/);
    expect(css).toMatch(/\.gm-dialog-actions\s*\{[^}]*margin-top:\s*16px/);
    // 侧栏空态：通用空态允许换行，Stashes 空态说明与入口分两行，链接不换行
    expect(css).toMatch(/\.gm-worktree-empty,\s*\.gm-worktree-error\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.gm-stash-empty\s*\{[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/\.gm-stash-empty\s*\{[^}]*gap:\s*6px/);
    expect(css).toMatch(/\.gm-worktree-link\s*\{[^}]*font-family:\s*var\(--gm-font\)[^}]*font-size:\s*var\(--gm-text-xs\)[^}]*white-space:\s*nowrap/);
    // 变更文件列表：文件行与目录行统一正文刻度，不再用 12px 标签字号
    expect(css).toMatch(/\.gm-file-diff-item\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
    expect(css).toMatch(/\.gm-workspace-dir\s*\{[^}]*font-size:\s*var\(--gm-text-sm\)/);
  });

  it('变更文件路径文件名优先：目录弱化后置并优先让出宽度，覆盖列表/比较/预览', () => {
    // 列表行、分支比较行与预览标题共用同一套弹性路径布局，避免长目录挤掉文件名
    expect(css).toMatch(/\.gm-file-diff-path,\s*\.gm-compare-file-path,\s*\.gm-file-diff-preview-path\s*\{[^}]*display:\s*flex[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.gm-file-diff-path\s*\{[^}]*flex:\s*1/);
    // 文件名主文本：仅在自身超长且目录已让出宽度后才收缩省略
    expect(css).toMatch(/\.gm-file-path-name\s*\{[^}]*flex:\s*0 1 auto[^}]*min-width:\s*0[^}]*text-overflow:\s*ellipsis[^}]*color:\s*var\(--gm-fg\)/);
    // 目录次要信息：弱化色、flex-basis 0 优先被截断/隐藏
    expect(css).toMatch(/\.gm-file-path-dir\s*\{[^}]*flex:\s*1 1 0[^}]*min-width:\s*0[^}]*text-overflow:\s*ellipsis[^}]*color:\s*var\(--gm-muted\)/);
    // 树状目录行名字仍可收缩且不挤坏统计
    expect(css).toMatch(/\.gm-file-tree-name\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.gm-workspace-dir-name\s*\{[^}]*min-width:\s*0/);
  });

  it('差异工具栏按 IDEA 模型区分 ↑/↓ 文件内更改与 ← 1/2 files → 文件导航，当前变更块高亮', () => {
    // 标题操作组允许换行，避免新增控件后在窄栏被裁切
    expect(css).toMatch(/\.gm-file-diff-preview-actions\s*\{[^}]*flex-wrap:\s*wrap/);
    // 两组箭头共用紧凑按钮样式，禁用态置灰并拦截悬停反馈
    expect(css).toMatch(/\.gm-file-diff-wrap\s*\{[^}]*height:\s*24px/);
    expect(css).toMatch(/\.gm-file-diff-wrap:disabled\s*\{[^}]*opacity:/);
    expect(css).toMatch(/\.gm-file-diff-wrap:disabled:hover\s*\{[^}]*background:\s*transparent/);
    // 文件内跳转只有 ↑/↓；文件级步进器带 current/total files 计数与隐藏态
    expect(css).toMatch(/\.gm-diff-change-nav,\s*\.gm-diff-file-nav\s*\{[^}]*display:\s*inline-flex/);
    expect(css).toMatch(/\.gm-diff-change-nav\[hidden\],\s*\.gm-diff-file-nav\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-diff-file-count\s*\{[^}]*font-size:\s*var\(--gm-text-2xs\)[^}]*font-variant-numeric:\s*tabular-nums/);
    expect(css).not.toContain('.gm-diff-change-count');
    // 当前变更块：统一视图与并排（单侧/双侧）首列行号都显示主色竖条
    expect(css).toMatch(/\.gm-diff-change-current \.gm-diff-line-num:first-child,\s*\.gm-diff-change-current \.gm-split-num:first-child\s*\{[^}]*box-shadow:\s*inset 2px 0 0 var\(--gm-primary\)/);
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{[\s\S]*?\.gm-file-diff-wrap[\s\S]*?min-width:\s*32px/);
  });

  it('设计系统补全：柔和错误/警告底色 token、逐行暂存/拖拽/合并/变基控件与焦点环', () => {
    expect(css).toContain('--gm-danger-soft: color-mix(in srgb, var(--gm-error)');
    expect(css).toContain('--gm-warn-soft: color-mix(in srgb, var(--gm-warning)');
    expect(css).toMatch(/\.gm-dialog-error\s*\{[^}]*background:\s*var\(--gm-danger-soft\)/);
    expect(css).toMatch(/\.gm-workspace-refresh-error\s*\{[^}]*background:\s*var\(--gm-warn-soft\)/);
    expect(css).toMatch(/\.gm-workspace-operation\s*\{[^}]*background:\s*var\(--gm-warn-soft\)/);
    // 逐行/按块暂存 gutter 与并排布局扩展列
    expect(css).toMatch(/\.gm-diff-staging \.gm-split-stage\s*\{[^}]*grid-template-columns:\s*1\.57rem 44px/);
    expect(css).toMatch(/\.gm-diff-stage-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-diff-hunk-stage-btn:focus-visible\s*\{[^}]*outline:/);
    // 拖拽反馈与落点高亮
    expect(css).toMatch(/\.gm-branch-item--drop-target\s*\{[^}]*background:\s*var\(--gm-accent-soft\)/);
    expect(css).toMatch(/\.gm-workspace-section--drop-target\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--gm-focus\)/);
    // 三方合并 / 交互式变基对话框与窄宽折叠
    expect(css).toMatch(/\.gm-merge-editor\s*\{[^}]*width:\s*min\(980px,\s*calc\(100vw - 32px\)\)/);
    expect(css).toMatch(/\.gm-merge-columns\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(css).toMatch(/@media \(max-width: 520px\)\s*\{[\s\S]*?\.gm-merge-columns\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.gm-rebase-row\s*\{[^}]*grid-template-columns:\s*auto minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.gm-rebase-message-input:focus-visible\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--gm-focus\)/);  });

  it('忽略未跟踪文件提示与文件行状态位置：语义色阶、焦点环与隐藏态正确', () => {
    expect(css).toMatch(/\.gm-workspace-ignore-hint\s*\{[^}]*background:\s*var\(--gm-muted-surface\)/);
    expect(css).toMatch(/\.gm-workspace-ignore-hint\[hidden\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.gm-workspace-ignore-show:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--gm-focus\)/);
    expect(css).toMatch(/\.gm-file-diff-item > \.gm-file-diff-status\s*\{[^}]*margin-left:\s*6px/);
  });

});
