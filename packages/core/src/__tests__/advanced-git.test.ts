import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyPartialStage,
  buildPartialPatch,
  parsePatchHunks,
  getConflictSides,
  resolveConflictWithContent,
  getRebasePlan,
  executeInteractiveRebase,
  fetchWithOptions,
  pushWithOptions,
  getBranchSyncStatuses,
} from '../index.js';

const execFileAsync = promisify(execFile);
let repoDir = '';
let bareDir = '';

async function git(args: string[], cwd = repoDir): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function commitFile(name: string, content: string, message: string): Promise<void> {
  writeFileSync(join(repoDir, name), content);
  await git(['add', name]);
  await git(['commit', '-m', message]);
}

beforeEach(async () => {
  repoDir = mkdtempSync(join(tmpdir(), 'gm-adv-'));
  bareDir = mkdtempSync(join(tmpdir(), 'gm-adv-bare-'));
  await git(['init', '--bare'], bareDir);
  await git(['init', '-b', 'main']);
  await git(['config', 'user.email', 't@example.com']);
  await git(['config', 'user.name', 'T']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['remote', 'add', 'origin', bareDir]);
  await commitFile('f.txt', Array.from({ length: 24 }, (_, i) => `l${i + 1}`).join('\n') + '\n', 'init');
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
  rmSync(bareDir, { recursive: true, force: true });
});

describe('partial staging', () => {
  it('按 hunk 暂存只把选中的改动写入索引', async () => {
    writeFileSync(join(repoDir, 'f.txt'), Array.from({ length: 24 }, (_, i) => (i === 1 ? 'L2' : i === 20 ? 'L9' : `l${i + 1}`)).join('\n') + '\n');
    const { getPartialPatch } = await import('../index.js');
    const patch = await getPartialPatch('f.txt', 'unstaged', { cwd: repoDir });
    const parsed = parsePatchHunks(patch);
    expect(parsed.hunks.length).toBe(2);
    const built = buildPartialPatch(patch, 'unstaged', { hunks: [0] });
    expect(built).toContain('L2');
    expect(built).not.toContain('L9');

    await applyPartialStage('f.txt', 'unstaged', { hunks: [0] }, { cwd: repoDir });
    expect(await git(['show', ':f.txt'])).toContain('L2');
    expect(await git(['show', ':f.txt'])).not.toContain('L9');
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toContain('L9');
  });

  it('按行暂存只写入选中的新增行', async () => {
    writeFileSync(join(repoDir, 'f.txt'), 'l1\nB1\nB2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n');
    const { getPartialPatch } = await import('../index.js');
    const patch = await getPartialPatch('f.txt', 'unstaged', { cwd: repoDir });
    const parsed = parsePatchHunks(patch);
    // 第 1 行变更：-l2 +B1 +B2；选择 +B2（扁平下标 1? 行列表：-l2=0, +B1=1, +B2=2）
    const hunkLines = parsed.hunks[0]!.lines;
    const targetIdx = hunkLines.indexOf('+B2');
    expect(targetIdx).toBeGreaterThan(0);
    // 计算扁平下标：parseUnifiedDiff 顺序跳过 '\' 行
    let flat = -1;
    let targetFlat = -1;
    const lines = hunkLines.filter(l => !l.startsWith('\\'));
    for (let i = 0; i < lines.length; i += 1) {
      flat += 1;
      if (lines[i] === '+B2') targetFlat = flat;
    }
    expect(targetFlat).toBeGreaterThanOrEqual(0);
    await applyPartialStage('f.txt', 'unstaged', { lines: [targetFlat] }, { cwd: repoDir });
    const indexContent = await git(['show', ':f.txt']);
    expect(indexContent).toContain('B2');
    expect(indexContent).not.toContain('B1');
    expect(indexContent).toContain('l2');
  });

  it('已暂存侧按 hunk 反向取消暂存', async () => {
    writeFileSync(join(repoDir, 'f.txt'), Array.from({ length: 24 }, (_, i) => (i === 1 ? 'L2' : i === 20 ? 'L9' : `l${i + 1}`)).join('\n') + '\n');
    await git(['add', 'f.txt']);
    await applyPartialStage('f.txt', 'staged', { hunks: [0] }, { cwd: repoDir });
    const indexContent = await git(['show', ':f.txt']);
    expect(indexContent).not.toContain('L2');
    expect(indexContent).toContain('L9');
  });
});

describe('conflict sides', () => {
  it('读取三方内容并在写入结果后标记已解决', async () => {
    await git(['checkout', '-b', 'feature']);
    await commitFile('f.txt', 'l1\nours\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n', 'feature');
    await git(['checkout', 'main']);
    await commitFile('f.txt', 'l1\ntheirs\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n', 'main');
    await expect(git(['merge', 'feature'])).rejects.toThrow();
    const sides = await getConflictSides('f.txt', { cwd: repoDir });
    expect(sides.base).toContain('l2');
    expect(sides.ours).toContain('theirs');
    expect(sides.theirs).toContain('ours');
    expect(sides.working).toContain('<<<<<<<');
    await resolveConflictWithContent('f.txt', 'l1\nresolved\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n', { cwd: repoDir });
    expect(await git(['ls-files', '-u'])).toBe('');
    expect(readFileSync(join(repoDir, 'f.txt'), 'utf8')).toContain('resolved');
  });
});

describe('interactive rebase', () => {
  it('支持 reword、调整顺序并删除提交', async () => {
    const base = await git(['rev-parse', 'HEAD']);
    await commitFile('a.txt', 'a\n', 'A');
    await commitFile('b.txt', 'b\n', 'B');
    await commitFile('c.txt', 'c\n', 'C');
    const plan = await getRebasePlan(base, { cwd: repoDir });
    expect(plan.map(p => p.subject)).toEqual(['A', 'B', 'C']);
    await executeInteractiveRebase(base, [
      { hash: plan[0]!.hash, action: 'pick' },
      { hash: plan[2]!.hash, action: 'reword', message: 'C reworded' },
      { hash: plan[1]!.hash, action: 'drop' },
    ], { cwd: repoDir });
    expect(await git(['log', '--format=%s', `${base}..HEAD`])).toContain('C reworded');
    const log = await git(['log', '--format=%s', `${base}..HEAD`]);
    expect(log).not.toContain('B');
    expect(log.split('\n').slice(0, 2)).toEqual(['C reworded', 'A']);
  });

  it('支持 squash 合并相邻提交', async () => {
    const base = await git(['rev-parse', 'HEAD']);
    await commitFile('a.txt', 'a\n', 'A');
    await commitFile('b.txt', 'b\n', 'B');
    const plan = await getRebasePlan(base, { cwd: repoDir });
    await executeInteractiveRebase(base, [
      { hash: plan[0]!.hash, action: 'pick' },
      { hash: plan[1]!.hash, action: 'squash' },
    ], { cwd: repoDir });
    expect(await git(['log', '--format=%s', `${base}..HEAD`]).then(s => s.split('\n'))).toEqual(['A']);
    expect(await git(['show', '--stat', '--format=', 'HEAD'])).toContain('b.txt');
  });
});

describe('remote options', () => {
  it('pushWithOptions 支持 dry-run/标签推送，fetchWithOptions 支持 prune/tags', async () => {
    await pushWithOptions({ cwd: repoDir }, { remote: 'origin', branch: 'main', setUpstream: true });
    await commitFile('a.txt', 'a\n', 'A');
    await git(['tag', 'v1']);
    // dry-run 不推送新提交
    await pushWithOptions({ cwd: repoDir }, { remote: 'origin', branch: 'main', dryRun: true });
    expect(await git(['rev-parse', 'main'], bareDir)).not.toBe(await git(['rev-parse', 'HEAD']));
    // 推送分支及指定标签
    await pushWithOptions({ cwd: repoDir }, { remote: 'origin', branch: 'main', tags: ['v1'] });
    expect(await git(['rev-parse', 'main'], bareDir)).toBe(await git(['rev-parse', 'HEAD']));
    expect(await git(['tag'], bareDir)).toContain('v1');
    await fetchWithOptions({ cwd: repoDir }, { remote: 'origin', prune: true, tags: true });
    const status = await getBranchSyncStatuses({ cwd: repoDir });
    expect(status.branches.some(b => b.name === 'main')).toBe(true);
    expect(status.lastFetchAt).toBeGreaterThan(0);
  });
});
