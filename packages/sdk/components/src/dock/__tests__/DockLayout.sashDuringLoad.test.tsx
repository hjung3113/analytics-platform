import { useState } from 'react';
import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { decodeV1Tree } from '../percent';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { DockNode } from '../schema';
import type { DockRows } from '../dockTypes';
import { drawnBounds } from './drawnBounds';
import { column, fitFixture, group, installResizeObserver, type Controls, mountDock, row, stackFixture } from './harness';

const observerOptions = { deferred: false };
const observer = installResizeObserver(observerOptions);
beforeAll(() => { observer.resize(900, 600); });
// A test that resizes the box leaves the shared observer there: every test starts at 900 × 600.
beforeEach(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); observerOptions.deferred = false; observer.deliver(); vi.restoreAllMocks(); });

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
const pointerAt = (type: string, target: EventTarget, clientY: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: 0, clientY, pointerId: 1 });
  act(() => { target.dispatchEvent(event); });
};
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
/** jsdom has no layout parent, and the engine ignores a resize of an element without one (#4429: the box changes mid-drag). */
const withLayoutParent = async (run: () => Promise<void>) => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });
  try { await run(); } finally { delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent; }
};
const resizing = () => document.querySelector('[data-dock-layout]')?.hasAttribute('data-dock-resizing') ?? false;
const sash = () => document.querySelector<HTMLElement>('[data-dock-separator]')!;
const surface = () => document.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
const heldSize = () => [surface().style.width, surface().style.height];
const stackExtent = () => surface().style.getPropertyValue('--dock-rows-box');
const sizesOf = (node: DockNode | undefined) => (node?.type === 'branch' ? node.sizes : []);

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

describe('#4429 a sash drag survives a loading screen', () => {
  it('keeps the drag and commits the released share when the box resizes mid-drag, then lays out at the new box', async () => {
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
      // The engine keeps the box the drag started in, so the pointer and the sash stay together.
      expect(heldSize()).toEqual(['900px', '600px']);
      expect(drawnBounds(sash(), 900, 600).x + 6).toBe(550);
      const [left, right] = [...document.querySelectorAll<HTMLElement>('[data-dock-group]')].map(frame => drawnBounds(frame, 900, 600));
      expect((left!.x + left!.width + right!.x) / 2).toBe(550);
      pointer('pointermove', document, 600);
      pointer('pointerup', document, 600);
      await flush();
      expect(resizing()).toBe(false);
      expect(calls.layout).toHaveLength(1);
      // The share the person saw when letting go: 600 of 900 px. The new box applies after it.
      expect(sizesOf(calls.layout[0])[0]!).toBeCloseTo((600 / 900) * 100, 0);
      expect(heldSize()).toEqual(['', '']);
      expect(drawnBounds(sash(), 700, 500).x + 6).toBeCloseTo(467, 0);
      // Far past the edge, the last panel keeps its 20 px track minimum in the final layout (a track share is 20 of 700).
      pointer('pointerdown', sash(), 600);
      pointer('pointermove', document, 1000);
      pointer('pointerup', document, 1000);
      await flush();
      expect(calls.layout).toHaveLength(2);
      expect(sizesOf(calls.layout[1])[1]!).toBeGreaterThanOrEqual(2.8);
    });
  });

  it.each([
    ['grows in height only, as HW Time does while it loads', 900, 655.2],
    ['gets narrower', 700.2, 600],
    ['gets wider', 1200.4, 600],
  ])('keeps the last move when the box %s and the pointer is released where it was', async (_name, width, height) => {
    await withLayoutParent(async () => {
      const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
      await ready();
      await flush();
      pointer('pointerdown', sash(), 450);
      pointer('pointermove', document, 550);
      observer.resize(width, height);
      await flush();
      expect(resizing()).toBe(true);
      expect(heldSize()).toEqual(['900px', '600px']);
      pointer('pointerup', document, 550);
      await flush();
      expect(calls.layout).toHaveLength(1);
      expect(sizesOf(calls.layout[0])[0]!).toBeCloseTo((550 / 900) * 100, 0);
      expect(heldSize()).toEqual(['', '']);
      expect(document.querySelector('[data-dock-held]')).toBeNull();
    });
  });

  it('commits and lets go of the box when a context menu ends the drag before the pointer is released', async () => {
    await withLayoutParent(async () => {
      const { calls } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
      await ready();
      await flush();
      pointer('pointerdown', sash(), 450);
      pointer('pointermove', document, 550);
      act(() => { sash().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
      await flush();
      expect(resizing()).toBe(false);
      expect(calls.layout).toHaveLength(1);
      expect(sizesOf(calls.layout[0])[0]!).toBeCloseTo((550 / 900) * 100, 0);
      observer.resize(700, 500);
      await flush();
      expect(heldSize()).toEqual(['', '']);
      observer.resize(700, 500);
      pointer('pointerup', document, 600);
      await flush();
      expect(calls.layout).toHaveLength(1);
    });
  });

  it('keeps a nested split where the pointer left it when the box widens and moves its side of the layout', async () => {
    await withLayoutParent(async () => {
      const { calls } = mountDock({ layout: row([50, 50], group(['a']), column([50, 50], row([50, 50], group(['b']), group(['c'])), group(['d']))), ids: ['a', 'b', 'c', 'd'] });
      await ready();
      await flush();
      const nested = document.querySelectorAll<HTMLElement>('[data-dock-separator][aria-orientation=vertical]')[1]!;
      pointer('pointerdown', nested, 677);
      pointer('pointermove', document, 707);
      observer.resize(1100, 600);
      await flush();
      pointer('pointerup', document, 707);
      await flush();
      expect(calls.layout).toHaveLength(1);
      const outer = calls.layout[0]!;
      const side = outer.type === 'branch' ? outer.children[1] : undefined;
      const split = side?.type === 'branch' ? side.children[0] : undefined;
      // 30 px of the half the drag started in.
      expect(sizesOf(split)[0]!).toBeCloseTo(50 + (30 / 450) * 100, 0);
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

const MINIMUM = { width: 20, height: 20 };
const BASE = row([50, 50], group(['a']), group(['b']));

describe('#4429 a change that decides the geometry cancels a sash drag', () => {
  /** The sash between `a` and `b`, whatever rows or a column wrap it. */
  const divider = () => document.querySelector<HTMLElement>('[data-dock-separator][aria-orientation=vertical]')!;
  /** The cancelled gesture commits nothing, and the next drag is a whole gesture of its own: exactly one edit. */
  /** Edits a sash drag can commit. A `float` edit reports a floating window's own place and is no commit of the drag. */
  const commits = (onEdit: Mock) => onEdit.mock.calls.map(([edit]) => edit).filter((edit: { kind: string }) => edit.kind !== 'float');
  const cancelled = async (onEdit: Mock) => {
    expect(resizing()).toBe(false);
    pointer('pointerup', document, 700);
    await flush();
    expect(commits(onEdit)).toEqual([]);
    pointer('pointerdown', divider(), 450);
    expect(resizing()).toBe(true);
    pointer('pointermove', document, 550);
    pointer('pointerup', document, 550);
    await flush();
    expect(resizing()).toBe(false);
    expect(commits(onEdit)).toHaveLength(1);
  };

  it('C1: deferral, then maximize: the drag ends and the engine keeps the latest box and titles', async () => {
    await withLayoutParent(async () => {
      const { calls, controls } = mountDock({ layout: BASE, ids: ['a', 'b'], props: { minPanelSize: MINIMUM } });
      await ready();
      await flush();
      pointer('pointerdown', divider(), 450);
      pointer('pointermove', document, 550);
      observer.resize(700, 500);
      // A reattached observer must also wait for a later frame to deliver.
      observerOptions.deferred = true;
      controls.setTitleSuffix(' · loaded');
      await flush();
      expect(resizing()).toBe(true);
      expect(calls.layout).toHaveLength(0);
      controls.setMaximized('a');
      await flush();
      expect(resizing()).toBe(false);
      // A release that arrives after the cancel commits nothing.
      pointer('pointerup', document, 600);
      await flush();
      expect(calls.layout).toHaveLength(0);
      controls.setMaximized(null);
      await flush();
      expect(heldSize()).toEqual(['', '']);
      expect(divider()).toHaveAttribute('aria-valuemax', '97');
      await waitFor(() => { expect(screen.getByRole('tab', { name: '패널 a · loaded' })).toBeInTheDocument(); });
    });
  });

  it('C1: deferral, then a scope change: the drag ends, the new box applies and the next drag commits once', async () => {
    await withLayoutParent(async () => {
      const onEdit = vi.fn();
      render(<I18nProvider><Scoped onEdit={onEdit} /></I18nProvider>);
      await ready();
      await flush();
      pointer('pointerdown', divider(), 450);
      pointer('pointermove', document, 550);
      observer.resize(700, 500);
      // A reattached observer must also wait for a later frame to deliver.
      observerOptions.deferred = true;
      await flush();
      expect(resizing()).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'switch' }));
      await flush();
      expect(resizing()).toBe(false);
      expect(heldSize()).toEqual(['', '']);
      expect(divider()).toHaveAttribute('aria-valuemax', '97');
      pointer('pointerup', document, 700);
      await flush();
      expect(onEdit).not.toHaveBeenCalled();
      pointer('pointerdown', divider(), 450);
      pointer('pointermove', document, 550);
      pointer('pointerup', document, 550);
      await flush();
      expect(onEdit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'resize', px: [450, 250] }));
    });
  });

  it('C2: a higher panel minimum cancels the drag, commits nothing, and the next drag commits once under it', async () => {
    const onEdit = vi.fn();
    function Minimums() {
      const [wide, setWide] = useState(false);
      return <>
        <button onClick={() => { setWide(true); }}>widen</button>
        <DockLayoutBase label="Minimums" panels={[
          { id: 'a', title: 'a', render: () => <div>a</div> },
          { id: 'b', title: 'b', minWidth: wide ? 400 : undefined, render: () => <div>b</div> }]}
          layout={fitFixture(BASE)} onEdit={onEdit} separatorLabel={() => 'Separator'} minPanelSize={MINIMUM} />
      </>;
    }
    render(<I18nProvider><Minimums /></I18nProvider>);
    await ready();
    await flush();
    pointer('pointerdown', divider(), 450);
    pointer('pointermove', document, 650);
    expect(resizing()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'widen' }));
    await flush();
    await cancelled(onEdit);
  });

  it('C3: new row heights with an equal outer box cancel a height drag inside a row and commit nothing', async () => {
    const onEdit = vi.fn();
    const heights: DockRows = { heights: [300, 300], minimums: [200, 200], maximum: 700 };
    const nested = () => document.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])[aria-orientation=horizontal]')!;
    function Stack() {
      const [rows, setRows] = useState(heights);
      return <>
        <button onClick={() => { setRows({ ...heights, heights: [400, 200] }); }}>redistribute</button>
        <DockLayoutBase label="Stack" panels={['a', 'b', 'c', 'd'].map(id => ({ id, title: id, render: () => <div>{id}</div> }))}
          layout={stackFixture(column([50, 50], row([50, 50], column([50, 50], group(['a']), group(['d'])), group(['b'])), group(['c'])))}
          onEdit={onEdit} separatorLabel={() => 'Separator'} minPanelSize={MINIMUM} rows={rows} />
      </>;
    }
    render(<I18nProvider><Stack /></I18nProvider>);
    await ready();
    await flush();
    const outer = stackExtent();
    pointerAt('pointerdown', nested(), 150);
    pointerAt('pointermove', document, 200);
    expect(resizing()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'redistribute' }));
    await flush();
    expect(stackExtent()).toBe(outer);
    expect(resizing()).toBe(false);
    pointerAt('pointerup', document, 200);
    await flush();
    expect(commits(onEdit)).toEqual([]);
    pointerAt('pointerdown', nested(), 200);
    pointerAt('pointermove', document, 240);
    pointerAt('pointerup', document, 240);
    await flush();
    expect(commits(onEdit)).toHaveLength(1);
  });

  it('C4: closing a floating panel cancels the drag while the free grid is unchanged', async () => {
    const onEdit = vi.fn();
    function WithFloat() {
      const [floating, setFloating] = useState(true);
      return <>
        <button onClick={() => { setFloating(false); }}>close</button>
        <DockLayoutBase label="WithFloat" panels={(floating ? ['a', 'b', 'c'] : ['a', 'b']).map(id => ({ id, title: id, render: () => <div>{id}</div> }))}
          layout={fitFixture(BASE)} onEdit={onEdit} separatorLabel={() => 'Separator'} minPanelSize={MINIMUM}
          floating={floating ? { panels: [{ panelId: 'c', x: 8, y: 48, width: 400, height: 300 }], onDismissPeek: vi.fn() } : undefined} />
      </>;
    }
    render(<I18nProvider><WithFloat /></I18nProvider>);
    await ready();
    await flush();
    pointer('pointerdown', divider(), 450);
    pointer('pointermove', document, 650);
    expect(resizing()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    await flush();
    await cancelled(onEdit);
    expect(screen.queryByRole('tab', { name: 'c' })).not.toBeInTheDocument();
  });

  it('C4: a floating panel that only changes its place cancels the drag', async () => {
    const onEdit = vi.fn();
    function WithFloat() {
      const [x, setX] = useState(8);
      return <>
        <button onClick={() => { setX(120); }}>move</button>
        <DockLayoutBase label="WithFloat" panels={['a', 'b', 'c'].map(id => ({ id, title: id, render: () => <div>{id}</div> }))}
          layout={fitFixture(BASE)} onEdit={onEdit} separatorLabel={() => 'Separator'} minPanelSize={MINIMUM}
          floating={{ panels: [{ panelId: 'c', x, y: 48, width: 400, height: 300 }], onDismissPeek: vi.fn() }} />
      </>;
    }
    render(<I18nProvider><WithFloat /></I18nProvider>);
    await ready();
    await flush();
    pointer('pointerdown', divider(), 450);
    pointer('pointermove', document, 650);
    expect(resizing()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'move' }));
    await flush();
    await cancelled(onEdit);
    expect(commits(onEdit)[0]).toMatchObject({ kind: 'resize' });
  });
});
