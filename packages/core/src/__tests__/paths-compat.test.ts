/**
 * 路径健壮性回归测试
 *
 * 目标：文件名含空格、中文、引号、制表符时，状态、差异、blame、暂存等链路
 * 都拿到原始路径，而不是 git 的 C 风格转义串或被空格拆碎的片段。
 *
 * 同时覆盖交互式 rebase 在「用户改过 core.abbrev / rebase.abbreviateCommands /
 * rebase.instructionFormat」时仍能正确 reword / drop 指定提交。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  add,
  discard,
  getBlame,
  getBranchDiff,
  getCommitDiff,
  getCommitFileDiffs,
  getConflicts,
  getFileDiff,
  getStatus,
  getStagedDiff,
  getWorkingDiff,
  dropCommit,
  rewordCommit,
} from '../index.js';
import { unquoteGitPath } from '../git/paths.js';

/** 含空格、中文的文件名（引号在 Windows 上不能作文件名，单独做反转义单测） */
const SPACE_FILE = 'a b.txt';
const CJK_FILE = '中文 文件.txt';

/**
 * 同步执行 git
 *
 * @param args - git 参数
 * @param cwd - 工作目录
 * @returns stdout
 */
function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' },
  });
}

describe('文件名含空格/中文/引号', () => {
  let base: string;
  let repo: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'git-manage-paths-'));
    repo = join(base, 'repo');
    mkdirSync(repo);
    git(['init', '-q'], repo);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], repo);
    git(['config', 'user.name', 'Tester'], repo);
    git(['config', 'user.email', 'tester@example.com'], repo);
    git(['config', 'core.autocrlf', 'false'], repo);

    for (const file of [SPACE_FILE, CJK_FILE]) {
      writeFileSync(join(repo, file), 'one\ntwo\n');
    }
    git(['add', '--', '.'], repo);
    git(['commit', '-q', '-m', 'init'], repo);
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('status 返回原始路径，不带引号或转义', async () => {
    writeFileSync(join(repo, SPACE_FILE), 'one\ntwo\nthree\n');
    writeFileSync(join(repo, CJK_FILE), 'changed\n');
    writeFileSync(join(repo, 'brand new.txt'), 'x\n');

    const status = await getStatus({ cwd: repo });
    const paths = status.changes.map((change) => change.path);

    expect(paths).toContain(SPACE_FILE);
    expect(paths).toContain(CJK_FILE);
    expect(paths).toContain('brand new.txt');
    expect(paths.some((path) => path.includes('\\') || path.startsWith('"'))).toBe(false);
  });

  it('重命名不会把旧路径当成独立条目', async () => {
    git(['mv', SPACE_FILE, 'renamed file.txt'], repo);

    const status = await getStatus({ cwd: repo });
    const paths = status.changes.map((change) => change.path);

    expect(paths).toContain('renamed file.txt');
    expect(paths).not.toContain(SPACE_FILE);
    expect(paths.filter((path) => path.includes('a b.txt'))).toHaveLength(0);
  });

  it('单文件 diff 能用含空格的路径定位', async () => {
    writeFileSync(join(repo, SPACE_FILE), 'one\ntwo\nthree\n');

    const diff = await getFileDiff(SPACE_FILE, { cwd: repo });
    expect(diff.path).toBe(SPACE_FILE);
    expect(diff.additions).toBe(1);
    expect(diff.lines.some((line) => line.type === 'add')).toBe(true);
  });

  it('差异内容以 --/++ 开头时不应被当成文件头跳过', async () => {
    writeFileSync(join(repo, 'dash.txt'), '-- old\nkeep\n');
    git(['add', '--', 'dash.txt'], repo);
    git(['commit', '-q', '-m', 'dash init'], repo);
    writeFileSync(join(repo, 'dash.txt'), '++ new\nkeep\n');

    const diff = await getFileDiff('dash.txt', { cwd: repo });
    expect(diff.lines.some((line) => line.type === 'delete' && line.content === '-- old')).toBe(true);
    expect(diff.lines.some((line) => line.type === 'add' && line.content === '++ new')).toBe(true);
  });

  it('工作区/暂存区差异的文件名保持原样', async () => {
    writeFileSync(join(repo, SPACE_FILE), 'changed\n');
    writeFileSync(join(repo, CJK_FILE), 'changed\n');

    const working = await getWorkingDiff({ cwd: repo });
    expect(working.map((diff) => diff.path).sort()).toEqual([CJK_FILE, SPACE_FILE].sort());

    git(['add', '--', SPACE_FILE], repo);
    const staged = await getStagedDiff({ cwd: repo });
    expect(staged.map((diff) => diff.path)).toEqual([SPACE_FILE]);
  });

  it('提交差异与单文件提交差异可用', async () => {
    writeFileSync(join(repo, CJK_FILE), 'changed\n');
    git(['commit', '-q', '-am', '中文改动'], repo);

    const diffs = await getCommitDiff('HEAD^', 'HEAD', { cwd: repo });
    expect(diffs.map((diff) => diff.path)).toEqual([CJK_FILE]);

    const fileDiffs = await getCommitFileDiffs(repo, 'HEAD');
    expect(fileDiffs.map((diff) => diff.path)).toEqual([CJK_FILE]);
  });

  it('分支差异列表逐条返回原始路径', async () => {
    git(['checkout', '-q', '-b', 'feature'], repo);
    writeFileSync(join(repo, SPACE_FILE), 'feature\n');
    git(['commit', '-q', '-am', 'feature change'], repo);

    const files = await getBranchDiff('feature', 'main', { cwd: repo });
    expect(files).toEqual([SPACE_FILE]);
  });

  it('blame 支持含空格的路径', async () => {
    const lines = await getBlame(SPACE_FILE, { cwd: repo });
    expect(lines.length).toBe(2);
    expect(lines[0]!.content).toContain('one');
  });

  it('暂存与丢弃按路径精确生效', async () => {
    writeFileSync(join(repo, SPACE_FILE), 'staged\n');
    writeFileSync(join(repo, CJK_FILE), 'unstaged\n');

    await add([SPACE_FILE], { cwd: repo });
    let status = await getStatus({ cwd: repo });
    expect(status.changes.find((c) => c.path === SPACE_FILE)?.staged).toBe(true);
    expect(status.changes.find((c) => c.path === CJK_FILE)?.staged).toBe(false);

    await discard(CJK_FILE, { cwd: repo });
    status = await getStatus({ cwd: repo });
    expect(status.changes.some((c) => c.path === CJK_FILE)).toBe(false);
  });

  it('无冲突时冲突列表为空（-z 解析不报错）', async () => {
    expect(await getConflicts({ cwd: repo })).toEqual([]);
  });

  it('C 风格转义可还原为原始路径', () => {
    expect(unquoteGitPath('"a b.txt"')).toBe('a b.txt');
    expect(unquoteGitPath('"quote\\"q.txt"')).toBe('quote"q.txt');
    // 中文路径默认被转义成八进制字节序列
    expect(unquoteGitPath('"\\344\\270\\255.txt"')).toBe('中.txt');
    // 未加引号时原样返回
    expect(unquoteGitPath('plain.txt')).toBe('plain.txt');
  });
});

describe('交互式 rebase 对抗用户 git 配置', () => {
  let base: string;
  let repo: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'git-manage-rebase-'));
    repo = join(base, 'repo');
    mkdirSync(repo);
    git(['init', '-q'], repo);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], repo);
    git(['config', 'user.name', 'Tester'], repo);
    git(['config', 'user.email', 'tester@example.com'], repo);
    // 故意使用非默认配置，复现「匹配不到目标提交 -> 静默失效」
    git(['config', 'core.abbrev', '4'], repo);
    git(['config', 'rebase.abbreviateCommands', 'true'], repo);
    git(['config', 'rebase.instructionFormat', '%s'], repo);

    // 每个提交改自己的文件，drop 中间提交时才不会产生内容冲突
    for (let i = 1; i <= 3; i += 1) {
      writeFileSync(join(repo, `f${i}.txt`), `v${i}\n`);
      git(['add', `.`], repo);
      git(['commit', '-q', '-m', `c${i}`], repo);
    }
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('reword 能命中非 HEAD 提交', async () => {
    const mid = git(['rev-parse', 'HEAD~1'], repo).trim();
    await rewordCommit(mid, 'middle reworded', { cwd: repo });

    const subjects = git(['log', '--format=%s'], repo).trim().split('\n');
    expect(subjects).toContain('middle reworded');
    expect(subjects.length).toBe(3);
  });

  it('drop 能命中非 HEAD 提交', async () => {
    const mid = git(['rev-parse', 'HEAD~1'], repo).trim();
    await dropCommit(mid, { cwd: repo });

    const subjects = git(['log', '--format=%s'], repo).trim().split('\n');
    expect(subjects).not.toContain('c2');
    expect(subjects.length).toBe(2);
  });

  it('drop 根提交应使用 rebase --root 并保留后续提交', async () => {
    const root = git(['rev-list', '--max-parents=0', 'HEAD'], repo).trim();
    await dropCommit(root, { cwd: repo });
    const subjects = git(['log', '--format=%s'], repo).trim().split('\n');
    expect(subjects).not.toContain('c1');
    expect(subjects).toEqual(['c3', 'c2']);
  });
});
