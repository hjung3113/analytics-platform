import { Component, createContext, StrictMode, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { RetainedPanels } from '../RetainedPanel';
import type { DockFloating } from '../dockTypes';
import { column, fitFixture, group, installResizeObserver, row } from './harness';

const wide = row([50, 50], group(['a']), group(['b']));
const swapped = row([50, 50], group(['b']), group(['a']));
const stacked = group(['b', 'a'], 'a');
const split = column([50, 50], group(['b']), group(['a']));
const floated: DockFloating = {
  panels: [{ panelId: 'a', x: 0, y: 0, width: 200, height: 200 }],
  onDismissPeek: () => {},
};
const BodyRevision = createContext(false);

function withDock(content: ReactNode) {
  return <StrictMode><I18nProvider>{content}</I18nProvider></StrictMode>;
}

function mount({ inner, ids = ['a', 'b'], ...options }: Partial<Draw> & { inner?: (id: string) => ReactNode; ids?: string[] } = {}) {
  const panels = ids.map(id => ({ id, title: id, render: () => <div data-testid={id}>{inner?.(id)}</div> }));
  const draw = (state: Partial<Draw>, override = panels) => <BodyRevision.Provider value={state.revise ?? false}><DockLayoutBase panels={override}
    layout={fitFixture(state.tree ?? wide)} floating={state.floating} narrow={state.narrow}
    maximizedPanelId={state.maximizedPanelId} renderGroupActions={state.renderGroupActions}
    onEdit={() => {}} label="Test dock" separatorLabel={() => 'Separator'} /></BodyRevision.Provider>;
  const view = render(withDock(draw(options)));
  return {
    ...view,
    draw: (state: Partial<Draw>, remaining = ids) => view.rerender(withDock(draw(state, panels.filter(panel => remaining.includes(panel.id))))),
  };
}

type Draw = { tree: typeof wide; narrow: boolean; floating: DockFloating; maximizedPanelId: string | null; renderGroupActions: () => ReactNode; revise: boolean };

let restoreObserver: () => void;
beforeEach(() => {
  restoreObserver = installResizeObserver().restore;
  const rects = Element.prototype.getClientRects;
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    // jsdom has no layout. An inactive tab still has a box, unlike a group hidden by maximize.
    if (this.matches('.dv-render-overlay') && this.isConnected && !this.closest('[hidden]')) {
      return [new DOMRect()] as unknown as DOMRectList;
    }
    return rects.call(this);
  });
});
afterEach(() => { cleanup(); restoreObserver(); vi.restoreAllMocks(); });

type Move = { panel: string | undefined; destination: 'surface' | 'slot'; connected: boolean };

/** Models the move contract at the DOM boundary. jsdom inserts synchronously but has no
 * state-preserving insertion, layout, focus preservation, frames or animations to model. */
function simulateMoveBefore(onMove?: (destination: Move['destination']) => void) {
  const moves: Move[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'moveBefore');
  Object.defineProperty(HTMLElement.prototype, 'moveBefore', {
    configurable: true,
    value(this: HTMLElement, node: HTMLElement, before: Node | null) {
      moves.push({
        panel: node.firstElementChild?.getAttribute('data-dock-panel') ?? undefined,
        destination: this.hasAttribute('data-dock-slot') ? 'slot' : 'surface',
        connected: this.isConnected && node.isConnected,
      });
      this.insertBefore(node, before);
      expect(node.isConnected).toBe(true);
      // Simulate Chromium losing smooth scroll state on both moves.
      for (const element of node.querySelectorAll('*')) {
        element.scrollTop = 0;
        element.scrollLeft = 0;
      }
      onMove?.(this.hasAttribute('data-dock-slot') ? 'slot' : 'surface');
    },
  });
  return { moves, restore: () => {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'moveBefore', descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'moveBefore');
  } };
}

const panel = (id: string) => screen.getByTestId(id).closest<HTMLElement>('[data-dock-panel]')!;
const parked = () => [...document.querySelectorAll('[data-dock-parking] > .dv-render-overlay')];

it('reads all panel offsets before parking and places all panels before writing', async () => {
  const ids = ['a', 'b', 'c', 'd'];
  const trace: string[] = [];
  const move = simulateMoveBefore(destination => trace.push(destination));
  try {
    const view = mount({ ids, tree: row([25, 25, 25, 25], ...ids.map(id => group([id]))) });
    for (const id of ids) {
      const body = await screen.findByTestId(id);
      let top = 52;
      Object.defineProperty(body, 'scrollTop', {
        get() { trace.push('read'); return top; },
        set(value: number) { if (value !== 0) trace.push('write'); top = value; },
      });
    }
    view.draw({ tree: column([25, 25, 25, 25], ...ids.map(id => group([id]))) });
    expect(trace.filter(step => step === 'surface')).toHaveLength(4);
    expect(trace.filter(step => step === 'slot')).toHaveLength(4);
    expect(trace.filter(step => step === 'write')).toHaveLength(4);
    expect(trace.slice(0, trace.indexOf('surface'))).toEqual(ids.map(() => 'read'));
    expect(trace.slice(trace.indexOf('surface'), trace.lastIndexOf('surface') + 1)).toEqual(ids.map(() => 'surface'));
    expect(trace.slice(trace.indexOf('slot'), trace.lastIndexOf('slot') + 1)).toEqual(ids.map(() => 'slot'));
    expect(trace.lastIndexOf('slot')).toBeLessThan(trace.indexOf('write'));
  } finally {
    move.restore();
  }
});

it.each([
  { name: 'swap', from: { tree: wide }, to: { tree: swapped } },
  { name: 'stack', from: { tree: wide }, to: { tree: stacked } },
  { name: 'split', from: { tree: stacked }, to: { tree: split } },
  { name: 'reorder composite groups', from: { tree: column([50, 50], stacked, group(['c'])) }, to: { tree: column([50, 50], group(['c']), stacked) }, ids: ['a', 'b', 'c'] },
  { name: 'float', from: { tree: wide }, to: { tree: group(['b']), floating: floated } },
  { name: 'dock again', from: { tree: group(['b']), floating: floated }, to: { tree: wide } },
  { name: 'narrow', from: { tree: wide }, to: { tree: wide, narrow: true } },
  { name: 'widen', from: { tree: wide, narrow: true }, to: { tree: wide } },
])('keeps content connected through $name', async ({ from, to, ids }) => {
  const move = simulateMoveBefore();
  try {
    const view = mount({ ...from, ids });
    const body = await screen.findByTestId('a');
    body.scrollTop = 52;
    view.draw(to, ids);
    expect(screen.getByTestId('a') === body).toBe(true);
    expect(move.moves.filter(entry => entry.panel === 'a')).toEqual([
      { panel: 'a', destination: 'surface', connected: true },
      { panel: 'a', destination: 'slot', connected: true },
    ]);
    expect(body.scrollTop).toBe(52);
    expect(parked()).toHaveLength(0);
  } finally {
    move.restore();
  }
});

it.each([true, false])('keeps peek and float in the same slot (moveBefore: %s)', async native => {
  const move = native ? simulateMoveBefore() : undefined;
  const mutations = new MutationObserver(() => {});
  try {
    const peek = { ...floated, peekId: 'a', peekEdge: 'bottom' as const };
    const view = mount({ tree: group(['b']), floating: peek });
    const bodies = await Promise.all(['a', 'b'].map(id => screen.findByTestId(id)));
    const slots = bodies.map(body => body.closest('[data-dock-slot]')!);
    for (const slot of slots) mutations.observe(slot, { childList: true });
    view.draw({ tree: group(['b']), floating: floated });
    expect(mutations.takeRecords()).toHaveLength(0);
    expect(move?.moves ?? []).toEqual([]);
    expect(bodies.every((body, index) => body.closest('[data-dock-slot]') === slots[index])).toBe(true);
  } finally {
    mutations.disconnect();
    move?.restore();
  }
});

it('keeps the same slots through maximize and restore and recovers hidden scroll', async () => {
  const move = simulateMoveBefore();
  try {
    const view = mount();
    const body = await screen.findByTestId('a');
    body.scrollTop = 52;
    view.draw({ maximizedPanelId: 'b' });
    expect(body.closest('[hidden]')).toBeTruthy();
    body.scrollTop = 0;
    view.draw({});
    expect(move.moves).toEqual([]);
    expect(screen.getByTestId('a') === body).toBe(true);
    expect(body.scrollTop).toBe(52);
  } finally {
    move.restore();
  }
});

it('parks an owner with no slot and attaches its same content when the slot registers', () => {
  function Draw({ hasSlot }: { hasSlot: boolean }) {
    const parking = useRef<HTMLDivElement>(null);
    const slot = useRef<HTMLDivElement>(null);
    return <>
      <div data-dock-parking ref={parking} />
      {hasSlot && <div data-dock-slot ref={slot} />}
      <RetainedPanels structure={String(hasSlot)} parking={parking} slot={() => slot.current ?? undefined}
        panels={new Map([['parked', { slot: 'test', body: <div data-testid="parked" /> }]])} />
    </>;
  }
  const view = render(<Draw hasSlot={false} />);
  const body = screen.getByTestId('parked');
  expect(parked()).toHaveLength(1);
  expect(parked()[0]).toHaveAttribute('hidden');
  expect((parked()[0] as HTMLElement).inert).toBe(true);
  view.rerender(<Draw hasSlot />);
  expect(body.isConnected && !!body.closest('[data-dock-slot]')).toBe(true);
  expect(parked()).toHaveLength(0);
});

it('keeps uncontrolled text, scroll and recovered focus with no native move', async () => {
  const append = Element.prototype.append;
  vi.spyOn(Element.prototype, 'append').mockImplementation(function (this: Element, ...nodes) {
    append.call(this, ...nodes);
    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || !node.matches('.dv-render-overlay')) continue;
      for (const element of node.querySelectorAll('*')) element.scrollTop = 0;
    }
  });
  const view = mount({ inner: id => <input aria-label={id} /> });
  const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'a' });
  const body = await screen.findByTestId('a');
  input.value = 'dock text';
  input.focus();
  body.scrollTop = 52;
  view.draw({ tree: swapped });
  expect(body.scrollTop).toBe(52);
  expect(input).toHaveValue('dock text');
  expect(input).toHaveFocus();
  expect(parked()).toHaveLength(0);
});

it('removes a closed panel in the same change that moves a survivor', async () => {
  const move = simulateMoveBefore();
  try {
    const view = mount();
    const closed = await screen.findByTestId('b');
    view.draw({ tree: group(['a']) }, ['a']);
    expect(closed.isConnected).toBe(false);
    expect(move.moves.filter(entry => entry.panel === 'a').map(entry => entry.destination)).toEqual(['surface', 'slot']);
    expect(parked()).toHaveLength(0);
  } finally {
    move.restore();
  }
});

it('first places a new panel in its slot in the same change that moves a survivor', async () => {
  const move = simulateMoveBefore();
  const reads: boolean[] = [];
  function Added() {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => { reads.push(!!ref.current?.closest('[data-dock-slot]')); }, []);
    return <div ref={ref} data-testid="c" />;
  }
  const panels = [
    { id: 'a', title: 'A', render: () => <div data-testid="a" /> },
    { id: 'c', title: 'C', render: () => <Added /> },
  ];
  const draw = (added: boolean) => withDock(<DockLayoutBase label="Test dock" onEdit={() => {}} separatorLabel={() => 'Separator'}
    layout={fitFixture(added ? row([50, 50], group(['c']), group(['a'])) : group(['a']))}
    panels={added ? panels : panels.slice(0, 1)} />);
  try {
    const view = render(draw(false));
    const body = await screen.findByTestId('a');
    body.scrollTop = 52;
    view.rerender(draw(true));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(Boolean)).toBe(true);
    expect(screen.getByTestId('a') === body).toBe(true);
    expect(body.scrollTop).toBe(52);
    expect(move.moves.map(entry => [entry.panel, entry.destination])).toEqual([['a', 'surface'], ['a', 'slot']]);
    expect(parked()).toHaveLength(0);
  } finally {
    move.restore();
  }
});

it('keeps offsets from the last visible slot through two hidden moves', async () => {
  const move = simulateMoveBefore();
  try {
    const view = mount();
    const body = await screen.findByTestId('a');
    body.scrollTop = 52;
    body.scrollLeft = 27;
    view.draw({ tree: wide, maximizedPanelId: 'b' });
    expect(panel('a')).toHaveAttribute('inert');
    view.draw({ tree: swapped, maximizedPanelId: 'b' });
    view.draw({ tree: split, maximizedPanelId: 'b' });
    view.draw({ tree: split });
    expect([body.scrollTop, body.scrollLeft]).toEqual([52, 27]);
    expect(parked()).toHaveLength(0);
  } finally {
    move.restore();
  }
});

it('restores scroll before the body layout effect, including when the body chooses another offset', async () => {
  const move = simulateMoveBefore();
  const reads: number[] = [];
  function ReadScroll() {
    const revise = useContext(BodyRevision);
    useLayoutEffect(() => {
      if (!revise) return;
      const body = screen.getByTestId('a');
      reads.push(body.scrollTop);
      body.scrollTop = 12;
    }, [revise]);
    return null;
  }
  try {
    const view = mount({ inner: id => id === 'a' && <ReadScroll /> });
    const body = await screen.findByTestId('a');
    body.scrollTop = 52;
    view.draw({ tree: swapped, revise: true });
    expect(reads).toEqual([52]);
    expect(body.scrollTop).toBe(12);
    view.draw({ tree: wide });
    expect(body.scrollTop).toBe(12);
  } finally {
    move.restore();
  }
});

it('does not move a nested dock’s content to its containing dock’s surface', async () => {
  const move = simulateMoveBefore();
  try {
    const view = mount({ inner: id => id === 'a' && <DockLayoutBase
      label="Nested dock" layout={fitFixture(group(['inner']))} onEdit={() => {}} separatorLabel={() => 'Separator'}
      panels={[{ id: 'inner', title: 'Inner', render: () => <div data-testid="inner" /> }]} /> });
    const inner = await screen.findByTestId('inner');
    inner.scrollTop = 46;
    view.draw({ tree: swapped });
    expect(move.moves.map(entry => entry.panel)).toEqual(['a', 'b', 'a', 'b']);
    expect(inner.closest('[data-dock-layout]') === screen.getByRole('region', { name: 'Nested dock' })).toBe(true);
    expect(inner.scrollTop).toBe(46);
    expect(parked()).toHaveLength(0);
  } finally {
    move.restore();
  }
});

it.each([
  { name: 'outer restore and inner move', hide: true, innerMoves: true },
  { name: 'outer and inner moves', hide: false, innerMoves: true },
  { name: 'outer move only', hide: false, innerMoves: false },
  { name: 'outer restore only', hide: true, innerMoves: false },
  { name: 'outer restore and inner close', hide: true, innerMoves: true, close: true },
])('preserves the nested offset through $name', async ({ hide, innerMoves, close }) => {
  const move = simulateMoveBefore();
  const reads: number[] = [];
  const restoreWrites: number[] = [];
  const nestedWide = row([50, 50], group(['inner']), group(['other']));
  const other = { id: 'other', title: 'Other', render: () => <div /> };
  function ReadScroll() {
    const revise = useContext(BodyRevision);
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      if (revise && ref.current) {
        reads.push(ref.current.scrollTop);
        ref.current.scrollTop = 12;
      }
    }, [revise]);
    return <div ref={ref} data-testid="inner" />;
  }
  const tested = { id: 'inner', title: 'Inner', render: () => <ReadScroll /> };
  function Nested() {
    const revise = useContext(BodyRevision);
    const closing = revise && close;
    const moving = revise && innerMoves;
    return <DockLayoutBase label="Nested dock" onEdit={() => {}} separatorLabel={() => 'Separator'}
      layout={fitFixture(closing ? group(['other']) : moving ? row([50, 50], group(['other']), group(['inner'])) : nestedWide)}
      panels={closing ? [other] : [tested, other]} />;
  }
  try {
    const view = mount({ inner: id => id === 'a' && <Nested /> });
    const body = await screen.findByTestId('inner');
    let top = 52;
    Object.defineProperty(body, 'scrollTop', {
      get: () => top,
      set(value: number) {
        if (value === 52) {
          restoreWrites.push(value);
          if (body.closest('[data-dock-parking], [hidden]')) return;
        }
        top = value;
      },
    });
    if (hide) {
      view.draw({ maximizedPanelId: 'b' });
      top = 0;
    }
    view.draw({ tree: hide ? wide : swapped, revise: true });
    expect(reads).toEqual(close ? [] : [52]);
    expect(restoreWrites).toEqual(close ? [] : [52]);
    expect(body.isConnected).toBe(!close);
    if (!close) expect(body.scrollTop).toBe(12);
    expect(parked()).toHaveLength(0);
  } finally {
    move.restore();
  }
});

class CatchGroup extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p>Dock unavailable</p> : this.props.children; }
}

it('clears parked content on a group layout-effect failure during the move', async () => {
  const move = simulateMoveBefore();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Wrap the live surface in a boundary that recovers from the same commit.
  const tree = (changed: boolean) => withDock(<CatchGroup><DockLayoutBase
    label="Test dock" layout={fitFixture(changed ? swapped : wide)} onEdit={() => {}} separatorLabel={() => 'Separator'}
    panels={['a', 'b'].map(id => ({ id, title: id, render: () => <div data-testid={id} /> }))}
    renderGroupActions={changed ? () => <FailInLayout /> : undefined} /></CatchGroup>);
  function FailInLayout() {
    useLayoutEffect(() => { throw new Error('Group failed'); }, []);
    return null;
  }
  try {
    const view = render(tree(false));
    const body = await screen.findByTestId('a');
    const surface = body.closest('[data-panel-workspace-renderer]')!;
    view.rerender(tree(true));
    expect(screen.getByText('Dock unavailable')).toBeInTheDocument();
    expect(move.moves.some(entry => entry.destination === 'surface')).toBe(true);
    expect(surface.querySelectorAll('.dv-render-overlay')).toHaveLength(0);
    expect(body.isConnected).toBe(false);
  } finally {
    move.restore();
  }
});

it('skips parking on a weight-only resize and a repeated layout', async () => {
  const move = simulateMoveBefore();
  try {
    const view = mount();
    await screen.findByTestId('a');
    view.draw({ tree: row([40, 60], group(['a']), group(['b'])) });
    expect(move.moves).toEqual([]);
  } finally {
    move.restore();
  }
});
