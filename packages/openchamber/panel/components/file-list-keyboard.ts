/**
 * 变更文件树/列表的统一键盘导航
 *
 * 使用 aria-activedescendant 模式：焦点停留在可聚焦的列表容器上，
 * 方向键在当前可见项之间移动活动项，避免为数千行创建大量 Tab 停靠点。
 */

/** 列表中的一个可见项 */
export interface FileListItem {
  /** 稳定唯一标识（文件用 key，目录用 path） */
  id: string;
  kind: 'file' | 'dir';
  /** 文件唯一标识（FileDiff.id ?? path） */
  key?: string;
  /** 目录路径 */
  dirPath?: string;
  /** 树层级（0 为根） */
  depth: number;
  /** 目录是否已折叠 */
  collapsed?: boolean;
}

/** 键盘控制器选项 */
export interface FileListKeyboardOptions {
  /** 可聚焦的列表容器（role=tree 或 listbox） */
  list: HTMLElement;
  /** 当前可见项（树状/扁平、过滤后的完整顺序） */
  getItems: () => FileListItem[];
  /** 当前活动项；无活动项时返回当前选中文件对应的项 */
  getActive: () => FileListItem | null;
  /** 更新活动项（不负责滚动/渲染） */
  setActive: (item: FileListItem | null) => void;
  /** 激活文件（预览/选中） */
  onSelectFile: (item: FileListItem) => void;
  /** 切换目录折叠 */
  onToggleDir: (item: FileListItem) => void;
  /** 打开当前文件的右键菜单（事件坐标已按行位置构造） */
  onContextMenu: (event: MouseEvent, item: FileListItem) => void;
  /** 根据项查找已渲染的 DOM 行；虚拟列表中未渲染时返回 null */
  getRowElement: (item: FileListItem) => HTMLElement | null;
  /** 活动项变化后的回调（用于滚动/让虚拟窗口跟随） */
  onActiveChange?: (item: FileListItem) => void;
}

/** 键盘控制器句柄 */
export interface FileListKeyboardHandle {
  onKeydown: (event: KeyboardEvent) => void;
  /** 同步行 id、aria-activedescendant 与活动行样式 */
  sync: () => void;
}

let listIdSeq = 0;

/**
 * 创建文件列表键盘控制器
 * @param options 选项
 * @returns 句柄
 */
export function createFileListKeyboard(options: FileListKeyboardOptions): FileListKeyboardHandle {
  const list = options.list;
  if (!list.id) list.id = `gm-file-list-${(listIdSeq += 1)}`;
  const listId = list.id;

  const rowElements = (): HTMLElement[] => Array.from(
    list.querySelectorAll<HTMLElement>('[data-key], [data-dir-path]'),
  );

  const sync = (): void => {
    const rows = rowElements();
    rows.forEach((row, index) => {
      row.id = `${listId}-row-${index}`;
    });
    const active = options.getActive();
    const activeRow = active ? options.getRowElement(active) : null;
    for (const row of rows) {
      const isActive = row === activeRow;
      row.classList.toggle('gm-file-diff-item--active', isActive);
    }
    if (activeRow) list.setAttribute('aria-activedescendant', activeRow.id);
    else list.removeAttribute('aria-activedescendant');
  };

  const focusItem = (item: FileListItem, selectFile: boolean): void => {
    options.setActive(item);
    if (item.kind === 'file' && selectFile) options.onSelectFile(item);
    options.onActiveChange?.(item);
    sync();
  };

  const onKeydown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target && target !== list && target.closest('button, input, textarea, select, a')) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const items = options.getItems();
    if (items.length === 0) return;
    const active = options.getActive();
    let index = active ? items.findIndex(item => item.id === active.id) : -1;
    if (index < 0) index = 0;
    const current = items[index]!;

    const moveTo = (nextIndex: number): void => {
      const item = items[nextIndex];
      if (!item) return;
      event.preventDefault();
      focusItem(item, item.kind === 'file');
    };

    switch (event.key) {
      case 'ArrowUp':
        moveTo(Math.max(0, index - 1));
        return;
      case 'ArrowDown':
        moveTo(Math.min(items.length - 1, index + 1));
        return;
      case 'Home': {
        const firstFile = items.findIndex(item => item.kind === 'file');
        moveTo(firstFile >= 0 ? firstFile : 0);
        return;
      }
      case 'End': {
        const lastFile = items.length - 1 - [...items].reverse().findIndex(item => item.kind === 'file');
        moveTo(items.some(item => item.kind === 'file') ? lastFile : items.length - 1);
        return;
      }
      case 'ArrowRight': {
        if (current.kind !== 'dir') return;
        event.preventDefault();
        if (current.collapsed) {
          options.onToggleDir(current);
          options.onActiveChange?.(current);
          sync();
          return;
        }
        const next = items[index + 1];
        if (next && next.depth > current.depth) {
          focusItem(next, next.kind === 'file');
        }
        return;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        if (current.kind === 'dir' && !current.collapsed) {
          options.onToggleDir(current);
          options.onActiveChange?.(current);
          sync();
          return;
        }
        for (let i = index - 1; i >= 0; i -= 1) {
          const candidate = items[i]!;
          if (candidate.kind === 'dir' && candidate.depth < current.depth) {
            focusItem(candidate, false);
            return;
          }
        }
        return;
      }
      case 'Enter':
      case ' ':
      case 'Spacebar': {
        event.preventDefault();
        if (current.kind === 'dir') {
          options.onToggleDir(current);
          options.onActiveChange?.(current);
          sync();
        } else {
          options.onSelectFile(current);
          sync();
        }
        return;
      }
      case 'ContextMenu': {
        if (current.kind !== 'file') return;
        event.preventDefault();
        const row = options.getRowElement(current);
        const rect = row?.getBoundingClientRect();
        const synthetic = {
          clientX: (rect?.left ?? 0) + 12,
          clientY: (rect?.bottom ?? 0) || (rect?.top ?? 0),
          preventDefault: () => {},
          stopPropagation: () => {},
        } as unknown as MouseEvent;
        options.onContextMenu(synthetic, current);
        return;
      }
      default:
        break;
    }
    if (event.shiftKey && event.key === 'F10') {
      if (current.kind !== 'file') return;
      event.preventDefault();
      const row = options.getRowElement(current);
      const rect = row?.getBoundingClientRect();
      const synthetic = {
        clientX: (rect?.left ?? 0) + 12,
        clientY: (rect?.bottom ?? 0) || (rect?.top ?? 0),
        preventDefault: () => {},
        stopPropagation: () => {},
      } as unknown as MouseEvent;
      options.onContextMenu(synthetic, current);
    }
  };

  return { onKeydown, sync };
}
