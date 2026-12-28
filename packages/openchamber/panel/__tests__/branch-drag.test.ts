/**
 * 分支拖拽交互测试
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createBranchPanel } from '../components/branch-panel';
import { createInitialState, setState } from '../state';
import { setLocale } from '../i18n';
import type { ServiceClient } from '../service';
import type { HostClient } from '@openchamber/sdk';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('branch-panel 拖拽', () => {
  let container: HTMLDivElement;
  let dispose: (() => void) | null = null;

  beforeEach(() => {
    setLocale('zh-CN');
    setState(s => Object.assign(s, createInitialState()));
    setState(s => {
      s.branches = [
        { name: 'main', isCurrent: true, isRemote: false },
        { name: 'feature', isCurrent: false, isRemote: false },
      ];
    });
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    dispose?.();
    dispose = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('把分支拖到另一分支上触发 onBranchDrop', async () => {
    const service = {
      listWorktrees: vi.fn().mockResolvedValue([]),
      listStashes: vi.fn().mockResolvedValue([]),
    } as unknown as ServiceClient;
    const host = { toast: vi.fn().mockResolvedValue(undefined) } as unknown as HostClient;
    const onBranchDrop = vi.fn();
    const panel = createBranchPanel(
      container, service, '/repo', host, vi.fn(), vi.fn(), undefined, undefined, undefined, onBranchDrop,
    );
    dispose = panel.dispose;
    await flush();
    const source = container.querySelector<HTMLElement>('[data-branch="feature"]')!;
    const target = container.querySelector<HTMLElement>('[data-branch="main"]')!;
    expect(source.getAttribute('draggable')).toBe('true');

    const transfer = {
      effectAllowed: '',
      dropEffect: '',
      setData: vi.fn(),
      getData: vi.fn(),
    };
    const dragEvent = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: transfer });
      return event;
    };
    source.dispatchEvent(dragEvent('dragstart'));
    expect(source.classList.contains('gm-branch-item--dragging')).toBe(true);
    target.dispatchEvent(dragEvent('dragover'));
    expect(target.classList.contains('gm-branch-item--drop-target')).toBe(true);
    target.dispatchEvent(dragEvent('drop'));
    expect(onBranchDrop).toHaveBeenCalledTimes(1);
    const [sourceArg, targetArg] = onBranchDrop.mock.calls[0]!;
    expect(sourceArg.name).toBe('feature');
    expect(targetArg.name).toBe('main');
    expect(target.classList.contains('gm-branch-item--drop-target')).toBe(false);
  });
});
