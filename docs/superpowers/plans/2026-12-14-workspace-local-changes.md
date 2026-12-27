# 工作区（本地更改）工作台 实施计划

> 状态：已完成（2026-12-14 历史实施计划，仅作背景参考；具体实现以当前源码、`docs/ux-design-rules.md` 与 `docs/spec-coverage.md` 为准）。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 OpenChamber 面板中新增「本地更改」工作台：未暂存/已暂存双列表、文件级暂存与丢弃、提交与提交并推送，复用现有差异渲染能力。

**Architecture:** core 新增工作区取数与操作原语；service 暴露工作区路由（提交走后台任务）；面板新增独立状态切片与一组工作区专用组件，历史视图完全不动。组件按文件拆分，便于并行实现。

**Tech Stack:** TypeScript strict、vitest（core/service 用真实临时仓库，panel 用 jsdom）、无新增依赖、原生 DOM + `html` 模板。

**Spec:** `docs/superpowers/specs/2026-12-14-workspace-local-changes-design.md`

## Global Constraints

- Git 最低版本 2.20：**禁止** `git restore` / `git switch`（2.23+）；取消暂存用 `reset HEAD --`，空仓库回退 `rm --cached -r --`。
- 所有路径参数必须数组传参并带 `--`（`['add','--',...paths]`），避免含空格/中文的路径被拆成多个 pathspec。
- 手工改仓库的命令统一走 core 的 `gitExec` / `gitExecStrict`（自动加 `-c core.quotepath=false` 与 `GIT_TERMINAL_PROMPT=0`）。
- TypeScript strict；不新增 `any`（注释说明的临时类型除外）。
- 不新增第三方依赖。
- i18n 必须 12 种语言 key 完全一致（`panel/__tests__/i18n.test.ts` 强制）。
- 提交信息遵循 Conventional Commits，标题 ≤100 字符。
- 本机 `pnpm` 不在 PATH：一律用 `corepack pnpm`；若提交时 husky 钩子因找不到 `pnpm` 失败，先手动跑等价检查（`corepack pnpm -r typecheck`），再用 `git commit --no-verify` 提交，并在提交说明中不要声称作弊以外的绕过。
- 面板测试用 jsdom（根 `vitest.config.ts` 已按目录匹配），core/service 测试用 `mkdtempSync` 真实仓库。

## Review Focus

1. **含空格/中文/重命名的路径**——`status`/`diff`/`add`/`clean` 的路径必须原样传给 git，不能被空白拆分或转义；覆盖在 Task 2、3、6 的测试中。
2. **空仓库（无 HEAD）**——取消暂存、Amend、已暂存差异都不能报 `ambiguous argument 'HEAD'`；覆盖在 Task 3、4 的测试中。
3. **二进制与超大未跟踪文件**——合成差异时不能把整文件读进内存或输出乱码；覆盖在 Task 3 的测试中。
4. **钩子失败/超时**——提交任务失败必须把 git stderr 带到界面、`busy` 复位、表单不丢；覆盖在 Task 6、14 的测试中。
5. **轮询与外部改动竞争**——选中文件被外部操作移走、旧响应乱序到达时不能把新的选中/差异覆盖回去；覆盖在 Task 14 的测试中。

---

## Task 0: 环境准备（已完成）

- [x] `corepack pnpm install --frozen-lockfile`
- [x] `corepack pnpm --filter @git-manage/core run build`

后续每个任务开始前若 `packages/core/dist` 缺失，先执行上面的 build。

---

## Task 1: core 类型与 numstat 解析导出

**Files:**
- Modify: `packages/core/src/git/types.ts`
- Modify: `packages/core/src/git/diff.ts`
- Test: `packages/core/src/__tests__/numstat.test.ts`

**Interfaces:**
- Produces: `WorkspaceSection`、`WorkspaceDiffSection`、`WorkspaceFileEntry`、`WorkspaceStatus`、`FileDiff.binary?`、`FileDiff.truncated?`、`parseNumstat(output: string): NumstatEntry[]`。

- [ ] **Step 1: 写失败测试**（`numstat.test.ts`）

```ts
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
```

- [ ] **Step 2: 跑测试确认失败** `corepack pnpm exec vitest run packages/core/src/__tests__/numstat.test.ts` → `parseNumstat is not a function`。

- [ ] **Step 3: 实现**

`types.ts` 末尾追加：

```ts
/** 工作区一侧：已暂存 / 未暂存 */
export type WorkspaceSection = 'staged' | 'unstaged';
/** 差异请求的 section：未跟踪文件单独取值 */
export type WorkspaceDiffSection = WorkspaceSection | 'untracked';

/** 工作区文件条目（某侧） */
export interface WorkspaceFileEntry {
  path: string;
  oldPath?: string;
  status: FileStatus;
  /** 已知时为该侧增删行数；未跟踪文件首次打开差异前为空 */
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

/** 工作区状态快照 */
export interface WorkspaceStatus {
  currentBranch: string;
  hasCommits: boolean;
  upstream: string | null;
  remotes: string[];
  ahead: number;
  behind: number;
  staged: WorkspaceFileEntry[];
  unstaged: WorkspaceFileEntry[];
  conflicted: string[];
}
```

`FileDiff` 增加：

```ts
  /** 二进制文件（无法逐行预览） */
  binary?: boolean;
  /** 内容过大，未返回逐行差异 */
  truncated?: boolean;
```

`diff.ts`：把 `DiffFileStat` 替换为导出类型与函数（其余调用点同步改类型）。

```ts
/** `--numstat -z` 解析结果：一个文件的路径、行数与二进制标记 */
export interface NumstatEntry {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

export function parseNumstat(output: string): NumstatEntry[] {
  const tokens = output.split('\0');
  const stats: NumstatEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token) continue;
    const matched = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(token);
    if (!matched) continue;
    const binary = matched[1] === '-';
    const additions = binary ? 0 : Number(matched[1]);
    const deletions = matched[2] === '-' ? 0 : Number(matched[2]);
    let path = matched[3]!;
    if (path === '') {
      path = tokens[i + 2] ?? '';
      i += 2;
    }
    if (path) stats.push({ path, additions, deletions, binary });
  }
  return stats;
}
```

`getDiffFileStats` 返回类型改为 `Promise<NumstatEntry[]>`；`toFileDiffs(output, stats: NumstatEntry[])`、`diffFiles` 的局部变量类型同步替换。

- [ ] **Step 4: 跑测试与类型检查** `corepack pnpm exec vitest run packages/core/src/__tests__/numstat.test.ts` 与 `corepack pnpm exec tsc -p packages/core --noEmit` → 全部通过。

- [ ] **Step 5: 提交** `git add -A && git commit -m "feat(core): 导出 numstat 解析并补充工作区类型"`。

---

## Task 2: core `getWorkspaceStatus`

**Files:**
- Create: `packages/core/src/git/workspace.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/__tests__/workspace-status.test.ts`

**Interfaces:**
- Consumes: `gitExec`、`resolveCurrentBranch`、`parseNumstat`。
- Produces: `getWorkspaceStatus(options: GitCommandOptions): Promise<WorkspaceStatus>`。

- [ ] **Step 1: 写失败测试**（真实临时仓库；覆盖 `MM`、untracked、冲突、空仓库、upstream）

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getWorkspaceStatus } from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';
let bareDir = '';

async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function initRepo(dir: string): Promise<void> {
  await git(['init', '-b', 'main'], dir);
  await git(['config', 'user.email', 't@example.com'], dir);
  await git(['config', 'user.name', 'T'], dir);
  await git(['config', 'commit.gpgsign', 'false'], dir);
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-ws-'));
  bareDir = mkdtempSync(join(tmpdir(), 'gm-bare-'));
  await git(['init', '--bare'], bareDir);
  await initRepo(repoDir);
  writeFileSync(join(repoDir, 'a.txt'), 'one\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
  rmSync(bareDir, { recursive: true, force: true });
});

describe('getWorkspaceStatus', () => {
  it('MM 文件同时出现在两侧并各自带统计', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await git(['add', 'a.txt']);
    writeFileSync(join(repoDir, 'a.txt'), 'three\nfour\n');

    const status = await getWorkspaceStatus({ cwd: repoDir });
    const staged = status.staged.find(e => e.path === 'a.txt');
    const unstaged = status.unstaged.find(e => e.path === 'a.txt');
    expect(staged?.status).toBe('modified');
    expect(unstaged?.status).toBe('modified');
    expect(staged?.additions).toBe(1);
    expect(unstaged?.additions).toBe(2);
  });

  it('未跟踪文件进 unstaged 且状态为 untracked，无行数统计', async () => {
    writeFileSync(join(repoDir, 'new file.txt'), 'x\n');
    const status = await getWorkspaceStatus({ cwd: repoDir });
    const entry = status.unstaged.find(e => e.path === 'new file.txt');
    expect(entry?.status).toBe('untracked');
    expect(entry?.additions).toBeUndefined();
  });

  it('冲突文件只进 unstaged 且出现在 conflicted', async () => {
    await git(['checkout', '-b', 'feature']);
    writeFileSync(join(repoDir, 'c.txt'), 'feature\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'feature']);
    await git(['checkout', 'main']);
    writeFileSync(join(repoDir, 'c.txt'), 'main\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'main']);
    await expect(git(['merge', 'feature'])).rejects.toBeTruthy();

    const status = await getWorkspaceStatus({ cwd: repoDir });
    expect(status.conflicted).toContain('c.txt');
    expect(status.unstaged.find(e => e.path === 'c.txt')?.status).toBe('conflicted');
    expect(status.staged.map(e => e.path)).not.toContain('c.txt');
  });

  it('空仓库 hasCommits=false，已暂存文件正常返回', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'gm-empty-'));
    try {
      await initRepo(empty);
      writeFileSync(join(empty, 'first.txt'), '1\n');
      await git(['add', '.'], empty);
      const status = await getWorkspaceStatus({ cwd: empty });
      expect(status.hasCommits).toBe(false);
      expect(status.staged.map(e => e.path)).toEqual(['first.txt']);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('有 upstream 时统计 ahead/behind', async () => {
    await git(['remote', 'add', 'origin', bareDir]);
    await git(['push', '-u', 'origin', 'main']);
    writeFileSync(join(repoDir, 'b.txt'), 'b\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'second']);

    const status = await getWorkspaceStatus({ cwd: repoDir });
    expect(status.upstream).toBe('origin/main');
    expect(status.remotes).toContain('origin');
    expect(status.ahead).toBe(1);
    expect(status.behind).toBe(0);
  });
});
```

- [ ] **Step 2: 跑测试确认失败** `corepack pnpm exec vitest run packages/core/src/__tests__/workspace-status.test.ts` → 导出不存在。

- [ ] **Step 3: 实现 `workspace.ts`**

```ts
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { gitExec } from './executor.js';
import { resolveCurrentBranch } from './current-branch.js';
import type { GitCommandOptions, FileStatus, WorkspaceFileEntry, WorkspaceStatus } from './types.js';
import { parseNumstat } from './diff.js';

const UNTRACKED_PREVIEW_LIMIT = 1024 * 1024;

function statusFromCode(code: string): FileStatus {
  switch (code) {
    case 'A': return 'added';
    case 'D': return 'deleted';
    case 'R': return 'renamed';
    case 'C': return 'copied';
    case 'T': return 'modified';
    default: return 'modified';
  }
}

function isConflict(x: string, y: string): boolean {
  return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
}

interface ParsedStatus {
  staged: WorkspaceFileEntry[];
  unstaged: WorkspaceFileEntry[];
  conflicted: string[];
}

function parseStatusOutput(output: string): ParsedStatus {
  const tokens = output.split('\0');
  const staged: WorkspaceFileEntry[] = [];
  const unstaged: WorkspaceFileEntry[] = [];
  const conflicted: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]!;
    if (!entry.trim()) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const path = entry.slice(3);
    if (!path) continue;
    let oldPath: string | undefined;
    if (x === 'R' || x === 'C') {
      oldPath = tokens[i + 1] ?? undefined;
      i += 1;
    }

    if (x === '?' && y === '?') {
      unstaged.push({ path, status: 'untracked' });
      continue;
    }
    if (isConflict(x, y)) {
      conflicted.push(path);
      unstaged.push({ path, oldPath, status: 'conflicted' });
      continue;
    }
    if (x !== ' ') staged.push({ path, oldPath, status: statusFromCode(x) });
    if (y !== ' ') unstaged.push({ path, oldPath, status: statusFromCode(y) });
  }
  return { staged, unstaged, conflicted };
}

async function readAheadBehind(options: GitCommandOptions, hasUpstream: boolean): Promise<{ ahead: number; behind: number }> {
  if (!hasUpstream) return { ahead: 0, behind: 0 };
  const result = await gitExec(['rev-list', '--left-right', '--count', 'HEAD...@{u}'], options);
  if (result.exitCode !== 0) return { ahead: 0, behind: 0 };
  const [ahead, behind] = result.stdout.split('\t');
  return { ahead: Number(ahead) || 0, behind: Number(behind) || 0 };
}

export async function getWorkspaceStatus(options: GitCommandOptions): Promise<WorkspaceStatus> {
  const [currentBranch, statusResult, headResult, upstreamResult, remotesResult] = await Promise.all([
    resolveCurrentBranch(options),
    gitExec(['status', '--porcelain=v1', '-z', '-uall'], options),
    gitExec(['rev-parse', '--verify', '--quiet', 'HEAD'], options),
    gitExec(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], options),
    gitExec('remote', options),
  ]);

  const parsed = statusResult.exitCode === 0 ? parseStatusOutput(statusResult.stdout) : { staged: [], unstaged: [], conflicted: [] };

  const [stagedStats, unstagedStats] = await Promise.all([
    gitExec(['diff', '--cached', '--numstat', '-z'], options),
    gitExec(['diff', '--numstat', '-z'], options),
  ]);
  const stagedMap = new Map(parseNumstat(stagedStats.stdout).map(s => [s.path, s]));
  const unstagedMap = new Map(parseNumstat(unstagedStats.stdout).map(s => [s.path, s]));

  for (const entry of parsed.staged) {
    const stat = stagedMap.get(entry.path);
    if (stat) {
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
      entry.binary = stat.binary;
    }
  }
  for (const entry of parsed.unstaged) {
    if (entry.status === 'untracked') continue;
    const stat = unstagedMap.get(entry.path);
    if (stat) {
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
      entry.binary = stat.binary;
    }
  }

  const upstream = upstreamResult.exitCode === 0 ? upstreamResult.stdout.trim() || null : null;
  const { ahead, behind } = await readAheadBehind(options, upstream !== null);

  return {
    currentBranch,
    hasCommits: headResult.exitCode === 0,
    upstream,
    remotes: remotesResult.stdout.split('\n').map(r => r.trim()).filter(Boolean),
    ahead,
    behind,
    staged: parsed.staged,
    unstaged: parsed.unstaged,
    conflicted: parsed.conflicted,
  };
}
```

`index.ts` 增加导出（`getWorkspaceStatus` 与类型）。

- [ ] **Step 4: 跑测试** `corepack pnpm exec vitest run packages/core/src/__tests__/workspace-status.test.ts` → 通过。

- [ ] **Step 5: 提交** `git add -A && git commit -m "feat(core): 新增工作区状态取数"`。

---

## Task 3: core 工作区单文件差异（staged / unstaged / untracked）

**Files:**
- Modify: `packages/core/src/git/diff.ts`（新增 `getStagedFileDiff`）
- Modify: `packages/core/src/git/workspace.ts`（新增 `getWorkspaceFileDiff`）
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/__tests__/workspace-diff.test.ts`

**Interfaces:**
- Consumes: `parseFilePatch`（diff.ts 内部）、`getFileDiff`、`assertRepoRelativePath`。
- Produces: `getStagedFileDiff(path, options): Promise<FileDiff>`、`getWorkspaceFileDiff(path, section: WorkspaceDiffSection, options): Promise<FileDiff>`。

- [ ] **Step 1: 写失败测试**

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getWorkspaceFileDiff } from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-wsdiff-'));
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repoDir, 'a.txt'), 'one\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => rmSync(repoDir, { recursive: true, force: true }));

describe('getWorkspaceFileDiff', () => {
  it('staged 差异只包含索引相对 HEAD 的改动', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await git(['add', 'a.txt']);
    writeFileSync(join(repoDir, 'a.txt'), 'three\n');

    const staged = await getWorkspaceFileDiff('a.txt', 'staged', { cwd: repoDir });
    const unstaged = await getWorkspaceFileDiff('a.txt', 'unstaged', { cwd: repoDir });
    expect(staged.lines.some(l => l.type === 'add' && l.content === 'two')).toBe(true);
    expect(unstaged.lines.some(l => l.type === 'add' && l.content === 'three')).toBe(true);
  });

  it('未跟踪文件合成为全新增差异', async () => {
    writeFileSync(join(repoDir, 'new.txt'), 'x\ny\n');
    const diff = await getWorkspaceFileDiff('new.txt', 'untracked', { cwd: repoDir });
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(0);
    expect(diff.lines.every(l => l.type === 'add')).toBe(true);
  });

  it('二进制未跟踪文件返回 binary 标记且无逐行内容', async () => {
    writeFileSync(join(repoDir, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    const diff = await getWorkspaceFileDiff('bin.dat', 'untracked', { cwd: repoDir });
    expect(diff.binary).toBe(true);
    expect(diff.lines).toEqual([]);
  });

  it('超过 1MB 的未跟踪文件返回 truncated', async () => {
    writeFileSync(join(repoDir, 'big.txt'), 'a\n'.repeat(600 * 1024));
    const diff = await getWorkspaceFileDiff('big.txt', 'untracked', { cwd: repoDir });
    expect(diff.truncated).toBe(true);
    expect(diff.lines).toEqual([]);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**。

- [ ] **Step 3: 实现**

`diff.ts`：

```ts
/** 获取单个文件的已暂存差异（索引 vs HEAD） */
export async function getStagedFileDiff(path: string, options: GitCommandOptions): Promise<FileDiff> {
  assertRepoRelativePath(path);
  const result = await gitExec(['diff', '--cached', '--', path], options);
  return parseFilePatch(path, result.stdout);
}
```

`workspace.ts` 追加：

```ts
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { getFileDiff, getStagedFileDiff } from './diff.js';
import { assertRepoRelativePath } from './file-ops.js';
import type { FileDiff, WorkspaceDiffSection } from './types.js';

/** 未跟踪文件合成「全新增」差异；超大或二进制只返回标记 */
async function getUntrackedDiff(path: string, options: GitCommandOptions): Promise<FileDiff> {
  assertRepoRelativePath(path);
  const absolute = join(options.cwd, path);
  const info = await stat(absolute);
  if (info.size > UNTRACKED_PREVIEW_LIMIT) {
    return { path, status: 'untracked', additions: 0, deletions: 0, lines: [], truncated: true };
  }
  const buffer = await readFile(absolute);
  if (buffer.includes(0)) {
    return { path, status: 'untracked', additions: 0, deletions: 0, lines: [], binary: true };
  }
  const rawLines = buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n');
  if (rawLines[rawLines.length - 1] === '') rawLines.pop();
  return {
    path,
    status: 'untracked',
    additions: rawLines.length,
    deletions: 0,
    lines: rawLines.map((content, index) => ({ type: 'add', content, newLine: index + 1 })),
  };
}

export async function getWorkspaceFileDiff(
  path: string,
  section: WorkspaceDiffSection,
  options: GitCommandOptions
): Promise<FileDiff> {
  if (section === 'staged') return getStagedFileDiff(path, options);
  if (section === 'untracked') return getUntrackedDiff(path, options);
  return getFileDiff(path, options);
}
```

- [ ] **Step 4: 跑测试** → 通过；再跑 `corepack pnpm exec vitest run packages/core` 确认无回归。

- [ ] **Step 5: 提交** `git add -A && git commit -m "feat(core): 新增工作区单文件差异取数"`。

---

## Task 4: core 取消暂存 / 丢弃 / 创建提交

**Files:**
- Modify: `packages/core/src/git/staging.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/__tests__/workspace-ops.test.ts`

**Interfaces:**
- Produces:
  - `unstageAll(options): Promise<void>`（空仓库可用）
  - `discardFiles(paths: string[], options): Promise<void>`
  - `CreateCommitInput { subject: string; body?: string; amend?: boolean }`
  - `createCommit(input: CreateCommitInput, options): Promise<string>`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommit, discardFiles, unstage } from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-ops-'));
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
});

afterEach(() => rmSync(repoDir, { recursive: true, force: true }));

describe('工作区操作原语', () => {
  it('空仓库也能取消暂存（不能依赖 HEAD）', async () => {
    writeFileSync(join(repoDir, 'first.txt'), '1\n');
    await git(['add', '.']);
    await unstage(['first.txt'], { cwd: repoDir });
    expect(await git(['status', '--porcelain'])).toBe('?? first.txt');
  });

  it('丢弃已跟踪文件的未暂存改动', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await git(['commit', '-m', 'init']);
    writeFileSync(join(repoDir, 'a.txt'), 'changed\n');
    await discardFiles(['a.txt'], { cwd: repoDir });
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('丢弃未跟踪文件等于删除文件', async () => {
    writeFileSync(join(repoDir, 'new.txt'), 'x\n');
    await discardFiles(['new.txt'], { cwd: repoDir });
    expect(existsSync(join(repoDir, 'new.txt'))).toBe(false);
  });

  it('提交写入 subject 与 body', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    const hash = await createCommit({ subject: '标题', body: '正文第一行\n正文第二行' }, { cwd: repoDir });
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
    expect(await git(['log', '-1', '--format=%B'])).toBe('标题\n\n正文第一行\n正文第二行');
  });

  it('amend 改写最近一次提交', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'one\n');
    await git(['add', '.']);
    await createCommit({ subject: '旧标题' }, { cwd: repoDir });
    await createCommit({ subject: '新标题', amend: true }, { cwd: repoDir });
    expect(await git(['log', '-1', '--format=%s'])).toBe('新标题');
    expect(await git(['rev-list', '--count', 'HEAD'])).toBe('1');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**。

- [ ] **Step 3: 实现 `staging.ts`**

替换 `unstage` / `unstageAll`，追加 `discardFiles` 与 `createCommit`：

```ts
/** 是否已有 HEAD（空仓库为 false） */
async function hasHead(options: GitCommandOptions): Promise<boolean> {
  const result = await gitExec(['rev-parse', '--verify', '--quiet', 'HEAD'], options);
  return result.exitCode === 0;
}

export async function unstage(paths: string[], options: GitCommandOptions): Promise<void> {
  if (paths.length === 0) return;
  if (await hasHead(options)) {
    await gitExecStrict(['reset', 'HEAD', '--', ...paths], options);
  } else {
    await gitExecStrict(['rm', '--cached', '-r', '--', ...paths], options);
  }
}

export async function unstageAll(options: GitCommandOptions): Promise<void> {
  if (await hasHead(options)) {
    await gitExecStrict('reset HEAD', options);
  } else {
    await gitExecStrict(['rm', '--cached', '-r', '--', '.'], options);
  }
}

/**
 * 丢弃工作区改动：已跟踪文件恢复到索引版本，未跟踪文件删除
 * 路径分类以实时 status 为准，避免客户端状态过期误删
 */
export async function discardFiles(paths: string[], options: GitCommandOptions): Promise<void> {
  if (paths.length === 0) return;
  const status = await gitExec(['status', '--porcelain=v1', '-z', '-uall'], options);
  const wanted = new Set(paths);
  const tracked = new Set<string>();
  const untracked = new Set<string>();
  const tokens = status.stdout.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]!;
    if (!entry.trim()) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const path = entry.slice(3);
    if (!path) continue;
    if (x === 'R' || x === 'C') i += 1;
    if (!wanted.has(path)) continue;
    if (x === '?' && y === '?') untracked.add(path);
    else if (y !== ' ') tracked.add(path);
  }
  if (tracked.size > 0) await gitExecStrict(['checkout', '--', ...tracked], options);
  if (untracked.size > 0) await gitExecStrict(['clean', '-f', '--', ...untracked], options);
}

/** 创建提交的输入 */
export interface CreateCommitInput {
  subject: string;
  body?: string;
  amend?: boolean;
}

export async function createCommit(input: CreateCommitInput, options: GitCommandOptions): Promise<string> {
  const subject = input.subject.trim();
  if (!subject) throw new Error('提交信息不能为空');
  const args = ['commit', '-m', subject];
  const body = input.body?.trim();
  if (body) args.push('-m', body);
  if (input.amend) args.push('--amend');
  await gitExecStrict(args, options);
  const head = await gitExec(['rev-parse', 'HEAD'], options);
  return head.stdout.trim();
}
```

`index.ts` 导出 `discardFiles`、`createCommit` 与 `CreateCommitInput` 类型。

- [ ] **Step 4: 跑测试** → 通过；再跑 core 全量测试。

- [ ] **Step 5: 提交** `git add -A && git commit -m "feat(core): 工作区取消暂存、丢弃与提交原语"`。

---

## Task 5: core `push` 支持设置 upstream

**Files:**
- Modify: `packages/core/src/git/remote.ts`
- Test: `packages/core/src/__tests__/workspace-push.test.ts`

**Interfaces:**
- Produces: `push(options, remote = 'origin', branch?: string, setUpstream = false): Promise<void>`。

- [ ] **Step 1: 写失败测试**

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { push } from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';
let bareDir = '';

async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-push-'));
  bareDir = mkdtempSync(join(tmpdir(), 'gm-push-bare-'));
  await git(['init', '--bare'], bareDir);
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['remote', 'add', 'origin', bareDir]);
  writeFileSync(join(repoDir, 'a.txt'), 'a\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
  rmSync(bareDir, { recursive: true, force: true });
});

describe('push', () => {
  it('setUpstream 首次推送并建立跟踪关系', async () => {
    await push({ cwd: repoDir }, 'origin', 'main', true);
    expect(await git(['rev-parse', '--abbrev-ref', 'main@{u}'])).toBe('origin/main');
    expect(await git(['rev-parse', 'origin/main'], bareDir)).toBe(await git(['rev-parse', 'HEAD']));
  });
});
```

- [ ] **Step 2: 实现 `remote.ts`**

```ts
export async function push(
  options: GitCommandOptions,
  remote: string = 'origin',
  branch?: string,
  setUpstream = false
): Promise<void> {
  if (setUpstream && !branch) throw new Error('设置 upstream 时必须指定分支');
  const args = ['push', ...(setUpstream ? ['-u'] : []), remote, ...(branch ? [branch] : [])];
  await gitExecStrict(args, options);
}
```

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(core): push 支持设置 upstream"`。

---

## Task 6: service 工作区路由

**Files:**
- Modify: `packages/openchamber/service/main.ts`
- Test: `packages/openchamber/service/__tests__/routes-workspace.test.ts`

**Interfaces:**
- Consumes（来自 core）：`getWorkspaceStatus`、`getWorkspaceFileDiff`、`add`、`unstage`（含 `unstageAll` 不需要）、`discardFiles`、`createCommit`、`push`。
- Produces：路由 `/git-workspace-status`、`/git-workspace-diff`、`/git-stage`、`/git-unstage`、`/git-discard`、`/git-commit`（202 + jobId，结果 `{ hash }`）、`/git-push`（新增可选 `remote/branch/setUpstream`）。

- [ ] **Step 1: 写失败测试**（沿用 `routes-commit.test.ts` 的 `call()` 模式）

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
const TOKEN = 'test-token-workspace';
let repoDir = '';

async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function call(path: string, body: Record<string, unknown> = {}): Promise<{ status: number; data: any }> {
  const { handleRequest } = await import('../main');
  const res = await handleRequest(new Request(`http://localhost/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* 保留原文 */ }
  return { status: res.status, data };
}

async function waitJob(jobId: string): Promise<any> {
  for (let i = 0; i < 200; i += 1) {
    const { data } = await call('git-job-status', { jobId });
    if (data.state === 'done') return data.result;
    if (data.state === 'failed') throw new Error(data.error);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('job 超时');
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-svc-ws-'));
  process.env.OPENCHAMBER_SERVICE_TOKEN = TOKEN;
  vi.resetModules();
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repoDir, 'a.txt'), 'one\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'init']);
});

afterEach(() => rmSync(repoDir, { recursive: true, force: true }));

describe('service 工作区路由', () => {
  it('status → stage → unstage 返回最新状态', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    const status = await call('git-workspace-status', { directory: repoDir });
    expect(status.status).toBe(200);
    expect(status.data.unstaged.map((e: any) => e.path)).toContain('a.txt');

    const staged = await call('git-stage', { directory: repoDir, paths: ['a.txt'] });
    expect(staged.data.status.staged.map((e: any) => e.path)).toEqual(['a.txt']);

    const unstaged = await call('git-unstage', { directory: repoDir, paths: ['a.txt'] });
    expect(unstaged.data.status.staged).toEqual([]);
    expect(unstaged.data.status.unstaged.map((e: any) => e.path)).toContain('a.txt');
  });

  it('discard 分别处理已跟踪与未跟踪文件', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'changed\n');
    writeFileSync(join(repoDir, 'new.txt'), 'x\n');
    const res = await call('git-discard', { directory: repoDir, paths: ['a.txt', 'new.txt'] });
    expect(res.status).toBe(200);
    expect(readFileSync(join(repoDir, 'a.txt'), 'utf8')).toBe('one\n');
    expect(existsSync(join(repoDir, 'new.txt'))).toBe(false);
  });

  it('commit 作为后台任务执行并返回 hash', async () => {
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    writeFileSync(join(repoDir, 'b.txt'), 'b\n');
    await call('git-stage', { directory: repoDir, paths: ['a.txt', 'b.txt'] });
    const started = await call('git-commit', { directory: repoDir, subject: '标题', body: '正文' });
    expect(started.status).toBe(202);
    const result = await waitJob(started.data.jobId);
    expect(result.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(await git(['log', '-1', '--format=%B'])).toBe('标题\n\n正文');
  });

  it('commit 钩子失败把 stderr 带进任务错误', async () => {
    writeFileSync(join(repoDir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho boom >&2\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(repoDir, 'a.txt'), 'two\n');
    await call('git-stage', { directory: repoDir, paths: ['a.txt'] });
    const started = await call('git-commit', { directory: repoDir, subject: 'x' });
    await expect(waitJob(started.data.jobId)).rejects.toThrow(/boom/);
  });

  it('push 带 setUpstream 推到本地 bare 仓库', async () => {
    const bareDir = mkdtempSync(join(tmpdir(), 'gm-svc-bare-'));
    try {
      await git(['init', '--bare'], bareDir);
      await git(['remote', 'add', 'origin', bareDir]);
      const started = await call('git-push', { directory: repoDir, branch: 'main', setUpstream: true });
      expect(started.status).toBe(202);
      await waitJob(started.data.jobId);
      expect(await git(['rev-parse', '--abbrev-ref', 'main@{u}'])).toBe('origin/main');
    } finally {
      rmSync(bareDir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: 跑测试确认失败**（先 `corepack pnpm --filter @git-manage/core run build`）。

- [ ] **Step 3: 实现路由**

`service/main.ts` 顶部 import 追加：

```ts
  getWorkspaceStatus,
  getWorkspaceFileDiff,
  add,
  unstage,
  discardFiles,
  createCommit,
```

`switch` 内新增（放在 `/git-status` 之后）：

```ts
      case "/git-workspace-status": {
        return Response.json(await getWorkspaceStatus({ cwd: directory }));
      }
      case "/git-workspace-diff": {
        const section = body.section;
        if (section !== "staged" && section !== "unstaged" && section !== "untracked") {
          return new Response("Invalid section", { status: 400 });
        }
        return Response.json(await getWorkspaceFileDiff(String(body.path ?? ""), section, { cwd: directory }));
      }
      case "/git-stage": {
        const paths = readPaths(body.paths);
        await add(paths, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-unstage": {
        const paths = readPaths(body.paths);
        await unstage(paths, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-discard": {
        const paths = readPaths(body.paths);
        await discardFiles(paths, { cwd: directory });
        return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
      }
      case "/git-commit": {
        const jobId = startJob(async () => {
          const hash = await createCommit(
            {
              subject: String(body.subject ?? ""),
              body: typeof body.body === "string" ? body.body : undefined,
              amend: body.amend === true,
            },
            { cwd: directory },
          );
          return { hash };
        });
        return Response.json({ jobId }, { status: 202 });
      }
```

`readPaths` 放在 `startJob` 附近：

```ts
/** 读取路径数组参数：只接受非空字符串，其余过滤 */
function readPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}
```

替换现有 `/git-push` case：

```ts
      case "/git-push": {
        const remote = typeof body.remote === "string" ? body.remote : undefined;
        const branch = typeof body.branch === "string" ? body.branch : undefined;
        const setUpstream = body.setUpstream === true;
        const jobId = startJob(() => push({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }, remote, branch, setUpstream));
        return Response.json({ jobId }, { status: 202 });
      }
```

- [ ] **Step 4: 跑测试** → 通过；再跑 `packages/openchamber/service/__tests__` 全量。

- [ ] **Step 5: 提交** `git add -A && git commit -m "feat(openchamber): 新增工作区 service 路由"`。

---

## Task 7: 面板 service 客户端与 `runJob<T>`

**Files:**
- Modify: `packages/openchamber/panel/service.ts`
- Test: `packages/openchamber/panel/__tests__/service.test.ts`（追加用例）

**Interfaces:**
- Produces（`ServiceClient` 上新增）：

```ts
getWorkspaceStatus(directory: string): Promise<WorkspaceStatus>
getWorkspaceDiff(directory: string, path: string, section: WorkspaceDiffSection): Promise<FileDiff>
stageFiles(directory: string, paths: string[]): Promise<{ success: true; status: WorkspaceStatus }>
unstageFiles(directory: string, paths: string[]): Promise<{ success: true; status: WorkspaceStatus }>
discardFiles(directory: string, paths: string[]): Promise<{ success: true; status: WorkspaceStatus }>
createCommit(directory: string, input: { subject: string; body?: string; amend?: boolean }): Promise<{ hash: string } | undefined>
push(directory: string, options?: { remote?: string; branch?: string; setUpstream?: boolean }): Promise<void>
```

- [ ] **Step 1: 追加测试**（模仿现有 `mockJob` 模式；断言 path/body 与 result 透传）

```ts
it('createCommit 通过 job 拿到 hash', async () => {
  mockHost.serviceRequest
    .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'j1' }) })
    .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ state: 'done', result: { hash: 'abc123' } }) });
  const client = createServiceClient(mockHost);
  await expect(client.createCommit('/repo', { subject: 's' })).resolves.toEqual({ hash: 'abc123' });
  expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
    method: 'POST', path: '/git-commit', body: JSON.stringify({ directory: '/repo', subject: 's' }),
  });
});

it('push 透传 setUpstream 参数', async () => {
  mockHost.serviceRequest.mockResolvedValue({ status: 202, body: JSON.stringify({ jobId: 'j2' }) })
    .mockResolvedValueOnce({ status: 202, body: JSON.stringify({ jobId: 'j2' }) })
    .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ state: 'done' }) });
  const client = createServiceClient(mockHost);
  await client.push('/repo', { remote: 'origin', branch: 'main', setUpstream: true });
  expect(mockHost.serviceRequest).toHaveBeenNthCalledWith(1, {
    method: 'POST', path: '/git-push',
    body: JSON.stringify({ directory: '/repo', remote: 'origin', branch: 'main', setUpstream: true }),
  });
});
```

- [ ] **Step 2: 实现**

`service.ts`：

- `runJob` 改为返回结果：

```ts
  async function runJob<T = void>(path: string, body: Record<string, unknown>): Promise<T | undefined> {
    // …现有实现…
    let status: { state: 'running' | 'done' | 'failed'; error?: string; result?: T };
    // …
    if (status.state === 'done') return status.result;
```

- 新增方法（靠近现有 `getStatus`）：

```ts
  async function getWorkspaceStatus(directory: string): Promise<WorkspaceStatus> {
    return serviceCall<WorkspaceStatus>('git-workspace-status', { directory });
  }

  async function getWorkspaceDiff(
    directory: string,
    path: string,
    section: WorkspaceDiffSection,
  ): Promise<FileDiff> {
    return serviceCall<FileDiff>('git-workspace-diff', { directory, path, section });
  }

  async function stageFiles(directory: string, paths: string[]) {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-stage', { directory, paths });
  }

  async function unstageFiles(directory: string, paths: string[]) {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-unstage', { directory, paths });
  }

  async function discardFiles(directory: string, paths: string[]) {
    return serviceCall<{ success: true; status: WorkspaceStatus }>('git-discard', { directory, paths });
  }

  async function createCommit(
    directory: string,
    input: { subject: string; body?: string; amend?: boolean },
  ): Promise<{ hash: string } | undefined> {
    return runJob<{ hash: string }>('git-commit', { directory, ...input });
  }
```

- `push` 改为：

```ts
  async function push(
    directory: string,
    options: { remote?: string; branch?: string; setUpstream?: boolean } = {},
  ) {
    await runJob('git-push', { directory, ...options });
  }
```

- 在返回对象中加入新方法；类型从 `state.ts` 导入 `WorkspaceStatus` / `WorkspaceDiffSection`。

- [ ] **Step 3: 跑测试** `corepack pnpm exec vitest run packages/openchamber/panel/__tests__/service.test.ts` → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 面板 service 客户端支持工作区接口"`。

---

## Task 8: 面板状态切片

**Files:**
- Modify: `packages/openchamber/panel/state.ts`
- Test: `packages/openchamber/panel/__tests__/state.test.ts`（追加）

**Interfaces:**
- Produces（`state.ts`）：`WorkspaceSection`、`WorkspaceDiffSection`、`WorkspaceFileEntry`、`WorkspaceStatus`（与 core 同形）、`PanelState.view`、`PanelState.workspace`。

- [ ] **Step 1: 追加测试**

```ts
it('默认 view 为 history，workspace 切片为空', () => {
  const state = createInitialState();
  expect(state.view).toBe('history');
  expect(state.workspace.status).toBeNull();
  expect(state.workspace.form).toEqual({ subject: '', body: '', amend: false });
});
```

- [ ] **Step 2: 实现**

```ts
export type WorkspaceSection = 'staged' | 'unstaged';
export type WorkspaceDiffSection = WorkspaceSection | 'untracked';

export interface WorkspaceFileEntry {
  path: string;
  oldPath?: string;
  status: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
}

export interface WorkspaceStatus {
  currentBranch: string;
  hasCommits: boolean;
  upstream: string | null;
  remotes: string[];
  ahead: number;
  behind: number;
  staged: WorkspaceFileEntry[];
  unstaged: WorkspaceFileEntry[];
  conflicted: string[];
}

export interface WorkspaceState {
  status: WorkspaceStatus | null;
  loading: boolean;
  refreshFailed: boolean;
  selected: { path: string; section: WorkspaceSection } | null;
  diff: FileDiff | null;
  diffLoading: boolean;
  form: { subject: string; body: string; amend: boolean };
  busy: boolean;
}
```

`PanelState` 增加 `view: 'history' | 'workspace';` 与 `workspace: WorkspaceState;`；`createInitialState()` 增加：

```ts
    view: 'history',
    workspace: {
      status: null,
      loading: false,
      refreshFailed: false,
      selected: null,
      diff: null,
      diffLoading: false,
      form: { subject: '', body: '', amend: false },
      busy: false,
    },
```

`FileDiff` 增加 `binary?: boolean; truncated?: boolean;`。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 新增工作区状态切片"`。

---

## Task 9: 视图导航 `view-nav`

**Files:**
- Create: `packages/openchamber/panel/components/view-nav.ts`
- Modify: `packages/openchamber/panel/components/index.ts`
- Test: `packages/openchamber/panel/__tests__/view-nav.test.ts`

- [ ] **Step 1: 写测试**

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { createViewNav } from '../components/view-nav';
import { setState, createInitialState, stateManager } from '../state';

beforeEach(() => {
  stateManager.setState(() => createInitialState());
});

it('渲染两项并以去重文件数显示徽标', () => {
  setState(s => {
    s.workspace.status = {
      currentBranch: 'main', hasCommits: true, upstream: null, remotes: [], ahead: 0, behind: 0,
      staged: [{ path: 'a.ts', status: 'modified' }],
      unstaged: [{ path: 'a.ts', status: 'modified' }, { path: 'b.ts', status: 'untracked' }],
      conflicted: [],
    };
  });
  const container = document.createElement('div');
  createViewNav(container, () => {});
  expect(container.querySelectorAll('[data-view]').length).toBe(2);
  expect(container.querySelector('[data-badge]')?.textContent).toBe('2');
});

it('点击切换视图并触发回调', () => {
  const container = document.createElement('div');
  const calls: string[] = [];
  createViewNav(container, view => calls.push(view));
  (container.querySelector('[data-view="workspace"]') as HTMLElement).click();
  expect(calls).toEqual(['workspace']);
});
```

- [ ] **Step 2: 实现**

组件订阅 `['view', 'workspace']`，徽标 = `new Set([...staged, ...unstaged].map(e => e.path)).size`；`0` 时 `hidden`。渲染两个按钮 `data-view="workspace|history"`，选中类 `gm-view-nav-active` 与 `aria-selected`。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区视图导航"`。

---

## Task 10: 文件列表 `workspace-file-list`

**Files:**
- Create: `packages/openchamber/panel/components/workspace-file-list.ts`
- Modify: `packages/openchamber/panel/components/index.ts`
- Test: `packages/openchamber/panel/__tests__/workspace-file-list.test.ts`

- [ ] **Step 1: 写测试**（渲染计数、行内按钮不触发选中、全部按钮、空态禁用、MM 圆点）

```ts
import { describe, it, expect } from 'vitest';
import { createWorkspaceFileList } from '../components/workspace-file-list';

function setup(overrides = {}) {
  const container = document.createElement('div');
  const calls = { select: [] as string[], action: [] as string[], all: 0, menu: [] as string[] };
  const handle = createWorkspaceFileList(container, {
    section: 'unstaged',
    entries: [
      { path: 'a.ts', status: 'modified', additions: 2, deletions: 1 },
      { path: 'dir/b.ts', status: 'untracked' },
    ],
    selectedPath: null,
    busy: false,
    otherSidePaths: new Set(['a.ts']),
    onSelect: p => calls.select.push(p),
    onAction: p => calls.action.push(p),
    onAll: () => { calls.all += 1; },
    onContextMenu: (_, p) => calls.menu.push(p),
    ...overrides,
  });
  return { container, calls, handle };
}

it('渲染标题计数、行与全部按钮', () => {
  const { container } = setup();
  expect(container.querySelector('.gm-workspace-section-count')?.textContent).toBe('2');
  expect(container.querySelectorAll('[data-path]').length).toBe(2);
});

it('行内按钮触发 action 而不触发 select', () => {
  const { container, calls } = setup();
  (container.querySelector('[data-path="a.ts"] [data-action="toggle"]') as HTMLElement).click();
  expect(calls.action).toEqual(['a.ts']);
  expect(calls.select).toEqual([]);
});

it('所有条目都有另一侧改动时才显示圆点', () => {
  const { container } = setup();
  expect(container.querySelector('[data-path="a.ts"] .gm-workspace-both')).not.toBeNull();
  expect(container.querySelector('[data-path="dir/b.ts"] .gm-workspace-both')).toBeNull();
});

it('空列表时全部按钮禁用', () => {
  const { container } = setup({ entries: [] });
  expect((container.querySelector('[data-action="all"]') as HTMLButtonElement).disabled).toBe(true);
});
```

- [ ] **Step 2: 实现**

API（与计划头部一致）：

```ts
export interface WorkspaceFileListOptions {
  section: WorkspaceSection;
  entries: WorkspaceFileEntry[];
  selectedPath: string | null;
  busy: boolean;
  otherSidePaths: Set<string>;
  onSelect: (path: string) => void;
  onAction: (path: string) => void;
  onAll: () => void;
  onContextMenu: (event: MouseEvent, path: string) => void;
}
export interface WorkspaceFileListHandle {
  update: (next: Partial<WorkspaceFileListOptions>) => void;
  dispose: () => void;
}
```

实现要点：
- 用 `buildFileTree(entries.map(toDiffLike))` 复用目录树构建；`toDiffLike` 把 `WorkspaceFileEntry` 映射成 `FileDiff`（`lines: []`，统计缺省 0）。
- 行元素类名：`gm-workspace-file gm-file-diff-item`，`data-path`、`role="option"`、`aria-selected`；统计仅在 `entry.additions !== undefined` 时渲染；另一侧交集渲染 `<span class="gm-workspace-both" title="…">•</span>`。
- 行内按钮 `<button data-action="toggle">+</button>`（staged 用 `−`），`click` 内 `stopPropagation()` 后调 `onAction`。
- 头部：`<span class="gm-workspace-section-title">${t('workspace.staged'|'workspace.unstaged')} <span class="gm-workspace-section-count">${n}</span></span>` + `<button data-action="all">${t(staged?'workspace.unstageAll':'workspace.stageAll')}</button>`。
- 键盘：`ArrowUp/ArrowDown/Home/End` 在 `[data-path]` 之间移动并 `onSelect`。
- 空态：`<div class="gm-workspace-empty">${t('workspace.cleanBody')}</div>`（仅列表区域，不占整个中栏）。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区文件列表组件"`。

---

## Task 11: 提交表单 `commit-form`

**Files:**
- Create: `packages/openchamber/panel/components/commit-form.ts`
- Modify: `packages/openchamber/panel/components/index.ts`
- Test: `packages/openchamber/panel/__tests__/commit-form.test.ts`

- [ ] **Step 1: 写测试**

```ts
import { describe, it, expect } from 'vitest';
import { createCommitForm } from '../components/commit-form';

function setup(overrides = {}) {
  const container = document.createElement('div');
  const submits: boolean[] = [];
  const changes: Array<{ subject: string }> = [];
  const form = createCommitForm(container, {
    initial: { subject: '', body: '', amend: false },
    hasStaged: true,
    canAmend: true,
    busy: false,
    onChange: values => changes.push(values as any),
    onSubmit: push => submits.push(push),
    ...overrides,
  });
  return { container, form, submits, changes };
}

it('无 subject 时提交按钮禁用，输入后启用', () => {
  const { container } = setup();
  const commit = container.querySelector('[data-action="commit"]') as HTMLButtonElement;
  expect(commit.disabled).toBe(true);
  const subject = container.querySelector('[data-role="subject"]') as HTMLInputElement;
  subject.value = '标题';
  subject.dispatchEvent(new Event('input'));
  expect(commit.disabled).toBe(false);
});

it('无已暂存且未勾 Amend 时禁用，勾选 Amend 后启用', () => {
  const { container } = setup({ hasStaged: false });
  const subject = container.querySelector('[data-role="subject"]') as HTMLInputElement;
  subject.value = '标题';
  subject.dispatchEvent(new Event('input'));
  const commit = container.querySelector('[data-action="commit"]') as HTMLButtonElement;
  expect(commit.disabled).toBe(true);
  (container.querySelector('[data-role="amend"]') as HTMLInputElement).click();
  expect(commit.disabled).toBe(false);
});

it('Cmd/Ctrl+Enter 触发提交，Shift+Enter 不触发', () => {
  const { container, submits } = setup();
  const subject = container.querySelector('[data-role="subject"]') as HTMLInputElement;
  subject.value = 'x';
  subject.dispatchEvent(new Event('input'));
  subject.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  expect(submits).toEqual([false]);
});

it('hasStaged=false 时「提交并推送」同样禁用', () => {
  const { container } = setup({ hasStaged: false });
  const subject = container.querySelector('[data-role="subject"]') as HTMLInputElement;
  subject.value = 'x';
  subject.dispatchEvent(new Event('input'));
  expect((container.querySelector('[data-action="commit-push"]') as HTMLButtonElement).disabled).toBe(true);
});
```

- [ ] **Step 2: 实现**

API 见计划头部；渲染：

```
<div class="gm-commit-form">
  <input data-role="subject" placeholder=… />
  <textarea data-role="body" rows="3" placeholder=…></textarea>
  <label class="gm-commit-amend">
    <input type="checkbox" data-role="amend" /> <span>t('workspace.amend')</span>
    <span class="gm-commit-amend-warning" hidden>t('workspace.amendWarning')</span>
  </label>
  <div class="gm-commit-actions">
    <button data-action="commit">t('workspace.commit')</button>
    <button data-action="commit-push">t('workspace.commitAndPush')</button>
  </div>
</div>
```

`update({ hasStaged, canAmend, busy })` 重算禁用；`canAmend=false` 时 checkbox 禁用并取消勾选；`keydown` 在 subject/body 上处理 `(ctrl||meta) && Enter`。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区提交表单组件"`。

---

## Task 12: 差异预览 `workspace-diff-preview`

**Files:**
- Create: `packages/openchamber/panel/components/workspace-diff-preview.ts`
- Modify: `packages/openchamber/panel/components/index.ts`
- Test: `packages/openchamber/panel/__tests__/workspace-diff-preview.test.ts`

- [ ] **Step 1: 写测试**

```ts
import { describe, it, expect } from 'vitest';
import { createWorkspaceDiffPreview } from '../components/workspace-diff-preview';

it('未选中时显示提示', () => {
  const container = document.createElement('div');
  createWorkspaceDiffPreview(container).update({
    selection: null, pathLabel: null, statusLabel: null, sectionLabel: null, diff: null, loading: false,
  });
  expect(container.textContent).toContain('Select a file');
});

it('二进制文件不给逐行内容', () => {
  const container = document.createElement('div');
  createWorkspaceDiffPreview(container).update({
    selection: { path: 'a.png', section: 'unstaged' },
    pathLabel: 'a.png', statusLabel: 'M', sectionLabel: 'Unstaged',
    diff: { path: 'a.png', additions: 0, deletions: 0, lines: [], binary: true },
    loading: false,
  });
  expect(container.textContent).toContain('Binary file');
});

it('显示 section 标签与统计', () => {
  const container = document.createElement('div');
  createWorkspaceDiffPreview(container).update({
    selection: { path: 'a.ts', section: 'staged' },
    pathLabel: 'a.ts', statusLabel: 'M', sectionLabel: 'Staged',
    diff: { path: 'a.ts', additions: 3, deletions: 1, lines: [{ type: 'add', content: 'x', newLine: 1 }] },
    loading: false,
  });
  expect(container.textContent).toContain('Staged');
  expect(container.textContent).toContain('+3');
  expect(container.textContent).toContain('-1');
});
```

（测试里的英文文案来自 i18n 的 en 字典，测试前 `setLocale('en')`。）

- [ ] **Step 2: 实现**

`update()` 重绘标题 + 内容：
- 标题：状态徽标（复用 `getStatusClass`）+ 路径（`old → new` 已由 `pathLabel` 提供）+ section 文案 + `+N −M`。
- `loading` → `<div class="gm-workspace-diff-loading">…</div>`。
- `binary` → `t('workspace.binary')`；`truncated` → `t('workspace.truncated')`；`lines.length === 0` → `t('file.noDiff')`。
- 否则用 `renderDiffLines(content, diff.lines, { layout })`，布局用 `createDiffLayoutToggle` 切换，标题右侧放布局切换与换行按钮（复用 `diff-lines.createDiffLayoutToggle`）。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区差异预览组件"`。

---

## Task 13: 工作区右键菜单

**Files:**
- Create: `packages/openchamber/panel/components/workspace-context-menu.ts`
- Modify: `packages/openchamber/panel/components/index.ts`
- Test: `packages/openchamber/panel/__tests__/workspace-context-menu.test.ts`

- [ ] **Step 1: 写测试**（菜单项按 section 裁剪、点击后调用对应动作并关闭）

```ts
import { describe, it, expect, afterEach } from 'vitest';
import { showWorkspaceContextMenu, hideWorkspaceContextMenu } from '../components/workspace-context-menu';

afterEach(() => hideWorkspaceContextMenu());

it('未暂存文件提供暂存与丢弃', () => {
  const actions = { onStage: vi.fn(), onUnstage: vi.fn(), onDiscard: vi.fn(), onShowDiff: vi.fn(), onCopyPath: vi.fn(), onOpenFile: vi.fn() };
  showWorkspaceContextMenu(new MouseEvent('contextmenu'), 'unstaged', 'modified', actions);
  const labels = [...document.querySelectorAll('.gm-ctx-item')].map(el => el.textContent);
  expect(labels.some(text => text?.includes('Stage'))).toBe(true);
  expect(labels.some(text => text?.includes('Discard'))).toBe(true);
  expect(labels.some(text => text?.includes('Unstage'))).toBe(false);
});
```

- [ ] **Step 2: 实现**

沿用 `context-menu.ts` 的 `.gm-ctx-*` 样式与 `hideContextMenu` 思路：
- 未暂存：暂存 / 丢弃更改 / 显示差异 / 复制路径 / 打开文件。
- 已暂存：取消暂存 / 显示差异 / 复制路径 / 打开文件。
- 冲突文件额外显示提示项（禁用，文案 `workspace.conflictStageHint`）。
- 点击项后关闭菜单并执行动作；`Escape`/点击外部关闭。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区右键菜单"`。

---

## Task 14: 工作区视图编排（渲染/选中/操作）

**Files:**
- Create: `packages/openchamber/panel/components/workspace-view.ts`
- Modify: `packages/openchamber/panel/components/index.ts`
- Test: `packages/openchamber/panel/__tests__/workspace-view.test.ts`

**Interfaces:**
- Consumes：Task 7 的 service client、Task 8 的状态、Task 9-13 的组件、`errorText`。
- Produces：`createWorkspaceView(center, preview, options): WorkspaceViewHandle`（见计划头部签名）。

- [ ] **Step 1: 写测试**（mock service）

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createWorkspaceView } from '../components/workspace-view';
import { createInitialState, stateManager, getState, setState } from '../state';
import type { WorkspaceStatus } from '../state';

const status: WorkspaceStatus = {
  currentBranch: 'main', hasCommits: true, upstream: 'origin/main', remotes: ['origin'], ahead: 0, behind: 0,
  staged: [{ path: 's.ts', status: 'modified', additions: 1, deletions: 0 }],
  unstaged: [{ path: 'u.ts', status: 'modified', additions: 2, deletions: 1 }],
  conflicted: [],
};

function createService() {
  return {
    getWorkspaceStatus: vi.fn().mockResolvedValue(status),
    getWorkspaceDiff: vi.fn().mockResolvedValue({ path: 'u.ts', additions: 1, deletions: 0, lines: [] }),
    stageFiles: vi.fn().mockResolvedValue({ success: true, status: { ...status, unstaged: [], staged: [...status.staged, status.unstaged[0]] } }),
    unstageFiles: vi.fn(),
    discardFiles: vi.fn(),
    createCommit: vi.fn(),
    push: vi.fn(),
  } as any;
}

function options(service: any) {
  return {
    service, directory: '/repo', progress: { start: () => {}, done: () => {} },
    confirm: vi.fn().mockResolvedValue(true), alert: vi.fn(),
    toast: vi.fn(), onCommitted: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(() => {
  stateManager.setState(() => createInitialState());
});

it('首次刷新后默认选中第一个未暂存文件并加载差异', async () => {
  const service = createService();
  const center = document.createElement('div');
  const preview = document.createElement('div');
  const view = createWorkspaceView(center, preview, options(service));
  await view.refreshNow();
  expect(getState().workspace.selected).toEqual({ path: 'u.ts', section: 'unstaged' });
  expect(service.getWorkspaceDiff).toHaveBeenCalledWith('/repo', 'u.ts', 'unstaged');
  view.dispose();
});

it('暂存后选中推进到同列表下一个文件', async () => {
  // 两个未暂存文件 → 操作第一个后应选中第二个
  // …构造两文件 status、点击行内按钮、断言 selected…
});
```

- [ ] **Step 2: 实现（本任务只做渲染/选中/操作，轮询留到 Task 15）**

要点：
- `render()`：中栏结构 `gm-workspace`（顶部刷新失败条 + 两个 `gm-workspace-section` + 表单宿主）；表单只创建一次，列表区域用 `createWorkspaceFileList` 的 `update()` 更新，避免轮询导致输入框失焦。
- `applyStatus(status)`：写入 `state.workspace.status`；若 `selected` 仍存在于对应列表则保留，否则默认选第一个未暂存/已暂存；选中变化时 `loadDiff`。
- `nextSelectionAfter(status, section, path)`：同列表该文件之后的下一个，到末尾从头；列表空则另一侧第一个；都空返回 `null`。
- `runAction(kind, path, section)`：`busy` 防重入；丢弃先 `options.confirm`（untracked 用危险样式）；成功后用返回的 `status` 更新并推进选中；失败 `options.toast('error', errorText(e))` 后 `refreshNow()`。
- `runAll(section)`：对整侧调用 stage/unstage，成功后默认选中另一侧第一个。
- `loadDiff`：序号防串台；`section === 'staged'` 传 `staged`，未暂存里 `status === 'untracked'` 传 `untracked`，其余传 `unstaged`。
- 右键菜单接 `showWorkspaceContextMenu`。
- 键盘/焦点沿用列表组件的 `↑/↓/Home/End`。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区视图渲染与文件操作"`。

---

## Task 15: 工作区视图轮询、提交与推送

**Files:**
- Modify: `packages/openchamber/panel/components/workspace-view.ts`
- Test: `packages/openchamber/panel/__tests__/workspace-view.test.ts`（追加）

- [ ] **Step 1: 追加测试**

```ts
it('可见时每 3 秒轮询，隐藏/离开视图后停止', async () => {
  vi.useFakeTimers();
  const service = createService();
  const view = createWorkspaceView(document.createElement('div'), document.createElement('div'), options(service));
  view.setActive(true);
  await vi.advanceTimersByTimeAsync(0);
  const callsAfterEnter = service.getWorkspaceStatus.mock.calls.length;
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.getWorkspaceStatus.mock.calls.length).toBeGreaterThan(callsAfterEnter);
  view.setActive(false);
  const afterStop = service.getWorkspaceStatus.mock.calls.length;
  await vi.advanceTimersByTimeAsync(9000);
  expect(service.getWorkspaceStatus.mock.calls.length).toBe(afterStop);
  view.dispose();
  vi.useRealTimers();
});

it('提交成功后清空表单并刷新历史', async () => {
  const service = createService();
  service.createCommit.mockResolvedValue({ hash: 'abcdef1234567890' });
  const opts = options(service);
  setState(s => { s.workspace.form = { subject: '标题', body: '正文', amend: false }; });
  const view = createWorkspaceView(document.createElement('div'), document.createElement('div'), opts);
  await view.refreshNow();
  // 触发提交（通过表单按钮）
  (document.querySelector('[data-action="commit"]') as HTMLElement).click();
  await vi.waitFor(() => expect(opts.onCommitted).toHaveBeenCalled());
  expect(getState().workspace.form).toEqual({ subject: '', body: '', amend: false });
  view.dispose();
});

it('无 upstream 时先确认再带 setUpstream 推送', async () => {
  const service = createService();
  service.getWorkspaceStatus.mockResolvedValue({ ...status, upstream: null });
  service.createCommit.mockResolvedValue({ hash: 'abcdef1' });
  const opts = options(service);
  const view = createWorkspaceView(document.createElement('div'), document.createElement('div'), opts);
  await view.refreshNow();
  setState(s => { s.workspace.form = { subject: '标题', body: '', amend: false }; });
  (document.querySelector('[data-action="commit-push"]') as HTMLElement).click();
  await vi.waitFor(() => expect(service.push).toHaveBeenCalledWith('/repo', { remote: 'origin', branch: 'main', setUpstream: true }));
  expect(opts.confirm).toHaveBeenCalled();
  view.dispose();
});
```

- [ ] **Step 2: 实现**

- `setActive(active)`：进入时 `refreshNow()` + `startPolling()`；离开 `stopPolling()`。
- 轮询：`window.setInterval(..., 3000)`；条件 `active && !busy && document.visibilityState === 'visible'`；请求进行中不叠加（`inFlight` 标志）。
- `window.addEventListener('focus', onFocus)`：500ms 去抖后刷新；`document.visibilitychange` 可见时立即刷新。
- 提交：`createCommit` → 清空表单 → `options.onCommitted()` → `refreshNow()` → 若 push 则 `pushAfterCommit(status)`。
- `pushAfterCommit`：无 remotes → `alert(t('workspace.noRemotes'))`；无 upstream → `confirm(t('workspace.noUpstreamBody', { target }))`，取消则 `toast('info', t('workspace.notPushed'))`；推送失败 `alert(t('workspace.pushFailed') + '\n' + errorText(e))`。
- 提交失败：`alert(t('workspace.hookFailed') + '\n\n' + errorText(e))`，表单保留；`busy` 与进度条在 `finally` 复位。

- [ ] **Step 3: 跑测试** → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区轮询、提交与推送"`。

---

## Task 16: 样式与 i18n

**Files:**
- Modify: `packages/openchamber/panel/styles.css`
- Modify: `packages/openchamber/panel/i18n.ts`
- Test: `packages/openchamber/panel/__tests__/i18n.test.ts`（现有全等断言自动覆盖）

- [ ] **Step 1: 追加 CSS**（全部使用现有 `--gm-*` 变量）

```css
.gm-view-nav { display: flex; flex-direction: column; padding: 4px 0; border-bottom: 1px solid var(--gm-border); }
.gm-view-nav-item { display: flex; align-items: center; gap: 6px; padding: 6px 12px; background: none; border: 0; color: var(--gm-fg); cursor: pointer; text-align: left; }
.gm-view-nav-item:hover { background: var(--gm-hover); }
.gm-view-nav-active { background: var(--gm-selected); }
.gm-view-nav-badge { margin-left: auto; min-width: 18px; padding: 0 5px; border-radius: 9px; background: var(--gm-accent); color: var(--gm-accent-fg); font-size: 11px; text-align: center; }
.gm-workspace { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.gm-workspace-lists { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.gm-workspace-section { display: flex; flex-direction: column; min-height: 0; }
.gm-workspace-section + .gm-workspace-section { border-top: 1px solid var(--gm-border); }
.gm-workspace-section-header { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 12px; color: var(--gm-muted); position: sticky; top: 0; background: var(--gm-bg); }
.gm-workspace-section-count { color: var(--gm-muted); }
.gm-workspace-all { margin-left: auto; }
.gm-workspace-file { position: relative; }

.gm-workspace-file-action { margin-left: 6px; visibility: hidden; }
.gm-workspace-file:hover .gm-workspace-file-action { visibility: visible; }
.gm-workspace-both { color: var(--gm-accent); font-size: 14px; line-height: 1; }
.gm-workspace-form-host { border-top: 1px solid var(--gm-border); padding: 8px 10px; }
.gm-commit-form { display: flex; flex-direction: column; gap: 6px; }
.gm-commit-form input[type="text"], .gm-commit-form textarea { width: 100%; box-sizing: border-box; }
.gm-commit-actions { display: flex; gap: 8px; justify-content: flex-end; }
.gm-commit-amend { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--gm-muted); }
.gm-commit-amend-warning { color: var(--gm-warn); }
.gm-workspace-empty { padding: 16px; color: var(--gm-muted); text-align: center; }
.gm-workspace-refresh-error { display: flex; gap: 8px; align-items: center; padding: 6px 10px; color: var(--gm-warn); }
```

（若 `--gm-warn`/`--gm-hover` 等变量名不存在，改用 `styles.css` 中已有的对应变量；实现时先 `grep -- '--gm-'` 确认。）

- [ ] **Step 2: 补 i18n key**

英文（`en`）、简体（`zh-CN`）、繁体（`zh-TW`）按下列值；其余 9 种语言按相同 key 与语义翻译，语体对齐相邻 key，保留 `{name}` 占位符：

```ts
  'dialog.error': 'Error' / '错误' / '錯誤',
  'workspace.localChanges': 'Local Changes' / '本地更改' / '本機變更',
  'workspace.allCommits': 'All Commits' / '所有提交' / '所有提交',
  'workspace.unstaged': 'Unstaged' / '未暂存' / '未暫存',
  'workspace.staged': 'Staged' / '已暂存' / '已暫存',
  'workspace.stageAll': 'Stage All' / '全部暂存' / '全部暫存',
  'workspace.unstageAll': 'Unstage All' / '全部取消暂存' / '全部取消暫存',
  'workspace.stage': 'Stage' / '暂存' / '暫存',
  'workspace.unstage': 'Unstage' / '取消暂存' / '取消暫存',
  'workspace.discard': 'Discard Changes' / '丢弃更改' / '丟棄變更',
  'workspace.discardTrackedConfirm': 'Discard changes in {path}?' / '丢弃 {path} 的更改？' / '丟棄 {path} 的變更？',
  'workspace.discardUntrackedConfirm': 'Delete untracked file {path}? This cannot be undone.' / '删除未跟踪文件 {path}？此操作不可恢复。' / '刪除未跟蹤檔案 {path}？此操作無法復原。',
  'workspace.commitSubject': 'Commit subject' / '提交标题' / '提交標題',
  'workspace.commitDescription': 'Description' / '描述' / '描述',
  'workspace.amend': 'Amend' / '修补上次提交' / '修補上次提交',
  'workspace.amendWarning': 'This rewrites the latest commit' / '将改写最近一次提交' / '將改寫最近一次提交',
  'workspace.commit': 'Commit' / '提交' / '提交',
  'workspace.commitAndPush': 'Commit & Push' / '提交并推送' / '提交並推送',
  'workspace.commitSuccess': 'Committed {hash}' / '已提交 {hash}' / '已提交 {hash}',
  'workspace.pushSuccess': 'Pushed to {upstream}' / '已推送到 {upstream}' / '已推送到 {upstream}',
  'workspace.pushFailed': 'Commit succeeded, push failed' / '提交成功，推送失败' / '提交成功，推送失敗',
  'workspace.notPushed': 'Committed, not pushed' / '已提交，未推送' / '已提交，未推送',
  'workspace.noUpstreamBody': 'Set upstream to {target} and push?' / '设置 upstream 到 {target} 并推送？' / '設定 upstream 到 {target} 並推送？',
  'workspace.noRemotes': 'No remote repository configured' / '未配置远程仓库' / '未設定遠端儲存庫',
  'workspace.pushRejected': 'Push rejected; pull first, then push again' / '推送被拒绝，请先拉取再推送' / '推送被拒絕，請先拉取再推送',
  'workspace.conflictBadge': 'Conflict' / '冲突' / '衝突',
  'workspace.conflictStageHint': 'Staging marks the conflict as resolved' / '暂存将把冲突标记为已解决' / '暫存將把衝突標記為已解決',
  'workspace.untracked': 'Untracked' / '未跟踪' / '未跟蹤',
  'workspace.bothSides': 'Also has changes on the other side' / '另一侧也有改动' / '另一側也有變更',
  'workspace.selectFile': 'Select a file to view its diff' / '选择文件查看差异' / '選擇檔案查看差異',
  'workspace.cleanTitle': 'No uncommitted changes' / '没有未提交的更改' / '沒有未提交的變更',
  'workspace.cleanBody': 'Working tree is clean' / '工作区是干净的' / '工作區是乾淨的',
  'workspace.refreshFailed': 'Failed to refresh status' / '状态刷新失败' / '狀態重新整理失敗',
  'workspace.retry': 'Retry' / '重试' / '重試',
  'workspace.binary': 'Binary file' / '二进制文件' / '二進位檔案',
  'workspace.truncated': 'File too large to preview' / '文件过大，无法预览' / '檔案過大，無法預覽',
  'workspace.hookFailed': 'Commit failed' / '提交失败' / '提交失敗',
  'workspace.commitEmpty': 'Commit message cannot be empty' / '提交信息不能为空' / '提交資訊不能為空',
```

- [ ] **Step 3: 跑 i18n 测试** `corepack pnpm exec vitest run packages/openchamber/panel/__tests__/i18n.test.ts` → 通过。

- [ ] **Step 4: 提交** `git add -A && git commit -m "feat(openchamber): 工作区样式与文案"`。

---

## Task 17: main.ts 接线与默认视图

**Files:**
- Modify: `packages/openchamber/panel/main.ts`
- Modify: `packages/openchamber/panel/components/dialogs.ts`（新增 `showAlertDialog` 与 `onCancel` 参数）
- Test: `packages/openchamber/panel/__tests__/main.test.ts`（追加）
- Test: `packages/openchamber/panel/__tests__/dialogs.test.ts`（追加 alert 用例）

- [ ] **Step 1: 扩展 `showConfirmDialog` 并新增 `showAlertDialog`**

```ts
export function showConfirmDialog(
  message: string,
  onConfirm: () => void | Promise<void>,
  danger = false,
  onCancel?: () => void,
): void {
  // …现有实现…
  const close = (reason: 'confirm' | 'cancel'): void => {
    kit.disposeAll();
    overlay.remove();
    if (reason === 'cancel') onCancel?.();
  };
  // cancel 按钮与遮罩点击 → close('cancel')；确认按钮 → close('confirm') 后 onConfirm()
}

/** 单按钮提示框：用于提交失败等需要完整展示 stderr 的场景 */
export function showAlertDialog(message: string, titleKey = 'dialog.error'): void {
  const kit = new KitHandles();
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-dialog-panel--w480">
        <div class="gm-dialog-title">${t(titleKey)}</div>
        <pre class="gm-dialog-pre"></pre>
        <div class="gm-dialog-actions"><div data-alert-ok class="gm-dialog-slot"></div></div>
      </div>
    </div>`;
  (overlay.querySelector('.gm-dialog-pre') as HTMLElement).textContent = message;
  document.body.appendChild(overlay);
  const close = (): void => { kit.disposeAll(); overlay.remove(); };
  mountBtn(kit, overlay.querySelector('[data-alert-ok]') as HTMLElement, {
    label: t('dialog.ok'), variant: 'default', onClick: close,
  });
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
}
```

`styles.css` 增加 `.gm-dialog-pre { max-height: 40vh; overflow: auto; white-space: pre-wrap; font-size: 12px; margin: 0; }`。

- [ ] **Step 2: main.ts 接线**

在 `render()` 中：

1. 左栏：现有 `branchPanel` 容器上方挂 `createViewNav`：

```ts
const branchPane = contentArea.querySelector('.gm-pane-branch') ??? // 现有代码已创建 branchPanel 容器
```
实际改动：`html`<div class="gm-pane-branch"></div>` 保持不变；在其内部先创建 `<div class="gm-view-nav-host"></div>` 和 `<div class="gm-branch-panel-host"></div>`，把 `createBranchPanel` 挂到后者，`createViewNav` 挂到前者。`branchPanel.style.display` 逻辑改为作用在 `gm-pane-branch` 上。

2. 中栏：在 `commitListPanel` 之后创建：

```ts
const workspacePanel = html`<div class="gm-workspace-pane" hidden></div>`;
contentArea.appendChild(workspacePanel);
```

3. 详情栏：在 `detailPanel` 内、`detailTabs` 之后创建：

```ts
const workspacePreview = html`<div class="gm-workspace-preview" hidden></div>`;
detailPanel.appendChild(workspacePreview);
```

4. 创建工作区视图：

```ts
const workspaceComp = createWorkspaceView(workspacePanel, workspacePreview, {
  service,
  directory: getDir(),
  progress,
  confirm: (message, danger) => new Promise(resolve => {
    showConfirmDialog(message, () => resolve(true), danger ?? false, () => resolve(false));
  }),
  alert: (message) => showAlertDialog(message),
  toast: (kind, message) => { void host.toast({ kind, message }).catch(() => {}); },
  onCommitted: async () => { await loadData(); },
});
disposables.push(workspaceComp);
```

5. `setView(view)`：

```ts
const setView = (view: 'history' | 'workspace'): void => {
  setState(s => { s.view = view; });
  commitListPanel.hidden = view !== 'history';
  workspacePanel.hidden = view !== 'workspace';
  detailTabs.hidden = view !== 'history';
  fileDiffPanel.hidden = view !== 'history' || activeDetailTab !== 'changes';
  commitDetailPanel.hidden = view !== 'history' || activeDetailTab !== 'details';
  workspacePreview.hidden = view !== 'workspace';
  detailResizer.hidden = false;
  workspaceComp.setActive(view === 'workspace');
};
```

`view-nav` 的 `onSelect` 调 `setView`；订到 `state.view` 的变化（`subscribeFields(['view'])`）也可，但直接调用更简单。

6. 默认视图：`render()` 末尾（首次构建时）：

```ts
if (!viewInitialized) {
  viewInitialized = true;
  const status = await workspaceComp.refreshNow();
  const dirty = status ? status.staged.length + status.unstaged.length > 0 : false;
  setView(dirty ? 'workspace' : 'history');
} else {
  setView(getState().view);
}
```

模块级 `let viewInitialized = false;`（目录切换时 `loadData({reset:true})` 会重建，但用户会话内的视图偏好按 `state.view` 保留；仅首次 decide）。

7. 分支点击：现有 `onBranchSelect` 回调开头加 `setView('history')`。

- [ ] **Step 3: 追加测试**

`main.test.ts` 追加：mock service 返回带改动的 status 时，首次加载后 `state.view === 'workspace'` 且中栏工作区可见；不带改动时为 `history`。（复用现有 main 测试的 host mock 方式。）

`dialogs.test.ts` 追加：`showAlertDialog('boom')` 后 `document.querySelector('.gm-dialog-pre')?.textContent === 'boom'`，点击 OK 后移除。

- [ ] **Step 4: 跑测试** `corepack pnpm exec vitest run packages/openchamber/panel` → 通过。

- [ ] **Step 5: 提交** `git add -A && git commit -m "feat(openchamber): 接入工作区视图与默认落地"`。

---

## Task 18: 黑盒场景、文档与全量验证

**Files:**
- Modify: `packages/openchamber/service/__test-blackbox__/service.scenarios.test.mjs`
- Modify: `docs/git-module-feature.md`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: 黑盒场景**（追加到 `service.scenarios.test.mjs`）

```js
test('工作区：暂存 → 提交 → 推送到本地 bare 仓库', async () => {
  const dir = await createRepo();
  const bare = mkdtempSync(join(tmpdir(), 'git-manage-sc-bare-'));
  cleanups.push(bare);
  await git(['init', '--bare'], bare);
  await git(['remote', 'add', 'origin', bare], dir);

  writeFileSync(join(dir, 'ws.txt'), 'hello\n');
  const status = await post('git-workspace-status', { directory: dir });
  assert.equal(status.status, 200);
  assert.ok(status.data.unstaged.some(e => e.path === 'ws.txt'));

  const staged = await post('git-stage', { directory: dir, paths: ['ws.txt'] });
  assert.ok(staged.data.status.staged.some(e => e.path === 'ws.txt'));

  const started = await post('git-commit', { directory: dir, subject: '工作区提交', body: '正文' });
  assert.equal(started.status, 202);
  let result;
  for (let i = 0; i < 200; i += 1) {
    const poll = await post('git-job-status', { jobId: started.data.jobId });
    if (poll.data.state === 'done') { result = poll.data.result; break; }
    if (poll.data.state === 'failed') throw new Error(poll.data.error);
    await new Promise(r => setTimeout(r, 25));
  }
  assert.match(result.hash, /^[0-9a-f]{40}$/);
  assert.equal((await git(['log', '-1', '--format=%s'], dir)), '工作区提交');

  const pushed = await post('git-push', { directory: dir, branch: 'main', setUpstream: true });
  assert.equal(pushed.status, 202);
  for (let i = 0; i < 200; i += 1) {
    const poll = await post('git-job-status', { jobId: pushed.data.jobId });
    if (poll.data.state === 'done') break;
    if (poll.data.state === 'failed') throw new Error(poll.data.error);
    await new Promise(r => setTimeout(r, 25));
  }
  assert.equal(await git(['rev-parse', 'main'], bare), await git(['rev-parse', 'HEAD'], dir));
});
```

- [ ] **Step 2: 文档**

`docs/git-module-feature.md` 2.3 表格改为：

```
| 文件差异查看 | Side-by-side diff | P0 | ✅ |
| 暂存文件 | Stage 文件 | P0 | ✅ |
| 取消暂存 | Unstage 文件 | P0 | ✅ |
| 提交代码 | 创建新提交 | P0 | ✅ |
| 提交并推送 | 提交后推送并可在无 upstream 时设置 | P0 | ✅ |
| 丢弃更改 | 丢弃工作区改动（untracked 为删除） | P1 | ✅ |
| Revert 文件 | 回滚单个文件更改 | P1 | ⬜ |
```

`CHANGELOG.md` Unreleased 增加：

```
### 新增
- 工作区（本地更改）视图：未暂存/已暂存双列表、文件级暂存与丢弃、提交与提交并推送。
```

- [ ] **Step 3: 全量验证**

```bash
corepack pnpm lint
corepack pnpm -r typecheck
corepack pnpm exec vitest run
corepack pnpm --filter git-manager run build
corepack pnpm run test:blackbox
```

期望：全部通过。黑盒需要先构建 openchamber（上面的 build）。

- [ ] **Step 4: 提交** `git add -A && git commit -m "test(openchamber): 工作区黑盒场景与文档"`。

---

## Task 19: 审查与验收

- [ ] 用 `code-review` / 独立 reviewer 子代理审查整个分支 diff（重点：路径安全、空仓库、job 失败、轮询竞争）。
- [ ] 按 spec 第 2 节 8 条验收标准逐条核对，记录证据。
- [ ] 修复审查发现的问题，重跑全量测试。
- [ ] 汇总：改动文件清单、测试命令与结果、已知限制。

## 文件所有权（并行开发用）

| 范围 | 文件 |
| --- | --- |
| core | `packages/core/src/git/{types,diff,workspace,staging,remote}.ts`、`packages/core/src/index.ts`、`packages/core/src/__tests__/workspace-*.test.ts`、`numstat.test.ts` |
| service | `packages/openchamber/service/main.ts`、`service/__tests__/routes-workspace.test.ts` |
| panel 基础 | `panel/state.ts`、`panel/service.ts`、`panel/__tests__/{state,service}.test.ts` |
| 组件 A | `panel/components/{view-nav,workspace-file-list,workspace-context-menu}.ts` + 对应测试 |
| 组件 B | `panel/components/{commit-form,workspace-diff-preview}.ts` + 对应测试 |
| 工作区视图 | `panel/components/workspace-view.ts` + 测试 |
| 接线 | `panel/main.ts`、`panel/components/dialogs.ts`、`panel/styles.css`、`panel/i18n.ts` |
| 黑盒与文档 | `service/__test-blackbox__/service.scenarios.test.mjs`、`docs/git-module-feature.md`、`CHANGELOG.md` |
