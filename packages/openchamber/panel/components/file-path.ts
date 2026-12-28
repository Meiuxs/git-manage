/**
 * 变更文件路径的分层展示（文件名优先 + 目录路径弱化后置）
 *
 * 列表（扁平）模式下完整相对路径会让长目录挤掉文件名，
 * 这里统一把路径拆成主文本（文件名）与次要信息（目录）两部分：
 * - 文件名使用主文本色，空间不足时最后才允许自身尾部省略；
 * - 目录路径弱化后置，空间不足时优先截断/隐藏；
 * - 完整相对路径由调用方挂在行或容器的 `title` 上，悬停/聚焦时查看。
 *
 * 树状模式已用目录层级表达路径，调用方传 `showDir: false` 只渲染文件名。
 */

/** 路径拆分结果 */
export interface FilePathParts {
  /** 文件名（basename） */
  fileName: string;
  /** 目录路径（相对路径，不含末尾斜杠；根目录为空串） */
  dirPath: string;
}

/**
 * 把文件路径拆成文件名与目录
 * @param path - 相对或绝对路径（兼容 `/` 与 `\` 分隔）
 * @returns 文件名与目录路径
 */
export function splitFilePath(path: string): FilePathParts {
  const trimmed = path.replace(/[/\\]+$/, '');
  const normalized = trimmed || path;
  const slash = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (slash < 0) return { fileName: normalized, dirPath: '' };
  const fileName = normalized.slice(slash + 1);
  const dirPath = normalized.slice(0, slash);
  if (!fileName) return { fileName: normalized, dirPath: '' };
  return { fileName, dirPath };
}

/** 路径元素渲染选项 */
export interface FilePathElementOptions {
  /** 外层容器 class（默认 `gm-file-diff-path`） */
  className?: string;
  /** 文件名后缀（如大窗口同名文件所在侧标记） */
  suffix?: string;
  /** 是否展示弱化目录（默认展示；树状模式目录已由层级表达时传 false） */
  showDir?: boolean;
  /** 原样展示为单段文本（如重命名 `old → new` 标签不拆目录） */
  raw?: boolean;
}

/**
 * 用文件名 + 弱化目录填充已有容器（会清空旧内容）
 * @param container - 承载路径的容器
 * @param path - 完整相对路径或原样标签
 * @param options - 渲染选项
 */
export function fillFilePathElement(
  container: HTMLElement,
  path: string,
  options: FilePathElementOptions = {},
): void {
  container.textContent = '';
  const raw = options.raw === true;
  const parts = raw ? { fileName: path, dirPath: '' } : splitFilePath(path);
  const nameEl = document.createElement('span');
  nameEl.className = 'gm-file-path-name';
  nameEl.textContent = `${parts.fileName}${options.suffix ?? ''}`;
  container.appendChild(nameEl);
  if (!raw && options.showDir !== false && parts.dirPath) {
    const dirEl = document.createElement('span');
    dirEl.className = 'gm-file-path-dir';
    dirEl.textContent = parts.dirPath;
    container.appendChild(dirEl);
  }
}

/**
 * 创建路径容器元素
 * @param path - 完整相对路径或原样标签
 * @param options - 渲染选项
 * @returns 带 `gm-file-diff-path` 等语义 class 的容器
 */
export function createFilePathElement(
  path: string,
  options: FilePathElementOptions = {},
): HTMLElement {
  const element = document.createElement('span');
  element.className = options.className ?? 'gm-file-diff-path';
  fillFilePathElement(element, path, options);
  return element;
}
