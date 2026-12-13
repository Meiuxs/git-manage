/**
 * git 输出中路径的解析工具
 *
 * git 对含空格、引号、制表符的路径会做 C 风格转义（`"a b.txt"`、`\344\270\255`），
 * 直接按空格或引号切分会拿到带引号、甚至被拆碎的路径。
 * 这里集中处理：NUL 分隔输出切分、C 风格反转义、patch 分节与路径还原。
 */

/**
 * 切分 `-z` 输出（NUL 分隔）
 *
 * @param output - git 原始输出
 * @returns 非空片段列表
 */
export function splitNul(output: string): string[] {
  return output.split('\0').filter((item) => item !== '');
}

/** C 风格转义对应的字节值 */
const ESCAPE_BYTES: Record<string, number> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/**
 * 还原 git 的 C 风格路径转义
 *
 * 先按字节还原再整体做 UTF-8 解码：中文路径在 `core.quotepath` 开启时是
 * `\344\270\255` 这类八进制字节序列，逐字符替换会得到乱码。
 *
 * @param raw - 可能带引号的路径片段
 * @returns 还原后的路径；无引号时原样返回（去首尾空白）
 */
export function unquoteGitPath(raw: string): string {
  const value = raw.trim();
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) {
    return value;
  }

  const body = value.slice(1, -1);
  const bytes: number[] = [];

  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!;
    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }

    const next = body[i + 1];
    if (!next) break;

    if (next >= '0' && next <= '7') {
      const octal = body.slice(i + 1, i + 4);
      bytes.push(parseInt(octal, 8) & 0xff);
      i += 3;
      continue;
    }

    const escaped = ESCAPE_BYTES[next];
    if (escaped !== undefined) {
      bytes.push(escaped);
      i += 1;
      continue;
    }

    bytes.push(...Buffer.from(next, 'utf8'));
    i += 1;
  }

  return Buffer.from(bytes).toString('utf8');
}

/** patch 中的单个文件段 */
export interface PatchSection {
  /** 目标路径（已去 b/ 前缀并反转义） */
  path: string;
  /** 该文件的完整 patch 文本 */
  body: string;
}

/**
 * 按行首 `diff --git ` 切分 patch，并从头部还原目标路径
 *
 * 不按空格切分头部：路径含空格时 git 会给两个路径加引号，
 * 形如 `diff --git "a/x y" "b/x y"`；含引号时还会二次转义。
 *
 * @param output - `git diff` 的完整输出
 * @returns 按文件拆分的 patch 段
 */
export function parsePatchSections(output: string): PatchSection[] {
  if (!output) return [];

  // 统一成「每个段都以 」\ndiff --git 」开头，便于 split 后丢弃第 0 段
  const normalized = output.startsWith('diff --git ') ? `\n${output}` : output;
  const chunks = normalized.split('\ndiff --git ');
  const sections: PatchSection[] = [];

  for (let i = 1; i < chunks.length; i += 1) {
    const chunk = chunks[i]!;
    const newline = chunk.indexOf('\n');
    const header = newline === -1 ? chunk : chunk.slice(0, newline);
    const path = pathFromHeader(header);
    if (!path) continue;
    sections.push({ path, body: `diff --git ${chunk}` });
  }

  return sections;
}

/**
 * 从 `diff --git a/... b/...` 头部还原目标路径
 *
 * @param header - 去掉 `diff --git ` 前缀后的头部文本
 * @returns 目标路径；无法解析时返回空串
 */
function pathFromHeader(header: string): string {
  const trimmed = header.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('"')) {
    const matched = /^"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"/.exec(trimmed);
    if (matched) return stripPrefix(unquoteGitPath(`"${matched[2]}"`));
  }

  // 未加引号说明路径里没有空格，第二个空白之后就是 b/ 路径
  const space = trimmed.indexOf(' ');
  const candidate = space === -1 ? trimmed : trimmed.slice(space + 1).trim();
  return stripPrefix(candidate);
}

/**
 * 去掉 `b/` 前缀
 *
 * @param path - 头部里的路径
 * @returns 仓库内相对路径
 */
function stripPrefix(path: string): string {
  return path.startsWith('b/') ? path.slice(2) : path;
}
