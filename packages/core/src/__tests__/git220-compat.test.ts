/**
 * git 2.20 兼容性回归测试
 *
 * 背景：统信 UOS 20 自带 git 2.20.1。`git branch --show-current` 自 2.22 才引入，
 * 在 2.20.1 上会直接报 `unknown option 'show-current'`。
 * 这里锁定两条约束：
 *   1) 读取当前分支不得依赖 2.22+ 的选项；
 *   2) 未推送/未拉取计数不得使用 shell 管道（gitExec 走 execFile，不经过 shell）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getCurrentBranch,
  listBranches,
  clearGitCommandLogs,
  getGitCommandLogs,
  getGitVersion,
  parseGitVersion,
  compareGitVersion,
  isGitVersionAtLeast,
  MIN_GIT_VERSION,
} from '../index.js';

/** 同步执行 git，失败直接抛出，便于 fixture 快速失败 */
function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
  });
}

describe('git 版本解析', () => {
  it('解析常见版本串', () => {
    expect(parseGitVersion('git version 2.20.1')).toMatchObject({ major: 2, minor: 20, patch: 1 });
    expect(parseGitVersion('git version 2.20.1.windows.1')).toMatchObject({ major: 2, minor: 20, patch: 1 });
    expect(parseGitVersion('git version 2.39.2 (Apple Git-143)')).toMatchObject({ major: 2, minor: 39, patch: 2 });
    expect(parseGitVersion('not a version')).toBeNull();
  });

  it('比较版本', () => {
    const v = (s: string) => parseGitVersion(s)!;
    expect(compareGitVersion(v('2.20.0'), v('2.22.0'))).toBeLessThan(0);
    expect(compareGitVersion(v('2.20.1'), v('2.20.0'))).toBeGreaterThan(0);
    expect(compareGitVersion(v('2.20.0'), v('2.20.0'))).toBe(0);
  });

  it('下限判定把 2.20.1 视为受支持', () => {
    expect(MIN_GIT_VERSION).toBe('2.20.0');
    expect(isGitVersionAtLeast(parseGitVersion('git version 2.20.1'))).toBe(true);
    expect(isGitVersionAtLeast(parseGitVersion('git version 2.19.6'))).toBe(false);
    expect(isGitVersionAtLeast(null)).toBe(false);
  });

  it('能读取本机真实版本', async () => {
    const version = await getGitVersion();
    expect(version).not.toBeNull();
    expect(version!.raw).toContain('git version');
    expect(version!.major).toBeGreaterThanOrEqual(2);
  });
});

describe('读取当前分支（兼容 git 2.20）', () => {
  let repo: string;
  let remote: string;

  beforeEach(() => {
    const base = mkdtempSync(join(tmpdir(), 'git-manage-compat-'));
    repo = join(base, 'repo');
    remote = join(base, 'origin.git');
    mkdirSync(repo);
    git(['init', '-q', '--bare', remote], base);
    git(['init', '-q'], repo);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], repo);
    git(['config', 'user.name', 'Tester'], repo);
    git(['config', 'user.email', 'tester@example.com'], repo);
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git(['add', 'a.txt'], repo);
    git(['commit', '-q', '-m', 'first'], repo);
  });

  afterEach(() => {
    rmSync(join(repo, '..'), { recursive: true, force: true });
  });

  it('普通分支返回分支名', async () => {
    expect(await getCurrentBranch({ cwd: repo })).toBe('main');
  });

  it('分离 HEAD 返回 HEAD', async () => {
    git(['checkout', '-q', '--detach'], repo);
    expect(await getCurrentBranch({ cwd: repo })).toBe('HEAD');
  });

  it('未出生分支（无提交）也能返回分支名', async () => {
    const empty = join(repo, '..', 'empty');
    mkdirSync(empty);
    git(['init', '-q'], empty);
    git(['symbolic-ref', 'HEAD', 'refs/heads/fresh'], empty);
    expect(await getCurrentBranch({ cwd: empty })).toBe('fresh');
  });

  it('底层不调用 2.22+ 的 branch --show-current', async () => {
    clearGitCommandLogs();
    await getCurrentBranch({ cwd: repo });
    const commands = getGitCommandLogs().map((entry) => entry.command);
    expect(commands.some((cmd) => cmd.includes('show-current'))).toBe(false);
    expect(commands.some((cmd) => cmd.includes('symbolic-ref'))).toBe(true);
  });

  it('未推送提交数用单次 for-each-ref 获取，不逐分支 spawn rev-list', async () => {
    git(['remote', 'add', 'origin', remote], repo);
    git(['push', '-q', '-u', 'origin', 'main'], repo);

    writeFileSync(join(repo, 'a.txt'), 'two\n');
    git(['commit', '-q', '-am', 'second'], repo);

    clearGitCommandLogs();
    const branches = await listBranches({ cwd: repo });
    const main = branches.find((branch) => branch.name === 'main');
    expect(main?.hasUnpushed).toBe(true);
    expect(main?.unpushedCount).toBe(1);

    const commands = getGitCommandLogs().map((entry) => entry.command);
    expect(commands.some((cmd) => cmd.includes('| wc -l'))).toBe(false);
    // 一次 for-each-ref 取全部本地分支的 ahead/behind，分支多时不再 N+1 次 spawn
    expect(commands.some((cmd) => cmd.startsWith('git rev-list --count'))).toBe(false);
    expect(commands.some((cmd) => cmd.includes('upstream:track'))).toBe(true);
  });
});


/**
 * Git 2.20 静态防回归扫描
 *
 * 参考 OpenChamber `scripts/check-git-compat.mjs`：扫描所有会调用 git 的源码，
 * 一旦出现高于 Git 2.20 的选项/子命令/伪引用就失败（新增用法必须给出兼容回退）。
 * 测试文件、构建产物与兼容层自身不在扫描范围内。
 */
describe('Git 2.20 静态兼容扫描', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
  const roots = [
    'packages/core/src',
    'packages/openchamber/service',
    'packages/openchamber/panel',
    'packages/vscode/src',
  ];
  const sourceFile = /\.(ts|mts|cts|js|mjs|cjs)$/;
  const outOfScope = /(\.(test|spec|vitest)\.|(^|\/)(__tests__|tests?|fixtures?)\/|^packages\/core\/src\/git\/version\.ts$)/;

  const rules: Array<{ name: string; since: string; pattern: RegExp }> = [
    { name: '--path-format', since: '2.31', pattern: /['"]--path-format(=|['"])/g },
    { name: '--end-of-options', since: '2.24', pattern: /--end-of-options/g },
    { name: '--pathspec-from-file', since: '2.25', pattern: /--pathspec-from-file/g },
    { name: '--pathspec-file-nul', since: '2.25', pattern: /--pathspec-file-nul/g },
    { name: '--diff-merges', since: '2.31', pattern: /--diff-merges/g },
    { name: '--show-scope', since: '2.26', pattern: /--show-scope/g },
    { name: '--no-object-names', since: '2.31', pattern: /--no-object-names/g },
    { name: '--no-write-fetch-head', since: '2.29', pattern: /--no-write-fetch-head/g },
    { name: '--show-object-format', since: '2.29', pattern: /--show-object-format/g },
    { name: '--atomic', since: '2.31', pattern: /['"]--atomic['"]/g },
    { name: '--include-untracked (stash show)', since: '2.32', pattern: /['"]stash['"][^)\]]*?['"]show['"][^)\]]*?['"]--include-untracked['"]/g },
    { name: 'git restore', since: '2.23', pattern: /gitExec(?:Strict)?\(\s*\[?\s*['"]restore['"]/g },
    { name: 'git switch', since: '2.23', pattern: /gitExec(?:Strict)?\(\s*\[?\s*['"]switch['"]/g },
    { name: 'REBASE_HEAD', since: '2.22', pattern: /['"]REBASE_HEAD['"]/g },
    { name: 'branch --show-current', since: '2.22', pattern: /--show-current/g },
    { name: 'merge-tree --write-tree', since: '2.38', pattern: /--write-tree/g },
    { name: 'init --initial-branch', since: '2.28', pattern: /--initial-branch/g },
    { name: 'log --remerge-diff', since: '2.30', pattern: /--remerge-diff/g },
    { name: 'log --since-as-filter', since: '2.26', pattern: /--since-as-filter/g },
    { name: 'status --porcelain=v2', since: '2.11', pattern: /--porcelain=v2/g },
  ];

  const collect = (): Array<{ file: string; source: string }> => {
    const sources: Array<{ file: string; source: string }> = [];
    const walk = (relative: string): void => {
      let entries;
      try {
        entries = readdirSync(path.join(repoRoot, relative), { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && entry.name !== 'dist' && entry.name !== 'out') walk(child);
        } else if (sourceFile.test(entry.name) && !outOfScope.test(child)) {
          sources.push({ file: child, source: readFileSync(path.join(repoRoot, child), 'utf8') });
        }
      }
    };
    for (const root of roots) walk(root);
    return sources;
  };

  it('源码中不出现高于 Git 2.20 的 git 选项/子命令/伪引用', () => {
    const sources = collect();
    // 保险：扫描范围确实覆盖了 core 与 openchamber/vscode 的 git 调用代码
    expect(sources.some((entry) => entry.file.endsWith('packages/core/src/git/executor.ts'))).toBe(true);
    expect(sources.length).toBeGreaterThan(40);

    const violations: string[] = [];
    for (const { file, source } of sources) {
      // 注释里会记录「为什么不用某选项」，扫描前先剥离注释，只看真实调用代码
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      for (const rule of rules) {
        const matched = code.match(rule.pattern);
        if (matched && matched.length > 0) {
          violations.push(`${file}: ${rule.name} requires Git ${rule.since}+ (${matched.length} found)`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('注释/测试之外不再对 REBASE_HEAD 或 show-current 形成调用', () => {
    const sources = collect();
    for (const { file, source } of sources) {
      if (file.endsWith('current-branch.ts') || file.endsWith('conflict.ts')) continue;
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      // 其余文件不得通过 gitExec/refExists 等真正查询这两个标识
      expect(code, file).not.toMatch(/(?:refExists|gitExec(?:Strict)?)\([^)]*(?:REBASE_HEAD|show-current)/);
    }
  });
});
