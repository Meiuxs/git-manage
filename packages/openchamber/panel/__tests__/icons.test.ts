import { describe, it, expect } from 'vitest';
import { ICONS, getIcon, createIconElement } from '../icons';

describe('icons', () => {
  describe('ICONS', () => {
    it('应该包含所有必要的图标', () => {
      const requiredIcons = [
        'hideBranches',
        'newBranch',
        'checkout',
        'delete',
        'refresh',
        'favorite',
        'favoriteOutline',
        'settings',
        'expandAll',
        'sort',
        'remote',
        'pull',
        'push',
        'close',
        'more',
        'regex',
        'search',
        'currentBranch',
        'unpushed',
        'unpulled',
        'localBranch',
        'remoteBranch',
        'tag',
        'loading',
        'merge',
        'plus',
        'minus',
        'check',
        'lock',
        'help',
        'arrowUp',
        'arrowDown',
        'arrowLeft',
        'arrowRight',
        'chevronRight',
        'expandWindow',
        'restoreWindow',
      ];

      for (const icon of requiredIcons) {
        expect(ICONS[icon]).toBeDefined();
        expect(ICONS[icon].svg).toBeTruthy();
        expect(ICONS[icon].svg).toContain('<svg');
      }
    });

    it('每个图标都应该有有效的 SVG', () => {
      for (const [name, icon] of Object.entries(ICONS)) {
        expect(icon.svg, `${name} 缺少 xmlns`).toContain('xmlns="http://www.w3.org/2000/svg"');
        expect(icon.svg, `${name} 缺少 viewBox`).toContain('viewBox=');
        expect(icon.svg, `${name} 应使用统一 16×16 网格`).toContain('viewBox="0 0 16 16"');
      }
    });

    it('所有图标统一为 16 网格 / 1.5 描边 / 圆头圆角 / 装饰性隐藏', () => {
      for (const [name, icon] of Object.entries(ICONS)) {
        expect(icon.svg, `${name} 应声明 aria-hidden`).toContain('aria-hidden="true"');
        expect(icon.svg, `${name} 应禁止聚焦`).toContain('focusable="false"');
        expect(icon.svg, `${name} 应继承 currentColor`).toContain('stroke="currentColor"');
        expect(icon.svg, `${name} 描边宽度应统一为 1.5`).toContain('stroke-width="1.5"');
        expect(icon.svg, `${name} 应使用圆头端点`).toContain('stroke-linecap="round"');
        expect(icon.svg, `${name} 应使用圆角连接`).toContain('stroke-linejoin="round"');
      }
    });

    it('图标颜色继承 currentColor，不写死十六进制色值', () => {
      for (const [name, icon] of Object.entries(ICONS)) {
        expect(icon.svg, `${name} 不应硬编码颜色`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(icon.svg).toContain('currentColor');
      }
    });

    it('图标内不残留字符/emoji 占位（由矢量路径独立表达）', () => {
      for (const [name, icon] of Object.entries(ICONS)) {
        expect(icon.svg, `${name} 不应包含字符图标`).not.toMatch(/[✓×⤢⤡🔒±↑↓←→▸▾]/);
      }
    });

    it('branchIcon 使用统一分支线稿（主干 + 分叉节点，随主题色）', () => {
      const svg = ICONS['branchIcon'].svg;
      expect(svg).toContain('viewBox="0 0 16 16"');
      expect(svg).toContain('stroke="currentColor"');
      expect(svg).toContain('stroke-width="1.5"');
      expect(svg.match(/<circle/g)).toHaveLength(3);
      expect(svg).toContain('M11.5 6.25c0 2.6-2 3.9-5.25 3.9H4.5');
    });

    it('收藏星使用同一几何路径区分实心/描边状态', () => {
      const solid = ICONS.favorite.svg;
      const outline = ICONS.favoriteOutline.svg;
      expect(solid).toContain('fill="currentColor"');
      expect(outline).toContain('fill="none"');
      expect(outline).toContain('d="M8 2.1');
    });
  });

  describe('getIcon', () => {
    it('应该返回图标 SVG 字符串', () => {
      const svg = getIcon('refresh').value;
      expect(svg).toContain('<svg');
      expect(svg).toContain('viewBox="0 0 16 16"');
    });

    it('应该在图标不存在时返回空字符串', () => {
      const svg = getIcon('nonexistent').value;
      expect(svg).toBe('');
    });
  });

  describe('createIconElement', () => {
    it('应该创建图标元素', () => {
      const element = createIconElement('refresh');
      expect(element).toBeInstanceOf(HTMLElement);
      expect(element.innerHTML).toContain('<svg');
    });

    it('应该在图标不存在时返回问号', () => {
      const element = createIconElement('nonexistent');
      expect(element.textContent).toBe('?');
    });

    it('应该设置正确的样式', () => {
      const element = createIconElement('refresh');
      expect(element.style.display).toBe('inline-flex');
      expect(element.style.alignItems).toBe('center');
      expect(element.style.justifyContent).toBe('center');
    });
  });

  describe('createIconElement 尺寸与健壮性（变异体补充）', () => {
    it('图标未声明宽高时应默认设置为 16px', () => {
      const element = createIconElement('refresh');
      const svg = element.firstElementChild as SVGElement | null;

      expect(svg).not.toBeNull();
      expect(svg!.style.width).toBe('16px');
      expect(svg!.style.height).toBe('16px');
    });

    it('图标声明了显式宽高时应使用声明值', () => {
      ICONS['__sized'] = {
        svg: '<svg width="24" height="18" viewBox="0 0 24 18" fill="none" xmlns="http://www.w3.org/2000/svg"><rect width="24" height="18" fill="#000000"/></svg>',
        width: 24,
        height: 18,
      };
      try {
        const element = createIconElement('__sized');
        const svg = element.firstElementChild as SVGElement | null;

        expect(svg).not.toBeNull();
        expect(svg!.style.width).toBe('24px');
        expect(svg!.style.height).toBe('18px');
      } finally {
        delete ICONS['__sized'];
      }
    });

    it('图标内容不含 SVG 元素时应跳过尺寸设置且不抛错', () => {
      ICONS['__broken'] = { svg: 'plain-text' };
      try {
        const element = createIconElement('__broken');

        expect(element.textContent).toBe('plain-text');
        expect(element.querySelector('svg')).toBeNull();
        // 不应因首元素为空而访问 null.style 抛错
        expect(element.style.display).toBe('inline-flex');
      } finally {
        delete ICONS['__broken'];
      }
    });
  });
});
