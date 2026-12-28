/**
 * 显示设置菜单单元测试
 * 覆盖菜单渲染、开关切换与勾号同步、外部点击关闭、重复打开唯一性
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showSettingsMenu, hideSettingsMenu, toggleLogOption, isLogOptionChecked } from '../components/settings-menu';
import { setState, createInitialState, getState } from '../state';
import { setLocale } from '../i18n';
import { expectThemedClass, expectNoHardcodedHex } from './theme-helpers';

/**
 * 构造打开菜单用的鼠标事件
 * @returns 带坐标的 click 事件
 */
function createClickEvent(): MouseEvent {
  return new MouseEvent('click', { bubbles: true, clientX: 20, clientY: 30 });
}

/**
 * 获取设置菜单元素
 * @returns 菜单元素
 */
function getMenu(): HTMLElement {
  const menu = document.getElementById('git-settings-menu');
  expect(menu).toBeTruthy();
  return menu as HTMLElement;
}

/**
 * 按 data-key 查找开关项
 * @param key displaySettings 字段键
 * @returns 开关项元素
 */
function getItem(key: string): HTMLElement {
  const item = getMenu().querySelector<HTMLElement>(`[data-key="${key}"]`);
  expect(item).toBeTruthy();
  return item as HTMLElement;
}

/**
 * 读取开关项是否显示勾选图标
 * @param key displaySettings 字段键
 * @returns 选中时 true（含 SVG 且无字符文本），未选中时 false
 */
function getCheck(key: string): boolean {
  const check = getItem(key).querySelector<HTMLElement>('.git-settings-check');
  expect(check).toBeTruthy();
  return check!.querySelector('svg') !== null && check!.textContent === '';
}

describe('settings-menu', () => {
  beforeEach(() => {
    // 使用假计时器接管 show 结束时注册的 setTimeout(0)
    vi.useFakeTimers();
    setLocale('zh-CN');
    setState(s => Object.assign(s, createInitialState()));
    document.body.innerHTML = '';
  });

  afterEach(() => {
    hideSettingsMenu();
    // 执行排队的 setTimeout(0)，让全局 click 关闭监听注册后自清理
    vi.runAllTimers();
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    vi.useRealTimers();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  describe('showSettingsMenu 渲染', () => {
    it('打开后应在指针位置渲染菜单、中文标题与平铺开关项', () => {
      showSettingsMenu(createClickEvent());

      const menu = getMenu();
      expect(menu.style.left).toBe('20px');
      expect(menu.style.top).toBe('30px');
      expect(menu.textContent).toContain('显示设置');

      // 平铺列表：前 3 项为列开关，其后为显示项；顺序对齐 IDEA
      const items = Array.from(menu.querySelectorAll('[data-key]'));
      expect(items.map(el => el.textContent)).toEqual([
        '显示作者列',
        '显示日期列',
        '显示哈希列',
        '标签名称',
        '紧凑引用视图',
        '提交时间戳',
        '引用显示在左侧',
      ]);
      // 默认开启的列与标签开关显示 SVG 勾选标记
      expect(items.slice(0, 4).map(el => el.querySelector('.git-settings-check svg') !== null)).toEqual([
        true, true, true, true,
      ]);
      expect(items.slice(4).map(el => el.querySelector('.git-settings-check svg') !== null)).toEqual([
        false, false, false,
      ]);
    });

    it('重复打开应只保留一个菜单', () => {
      showSettingsMenu(createClickEvent());
      showSettingsMenu(createClickEvent());

      expect(document.querySelectorAll('#git-settings-menu')).toHaveLength(1);
    });

    it('hideSettingsMenu 应移除菜单且无菜单时不报错', () => {
      expect(() => hideSettingsMenu()).not.toThrow();

      showSettingsMenu(createClickEvent());
      hideSettingsMenu();

      expect(document.getElementById('git-settings-menu')).toBeNull();
    });

    it('菜单容器应带主题化容器类与定位坐标，不含硬编码色值', () => {
      showSettingsMenu(createClickEvent());

      const menu = getMenu();
      expectThemedClass(menu, 'gm-settings-menu');
      expectNoHardcodedHex(menu);
    });

    it('标题与分隔线应应用语义类（弱化标题、分隔线）', () => {
      showSettingsMenu(createClickEvent());

      const menu = getMenu();
      const title = menu.firstElementChild as HTMLElement;
      expectThemedClass(title, 'gm-settings-title');

      const separator = title.nextElementSibling as HTMLElement;
      expectThemedClass(separator, 'gm-settings-sep');
    });

    it('开关项与勾号应应用布局与高亮色的语义类', () => {
      showSettingsMenu(createClickEvent());

      const item = getItem('showAuthor');
      expectThemedClass(item, 'gm-settings-item');

      const check = item.querySelector<HTMLElement>('.git-settings-check');
      expect(check).toBeTruthy();
      expectThemedClass(check!, 'gm-settings-check');
    });
  });

  describe('开关切换', () => {
    it('点击开关项应切换对应 displaySettings 并刷新勾号，菜单保持打开', () => {
      showSettingsMenu(createClickEvent());
      // 注册外部关闭监听，确保菜单内点击不会被误判为外部点击
      vi.runAllTimers();

      // 关闭 showAuthor
      getItem('showAuthor').click();
      expect(getState().displaySettings.showAuthor).toBe(false);
      expect(getCheck('showAuthor')).toBe(false);
      expect(document.getElementById('git-settings-menu')).toBeTruthy();

      // 菜单保持打开，可再次切换回来
      getItem('showAuthor').click();
      expect(getState().displaySettings.showAuthor).toBe(true);
      expect(getCheck('showAuthor')).toBe(true);

      // 切换另一项不影响其余项
      getItem('showHash').click();
      expect(getState().displaySettings.showHash).toBe(false);
      expect(getState().displaySettings.showDate).toBe(true);
      expect(getCheck('showHash')).toBe(false);
      expect(document.getElementById('git-settings-menu')).toBeTruthy();
    });

    it('点击标题或分隔线不应改变任何开关状态', () => {
      showSettingsMenu(createClickEvent());
      const menu = getMenu();

      const title = menu.firstElementChild as HTMLElement;
      expect(title.textContent).toBe('显示设置');
      title.click();

      const separator = title.nextElementSibling as HTMLElement;
      expect(separator.classList.contains('gm-settings-sep')).toBe(true);
      separator.click();

      expect(getState().displaySettings).toEqual({
        showAuthor: true,
        showDate: true,
        showHash: true,
        showTagNames: true,
        compactReferences: false,
        preferCommitDate: false,
        referencesOnLeft: false,
      });
    });

    it('点击恢复默认应重置显示设置与排序模式并刷新勾号', () => {
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();
      getItem('showAuthor').click();
      setState(s => { s.sortMode = 'author-asc'; });
      expect(getState().displaySettings.showAuthor).toBe(false);
      expect(getCheck('showAuthor')).toBe(false);

      const reset = getMenu().querySelector<HTMLElement>('[data-action="reset-defaults"]') as HTMLElement;
      expect(reset).toBeTruthy();
      reset.click();

      expect(getState().displaySettings.showAuthor).toBe(true);
      expect(getState().sortMode).toBe('default');
      expect(getCheck('showAuthor')).toBe(true);
    });

    it('菜单缺少开关项时同步勾号不应抛错', () => {
      // 让 querySelector 对 showDate 项返回 null，模拟菜单缺项
      const original = Element.prototype.querySelector;
      const spy = vi.spyOn(Element.prototype, 'querySelector').mockImplementation(function (
        this: Element,
        sel: string,
      ): Element | null {
        if (sel === '[data-key="showDate"]') return null;
        return original.call(this, sel) as Element | null;
      });

      try {
        expect(() => showSettingsMenu(createClickEvent())).not.toThrow();
        // 自验证 mock 生效：缺项查询确实返回 null
        expect(
          Element.prototype.querySelector.call(getMenu(), '[data-key="showDate"]'),
        ).toBeNull();
      } finally {
        spy.mockRestore();
      }

      expect(document.getElementById('git-settings-menu')).toBeTruthy();
    });
  });

  describe('悬停高亮', () => {
    it('鼠标移入开关项应高亮该项背景', () => {
      showSettingsMenu(createClickEvent());

      const item = getItem('showAuthor');
      item.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));

      expect(item.classList.contains('gm-settings-item-hover')).toBe(true);
    });

    it('鼠标移入标题不应高亮标题背景', () => {
      showSettingsMenu(createClickEvent());

      const title = getMenu().firstElementChild as HTMLElement;
      title.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));

      expect(title.classList.contains('gm-settings-item-hover')).toBe(false);
    });

    it('鼠标移出开关项应恢复（移除高亮类）', () => {
      showSettingsMenu(createClickEvent());

      const item = getItem('showDate');
      item.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(item.classList.contains('gm-settings-item-hover')).toBe(true);

      item.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      expect(item.classList.contains('gm-settings-item-hover')).toBe(false);
    });

    it('鼠标移出标题不应改变标题背景', () => {
      showSettingsMenu(createClickEvent());

      const title = getMenu().firstElementChild as HTMLElement;
      title.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));

      expect(title.classList.contains('gm-settings-item-hover')).toBe(false);
    });
  });

  describe('嵌套子元素事件委托守卫', () => {
    /**
     * 向指定开关项内插入一个带 data-key 的嵌套 div
     * 用于验证委托处理器的 parentElement === menu 守卫：
     * 嵌套元素自身带 key，但不是菜单的直接子项
     * @param key 所属开关项的 data-key
     * @returns 嵌套 div 元素
     */
    function insertNestedChild(key: string): HTMLElement {
      const nested = document.createElement('div');
      nested.dataset.key = key;
      nested.textContent = '嵌套子元素';
      getItem(key).appendChild(nested);
      return nested;
    }

    it('鼠标移入或移出带 data-key 的嵌套子元素均不应触发高亮', () => {
      showSettingsMenu(createClickEvent());
      const nested = insertNestedChild('showAuthor');
      const item = getItem('showAuthor');

      nested.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(nested.classList.contains('gm-settings-item-hover')).toBe(false);
      expect(item.classList.contains('gm-settings-item-hover')).toBe(false);

      nested.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      expect(nested.classList.contains('gm-settings-item-hover')).toBe(false);
      expect(item.classList.contains('gm-settings-item-hover')).toBe(false);
    });

    it('点击带 data-key 的嵌套子元素不应切换开关状态', () => {
      showSettingsMenu(createClickEvent());
      const nested = insertNestedChild('showAuthor');

      nested.click();

      // 状态保持不变、勾号仍为选中、菜单不因该点击关闭
      expect(getState().displaySettings.showAuthor).toBe(true);
      expect(getCheck('showAuthor')).toBe(true);
      expect(document.getElementById('git-settings-menu')).toBeTruthy();
    });
  });

  describe('关闭行为', () => {
    it('点击菜单外部应关闭菜单', () => {
      showSettingsMenu(createClickEvent());
      // 触发 setTimeout(0) 注册全局 click 关闭监听
      vi.runAllTimers();
      expect(document.getElementById('git-settings-menu')).toBeTruthy();

      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(document.getElementById('git-settings-menu')).toBeNull();
    });

    it('旧菜单关闭监听残留时，点击新菜单内部不应被误关', () => {
      // 第一次打开后不冲刷计时器，其延迟注册的监听在第二次打开后仍会触发
      showSettingsMenu(createClickEvent());
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();

      getItem('showDate').click();

      expect(document.getElementById('git-settings-menu')).toBeTruthy();
      expect(getState().displaySettings.showDate).toBe(false);

      // 外部点击仍能关闭新菜单
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(document.getElementById('git-settings-menu')).toBeNull();
    });

    it('hideSettingsMenu 应以 click 事件名移除外部点击监听', () => {
      showSettingsMenu(createClickEvent());
      // 冲刷延迟注册，让全局 click 监听真正挂到 document 上
      vi.runAllTimers();

      const spy = vi.spyOn(document, 'removeEventListener');
      hideSettingsMenu();

      expect(spy).toHaveBeenCalledWith('click', expect.any(Function));
    });

    it('无外部监听时 hideSettingsMenu 不应调用 removeEventListener', () => {
      // 先确保 closeHandler 为空
      hideSettingsMenu();

      const spy = vi.spyOn(document, 'removeEventListener');
      hideSettingsMenu();

      expect(spy).not.toHaveBeenCalled();
    });

    it('旧菜单残留监听自清理时应移除 click 监听', () => {
      // 打开后先隐藏菜单，再冲刷计时器：监听被注册但菜单已断开
      showSettingsMenu(createClickEvent());
      hideSettingsMenu();
      vi.runAllTimers();

      const spy = vi.spyOn(document, 'removeEventListener');
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(spy).toHaveBeenCalledWith('click', expect.any(Function));
    });
  });

  describe('图选项（排序 / 仅第一父 / 隐藏合并）', () => {
    /** 按 data-log-key 查找图选项行 */
    const getLogItem = (key: string): HTMLElement => {
      const item = getMenu().querySelector<HTMLElement>(`[data-log-key="${key}"]`);
      expect(item).toBeTruthy();
      return item as HTMLElement;
    };

    it('打开后应渲染 3 个图选项，默认均未勾选且不影响 7 个显示设置项', () => {
      showSettingsMenu(createClickEvent());

      const items = Array.from(getMenu().querySelectorAll('[data-log-key]'));
      expect(items.map(el => el.textContent)).toEqual(['按拓扑顺序排序', '仅显示第一父提交', '隐藏合并提交']);
      for (const el of items) {
        expect(el.getAttribute('aria-checked')).toBe('false');
        expect(el.querySelector('.git-settings-check')?.textContent).toBe('');
      }
      expect(getMenu().querySelectorAll('[data-key]')).toHaveLength(7);
    });

    it('点击图选项应切换 logOptions（不可变替换）、同步勾号与 aria-checked，菜单保持打开', () => {
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();
      const before = getState().logOptions;

      getLogItem('noMerges').click();
      expect(getState().logOptions).not.toBe(before);
      expect(getState().logOptions).toEqual({ order: 'date', firstParent: false, noMerges: true });
      expect(getLogItem('noMerges').getAttribute('aria-checked')).toBe('true');
      const logCheck = getLogItem('noMerges').querySelector('.git-settings-check') as HTMLElement;
      expect(logCheck.querySelector('svg')).toBeTruthy();
      expect(logCheck.textContent).toBe('');
      expect(logCheck.getAttribute('aria-hidden')).toBe('true');
      expect(document.getElementById('git-settings-menu')).toBeTruthy();

      // 再点一次恢复
      getLogItem('noMerges').click();
      expect(getState().logOptions.noMerges).toBe(false);
      expect(getLogItem('noMerges').getAttribute('aria-checked')).toBe('false');
    });

    it('拓扑顺序开关只在 date / topo 之间切换，且与其它图选项互不影响', () => {
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();

      getLogItem('sortTopo').click();
      expect(getState().logOptions.order).toBe('topo');
      getLogItem('firstParent').click();
      expect(getState().logOptions).toEqual({ order: 'topo', firstParent: true, noMerges: false });

      getLogItem('sortTopo').click();
      expect(getState().logOptions).toEqual({ order: 'date', firstParent: true, noMerges: false });
    });

    it('已有非默认图选项时打开菜单应正确回显勾选态', () => {
      setState(s => { s.logOptions = { order: 'topo', firstParent: false, noMerges: true }; });
      showSettingsMenu(createClickEvent());

      expect(getLogItem('sortTopo').getAttribute('aria-checked')).toBe('true');
      expect(getLogItem('firstParent').getAttribute('aria-checked')).toBe('false');
      expect(getLogItem('noMerges').getAttribute('aria-checked')).toBe('true');
    });

    it('点击恢复默认应同时重置图选项并刷新勾号', () => {
      setState(s => { s.logOptions = { order: 'topo', firstParent: true, noMerges: true }; });
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();

      getMenu().querySelector<HTMLElement>('[data-action="reset-defaults"]')!.click();

      expect(getState().logOptions).toEqual({ order: 'date', firstParent: false, noMerges: false });
      expect(getLogItem('sortTopo').getAttribute('aria-checked')).toBe('false');
      expect(getLogItem('firstParent').getAttribute('aria-checked')).toBe('false');
      expect(getLogItem('noMerges').getAttribute('aria-checked')).toBe('false');
    });

    it('菜单与菜单项应带 menu / menuitemcheckbox / menuitem 语义', () => {
      showSettingsMenu(createClickEvent());

      const menu = getMenu();
      expect(menu.getAttribute('role')).toBe('menu');
      expect(menu.getAttribute('aria-label')).toBe('显示设置');
      expect(getLogItem('sortTopo').getAttribute('role')).toBe('menuitemcheckbox');
      expect(getItem('showAuthor').getAttribute('role')).toBe('menuitemcheckbox');
      expect(getItem('showAuthor').getAttribute('aria-checked')).toBe('true');
      expect(
        getMenu().querySelector<HTMLElement>('[data-action="reset-defaults"]')?.getAttribute('role'),
      ).toBe('menuitem');
    });

    it('键盘可达：方向键移动到图选项后 Enter 触发，Esc 关闭', () => {
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();
      const keydown = (key: string) =>
        document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

      // 菜单共 12 项（7 显示 + 3 图选项 + 1 本地更改 + 恢复默认）：End 落到恢复默认，↑ 四次到第 1 个图选项
      keydown('End');
      keydown('ArrowUp');
      keydown('ArrowUp');
      keydown('ArrowUp');
      keydown('ArrowUp');
      expect(getLogItem('sortTopo').classList.contains('gm-menu-active')).toBe(true);
      keydown('Enter');
      expect(getState().logOptions.order).toBe('topo');

      keydown('ArrowDown');
      expect(getLogItem('firstParent').classList.contains('gm-menu-active')).toBe(true);
      keydown(' ');
      expect(getState().logOptions.firstParent).toBe(true);

      keydown('Escape');
      expect(document.getElementById('git-settings-menu')).toBeNull();
    });

    it('toggleLogOption / isLogOptionChecked 为纯函数且不修改入参', () => {
      const base = { order: 'date' as const, firstParent: false, noMerges: false };
      const snapshot = { ...base };

      expect(isLogOptionChecked(base, 'sortTopo')).toBe(false);
      expect(toggleLogOption(base, 'sortTopo')).toEqual({ ...snapshot, order: 'topo' });
      expect(isLogOptionChecked(toggleLogOption(base, 'sortTopo'), 'sortTopo')).toBe(true);
      expect(toggleLogOption(base, 'firstParent')).toEqual({ ...snapshot, firstParent: true });
      expect(toggleLogOption(base, 'noMerges')).toEqual({ ...snapshot, noMerges: true });
      expect(base).toEqual(snapshot);
    });
  });

  describe('本地更改选项（忽略未跟踪文件）', () => {
    const getWorkspaceItem = (): HTMLElement => {
      const item = getMenu().querySelector<HTMLElement>('[data-workspace-key="ignoreUntrackedFiles"]');
      expect(item).toBeTruthy();
      return item as HTMLElement;
    };

    it('默认未勾选，点击切换 ignoreUntrackedFiles 并保持菜单打开', () => {
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();
      const item = getWorkspaceItem();
      expect(item.textContent).toContain('忽略未跟踪文件');
      expect(item.getAttribute('aria-checked')).toBe('false');
      expect(item.getAttribute('role')).toBe('menuitemcheckbox');

      item.click();
      expect(getState().ignoreUntrackedFiles).toBe(true);
      expect(getWorkspaceItem().getAttribute('aria-checked')).toBe('true');
      expect(getWorkspaceItem().querySelector('.git-settings-check svg')).toBeTruthy();
      expect(document.getElementById('git-settings-menu')).toBeTruthy();

      getWorkspaceItem().click();
      expect(getState().ignoreUntrackedFiles).toBe(false);
      expect(getWorkspaceItem().getAttribute('aria-checked')).toBe('false');
    });

    it('恢复默认会关闭忽略未跟踪文件', () => {
      setState(s => { s.ignoreUntrackedFiles = true; });
      showSettingsMenu(createClickEvent());
      vi.runAllTimers();
      expect(getWorkspaceItem().getAttribute('aria-checked')).toBe('true');

      getMenu().querySelector<HTMLElement>('[data-action="reset-defaults"]')!.click();
      expect(getState().ignoreUntrackedFiles).toBe(false);
      expect(getWorkspaceItem().getAttribute('aria-checked')).toBe('false');
    });
  });
});
