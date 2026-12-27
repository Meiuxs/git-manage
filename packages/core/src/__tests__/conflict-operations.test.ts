/**
 * 冲突与进行中操作：状态识别、进度、继续/放弃/跳过、冲突差异与单文件解决
 *
 * 全部用真实临时仓库验证（merge / rebase / cherry-pick / revert 四类操作），
 * 断言 core 对外行为：状态字符串、进度数字、错误文案与文件落盘结果。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  abortOperation,
  continueOperation,
  getConflictDiff,
  getOperationProgress,
  getOperationState,
  isSequenceOperation,
  markResolved,
  resolveWithCurrent,
  resolveWithIncoming,
  skipOperation,
} from '../index.js';

const execFileAsync = promisify(execFile);
let baseDir = '';
let repoDir = '';
let gitDir = '';

/** 执行 git 并返回 stdout；失败直接抛出（用于准备夹具） */
async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

/** 执行 git 但忽略失败（冲突类命令本身以非零退出码表示「有冲突」） */
async function gitAllowFail(args: string[], cwd = repoDir): Promise<void> {
  try {
    await git(args, cwd);
  } catch {
    // 预期可能失败
  }
}

const options = () => ({ cwd: repoDir });
const read = (file: string) => readFileSync(join(repoDir, file), 'utf8');

beforeEach(async () => {
  baseDir = mkdtempSync(join(tmpdir(), 'gm-conflict-'));
  repoDir = join(baseDir, 'repo');
  mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  // 固定行尾：Windows 全局 autocrlf 会让工作区字节与断言不一致
  await git(['config', 'core.autocrlf', 'false']);
  writeFileSync(join(repoDir, 'f.txt'), 'a\nb\nc\n');
  await git(['add', '.']);
  await git(['commit', '-qm', 'base']);
  gitDir = join(repoDir, '.git');
});

afterEach(() => rmSync(baseDir, { recursive: true, force: true }));

/**
 * 让 feat 与 main 各自修改 f.txt 的第二行，返回 feat 提交哈希
 * @param theirs feat 上的第二行
 * @param ours main 上的第二行
 */
async function diverge(theirs: string, ours: string): Promise<string> {
  await git(['checkout', '-qb', 'feat']);
  writeFileSync(join(repoDir, 'f.txt'), `a\n${theirs}\nc\n`);
  await git(['commit', '-qam', 'feat change']);
  const feat = await git(['rev-parse', 'feat']);
  await git(['checkout', '-q', 'main']);
  writeFileSync(join(repoDir, 'f.txt'), `a\n${ours}\nc\n`);
  await git(['commit', '-qam', 'main change']);
  return feat;
}

/** 在 main 上再造一个不碰 f.txt 的提交，然后让指定提交的 revert 与之冲突 */
async function conflictingRevert(): Promise<void> {
  await git(['checkout', '-qb', 'side']);
  writeFileSync(join(repoDir, 'f.txt'), 'a\nside\nc\n');
  await git(['commit', '-qam', 'side change']);
  await git(['checkout', '-q', 'main']);
  writeFileSync(join(repoDir, 'f.txt'), 'a\nmine\nc\n');
  await git(['commit', '-qam', 'my change']);
  await gitAllowFail(['revert', '--no-edit', 'side']);
}

/** 在 feat 上追加一个不碰 f.txt 的提交，供多提交序列使用（结束时停在 main） */
async function extraCleanCommit(): Promise<void> {
  await git(['checkout', '-q', 'feat']);
  writeFileSync(join(repoDir, 'z.txt'), 'z\n');
  await git(['add', 'z.txt']);
  await git(['commit', '-qm', 'clean one']);
  await git(['checkout', '-q', 'main']);
}

/** feat 与 main 分叉且 feat 多一个提交，然后停在 feat 上准备变基到 main（第一个提交冲突） */
async function conflictingRebase(): Promise<void> {
  await diverge('T', 'M');
  await extraCleanCommit();
  await git(['checkout', '-q', 'feat']);
  await gitAllowFail(['rebase', 'main']);
}

describe('进行中操作识别', () => {
  it('干净仓库没有进行中的操作', async () => {
    expect(await getOperationState(options())).toBeNull();
    expect(await getOperationProgress(options())).toBeNull();
  });

  it('识别合并冲突为 merge', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    expect(await getOperationState(options())).toBe('merge');
    expect(await getOperationProgress(options())).toEqual({
      operation: 'merge',
      step: null,
      total: null,
      edit: false,
      remaining: null,
    });
  });

  it('识别变基冲突为 rebase 并给出「第 n / m 个提交」进度', async () => {
    await conflictingRebase();
    expect(await getOperationState(options())).toBe('rebase');
    expect(await getOperationProgress(options())).toEqual({
      operation: 'rebase',
      step: 1,
      total: 2,
      edit: false,
      remaining: null,
    });
  });

  it('变基停在 edit 动作时 edit=true', async () => {
    // feat 上的提交都不与 main 冲突，第一个动作改为 edit 后停在「修改后继续」
    await git(['checkout', '-qb', 'feat']);
    writeFileSync(join(repoDir, 'z.txt'), 'z\n');
    await git(['add', 'z.txt']);
    await git(['commit', '-qm', 'clean one']);
    writeFileSync(join(repoDir, 'y.txt'), 'y\n');
    await git(['add', 'y.txt']);
    await git(['commit', '-qm', 'clean two']);
    await git(['checkout', '-q', 'main']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nM\nc\n');
    await git(['commit', '-qam', 'main change']);
    await git(['checkout', '-q', 'feat']);
    const script = join(baseDir, 'sequence-editor.mjs');
    writeFileSync(
      script,
      'import { readFileSync, writeFileSync } from "node:fs";\n'
      + 'const file = process.argv[2];\n'
      + 'const lines = readFileSync(file, "utf8").split("\\n");\n'
      + 'const index = lines.findIndex((line) => line.startsWith("pick"));\n'
      + 'if (index >= 0) lines[index] = lines[index].replace(/^pick/, "edit");\n'
      + 'writeFileSync(file, lines.join("\\n"));\n',
    );
    const env = { ...process.env, GIT_SEQUENCE_EDITOR: `"${process.execPath}" "${script}"` };
    await execFileAsync('git', ['rebase', '-i', 'main'], { cwd: repoDir, env });
    expect(await getOperationState(options())).toBe('rebase');
    expect(await getOperationProgress(options())).toMatchObject({ operation: 'rebase', step: 1, total: 2, edit: true });
    await abortOperation('rebase', options());
    expect(await getOperationState(options())).toBeNull();
  });

  it('识别单提交 cherry-pick 冲突（没有序列目录）', async () => {
    const feat = await diverge('T', 'M');
    await gitAllowFail(['cherry-pick', feat]);
    expect(existsSync(join(gitDir, 'sequencer'))).toBe(false);
    expect(await getOperationState(options())).toBe('cherry-pick');
    expect(await getOperationProgress(options())).toEqual({
      operation: 'cherry-pick',
      step: null,
      total: null,
      edit: false,
      remaining: 1,
    });
  });

  it('识别 revert 冲突', async () => {
    await conflictingRevert();
    expect(await getOperationState(options())).toBe('revert');
    expect(await getOperationProgress(options())).toMatchObject({ operation: 'revert', remaining: 1 });
  });

  it('多提交 cherry-pick 序列：剩余数含当前提交', async () => {
    const feat = await diverge('T', 'M');
    await extraCleanCommit();
    await gitAllowFail(['cherry-pick', feat, 'feat']);
    expect(await getOperationState(options())).toBe('cherry-pick');
    // 第一个提交冲突：当前 1 个 + 待办里剩余 1 个
    expect(await getOperationProgress(options())).toMatchObject({ operation: 'cherry-pick', remaining: 2 });
    await abortOperation('cherry-pick', options());
    expect(await getOperationState(options())).toBeNull();
  });

  it('手动提交解决冲突后序列仍在进行（无 CHERRY_PICK_HEAD），继续后完成', async () => {
    const feat = await diverge('T', 'M');
    await extraCleanCommit();
    await gitAllowFail(['cherry-pick', feat, 'feat']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nTM\nc\n');
    await git(['add', 'f.txt']);
    await git(['commit', '-qm', 'manual resolve']);
    expect(existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))).toBe(false);
    expect(await getOperationState(options())).toBe('cherry-pick');
    await continueOperation('cherry-pick', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe('clean one');
  });

  it('只剩空待办的序列残留：继续只清理状态，不改 HEAD 与工作区', async () => {
    const head = await git(['rev-parse', 'HEAD']);
    mkdirSync(join(gitDir, 'sequencer'));
    writeFileSync(join(gitDir, 'sequencer', 'todo'), '');
    writeFileSync(join(gitDir, 'sequencer', 'head'), `${head}\n`);
    expect(await getOperationState(options())).toBe('cherry-pick');
    await continueOperation('cherry-pick', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['rev-parse', 'HEAD'])).toBe(head);
    expect(await git(['status', '--porcelain'])).toBe('');
  });

  it('残留的 revert 序列按待办动作识别为 revert', async () => {
    const head = await git(['rev-parse', 'HEAD']);
    mkdirSync(join(gitDir, 'sequencer'));
    writeFileSync(join(gitDir, 'sequencer', 'todo'), `# comment\n\nrevert ${head} base\n`);
    expect(await getOperationState(options())).toBe('revert');
    // 未停在提交上时首行视为已由手动提交完成
    expect(await getOperationProgress(options())).toMatchObject({ operation: 'revert', remaining: 0 });
    rmSync(join(gitDir, 'sequencer'), { recursive: true, force: true });
  });

  it('apply 后端的变基进度取 next / last', async () => {
    mkdirSync(join(gitDir, 'rebase-apply'));
    writeFileSync(join(gitDir, 'rebase-apply', 'next'), '3\n');
    writeFileSync(join(gitDir, 'rebase-apply', 'last'), '5\n');
    expect(await getOperationProgress(options())).toEqual({
      operation: 'rebase',
      step: 3,
      total: 5,
      edit: false,
      remaining: null,
    });
    rmSync(join(gitDir, 'rebase-apply'), { recursive: true, force: true });
  });

  it('变基优先于可能残留的 CHERRY_PICK_HEAD', async () => {
    mkdirSync(join(gitDir, 'rebase-merge'));
    writeFileSync(join(gitDir, 'CHERRY_PICK_HEAD'), '0'.repeat(40) + '\n');
    expect(await getOperationState(options())).toBe('rebase');
    rmSync(join(gitDir, 'rebase-merge'), { recursive: true, force: true });
    expect(await getOperationState(options())).toBe('cherry-pick');
    rmSync(join(gitDir, 'CHERRY_PICK_HEAD'));
  });

  it('linked worktree 中的 cherry-pick 冲突同样能识别', async () => {
    const feat = await diverge('T', 'M');
    const wt = join(baseDir, 'wt');
    await git(['worktree', 'add', '-q', '-b', 'wt-branch', wt, 'main']);
    await gitAllowFail(['cherry-pick', feat], wt);
    expect(await getOperationState({ cwd: wt })).toBe('cherry-pick');
    await abortOperation('cherry-pick', { cwd: wt });
    expect(await getOperationState({ cwd: wt })).toBeNull();
  });

  it('非仓库目录返回 null', async () => {
    const plain = join(baseDir, 'plain');
    mkdirSync(plain);
    expect(await getOperationState({ cwd: plain })).toBeNull();
    expect(await getOperationProgress({ cwd: plain })).toBeNull();
  });
});

describe('isSequenceOperation', () => {
  it('接受四类操作，拒绝其它值', () => {
    for (const value of ['merge', 'rebase', 'cherry-pick', 'revert']) {
      expect(isSequenceOperation(value)).toBe(true);
    }
    for (const value of [null, undefined, '', 'pull', 'MERGE', 1, {}, ['merge']]) {
      expect(isSequenceOperation(value)).toBe(false);
    }
  });
});

describe('继续 / 放弃 / 跳过', () => {
  it('仍有未解决冲突时继续会被拒绝', async () => {
    const feat = await diverge('T', 'M');
    await gitAllowFail(['cherry-pick', feat]);
    await expect(continueOperation('cherry-pick', options())).rejects.toThrow();
    expect(await getOperationState(options())).toBe('cherry-pick');
  });

  it('解决并暂存后继续 cherry-pick 完成且不残留状态', async () => {
    const feat = await diverge('T', 'M');
    await gitAllowFail(['cherry-pick', feat]);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nTM\nc\n');
    await git(['add', 'f.txt']);
    await continueOperation('cherry-pick', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe('feat change');
  });

  it('操作已不在进行中时给出说明下一步的提示，而不是 git 原文', async () => {
    await expect(continueOperation('cherry-pick', options())).rejects.toThrow('没有进行中的cherry-pick操作');
    await expect(abortOperation('rebase', options())).rejects.toThrow('没有进行中的变基操作');
    await expect(skipOperation('revert', options())).rejects.toThrow('没有进行中的revert操作');
    // 操作类型与仓库实际状态不一致同样拦截
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    await expect(continueOperation('cherry-pick', options())).rejects.toThrow('没有进行中的cherry-pick操作');
  });

  it('放弃 revert 回到操作前状态', async () => {
    await conflictingRevert();
    const before = await git(['rev-parse', 'HEAD']);
    await abortOperation('revert', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['rev-parse', 'HEAD'])).toBe(before);
    expect(read('f.txt')).toBe('a\nmine\nc\n');
  });

  it('继续 revert 使用原提交信息（非交互编辑器）', async () => {
    await conflictingRevert();
    // 解决为真正撤销 side 的改动
    writeFileSync(join(repoDir, 'f.txt'), 'a\nb\nc\n');
    await git(['add', 'f.txt']);
    await continueOperation('revert', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe('Revert "side change"');
  });

  it('合并冲突解决后继续合并完成合并提交', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nTM\nc\n');
    await git(['add', 'f.txt']);
    await continueOperation('merge', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe("Merge branch 'feat'");
  });

  it('变基冲突解决后继续变基完成剩余提交', async () => {
    await conflictingRebase();
    writeFileSync(join(repoDir, 'f.txt'), 'a\nTM\nc\n');
    await git(['add', 'f.txt']);
    await continueOperation('rebase', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe('clean one');
  });

  it('单提交 cherry-pick 的跳过等于放弃', async () => {
    const feat = await diverge('T', 'M');
    const before = await git(['rev-parse', 'HEAD']);
    await gitAllowFail(['cherry-pick', feat]);
    await skipOperation('cherry-pick', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['rev-parse', 'HEAD'])).toBe(before);
    expect(await git(['status', '--porcelain'])).toBe('');
  });

  it('多提交序列跳过冲突提交后继续剩余提交', async () => {
    const feat = await diverge('T', 'M');
    await extraCleanCommit();
    await gitAllowFail(['cherry-pick', feat, 'feat']);
    await skipOperation('cherry-pick', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe('clean one');
    expect(read('f.txt')).toBe('a\nM\nc\n');
  });

  it('合并不支持跳过', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    await expect(skipOperation('merge', options())).rejects.toThrow('合并不支持跳过');
    expect(await getOperationState(options())).toBe('merge');
  });

  it('变基跳过当前提交', async () => {
    await conflictingRebase();
    await skipOperation('rebase', options());
    expect(await getOperationState(options())).toBeNull();
    expect(await git(['log', '-1', '--format=%s'])).toBe('clean one');
  });
});

describe('冲突文件差异', () => {
  it('working 视图把冲突标记作为新增行呈现，而不是整文件新增', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    const diff = await getConflictDiff('f.txt', 'working', options());
    expect(diff.side).toBe('working');
    expect(diff.status).toBe('conflicted');
    expect(diff.conflictType).toBe('both-modified');
    expect(diff.unavailable).toBeUndefined();
    const added = diff.lines.filter((line) => line.type === 'add').map((line) => line.content);
    expect(added).toEqual(['<<<<<<< HEAD', '=======', 'T', '>>>>>>> feat']);
    // 冲突区之外的内容保持上下文行
    expect(diff.lines.some((line) => line.type === 'context' && line.content === 'a')).toBe(true);
  });

  it('ours / theirs 视图是各自相对共同祖先的差异', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    const ours = await getConflictDiff('f.txt', 'ours', options());
    expect(ours.side).toBe('ours');
    expect(ours.additions).toBe(1);
    expect(ours.deletions).toBe(1);
    expect(ours.lines.map((line) => `${line.type}:${line.content}`)).toEqual([
      'context:a',
      'delete:b',
      'add:M',
      'context:c',
    ]);
    const theirs = await getConflictDiff('f.txt', 'theirs', options());
    expect(theirs.additions).toBe(1);
    expect(theirs.lines.find((line) => line.type === 'add')?.content).toBe('T');
  });

  it('双方新增（无共同祖先）时 ours / theirs 为该版本的全部内容', async () => {
    await git(['checkout', '-qb', 'feat']);
    writeFileSync(join(repoDir, 'new.txt'), 'from feat\n');
    await git(['add', 'new.txt']);
    await git(['commit', '-qm', 'feat adds']);
    await git(['checkout', '-q', 'main']);
    writeFileSync(join(repoDir, 'new.txt'), 'from main\nsecond\n');
    await git(['add', 'new.txt']);
    await git(['commit', '-qm', 'main adds']);
    await gitAllowFail(['merge', 'feat']);

    const ours = await getConflictDiff('new.txt', 'ours', options());
    expect(ours.conflictType).toBe('both-added');
    expect(ours.status).toBe('added');
    expect(ours.lines.map((line) => line.content)).toEqual(['from main', 'second']);
    const theirs = await getConflictDiff('new.txt', 'theirs', options());
    expect(theirs.lines.map((line) => line.content)).toEqual(['from feat']);
  });

  it('传入版本删除了文件时 theirs 视图标记 side-missing', async () => {
    writeFileSync(join(repoDir, 'gone.txt'), 'x\n');
    await git(['add', 'gone.txt']);
    await git(['commit', '-qm', 'add gone']);
    await git(['checkout', '-qb', 'feat']);
    await git(['rm', '-q', 'gone.txt']);
    await git(['commit', '-qm', 'feat deletes']);
    await git(['checkout', '-q', 'main']);
    writeFileSync(join(repoDir, 'gone.txt'), 'changed\n');
    await git(['commit', '-qam', 'main changes']);
    await gitAllowFail(['merge', 'feat']);

    const theirs = await getConflictDiff('gone.txt', 'theirs', options());
    expect(theirs.unavailable).toBe('side-missing');
    expect(theirs.conflictType).toBe('deleted-by-them');
    const ours = await getConflictDiff('gone.txt', 'ours', options());
    expect(ours.unavailable).toBeUndefined();
    expect(ours.lines.find((line) => line.type === 'add')?.content).toBe('changed');
  });

  it('文件不在冲突状态时标记 not-conflicted', async () => {
    const diff = await getConflictDiff('f.txt', 'working', options());
    expect(diff.unavailable).toBe('not-conflicted');
    expect(diff.lines).toEqual([]);
  });

  it('拒绝不安全的路径', async () => {
    await expect(getConflictDiff('../etc/passwd', 'ours', options())).rejects.toThrow();
    await expect(getConflictDiff('-f.txt', 'ours', options())).rejects.toThrow();
  });
});

describe('单文件解决冲突', () => {
  it('使用当前版本后文件为 ours 内容且不再冲突', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    await resolveWithCurrent('f.txt', options());
    expect(read('f.txt')).toBe('a\nM\nc\n');
    expect(await git(['ls-files', '-u'])).toBe('');
    // 当前版本与 HEAD 一致，采用后相对 HEAD 没有差异
    expect(await git(['status', '--porcelain'])).toBe('');
  });

  it('使用传入版本后文件为 theirs 内容', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    await resolveWithIncoming('f.txt', options());
    expect(read('f.txt')).toBe('a\nT\nc\n');
    expect(await git(['ls-files', '-u'])).toBe('');
  });

  it('传入版本中文件不存在时采用传入版本即删除文件', async () => {
    writeFileSync(join(repoDir, 'gone.txt'), 'x\n');
    await git(['add', 'gone.txt']);
    await git(['commit', '-qm', 'add gone']);
    await git(['checkout', '-qb', 'feat']);
    await git(['rm', '-q', 'gone.txt']);
    await git(['commit', '-qm', 'feat deletes']);
    await git(['checkout', '-q', 'main']);
    writeFileSync(join(repoDir, 'gone.txt'), 'changed\n');
    await git(['commit', '-qam', 'main changes']);
    await gitAllowFail(['merge', 'feat']);

    await resolveWithIncoming('gone.txt', options());
    expect(existsSync(join(repoDir, 'gone.txt'))).toBe(false);
    expect(await git(['ls-files', '-u'])).toBe('');
    expect(await git(['status', '--porcelain'])).toBe('D  gone.txt');
  });

  it('标记为已解决等于暂存该文件', async () => {
    await diverge('T', 'M');
    await gitAllowFail(['merge', 'feat']);
    writeFileSync(join(repoDir, 'f.txt'), 'a\nresolved\nc\n');
    await markResolved('f.txt', options());
    expect(await git(['ls-files', '-u'])).toBe('');
    expect(await git(['status', '--porcelain'])).toBe('M  f.txt');
  });

  it('非冲突文件不能选版本或标记已解决', async () => {
    await expect(resolveWithCurrent('f.txt', options())).rejects.toThrow('文件不在冲突状态');
    await expect(resolveWithIncoming('f.txt', options())).rejects.toThrow('文件不在冲突状态');
    await expect(markResolved('f.txt', options())).rejects.toThrow('文件不在冲突状态');
  });

  it('文件名含通配符字符时按字面量处理，不误伤同名文件', async () => {
    await git(['checkout', '-qb', 'feat']);
    writeFileSync(join(repoDir, 'a[1].txt'), 'feat\n');
    writeFileSync(join(repoDir, 'a1.txt'), 'feat too\n');
    await git(['add', '.']);
    await git(['commit', '-qm', 'feat files']);
    await git(['checkout', '-q', 'main']);
    writeFileSync(join(repoDir, 'a[1].txt'), 'main\n');
    writeFileSync(join(repoDir, 'a1.txt'), 'main too\n');
    await git(['add', '.']);
    await git(['commit', '-qm', 'main files']);
    await gitAllowFail(['merge', 'feat']);

    const diff = await getConflictDiff('a[1].txt', 'working', options());
    expect(diff.unavailable).toBeUndefined();
    await resolveWithCurrent('a[1].txt', options());
    expect(read('a[1].txt')).toBe('main\n');
    // 另一个文件仍处于冲突状态，没有被通配符匹配到
    expect((await git(['ls-files', '-u'])).includes('a1.txt')).toBe(true);
  });
});
