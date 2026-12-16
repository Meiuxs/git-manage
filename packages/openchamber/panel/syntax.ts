/**
 * 轻量语法高亮 tokeniser（自带实现，不引入第三方依赖）
 *
 * 两套入口：
 * - tokenize(line)：diff 预览沿用的单行 tokeniser（JS/TS 风格）
 * - highlightLines(lines, language)：文本查看/编辑对话框使用的多语言高亮，
 *   按文件路径自动识别语言，并维护块注释、多行字符串等跨行状态
 *
 * 颜色全部走 styles.css 的 --gm-syntax-* 变量（映射宿主 --oc-syntax-*），
 * 因此高亮会随 OpenChamber 主题明暗自动适配；未知内容一律落到普通文本，
 * 保证任何输入都不会崩溃或吞字符。
 */

/** token 语义类别；plain 为不着色的普通文本 */
export type SyntaxKind =
  | 'keyword'
  | 'string'
  | 'number'
  | 'function'
  | 'type'
  | 'comment'
  | 'variable'
  | 'operator'
  | 'insert'
  | 'delete'
  | 'meta'
  | 'plain';

/** 一个 token：原文片段 + 类别 */
export interface SyntaxToken {
  text: string;
  kind: SyntaxKind;
}

/**
 * 常见关键字集合（跨多语言的粗粒度覆盖：JS/TS/Java/Go/Python/SQL 等）
 * 用于把标识符识别为关键字或普通变量
 */
const KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue',
  'return', 'function', 'const', 'let', 'var', 'class', 'extends', 'implements', 'new',
  'this', 'super', 'import', 'export', 'from', 'as', 'async', 'await', 'try', 'catch',
  'finally', 'throw', 'typeof', 'instanceof', 'in', 'of', 'void', 'delete', 'yield',
  'public', 'private', 'protected', 'static', 'final', 'readonly', 'abstract', 'interface',
  'type', 'enum', 'package', 'namespace', 'def', 'elif', 'except', 'lambda', 'pass',
  'with', 'global', 'nonlocal', 'raise', 'select', 'from', 'where', 'insert', 'update',
  'set', 'values', 'into', 'join', 'on', 'group', 'order', 'by', 'limit', 'null',
  'undefined', 'true', 'false', 'True', 'False', 'None', 'self', 'fn', 'struct', 'impl',
  'match', 'mod', 'use', 'pub', 'crate', 'mut', 'ref', 'let',
]);

/**
 * 常见内建/基础类型名：大写开头的标识符视为类型（Class 风格），
 * 之外再并入这些基础类型关键字
 */
const BASE_TYPES = new Set([
  'string', 'number', 'boolean', 'object', 'symbol', 'bigint', 'any', 'unknown', 'never',
  'void', 'int', 'float', 'double', 'char', 'byte', 'short', 'long', 'bool', 'uint',
  'str', 'list', 'dict', 'tuple', 'map', 'slice', 'chan', 'error', 'result', 'option',
]);

/**
 * 判断一个标识符是否应视为「类型」：大写开头（Class 风格）或在基础类型表里
 * @param word 标识符
 * @returns 是否视为类型
 */
function isTypeWord(word: string): boolean {
  return /^[A-Z]/.test(word) || BASE_TYPES.has(word);
}

/**
 * 把一行代码文本切成 token 序列。
 * 单遍扫描，自顶向下匹配：注释 → 字符串 → 数字 → 标识符/关键字 → 操作符 → 其他。
 * @param line 单行代码文本（不含换行）
 * @returns token 数组，拼接它们的 text 可还原原行
 */
export function tokenize(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;

  /** 将 [start, end) 的文本作为指定类别的 token 收入 */
  const push = (start: number, end: number, kind: SyntaxKind): void => {
    if (end > start) tokens.push({ text: line.slice(start, end), kind });
  };

  while (i < line.length) {
    const ch = line[i]!;

    // 注释：// 到行尾
    if (ch === '/' && line[i + 1] === '/') {
      push(i, line.length, 'comment');
      break;
    }

    // 字符串：单引号 / 双引号 / 反引号（含转义）
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') { j += 2; continue; }
        if (line[j] === quote) { j += 1; break; }
        j += 1;
      }
      push(i, j, 'string');
      i = j;
      continue;
    }

    // 数字：整数/小数/科学计数/进制前缀
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < line.length && /[0-9a-fA-FxXoObBeE._+-]/.test(line[j]!)) {
        // 避免把 1+1 的 + 吞进数字：仅在 e/E 后的 +-/ 才续数字
        const c = line[j]!;
        if ((c === '+' || c === '-') && !/[eE]/.test(line[j - 1] ?? '')) break;
        j += 1;
      }
      push(i, j, 'number');
      i = j;
      continue;
    }

    // 标识符 / 关键字 / 类型 / 函数
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < line.length && /[A-Za-z0-9_$]/.test(line[j]!)) j += 1;
      const word = line.slice(i, j);
      // 函数：后面紧跟 ( 视为函数调用/定义
      const nextNonSpace = line.slice(j).match(/^\s*\(/);
      let kind: SyntaxKind;
      // 大写开头视为类型/类名优先（含 new Foo() 构造器），其次关键字，再次后跟括号的函数，其余为变量
      if (isTypeWord(word)) kind = 'type';
      else if (KEYWORDS.has(word)) kind = 'keyword';
      else if (nextNonSpace) kind = 'function';
      else kind = 'variable';
      push(i, j, kind);
      i = j;
      continue;
    }

    // 操作符：单字符或常见多字符运算符
    if (/[+\-*/%=<>!&|^~?:]/.test(ch)) {
      let j = i + 1;
      if (/[+\-*/%=<>!&|^~?]/.test(line[j] ?? '')) j += 1;
      push(i, j, 'operator');
      i = j;
      continue;
    }

    // 其他：括号/逗号/空白/标点等，作为普通文本收下（1 字符）
    push(i, i + 1, 'plain');
    i += 1;
  }

  return tokens;
}


/* ==========================================================================
 * 多语言自动识别与高亮（文本查看/编辑对话框）
 * ========================================================================== */

/** 支持自动识别与高亮的语言 */
export type LanguageId =
  | 'plaintext'
  | 'typescript'
  | 'javascript'
  | 'json'
  | 'css'
  | 'html'
  | 'xml'
  | 'markdown'
  | 'python'
  | 'shell'
  | 'yaml'
  | 'toml'
  | 'sql'
  | 'go'
  | 'rust'
  | 'java'
  | 'kotlin'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'ruby'
  | 'php'
  | 'swift'
  | 'lua'
  | 'diff'
  | 'dockerfile'
  | 'makefile';

/** 语言显示名（工具栏徽标用；plaintext 不展示徽标） */
const LANGUAGE_LABELS: Record<LanguageId, string> = {
  plaintext: 'Plain Text',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  css: 'CSS',
  html: 'HTML',
  xml: 'XML',
  markdown: 'Markdown',
  python: 'Python',
  shell: 'Shell',
  yaml: 'YAML',
  toml: 'TOML',
  sql: 'SQL',
  go: 'Go',
  rust: 'Rust',
  java: 'Java',
  kotlin: 'Kotlin',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  ruby: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  lua: 'Lua',
  diff: 'Diff',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
};

/** 扩展名 → 语言 */
const EXTENSION_LANGUAGES: Record<string, LanguageId> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', json5: 'json', webmanifest: 'json',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html', astro: 'html', xhtml: 'html',
  xml: 'xml', svg: 'xml', xsl: 'xml', xslt: 'xml', plist: 'xml',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  py: 'python', pyw: 'python', pyi: 'python',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', ksh: 'shell',
  yml: 'yaml', yaml: 'yaml',
  toml: 'toml', ini: 'toml', cfg: 'toml', conf: 'toml', properties: 'toml', env: 'toml',
  sql: 'sql', mysql: 'sql', pgsql: 'sql',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  cs: 'csharp',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby',
  php: 'php',
  swift: 'swift',
  lua: 'lua',
  diff: 'diff', patch: 'diff',
  dockerfile: 'dockerfile',
  mk: 'makefile', mak: 'makefile',
};

/** 特殊文件名（无扩展名）→ 语言 */
const FILENAME_LANGUAGES: Record<string, LanguageId> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  bsdmakefile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  '.bashrc': 'shell',
  '.bash_profile': 'shell',
  '.zshrc': 'shell',
  '.profile': 'shell',
  '.zprofile': 'shell',
  '.zshenv': 'shell',
};

/**
 * 内容嗅探：路径没有可用扩展名时，根据 shebang / 文件特征推断语言
 * @param content 文件内容
 * @returns 推断出的语言，无法判断返回 null
 */
function detectLanguageFromContent(content: string | undefined): LanguageId | null {
  if (!content) return null;
  const head = content.slice(0, 4096);
  const firstLine = head.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (firstLine.startsWith('#!')) {
    if (/\bpython[0-9.]*\b/.test(firstLine)) return 'python';
    if (/\b(?:node|deno|bun)\b/.test(firstLine)) return 'javascript';
    if (/\b(?:bash|sh|zsh|ksh)\b/.test(firstLine)) return 'shell';
    if (/\bruby\b/.test(firstLine)) return 'ruby';
    if (/\bphp\b/.test(firstLine)) return 'php';
    if (/\blua\b/.test(firstLine)) return 'lua';
  }
  const trimmed = head.trimStart();
  if (/^<\?xml\b/i.test(trimmed)) return 'xml';
  if (/^<!doctype html\b/i.test(trimmed)) return 'html';
  if (/^diff --git /m.test(head) || /^--- .+\r?\n\+\+\+ /m.test(head)) return 'diff';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    if (content.length <= 50000) {
      try {
        JSON.parse(content);
        return 'json';
      } catch {
        // 不是合法 JSON，继续按普通文本处理
      }
    }
  }
  return null;
}

/**
 * 根据文件路径（可附带内容）自动识别语言
 * @param pathOrName 文件路径或文件名
 * @param content 文件内容（仅在无法从路径判断时用于嗅探）
 * @returns 识别出的语言
 */
export function detectLanguage(pathOrName: string, content?: string): LanguageId {
  const raw = pathOrName.trim();
  const normalized = raw.split(/[?#]/)[0] ?? '';
  const base = (normalized.split(/[\\/]/).pop() ?? '').toLowerCase();
  if (base && FILENAME_LANGUAGES[base]) return FILENAME_LANGUAGES[base]!;
  if (base.startsWith('dockerfile.')) return 'dockerfile';
  if (base.startsWith('makefile.')) return 'makefile';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  if (ext && EXTENSION_LANGUAGES[ext]) return EXTENSION_LANGUAGES[ext]!;
  return detectLanguageFromContent(content) ?? 'plaintext';
}

/**
 * 语言显示名
 * @param language 语言 id
 * @returns 适合展示在工具栏上的名称
 */
export function languageLabel(language: LanguageId): string {
  return LANGUAGE_LABELS[language];
}

/** 把空格分隔的关键字串转成 Set；SQL 等语言统一转小写 */
function words(text: string, lower = false): Set<string> {
  const list = text.trim().split(/\s+/).filter(Boolean);
  return new Set(lower ? list.map(word => word.toLowerCase()) : list);
}

/** 跨行扫描状态：块注释、多行字符串、HTML 内嵌脚本/样式、Markdown 代码围栏 */
interface ScanState {
  pendingKind: 'comment' | 'string' | null;
  pendingEnd: string | null;
  rawTag: 'script' | 'style' | null;
  embedded: ScanState | null;
  fenceChar: string | null;
  fenceLength: number;
  fenceLanguage: LanguageId;
  fenceState: ScanState | null;
}

/**
 * 创建新的跨行扫描状态
 * @returns 初始状态
 */
function createScanState(): ScanState {
  return {
    pendingKind: null,
    pendingEnd: null,
    rawTag: null,
    embedded: null,
    fenceChar: null,
    fenceLength: 0,
    fenceLanguage: 'plaintext',
    fenceState: null,
  };
}

/** 通用语言配置 */
interface GenericConfig {
  keywords: Set<string>;
  types?: Set<string>;
  lineComments: string[];
  blockComments?: Array<[string, string]>;
  quotes?: string[];
  tripleQuotes?: string[];
  multilineBacktick?: boolean;
  doubledQuoteEscape?: boolean;
  caseInsensitive?: boolean;
  hashCommentNeedsSpace?: boolean;
  dollarVariables?: boolean;
  hexColors?: boolean;
  atKeywords?: boolean;
  atPrefixKind?: SyntaxKind;
  macroBang?: boolean;
  keyColon?: boolean;
  keyEquals?: boolean;
  capitalizedAsType?: boolean;
}

/** 基础 C 系注释与引号 */
const C_COMMENTS: Pick<GenericConfig, 'lineComments' | 'blockComments' | 'quotes'> = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  quotes: ['"', "'"],
};

/** 各语言关键字与扫描选项 */
const LANGUAGE_CONFIGS: Partial<Record<LanguageId, GenericConfig>> = {};

/** 给语言注册通用配置 */
function registerConfig(language: LanguageId, config: GenericConfig): void {
  LANGUAGE_CONFIGS[language] = config;
}

// JavaScript / TypeScript
const JS_KEYWORDS = words(
  'break case catch class const continue debugger default delete do else export extends finally '
  + 'for function if import in instanceof let new return super switch this throw try typeof var '
  + 'void while with yield async await of from as static get set true false null undefined',
);
const JS_TYPES = words('string number boolean object symbol bigint any unknown never void');
/** JS 系 @ 前缀：装饰器或 CSS 规则 */
const JS_BASE: GenericConfig = {
  ...C_COMMENTS,
  keywords: JS_KEYWORDS,
  types: JS_TYPES,
  quotes: ['"', "'", '`'],
  multilineBacktick: true,
  atPrefixKind: 'function',
};
registerConfig('javascript', JS_BASE);
const TS_KEYWORDS = new Set(JS_KEYWORDS);
for (const extra of [
  'interface', 'type', 'enum', 'namespace', 'declare', 'abstract', 'implements',
  'private', 'protected', 'public', 'readonly', 'override', 'satisfies', 'keyof',
  'infer', 'is', 'asserts', 'unique', 'global', 'out',
]) TS_KEYWORDS.add(extra);
registerConfig('typescript', { ...JS_BASE, keywords: TS_KEYWORDS });
registerConfig('json', {
  lineComments: [],
  quotes: ['"'],
  keywords: words('true false null'),
  capitalizedAsType: false,
});

// CSS
registerConfig('css', {
  lineComments: [],
  blockComments: [['/*', '*/']],
  quotes: ['"', "'"],
  hexColors: true,
  atKeywords: true,
  keywords: words(
    'important auto none inherit initial unset revert block inline flex grid contents hidden visible '
    + 'absolute relative fixed sticky static bold italic normal nowrap wrap pointer default solid dashed '
    + 'dotted transparent currentColor center left right top bottom',
  ),
  capitalizedAsType: false,
});

// Python
registerConfig('python', {
  lineComments: ['#'],
  quotes: ['"', "'"],
  tripleQuotes: ['"""', "'''"],
  keywords: words(
    'False None True and as assert async await break class continue def del elif else except '
    + 'finally for from global if import in is lambda nonlocal not or pass raise return try while '
    + 'with yield match case',
  ),
  types: words(
    'int float str bool list dict set tuple frozenset bytes bytearray complex object range memoryview type Exception',
  ),
  atPrefixKind: 'function',
  capitalizedAsType: true,
});

// Shell
registerConfig('shell', {
  lineComments: ['#'],
  hashCommentNeedsSpace: true,
  quotes: ['"', "'", '`'],
  keywords: words(
    'if then else elif fi for in do done while until case esac function select time return exit '
    + 'break continue export local readonly declare typeset unset shift source alias unalias set '
    + 'eval exec trap test true false echo printf read cd pwd',
  ),
  dollarVariables: true,
  capitalizedAsType: false,
});

// YAML / TOML
registerConfig('yaml', {
  lineComments: ['#'],
  hashCommentNeedsSpace: true,
  quotes: ['"', "'"],
  keywords: words('true false null yes no on off'),
  keyColon: true,
  capitalizedAsType: false,
});
registerConfig('toml', {
  lineComments: ['#'],
  hashCommentNeedsSpace: true,
  quotes: ['"', "'"],
  tripleQuotes: ['"""', "'''"],
  keywords: words('true false inf nan'),
  keyEquals: true,
  capitalizedAsType: false,
});

// SQL
registerConfig('sql', {
  lineComments: ['--'],
  blockComments: [['/*', '*/']],
  quotes: ['"', "'"],
  doubledQuoteEscape: true,
  caseInsensitive: true,
  keywords: words(
    'select from where insert into values update set delete create table alter drop index view '
    + 'join left right inner outer full cross on as and or not null is in like between exists group '
    + 'by order having limit offset union all distinct case when then else end primary key foreign '
    + 'references default unique check constraint begin commit rollback transaction truncate except '
    + 'intersect with returning asc desc if replace trigger procedure function',
    true,
  ),
  types: words(
    'integer int varchar char text boolean bool date timestamp decimal numeric float double real '
    + 'bigint smallint serial uuid json jsonb blob time interval',
    true,
  ),
  capitalizedAsType: false,
});

// Go
registerConfig('go', {
  ...C_COMMENTS,
  keywords: words(
    'break default func interface select case defer go map struct chan else goto package switch '
    + 'const fallthrough if range type continue for import return var true false iota nil',
  ),
  types: words(
    'bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string '
    + 'uint uint8 uint16 uint32 uint64 uintptr any comparable',
  ),
  quotes: ['"', "'", '`'],
  multilineBacktick: true,
  capitalizedAsType: true,
});

// Rust
registerConfig('rust', {
  ...C_COMMENTS,
  keywords: words(
    'as async await break const continue crate dyn else enum extern false fn for if impl in let '
    + 'loop match mod move mut pub ref return self Self static struct super trait true type unsafe '
    + 'use where while',
  ),
  types: words(
    'i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option '
    + 'Result Box Rc Arc Cell RefCell HashMap HashSet BTreeMap',
  ),
  macroBang: true,
  capitalizedAsType: true,
});

// Java / Kotlin
registerConfig('java', {
  ...C_COMMENTS,
  keywords: words(
    'abstract assert break case catch continue default do else enum extends final finally for goto '
    + 'if implements import instanceof interface native new package private protected public return '
    + 'static strictfp super switch synchronized this throw throws transient try volatile while var '
    + 'record sealed permits yield true false null',
  ),
  types: words('boolean byte char double float int long short void'),
  atPrefixKind: 'function',
  capitalizedAsType: true,
});
registerConfig('kotlin', {
  ...C_COMMENTS,
  keywords: words(
    'as break class continue do else false for fun if in interface is null object package return '
    + 'super this throw true try typealias typeof val var when while by catch constructor delegate '
    + 'dynamic field file finally get import init param property receiver set setparam where actual '
    + 'abstract annotation companion const crossinline data enum expect external final infix inline '
    + 'inner internal lateinit noinline open operator out override private protected public reified '
    + 'sealed suspend tailrec vararg',
  ),
  types: words(
    'Int Long Short Byte Float Double Boolean Char String Unit Any Nothing List Map Set Array Pair Triple',
  ),
  atPrefixKind: 'function',
  capitalizedAsType: true,
});

// C / C++ / C#
registerConfig('c', {
  ...C_COMMENTS,
  keywords: words(
    'auto break case const continue default do else enum extern for goto if inline register '
    + 'restrict return sizeof static struct switch typedef union unsigned volatile while',
  ),
  types: words('char double float int long short signed unsigned void size_t'),
  capitalizedAsType: true,
});
registerConfig('cpp', {
  ...C_COMMENTS,
  keywords: words(
    'alignas alignof and and_eq asm auto bitand bitor break case catch class compl concept const '
    + 'consteval constexpr constinit const_cast continue co_await co_return co_yield decltype '
    + 'default delete do dynamic_cast else enum explicit export extern false final for friend goto '
    + 'if inline mutable namespace new noexcept not not_eq nullptr operator or or_eq override '
    + 'private protected public reinterpret_cast requires return sizeof static static_assert '
    + 'static_cast struct switch template this thread_local throw true try typedef typeid typename '
    + 'union using virtual volatile while xor xor_eq',
  ),
  types: words(
    'bool char char8_t char16_t char32_t double float int long short signed unsigned void wchar_t '
    + 'size_t string vector map set',
  ),
  capitalizedAsType: true,
});
registerConfig('csharp', {
  ...C_COMMENTS,
  keywords: words(
    'abstract as base break case catch checked class const continue default delegate do else enum '
    + 'event explicit extern false finally fixed for foreach goto if implicit in interface internal '
    + 'is lock namespace new null operator out override params private protected public readonly '
    + 'ref return sealed sizeof stackalloc static struct switch this throw true try typeof uint '
    + 'ulong unchecked unsafe ushort using virtual volatile while async await var record init with '
    + 'yield get set value',
  ),
  types: words(
    'bool byte char decimal double float int long object sbyte short string uint ulong ushort void',
  ),
  capitalizedAsType: true,
});

// Ruby / PHP / Swift / Lua
registerConfig('ruby', {
  lineComments: ['#'],
  quotes: ['"', "'", '`'],
  keywords: words(
    'alias and begin break case class def defined? do else elsif end ensure false for if in module '
    + 'next nil not or redo rescue retry return self super then true undef unless until when while '
    + 'yield require require_relative attr_accessor attr_reader attr_writer include extend',
  ),
  capitalizedAsType: true,
});
registerConfig('php', {
  lineComments: ['//', '#'],
  hashCommentNeedsSpace: true,
  blockComments: [['/*', '*/']],
  quotes: ['"', "'", '`'],
  keywords: words(
    'abstract and array as break callable case catch class clone const continue declare default '
    + 'die do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum '
    + 'extends final finally fn for foreach function global goto if implements include include_once '
    + 'instanceof insteadof interface isset list match namespace new or print private protected '
    + 'public readonly require require_once return static switch throw trait try unset use var '
    + 'while xor yield true false null async await',
  ),
  dollarVariables: true,
  capitalizedAsType: true,
});
registerConfig('swift', {
  ...C_COMMENTS,
  keywords: words(
    'associatedtype class deinit enum extension fileprivate func import init inout internal let '
    + 'open operator private precedencegroup protocol public rethrows static struct subscript '
    + 'typealias var break case catch continue default defer do else fallthrough for guard if in '
    + 'repeat return throw switch where while as false is nil self Self super throw throws true '
    + 'try async await some any',
  ),
  types: words(
    'Int String Double Float Bool Character Array Dictionary Set Optional Void Any UInt Int64 Int32',
  ),
  capitalizedAsType: true,
});
registerConfig('lua', {
  lineComments: ['--'],
  blockComments: [['--[[', ']]']],
  quotes: ['"', "'"],
  keywords: words(
    'and break do else elseif end false for function goto if in local nil not or repeat return '
    + 'then true until while',
  ),
  capitalizedAsType: false,
});

// Dockerfile / Makefile
registerConfig('dockerfile', {
  lineComments: ['#'],
  hashCommentNeedsSpace: true,
  quotes: ['"', "'"],
  caseInsensitive: true,
  keywords: words(
    'from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild '
    + 'stopsignal healthcheck shell as',
    true,
  ),
  dollarVariables: true,
  capitalizedAsType: false,
});
registerConfig('makefile', {
  lineComments: ['#'],
  quotes: ['"', "'"],
  keywords: words(
    'include -include sinclude define endef ifeq ifneq ifdef ifndef else endif export unexport '
    + 'override private undefine vpath',
  ),
  dollarVariables: true,
  capitalizedAsType: false,
});

/** 取语言的通用配置（html/xml/markdown/diff/plaintext 走专用扫描器） */
function getGenericConfig(language: LanguageId): GenericConfig {
  return LANGUAGE_CONFIGS[language] ?? {
    lineComments: [],
    keywords: new Set<string>(),
  };
}

/** 是否可作为标识符开头 */
function isIdentStart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_$]/.test(ch);
}

/** 是否可作为标识符续写字符 */
function isIdentPart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

/** 合并相邻 plain token，避免编辑器高亮产生过多空 span */
function pushToken(tokens: SyntaxToken[], text: string, kind: SyntaxKind): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (kind === 'plain' && last && last.kind === 'plain') {
    tokens[tokens.length - 1] = { text: last.text + text, kind: 'plain' };
    return;
  }
  tokens.push({ text, kind });
}

/**
 * 通用逐行扫描：注释、字符串、数字、标识符/关键字、变量、操作符
 * @param line 单行文本
 * @param config 语言配置
 * @param state 跨行状态（会就地更新）
 * @returns token 列表
 */
function scanGenericLine(line: string, config: GenericConfig, state: ScanState): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const push = (start: number, end: number, kind: SyntaxKind): void => {
    if (end > start) pushToken(tokens, line.slice(start, end), kind);
  };
  let i = 0;

  // 续接上一行未结束的块注释 / 多行字符串
  if (state.pendingKind && state.pendingEnd) {
    const close = state.pendingEnd;
    const idx = line.indexOf(close);
    if (idx === -1) {
      push(0, line.length, state.pendingKind);
      return tokens;
    }
    push(0, idx + close.length, state.pendingKind);
    i = idx + close.length;
    state.pendingKind = null;
    state.pendingEnd = null;
  }

  // YAML / TOML 行首键名（所属值继续按普通语法扫描）
  if (i === 0 && (config.keyColon || config.keyEquals)) {
    const match = /^([ \t]*(?:-[ \t]+)?)((?:"[^"\n]*"|'[^'\n]*'|[A-Za-z0-9_./-]+))([ \t]*)([:=])/.exec(line);
    if (match) {
      const lead = match[1] ?? '';
      const key = match[2] ?? '';
      const spacing = match[3] ?? '';
      const sep = match[4] ?? '';
      const nextChar = line[match[0].length];
      const colonOk = sep === ':' && config.keyColon && (nextChar === undefined || /[ \t]/.test(nextChar));
      const equalsOk = sep === '=' && config.keyEquals;
      if (colonOk || equalsOk) {
        let pos = 0;
        push(pos, pos + lead.length, 'plain');
        pos += lead.length;
        push(pos, pos + key.length, /^["']/.test(key) ? 'string' : 'type');
        pos += key.length;
        push(pos, pos + spacing.length, 'plain');
        pos += spacing.length;
        push(pos, pos + 1, 'operator');
        i = pos + 1;
      }
    }
  }

  while (i < line.length) {
    const ch = line[i]!;

    // 行注释
    if (config.lineComments.length > 0) {
      let matched: string | null = null;
      for (const marker of config.lineComments) {
        if (!line.startsWith(marker, i)) continue;
        if (marker === '#' && config.hashCommentNeedsSpace) {
          const prev = i > 0 ? line[i - 1] : undefined;
          if (prev !== undefined && !/\s/.test(prev)) continue;
        }
        matched = marker;
        break;
      }
      if (matched) {
        push(i, line.length, 'comment');
        break;
      }
    }

    // 块注释
    if (config.blockComments) {
      let handled = false;
      for (const [open, close] of config.blockComments) {
        if (!line.startsWith(open, i)) continue;
        const closeIdx = line.indexOf(close, i + open.length);
        if (closeIdx === -1) {
          push(i, line.length, 'comment');
          state.pendingKind = 'comment';
          state.pendingEnd = close;
          handled = true;
          i = line.length;
          break;
        }
        const end = closeIdx + close.length;
        push(i, end, 'comment');
        i = end;
        handled = true;
        break;
      }
      if (handled) continue;
    }

    // 三引号多行字符串（Python / TOML）
    if (config.tripleQuotes) {
      let handled = false;
      for (const quote of config.tripleQuotes) {
        if (!line.startsWith(quote, i)) continue;
        const endIdx = line.indexOf(quote, i + quote.length);
        if (endIdx === -1) {
          push(i, line.length, 'string');
          state.pendingKind = 'string';
          state.pendingEnd = quote;
          handled = true;
          i = line.length;
          break;
        }
        const end = endIdx + quote.length;
        push(i, end, 'string');
        i = end;
        handled = true;
        break;
      }
      if (handled) continue;
    }

    // 字符串
    if (config.quotes?.includes(ch)) {
      const quote = ch;
      let j = i + 1;
      let closed = false;
      while (j < line.length) {
        if (line[j] === '\\') { j += 2; continue; }
        if (quote === "'" && config.doubledQuoteEscape && line[j] === "'" && line[j + 1] === "'") {
          j += 2;
          continue;
        }
        if (line[j] === quote) { j += 1; closed = true; break; }
        j += 1;
      }
      const end = Math.min(j, line.length);
      push(i, end, 'string');
      if (!closed && quote === '`' && config.multilineBacktick) {
        state.pendingKind = 'string';
        state.pendingEnd = '`';
        break;
      }
      i = end;
      continue;
    }

    // 变量引用：$VAR / ${VAR} / $(VAR) / $1
    if (config.dollarVariables && ch === '$') {
      let end = i + 1;
      if (line[end] === '{') {
        const closeIdx = line.indexOf('}', end + 1);
        end = closeIdx === -1 ? line.length : closeIdx + 1;
      } else if (line[end] === '(') {
        const closeIdx = line.indexOf(')', end + 1);
        end = closeIdx === -1 ? line.length : closeIdx + 1;
      } else if (isIdentStart(line[end])) {
        end += 1;
        while (isIdentPart(line[end])) end += 1;
      } else if (line[end] !== undefined && /[0-9@*?#!$-]/.test(line[end]!)) {
        end += 1;
      }
      push(i, end, 'type');
      i = end;
      continue;
    }

    // CSS 十六进制颜色
    if (config.hexColors && ch === '#') {
      const match = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])/.exec(line.slice(i));
      if (match) {
        push(i, i + match[0].length, 'number');
        i += match[0].length;
        continue;
      }
    }

    // CSS @规则
    if (config.atKeywords && ch === '@') {
      const match = /^@[A-Za-z-]+/.exec(line.slice(i));
      if (match) {
        push(i, i + match[0].length, 'keyword');
        i += match[0].length;
        continue;
      }
    }

    // 装饰器等 @ 前缀标识符
    if (config.atPrefixKind && ch === '@' && isIdentStart(line[i + 1])) {
      let j = i + 2;
      while (isIdentPart(line[j])) j += 1;
      push(i, j, config.atPrefixKind);
      i = j;
      continue;
    }

    // 数字
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(line[i + 1] ?? ''))) {
      const match = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?[\d_]+)?)/.exec(line.slice(i));
      if (match) {
        push(i, i + match[0].length, 'number');
        i += match[0].length;
        continue;
      }
    }

    // 标识符 / 关键字 / 类型 / 函数
    if (isIdentStart(ch)) {
      const start = i;
      let j = i + 1;
      while (isIdentPart(line[j])) j += 1;
      const word = line.slice(start, j);
      const lookup = config.caseInsensitive ? word.toLowerCase() : word;
      const afterDot = start > 0 && line[start - 1] === '.';
      let kind: SyntaxKind;
      if (!afterDot && config.keywords.has(lookup)) {
        kind = 'keyword';
      } else if (!afterDot && config.types?.has(lookup)) {
        kind = 'type';
      } else if (config.capitalizedAsType !== false && /^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        kind = 'type';
      } else if (config.macroBang && line[j] === '!' && line[j + 1] === '(') {
        kind = 'function';
      } else {
        let k = j;
        while (k < line.length && (line[k] === ' ' || line[k] === '\t')) k += 1;
        kind = line[k] === '(' ? 'function' : 'variable';
      }
      push(start, j, kind);
      i = j;
      continue;
    }

    // 操作符（优先匹配多字符组合）
    const multiOp = /^(?:>>>=|===|!==|>>>|<<=|>>=|\*\*=|&&=|\|\|=|\?\?=|\.\.\.|<<|>>|<=|>=|==|!=|&&|\|\||\?\?|\?\.|=>|->|::|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\*\*|\.\.)/.exec(line.slice(i));
    if (multiOp) {
      push(i, i + multiOp[0].length, 'operator');
      i += multiOp[0].length;
      continue;
    }
    if (/[+\-*/%=<>!&|^~?:]/.test(ch)) {
      push(i, i + 1, 'operator');
      i += 1;
      continue;
    }

    // 连续空白 / 其他标点作为普通文本
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /\s/.test(line[j]!)) j += 1;
      push(i, j, 'plain');
      i = j;
      continue;
    }
    push(i, i + 1, 'plain');
    i += 1;
  }

  return tokens;
}

/**
 * HTML/XML 扫描：注释、标签名、属性名、属性值、内嵌 script/style
 * @param line 单行文本
 * @param state 跨行状态
 * @param allowRaw 是否支持 script/style 内嵌高亮（HTML 支持，XML 不启用）
 * @returns token 列表
 */
function scanHtmlLine(line: string, state: ScanState, allowRaw: boolean): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const push = (start: number, end: number, kind: SyntaxKind): void => {
    if (end > start) pushToken(tokens, line.slice(start, end), kind);
  };
  let i = 0;
  const lowerLine = allowRaw ? line.toLowerCase() : '';

  // 续接跨行 HTML 注释 / CDATA
  if (state.pendingKind && state.pendingEnd) {
    const close = state.pendingEnd;
    const idx = line.indexOf(close);
    if (idx === -1) {
      push(0, line.length, state.pendingKind);
      return tokens;
    }
    push(0, idx + close.length, state.pendingKind);
    i = idx + close.length;
    state.pendingKind = null;
    state.pendingEnd = null;
  }

  while (i < line.length) {
    // 内嵌 script/style 内容
    if (allowRaw && state.rawTag) {
      const closing = `</${state.rawTag}`;
      const closeIdx = lowerLine.indexOf(closing, i);
      const end = closeIdx === -1 ? line.length : closeIdx;
      if (end > i) {
        const embeddedLang: LanguageId = state.rawTag === 'script' ? 'javascript' : 'css';
        const subState = state.embedded ?? createScanState();
        const subTokens = scanGenericLine(line.slice(i, end), getGenericConfig(embeddedLang), subState);
        for (const token of subTokens) pushToken(tokens, token.text, token.kind);
        state.embedded = subState;
        i = end;
      }
      if (closeIdx === -1) break;
      state.rawTag = null;
      state.embedded = null;
      continue;
    }

    if (i < line.length && line.startsWith('<!--', i)) {
      const endIdx = line.indexOf('-->', i + 4);
      if (endIdx === -1) {
        push(i, line.length, 'comment');
        state.pendingKind = 'comment';
        state.pendingEnd = '-->';
        break;
      }
      const end = endIdx + 3;
      push(i, end, 'comment');
      i = end;
      continue;
    }

    if (line[i] === '<') {
      const next = line[i + 1];
      if (next === '!' || next === '?') {
        const endIdx = line.indexOf('>', i + 2);
        const end = endIdx === -1 ? line.length : endIdx + 1;
        push(i, end, 'keyword');
        i = end;
        continue;
      }

      const tagMatch = /^<(\/?)([A-Za-z][\w:.-]*)/.exec(line.slice(i));
      if (tagMatch) {
        const isClosing = tagMatch[1] === '/';
        const tagName = tagMatch[2] ?? '';
        const lowerTag = tagName.toLowerCase();
        push(i, i + 1, 'operator');
        let j = i + 1;
        if (isClosing) {
          push(j, j + 1, 'operator');
          j += 1;
        }
        push(j, j + tagName.length, 'keyword');
        j += tagName.length;
        let selfClosing = false;
        let expectValue = false;

        while (j < line.length) {
          const c = line[j]!;
          if (c === '>') {
            push(j, j + 1, 'operator');
            j += 1;
            break;
          }
          if (c === '/' && line[j + 1] === '>') {
            push(j, j + 2, 'operator');
            j += 2;
            selfClosing = true;
            break;
          }
          if (/\s/.test(c)) {
            let k = j + 1;
            while (k < line.length && /\s/.test(line[k]!)) k += 1;
            push(j, k, 'plain');
            j = k;
            continue;
          }
          if (c === '=') {
            push(j, j + 1, 'operator');
            j += 1;
            expectValue = true;
            continue;
          }
          if (c === '"' || c === "'") {
            const quote = c;
            let k = j + 1;
            while (k < line.length) {
              if (line[k] === '\\') { k += 2; continue; }
              if (line[k] === quote) { k += 1; break; }
              k += 1;
            }
            const end = Math.min(k, line.length);
            push(j, end, 'string');
            j = end;
            expectValue = false;
            continue;
          }
          if (expectValue) {
            let k = j;
            while (k < line.length && !/[\s>]/.test(line[k]!)) k += 1;
            if (k === j) k += 1;
            push(j, k, 'string');
            j = k;
            expectValue = false;
            continue;
          }
          const attrMatch = /^[A-Za-z_:@][\w:.-]*/.exec(line.slice(j));
          if (attrMatch) {
            push(j, j + attrMatch[0].length, 'type');
            j += attrMatch[0].length;
            continue;
          }
          push(j, j + 1, 'plain');
          j += 1;
        }

        i = j;
        if (allowRaw && (lowerTag === 'script' || lowerTag === 'style')) {
          if (isClosing) {
            state.rawTag = null;
            state.embedded = null;
          } else if (!selfClosing) {
            state.rawTag = lowerTag;
            state.embedded = createScanState();
          }
        }
        continue;
      }

      push(i, i + 1, 'plain');
      i += 1;
      continue;
    }

    // 文本节点
    const nextTag = line.indexOf('<', i);
    const end = nextTag <= i ? line.length : nextTag;
    push(i, end, 'plain');
    i = end;
  }

  return tokens;
}

/** Markdown 围栏语言名 → LanguageId */
function fenceLanguage(tag: string): LanguageId {
  const key = tag.trim().toLowerCase();
  const aliases: Record<string, LanguageId> = {
    ts: 'typescript', typescript: 'typescript', tsx: 'typescript',
    js: 'javascript', javascript: 'javascript', jsx: 'javascript',
    json: 'json', jsonc: 'json',
    css: 'css', scss: 'css', less: 'css', html: 'html', htm: 'html', xml: 'xml', svg: 'xml',
    md: 'markdown', markdown: 'markdown',
    py: 'python', python: 'python',
    sh: 'shell', bash: 'shell', shell: 'shell', zsh: 'shell', console: 'shell',
    yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'toml',
    sql: 'sql', go: 'go', golang: 'go', rs: 'rust', rust: 'rust',
    java: 'java', kt: 'kotlin', kotlin: 'kotlin',
    c: 'c', cpp: 'cpp', 'c++': 'cpp', cs: 'csharp', csharp: 'csharp',
    rb: 'ruby', ruby: 'ruby', php: 'php', swift: 'swift', lua: 'lua',
    diff: 'diff', patch: 'diff', dockerfile: 'dockerfile', makefile: 'makefile',
  };
  return aliases[key] ?? 'plaintext';
}

/**
 * Markdown 行内高亮：行内代码、链接、HTML 注释
 * @param line 行文本
 * @param start 起始下标
 * @param tokens 输出数组
 */
function scanMarkdownInline(line: string, start: number, tokens: SyntaxToken[], depth = 0): void {
  let i = start;
  let linksDisabled = false;
  while (i < line.length) {
    if (line.startsWith('<!--', i)) {
      const endIdx = line.indexOf('-->', i + 4);
      const end = endIdx === -1 ? line.length : endIdx + 3;
      pushToken(tokens, line.slice(i, end), 'comment');
      i = end;
      continue;
    }
    if (line[i] === '`') {
      let run = 1;
      while (line[i + run] === '`') run += 1;
      const marker = '`'.repeat(run);
      const endIdx = line.indexOf(marker, i + run);
      const end = endIdx === -1 ? line.length : endIdx + run;
      pushToken(tokens, line.slice(i, end), 'string');
      i = end;
      continue;
    }
    if (line[i] === '[' && !linksDisabled && depth < 16) {
      const closeBracket = line.indexOf('](', i + 1);
      if (closeBracket !== -1) {
        const closeParen = line.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          pushToken(tokens, '[', 'operator');
          scanMarkdownInline(line.slice(i + 1, closeBracket), 0, tokens, depth + 1);
          pushToken(tokens, '](', 'operator');
          pushToken(tokens, line.slice(closeBracket + 2, closeParen), 'string');
          pushToken(tokens, ')', 'operator');
          i = closeParen + 1;
          continue;
        }
      }
      // 一旦后续不存在完整的 `](...)`，剩余 `[` 无需再重复向后搜索
      linksDisabled = true;
    }
    if (line[i] === '*' || line[i] === '_') {
      pushToken(tokens, line[i]!, 'operator');
      i += 1;
      continue;
    }
    const special = /[`\[\]*_<]/;
    let j = i + 1;
    while (j < line.length && !special.test(line[j]!)) j += 1;
    pushToken(tokens, line.slice(i, j), 'plain');
    i = j;
  }
}

/**
 * Markdown 扫描：标题、引用、列表、代码围栏（围栏内复用对应语言高亮）与行内语法
 * @param line 单行文本
 * @param state 跨行状态
 * @returns token 列表
 */
const MAX_MARKDOWN_FENCE_DEPTH = 16;

function scanMarkdownLine(line: string, state: ScanState, depth = 0): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];

  // 代码围栏内部
  if (state.fenceChar) {
    const marker = state.fenceChar;
    const closePattern = new RegExp(`^\\s{0,3}${marker === '`' ? '`' : '~'}{${state.fenceLength},}\\s*$`);
    if (closePattern.test(line)) {
      pushToken(tokens, line, 'comment');
      state.fenceChar = null;
      state.fenceLength = 0;
      state.fenceLanguage = 'plaintext';
      state.fenceState = null;
      return tokens;
    }
    if (state.fenceLanguage === 'plaintext') {
      pushToken(tokens, line, 'plain');
      return tokens;
    }
    if (state.fenceLanguage === 'markdown' && depth >= MAX_MARKDOWN_FENCE_DEPTH) {
      pushToken(tokens, line, 'plain');
      return tokens;
    }
    const subState = state.fenceState ?? createScanState();
    let subTokens: SyntaxToken[];
    if (state.fenceLanguage === 'html') subTokens = scanHtmlLine(line, subState, true);
    else if (state.fenceLanguage === 'xml') subTokens = scanHtmlLine(line, subState, false);
    else if (state.fenceLanguage === 'diff') subTokens = scanDiffLine(line);
    else if (state.fenceLanguage === 'markdown') subTokens = scanMarkdownLine(line, subState, depth + 1);
    else subTokens = scanGenericLine(line, getGenericConfig(state.fenceLanguage), subState);
    for (const token of subTokens) tokens.push(token);
    state.fenceState = subState;
    return tokens;
  }

  // 围栏开始
  const fence = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)/.exec(line);
  if (fence) {
    const marker = fence[1] ?? '';
    pushToken(tokens, line, 'comment');
    state.fenceChar = marker[0] ?? '`';
    state.fenceLength = marker.length;
    state.fenceLanguage = fenceLanguage(fence[2] ?? '');
    state.fenceState = createScanState();
    return tokens;
  }

  // 标题
  if (/^\s{0,3}#{1,6}(?:\s|$)/.test(line)) {
    pushToken(tokens, line, 'keyword');
    return tokens;
  }

  // 分隔线
  if (/^\s{0,3}(?:[-*_]\s*){3,}$/.test(line)) {
    pushToken(tokens, line, 'comment');
    return tokens;
  }

  let start = 0;
  const listMarker = /^(\s*)(?:([-*+])|(\d+\.))(\s+)/.exec(line);
  if (listMarker) {
    pushToken(tokens, listMarker[0], 'operator');
    start = listMarker[0].length;
  } else {
    const quoteMarker = /^(\s*>\s?)/.exec(line);
    if (quoteMarker) {
      pushToken(tokens, quoteMarker[1] ?? '', 'operator');
      start = (quoteMarker[1] ?? '').length;
    }
  }
  scanMarkdownInline(line, start, tokens);
  return tokens;
}

/**
 * 补丁 diff 扫描：文件头/元信息、块头、增删行着色
 * @param line 单行文本
 * @returns token 列表
 */
function scanDiffLine(line: string): SyntaxToken[] {
  if (!line) return [];
  if (line.startsWith('\\')) return [{ text: line, kind: 'meta' }];
  if (line.startsWith('+++') || line.startsWith('---')) return [{ text: line, kind: 'meta' }];
  if (/^(?:diff --git|index |new file mode|deleted file mode|similarity index|dissimilarity index|rename from|rename to|old mode|new mode|Binary files)/.test(line)) {
    return [{ text: line, kind: 'meta' }];
  }
  if (line.startsWith('@@')) return [{ text: line, kind: 'keyword' }];
  if (line.startsWith('+')) return [{ text: line, kind: 'insert' }];
  if (line.startsWith('-')) return [{ text: line, kind: 'delete' }];
  return [{ text: line, kind: 'plain' }];
}

/**
 * 用指定语言扫描单行（会更新跨行状态）
 * @param line 单行文本
 * @param language 语言
 * @param state 跨行状态
 * @returns token 列表
 */
function scanLineWithLanguage(line: string, language: LanguageId, state: ScanState): SyntaxToken[] {
  switch (language) {
    case 'plaintext':
      return line ? [{ text: line, kind: 'plain' }] : [];
    case 'html':
      return scanHtmlLine(line, state, true);
    case 'xml':
      return scanHtmlLine(line, state, false);
    case 'markdown':
      return scanMarkdownLine(line, state);
    case 'diff':
      return scanDiffLine(line);
    default:
      return scanGenericLine(line, getGenericConfig(language), state);
  }
}

/**
 * 对多行文本做多语言语法高亮，支持块注释/多行字符串等跨行状态
 * @param lines 按行拆分的文本
 * @param language 语言
 * @returns 每行的 token 列表（拼接 token.text 可精确还原该行）
 */
export function highlightLines(lines: string[], language: LanguageId): SyntaxToken[][] {
  const state = createScanState();
  return lines.map(line => scanLineWithLanguage(line, language, state));
}

/**
 * 对整段文本做多语言语法高亮
 * @param text 文本（以 \n 换行）
 * @param language 语言
 * @returns 每行的 token 列表
 */
export function highlightText(text: string, language: LanguageId): SyntaxToken[][] {
  return highlightLines(text.split('\n'), language);
}
