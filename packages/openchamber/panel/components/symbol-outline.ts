/**
 * 差异内容符号大纲（函数 / 方法 / 类型快速跳转）
 *
 * 从当前差异行提取新版本侧的声明符号（删除行不参与），按语言识别
 * TypeScript/JavaScript、Python、Java/Kotlin/C#、Go、Rust 以及通用 C 风格函数，
 * 点击后滚动到对应新行并短暂高亮。
 */

import { html } from '../html';
import { getIcon } from '../icons';
import { t } from '../i18n';
import type { DiffLine } from '../state';
import { showDropdownMenu } from './dropdown-menu';

/** 符号类别 */
export type DiffSymbolKind =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'struct'
  | 'trait';

/** 提取出的一个符号 */
export interface DiffSymbol {
  /** 符号名称 */
  name: string;
  /** 符号类别 */
  kind: DiffSymbolKind;
  /** 新版本行号（1 起） */
  line: number;
}

/** 控制流关键字：避免把 if/for/while 等当成方法声明 */
const CONTROL_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'return',
  'sizeof', 'typeof', 'new', 'super', 'this', 'else', 'do', 'try', 'finally',
  'using', 'lock', 'foreach', 'when', 'match',
]);

/** 语言家族 */
type LanguageFamily = 'ts' | 'python' | 'jvm' | 'go' | 'rust' | 'c';

/** 根据文件扩展名判定语言家族 */
function languageOf(filePath: string): LanguageFamily {
  const clean = filePath.split(/[?#]/)[0] ?? filePath;
  const dot = clean.lastIndexOf('.');
  const ext = dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
  if (ext === 'ts' || ext === 'tsx' || ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs' || ext === 'mts' || ext === 'cts') return 'ts';
  if (ext === 'py' || ext === 'pyw') return 'python';
  if (ext === 'java' || ext === 'kt' || ext === 'kts' || ext === 'cs' || ext === 'scala' || ext === 'groovy') return 'jvm';
  if (ext === 'go') return 'go';
  if (ext === 'rs') return 'rust';
  return 'c';
}

/** 单行识别结果 */
interface SymbolMatch {
  name: string;
  kind: DiffSymbolKind;
}

/** 识别 TypeScript / JavaScript 声明 */
function matchTs(content: string): SymbolMatch | null {
  let m = content.match(/^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class)\s+([A-Za-z_$][\w$]*)/);
  if (m) return { kind: 'class', name: m[2]! };
  m = content.match(/^\s*(?:export\s+)?(?:declare\s+)?(interface)\s+([A-Za-z_$][\w$]*)/);
  if (m) return { kind: 'interface', name: m[2]! };
  m = content.match(/^\s*(?:export\s+)?(?:declare\s+)?(enum)\s+([A-Za-z_$][\w$]*)/);
  if (m) return { kind: 'enum', name: m[2]! };
  m = content.match(/^\s*(?:export\s+)?(?:declare\s+)?(type)\s+([A-Za-z_$][\w$]*)\s*(?:<|=)/);
  if (m) return { kind: 'type', name: m[2]! };
  m = content.match(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function)\s*\*?\s*([A-Za-z_$][\w$]*)/);
  if (m) return { kind: 'function', name: m[2]! };
  // const foo = (...) => / const foo = function
  m = content.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|function\b)/);
  if (m) return { kind: 'function', name: m[1]! };
  // 方法：public/private/static/async/get/set 等修饰符 + 名称(...) [returnType] {
  m = content.match(/^\s*(?:(?:public|private|protected|static|async|readonly|abstract|override|get|set|declare)\s+)*(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^{}]+)?\s*\{/);
  if (m && !CONTROL_KEYWORDS.has(m[1]!)) return { kind: 'method', name: m[1]! };
  return null;
}

/** 识别 Python 声明 */
function matchPython(content: string): SymbolMatch | null {
  let m = content.match(/^\s*(?:async\s+)?(def)\s+([A-Za-z_]\w*)\s*\(/);
  if (m) return { kind: 'function', name: m[2]! };
  m = content.match(/^\s*(class)\s+([A-Za-z_]\w*)/);
  if (m) return { kind: 'class', name: m[2]! };
  return null;
}

/** 识别 Java / Kotlin / C# 声明 */
function matchJvm(content: string): SymbolMatch | null {
  let m = content.match(/^\s*(?:(?:public|private|protected|internal|open|final|abstract|sealed|data|static|export|default)\s+)*(class|interface|enum|record|object)\s+([A-Za-z_$][\w$]*)/);
  if (m) {
    const kindMap: Record<string, DiffSymbolKind> = {
      class: 'class', interface: 'interface', enum: 'enum', record: 'class', object: 'class',
    };
    return { kind: kindMap[m[1]!] ?? 'class', name: m[2]! };
  }
  // Kotlin fun
  m = content.match(/^\s*(?:(?:public|private|protected|internal|override|open|suspend|inline|operator|tailrec|infix|external|actual|expect)\s+)*fun\s+(?:<[^>]+>\s*)?([A-Za-z_$][\w$]*)\s*\(/);
  if (m) return { kind: 'function', name: m[1]! };
  // 带返回类型的方法
  m = content.match(/^\s*(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|default|override|suspend|async|open|inline|operator|external|virtual|sealed)\s+)*(?:[\w$<>\[\],.?]+\s+)+([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?:throws\s+[\w.,\s]+)?\{/);
  if (m && !CONTROL_KEYWORDS.has(m[1]!)) return { kind: 'method', name: m[1]! };
  // 构造器：ClassName(...) { 或 public ClassName(...) {
  m = content.match(/^\s*(?:(?:public|private|protected|internal)\s+)?([A-Z][\w$]*)\s*\([^;]*\)\s*(?:throws\s+[\w.,\s]+)?\{/);
  if (m && !CONTROL_KEYWORDS.has(m[1]!)) return { kind: 'method', name: m[1]! };
  return null;
}

/** 识别 Go 声明 */
function matchGo(content: string): SymbolMatch | null {
  let m = content.match(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/);
  if (m) return { kind: 'function', name: m[1]! };
  m = content.match(/^\s*type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/);
  if (m) return { kind: m[2] === 'interface' ? 'interface' : 'struct', name: m[1]! };
  return null;
}

/** 识别 Rust 声明 */
function matchRust(content: string): SymbolMatch | null {
  let m = content.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*)/);
  if (m) return { kind: 'function', name: m[1]! };
  m = content.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(struct)\s+([A-Za-z_]\w*)/);
  if (m) return { kind: 'struct', name: m[2]! };
  m = content.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(enum)\s+([A-Za-z_]\w*)/);
  if (m) return { kind: 'enum', name: m[2]! };
  m = content.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(trait)\s+([A-Za-z_]\w*)/);
  if (m) return { kind: 'trait', name: m[2]! };
  m = content.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:impl)\s+(?:<[^>]+>\s+)?(?:[\w:]+\s+for\s+)?([A-Za-z_]\w*)/);
  if (m) return { kind: 'class', name: m[1]! };
  return null;
}

/** 识别 C / C++ 及未知扩展名函数声明（宽松回退） */
function matchC(content: string): SymbolMatch | null {
  let m = content.match(/^\s*(?:template\s*<[^>]*>\s*)?(class|struct|enum|interface)\s+([A-Za-z_]\w*)/);
  if (m) {
    const kind: DiffSymbolKind = m[1] === 'struct' ? 'struct' : m[1] === 'enum' ? 'enum' : m[1] === 'interface' ? 'interface' : 'class';
    return { kind, name: m[2]! };
  }
  // C 风格函数定义（可选返回类型 + 名称(...) + {）
  m = content.match(/^\s*(?:(?:static|inline|virtual|explicit|constexpr|extern|async|public|private|protected)\s+)*(?:[\w:<>,*&~\[\]\s]+\s+)?([A-Za-z_~]\w*)\s*\([^;]*\)\s*(?:const\s*)?(?:noexcept\s*)?\{/);
  if (m && !CONTROL_KEYWORDS.has(m[1]!)) return { kind: 'function', name: m[1]! };
  // 未知语言常见关键字回退
  m = content.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/);
  if (m) return { kind: 'function', name: m[1]! };
  m = content.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/);
  if (m) return { kind: 'function', name: m[1]! };
  return null;
}

/** 按语言族识别单行符号 */
function matchSymbol(filePath: string, content: string): SymbolMatch | null {
  switch (languageOf(filePath)) {
    case 'ts': return matchTs(content);
    case 'python': return matchPython(content);
    case 'jvm': return matchJvm(content);
    case 'go': return matchGo(content);
    case 'rust': return matchRust(content);
    default: return matchC(content);
  }
}

/**
 * 从差异行提取新版本侧符号
 * @param filePath 当前文件路径（用于判定语言）
 * @param lines 当前差异行
 * @returns 按行号排序的符号列表
 */
export function extractDiffSymbols(filePath: string, lines: DiffLine[]): DiffSymbol[] {
  const symbols: DiffSymbol[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.type === 'delete' || line.newLine === undefined) continue;
    const matched = matchSymbol(filePath, line.content);
    if (!matched) continue;
    const key = `${line.newLine}:${matched.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    symbols.push({ name: matched.name, kind: matched.kind, line: line.newLine });
  }
  symbols.sort((a, b) => a.line - b.line);
  return symbols;
}

/** 符号跳转控件配置 */
export interface DiffSymbolControlOptions {
  /** 当前文件路径 */
  getPath: () => string | null;
  /** 当前展示的差异行 */
  getLines: () => DiffLine[];
  /** 当前差异内容容器 */
  getContent: () => HTMLElement | null;
}

/** 符号跳转控件句柄 */
export interface DiffSymbolControlHandle {
  /** 触发符号大纲菜单的图标按钮 */
  element: HTMLButtonElement;
  /** 关闭已打开菜单与清理定时器 */
  dispose: () => void;
}

/**
 * 创建符号跳转图标按钮 + 符号下拉菜单
 * @param options 当前文件与差异行读取回调
 * @returns 控件句柄
 */
export function createDiffSymbolControl(options: DiffSymbolControlOptions): DiffSymbolControlHandle {
  const element = html`
    <button type="button" class="gm-file-diff-iconbtn gm-diff-symbols-btn" data-action="symbol-jump"
      aria-haspopup="menu" aria-expanded="false"
      title="${t('file.symbols')}" aria-label="${t('file.symbols')}">${getIcon('symbols')}</button>
  ` as HTMLButtonElement;

  let closeMenu: (() => void) | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;

  const clearHighlightTimer = (): void => {
    if (highlightTimer !== null) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
  };

  const jumpToLine = (line: number): void => {
    const content = options.getContent();
    if (!content) return;
    const row = content.querySelector<HTMLElement>(`[data-new-line="${line}"]`);
    if (!row) return;
    clearHighlightTimer();
    content.querySelectorAll('.gm-diff-symbol-target').forEach(el => el.classList.remove('gm-diff-symbol-target'));
    row.classList.add('gm-diff-symbol-target');
    row.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    highlightTimer = setTimeout(() => {
      row.classList.remove('gm-diff-symbol-target');
      highlightTimer = null;
    }, 1600);
  };

  element.addEventListener('click', (event) => {
    event.stopPropagation();
    const path = options.getPath() ?? '';
    const symbols = extractDiffSymbols(path, options.getLines());
    const items = symbols.length > 0
      ? symbols.map((symbol, index) => ({
          id: `symbol:${index}`,
          label: t('file.symbolItem', { name: symbol.name, line: symbol.line }),
        }))
      : [{ id: 'symbols-empty', kind: 'group' as const, label: t('file.noSymbols') }];
    element.setAttribute('aria-expanded', 'true');
    closeMenu = showDropdownMenu(element, items, (id) => {
      if (!id.startsWith('symbol:')) return;
      const index = Number(id.slice('symbol:'.length));
      const symbol = symbols[index];
      if (symbol) jumpToLine(symbol.line);
    }, {
      onClose: () => {
        element.setAttribute('aria-expanded', 'false');
        closeMenu = null;
      },
    });
  });

  return {
    element,
    dispose: () => {
      clearHighlightTimer();
      closeMenu?.();
      closeMenu = null;
    },
  };
}
