/**
 * 逐行 / 按块暂存（partial staging）
 *
 * 从单文件 patch 中挑选 git hunk 或单个变更行，构造只包含选中改动的补丁并交给
 * `git apply --cached --recount`：
 * - unstaged：未选中删除行转为上下文、未选中新增行丢弃，使索引保留未选改动；
 * - staged：以反向补丁应用到索引，未选中新增行转为上下文、未选中删除行丢弃。
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitExec, gitExecStrict } from './executor.js';
import { assertRepoRelativePath } from './file-ops.js';
import type { GitCommandOptions } from './types.js';

/** 暂存侧 */
export type PartialStageSection = 'unstaged' | 'staged';

/** 选择范围：hunk 序号（0 起）与/或扁平化的差异行序号（对应 FileDiff.lines 下标） */
export interface PartialStageSelection {
  hunks?: number[];
  lines?: number[];
}

/** 解析后的 patch hunk */
export interface ParsedPatchHunk {
  index: number;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
}

/** 解析后的单文件 patch */
export interface ParsedPatch {
  headerLines: string[];
  hunks: ParsedPatchHunk[];
}

/**
 * 解析单文件统一格式 patch
 * @param patch - `git diff [--cached] -- <path>` 原始输出
 */
export function parsePatchHunks(patch: string): ParsedPatch {
  const rawLines = patch.replace(/\r\n/g, '\n').split('\n');
  // git 原始输出末尾通常带一个空串，去掉避免误当 hunk 行
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const headerLines: string[] = [];
  const hunks: ParsedPatchHunk[] = [];
  let current: ParsedPatchHunk | null = null;
  for (const line of rawLines) {
    if (line.startsWith('@@')) {
      const matched = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!matched) continue;
      const hunk: ParsedPatchHunk = {
        index: hunks.length,
        header: line,
        oldStart: Number(matched[1]),
        oldCount: matched[2] === undefined ? 1 : Number(matched[2]),
        newStart: Number(matched[3]),
        newCount: matched[4] === undefined ? 1 : Number(matched[4]),
        lines: [],
      };
      hunks.push(hunk);
      current = hunk;
      continue;
    }
    if (current) current.lines.push(line);
    else headerLines.push(line);
  }
  return { headerLines, hunks };
}

/**
 * 从原始 patch 构造只包含选中改动的部分 patch
 * @param patch - 原始 patch
 * @param section - 暂存侧
 * @param selection - hunk / 行选择
 * @returns 部分补丁文本；没有选中任何变更行时返回空串
 */
export function buildPartialPatch(
  patch: string,
  section: PartialStageSection,
  selection: PartialStageSelection,
): string {
  const parsed = parsePatchHunks(patch);
  const wholeHunks = new Set(selection.hunks ?? []);
  const selectLines = new Set(selection.lines ?? []);
  if (wholeHunks.size === 0 && selectLines.size === 0) return '';

  let flatLineIndex = -1;
  const outputHunks: string[] = [];
  let hasChanges = false;

  for (const hunk of parsed.hunks) {
    const whole = wholeHunks.has(hunk.index);
    const entries: Array<{ line: string; flatIndex: number | null }> = [];
    for (const line of hunk.lines) {
      if (line.startsWith('\\')) {
        entries.push({ line, flatIndex: null });
        continue;
      }
      if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')) {
        flatLineIndex += 1;
        entries.push({ line, flatIndex: flatLineIndex });
      } else {
        entries.push({ line, flatIndex: null });
      }
    }
    if (whole) {
      const hasAnyChange = entries.some(entry => entry.line.startsWith('+') || entry.line.startsWith('-'));
      if (!hasAnyChange) continue;
      hasChanges = true;
      outputHunks.push(buildHunkHeader(hunk, hunk.lines), ...hunk.lines);
      continue;
    }
    const rebuilt: string[] = [];
    let oldCount = 0;
    let newCount = 0;
    let keptAnyChange = false;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const { line, flatIndex } = entry;
      if (line.startsWith('\\')) continue;
      if (!line.startsWith('+') && !line.startsWith('-') && !line.startsWith(' ')) continue;
      const selected = flatIndex !== null && selectLines.has(flatIndex);
      let keptLine: string | null = line;
      if (line.startsWith(' ')) {
        keptLine = line;
        oldCount += 1;
        newCount += 1;
      } else if (line.startsWith('+')) {
        if (selected) {
          newCount += 1;
          keptAnyChange = true;
        } else if (section === 'staged') {
          // 反向应用到索引：未选中的新增行在索引里已存在，转为上下文保留在索引中
          keptLine = ` ${line.slice(1)}`;
          oldCount += 1;
          newCount += 1;
        } else {
          keptLine = null;
        }
      } else if (line.startsWith('-')) {
        if (selected) {
          oldCount += 1;
          keptAnyChange = true;
        } else if (section === 'unstaged') {
          // 正向应用到索引：未选中的删除行在索引里仍然存在，转为上下文保留
          keptLine = ` ${line.slice(1)}`;
          oldCount += 1;
          newCount += 1;
        } else {
          keptLine = null;
        }
      }
      if (keptLine === null) continue;
      rebuilt.push(keptLine);
      // 紧跟在已保留行后的 "\ No newline at end of file" 需要保留
      let j = i + 1;
      while (j < entries.length && entries[j]!.line.startsWith('\\')) {
        rebuilt.push(entries[j]!.line);
        j += 1;
      }
    }
    if (!keptAnyChange) continue;
    hasChanges = true;
    const header = `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`;
    outputHunks.push(header, ...rebuilt);
  }

  if (!hasChanges) return '';
  const prefix = parsed.headerLines.length > 0 ? `${parsed.headerLines.join('\n')}\n` : '';
  return `${prefix}${outputHunks.join('\n')}\n`;
}

/** 按新计数重建 hunk 头（整块保留时原头也有效，但后续行可能含 \r 已统一） */
function buildHunkHeader(hunk: ParsedPatchHunk, lines: string[]): string {
  let oldCount = 0;
  let newCount = 0;
  for (const line of lines) {
    if (line.startsWith(' ') || line.startsWith('-')) oldCount += 1;
    if (line.startsWith(' ') || line.startsWith('+')) newCount += 1;
  }
  return `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`;
}

/**
 * 读取指定侧的单文件原始 patch
 * @param path - 仓库相对路径
 * @param section - unstaged = 工作区相对索引；staged = 索引相对 HEAD
 * @param options - Git 命令选项
 */
export async function getPartialPatch(
  path: string,
  section: PartialStageSection,
  options: GitCommandOptions,
): Promise<string> {
  assertRepoRelativePath(path);
  const args = section === 'staged'
    ? ['diff', '--cached', '--', path]
    : ['diff', '--', path];
  const result = await gitExec(args, { ...options, rawOutput: true });
  if (result.exitCode !== 0) throw new Error(result.stderr || '无法读取文件差异');
  return result.stdout;
}

/**
 * 暂存 / 取消暂存选中的 hunk 或行
 * @param path - 仓库相对路径
 * @param section - staged 表示取消暂存选中改动，unstaged 表示暂存选中改动
 * @param selection - hunk / 行选择
 * @param options - Git 命令选项
 * @returns 实际应用的补丁文本（无改动时为空串）
 */
export async function applyPartialStage(
  path: string,
  section: PartialStageSection,
  selection: PartialStageSelection,
  options: GitCommandOptions,
): Promise<string> {
  const rawPatch = await getPartialPatch(path, section, options);
  if (!rawPatch.trim()) return '';
  const partial = buildPartialPatch(rawPatch, section, selection);
  if (!partial.trim()) throw new Error('未选择任何可暂存的更改');
  const dir = await mkdtemp(join(tmpdir(), 'git-manage-partial-'));
  try {
    const patchFile = join(dir, 'selection.patch');
    await writeFile(patchFile, partial, 'utf8');
    await gitExecStrict(
      [
        'apply',
        '--cached',
        '--recount',
        '--whitespace=nowarn',
        ...(section === 'staged' ? ['--reverse'] : []),
        patchFile,
      ],
      options,
    );
    return partial;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
