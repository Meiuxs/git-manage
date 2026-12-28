/**
 * 交互式变基（非交互执行）
 *
 * 列出基准提交之后到 HEAD 的线性提交，允许 UI 调整顺序与动作后，通过
 * GIT_SEQUENCE_EDITOR 脚本重写 todo 列表并调用 `git rebase -i` 执行。
 * 遇到冲突时不自动中止，交由冲突对话框/工作区横幅继续、跳过或放弃。
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { assertSafeRevision } from './file-ops.js';
import { isWorkingTreeClean } from './commit-edit.js';
import type { GitCommandOptions } from './types.js';

/** 支持的交互式变基动作 */
export type RebaseAction = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';

/** 待变基提交 */
export interface RebaseCommit {
  hash: string;
  shortHash: string;
  parents: string[];
  subject: string;
  authorName: string;
  date: string;
}

/** 变基计划条目 */
export interface RebasePlanEntry {
  hash: string;
  action: RebaseAction;
  /** reword 时的新提交信息（可含完整多行） */
  message?: string;
}

const VALID_ACTIONS = new Set<RebaseAction>(['pick', 'reword', 'edit', 'squash', 'fixup', 'drop']);

/** 组装交给 git 的编辑器命令（与 commit-edit 一致，避免 Windows 反斜杠被 shell 吃掉） */
function editorCommand(scriptPath: string): string {
  return `"${process.execPath}" "${scriptPath}"`;
}

/**
 * 列出基准提交之后到 HEAD 的提交（旧→新）
 * @param base - 基准提交（不含）；null 表示到根提交为止（--root）
 * @param options - Git 命令选项
 */
export async function getRebasePlan(
  base: string | null,
  options: GitCommandOptions,
): Promise<RebaseCommit[]> {
  if (base) assertSafeRevision(base);
  if (base) {
    const ancestor = await gitExec(['merge-base', '--is-ancestor', base, 'HEAD'], options);
    if (ancestor.exitCode !== 0) {
      throw new Error('基准提交不在当前分支历史中');
    }
  }
  const args = [
    'log',
    '--reverse',
    '--format=%H%x09%P%x09%s%x09%an%x09%aI',
    base ? `${base}..HEAD` : 'HEAD',
  ];
  const result = await gitExec(args, options);
  if (result.exitCode !== 0) throw new Error(result.stderr || '读取提交历史失败');
  const commits: RebaseCommit[] = [];
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const hash = parts[0] ?? '';
    if (!hash) continue;
    const parents = (parts[1] ?? '').split(/\s+/).filter(Boolean);
    commits.push({
      hash,
      shortHash: hash.slice(0, 7),
      parents,
      subject: parts[2] ?? '',
      authorName: parts[3] ?? '',
      date: parts[4] ?? '',
    });
  }
  if (commits.some(commit => commit.parents.length > 1)) {
    // 合并提交无法安全线性重排，直接拒绝并提示
    const merge = commits.find(commit => commit.parents.length > 1)!;
    throw new Error(`提交范围包含合并提交 ${merge.shortHash}，请使用非合并提交或先压缩合并提交`);
  }
  return commits;
}

/** 生成重写 todo 列表的序列编辑器脚本 */
function sequenceEditorScript(entries: RebasePlanEntry[]): string {
  return `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.argv[2];
const plan = ${JSON.stringify(entries.map(e => ({ hash: e.hash, action: e.action })))};
// 校验 git 生成的 todo 覆盖与计划一致，避免范围在读取后发生变化时改错提交
const existing = readFileSync(file, 'utf8').split('\\n');
const re = /^(?:pick|p|reword|r|edit|e|squash|s|fixup|f|drop|d)\\s+([0-9a-fA-F]+)\\b/;
const todoHashes = new Set();
for (const line of existing) {
  const m = re.exec(line);
  if (m) todoHashes.add(m[1].toLowerCase());
}
for (const item of plan) {
  const matched = [...todoHashes].some(h => h.startsWith(item.hash.toLowerCase()) || item.hash.toLowerCase().startsWith(h));
  if (!matched) {
    process.stderr.write('rebase plan does not match current history\\n');
    process.exit(1);
  }
}
const lines = plan.map(item => \`\${item.action} \${item.hash}\`);
writeFileSync(file, lines.join('\\n') + '\\n');
`;
}

/** 生成处理 reword/squash 提交信息的编辑器脚本（按队列消费） */
function editorScript(): string {
  return `#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
const file = process.argv[2];
const dir = dirname(file);
const queueFile = process.env.GM_REBASE_EDITOR_QUEUE;
if (!queueFile) process.exit(0);
const queue = JSON.parse(readFileSync(queueFile, 'utf8'));
const stateFile = queueFile + '.state';
let index = existsSync(stateFile) ? Number(readFileSync(stateFile, 'utf8')) : 0;
const item = queue[index];
index += 1;
writeFileSync(stateFile, String(index));
if (item && typeof item.message === 'string') {
  writeFileSync(file, item.message.endsWith('\\n') ? item.message : item.message + '\\n');
}
// null 表示 squash 编辑：保留 git 已生成的合并提交信息
`;
}

/**
 * 执行交互式变基
 * @param base - 基准提交（不含）；null 表示 --root
 * @param entries - 完整计划（必须覆盖基准后的全部提交且顺序/动作有效）
 * @param options - Git 命令选项
 */
export async function executeInteractiveRebase(
  base: string | null,
  entries: RebasePlanEntry[],
  options: GitCommandOptions,
): Promise<void> {
  if (!await isWorkingTreeClean(options)) {
    throw new Error('工作区有未提交的改动，请先提交或暂存后再变基');
  }
  const expected = await getRebasePlan(base, options);
  if (expected.length === 0) throw new Error('没有可重排的提交');
  if (entries.length !== expected.length) {
    throw new Error('变基计划与当前提交历史不一致，请刷新后重试');
  }
  const expectedSet = new Set(expected.map(c => c.hash.toLowerCase()));
  const seen = new Set<string>();
  for (const entry of entries) {
    const hash = entry.hash.toLowerCase();
    if (!expectedSet.has(hash) || seen.has(hash)) {
      throw new Error('变基计划包含无效或重复的提交');
    }
    if (!VALID_ACTIONS.has(entry.action)) throw new Error(`不支持的变基动作: ${entry.action}`);
    if (entry.action === 'reword' && !entry.message?.trim()) {
      throw new Error('reword 需要填写新的提交信息');
    }
    seen.add(hash);
  }
  const firstNonDrop = entries.find(e => e.action !== 'drop');
  if (!firstNonDrop) throw new Error('不能删除全部提交');
  if (firstNonDrop.action === 'squash' || firstNonDrop.action === 'fixup') {
    throw new Error('第一个保留提交不能是 squash/fixup');
  }

  const editorQueue: Array<{ message: string | null }> = [];
  for (const entry of entries) {
    if (entry.action === 'reword') editorQueue.push({ message: entry.message ?? '' });
    else if (entry.action === 'squash') editorQueue.push({ message: null });
  }

  const dir = await mkdtemp(join(tmpdir(), 'git-manage-irebase-'));
  try {
    const sequenceScript = join(dir, 'sequence-editor.mjs');
    await writeFile(sequenceScript, sequenceEditorScript(entries), { mode: 0o755 });
    const msgScript = join(dir, 'message-editor.mjs');
    await writeFile(msgScript, editorScript(), { mode: 0o755 });
    const queueFile = join(dir, 'editor-queue.json');
    await writeFile(queueFile, JSON.stringify(editorQueue), 'utf8');

    const args = [
      '-c',
      'core.abbrev=40',
      '-c',
      'rebase.abbreviateCommands=false',
      'rebase',
      '-i',
      ...(base ? [base] : ['--root']),
    ];
    await gitExecStrict(args, {
      ...options,
      env: {
        ...options.env,
        GIT_SEQUENCE_EDITOR: editorCommand(sequenceScript),
        GIT_EDITOR: editorCommand(msgScript),
        GM_REBASE_EDITOR_QUEUE: queueFile,
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
