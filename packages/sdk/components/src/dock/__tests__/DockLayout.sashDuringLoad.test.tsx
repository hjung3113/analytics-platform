import { useState } from 'react';
import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { decodeV1Tree } from '../percent';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DockNode } from '../schema';
import { group, installResizeObserver, type Controls, mountDock, row } from './harness';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const ready = async () => {
  await screen.findAllByRole('tab');
  await waitFor(() => { expect(document.querySelector('.dv-sash')).not.toBeNull(); });
};
/** jsdom has no PointerEvent: a plain event carries the coordinate the engine reads. */
const pointer = (type: string, target: EventTarget, clientX: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX, clientY: 0, pointerId: 1 });
  act(() => { target.dispatchEvent(event); });
};
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
const groupWidths = () => Array.from(document.querySelectorAll<HTMLElement>('.dv-view')).filter(view => view.querySelector(':scope > .dv-groupview')).map(view => parseFloat(view.style.width));
/** jsdom has no layout parent, and the engine ignores a resize of an element without one (#4429: the box changes mid-drag). */
const withLayoutParent = async (run: () => Promise<void>) => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });
  try { await run(); } finally { delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent; }
};
const resizing = () => document.querySelector('[data-dock-layout]')?.hasAttribute('data-dock-resizing') ?? false;
const sash = () => document.querySelector<HTMLElement>('.dv-sash')!;
const sizesOf = (node: DockNode | undefined) => (node?.type === 'branch' ? node.sizes : []);

describe('#4429 a sash drag survives a loading screen', () => {
  it('keeps the drag and commits the released width when the box resizes mid-drag, laid out at the new box', async () => {
    await withLayoutParent(async () => {
      const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
      await ready();
      await flush();
      pointer('pointerdown', sash(), 450);
      pointer('pointermove', document, 550);
      observer.resize(700, 500);
      await flush();
      expect(resizing()).toBe(true);
      expect(calls.layout).toHaveLength(0);
      pointer('pointermove', document, 600);
      pointer('pointerup', document, 600);
      await flush();
      expect(resizing()).toBe(false);
      expect(calls.layout).toHaveLength(1);
      const [first, second] = sizesOf(calls.layout[0]);
      expect(first!).toBeGreaterThan(second!);
      // The sash follows the pointer: 600 of the 700 px box, not a share of the box the drag started in.
      expect(first!).toBeGreaterThan(80);
      expect(first!).toBeLessThan(90);
      // The new box took effect: the groups fill it.
      const widths = groupWidths();
      expect(widths.reduce((sum, width) => sum + width, 0)).toBeGreaterThan(650);
      expect(widths.reduce((sum, width) => sum + width, 0)).toBeLessThanOrEqual(700);

      // Far past the edge, the last panel keeps its 20 px track minimum in the final layout (a track share is 20 of 700; the group is that less the gap).
      pointer('pointerdown', sash(), widths[0]!);
      pointer('pointermove', document, 1000);
      pointer('pointerup', document, 1000);
      await flush();
      expect(calls.layout).toHaveLength(2);
      expect(sizesOf(calls.layout[1])[1]!).toBeGreaterThanOrEqual(2.8);
      expect(groupWidths()[1]).toBeGreaterThanOrEqual(16);
    });
  });

  it('keeps the drag and commits the released width when panel metadata changes mid-drag, then shows the new metadata', async () => {
    const { calls, controls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', sash(), 450);
    pointer('pointermove', document, 550);
    controls.setTitleSuffix(' · loaded');
    await flush();
    expect(resizing()).toBe(true);
    expect(calls.layout).toHaveLength(0);
    pointer('pointermove', document, 650);
    pointer('pointerup', document, 650);
    await flush();
    expect(calls.layout).toHaveLength(1);
    const [first, second] = sizesOf(calls.layout[0]);
    expect(first!).toBeGreaterThan(second!);
    await waitFor(() => { expect(screen.getByRole('tab', { name: '패널 a · loaded' })).toBeInTheDocument(); });
    expect(screen.getByRole('tab', { name: '패널 b · loaded' })).toBeInTheDocument();
  });

  /** The scope is the workspace's, not a public prop: the engine takes it directly. */
  function Scoped({ onEdit }: { onEdit: (edit: unknown) => void }) {
    const [scope, setScope] = useState('menu');
    return <>
      <button onClick={() => { setScope('other'); }}>switch</button>
      <DockLayoutBase label="Scoped" panels={['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }))}
        layout={{ mode: 'fit', root: decodeV1Tree(row([50, 50], group(['a']), group(['b'])))! }} onEdit={onEdit}
        separatorLabel={() => 'Separator'} minPanelSize={{ width: 20, height: 20 }} layoutScope={scope} />
    </>;
  }

  it('cancels the drag on another scope (space or menu change)', async () => {
    const onEdit = vi.fn();
    render(<I18nProvider><Scoped onEdit={onEdit} /></I18nProvider>);
    await ready();
    pointer('pointerdown', sash(), 450);
    pointer('pointermove', document, 650);
    expect(resizing()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'switch' }));
    await flush();
    expect(resizing()).toBe(false);
    expect(onEdit).not.toHaveBeenCalled();
    // A release that arrives after the cancel commits nothing.
    pointer('pointerup', document, 700);
    await flush();
    expect(onEdit).not.toHaveBeenCalled();
  });

  const cancels = {
    'another layout (a panel moved, added, closed or reset)': async (controls: Controls) => {
      controls.setLayout(row([30, 70], group(['a']), group(['b'])));
    },
    'maximize': async (controls: Controls) => {
      controls.setMaximized('a');
    },
  } as const;

  it.each(Object.entries(cancels))('cancels the drag on %s', async (_name, cancel) => {
    const { calls, controls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await ready();
    pointer('pointerdown', sash(), 450);
    pointer('pointermove', document, 650);
    expect(resizing()).toBe(true);
    await cancel(controls);
    await flush();
    expect(resizing()).toBe(false);
    expect(calls.layout).toHaveLength(0);
    // A release that arrives after the cancel commits nothing.
    pointer('pointermove', document, 700);
    pointer('pointerup', document, 700);
    await flush();
    expect(calls.layout).toHaveLength(0);
  });
});
