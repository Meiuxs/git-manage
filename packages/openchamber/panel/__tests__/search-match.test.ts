import { describe, it, expect } from 'vitest';
import { matchesSearch } from '../search-match';

describe('matchesSearch', () => {
  it('空查询恒匹配', () => {
    expect(matchesSearch('feature/login', '')).toBe(true);
    expect(matchesSearch('feature/login', '   ')).toBe(true);
  });

  it('支持大小写不敏感的子串匹配', () => {
    expect(matchesSearch('Origin/Main', 'main')).toBe(true);
  });

  it('支持多词匹配（全部命中）+ 子序列模糊匹配', () => {
    expect(matchesSearch('feature/user-login', 'feat login')).toBe(true);
    expect(matchesSearch('feature/user-login', 'feat pay')).toBe(false);
    expect(matchesSearch('feature/login', 'fl')).toBe(true);
    expect(matchesSearch('feature/login', 'ng')).toBe(false);
  });
});
