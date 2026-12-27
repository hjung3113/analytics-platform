import { StrictMode, useMemo, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createPortal } from 'react-dom';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { useRestingValue } from '../../index';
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
  useMemo(() => { listeners.add(set); }, []);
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

  describe('row 9: the owner changes while it rests', () => {
    const scopes = ['MEM', 'FDRY'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 }));
    const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: text('Overview'), icon: House, space: spaceId('mars') }], menus: [testMenu()] });
    let platform: ReturnType<typeof usePlatform>;
    function Probe() { platform = usePlatform(); return null; }
    const store = () => {
      let session = testSession(['platform:view'], { scopes });
      const subscribers = new Set<() => void>();
      return { adapter: testAdapter({ session: () => session, subscribe: listener => { subscribers.add(listener); return () => { subscribers.delete(listener); }; } }),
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
