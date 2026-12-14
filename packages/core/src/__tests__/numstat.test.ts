import { describe, it, expect } from 'vitest';
import { parseNumstat } from '../git/diff.js';

describe('parseNumstat', () => {
  it('普通条目解析增删行数', () => {
    expect(parseNumstat('3\t1\tsrc/a.ts\0')).toEqual([
      { path: 'src/a.ts', additions: 3, deletions: 1, binary: false },
    ]);
  });

  it('二进制文件标记 binary 且行数为 0', () => {
    expect(parseNumstat('-\t-\tlogo.png\0')).toEqual([
      { path: 'logo.png', additions: 0, deletions: 0, binary: true },
    ]);
  });

  it('重命名条目取新路径', () => {
    expect(parseNumstat('2\t0\t\0old.ts\0new.ts\0')).toEqual([
      { path: 'new.ts', additions: 2, deletions: 0, binary: false },
    ]);
  });
});
