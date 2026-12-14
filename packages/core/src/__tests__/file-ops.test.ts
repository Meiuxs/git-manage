/**
 * 单文件操作测试：差异状态、按版本读取/覆盖、按文件应用补丁、历史截止
 *
 * 这些 API 支撑「变更文件」右键菜单；用真实 git 仓库验证副作用，
 * 避免只测到参数拼装而没测到 git 行为。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyPatchToWorktree,
  checkoutFileFromRevision,
  getCommitParent,
  getCommitFileDiffs,
  getFileContentAtRevision,
  getFileDiffBetween,
  getFileHistoryUpTo,
  getFilePatch,
} from '../index.js';

const execFileAsync = promisify(execFile);

/** 临时仓库目录 */
let repoDir: string;

/**
 * 在测试仓库执行 git 命令
 * @param args - git 参数
 * @returns stdout（去首尾空白）
 */
async function git(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir });
  return stdout.trim();
}

/**
 * 创建含多个变更类型的 fixture
 * @returns 父提交与最新提交哈希
 */
async function createRepo(): Promise<{ parent: string; head: string }> {
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', '测试用户']);
  await git(['config', 'commit.gpgsign', 'false']);
  // 统一用 LF，避免 Windows 上 core.autocrlf 把断言里的换行改掉
  await git(['config', 'core.autocrlf', 'false']);

  writeFileSync(join(repoDir, 'keep.txt'), 'base\n');
  writeFileSync(join(repoDir, 'modify.txt'), 'old\n');
  writeFileSync(join(repoDir, 'remove.txt'), 'gone\n');
  writeFileSync(join(repoDir, 'rename.txt'), 'same\n');
  await git(['add', '.']);
  await git(['commit', '-m', 'base']);
  const parent = await git(['rev-parse', 'HEAD']);

  writeFileSync(join(repoDir, 'modify.txt'), 'old\nnew line\n');
  writeFileSync(join(repoDir, 'added.txt'), 'brand new\n');
  unlinkSync(join(repoDir, 'remove.txt'));
  renameSync(join(repoDir, 'rename.txt'), join(repoDir, 'renamed.txt'));
  await git(['add', '-A']);
  await git(['commit', '-m', 'mixed changes']);
  const head = await git(['rev-parse', 'HEAD']);

  return { parent, head };
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'git-manage-fileops-'));
  await createRepo();
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
});

describe('getFileDiffBetween', () => {
  it('返回修改文件的行数统计和 status=modified', async () => {
    const { parent, head } = await createRepoHashes();
    const diff = await getFileDiffBetween('modify.txt', parent, head, { cwd: repoDir });

    expect(diff.path).toBe('modify.txt');
    expect(diff.status).toBe('modified');
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(0);
  });

  it('识别新增、删除、重命名状态', async () => {
    const { parent, head } = await createRepoHashes();
    const options = { cwd: repoDir };

    const added = await getFileDiffBetween('added.txt', parent, head, options);
    expect(added.status).toBe('added');

    const removed = await getFileDiffBetween('remove.txt', parent, head, options);
    expect(removed.status).toBe('deleted');

    const renamed = await getFileDiffBetween('renamed.txt', parent, head, options, 'rename.txt');
    expect(renamed.status).toBe('renamed');
    expect(renamed.oldPath).toBe('rename.txt');
  });

  it('to 为空时与工作区比较', async () => {
    const { parent } = await createRepoHashes();
    writeFileSync(join(repoDir, 'modify.txt'), 'old\nnew line\nworktree\n');

    const diff = await getFileDiffBetween('modify.txt', parent, '', { cwd: repoDir });
    expect(diff.additions).toBe(2);
  });

  it('拒绝越出仓库的路径', async () => {
    const { parent, head } = await createRepoHashes();
    await expect(
      getFileDiffBetween('../outside.txt', parent, head, { cwd: repoDir }),
    ).rejects.toThrow('..');
  });
});

describe('getFileContentAtRevision', () => {
  it('读取指定版本的文件内容', async () => {
    const { parent } = await createRepoHashes();
    const result = await getFileContentAtRevision('modify.txt', parent, { cwd: repoDir });

    expect(result.binary).toBe(false);
    // rawOutput 保留文件自身的末尾换行（编辑/对比都需要原样内容）
    expect(result.content).toBe('old\n');
  });

  it('版本不存在时应抛错', async () => {
    await expect(
      getFileContentAtRevision('modify.txt', 'does-not-exist', { cwd: repoDir }),
    ).rejects.toThrow();
  });
});

describe('checkoutFileFromRevision', () => {
  it('用指定版本覆盖工作区与暂存区', async () => {
    const { parent } = await createRepoHashes();

    await checkoutFileFromRevision('modify.txt', parent, { cwd: repoDir });

    expect(readFileSync(join(repoDir, 'modify.txt'), 'utf8')).toBe('old\n');
    // checkout <rev> -- path 会同时更新 index
    const staged = await git(['diff', '--cached', '--name-only']);
    expect(staged).toContain('modify.txt');
  });
});

describe('getFilePatch / applyPatchToWorktree', () => {
  it('取出的 patch 能应用到 HEAD 工作区', async () => {
    const { parent, head } = await createRepoHashes();
    // 先撤销 HEAD 对 modify.txt 的改动，模拟“把该文件的改动单独摘到工作区”
    await git(['checkout', parent, '--', 'modify.txt']);

    const patch = await getFilePatch('modify.txt', parent, head, { cwd: repoDir });
    expect(patch).toContain('+new line');

    await applyPatchToWorktree(patch, { cwd: repoDir });
    expect(readFileSync(join(repoDir, 'modify.txt'), 'utf8')).toBe('old\nnew line\n');
  });

  it('空 patch 应明确报错', async () => {
    await expect(applyPatchToWorktree('   ', { cwd: repoDir })).rejects.toThrow('补丁内容为空');
  });
});

describe('getCommitParent / getFileHistoryUpTo', () => {
  it('根提交的父提交为空串，普通提交返回父哈希', async () => {
    const { parent, head } = await createRepoHashes();
    const root = await git(['rev-list', '--max-parents=0', 'HEAD']);

    expect(await getCommitParent(head, { cwd: repoDir })).toBe(parent);
    expect(await getCommitParent(root, { cwd: repoDir })).toBe('');
  });

  it('只返回截止版本之前的文件历史', async () => {
    const { parent } = await createRepoHashes();
    const commits = await getFileHistoryUpTo('modify.txt', parent, 50, { cwd: repoDir });

    // parent 版本里 modify.txt 只有 base 一次提交
    expect(commits).toHaveLength(1);
    expect(commits[0]?.hash).toBe(parent);
  });

  it('根提交也应返回变更文件（全部为新增）', async () => {
    const root = await git(['rev-list', '--max-parents=0', 'HEAD']);
    const diffs = await getCommitFileDiffs(repoDir, root);

    expect(diffs.length).toBeGreaterThan(0);
    expect(diffs.every(diff => diff.status === 'added')).toBe(true);
    expect(diffs.map(diff => diff.path)).toContain('modify.txt');
  });
});

/**
 * 重新读取 fixture 的两个提交哈希（fixture 在 beforeEach 创建）
 * @returns 父提交与最新提交
 */
async function createRepoHashes(): Promise<{ parent: string; head: string }> {
  const head = await git(['rev-parse', 'HEAD']);
  const parent = await git(['rev-parse', 'HEAD~1']);
  return { parent, head };
}
