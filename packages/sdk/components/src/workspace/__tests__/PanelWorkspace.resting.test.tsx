import { StrictMode, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createPortal } from 'react-dom';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useAnalysisSelectionInputs, useAnalysisSelectionOutput, usePlatform, usePlatformQuery } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextAnalysisBridge, usePublishNextAnalysis } from '../../chart/NextAnalysisBridge';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { AnalysisSelectionChipZone, useRestingValue } from '../../index';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

/** The scroll container shows 100 to 900 of the viewport, and the sticky head covers the first 100px of it: 700px are visible, so panels rest 175px away. */
const PORT = { top: 100, height: 800 };
const QUARTER = 175;
/** What the browser would lay out, in viewport px, by panel ID. */
let place: Record<string, { top: number; left?: number }> = {};
let cover = 100;
const HEIGHT = 300;
const rect = HTMLElement.prototype.getBoundingClientRect;

/** Answers like the browser, once a frame and only on a crossing. The row that scrolls sideways clips without a margin. */
class ScreenObserver {
  static all = new Set<ScreenObserver>();
  private seen = new Map<Element, boolean | null>();
  constructor(readonly callback: (entries: IntersectionObserverEntry[]) => void, private options: IntersectionObserverInit) { ScreenObserver.all.add(this); }
  observe(target: Element) { this.seen.set(target, null); }
  disconnect() { this.seen.clear(); ScreenObserver.all.delete(this); }
  static frame() {
    for (const each of [...ScreenObserver.all]) for (const [target, before] of [...each.seen]) {
      const [top = 0, , bottom = 0] = (each.options.rootMargin ?? '').split(' ').map(margin => Number.parseFloat(margin));
      const root = (each.options.root as HTMLElement).getBoundingClientRect();
      const own = target.getBoundingClientRect();
      const isIntersecting = own.bottom >= root.top - top && own.top <= root.bottom + bottom && own.right >= root.left && own.left <= root.right;
      if (isIntersecting === before) continue;
      each.seen.set(target, isIntersecting);
      each.callback([{ isIntersecting, target } as IntersectionObserverEntry]);
    }
  }
}
const frame = () => act(async () => { ScreenObserver.frame(); });
const move = async (id: string, top: number, left = 0) => { place[id] = { top, left }; await frame(); };

beforeEach(() => {
  localStorage.clear();
  place = { a: { top: 200 }, b: { top: 520 }, c: { top: 3000 } };
  cover = 100;
  computed = {};
  drawn = {};
  plain = 0;
  vi.stubGlobal('IntersectionObserver', ScreenObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const is = (selector: string): boolean => this.matches(selector);
    if (is('main')) return new DOMRect(0, PORT.top, 1200, PORT.height);
    if (is('[data-page-sticky-header]')) return new DOMRect(0, PORT.top, 1200, cover);
    const id = this.dataset.dockPanel;
    const at = id === undefined ? undefined : place[id];
    return at ? new DOMRect(at.left ?? 0, at.top, 1200, HEIGHT) : rect.call(this);
  });
});
afterEach(() => { cleanup(); ScreenObserver.all.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

let computed: Record<string, number[]> = {};
let drawn: Record<string, number> = {};
let plain = 0;
let setInput: (next: number) => void;
/** Reads the input from outside the workspace, as a menu does from its page state, and records each input it computed with. */
const listeners = new Set<(next: number) => void>();
let latest = 0;
function useInput() {
  const [input, set] = useState(() => latest);
  useLayoutEffect(() => { listeners.add(set); return () => { listeners.delete(set); }; }, []);
  return input;
}
beforeEach(() => { listeners.clear(); latest = 0; setInput = next => { latest = next; act(() => { listeners.forEach(listener => { listener(next); }); }); }; });
function Reader({ id, children }: { id: string; children?: ReactNode }) {
  const value = useRestingValue(useInput());
  drawn[id] = (drawn[id] ?? 0) + 1;
  const result = useMemo(() => { (computed[id] ??= []).push(value); return value; }, [id, value]);
  return <div data-testid={id}>{result}<input aria-label={`input ${id}`} />{children}</div>;
}
function Plain() { plain += 1; return <p>plain</p>; }

const text = (id: string) => ({ ko: id, en: id });
const group = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const rows = (...children: PanelWorkspaceLayout[]): PanelWorkspaceLayout => ({ type: 'branch', dir: 'column', sizes: children.map(() => 100 / children.length), children });
const workspaceOf = (key: string, layout: PanelWorkspaceLayout, bodies: Record<string, () => ReactNode>): PanelWorkspaceProps => ({
  panels: Object.entries(bodies).map(([id, body], index) => ({ id, title: text(id), primary: index === 0, render: body })),
  presets: [{ id: 'base', label: text('base'), layout }], initialPreset: 'base', initialMode: 'stack', persistKey: key, label: text(key),
});
const STACK = workspaceOf('rest', rows(group('a'), group('b'), group('c')), { a: () => <Reader id="a" />, b: () => <Reader id="b" />, c: () => <Reader id="c" /> });
const page = (children: ReactNode) => <I18nProvider><main style={{ overflowY: 'auto' }}><div data-platform-page><div data-page-sticky-header />{children}</div></main></I18nProvider>;
async function mount(children: ReactNode = <PanelWorkspace {...STACK} />, wrap = (node: ReactNode): ReactNode => node) {
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('main') ? PORT.height : 600; });
  const view = render(wrap(page(children)));
  await screen.findAllByRole('tab');
  return { ...view, height };
}
const shown = (id: string) => screen.getByTestId(id).textContent;

describe('useRestingValue: panels rest while they are off the screen (#4934)', () => {
  it('row 1: a panel within a quarter of the visible height of the edge gets the latest value in the same render', async () => {
    await mount();
    // The visible area is 200 to 900.
    await move('a', 200 - QUARTER - HEIGHT);
    await move('b', 900 + QUARTER);
    const before = { ...drawn };
    setInput(1);
    expect([shown('a'), shown('b')]).toEqual(['1', '1']);
    expect(computed.a).toEqual([0, 1]);
    expect([drawn.a! - before.a!, drawn.b! - before.b!]).toEqual([1, 1]);
  });

  it.each([
    { where: 'above', top: 200 - QUARTER - HEIGHT - 1, left: 0 }, { where: 'below', top: 900 + QUARTER + 1, left: 0 }, { where: 'sideways', top: 400, left: 1300 },
  ])('row 2: $where, further away, it keeps the last value it had awake', async ({ top, left }) => {
    await mount();
    await frame();
    setInput(1);
    await move('b', top, left);
    for (const next of [2, 3, 4]) setInput(next);
    expect(shown('b')).toBe('1');
    expect(computed.b).toEqual([0, 1]);
    expect(shown('a')).toBe('4');
  });

  it('row 3: coming back draws the latest value once, not each missed one', async () => {
    await mount();
    await frame();
    for (const next of [1, 2, 3]) setInput(next);
    expect(computed.c).toEqual([0]);
    const before = drawn.c!;
    await move('c', 900 + QUARTER);
    expect(shown('c')).toBe('3');
    expect(computed.c).toEqual([0, 3]);
    expect(drawn.c! - before).toBe(1);
  });

  it('row 4: until the observer has answered it is awake', async () => {
    await mount();
    setInput(1);
    expect(shown('c')).toBe('1');
    await frame();
    setInput(2);
    expect(shown('c')).toBe('1');
  });

  it('row 5: a back tab keeps its value, one never shown its first, and the front one gets the latest in the render that shows it', async () => {
    await mount(<PanelWorkspace {...workspaceOf('tabs', group('a', 'b'), { a: () => <Reader id="a" />, b: () => <Reader id="b" /> })} />);
    await frame();
    setInput(1);
    setInput(2);
    expect([shown('a'), shown('b')]).toEqual(['2', '0']);
    await userEvent.click(screen.getByRole('tab', { name: 'b' }));
    expect(computed.b).toEqual([0, 2]);
    setInput(3);
    expect([shown('a'), shown('b')]).toEqual(['2', '3']);
  });

  it('row 6: a workspace inside a resting panel rests with it, and wakes with it', async () => {
    const inner = workspaceOf('inner', group('x'), { x: () => <Reader id="x" /> });
    place.x = { top: 400 };
    await mount(<PanelWorkspace {...workspaceOf('outer', rows(group('a'), group('c')), { a: () => <Reader id="a" />, c: () => <PanelWorkspace {...inner} /> })} />);
    await screen.findByTestId('x');
    await frame();
    setInput(1);
    expect(shown('x')).toBe('0');
    await move('c', 400);
    expect(shown('x')).toBe('1');
  });

  it('row 7: outside a panel, and without IntersectionObserver, it is always the latest', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    await mount(<><Reader id="outside" /><PanelWorkspace {...workspaceOf('plain', group('a', 'b'), { a: () => <Reader id="a" />, b: () => <Reader id="b" /> })} /></>);
    setInput(1);
    expect([shown('outside'), shown('a'), shown('b')]).toEqual(['1', '1', '1']);
  });

  it('row 8: focus inside keeps it awake wherever it is, and it rests once focus has left', async () => {
    await mount();
    await frame();
    setInput(1);
    expect(shown('c')).toBe('0');
    act(() => { screen.getByLabelText('input c').focus({ preventScroll: true }); });
    expect(shown('c')).toBe('1');
    setInput(2);
    expect(shown('c')).toBe('2');
    await act(async () => { screen.getByLabelText('input a').focus(); await new Promise(resolve => { setTimeout(resolve, 0); }); });
    setInput(3);
    expect(shown('c')).toBe('2');
  });

  it('row 8: focus in a menu the panel opened elsewhere counts as inside', async () => {
    await mount(<PanelWorkspace {...workspaceOf('portal', rows(group('a'), group('c')), { a: () => <Reader id="a" />,
      c: () => <Reader id="c">{createPortal(<button type="button">menu item</button>, document.body)}</Reader> })} />);
    await frame();
    act(() => { screen.getByRole('button', { name: 'menu item' }).focus(); });
    setInput(1);
    expect(shown('c')).toBe('1');
  });

  it.each([{ where: 'in the panel', portal: false }, { where: 'in a menu it opened', portal: true }])('row 8: a focused control $where that is removed without an event no longer keeps it awake', async ({ portal }) => {
    let remove: () => void = () => {};
    /** Its state is its own: removing the control does not draw the reader. */
    function Control() {
      const [removed, setRemoved] = useState(false);
      remove = () => { setRemoved(true); };
      const control = removed ? null : <button type="button">control</button>;
      return portal ? createPortal(control, document.body) : control;
    }
    await mount(<PanelWorkspace {...workspaceOf('removed', rows(group('a'), group('c')), { a: () => <Reader id="a" />, c: () => <Reader id="c"><Control /></Reader> })} />);
    await frame();
    act(() => { screen.getByRole('button', { name: 'control' }).focus(); });
    setInput(1);
    expect(shown('c')).toContain('1');
    const blurred = vi.fn();
    document.addEventListener('focusout', blurred);
    act(() => { remove(); });
    document.removeEventListener('focusout', blurred);
    expect(blurred).not.toHaveBeenCalled();
    expect(document.body).toHaveFocus();
    setInput(2);
    setInput(3);
    expect(shown('c')).toBe('2');
    const before = drawn.c!;
    await frame();
    expect(drawn.c).toBe(before);
  });

  describe('focus is followed only while something reads', () => {
    /** Timers of 0 ms started or cleared while `act` runs. */
    const timers = (run: () => void) => {
      const started = vi.spyOn(globalThis, 'setTimeout');
      const cleared = vi.spyOn(globalThis, 'clearTimeout');
      act(run);
      const own = started.mock.results.filter((_, index) => started.mock.calls[index]![1] === 0).map(result => result.value as unknown);
      const stopped = cleared.mock.calls.map(([id]) => id as unknown);
      started.mockRestore();
      cleared.mockRestore();
      return { own, stopped };
    };
    const leave = (name: string) => () => { const input = screen.getByLabelText(name); input.focus(); input.blur(); };

    it('without a reader, or without IntersectionObserver, focus and blur start no timer', async () => {
      const bodies = { a: () => <Reader id="a" />, b: () => <input aria-label="plain" /> };
      const view = await mount(<PanelWorkspace {...workspaceOf('focus', rows(group('a'), group('b')), bodies)} />);
      expect(timers(leave('plain')).own).toHaveLength(0);
      expect(timers(leave('input a')).own).toHaveLength(1);
      view.unmount();
      vi.stubGlobal('IntersectionObserver', undefined);
      await mount(<PanelWorkspace {...workspaceOf('unwatched', rows(group('a'), group('b')), bodies)} />);
      expect(timers(leave('input a')).own).toHaveLength(0);
    });

    it('the first reader finds the focus that was there before it, and the last one leaving stops the timer', async () => {
      let read: (on: boolean) => void = () => {};
      function Late() { const [on, set] = useState(false); read = set; return <><input aria-label="own" />{on && <Reader id="c" />}</>; }
      await mount(<PanelWorkspace {...workspaceOf('late', rows(group('a'), group('c')), { a: () => <Reader id="a" />, c: () => <Late /> })} />);
      await frame();
      act(() => { screen.getByLabelText('own').focus(); });
      act(() => { read(true); });
      await frame();
      setInput(1);
      expect(shown('c')).toBe('1');
      const [pending] = timers(() => { screen.getByLabelText('own').blur(); }).own;
      expect(pending).toBeDefined();
      expect(timers(() => { read(false); }).stopped).toContain(pending);
    });
  });

  describe('row 9: the owner changes while it rests', () => {
    const scopes = ['MEM', 'FDRY'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 }));
    const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: text('Overview'), icon: House, space: spaceId('mars') }], menus: [testMenu()] });
    let platform: ReturnType<typeof usePlatform>;
    function Probe() { platform = usePlatform(); return null; }
    const store = () => {
      let session = testSession(['platform:view'], { scopes });
      const subscribers = new Set<() => void>();
      return { session: () => session, adapter: testAdapter({ session: () => session, subscribe: listener => { subscribers.add(listener); return () => { subscribers.delete(listener); }; } }),
        /** A new session object is a renewal: the same person may be allowed less. */
        renew: (user: string) => { session = testSession(['platform:view'], { scopes, user: { id: user } }); subscribers.forEach(listener => { listener(); }); },
        /** The server side changed and the session object stayed. */
        revise: () => { subscribers.forEach(listener => { listener(); }); } };
    };
    it.each([
      { what: 'session renewal', change: (host: ReturnType<typeof store>) => { host.renew('u1'); } },
      { what: 'user', change: (host: ReturnType<typeof store>) => { host.renew('u2'); } },
      { what: 'platform revision', change: (host: ReturnType<typeof store>) => { host.revise(); } },
      { what: 'Scope', change: () => { platform.setGlobal({ scopeId: 'FDRY' }); } },
    ])('$what: the latest value at once, and it is held from there', async ({ change }) => {
      window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
      const host = store();
      await mount(undefined, node => <I18nProvider><PlatformProvider registry={registry} adapter={host.adapter}><Probe />{node}</PlatformProvider></I18nProvider>);
      await frame();
      setInput(1);
      expect(shown('c')).toBe('0');
      act(() => { change(host); });
      expect(shown('c')).toBe('1');
      await frame();
      setInput(2);
      expect(shown('c')).toBe('1');
    });

    it('adapter: another one with the same session, revision and Scope', async () => {
      window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
      const { adapter: first, session } = store();
      const second = testAdapter({ session });
      let swap: () => void = () => {};
      function Host({ children }: { children: ReactNode }) {
        const [adapter, set] = useState(first);
        swap = () => { set(second); };
        return <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Probe />{children}</PlatformProvider></I18nProvider>;
      }
      await mount(undefined, node => <Host>{node}</Host>);
      await frame();
      setInput(1);
      expect(shown('c')).toBe('0');
      const [body, { session: owner, revision, global }] = [screen.getByTestId('c'), platform];
      act(() => { swap(); });
      // Only the adapter tells the two owners apart, and the reader stayed mounted.
      expect(screen.getByTestId('c')).toBe(body);
      expect(platform.adapter).toBe(second);
      expect([platform.session, platform.revision, platform.global.scopeId]).toEqual([owner, revision, global.scopeId]);
      expect(shown('c')).toBe('1');
      await frame();
      setInput(2);
      expect(shown('c')).toBe('1');
    });
  });

  describe('row 10: a change without a scroll', () => {
    it('sees a lower sticky head and a resized visible area', async () => {
      const { height } = await mount();
      await move('b', 900 + QUARTER + 10);
      setInput(1);
      expect(shown('b')).toBe('0');
      // 800px are visible now, so a quarter is 200px.
      cover = 0;
      await act(async () => { observer.resize(1200, 600); });
      await frame();
      expect(shown('b')).toBe('1');
      height.mockImplementation(() => 400);
      await act(async () => { observer.resize(1200, 600); });
      await frame();
      setInput(2);
      expect(shown('b')).toBe('1');
    });

    it('follows the container that scrolls now', async () => {
      const { container } = await mount();
      await frame();
      const main = container.querySelector('main')!;
      const roots = () => [...ScreenObserver.all].map(each => (each as unknown as { options: IntersectionObserverInit }).options.root);
      expect(new Set(roots())).toEqual(new Set([main]));
      const inner = container.querySelector<HTMLElement>('[data-platform-page]')!;
      await act(async () => { inner.style.overflowY = 'auto'; });
      expect(new Set(roots())).toEqual(new Set([inner]));
      expect(roots()).toHaveLength(3);
    });

    it('follows a container switched by a data attribute, and passes the latest value on without a scroll', async () => {
      const { container } = await mount(<><style>{'.port { overflow-y: auto } .port[data-open] { overflow-y: visible }'}</style><PanelWorkspace {...STACK} /></>);
      const inner = container.querySelector<HTMLElement>('[data-platform-page]')!;
      // 200px are visible inside it, so `b` at 520 is away; the outer container shows it.
      inner.getBoundingClientRect = () => new DOMRect(0, 100, 1200, 200);
      Object.defineProperty(inner, 'clientHeight', { value: 200 });
      await act(async () => { inner.className = 'port'; });
      await frame();
      setInput(1);
      expect(shown('b')).toBe('0');
      await act(async () => { inner.dataset.open = ''; });
      await frame();
      expect(shown('b')).toBe('1');
    });
  });

  describe('it wakes before the browser paints', () => {
    /** Where the panel is now, before the observer has said anything. */
    const jump = (id: string, top: number, left = 0) => { place[id] = { top, left }; };
    const scrolls = (target: Element | Document) => { act(() => { target.dispatchEvent(new Event('scroll')); }); };
    const port = () => document.querySelector('main')!;

    it.each([{ edge: 'above', top: 200 - QUARTER - HEIGHT }, { edge: 'below', top: 900 + QUARTER }])('a jump of the scroll offset brings it within the distance ($edge)', async ({ top }) => {
      await mount();
      await frame();
      setInput(1);
      jump('c', top + (top < 0 ? -1 : 1));
      scrolls(port());
      expect(shown('c')).toBe('0');
      jump('c', top);
      const before = drawn.c!;
      scrolls(port());
      expect(shown('c')).toBe('1');
      expect(drawn.c! - before).toBe(1);
    });

    it('a jump of the row that scrolls sideways does too, and one inside another panel reads nothing', async () => {
      const { container } = await mount();
      await move('c', 400, 1300);
      setInput(1);
      jump('c', 400, 20);
      const reads = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
      reads.mockClear();
      scrolls(container.querySelector('[data-dock-panel="a"]')!);
      expect(reads).not.toHaveBeenCalled();
      expect(shown('c')).toBe('0');
      scrolls(container.querySelector('[data-panel-workspace-renderer]')!);
      expect(shown('c')).toBe('1');
    });

    it('a change of the layout does too: a resize, or another place in the dock', async () => {
      const { container } = await mount();
      await frame();
      setInput(1);
      jump('c', 400);
      // The dock alone: neither the scroll container nor the page head changed.
      observer.touch(target => target.matches('[data-dock-layout]'), 1200);
      expect(shown('c')).toBe('1');
      await move('c', 3000);
      setInput(2);
      expect(shown('c')).toBe('1');
      jump('c', 400);
      await act(async () => { container.querySelector('[data-dock-panel="c"]')!.closest<HTMLElement>('[data-dock-group]')!.style.setProperty('--dock-group-top', '1px'); });
      expect(shown('c')).toBe('2');
    });

    it('it rests again after a jump the observer never saw', async () => {
      await mount();
      await frame();
      jump('c', 400);
      scrolls(port());
      await move('c', 3000);
      setInput(1);
      expect(shown('c')).toBe('0');
    });

    it('an awake panel reads no place on a scroll', async () => {
      await mount(<PanelWorkspace {...workspaceOf('near', group('a'), { a: () => <Reader id="a" /> })} />);
      await frame();
      const reads = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
      reads.mockClear();
      scrolls(port());
      expect(reads).not.toHaveBeenCalled();
    });

    it('maximizing a panel that is far away shows the newest value in the commit that shows it, and so does restoring what it covered', async () => {
      await mount();
      await frame();
      setInput(1);
      expect(shown('c')).toBe('0');
      // No focus: that alone would wake it.
      fireEvent.click(screen.getByRole('button', { name: 'c 최대화' }));
      expect(shown('c')).toBe('1');
      setInput(2);
      expect(shown('a')).toBe('1');
      fireEvent.click(screen.getByRole('button', { name: '원래 크기로' }));
      expect(shown('a')).toBe('2');
    });

    it('printing the page wakes every panel on it, and they rest again after it', async () => {
      await mount();
      await frame();
      setInput(1);
      expect(shown('c')).toBe('0');
      act(() => { window.dispatchEvent(new Event('beforeprint')); });
      expect(shown('c')).toBe('1');
      act(() => { window.dispatchEvent(new Event('afterprint')); });
      setInput(2);
      expect(shown('c')).toBe('1');
    });
  });

  it('resting unmounts, hides and disables nothing: scroll offset, typed text and selection state stay', async () => {
    await mount();
    await move('b', 400);
    const input = screen.getByLabelText<HTMLInputElement>('input b');
    const host = input.closest<HTMLElement>('[data-dock-panel]')!;
    fireEvent.change(input, { target: { value: 'typed' } });
    host.scrollTop = 30;
    const attributes = host.cloneNode(false);
    await move('b', 5000);
    expect(host.cloneNode(false)).toEqual(attributes);
    expect(host).not.toHaveAttribute('inert');
    expect(host).toHaveAttribute('data-dock-visible', 'true');
    await move('b', 400);
    expect(screen.getByLabelText('input b')).toBe(input);
    expect(input).toHaveValue('typed');
    expect(host.scrollTop).toBe(30);
  });

  describe('what the panel gave and read stays', () => {
    const equipment = { key: 'equipment', selection: { dimension: 'equipment', shape: 'set' as const } };
    const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: text('Overview'), icon: House, space: spaceId('mars') }],
      menus: [testMenu({ pageType: 'analysis', pageKeys: ['equipment'], repeatedPageKeys: ['equipment'], contextResetKeys: ['equipment'], panels: [
        { id: 'source', title: text('Source'), grain: 'run', queryInputs: {}, displayInputs: {}, endpoints: [], outputs: [{ ...equipment, action: 'select' }] },
        { id: 'next', title: text('Next'), grain: 'run', queryInputs: { page: [{ key: 'equipment', selection: 'filter' }] }, displayInputs: {}, endpoints: [], outputs: [] },
      ] })] });
    const session = testSession(['platform:view']);
    const getEntity = vi.fn(async (): Promise<ApiResponse<unknown>> => ({ outcome: 'ok', data: 'rows', assessments: [], trust: null, correlationId: 'c' }));
    const adapter = testAdapter({ session: () => session, getEntity });
    beforeEach(() => { getEntity.mockClear(); });
    const hosted = (node: ReactNode) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><NextAnalysisBridge>{node}</NextAnalysisBridge></PlatformProvider></I18nProvider>;
    beforeEach(() => { window.history.replaceState(null, '', '/?v=1'); });
    afterEach(() => { window.history.replaceState(null, '', '/'); });

    it('a selection it published reaches the next analysis while it rests and after it wakes', async () => {
      const output = { panelId: 'source', key: 'equipment' };
      const actions = [{ id: 'compare', label: 'Compare these', onSelect: () => {} }];
      function Source() {
        useRestingValue(useInput());
        const { select, availabilityCurrent } = useAnalysisSelectionOutput('source', 'equipment', { available: ['E1', 'E2'] });
        usePublishNextAnalysis(output, actions);
        return <button type="button" data-current={availabilityCurrent} onClick={() => { select({ shape: 'set', values: ['E1'] }); }}>select</button>;
      }
      function Next() { return <p data-testid="next">{JSON.stringify(useAnalysisSelectionInputs('next').applied.map(each => each.selection))}</p>; }
      await mount(<><AnalysisSelectionChipZone /><PanelWorkspace {...workspaceOf('published', rows(group('a'), group('b')), { a: () => <Next />, b: () => <Source /> })} /></>, hosted);
      await frame();
      await userEvent.click(screen.getByRole('button', { name: 'select' }));
      act(() => { (document.activeElement as HTMLElement).blur(); });
      const published = async () => {
        expect(screen.getByTestId('next')).toHaveTextContent('[{"shape":"set","values":["E1"]}]');
        expect(screen.getByRole('button', { name: 'select' })).toHaveAttribute('data-current', 'true');
        await userEvent.click(screen.getByRole('button', { name: /E1 동작$/ }));
        expect(screen.getByRole('menuitem', { name: 'Compare these' })).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
      };
      await published();
      await move('b', 5000);
      setInput(1);
      await published();
      await move('b', 400);
      await published();
    });

    it('a settled query is not read again by resting and waking', async () => {
      const seen: number[] = [];
      function Query() {
        const input = useRestingValue(useInput());
        seen.push(input);
        const { adapter: port } = usePlatform();
        const { response } = usePlatformQuery(signal => port.getEntity({ type: 'lot', id: 'L1', scopeId: null }, signal));
        return <p data-testid="query">{String(response?.data ?? '')}</p>;
      }
      await mount(<PanelWorkspace {...workspaceOf('query', rows(group('a'), group('b')), { a: () => <Reader id="a" />, b: () => <Query /> })} />, hosted);
      await frame();
      expect(await screen.findByText('rows')).toBeInTheDocument();
      expect(getEntity).toHaveBeenCalledTimes(1);
      await move('b', 5000);
      setInput(1);
      expect(seen.at(-1)).toBe(0);
      await move('b', 400);
      expect(seen.at(-1)).toBe(1);
      expect(shown('query')).toBe('rows');
      expect(getEntity).toHaveBeenCalledTimes(1);
    });
  });

  it('a panel without the hook is neither observed nor drawn again, and scrolling without a change draws nothing', async () => {
    await mount(<PanelWorkspace {...workspaceOf('mixed', rows(group('a'), group('b')), { a: () => <Reader id="a" />, b: () => <Plain /> })} />);
    await frame();
    expect(ScreenObserver.all.size).toBe(1);
    const before = { reader: drawn.a!, plain };
    await move('a', 210);
    await move('b', 5000);
    expect(drawn.a).toBe(before.reader);
    await move('a', 5000);
    expect(drawn.a).toBe(before.reader + 1);
    expect(plain).toBe(before.plain);
  });

  it('a value built in render is no loop, and StrictMode leaves one observer per panel and none after the end', async () => {
    function Inline() { const range = useRestingValue({ from: useInput() }); return <p data-testid="inline">{range.from}</p>; }
    const { unmount } = await mount(<PanelWorkspace {...workspaceOf('strict', group('a'), { a: () => <Inline /> })} />, node => <StrictMode>{node}</StrictMode>);
    await frame();
    setInput(1);
    expect(shown('inline')).toBe('1');
    expect(ScreenObserver.all.size).toBe(1);
    unmount();
    expect(ScreenObserver.all.size).toBe(0);
  });
});
