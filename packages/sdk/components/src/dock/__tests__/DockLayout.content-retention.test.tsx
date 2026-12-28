import { Component, createContext, memo, StrictMode, useContext, useImperativeHandle, useInsertionEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { RetainedPanels } from '../RetainedPanel';
import type { DockFloating } from '../dockTypes';
import { column, fitFixture, group, installResizeObserver, row, stackFixture } from './harness';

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

let sizes: ReturnType<typeof installResizeObserver>;
beforeAll(() => { sizes = installResizeObserver(); });
afterAll(() => sizes.restore());
beforeEach(() => {
  const rects = Element.prototype.getClientRects;
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    if (this.isConnected && this.matches('[data-test-fixed-box]:not([hidden=""])') &&
        !this.parentElement?.closest('[hidden], .test-no-layout')) {
      return [new DOMRect(0, 0, 180, 100)] as unknown as DOMRectList;
    }
    // jsdom has no layout. An inactive tab still has a box, unlike a group hidden by maximize.
    if (this.closest('.dv-render-overlay') && this.isConnected && !this.closest('[hidden], .test-no-layout')) {
      return [new DOMRect()] as unknown as DOMRectList;
    }
    return rects.call(this);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type Move = { panel: string | undefined; destination: 'surface' | 'slot'; connected: boolean };

/** Models the move contract at the DOM boundary. jsdom inserts synchronously but has no
 * state-preserving insertion, layout, focus preservation, frames or animations to model. */
function simulateMoveBefore(onMove?: (destination: Move['destination']) => void, scrollBoxes = '*') {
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
      for (const element of node.querySelectorAll(scrollBoxes)) {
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

function reportBoxLayout() {
  sizes.touch(target => target.isConnected && target.hasAttribute('data-test-scroll'), 180);
}

it.each(['body', 'shell screen', 'board', 'plain CSS', 'until-found', 'padded 0x0 box'] as const)('ends the dock hold before a reveal by %s', async revealer => {
  const move = simulateMoveBefore();
  function Body() {
    const hidden = useContext(BodyRevision);
    const style = revealer === 'padded 0x0 box' ? { width: 0, height: 0, padding: 24, overflow: 'auto' }
      : revealer === 'until-found' ? { width: 180, height: 100 } : undefined;
    return <div hidden={hidden} style={style} data-testid="scroll-box" data-test-scroll=""
      data-test-fixed-box={revealer === 'until-found' ? '' : undefined} />;
  }
  const panels = ['a', 'b'].map(id => ({
    id, title: id, render: () => id === 'a' ? <Body /> : <div />,
  }));
  const Dock = memo(function Dock({ tree, maximized }: { tree: typeof wide; maximized: boolean }) {
    return <DockLayoutBase panels={panels} layout={fitFixture(tree)} maximizedPanelId={maximized ? 'b' : null}
      onEdit={() => {}} label="Test dock" separatorLabel={() => 'Separator'} />;
  });
  const draw = (tree = wide, maximized = false, hidden = false) => withDock(
    <main hidden={revealer === 'shell screen' && hidden} data-testid="screen">
      <section hidden={revealer === 'board' && hidden}>
        <BodyRevision.Provider value={['body', 'until-found', 'padded 0x0 box'].includes(revealer) && hidden}>
          <Dock tree={tree} maximized={maximized} />
        </BodyRevision.Provider>
      </section>
    </main>,
  );
  try {
    const view = render(draw());
    const box = await screen.findByTestId('scroll-box');
    const screenElement = screen.getByTestId('screen');
    const read = () => [box.scrollTop, box.scrollLeft];
    [box.scrollTop, box.scrollLeft] = [81, -19];
    view.rerender(draw(wide, true));
    if (revealer === 'plain CSS') screenElement.classList.add('test-no-layout');
    else view.rerender(draw(wide, true, true));
    if (revealer === 'until-found') box.setAttribute('hidden', 'until-found');
    view.rerender(draw(swapped, false, true));
    expect(read()).toEqual([0, 0]);
    if (revealer === 'plain CSS') screenElement.classList.remove('test-no-layout');
    else view.rerender(draw(swapped));
    // A fixed box hidden until found keeps the same size through the reveal.
    if (revealer !== 'until-found') reportBoxLayout();
    const revealed = read();
    [box.scrollTop, box.scrollLeft] = [36, -11];
    expect(read()).toEqual([36, -11]);
    [box.scrollTop, box.scrollLeft] = [0, 0];
    view.rerender(draw(wide));
    expect(read()).toEqual([0, 0]);
    expect(revealed).toEqual([0, 0]);
    [box.scrollTop, box.scrollLeft] = [36, -11];
    view.rerender(draw(swapped));
    expect(read()).toEqual([36, -11]);
    box.scrollTop = 0;
    view.rerender(draw(wide));
    expect(read()).toEqual([0, -11]);
    box.scrollLeft = 0;
    view.rerender(draw(swapped));
    expect(read()).toEqual([0, 0]);
  } finally {
    move.restore();
  }
});

it('keeps an external scroll during an unrelated dock commit without scanning', () => {
  function Draw({ moved, revision }: { moved: boolean; revision: number }) {
    const parking = useRef<HTMLDivElement>(null);
    const slot = useRef<HTMLDivElement>(null);
    return <div className={moved ? 'test-no-layout' : undefined} data-testid="wrapper">
      <div ref={parking} data-dock-parking />
      <div key={String(moved)} ref={slot} data-dock-slot />
      <RetainedPanels parking={parking} slot={() => slot.current ?? undefined}
        panels={new Map([['box', { slot: String(moved), body: <div data-testid="box" data-test-scroll="" data-revision={revision} /> }]])} />
    </div>;
  }
  const move = simulateMoveBefore();
  try {
    const view = render(<Draw moved={false} revision={0} />);
    const box = screen.getByTestId('box');
    box.scrollTop = 81;
    view.rerender(<Draw moved revision={0} />);
    screen.getByTestId('wrapper').classList.remove('test-no-layout');
    box.scrollTop = 36;
    const overlay = box.closest('.dv-render-overlay')!;
    const scan = vi.spyOn(overlay, 'querySelectorAll');
    view.rerender(<Draw moved revision={1} />);
    expect(box.scrollTop).toBe(36);
    expect(scan).not.toHaveBeenCalled();
  } finally {
    move.restore();
  }
});

it('reads both scroll box rects before starting the restore writes', async () => {
  const trace: string[] = [];
  const move = simulateMoveBefore(destination => trace.push(destination));
  try {
    const view = mount();
    for (const id of ['a', 'b']) {
      const box = await screen.findByTestId(id);
      Object.defineProperty(box, 'getClientRects', { value: () => {
        trace.push('rect');
        return Element.prototype.getClientRects.call(box);
      } });
      let top = 52;
      Object.defineProperty(box, 'scrollTop', {
        get: () => top,
        set(value: number) { if (value) trace.push('write'); top = value; },
      });
    }
    view.draw({ tree: swapped });
    expect(trace.slice(trace.lastIndexOf('slot') + 1)).toEqual(['rect', 'rect', 'write', 'write']);
  } finally {
    move.restore();
  }
});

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
      <RetainedPanels parking={parking} slot={() => slot.current ?? undefined}
        panels={new Map([['parked', { slot: String(hasSlot), body: <div data-testid="parked" /> }]])} />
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

type NestedDraw = { outerHidden?: boolean; innerHidden?: boolean; selected?: boolean; closed?: boolean };

async function mountNested(depth: number) {
  const innerPanels = ['box', 'peer'].map(id => ({ id, title: id, render: () => <div data-testid={id} /> }));
  function dock(ids: string[], active: string, sibling: string) {
    return fitFixture(row([50, 50], group(ids, active), group([sibling])));
  }
  const Nested = memo(function Nested({ innerHidden, closed }: NestedDraw) {
    const inner = <DockLayoutBase label="Inner dock" onEdit={() => {}} separatorLabel={() => 'Separator'}
      layout={closed ? fitFixture(group(['peer'])) : dock(['box'], 'box', 'peer')}
      maximizedPanelId={innerHidden ? 'peer' : null} panels={closed ? innerPanels.slice(1) : innerPanels} />;
    return depth === 2 ? inner : <DockLayoutBase label="Middle dock" onEdit={() => {}} separatorLabel={() => 'Separator'}
      layout={fitFixture(group(['host']))} panels={[{ id: 'host', title: 'host', render: () => inner }]} />;
  });
  const draw = ({ outerHidden, innerHidden, selected, closed }: NestedDraw) => withDock(
    <DockLayoutBase label="Outer dock" onEdit={() => {}} separatorLabel={() => 'Separator'}
      layout={dock(['host', 'tab'], selected ? 'host' : 'tab', 'cover')}
      maximizedPanelId={outerHidden ? 'cover' : null}
      panels={['host', 'tab', 'cover'].map(id => ({
        id, title: id, render: () => id === 'host' && <Nested innerHidden={innerHidden} closed={closed} />,
      }))} />,
  );
  const view = render(draw({}));
  return { draw: (state: NestedDraw) => view.rerender(draw(state)), body: await screen.findByTestId('box') };
}

it.each([2, 3])('restores an inactive tab once when a %i-level dock regains layout', async depth => {
  const { draw, body } = await mountNested(depth);
  const writes: number[] = [];
  let top = 52;
  Object.defineProperty(body, 'scrollTop', {
    get: () => top,
    set(value: number) {
      writes.push(value);
      if (!body.closest('[data-dock-parking], [hidden]')) top = value;
    },
  });
  draw({ innerHidden: true });
  top = 0;
  draw({ innerHidden: true, outerHidden: true });
  draw({ outerHidden: true });
  draw({});
  const restored = body.scrollTop;
  body.scrollTop = 12;
  draw({ selected: true });
  expect({ restored, writes, selected: body.scrollTop }).toEqual({ restored: 52, writes: [52, 12], selected: 12 });
});

it('drops strong references to a closed inner box with its outer dock still maximized', async () => {
  const { draw, body } = await mountNested(2);
  body.scrollTop = 52;
  // A detached box still retained by a Map has no observable DOM effect. Record
  // strong Map keys at insertion to check retention without reading dock state.
  const strongOwners = new Set<Map<unknown, unknown>>();
  const set = Map.prototype.set;
  const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, key, value) {
    if (key === body) strongOwners.add(this);
    return set.call(this, key, value);
  });
  try {
    draw({ outerHidden: true });
    draw({ outerHidden: true, closed: true });
    expect(body.isConnected).toBe(false);
    expect(screen.getByTestId('peer').closest('[hidden]') !== null).toBe(true);
    expect([...strongOwners].some(owner => owner.has(body))).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

type Action = 'maximize' | 'restore' | 'move' | 'switch tab' | 'close' | 'hide body' | 'reveal body';
type Stage = { hidden: boolean; moved: boolean; selected: boolean; closed: boolean; bodyHidden: boolean };
const initialStage: Stage = { hidden: false, moved: false, selected: false, closed: false, bodyHidden: false };
const orders: readonly (readonly Action[])[] = [
  ['maximize', 'restore', 'move', 'switch tab', 'close'],
  ['maximize', 'restore', 'move', 'close', 'switch tab'],
  ['maximize', 'restore', 'switch tab', 'close', 'move'],
];

function advance(stage: Stage, action: Action): Stage {
  switch (action) {
    case 'maximize': return { ...stage, hidden: true };
    case 'restore': return stage.hidden ? { ...stage, hidden: false } : stage;
    case 'move': return { ...stage, moved: !stage.moved };
    case 'switch tab': return { ...stage, selected: true };
    case 'close': return { ...stage, closed: true };
    case 'hide body': return { ...stage, bodyHidden: true };
    case 'reveal body': return { ...stage, bodyHidden: false };
  }
}

function scrollProbe(id: number) {
  let top = 0;
  let node: HTMLDivElement | null = null;
  const hasLayout = () => node?.isConnected === true && !node.closest('[hidden], [data-dock-parking], .test-no-layout');
  const probe = {
    ref(element: HTMLDivElement | null) {
      node = element;
      if (element) Object.defineProperty(element, 'scrollTop', {
        get: () => hasLayout() ? top : 0,
        set(value: number) {
          if (value && !hasLayout()) probe.blockedWrite = true;
          else top = value;
        },
      });
    },
    connected: () => node?.isConnected === true,
    read: () => node?.scrollTop,
    reset: () => { top = 0; },
    blockedWrite: false,
    bodyOffset: (revision: number) => 12 + id + revision,
    write(offset: number) { if (node) node.scrollTop = offset; },
  };
  return probe;
}

type ModelControl = RefObject<((action: Action) => void) | null>;

function modelStage(): { stage: Stage; control: ModelControl } {
  return { stage: initialStage, control: { current: null } };
}

// Use the same slot and parking boundaries as DockEngine without measuring split geometry
// on every order. The real engine is exercised by the regression cases above.
function ModelDock({ control, main, peer }: { control: ModelControl; main: ReactNode; peer: ReactNode }) {
  const [stage, setStage] = useState(initialStage);
  useImperativeHandle(control, () => action => setStage(previous => advance(previous, action)), []);
  const parking = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const place = String(stage.moved);
  const panels = new Map([['main', {
    slot: place, groupHidden: stage.hidden, body: <div hidden={stage.bodyHidden} data-dock-visible={stage.selected}>{main}</div>,
  }]]);
  if (!stage.closed) panels.set('peer', {
    slot: place, groupHidden: stage.hidden, body: <div hidden={stage.bodyHidden} data-dock-visible={!stage.selected}>{peer}</div>,
  });
  return <>
    <div ref={parking} data-dock-parking />
    <div key={place} data-dock-group="" hidden={stage.hidden}><div ref={slot} data-dock-slot /></div>
    <RetainedPanels parking={parking}
      slot={() => slot.current ?? undefined} panels={panels} />
  </>;
}

it.each([
  { depth: 2, batch: true }, { depth: 2, batch: false },
  { depth: 3, batch: true }, { depth: 3, batch: false },
])('matches the offset model at $depth levels (shared commit: $batch)', ({ depth, batch }) => {
  const move = simulateMoveBefore(undefined, '[data-test-scroll]');
  const view = render(null);
  try {
    for (const [index, order] of ([...orders, 'body', 'ancestor', 'inner move while outer hidden'] as const).entries()) {
      const main = scrollProbe(0);
      const peer = scrollProbe(1);
      const boxes = [main, peer].map(probe => ({ probe, offset: probe.bodyOffset(0) }));
      const outer = modelStage();
      const inner = modelStage();
      const docks = depth === 2 ? [outer, inner] : [outer, modelStage(), inner];
      let revision = 0;
      view.rerender(<div key={index} data-testid="model-ancestor">{docks.reduceRight<ReactNode>((child, dock) =>
        <ModelDock control={dock.control} main={child ?? <div ref={main.ref} data-test-scroll="" />}
          peer={dock === inner ? <div ref={peer.ref} data-test-scroll="" /> : null} />, null)}</div>);
      const ancestor = screen.getByTestId('model-ancestor');
      for (const { probe, offset } of boxes) probe.write(offset);
      const observed: unknown[] = [];
      const predicted: unknown[] = [];
      type Transition = readonly [ReturnType<typeof modelStage>, Action];
      const commit = (transitions: readonly Transition[], outside?: 'hide ancestor' | 'reveal ancestor') => {
        if (outside) ancestor.classList.toggle('test-no-layout', outside === 'hide ancestor');
        act(() => {
          for (const [dock, action] of transitions) {
            dock.stage = advance(dock.stage, action);
            dock.control.current?.(action);
          }
        });
        revision++;
        const dockHidden = docks.some(({ stage }) => stage.hidden);
        const outsideHidden = ancestor.classList.contains('test-no-layout') || docks.some(({ stage }) => stage.bodyHidden);
        const hidden = dockHidden || outsideHidden;
        predicted.push(boxes.map(box => {
          const connected = box.probe === main || !inner.stage.closed;
          const laidOut = connected && !hidden;
          if (outsideHidden && !dockHidden) box.offset = 0;
          const before = laidOut ? box.offset : connected ? 0 : undefined;
          if (laidOut) box.offset = box.probe.bodyOffset(revision);
          return [connected, before, laidOut ? box.offset : before, false];
        }));
        observed.push(boxes.map(({ probe, offset }) => {
          const before = probe.read();
          if (!hidden && (probe === main || !inner.stage.closed)) probe.write(offset);
          else probe.reset();
          return [probe.connected(), before, probe.read(), probe.blockedWrite];
        }));
      };
      const moveBoth = (transitions: readonly Transition[]) => {
        if (batch) commit(transitions);
        else for (const transition of index % 2 ? [...transitions].reverse() : transitions) commit([transition]);
      };
      if (order === 'body') {
        commit([[inner, 'move'], [inner, 'hide body']]);
        commit([[inner, 'reveal body']]);
        commit([[outer, 'move']]);
      } else if (order === 'ancestor') {
        commit([[outer, 'maximize']]);
        commit([], 'hide ancestor');
        moveBoth([[outer, 'restore'], [inner, 'move']]);
        commit([], 'reveal ancestor');
        commit([[outer, 'move']]);
      } else if (order === 'inner move while outer hidden') {
        commit([[outer, 'maximize']]);
        commit([[inner, 'move']]);
        commit([], 'hide ancestor');
        commit([], 'reveal ancestor');
        commit([[outer, 'restore']]);
        commit([[outer, 'maximize']]);
        commit([[inner, 'move']]);
        commit([], 'hide ancestor');
        commit([[outer, 'restore']]);
        commit([], 'reveal ancestor');
        commit([[outer, 'move']]);
      } else {
        for (const [step, outerAction] of order.entries()) {
          moveBoth([[outer, outerAction], [inner, order[order.length - 1 - step]!]]);
        }
      }
      expect(observed, `order ${String(order)}`).toEqual(predicted);
      move.moves.length = 0;
    }
  } finally {
    move.restore();
  }
}, 10_000);

function dockWithReusedBoxes(boxes: readonly HTMLElement[], tree = wide, maximizedPanelId: string | null = null) {
  return withDock(<DockLayoutBase label="Test dock" layout={fitFixture(tree)} onEdit={() => {}} separatorLabel={() => 'Separator'}
    maximizedPanelId={maximizedPanelId} panels={boxes.map((box, index) => ({
      id: index === 0 ? 'a' : 'b', title: index === 0 ? 'a' : 'b',
      render: () => <div ref={host => { host?.append(box); }} />,
    }))} />);
}

it.each(['placement', 'scroll write'] as const)('ends holds when %s throws halfway through the pass', async failure => {
  const boxes = [document.createElement('div'), document.createElement('div')];
  let fail = false;
  let placed = 0;
  const move = simulateMoveBefore(destination => {
    if (fail && destination === 'slot' && ++placed === 1 && failure === 'placement') throw new Error('Placement failed');
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});

  function RecoverBoxes({ children }: { children: ReactNode }) {
    useInsertionEffect(() => () => {
      // Rescue the same DOM boxes before the failed dock's portal cleanup can end their holds.
      for (const box of boxes) box.remove();
    }, []);
    return children;
  }

  const tree = (layout: typeof wide) => <CatchGroup><RecoverBoxes>{dockWithReusedBoxes(boxes, layout)}</RecoverBoxes></CatchGroup>;
  try {
    const view = render(tree(wide));
    await waitFor(() => expect(boxes.map(box => box.isConnected)).toEqual([true, true]));
    boxes[0]!.scrollTop = 81;
    boxes[1]!.scrollTop = 92;
    if (failure === 'scroll write') {
      boxes[0]!.scrollTo = () => { throw new Error('Scroll write failed'); };
    }
    fail = true;
    view.rerender(tree(swapped));
    expect(screen.getByText('Dock unavailable')).toBeInTheDocument();
    expect(placed).toBe(failure === 'placement' ? 1 : 2);
    fail = false;
    boxes[0]!.scrollTo = vi.fn();
    view.rerender(dockWithReusedBoxes(boxes));
    await waitFor(() => expect(boxes.map(box => box.isConnected)).toEqual([true, true]));
    expect(boxes.map(box => box.scrollTop)).toEqual([0, 0]);
    view.rerender(dockWithReusedBoxes(boxes, swapped));
    expect(boxes.map(box => box.scrollTop)).toEqual([0, 0]);
    expect(boxes[0]!.scrollTo).not.toHaveBeenCalled();
  } finally {
    move.restore();
  }
});

it('ends a hidden hold when the dock unmounts and the same box is reused', async () => {
  const boxes = [document.createElement('div'), document.createElement('div')];
  const box = boxes[0]!;
  const move = simulateMoveBefore();
  try {
    const view = render(dockWithReusedBoxes(boxes));
    await waitFor(() => expect(box.isConnected).toBe(true));
    box.scrollTop = 81;
    view.rerender(dockWithReusedBoxes(boxes, wide, 'b'));
    expect(box.closest('[data-dock-group][hidden]') !== null).toBe(true);
    box.scrollTop = 0;
    view.rerender(null);
    expect(box.isConnected).toBe(false);
    view.rerender(dockWithReusedBoxes(boxes));
    await waitFor(() => expect(box.isConnected).toBe(true));
    view.rerender(dockWithReusedBoxes(boxes, swapped));
    expect(box.scrollTop).toBe(0);
  } finally {
    move.restore();
  }
});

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

it.each(['add', 'close', 'move'] as const)('leaves focus in place when another group changes (%s)', async edit => {
  const initial = edit === 'add' ? wide : row([33, 33, 34], group(['a']), group(['b']), group(['c']));
  const next = edit === 'close' ? wide : row([33, 33, 34], group(['a']),
    group([edit === 'move' ? 'c' : 'b']), group([edit === 'move' ? 'b' : 'c']));
  const view = mount({ tree: initial, ids: ['a', 'b', 'c'], inner: id => <input aria-label={id} /> });
  const input = await screen.findByRole('textbox', { name: 'a' });
  expect('moveBefore' in input).toBe(false);
  const overlay = input.closest('.dv-render-overlay')!;
  const groupNode = input.closest('[data-dock-group]')!;
  const focus = vi.fn();
  const blur = vi.fn();
  input.addEventListener('focus', focus);
  input.addEventListener('blur', blur);
  act(() => input.focus());
  const changes = new MutationObserver(() => {});
  changes.observe(view.container, { childList: true, subtree: true });
  try {
    view.draw({ tree: next }, edit === 'close' ? ['a', 'b'] : ['a', 'b', 'c']);
    const removals = changes.takeRecords().flatMap(record => [...record.removedNodes]);
    expect({
      moves: removals.filter(node => node === overlay || node === groupNode || node.contains(groupNode)).length,
      focused: document.activeElement === input,
      focus: focus.mock.calls.length,
      blur: blur.mock.calls.length,
    }).toEqual({ moves: 0, focused: true, focus: 1, blur: 0 });
  } finally {
    changes.disconnect();
  }
});

it('parks only the floating group React moves when a peek becomes floating', async () => {
  const move = simulateMoveBefore();
  const float = (ids: string[], peekId?: string): DockFloating => ({
    ...floated, panels: ids.map(panelId => ({ ...floated.panels[0]!, panelId })), peekId,
  });
  const tree = group(['d']);
  const view = mount({ tree, ids: ['a', 'b', 'c', 'd'], floating: float(['b', 'c', 'a'], 'a') });
  try {
    const body = await screen.findByTestId('c');
    const frame = body.closest('[data-dock-floating]')!;
    const floats = frame.parentElement!;
    const append = floats.appendChild;
    const containedBody: boolean[] = [];
    vi.spyOn(floats, 'appendChild').mockImplementation(node => {
      if (node === frame) containedBody.push(node.contains(body));
      return append.call(floats, node) as typeof node;
    });
    body.scrollTop = 52;
    view.draw({ tree, floating: float(['b', 'a', 'c']) });
    expect(containedBody).toEqual([false]);
    expect(move.moves.map(({ panel, destination }) => [panel, destination])).toEqual([['c', 'surface'], ['c', 'slot']]);
    expect(body.closest('[data-dock-floating]') === frame).toBe(true);
    expect(body.scrollTop).toBe(52);

    move.moves.length = 0;
    view.draw({ tree, floating: float(['b', 'c']) }, ['b', 'c', 'd']);
    expect(move.moves).toEqual([]);
  } finally {
    move.restore();
  }
});

it('keeps the first row through row-count and scrolling changes but moves it between fit and rows', () => {
  const move = simulateMoveBefore();
  const panels = ['a', 'b', 'c'].map(id => ({ id, title: id, render: () => <div data-testid={id} /> }));
  const draw = (layout: ReturnType<typeof fitFixture> | ReturnType<typeof stackFixture>) => withDock(
    <DockLayoutBase panels={panels} layout={layout} rows={layout.mode === 'stack'
      ? { heights: layout.rows.map(() => 200), minimums: layout.rows.map(() => 100), maximum: 600 } : undefined}
      minPanelSize={{ width: 300, height: 100 }} onEdit={() => {}} label="Test dock" separatorLabel={() => 'Separator'} />,
  );
  try {
    const view = render(draw(stackFixture(wide)));
    const body = screen.getByTestId('a');
    const firstRow = body.closest('[data-dock-split]')!;
    expect(firstRow).toHaveAttribute('data-dock-split', 'row/0');
    sizes.resize(500);
    expect(firstRow).toHaveAttribute('data-dock-scrolls');
    view.rerender(draw(stackFixture(column([50, 50], wide, group(['c'])))));
    expect(firstRow).toHaveAttribute('data-dock-scrolls');
    expect(body.closest('[data-dock-split]') === firstRow).toBe(true);
    expect(move.moves).toEqual([]);

    view.rerender(draw(fitFixture(wide)));
    expect(move.moves.filter(entry => entry.panel === 'a').map(entry => entry.destination)).toEqual(['surface', 'slot']);
    expect(body.closest('[data-dock-split]')).toHaveAttribute('data-dock-split', 'root');
    expect(screen.getByTestId('a') === body).toBe(true);
  } finally {
    sizes.resize(900);
    move.restore();
  }
});

it('does not scan a clean panel when only its active tab changes', async () => {
  const view = mount({ tree: stacked });
  const body = await screen.findByTestId('a');
  const overlay = body.closest('.dv-render-overlay')!;
  const scan = vi.spyOn(overlay, 'querySelectorAll');
  view.draw({ tree: group(['b', 'a'], 'b') });
  expect(scan).not.toHaveBeenCalled();
});

it('takes a shown box at the top for its place, though its group was shown by hand', async () => {
  const move = simulateMoveBefore();
  try {
    const view = mount();
    const box = await screen.findByTestId('a');
    box.scrollTop = 81;
    view.draw({ maximizedPanelId: 'b' });
    box.scrollTop = 0;
    box.closest<HTMLElement>('[data-dock-group][hidden]')!.hidden = false;
    view.draw({ tree: swapped });
    expect(box.scrollTop).toBe(0);
  } finally {
    move.restore();
  }
});

it('takes a shown box at the top for its place, though another dock held an offset of it', () => {
  const move = simulateMoveBefore();
  const box = document.createElement('div');
  function One({ name, tree, maximized }: { name: string; tree: typeof wide; maximized?: boolean }) {
    const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div data-testid={`${name}-${id}`} /> }));
    return <DockLayoutBase panels={panels} layout={fitFixture(tree)} maximizedPanelId={maximized ? 'b' : null}
      onEdit={() => {}} label={name} separatorLabel={() => 'Separator'} />;
  }
  try {
    const view = render(withDock(<><One key="1" name="one" tree={wide} /><One key="2" name="two" tree={wide} /></>));
    screen.getByTestId('one-a').append(box);
    box.scrollTop = 81;
    view.rerender(withDock(<><One key="1" name="one" tree={wide} maximized /><One key="2" name="two" tree={wide} /></>));
    screen.getByTestId('two-a').append(box);
    box.scrollTop = 0;
    view.rerender(withDock(<><One key="2" name="two" tree={swapped} /></>));
    expect(box.isConnected).toBe(true);
    expect(box.scrollTop).toBe(0);
  } finally {
    move.restore();
  }
});
