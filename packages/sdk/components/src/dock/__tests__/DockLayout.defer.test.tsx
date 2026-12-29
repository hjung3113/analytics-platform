import { act, cleanup, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockNode } from '../schema';
import { group, installResizeObserver, mountDock, resetMounts, row } from './harness';

import { drawnBounds } from './drawnBounds';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => { resetMounts(); });
afterEach(() => { cleanup(); });

const ready = async () => {
  await screen.findAllByRole('tab');
  await waitFor(() => { expect(document.querySelector('[data-dock-separator]')).not.toBeNull(); });
};
/** jsdom has no PointerEvent: a plain event carries the coordinate the engine reads. */
const pointer = (type: string, target: EventTarget, clientX: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX, clientY: 0, pointerId: 1 });
  act(() => { target.dispatchEvent(event); });
};
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
const groupWidths = () => [...document.querySelectorAll<HTMLElement>('[data-dock-group]')]
  .map(group => drawnBounds(group, 900, 600).width);
const ratio = () => { const [a = 0, b = 0] = groupWidths(); return ((a + 4) / (a + b + 8)) * 100; };
const sizesOf = (node: DockNode | undefined) => (node?.type === 'branch' ? node.sizes : []);

/** Content stand-in: counts its own renders per panel. */
const renders: Record<string, number> = {};
function Probe({ id }: { id: string }) { renders[id] = (renders[id] ?? 0) + 1; return <span data-probe={id} />; }
const inner = (id: string) => <Probe id={id} />;
const MOVES = 12;
/** Sample the painted frame proportions after each pointer move. */
const frameRatios: number[] = [];
const moveAcross = async (from: number) => {
  frameRatios.length = 0;
  for (let i = 1; i <= MOVES; i += 1) {
    pointer('pointermove', document, from + i * 10);
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => { resolve(); })); });
    frameRatios.push(ratio());
  }
};

describe('DockLayout defers a sash drag to its end (#1013)', () => {
  beforeEach(() => { for (const key of Object.keys(renders)) delete renders[key]; });

  it('tells the parent once with the last sizes, and re-renders no content while the pointer is down', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'], inner });
    await ready();
    await flush();
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    const before = { ...renders };
    await moveAcross(450);
    await flush();
    expect(calls.layout).toHaveLength(0);
    expect(renders).toEqual(before);
    pointer('pointerup', document, 450 + MOVES * 10);
    await flush();
    expect(calls.layout).toHaveLength(1);
    const [first, second] = sizesOf(calls.layout[0]);
    expect(first!).toBeGreaterThan(second!);
    expect(first! + second!).toBeCloseTo(100, 0);
    // The tree is the engine's last size, not an earlier frame's.
    expect(first!).toBeCloseTo(frameRatios[MOVES - 1]!, 0);
    expect(Math.abs(first! - frameRatios[MOVES - 4]!)).toBeGreaterThan(1);
  });

  it('freezes the content at its size from the start of the drag and releases it at the end', async () => {
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'], inner });
    await ready();
    const host = document.querySelector<HTMLElement>('[data-dock-panel="a"]')!;
    const content = host.querySelector<HTMLElement>('[data-dock-panel-content]')!;
    const initialWidth = groupWidths()[0]!;
    const mockWidth = vi.spyOn(host, 'clientWidth', 'get').mockReturnValue(initialWidth);
    const mockHeight = vi.spyOn(host, 'clientHeight', 'get').mockReturnValue(450);
    const root = document.querySelector('[data-dock-layout]')!;
    expect(root).not.toHaveAttribute('data-dock-resizing');
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    expect(root).toHaveAttribute('data-dock-resizing');
    expect(host).toHaveAttribute('data-dock-frozen');
    await moveAcross(450);
    expect(groupWidths()[0]).toBeGreaterThan(initialWidth);
    expect(content.style.width).toBe(`${initialWidth}px`);
    expect(content.style.height).toBe('450px');
    pointer('pointerup', document, 570);
    mockWidth.mockRestore();
    mockHeight.mockRestore();
    await flush();
    expect(root).not.toHaveAttribute('data-dock-resizing');
    expect(host).not.toHaveAttribute('data-dock-frozen');
    expect(content.style.width).toBe('');
  });

  it('publishes the final strip width when the last observer report arrived during a drag', async () => {
    mountDock({
      layout: row([50, 50], group(['a']), group(['b'])),
      ids: ['a', 'b'],
      props: { renderGroupActions: (group, { stripWidth }) => <output aria-label={group.active}>{stripWidth}</output> },
    });
    await ready();
    const output = screen.getByRole('status', { name: 'a' });
    const strip = output.closest('.dv-tabs-and-actions-container');
    const measure = (width: number) => observer.touch(target => target === strip, width);
    measure(446);
    expect(output).toHaveTextContent('446');
    pointer('pointerdown', screen.getByRole('separator'), 450);
    pointer('pointermove', document, 510);
    measure(506);
    expect(output).toHaveTextContent('446');
    pointer('pointerup', document, 510);
    await flush();
    expect(output).toHaveTextContent('506');
  });

  it('tells the parent nothing for a drag that changed nothing', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    pointer('pointerup', document, 450);
    await flush();
    expect(calls.layout).toHaveLength(0);
  });

  it('tells the parent once from the release timer when only the window receives pointer up', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    await moveAcross(450);
    expect(calls.layout).toHaveLength(0);
    // The release goes directly to the window and never bubbles through the document.
    pointer('pointerup', window, 570);
    await flush();
    expect(calls.layout).toHaveLength(1);
    const [first, second] = sizesOf(calls.layout[0]);
    expect(first!).toBeGreaterThan(second!);
    expect(first!).toBeCloseTo(frameRatios[MOVES - 1]!, 0);
    expect(Math.abs(first! - frameRatios[MOVES - 4]!)).toBeGreaterThan(1);
  });

  it('settles a released drag whose timer is still pending when the same sash is pressed again, and tells the parent once', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    const sash = document.querySelector<HTMLElement>('[data-dock-separator]')!;
    pointer('pointerdown', sash, 450);
    await moveAcross(450);
    pointer('pointerup', window, 570);
    expect(calls.layout).toHaveLength(0);
    pointer('pointerdown', sash, 570);
    expect(calls.layout).toHaveLength(1);
    const [first] = sizesOf(calls.layout[0]);
    expect(first!).toBeCloseTo(frameRatios[MOVES - 1]!, 0);
    pointer('pointerup', window, 570);
    await flush();
    expect(calls.layout).toHaveLength(1);
  });

  it('ignores a second press while the pointer of the running drag is still down', async () => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 300; } });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return 200; } });
    try {
      mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
      await ready();
        const root = document.querySelector('[data-dock-layout]')!;
      const host = document.querySelector<HTMLElement>('[data-dock-panel="a"]')!;
      const content = host.querySelector<HTMLElement>('[data-dock-panel-content]')!;
      const sash = document.querySelector<HTMLElement>('[data-dock-separator]')!;
      let ended = 0;
      root.addEventListener('dock-resize-end', () => { ended += 1; });
      pointer('pointerdown', sash, 450);
      expect(content.style.width).toBe('300px');
      expect(content.style.height).toBe('200px');
      await moveAcross(450);
      expect(content.style.width).toBe('300px');
      pointer('pointerdown', sash, 570);
      expect(host).toHaveAttribute('data-dock-frozen');
      expect(root).toHaveAttribute('data-dock-resizing');
      expect(content.style.width).toBe('300px');
      expect(ended).toBe(0);
      pointer('pointerup', window, 570);
      await flush();
      expect(content.style.width).toBe('');
      expect(content.style.height).toBe('');
      expect(host).not.toHaveAttribute('data-dock-frozen');
    } finally {
      delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
      delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
    }
  });

  it('tells the parent nothing when the layout unmounts mid-drag, and mounts again normally', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const first = mountDock({ layout, ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    await moveAcross(450);
    first.unmount();
    await flush();
    expect(first.calls.layout).toHaveLength(0);
    cleanup();
    const second = mountDock({ layout, ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    await moveAcross(450);
    pointer('pointerup', document, 570);
    await flush();
    expect(second.calls.layout).toHaveLength(1);
  });

  it('applies a separator key at once (not a drag)', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    const separator = document.querySelector<HTMLElement>('[role="separator"][data-dock-separator], [role="separator"]')!;
    act(() => { separator.focus(); });
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    act(() => { separator.dispatchEvent(event); });
    expect(calls.layout).toHaveLength(1);
  });
});
