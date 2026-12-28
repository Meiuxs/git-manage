/**
 * 冲突三方合并编辑器
 *
 * 基于工作区冲突标记（<<<<<<< / ||||||| / ======= / >>>>>>>）拆分冲突块，
 * 用户逐块选择「当前版本 / 传入版本 / 两者保留」，实时预览合并结果并写回文件、
 * 标记冲突已解决。
 */

import { html } from '../html';
import { t } from '../i18n';
import { host } from '../host';
import { formatOperationError, errorText } from './errors';
import { registerDialogClose, setupDialogShell } from './dialogs';
import type { ServiceClient } from '../service';
import { WORKSPACE_REFRESH_EVENT } from '../state';

/** 冲突块合并选择 */
export type ConflictChoice = 'ours' | 'theirs' | 'both';

/** 合并片段：普通上下文或冲突块 */
export type MergeSegment =
  | { kind: 'context'; text: string }
  | { kind: 'conflict'; base: string; ours: string; theirs: string };

/**
 * 把含冲突标记的文本拆成上下文与冲突块片段
 * @param content - 工作区文件内容
 * @returns 片段列表（无冲突标记时返回单个 context 片段）
 */
export function parseMergeConflicts(content: string): MergeSegment[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const segments: MergeSegment[] = [];
  let context: string[] = [];
  const flushContext = (): void => {
    if (context.length > 0) {
      segments.push({ kind: 'context', text: context.join('\n') });
      context = [];
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^<{7}(?:\s.*)?$/.test(line)) {
      flushContext();
      i += 1;
      const ours: string[] = [];
      const base: string[] = [];
      const theirs: string[] = [];
      let section: 'ours' | 'base' | 'theirs' = 'ours';
      while (i < lines.length) {
        const current = lines[i]!;
        if (/^\|{7}(?:\s.*)?$/.test(current)) {
          section = 'base';
          i += 1;
          continue;
        }
        if (/^={7}$/.test(current)) {
          section = 'theirs';
          i += 1;
          continue;
        }
        if (/^>{7}(?:\s.*)?$/.test(current)) {
          i += 1;
          break;
        }
        if (section === 'ours') ours.push(current);
        else if (section === 'base') base.push(current);
        else theirs.push(current);
        i += 1;
      }
      segments.push({
        kind: 'conflict',
        base: base.join('\n'),
        ours: ours.join('\n'),
        theirs: theirs.join('\n'),
      });
      continue;
    }
    context.push(line);
    i += 1;
  }
  flushContext();
  return segments;
}

/**
 * 按逐块选择生成最终文件内容
 * @param segments - parseMergeConflicts 结果
 * @param choices - 每个冲突块的选择（按出现顺序）；未选择时按 ours 处理
 */
export function buildMergeResult(segments: MergeSegment[], choices: ConflictChoice[]): string {
  let conflictIndex = 0;
  const parts: string[] = [];
  for (const segment of segments) {
    if (segment.kind === 'context') {
      parts.push(segment.text);
      continue;
    }
    const choice = choices[conflictIndex] ?? 'ours';
    conflictIndex += 1;
    if (choice === 'ours') parts.push(segment.ours);
    else if (choice === 'theirs') parts.push(segment.theirs);
    else {
      // 两者保留：ours 与 theirs 直接拼接（空侧不产生多余换行）
      const pieces = [segment.ours, segment.theirs].filter(part => part.length > 0);
      parts.push(pieces.join('\n'));
    }
  }
  return parts.join('\n');
}

/** 统计冲突块数量 */
export function countMergeConflicts(segments: MergeSegment[]): number {
  return segments.filter(segment => segment.kind === 'conflict').length;
}

/** 三方合并编辑器参数 */
export interface ThreeWayMergeOptions {
  service: ServiceClient;
  directory: string;
  path: string;
  onResolved?: () => void | Promise<void>;
}

/**
 * 打开三方合并编辑器对话框
 */
export function showThreeWayMergeDialog(options: ThreeWayMergeOptions): void {
  const overlay = html`
    <div class="gm-dialog-overlay gm-dialog-overlay--top">
      <div class="gm-dialog-panel gm-merge-editor" role="document">
        <div class="gm-dialog-title">${t('merge.title')}</div>
        <div class="gm-merge-path" data-role="merge-path"></div>
        <div class="gm-merge-body" data-role="merge-body">
          <div class="gm-merge-loading" role="status">${t('merge.loading')}</div>
        </div>
        <div class="gm-merge-preview-wrap">
          <div class="gm-merge-preview-label">${t('merge.resultPreview')}</div>
          <pre class="gm-merge-preview" data-role="merge-preview" tabindex="0"></pre>
        </div>
        <div class="gm-merge-status" data-role="merge-status" role="status"></div>
        <div class="gm-dialog-actions">
          <button type="button" class="oc-sdk-btn oc-sdk-btn-secondary" data-role="merge-cancel">${t('dialog.cancel')}</button>
          <button type="button" class="oc-sdk-btn oc-sdk-btn-primary" data-role="merge-apply" disabled>${t('merge.apply')}</button>
        </div>
      </div>
    </div>
  `;
  (overlay.querySelector('[data-role="merge-path"]') as HTMLElement).textContent = options.path;
  document.body.appendChild(overlay);

  let closed = false;
  let untrack: (() => void) | null = null;
  let shell: ReturnType<typeof setupDialogShell> | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    untrack?.();
    untrack = null;
    shell?.dispose();
    shell = null;
    overlay.remove();
  };
  untrack = registerDialogClose(close);
  shell = setupDialogShell(overlay, { onEscape: close });
  overlay.querySelector('[data-role="merge-cancel"]')?.addEventListener('click', close);
  overlay.addEventListener('click', event => {
    if (event.target === overlay) close();
  });

  const body = overlay.querySelector('[data-role="merge-body"]') as HTMLElement;
  const preview = overlay.querySelector('[data-role="merge-preview"]') as HTMLElement;
  const status = overlay.querySelector('[data-role="merge-status"]') as HTMLElement;
  const applyButton = overlay.querySelector('[data-role="merge-apply"]') as HTMLButtonElement;

  let segments: MergeSegment[] = [];
  let choices: Array<ConflictChoice | undefined> = [];
  let applying = false;

  const syncPreview = (): void => {
    const conflictCount = countMergeConflicts(segments);
    const chosen = choices.filter(Boolean).length;
    if (conflictCount === 0) {
      preview.textContent = buildMergeResult(segments, []);
      applyButton.disabled = applying;
      status.textContent = t('merge.noMarkers');
      return;
    }
    const resolvedChoices = choices.map(choice => choice ?? 'ours');
    preview.textContent = buildMergeResult(segments, resolvedChoices);
    const allChosen = chosen === conflictCount;
    applyButton.disabled = applying || !allChosen;
    status.textContent = allChosen
      ? t('merge.ready', { n: conflictCount })
      : t('merge.remaining', { n: conflictCount - chosen });
  };

  const render = (working: string, sides: { ours: string | null; theirs: string | null }): void => {
    segments = parseMergeConflicts(working);
    const conflictCount = countMergeConflicts(segments);
    choices = new Array(conflictCount).fill(undefined);
    body.replaceChildren();
    if (conflictCount === 0) {
      const note = document.createElement('div');
      note.className = 'gm-merge-empty';
      note.textContent = t('merge.noMarkers');
      body.appendChild(note);
      // 无冲突标记时仍允许用当前版本/传入版本直接覆盖
      const actions = document.createElement('div');
      actions.className = 'gm-merge-empty-actions';
      const useOurs = document.createElement('button');
      useOurs.type = 'button';
      useOurs.className = 'oc-sdk-btn oc-sdk-btn-secondary';
      useOurs.dataset.role = 'merge-use-ours';
      useOurs.textContent = t('merge.useOursFile');
      useOurs.disabled = sides.ours === null;
      useOurs.addEventListener('click', () => {
        if (sides.ours !== null) preview.textContent = sides.ours;
      });
      const useTheirs = document.createElement('button');
      useTheirs.type = 'button';
      useTheirs.className = 'oc-sdk-btn oc-sdk-btn-secondary';
      useTheirs.dataset.role = 'merge-use-theirs';
      useTheirs.textContent = t('merge.useTheirsFile');
      useTheirs.disabled = sides.theirs === null;
      useTheirs.addEventListener('click', () => {
        if (sides.theirs !== null) preview.textContent = sides.theirs;
      });
      actions.append(useOurs, useTheirs);
      body.appendChild(actions);
      // 无标记时默认预览原内容，并允许直接应用
      preview.textContent = working;
      applyButton.disabled = false;
      status.textContent = t('merge.noMarkers');
      return;
    }
    let conflictIndex = 0;
    for (const segment of segments) {
      if (segment.kind === 'context') {
        if (segment.text.trim() === '') continue;
        const contextEl = document.createElement('pre');
        contextEl.className = 'gm-merge-context';
        contextEl.textContent = segment.text;
        body.appendChild(contextEl);
        continue;
      }
      const index = conflictIndex;
      conflictIndex += 1;
      const block = document.createElement('section');
      block.className = 'gm-merge-block';
      block.dataset.block = String(index);
      const header = document.createElement('div');
      header.className = 'gm-merge-block-header';
      const title = document.createElement('span');
      title.className = 'gm-merge-block-title';
      title.textContent = t('merge.conflictBlock', { n: index + 1 });
      header.appendChild(title);
      const actions = document.createElement('span');
      actions.className = 'gm-merge-block-actions';
      const choiceDefs: Array<{ choice: ConflictChoice; labelKey: string }> = [
        { choice: 'ours', labelKey: 'merge.choiceOurs' },
        { choice: 'theirs', labelKey: 'merge.choiceTheirs' },
        { choice: 'both', labelKey: 'merge.choiceBoth' },
      ];
      const choiceButtons: HTMLButtonElement[] = [];
      for (const def of choiceDefs) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'gm-conflict-action';
        button.dataset.mergeChoice = def.choice;
        button.setAttribute('aria-pressed', 'false');
        button.textContent = t(def.labelKey);
        button.addEventListener('click', () => {
          choices[index] = def.choice;
          for (const btn of choiceButtons) {
            btn.setAttribute('aria-pressed', btn === button ? 'true' : 'false');
          }
          syncPreview();
        });
        choiceButtons.push(button);
        actions.appendChild(button);
      }
      header.appendChild(actions);
      block.appendChild(header);
      const columns = document.createElement('div');
      columns.className = 'gm-merge-columns';
      for (const [side, labelKey, text] of [
        ['ours', 'merge.oursLabel', segment.ours],
        ['theirs', 'merge.theirsLabel', segment.theirs],
      ] as const) {
        const pane = document.createElement('div');
        pane.className = `gm-merge-pane gm-merge-pane-${side}`;
        const label = document.createElement('div');
        label.className = 'gm-merge-pane-label';
        label.textContent = t(labelKey);
        const code = document.createElement('pre');
        code.className = 'gm-merge-pane-content';
        code.textContent = text;
        pane.append(label, code);
        columns.appendChild(pane);
      }
      block.appendChild(columns);
      if (segment.base) {
        const baseEl = document.createElement('details');
        baseEl.className = 'gm-merge-base';
        const summary = document.createElement('summary');
        summary.textContent = t('merge.baseLabel');
        const baseCode = document.createElement('pre');
        baseCode.className = 'gm-merge-pane-content';
        baseCode.textContent = segment.base;
        baseEl.append(summary, baseCode);
        block.appendChild(baseEl);
      }
      body.appendChild(block);
    }
    preview.textContent = buildMergeResult(segments, choices.map(choice => choice ?? 'ours'));
    syncPreview();
  };

  applyButton.addEventListener('click', () => {
    if (applying || closed) return;
    if (countMergeConflicts(segments) > 0 && choices.some(choice => !choice)) return;
    applying = true;
    applyButton.disabled = true;
    status.textContent = t('merge.applying');
    const result = countMergeConflicts(segments) > 0
      ? buildMergeResult(segments, choices.map(choice => choice ?? 'ours'))
      : preview.textContent ?? '';
    void (async () => {
      try {
        await options.service.applyConflictResolution(options.directory, options.path, result);
        void host.toast({ kind: 'success', message: t('merge.applied') }).catch(() => {});
        window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
        close();
        await options.onResolved?.();
      } catch (error) {
        const raw = errorText(error);
        const payload = formatOperationError(raw, 'merge.applyFailed');
        status.textContent = payload.message;
        void host.toast({ kind: 'error', ...payload, dismiss: true }).catch(() => {});
        applying = false;
        if (overlay.isConnected) applyButton.disabled = false;
      }
    })();
  });

  void (async () => {
    try {
      const sides = await options.service.getConflictSides(options.directory, options.path);
      if (closed) return;
      body.replaceChildren();
      if (sides.binary) {
        const note = document.createElement('div');
        note.className = 'gm-merge-empty';
        note.textContent = t('merge.binary');
        body.appendChild(note);
        applyButton.disabled = true;
        return;
      }
      render(sides.working, { ours: sides.ours, theirs: sides.theirs });
    } catch (error) {
      if (closed) return;
      const raw = errorText(error);
      body.replaceChildren();
      const note = document.createElement('div');
      note.className = 'gm-merge-empty';
      note.textContent = t('merge.loadFailed');
      body.appendChild(note);
      status.textContent = raw;
      applyButton.disabled = true;
    }
  })();
}
