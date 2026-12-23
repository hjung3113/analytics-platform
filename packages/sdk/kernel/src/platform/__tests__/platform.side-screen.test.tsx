import { useState, type ComponentProps } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard, type UnsavedGuardOptions } from '../../index';
import { SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, type LeaveRequest, type PaneScreen } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';

const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys: ['q', 't'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, features: { ...features, board: true }, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('first', { primary: true }), entry('second'), entry('third'), entry('hiding', { hiddenPageKeys: ['t'] }), entry('plain', { features }),
    entry('selecting', { repeatedPageKeys: ['q'], contextResetKeys: ['q'], panels: [{ id: 'source', title: { ko: '추세', en: 'Trend' }, queryInputs: {}, displayInputs: {}, grain: 'daily', endpoints: [],
      outputs: [{ key: 'q', action: 'pick', selection: { shape: 'set', dimension: 'equipment' } }] }] })],
});
const session = testSession(['platform:view']);
const owner = JSON.stringify([window.location.origin + '/', session.user.id]);
const third: PaneScreen = { menuId: 'third', params: {}, query: '' };
const second: PaneScreen = { menuId: 'second', params: {}, query: '' };

type Screen = { platform: ReturnType<typeof useHostPlatform>; setDirty: (dirty: boolean) => void };
const shown: Partial<Record<'left' | 'right', Screen>> = {};
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;
let guardOptions: UnsavedGuardOptions = {};
const discarded = vi.fn();
const onLeave = vi.fn();
function Probe({ at }: { at: 'left' | 'right' }) {
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty, { ...guardOptions, onDiscard: () => discarded(at) });
  shown[at] = { platform: useHostPlatform(), setDirty };
  return null;
}
function Frame() {
  tabs = useMainTab();
  leave = useLeaveRequest();
  if (!tabs.side) delete shown.right;
  return <><Probe at="left" /><SideScreenProvider onLeave={onLeave}><Probe at="right" /></SideScreenProvider></>;
}
const left = () => shown.left!.platform;
const right = () => shown.right!.platform;
const dirty = (at: 'left' | 'right') => act(() => shown[at]!.setDirty(true));

type Host = Partial<ComponentProps<typeof PlatformProvider>>;
function load(host: Host = {}) {
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs {...host}><Frame /></PlatformProvider></I18nProvider>);
}
function open(url = '/mars/first?v=1', screen: PaneScreen = third) {
  window.history.replaceState(null, '', url);
  const view = load();
  act(() => { tabs.setSide(screen); });
  return view;
}
/** jsdom runs a traversal as two chained zero-delay timers, and a guarded Back adds a correction: count hops, not time. */
const HOPS = 8;
const settle = (move: () => void) => act(async () => { move(); for (let i = 0; i < HOPS; i++) await new Promise(done => setTimeout(done, 0)); });
const go = (delta: number) => settle(() => window.history.go(delta));
const here = () => window.location.pathname + window.location.search;
const stamped = () => (window.history.state as { apTab?: { side: PaneScreen[] } }).apTab?.side;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
});
afterEach(() => {
  cleanup();
  guardOptions = {};
  leave = null;
  delete shown.left; delete shown.right;
  discarded.mockClear(); onLeave.mockClear();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('the screen beside the first one (#4523)', () => {
  it('opens as one Back step at the same address and leaves the first screen where it was', async () => {
    window.history.replaceState(null, '', '/mars/first?v=1&q=x');
    load();
    const { visit } = left();
    const { length } = window.history;
    act(() => { tabs.setSide({ ...third, query: '?v=1&q=y' }); });
    expect([here(), window.history.length]).toEqual(['/mars/first?v=1&q=x', length + 1]);
    expect([right().route?.menu.id, right().pageParam('q'), right().screenMode, left().pageParam('q')]).toEqual(['third', 'y', 'pane', 'x']);
    expect(visit.isCurrent()).toBe(true);
    await go(-1);
    expect([tabs.side, shown.right]).toEqual([null, undefined]);
    await go(1);
    expect(right().pageParam('q')).toBe('y');
  });

  it('takes the side screen\'s own moves back one at a time and never writes them to the address', async () => {
    open();
    act(() => { right().setPage({ q: 'one' }); });
    act(() => { right().navigate('/mars/second'); });
    expect([here(), right().route?.menu.id]).toEqual(['/mars/first?v=1', 'second']);
    await go(-1);
    expect([here(), right().route?.menu.id, right().pageParam('q')]).toEqual(['/mars/first?v=1', 'third', 'one']);
    await go(-1);
    expect(right().pageParam('q')).toBeNull();
  });

  it('puts writes of one event together, each on the one before', () => {
    open();
    act(() => { right().setPage({ q: 'one' }); right().setPage({ t: 'two' }, { replace: true }); });
    expect([right().pageParam('q'), right().pageParam('t')]).toEqual(['one', 'two']);
  });

  it('stays beside while the first screen moves, and is there again after a reload', () => {
    const view = open('/mars/first?v=1', { ...third, query: '?v=1&q=y' });
    act(() => { left().navigate('/mars/second'); });
    expect([here(), right().pageParam('q')]).toEqual(['/mars/second', 'y']);
    view.unmount();
    load();
    expect([left().route?.menu.id, right().route?.menu.id, right().pageParam('q')]).toEqual(['second', 'third', 'y']);
  });

  it('keeps the first screen\'s page keys that are not in the address', () => {
    open('/mars/hiding?v=1&q=x&t=kept');
    const { visit } = left();
    act(() => { right().setPage({ q: 'one' }); });
    act(() => { right().setPage({ q: 'two' }, { replace: true }); });
    act(() => { tabs.setSide(null); });
    expect([here(), left().pageParam('t'), visit.isCurrent()]).toEqual(['/mars/hiding?v=1&q=x', 'kept', true]);
  });

  it('writes and restores the side screen where the address is kept short', async () => {
    const unavailable = async () => ({ ok: false, reason: 'unavailable' }) as const;
    window.history.replaceState(null, '', '/mars/first?v=1&q=x');
    load({ addressMode: 'state', addressStates: { put: unavailable, open: unavailable } });
    const address = here();
    act(() => { tabs.setSide(third); });
    act(() => { right().setPage({ q: 'one' }); });
    act(() => { right().setPage({ q: 'two' }, { replace: true }); });
    expect([here(), left().pageParam('q'), right().pageParam('q')]).toEqual([address, 'x', 'two']);
    await go(-1);
    expect([here(), left().pageParam('q'), right().pageParam('q')]).toEqual([address, 'x', null]);
  });

  it('is not shown to the next person in the same document', async () => {
    let current = session;
    const listeners = new Set<() => void>();
    window.history.replaceState(null, '', '/mars/first?v=1');
    load({ adapter: testAdapter({ session: () => current, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }) });
    act(() => { tabs.setSide(third); });
    const { setSide } = tabs;
    current = testSession(['platform:view'], { user: { id: 'other' } });
    await act(async () => { listeners.forEach(listener => listener()); });
    expect(tabs.side).toBeNull();
    let written: boolean | undefined;
    act(() => { written = setSide(second); });
    expect([written, tabs.side]).toEqual([false, null]);
  });

  it('leaves the first screen\'s last selection undoable when the side screen rewrites its own conditions', async () => {
    open('/mars/selecting?v=1');
    act(() => { left().setPage({ q: 'A' }); });
    act(() => { right().setPage({ t: 'settled' }, { replace: true }); });
    await settle(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true })); });
    expect([left().pageParam('q'), right().pageParam('t')]).toEqual([null, null]);
  });

  it('hands a destination that no pane can show to the host', () => {
    open();
    act(() => { right().navigate('/mars/plain'); });
    expect(onLeave.mock.calls).toEqual([['/mars/plain']]);
    expect([here(), right().route?.menu.id]).toEqual(['/mars/first?v=1', 'third']);
  });

  it('is not beside the board, and is back beside the menu it was opened with', async () => {
    open();
    act(() => { left().navigate('/board'); });
    expect([here(), tabs.side]).toEqual(['/board', null]);
    await go(-1);
    expect(right().route?.menu.id).toBe('third');
  });

  // The previous version reads and keeps this shape without drawing it, so an entry written here still opens after a revert.
  const written = { v: 1, owner, tab: 'a', side: [{ menuId: 'third', params: {}, query: '?v=1&q=y' }] };
  it('writes the entry shape the previous version reads', () => {
    open('/mars/first?v=1', { ...third, query: '?v=1&q=y' });
    expect((window.history.state as { apTab: unknown }).apTab).toEqual(written);
  });

  it('opens an entry that carries a side screen in a host that draws none, and keeps it', async () => {
    window.history.replaceState({ apIdx: 0, apTab: { ...written, side: [] } }, '', '/mars/first?v=1');
    window.history.pushState({ apIdx: 1, apTab: written }, '', '/mars/first?v=1');
    function Plain() {
      shown.left = { platform: useHostPlatform(), setDirty: () => {} };
      return null;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Plain /></PlatformProvider></I18nProvider>);
    expect(left().route?.menu.id).toBe('first');
    act(() => { left().navigate('/mars/second'); });
    expect(stamped()).toEqual(written.side);
    await go(-2);
    expect([here(), left().route?.menu.id, stamped()]).toEqual(['/mars/first?v=1', 'first', []]);
  });
});

describe('unsaved input in the side screen (#4523)', () => {
  type Way = [string, () => void, PaneScreen | null];
  const ways: Way[] = [
    ['close', () => { tabs.setSide(null); }, null],
    ['replace', () => { tabs.setSide(second); }, second],
    ['menu move', () => { right().navigate('/mars/second'); }, second],
    ['Back', () => window.history.go(-1), null],
  ];

  it.each(ways)('asks before %s, and staying keeps the screen and its input', async (_name, move) => {
    open();
    dirty('right');
    await settle(move);
    expect(leave).not.toBeNull();
    expect(right().route?.menu.id).toBe('third');
    act(() => leave!.cancel());
    expect([leave, right().route?.menu.id, stamped()]).toEqual([null, 'third', [third]]);
    expect(discarded).not.toHaveBeenCalled();
  });

  it.each(ways)('does %s once the person confirms, dropping only that screen\'s input', async (_name, move, after) => {
    open();
    dirty('left');
    dirty('right');
    await settle(move);
    expect(leave).not.toBeNull();
    await settle(() => leave!.confirm());
    expect(discarded.mock.calls).toEqual([['right']]);
    expect([leave, tabs.side, here()]).toEqual([null, after, '/mars/first?v=1']);
  });

  it.each<[string, () => void]>([
    ['its own conditions change', () => right().setPage({ q: 'one' })],
    ['it is written with replace', () => { tabs.setSide(second, { replace: true }); }],
    ['the first screen moves', () => { left().navigate('/mars/second'); }],
  ])('does not ask when %s', (_name, move) => {
    open();
    dirty('right');
    act(move);
    expect(leave).toBeNull();
  });

  it('does not ask the first screen when only the side screen changes, whatever it watches', async () => {
    guardOptions = { leaves: 'address' };
    open('/mars/hiding?v=1&t=kept');
    dirty('left');
    act(() => { right().navigate('/mars/second'); });
    act(() => { tabs.setSide(null); });
    await go(-1);
    expect([leave, right().route?.menu.id]).toEqual([null, 'second']);
  });

  it('asks when the board or another tab takes the place of both screens', () => {
    open();
    dirty('right');
    act(() => { left().navigate('/board', { replace: true, guard: true }); });
    expect(leave).not.toBeNull();
    act(() => leave!.cancel());
    act(() => { tabs.activate('b', '/mars/first?v=1', [third]); });
    expect(leave).not.toBeNull();
  });

  it.each<[UnsavedGuardOptions['leaves'], Record<string, string>, boolean]>([
    ['address', { q: 'one' }, true],
    [{ pageKeys: ['q'] }, { q: 'one' }, true],
    [{ pageKeys: ['q'] }, { t: 'two' }, false],
  ])('compares the side screen\'s own address where it watches %o and %o changes', (leaves, patch, asks) => {
    guardOptions = { leaves };
    open();
    dirty('right');
    const onWritten = vi.fn(), canWrite = vi.fn(() => true);
    act(() => { right().setPage(patch, { onWritten, canWrite }); });
    expect([leave !== null, onWritten.mock.calls.length, canWrite.mock.calls.length]).toEqual(asks ? [true, 0, 0] : [false, 1, 1]);
    if (!asks) return;
    act(() => leave!.confirm());
    expect([right().pageParam('q'), onWritten.mock.calls.length, canWrite.mock.calls.length]).toEqual(['one', 1, 1]);
  });

  it('does not ask when its Scope changes, even where it watches the whole address', () => {
    guardOptions = { leaves: 'address' };
    open();
    dirty('right');
    act(() => { right().setGlobal({ scopeId: 'S1' }); });
    expect([leave, right().global.scopeId, here()]).toEqual([null, 'S1', '/mars/first?v=1']);
  });

  it('names the menu that takes the side screen\'s place, and none when it closes', () => {
    open();
    dirty('right');
    act(() => { tabs.setSide(second); });
    expect([leave!.destination, leave!.via]).toEqual([{ ko: 'second', en: 'second' }, null]);
    act(() => leave!.cancel());
    act(() => { tabs.setSide(null); });
    expect(leave!.destination).toBeNull();
  });

  it('refuses the move of a held link and says so to its caller', () => {
    open();
    dirty('right');
    let moved: boolean | undefined;
    act(() => { moved = right().navigate('/mars/second', { focus: 'page' }); });
    expect([moved, right().pageNavigation.consume('/mars/second')]).toEqual([false, null]);
    act(() => leave!.confirm());
    expect(right().pageNavigation.consume('/mars/second')).toBe('page');
  });
});
