/**
 * 轻量搜索匹配（分支 / 工作树共用）
 * 支持多词（空格分隔，全部命中）以及每个词的子序列模糊匹配
 * @param text 待匹配文本
 * @param query 搜索词
 * @returns 是否匹配；空查询恒为 true
 */
export function matchesSearch(text: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = text.toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  return terms.every(term => haystack.includes(term) || isSubsequence(term, haystack));
}

/**
 * 判断 needle 是否为 haystack 的子序列（按字符顺序出现）
 * @param needle 小写搜索词
 * @param haystack 小写文本
 * @returns 是否为子序列
 */
function isSubsequence(needle: string, haystack: string): boolean {
  if (needle.length < 2) return false;
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (haystack[j] === needle[i]) i += 1;
  }
  return i === needle.length;
}
