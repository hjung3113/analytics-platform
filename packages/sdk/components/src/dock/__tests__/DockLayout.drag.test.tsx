import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockNode } from '../schema';
import { drawnBounds } from './drawnBounds';
import { fitFixture, group, installResizeObserver, mountDock, resetMounts, row, stackFixture } from './harness';

const observer = installResizeObserver();

afterAll(() => { observer.restore(); });
beforeEach(() => { resetMounts(); observer.resize(900, 600); });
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
const groupWidths = (extent = 900) => [...document.querySelectorAll<HTMLElement>('[data-dock-group]')]
  .map(group => drawnBounds(group, extent, 600).width);
const sizesOf = (node: DockNode | undefined) => (node?.type === 'branch' ? node.sizes : []);

describe('DockLayout sash drag reports the final sizes (#754)', () => {
  it('reports the sizes once, when a real sash drag ends (the engine announces them after the window pointerup)', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    const sash = document.querySelector<HTMLElement>('[data-dock-separator]')!;
    pointer('pointerdown', sash, 450);
    pointer('pointermove', document, 550);
    pointer('pointermove', document, 650);
    expect(calls.layout).toHaveLength(0);
    pointer('pointerup', document, 650);
    await flush();
    expect(calls.layout).toHaveLength(1);
    const [first, second] = sizesOf(calls.layout[0]);
    expect(first!).toBeGreaterThan(second!);
  });

  it('reports a pointercancel-ended drag the same way, once', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    pointer('pointermove', document, 350);
    pointer('pointercancel', document, 350);
    await flush();
    expect(calls.layout).toHaveLength(1);
    const [first, second] = sizesOf(calls.layout[0]);
    expect(first!).toBeLessThan(second!);
  });

  it('does not report a reconcile to a new layout', async () => {
    const { calls, controls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    controls.setLayout(row([30, 70], group(['a']), group(['b'])));
    await flush();
    expect(calls.layout).toHaveLength(0);
  });

  it('does not report a window resize (the engine does resize)', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    await flush();
    const before = groupWidths();
    observer.resize(700, 500);
    await waitFor(() => { expect(groupWidths(700)[0]).not.toBe(before[0]); });
    await flush();
    expect(calls.layout).toHaveLength(0);
    observer.resize(900, 600);
    await flush();
  });

  it('does not report a layout change after the drag has ended (the flag does not outlive it)', async () => {
    const { calls, controls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, 450);
    pointer('pointermove', document, 550);
    pointer('pointerup', document, 550);
    await flush();
    expect(calls.layout).toHaveLength(1);
    calls.layout.length = 0;
    const before = groupWidths();
    observer.resize(700, 500);
    await waitFor(() => { expect(groupWidths(700)[0]).not.toBe(before[0]); });
    controls.setLayout(row([30, 70], group(['a']), group(['b'])));
    await flush();
    expect(calls.layout).toHaveLength(0);
    observer.resize(900, 600);
    await flush();
  });

  it('commits only the last dragged sizes if the viewport changes after pointer up', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', screen.getByRole('separator'), 450);
    pointer('pointermove', document, 550);
    pointer('pointerup', document, 550);
    observer.resize(700, 500);
    expect(calls.layout).toHaveLength(0);
    await flush();
    expect(calls.layout).toHaveLength(1);
    expect(sizesOf(calls.layout[0])[0]).toBeCloseTo(550 / 900 * 100, 3);
    expect(groupWidths(700)[0]).toBeLessThan(500);
  });

  it('does not report a stale drag when a minimum-clamped layout is applied before the release timer', async () => {
    const { calls, controls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'], props: { minPanelSize: { width: 300, height: 20 } } });
    await ready();
    pointer('pointerdown', screen.getByRole('separator'), 450);
    pointer('pointermove', document, 550);
    pointer('pointerup', document, 550);
    controls.setLayout(row([10, 90], group(['a']), group(['b'])));
    await flush();
    expect(calls.layout).toHaveLength(0);
    expect(groupWidths()).toEqual([296, 596]);
  });

  it('reports each of two drags in quick succession once', async () => {
    const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    const drag = async (from: number, to: number) => {
      pointer('pointerdown', document.querySelector<HTMLElement>('[data-dock-separator]')!, from);
      pointer('pointermove', document, to);
      pointer('pointerup', document, to);
      await flush();
    };
    await drag(450, 550);
    expect(calls.layout).toHaveLength(1);
    await drag(550, 400);
    expect(calls.layout).toHaveLength(2);
    const [first, second] = sizesOf(calls.layout[1]);
    expect(first!).toBeLessThan(second!);
    await flush();
    expect(calls.layout).toHaveLength(2);
  });
});

it('#3541 does not report a clamped split after a press and release without movement', async () => {
  observer.resize(1200, 800);
  const onLayoutChange = vi.fn();
  const panels = [{ id: 'trend', title: 'Trend' }, { id: 'selector', title: 'Selector', minWidth: 700 }, { id: 'bottom', title: 'Bottom' }]
    .map(panel => ({ ...panel, render: () => <div>{panel.title}</div> }));
  const layout: DockNode = { type: 'branch', dir: 'column', sizes: [37.5, 62.5], children: [
    row([50, 50], group(['trend']), group(['selector'])), group(['bottom']),
  ] };
  render(<I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={onLayoutChange}
    label="Workspace" separatorLabel={() => "Split"} rows={{ heights: [300, 500], minimums: [200, 200], maximum: 800 }} /></I18nProvider>);
  await ready();
  await waitFor(() => { expect(groupWidths(1200)).toContain(696); });
  const sash = document.querySelector<HTMLElement>('[data-dock-separator][aria-orientation=vertical]')!;
  pointer('pointerdown', sash, 500);
  pointer('pointerup', document, 500);
  await flush();
  expect(onLayoutChange).not.toHaveBeenCalled();
});

it('reports the full sibling px vector, including the untouched track, once at commit', async () => {
  observer.resize(900, 600);
  const onEdit = vi.fn();
  const panels = ['a', 'b', 'c'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
  const layout = row([33, 33, 34], ...panels.map(({ id }) => group([id])));
  render(<I18nProvider><DockLayoutBase panels={panels} layout={fitFixture(layout)} onEdit={onEdit}
    label="Workspace" separatorLabel={() => 'Split'} minPanelSize={{ width: 20, height: 20 }} /></I18nProvider>);
  await ready();
  const sash = document.querySelectorAll<HTMLElement>('[data-dock-separator]')[1]!;
  pointer('pointerdown', sash, 594);
  pointer('pointermove', document, 544);
  expect(onEdit).not.toHaveBeenCalled();
  pointer('pointerup', document, 544);
  await flush();
  expect(onEdit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'resize', path: { row: 0, path: [] }, index: 1, px: [297, 247, 356] }));
});
