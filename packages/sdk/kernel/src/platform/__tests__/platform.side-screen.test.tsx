import { useContext, useState, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createBrowserLocation, createRegistry, useUnsavedGuard, type UnsavedGuardOptions } from '../../index';
import { cellOf, SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, type LeaveRequest, type PaneScreen } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { MainTabContext, type MainTabs } from '../contexts';
import { useMainMetadata, useScreenMetadata } from '../subscriptions';

const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys: ['q', 't'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, features: { ...features, board: true }, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('first', { primary: true }), entry('second'), entry('third'), entry('hiding', { hiddenPageKeys: ['t'] }), entry('detail', { pageKeys: ['q', 't', 'returnTo'], hiddenPageKeys: ['t'] }), entry('plain', { features }),
    entry('selecting', { repeatedPageKeys: ['q'], contextResetKeys: ['q'], panels: [{ id: 'source', title: { ko: '추세', en: 'Trend' }, queryInputs: {}, displayInputs: {}, grain: 'daily', endpoints: [],
      outputs: [{ key: 'q', action: 'pick', selection: { shape: 'set', dimension: 'equipment' } }] }] })],
});
const session = testSession(['platform:view']);
const owner = JSON.stringify([window.location.origin + '/', session.user.id]);
const third: PaneScreen = { menuId: 'third', params: {}, query: '' };
const second: PaneScreen = { menuId: 'second', params: {}, query: '' };

type Screen = { platform: ReturnType<typeof useHostPlatform>; pageParamsNow: ((key: string) => string[] | null) | null; draft: string; setDraft: (draft: string) => void };
const shown: Partial<Record<'left' | 'right', Screen>> = {};
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;
/** What the last ordinary Back or Forward published. */
let arrived: unknown = null;
let guardOptions: UnsavedGuardOptions = {};
const discarded = vi.fn();
const onLeave = vi.fn();
function Probe({ at }: { at: 'left' | 'right' }) {
  const [draft, setDraft] = useState('');
  useUnsavedGuard(draft !== '', { ...guardOptions, onDiscard: () => { guardOptions.onDiscard?.(); discarded(at); } });
  shown[at] = { platform: useHostPlatform(), pageParamsNow: useScreenMetadata(screen => screen && screen.pageParamsNow), draft, setDraft };
  return null;
}
function Frame() {
  tabs = useMainTab();
  leave = useLeaveRequest();
  arrived = useMainMetadata(main => main?.traversal ?? null);
  if (!tabs.side) delete shown.right;
  return <><Probe at="left" /><SideScreenProvider onLeave={onLeave}><Probe at="right" /></SideScreenProvider></>;
}
const left = () => shown.left!.platform;
const right = () => shown.right!.platform;
const dirty = (at: 'left' | 'right') => act(() => shown[at]!.setDraft(`typed ${at}`));

type Host = Partial<ComponentProps<typeof PlatformProvider>>;
function load(host: Host = {}) {
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs {...host}><Frame /></PlatformProvider></I18nProvider>);
}
function open(url = '/mars/first?v=1', screen: PaneScreen = third, host?: Host) {
  window.history.replaceState(null, '', url);
  const view = load(host);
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
    expect(address).toMatch(/^\/mars\/first\?s=/);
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
    expect([left().pageParam('q'), right().pageParam('t')]).toEqual([null, 'settled']);
  });

  it('hands a destination that no pane can show to the host', () => {
    open();
    act(() => { right().navigate('/mars/plain'); });
    expect(onLeave.mock.calls).toEqual([['/mars/plain']]);
    expect([here(), right().route?.menu.id]).toEqual(['/mars/first?v=1', 'third']);
  });

  it('tells a link whether the host left for a destination that no pane can show', () => {
    open();
    const answers: boolean[] = [];
    onLeave.mockImplementation((href: string) => left().navigate(href));
    const skip = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
    act(() => { answers.push(right().navigate('/mars/plain')); });
    skip.mockRestore();
    expect([answers, left().route?.menu.id]).toEqual([[false], 'first']);
    act(() => { answers.push(right().navigate('/mars/plain')); });
    expect([answers, left().route?.menu.id]).toEqual([[false, true], 'plain']);
    onLeave.mockReset();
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
    expect((window.history.state as { apTab: unknown }).apTab).toEqual({ ...written, side: [{ ...written.side[0], id: tabs.sides[0]!.id }], step: expect.any(String) });
  });

  it('opens an entry that carries a side screen in a host that draws none, and keeps it', async () => {
    window.history.replaceState({ apIdx: 0, apTab: { ...written, side: [] } }, '', '/mars/first?v=1');
    window.history.pushState({ apIdx: 1, apTab: written }, '', '/mars/first?v=1');
    function Plain() {
      shown.left = { platform: useHostPlatform(), pageParamsNow: null, draft: '', setDraft: () => {} };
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
    const id = tabs.sides[0]!.id;
    dirty('right');
    await settle(move);
    expect(leave).not.toBeNull();
    expect(right().route?.menu.id).toBe('third');
    act(() => leave!.cancel());
    expect([leave, right().route?.menu.id, stamped()]).toEqual([null, 'third', [{ ...third, id }]]);
    expect([shown.right!.draft, discarded.mock.calls]).toEqual(['typed right', []]);
  });

  it.each(ways)('does %s once the person confirms, dropping only that screen\'s input', async (_name, move, after) => {
    open();
    dirty('left');
    dirty('right');
    await settle(move);
    expect(leave).not.toBeNull();
    await settle(() => leave!.confirm());
    expect([shown.left!.draft, discarded.mock.calls]).toEqual(['typed left', [['right']]]);
    expect([leave, tabs.side, here()]).toEqual([null, after, '/mars/first?v=1']);
  });

  it.each<[string, () => void, string, PaneScreen]>([
    ['its own conditions change', () => right().setPage({ q: 'one' }), '/mars/first?v=1', { ...third, query: '?v=1&q=one' }],
    ['it is written with replace', () => { tabs.setSide(second, { replace: true }); }, '/mars/first?v=1', second],
    ['the first screen moves', () => { left().navigate('/mars/second'); }, '/mars/second', third],
  ])('does not ask when %s', (_name, move, address, after) => {
    open();
    dirty('right');
    act(move);
    expect([leave, here(), tabs.side]).toEqual([null, address, after]);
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

  // The same menu at another address is a new opening of it (#4638): the screen there does not carry on, so its input is left.
  const again: PaneScreen = { ...third, query: '?v=1&q=one' };

  it('asks once when `setSide` opens the same menu at another address, and staying changes nothing', () => {
    open();
    dirty('left');
    dirty('right');
    const before = [here(), window.history.length, tabs.sideOpenings, tabs.side];
    act(() => { expect(tabs.setSide(again)).toBe(false); });
    expect([leave!.destination, discarded.mock.calls]).toEqual([{ ko: 'third', en: 'third' }, []]);
    act(() => leave!.cancel());
    expect([leave, here(), window.history.length, tabs.sideOpenings, tabs.side]).toEqual([null, ...before]);
    expect([shown.right!.draft, discarded.mock.calls]).toEqual(['typed right', []]);
  });

  it('writes a confirmed opening of the same menu once and counts it as one', () => {
    open();
    dirty('left');
    dirty('right');
    const { length } = window.history, { sideOpenings } = tabs;
    const onWritten = vi.fn();
    act(() => { tabs.setSide(again, { onWritten }); });
    const { confirm } = leave!;
    act(() => { confirm(); confirm(); });
    expect([leave, tabs.side, window.history.length, tabs.sideOpenings]).toEqual([null, again, length + 1, sideOpenings + 1]);
    expect([discarded.mock.calls, onWritten.mock.calls.length, shown.left!.draft]).toEqual([[['right']], 1, 'typed left']);
  });

  describe('the one request for the focus, beside the accepted address', () => {
    const ids = () => tabs.sides.map(({ id }) => id);
    const asked = () => tabs.focusRequest && [tabs.focusRequest.tab === tabs.tab, tabs.focusRequest.place === 'main' ? '' : tabs.focusRequest.place.slice(5), tabs.focusRequest.follows];
    /** The pane that has the focus, as a shell tells it. */
    let focused: string | null;
    let leaveShell: () => void;
    const attach = () => { act(() => { leaveShell = tabs.sideFocus.attach({ focusedPane: () => focused }); }); };
    const start = () => { focused = null; window.history.replaceState(null, '', '/mars/first?v=1'); load(); attach(); };
    const opened = (screen: PaneScreen) => { act(() => { tabs.setSide(screen); }); return ids()[0]!; };
    const done = () => { act(() => { tabs.sideFocus.end(); }); };

    it('S1: an opening asks for its screen by the exact id, also for a new range of the same menu', () => {
      start();
      const first = opened(third);
      expect([asked(), cellOf(first)]).toEqual([[true, first, false], 'side']);
      const next = opened(second);
      expect([asked(), next === first, cellOf(next)]).toEqual([[true, next, false], false, 'side']);
      done();
      expect([opened({ ...second, query: '?v=1&q=one' }), asked()]).toEqual([next, [true, next, false]]);
    });

    it('S1: also where the discard has put another screen in the cell it was opened over', async () => {
      window.history.replaceState({ apIdx: 0, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: [third] } }, '', '/mars/first?v=1');
      guardOptions = { onDiscard: () => { flushSync(() => shown.right!.setDraft('')); tabs.setSide(second, { replace: true }); } };
      load();
      dirty('right');
      act(() => { tabs.setSide({ menuId: 'hiding', params: {}, query: '' }); });
      expect(asked()).toBeNull();
      await settle(() => leave!.confirm());
      expect([asked(), tabs.sides.map(({ screen }) => screen.menuId)]).toEqual([[true, ids()[1], false], ['second', 'hiding']]);
    });

    it('S2: Back, Forward and a correction ask for the screen that comes to the cell with the focus, and only there', async () => {
      start();
      const first = opened(third), next = opened(second);
      done();
      await go(-1);
      expect(asked()).toBeNull();
      focused = first;
      await go(1);
      expect(asked()).toEqual([true, next, true]);
      focused = next;
      await go(-1);
      expect(asked()).toEqual([true, first, true]);
      focused = first;
      act(() => { tabs.setSide(second, { replace: true }); });
      expect(asked()).toEqual([true, ids()[0], true]);
    });

    it('S4: a screen that stays in the cell with the focus is to be shown, without the focus being given, where the screens beside it change', async () => {
      start();
      act(() => { left().navigate('/mars/first?v=1&q=x'); });
      opened(third);
      done();
      focused = '';
      await go(-1);
      expect([ids(), tabs.focusRequest]).toEqual([[], { tab: tabs.tab, place: 'main', follows: true, focus: 'keep' }]);
      await go(1);
      expect(tabs.focusRequest).toEqual({ tab: tabs.tab, place: 'main', follows: true, focus: 'keep' });
      // The screens are the same ones, so nothing is asked.
      await go(-1);
      await go(-1);
      expect([ids(), tabs.focusRequest]).toEqual([[], null]);
    });

    it('gives the destination title focus when a history jump replaces the first screen and its sides', async () => {
      start();
      opened(third);
      act(() => { left().navigate('/mars/second', { focus: 'page' }); });
      done();
      focused = '';
      await go(-2);
      expect(ids()).toEqual([]);
      expect(left().pageNavigation.consume('/mars/first')).toBe('page');
    });

    it('S4: with nothing focused there is no screen to keep in sight', async () => {
      focused = null;
      window.history.replaceState(null, '', '/mars/first?v=1');
      load();
      act(() => { leaveShell = tabs.sideFocus.attach({ focusedPane: (_tab, orWorking) => (orWorking ? '' : null) }); });
      opened(third);
      done();
      await go(-1);
      expect([ids(), tabs.focusRequest]).toEqual([[], null]);
    });

    it('S3: `ask` is for a screen that is there, and for the first one', () => {
      start();
      const first = opened(third);
      act(() => { tabs.sideFocus.ask(''); });
      expect(asked()).toEqual([true, '', false]);
      act(() => { tabs.sideFocus.ask('gone'); });
      expect(asked()).toEqual([true, '', false]);
      act(() => { tabs.sideFocus.ask(first); });
      expect(asked()).toEqual([true, first, false]);
    });

    it('E1: a closed screen and another tab end it, and an edit in the page does not', () => {
      start();
      const first = opened(third);
      act(() => { left().setPage({ q: 'x' }); });
      expect(asked()).toEqual([true, first, false]);
      act(() => { tabs.closeSide(first); });
      expect(asked()).toBeNull();
      opened(third);
      act(() => { tabs.activate('b', '/mars/second?v=1'); });
      expect(tabs.focusRequest).toBeNull();
    });

    it('E2: Back and Forward that ask for nothing end it, also where the screen stays', async () => {
      start();
      act(() => { left().navigate('/mars/first?v=1&q=x'); });
      const first = opened(third);
      act(() => { left().setPage({ q: 'y' }); });
      act(() => { tabs.sideFocus.ask(first); });
      await go(-1);
      expect([ids(), asked()]).toEqual([[first], null]);
    });

    it('a write that is refused, dropped by the browser or waits for an answer leaves it, and the answer sets it', async () => {
      start();
      opened(third);
      done();
      act(() => { tabs.closeSide('gone'); });
      const push = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
      act(() => { tabs.setSide(second); });
      push.mockRestore();
      expect([asked(), tabs.side]).toEqual([null, third]);
      dirty('right');
      act(() => { tabs.setSide(second); });
      expect([asked(), leave === null]).toEqual([null, false]);
      await settle(() => leave!.confirm());
      expect(asked()).toEqual([true, ids()[0], false]);
    });

    it('E3, L21: Back after another person is reported asks for no screen of the one before', async () => {
      let now = session;
      focused = null;
      window.history.replaceState(null, '', '/mars/first?v=1');
      load({ adapter: testAdapter({ session: () => now }) });
      attach();
      const first = opened(third);
      focused = opened(second);
      done();
      now = { ...session, user: { ...session.user, id: 'another-person' } };
      const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
      window.history.go(-1);
      await popped;
      expect([first === focused, tabs.sideFocus.get()]).toEqual([false, null]);
    });

    it('E7: a request ends as the shell is hidden, and nothing is asked until it is back', async () => {
      start();
      opened(third);
      await settle(() => { leaveShell(); });
      expect(asked()).toBeNull();
      opened(second);
      expect(asked()).toBeNull();
      attach();
      expect(asked()).toBeNull();
      expect(`side:${opened(third)}`).toBe(tabs.focusRequest?.place);
    });

    it('L23: an opening before the first shell listens waits for it, stays as StrictMode repeats its effects, and ends as it is hidden', async () => {
      focused = null;
      window.history.replaceState(null, '', '/mars/first?v=1');
      load();
      const first = opened(third);
      attach();
      await settle(() => { leaveShell(); leaveShell = tabs.sideFocus.attach({ focusedPane: () => focused }); });
      expect(asked()).toEqual([true, first, false]);
      await settle(() => { leaveShell(); });
      expect(asked()).toBeNull();
    });

    it('E7: what is opened while StrictMode repeats the effects stays', async () => {
      start();
      await settle(() => { leaveShell(); tabs.setSide(third); leaveShell = tabs.sideFocus.attach({ focusedPane: () => focused }); });
      expect(asked()).toEqual([true, ids()[0], false]);
    });

    it('L24: an address without a menu has no first screen, so a request for it ends there and none is made', () => {
      start();
      act(() => { tabs.sideFocus.ask(''); });
      expect(asked()).toEqual([true, '', false]);
      act(() => { left().navigate('/board'); });
      expect(window.location.pathname).toBe('/board');
      expect(tabs.sideFocus.get()).toBeNull();
      act(() => { tabs.sideFocus.ask(''); });
      expect(tabs.sideFocus.get()).toBeNull();
    });

    it('L25: a confirmed Back ends it also where the browser refuses the replay', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      open('/mars/selecting?v=1&q=A');
      attach();
      act(() => { tabs.setSide(second); });
      dirty('right');
      await go(-1);
      act(() => { tabs.sideFocus.ask(''); });
      expect(asked()).toEqual([true, '', false]);
      vi.spyOn(window.history, 'go').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
      act(() => leave!.confirm());
      expect([new URL(window.location.href).searchParams.get('q'), leave, asked()]).toEqual(['A', null, null]);
    });

    it('E8: only the very request that was given ends with it', () => {
      start();
      opened(third);
      const given = tabs.focusRequest!;
      const next = opened(second);
      act(() => { tabs.sideFocus.end(given); });
      expect(asked()).toEqual([true, next, false]);
    });
  });

  it('`onShown` runs for an accepted write and for the address that is shown already, and for no other', () => {
    open('/mars/first?v=1');
    const onShown = vi.fn();
    const ask = (href: string, options: object = {}) => { onShown.mockClear(); let moved: boolean | undefined; act(() => { moved = left().navigate(href, { ...options, onShown }); }); return [moved, onShown.mock.calls.length]; };
    expect(ask('/mars/first?v=1&q=one')).toEqual([true, 1]);
    expect(ask('/mars/first?v=1&q=one')).toEqual([false, 1]);
    expect(ask('/mars/first?v=1&q=two', { run: () => false })).toEqual([false, 0]);
    vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
    expect(ask('/mars/first?v=1&q=two')).toEqual([false, 0]);
    dirty('left');
    expect(ask('/mars/second?v=1')).toEqual([false, 0]);
    act(() => leave!.cancel());
    expect(onShown).not.toHaveBeenCalled();
    expect(ask('/mars/second?v=1')).toEqual([false, 0]);
    act(() => leave!.confirm());
    expect([onShown.mock.calls.length, here()]).toEqual([1, '/mars/second?v=1']);
  });

  it('does not ask when `setSide` gives the address already there, nothing is typed, or it is a `replace`', () => {
    open();
    act(() => { expect(tabs.setSide(again)).toBe(true); });
    dirty('right');
    const { sideOpenings } = tabs;
    act(() => { expect(tabs.setSide({ ...again })).toBe(false); });
    expect([leave, tabs.sideOpenings]).toEqual([null, sideOpenings]);
    act(() => { expect(tabs.setSide(third, { replace: true })).toBe(true); });
    expect([leave, tabs.side, tabs.sideOpenings]).toEqual([null, third, sideOpenings]);
  });
});

/** `setSide` alone writes what is beside the shown tab, and `navigate` its address, so naming that tab writes nothing. */
const unavailable = async () => ({ ok: false, reason: 'unavailable' }) as const;
describe.each<[string, Host]>([['full addresses', {}], ['short addresses', { addressMode: 'state', addressStates: { put: unavailable, open: unavailable } }]])('the shown tab named by a tab command with %s (#4523)', (_mode, host) => {
  type Command = (tab: string, href: string, side: PaneScreen[], onWritten: () => void) => boolean;
  const commands: [string, Command][] = [
    ['activate', (tab, href, side, onWritten) => tabs.activate(tab, href, side, { onWritten })],
    ['activate in place', (tab, href, side, onWritten) => tabs.activate(tab, href, side, { replace: true, onWritten })],
    ['open', (tab, href, side, onWritten) => tabs.open(tab, href, { side, onWritten })],
  ];
  const hrefs: [string, () => string][] = [['its address', () => left().url], ['the address in the address bar', here], ['another address', () => '/mars/first?v=1&q=y'], ['another menu', () => '/mars/second']];

  it.each(commands.flatMap(([name, command]) => hrefs.map(([where, href]) => [name, where, command, href] as const)))('writes nothing and asks nothing for `%s` at %s', (_name, _where, command, href) => {
    open('/mars/first?v=1&q=x', third, host);
    dirty('left');
    dirty('right');
    act(() => { left().pageNavigation.requestReturn(left().url); });
    const { visit } = left(), onWritten = vi.fn();
    const look = () => [here(), left().url, window.history.length, window.history.state as unknown, tabs.side, tabs.sideOpenings, shown.left!.draft, shown.right!.draft, leave];
    const before = look();
    for (const side of [[third], [second], []]) act(() => { expect(command(tabs.tab, href(), side, onWritten)).toBe(false); });
    expect([look(), visit.isCurrent(), discarded.mock.calls, onWritten.mock.calls]).toEqual([before, true, [], []]);
    expect(left().pageNavigation.consume(left().pathname)).toBe('return');
  });

  it.each(commands)('leaves the tab as it is when the discard already brought it forward (%s)', (_name, command) => {
    open('/mars/first?v=1', third, host);
    dirty('right');
    let brought: boolean | undefined;
    guardOptions = { onDiscard: () => { flushSync(() => shown.right!.setDraft('')); brought = tabs.activate('b', '/mars/second'); } };
    const onWritten = vi.fn();
    act(() => { expect(command('b', '/mars/third', [second], onWritten)).toBe(false); });
    act(() => leave!.confirm());
    expect([brought, tabs.tab, left().url, tabs.side, onWritten.mock.calls]).toEqual([true, 'b', '/mars/second', null, []]);
  });

  // The board has no menu, but its entry is still the tab's: a host that brings the tab's screens back has the two ways of the shown tab.
  it('shows the screens of the shown tab again over an address without a menu as one Back step', async () => {
    window.history.replaceState(null, '', '/board');
    load(host);
    const { length } = window.history, { tab } = tabs;
    act(() => { left().navigate('/mars/first?v=1&q=x'); expect(tabs.setSide(third, { replace: true })).toBe(true); });
    expect([tabs.tab, left().url, tabs.side, window.history.length]).toEqual([tab, '/mars/first?v=1&q=x', third, length + 1]);
    await go(-1);
    expect([here(), tabs.side]).toEqual(['/board', null]);
  });
});

it.each([['a side write', () => tabs.setSide(second)], ['another tab', () => tabs.activate('b', '/mars/second')], ['a link', () => left().navigate('/mars/second')], ['Back', () => window.history.back()]])('drops nothing for an answer given after the session was replaced, before it is drawn (%s) (#4523)', async (_name, move) => {
  let current = session;
  const listeners = new Set<() => void>();
  window.history.replaceState(null, '', '/mars/first?v=1');
  load({ adapter: testAdapter({ session: () => current, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }) });
  act(() => { tabs.setSide(third); });
  dirty('left');
  dirty('right');
  await settle(() => { move(); });
  const { confirm } = leave!, before = [here(), window.history.length];
  act(() => {
    current = testSession(['platform:view'], { user: { id: 'other' } });
    listeners.forEach(listener => listener());
    confirm();
    expect(discarded.mock.calls).toEqual([]);
  });
  expect([here(), window.history.length]).toEqual(before);
});

const undo = () => settle(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true })); });

describe('a write belongs to the screen it was made on (#4523)', () => {
  type Late = [string, (onWritten: () => void) => boolean | undefined, PaneScreen | null];
  it.each<Late>([
    ['a page write of a screen just replaced', onWritten => { const old = right(); tabs.setSide(second); old.setPage({ q: 'late' }, { onWritten }); return false; }, second],
    ['a menu move of a screen just replaced', () => { const old = right(); tabs.setSide(second); return old.navigate('/mars/hiding'); }, second],
    ['a page write of a screen just closed', onWritten => { const old = right(); tabs.setSide(null); old.setPage({ q: 'late' }, { onWritten }); return false; }, null],
    ['a page write after another tab with an equal screen came forward', onWritten => { const old = right(); tabs.activate('b', '/mars/first?v=1', [third]); old.setPage({ q: 'late' }, { onWritten }); return false; }, third],
    ['a host write kept from another tab', onWritten => { const { setSide } = tabs; tabs.activate('b', '/mars/first?v=1', [third]); return setSide(second, { onWritten }); }, third],
    ['a move whose run brings another tab forward', () => right().navigate('/mars/third?q=late', { run: () => tabs.activate('b', '/mars/first?v=1', [third]) }), third],
    ['a host write after the first screen left for the board', onWritten => { const { setSide } = tabs; left().navigate('/board'); return setSide(second, { onWritten }); }, null],
  ])('refuses %s', (_name, write, after) => {
    open();
    const { length } = window.history;
    const onWritten = vi.fn();
    let written: boolean | undefined;
    act(() => { written = write(onWritten); });
    expect([written, onWritten.mock.calls.length, window.history.length - length, tabs.side]).toEqual([false, 0, 1, after]);
  });

  it('refuses a side screen beside an address without a menu', () => {
    window.history.replaceState(null, '', '/board');
    load();
    let written: boolean | undefined;
    act(() => { written = tabs.setSide(third); });
    expect([written, tabs.side]).toEqual([false, null]);
  });

  it('lands beside whatever the first screen shows when only that one moved', () => {
    open();
    const { setSide } = tabs;
    let written: boolean | undefined;
    act(() => { left().navigate('/mars/hiding'); written = setSide(second); });
    expect([written, here(), tabs.side]).toEqual([true, '/mars/hiding', second]);
  });

  it('keeps a page write whose screen only changed its own conditions, on top of them', () => {
    open();
    const { setPage } = right();
    act(() => { right().setGlobal({ scopeId: 'S1' }); });
    act(() => { right().setPage({ t: 'two' }); });
    act(() => { setPage({ q: 'late' }); });
    expect([right().global.scopeId, right().pageParam('t'), right().pageParam('q')]).toEqual(['S1', 'two', 'late']);
  });

  it('puts a page write on top of what the host just wrote in the same screen', () => {
    open();
    const { setPage } = right();
    act(() => { tabs.setSide({ ...third, query: '?v=1&q=host' }); setPage({ t: 'late' }); });
    expect([right().pageParam('q'), right().pageParam('t')]).toEqual(['host', 'late']);
  });

  it('refuses a page write of the first screen kept from another tab at the same address, and reads nothing for it', () => {
    open();
    const { setPage } = left(), { pageParamsNow } = shown.left!, onWritten = vi.fn();
    expect(pageParamsNow!('q')).toEqual([]);
    act(() => { tabs.activate('b', '/mars/first?v=1', [third]); });
    act(() => { setPage({ q: 'late' }, { onWritten }); });
    expect([here(), onWritten.mock.calls.length, pageParamsNow!('q')]).toEqual(['/mars/first?v=1', 0, null]);
  });

  it('writes again after the browser refused one side step', () => {
    open();
    vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
    expect(() => act(() => { right().setPage({ q: 'lost' }); })).toThrow('rate');
    act(() => { right().setPage({ t: 'kept' }); });
    expect([right().pageParam('q'), right().pageParam('t')]).toEqual([null, 'kept']);
  });

  it('lands after the discard it asked for rewrote the side screen', () => {
    guardOptions = { onDiscard: () => right().setPage({ q: null }, { replace: true }) };
    open('/mars/first?v=1', { ...third, query: '?v=1&q=draft' });
    dirty('right');
    act(() => { tabs.setSide(second); });
    act(() => leave!.confirm());
    expect(tabs.side).toEqual(second);
  });

  it.each([true, false])('asks the host before a menu move in the side screen, unsaved input %s', async held => {
    open();
    if (held) dirty('right');
    const run = vi.fn(() => false);
    let moved: boolean | undefined;
    act(() => { moved = right().navigate('/mars/second', { run }); });
    if (held) {
      expect(run).not.toHaveBeenCalled();
      act(() => leave!.confirm());
    }
    expect([moved, run.mock.calls.length, tabs.side]).toEqual([false, 1, third]);
  });

  it('names the menu that takes the asking screen\'s place when both screens change', () => {
    open();
    dirty('right');
    act(() => { tabs.activate('b', '/mars/hiding', [second]); });
    expect(leave!.destination).toEqual({ ko: 'second', en: 'second' });
  });
});

describe('what a change of only the side screen leaves alone (#4523)', () => {
  const selected = '/mars/selecting?v=1&q=A';
  type Move = [name: string, move: () => void | Promise<void>];
  const refuse = () => false;
  const moves: Move[] = [
    ['open', () => { act(() => { tabs.setSide(null, { replace: true }); }); act(() => { tabs.setSide(second); }); }],
    ['replace as a step', () => act(() => { tabs.setSide(second); })],
    ['replace in place', () => act(() => { tabs.setSide(second, { replace: true }); })],
    ['close', () => act(() => { tabs.setSide(null); })],
    ['its page write', () => act(() => { right().setPage({ t: 'one' }); })],
    ['its settled default', () => act(() => { right().setPage({ t: 'one' }, { replace: true }); })],
    ['its Scope change', () => act(() => { right().setGlobal({ scopeId: 'S1' }); })],
    ['its menu move', () => act(() => { right().navigate('/mars/second'); })],
    ['a refused menu move', () => act(() => { right().navigate('/mars/second', { run: refuse }); })],
    ['a repeated write', () => act(() => { tabs.setSide(third); })],
    ['a held close that stays', () => { dirty('right'); act(() => { tabs.setSide(null); }); act(() => leave!.cancel()); }],
    ['a held close that leaves', () => { dirty('right'); act(() => { tabs.setSide(null); }); act(() => leave!.confirm()); }],
    ['a held Back that leaves', async () => { act(() => { tabs.setSide(second); }); dirty('right'); await go(-1); await settle(() => leave!.confirm()); }],
    ['Back', async () => { act(() => { tabs.setSide(second); }); await go(-1); }],
    ['Back and Forward', async () => { act(() => { tabs.setSide(second); }); await go(-1); await go(1); }],
    ['Back to a step that a replace made equal', async () => { act(() => { tabs.setSide(second); }); act(() => { tabs.setSide(third, { replace: true }); }); await go(-1); }],
    ['Back to no side screen after it was closed in place', async () => { act(() => { tabs.setSide(null, { replace: true }); }); await go(-1); }],
  ];
  it.each(moves)('%s: fragment, page values, focus request, visit, and undo of the last selection', async (_name, move) => {
    window.history.replaceState(null, '', '/mars/selecting?v=1');
    load();
    act(() => { left().setPage({ q: 'A' }); });
    window.history.replaceState(window.history.state, '', window.location.href + '#section');
    act(() => { tabs.setSide(third); });
    const { visit } = left();
    act(() => { left().pageNavigation.requestReturn(selected); });
    const address = window.location.href;
    expect(window.location.hash).toBe('#section');

    await move();
    expect([window.location.href, left().url, left().pageParam('q')]).toEqual([address, selected, 'A']);
    expect([visit.isCurrent(), left().pageNavigation.consume('/mars/selecting')]).toEqual([true, 'return']);

    const beside = tabs.side;
    await undo();
    expect([left().pageParam('q'), tabs.side]).toEqual([null, beside]);
  });

  it('arrives where the person agreed to go when the browser refuses to replay a confirmed Back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    open('/mars/selecting?v=1&q=A#section');
    act(() => { tabs.setSide(second); });
    dirty('right');
    await go(-1);
    const { visit } = left();
    vi.spyOn(window.history, 'go').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
    act(() => leave!.confirm());
    expect([here(), window.location.hash, left().url, tabs.side, visit.isCurrent()]).toEqual([selected, '', selected, third, false]);
  });

  it.each([
    ['Back to where the person agreed to go', -1, null, [[-2]]],
    ['Forward to an entry that is no longer there', 1, 'rescued', []],
  ])('confirms %s though the discard wrote a step of its own', async (_name, delta, q, calls) => {
    guardOptions = { onDiscard: () => right().setPage({ q: 'rescued' }) };
    open();
    act(() => { right().navigate('/mars/second'); });
    if (delta === 1) await go(-1);
    dirty('right');
    await go(delta);
    const move = vi.spyOn(window.history, 'go');
    await settle(() => leave!.confirm());
    expect([right().route?.menu.id, right().pageParam('q'), leave, move.mock.calls]).toEqual(['third', q, null, calls]);
  });

  it('takes selections back one at a time through side steps, and Back returns what was undone', async () => {
    open('/mars/selecting?v=1');
    act(() => { left().setPage({ q: 'A' }); });
    act(() => { right().setPage({ t: 'one' }); });
    act(() => { left().setPage({ q: 'B' }); });
    act(() => { right().setPage({ t: 'two' }); });
    const values = () => [left().pageParam('q'), right().pageParam('t')];
    await undo();
    expect(values()).toEqual(['A', 'two']);
    await undo();
    expect(values()).toEqual([null, 'two']);
    await undo();
    expect(values()).toEqual([null, 'two']);
    await go(-1);
    expect(values()).toEqual(['A', 'two']);
    await go(-1);
    expect(values()).toEqual(['B', 'two']);
  });

  it('starts a new visit when Back changes the first screen as well', async () => {
    open('/mars/selecting?v=1');
    act(() => { right().setPage({ t: 'one' }); });
    act(() => { left().setPage({ q: 'A' }); });
    const { visit } = left();
    await go(-2);
    expect([left().pageParam('q'), right().pageParam('t'), visit.isCurrent()]).toEqual([null, null, false]);
  });

  it('reads a stamp with a missing screen as no stamp', () => {
    const side: PaneScreen[] = [third];
    side[2] = second;
    window.history.replaceState({ apIdx: 0, apTab: { v: 1, owner, tab: 'a', side } }, '', '/mars/first?v=1');
    load();
    expect(tabs.side).toBeNull();
  });
});

describe('history that moves under a write (#4523)', () => {
  const reported = vi.fn();
  const host = { adapter: testAdapter({ session: () => session, reportClientError: reported }) };
  const names = () => reported.mock.calls.map(([error]) => (error as { name: string }).name);
  beforeEach(() => { reported.mockClear(); });
  const firstReplaced = () => { flushSync(() => { left().navigate('/mars/hiding', { replace: true }); }); };
  const reopened = () => {
    flushSync(() => { tabs.setSide(null, { replace: true }); });
    flushSync(() => { tabs.setSide({ ...third, query: '?v=1&q=new' }, { replace: true }); });
  };
  type Writer = (options: { canWrite: () => boolean; onWritten: () => void }) => boolean | void;
  type Row = [write: string, moved: string, writer: Writer, move: () => void, address: string, side: PaneScreen, steps: number];
  const firstPage: Writer = options => left().setPage({ q: 'late' }, options);
  const sidePage: Writer = options => right().setPage({ q: 'late' }, options);
  const rows: Row[] = [
    ['a page write of the first screen', 'another menu took its place', firstPage, firstReplaced, '/mars/hiding', third, 0],
    ['a page write of the side screen', 'the same menu was opened anew', sidePage, reopened, '/mars/first?v=1', { ...third, query: '?v=1&q=new' }, 0],
    ['a page write of the side screen', 'the host wrote the same', sidePage, () => { tabs.setSide({ ...third, query: '?v=1&q=late' }); }, '/mars/first?v=1', { ...third, query: '?v=1&q=late' }, 1],
  ];

  it.each<Row>([
    ...rows,
    ['a menu move of the side screen', 'the host wrote the same', ({ canWrite }) => right().navigate('/mars/second', { run: canWrite }), () => { tabs.setSide(second); }, '/mars/first?v=1', second, 1],
    ['a link of the first screen', 'the side screen moved', ({ canWrite }) => left().navigate('/mars/second', { run: canWrite }), () => { right().setPage({ q: 'one' }); }, '/mars/first?v=1', { ...third, query: '?v=1&q=one' }, 1],
  ])('refuses %s when %s in its last check, and says so', (_write, _moved, writer, move, address, side, steps) => {
    open('/mars/first?v=1', third, host);
    const { length } = window.history, onWritten = vi.fn();
    let written: boolean | void = undefined;
    act(() => { written = writer({ canWrite: () => { move(); return true; }, onWritten }); });
    expect([here(), tabs.side, window.history.length - length, written ?? false, onWritten.mock.calls.length, names()])
      .toEqual([address, side, steps, false, 0, ['NavMovedUnderWrite']]);
  });

  it.each(rows)('refuses %s when %s in the discard it asked for, and says so', (_write, _moved, writer, move, address, side, steps) => {
    const at = writer === firstPage ? 'left' : 'right';
    guardOptions = { leaves: 'address', onDiscard: () => { flushSync(() => shown[at]!.setDraft('')); move(); } };
    open('/mars/first?v=1', third, host);
    dirty(at);
    const { length } = window.history, onWritten = vi.fn(), canWrite = vi.fn(() => true);
    act(() => { writer({ canWrite, onWritten }); });
    expect([leave !== null, names()]).toEqual([true, []]);
    act(() => leave!.confirm());
    expect([here(), tabs.side, window.history.length - length, leave, canWrite.mock.calls.length, onWritten.mock.calls.length, names()])
      .toEqual([address, side, steps, null, 0, 0, ['NavMovedUnderWrite']]);
  });
});

describe('what counts as a move under a write (#4523)', () => {
  const reported = vi.fn();
  const adapter = testAdapter({ session: () => session, reportClientError: reported });
  const unavailable = async () => ({ ok: false, reason: 'unavailable' }) as const;
  const filled = (id: string) => createRegistry({
    spaces: registry.spaces, groups: registry.groups,
    menus: registry.menus.map(menu => (menu.id === id ? { ...menu, context: { ...noContext, time: 'apply' as const }, defaultPeriodHours: 1 } : menu)),
  });
  const retired = createRegistry({
    spaces: [testSpace({ homeMenuId: 'third' })], groups: registry.groups,
    menus: registry.menus.filter(({ id }) => id !== 'first').map(menu => ({ ...menu, primary: menu.id === 'third' })), retiredMenus: [{ id: 'first', successor: 'third' }],
  });
  const tree = (host: Host) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs {...host}><Frame /></PlatformProvider></I18nProvider>;
  beforeEach(() => { reported.mockClear(); });

  it.each<[string, Host]>([
    ['spelled the address anew', { addressMode: 'state', addressStates: { put: unavailable, open: unavailable } }],
    ['filled in the default period', { registry: filled('first') }],
    ['gave the menu that is shown a successor', { registry: retired }],
  ])('follows a link though what its host committed %s', (_name, host) => {
    window.history.replaceState(null, '', '/mars/first?q=one');
    const view = render(tree({}));
    const before = here();
    let moved: boolean | undefined, between = '';
    act(() => { moved = left().navigate('/mars/second', { run: () => { flushSync(() => view.rerender(tree(host))); between = here(); return true; } }); });
    expect(between).not.toBe(before);
    expect([moved, left().route?.menu.id, reported.mock.calls]).toEqual([true, 'second', []]);
  });

  it('follows a link though what its host committed filled in the default period of the side screen', () => {
    window.history.replaceState({ apTab: { v: 1, owner, tab: 'a', side: [third] } }, '', '/mars/first?v=1');
    const view = render(tree({}));
    let moved: boolean | undefined, between: string | null = null;
    act(() => { moved = left().navigate('/mars/second', { run: () => { flushSync(() => view.rerender(tree({ registry: filled('third') }))); between = right().global.from; return true; } }); });
    expect(between).not.toBeNull();
    expect([moved, left().route?.menu.id, reported.mock.calls]).toEqual([true, 'second', []]);
  });

  it('refuses a link when its host opened an entry that reads the same, at a boundary without entry state', () => {
    window.history.replaceState(null, '', '/mars/first');
    const { readState: _state, ...location } = createBrowserLocation();
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} location={location}><Probe at="left" /></PlatformProvider></I18nProvider>);
    const { length } = window.history;
    let moved: boolean | undefined, nested: boolean | undefined;
    act(() => { moved = left().navigate('/mars/second', { run: () => { nested = left().navigate('/mars/first?'); return true; } }); });
    expect([nested, window.history.length, moved, here(), reported.mock.calls.length]).toEqual([true, length + 1, false, '/mars/first', 1]);
  });

  it.each<[string, () => object, (legacy: unknown) => boolean]>([
    ['a BigInt', () => ({ legacy: 1n }), legacy => legacy === 1n],
    ['a cycle', () => { const state: Record<string, unknown> = {}; state.legacy = state; return state; }, legacy => (legacy as { legacy: unknown }).legacy === legacy],
  ])('leaves an entry whose state holds %s of another script, and keeps that state', async (_name, foreign, kept) => {
    window.history.replaceState(foreign(), '', '/mars/first?v=1');
    render(tree({}));
    let moved: boolean | undefined;
    act(() => { moved = left().navigate('/mars/second'); });
    expect([moved, here(), left().route?.menu.id]).toEqual([true, '/mars/second', 'second']);
    act(() => { tabs.setSide(third); });
    expect([right().route?.menu.id, reported.mock.calls]).toEqual(['third', []]);
    await go(-2);
    expect(left().route?.menu.id).toBe('first');
    expect(kept((window.history.state as { legacy?: unknown }).legacy)).toBe(true);
  });

  it('follows a link though the browser dropped the move of its host', () => {
    window.history.replaceState(null, '', '/mars/first?v=1');
    render(tree({}));
    let moved: boolean | undefined;
    act(() => { moved = left().navigate('/mars/second', { run: () => {
      vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
      left().navigate('/mars/third');
      return true;
    } }); });
    expect([moved, here(), reported.mock.calls]).toEqual([true, '/mars/second', []]);
  });

  it.each([['left', true], ['left', false], ['right', true], ['right', false]] as const)('keeps the focus that a move from the check of a write asked for (%s, the check answers %s)', (at, answer) => {
    open('/mars/first?v=1', third, { adapter });
    const go = () => shown[at]!.platform;
    let moved: boolean | undefined;
    act(() => { moved = go().navigate('/mars/hiding', { run: () => { flushSync(() => { go().navigate('/mars/second', { focus: 'page' }); }); return answer; } }); });
    expect([moved, go().route?.menu.id, go().pageNavigation.consume('/mars/second')]).toEqual([false, 'second', 'page']);
    expect(reported.mock.calls.map(([error]) => (error as { name: string }).name)).toEqual(['NavMovedUnderWrite']);
  });

  it('refuses a link when its host arrives at another entry', () => {
    window.history.replaceState(null, '', '/mars/first?v=1');
    render(tree({}));
    let moved: boolean | undefined;
    act(() => { moved = left().navigate('/mars/second', { run: () => {
      window.history.replaceState(null, '', '/mars/third?v=1');
      window.dispatchEvent(new PopStateEvent('popstate'));
      return true;
    } }); });
    expect([moved, left().route?.menu.id, reported.mock.calls.length]).toEqual([false, 'third', 1]);
  });

  it.each([
    ['left', 'link'], ['left', 'page'], ['right', 'link'], ['right', 'page'],
  ] as const)('drops the focus request that was waiting when the check of a write says no (%s %s)', (at, write) => {
    open('/mars/first?v=1', third, { adapter });
    const go = () => shown[at]!.platform;
    act(() => { go().navigate('/mars/second', { focus: 'page' }); });
    act(() => { if (write === 'link') go().navigate('/mars/hiding', { run: () => false }); else go().setPage({ q: 'x' }, { canWrite: () => false }); });
    expect([go().route?.menu.id, go().pageNavigation.consume('/mars/second'), reported.mock.calls]).toEqual(['second', null, []]);
  });
});

it('takes no selection back in the tab that the discard of its own question brought forward (#4523)', async () => {
  guardOptions = { leaves: 'address', onDiscard: () => { flushSync(() => shown.left!.setDraft('')); tabs.activate('b', '/mars/second'); } };
  open('/mars/selecting?v=1');
  act(() => { left().setPage({ q: 'A' }); });
  act(() => { right().setPage({ t: 'one' }); });
  dirty('left');
  await undo();
  expect(leave).not.toBeNull();
  await settle(() => leave!.confirm());
  expect([tabs.screenKey, here()]).toEqual(['b', '/mars/second']);
});

it('writes a side step by the address its host committed on the way (#4523)', () => {
  const unavailable = async () => ({ ok: false, reason: 'unavailable' }) as const;
  const logical = '/mars/first?v=1&q=x', adapter = testAdapter({ session: () => session });
  const tree = (host: Host) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs {...host}><Frame /></PlatformProvider></I18nProvider>;
  const short: Host = { addressMode: 'state', addressStates: { put: unavailable, open: unavailable } };
  window.history.replaceState({ apAddr: { v: 1, href: logical }, apAddrOwner: owner, apTab: { v: 1, owner, tab: 'a', side: [third] } }, '', '/mars/first?s=' + addressStateId(logical));
  const view = render(tree({}));
  let moved: boolean | undefined;
  act(() => { moved = right().navigate('/mars/second', { run: () => { flushSync(() => view.rerender(tree(short))); return true; } }); });
  expect([moved, tabs.side, here()]).toEqual([true, second, '/mars/first?s=' + addressStateId(logical)]);
  // What the entry opens by where the browser's own store of short addresses is gone.
  expect(window.history.state).toMatchObject({ apAddr: { href: logical } });
});

it('arrives at the first screen again when Back leaves its tab, though both entries show one step of it (#4523)', async () => {
  // An entry that an older version numbered says no tab, so it belongs to the tab a document opens on.
  window.history.replaceState({ apIdx: 0, apSeg: 's' }, '', '/mars/first?v=1');
  const view = load();
  act(() => { tabs.setSide(third); });
  act(() => { tabs.activate('b', '/mars/second'); });
  view.unmount();
  load();
  await go(-1);
  expect([tabs.screenKey, here(), tabs.side]).toEqual(['a', '/mars/first?v=1', third]);
  const before = arrived;
  expect(before).not.toBeNull();
  await go(-1);
  expect([tabs.screenKey, here(), tabs.side, arrived === before]).toEqual(['', '/mars/first?v=1', null, false]);
});

it('keeps the neighbour side screen when a discard handler closes the first one while a confirmed setSide waits (2.1)', async () => {
  const hiding: PaneScreen = { menuId: 'hiding', params: {}, query: '' };
  window.history.replaceState({ apIdx: 0, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: [third, { ...second, id: 'b' }] } }, '', '/mars/first?v=1');
  guardOptions = { onDiscard: () => { flushSync(() => shown.right!.setDraft('')); tabs.setSide(null); } };
  load();
  expect(tabs.side).toEqual(third);
  dirty('right');
  act(() => { tabs.setSide(hiding); });
  expect(leave).not.toBeNull();
  await settle(() => leave!.confirm());
  expect(leave).toBeNull();
  expect(tabs.side).toEqual(second);
  const saved = stamped() as (PaneScreen & { id?: string })[];
  expect(saved).toHaveLength(2);
  expect(saved[0]).toEqual({ ...second, id: 'b' });
  expect(saved[1]).toEqual({ ...hiding, id: expect.any(String) });
  expect(saved[1]?.id).not.toBe('b');
});

describe('multiple side screens by id (round B, #4523)', () => {
  const hiding: PaneScreen = { menuId: 'hiding', params: {}, query: '' };
  type MultiProbe = { platform: ReturnType<typeof useHostPlatform>; draft: string; setDraft: (v: string) => void; note: string; setNote: (v: string) => void };

  function mountMulti(initialSides: (PaneScreen & { id?: string })[], extra?: { adapter?: ReturnType<typeof testAdapter>; pin?: readonly string[] }) {
    window.history.replaceState({ apIdx: 0, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: initialSides } }, '', '/mars/first?v=1');
    const probes: Record<string, MultiProbe> = {};
    const renders: Record<string, number> = {};
    let mainTabsApi!: MainTabs;
    let hostTabs!: ReturnType<typeof useMainTab>;
    let req: LeaveRequest | null = null;
    let guardOpts: Record<string, UnsavedGuardOptions> = {};
    const disc = vi.fn();

    function Slot({ slotId }: { slotId: string }) {
      renders[slotId] = (renders[slotId] ?? 0) + 1;
      const [draft, setDraft] = useState('');
      const [note, setNote] = useState('');
      const opts = guardOpts[slotId] ?? {};
      useUnsavedGuard(draft !== '', { ...opts, onDiscard: () => { opts.onDiscard?.(); disc(slotId); } });
      probes[slotId] = { platform: useHostPlatform(), draft, setDraft, note, setNote };
      return null;
    }

    function Observer() {
      mainTabsApi = useContext(MainTabContext)!;
      hostTabs = useMainTab();
      req = useLeaveRequest();
      return null;
    }

    function Host({ tick = 0 }: { tick?: number }) {
      void tick;
      const ids = extra?.pin ?? initialSides.map((s, i) => s.id ?? (i === 0 ? 'side' : `side-${i + 1}`));
      return <>
        <Observer />
        <Slot slotId="main" />
        {ids.map(id => (
          <SideScreenProvider key={id} side={id} onLeave={onLeave}><Slot slotId={id} /></SideScreenProvider>
        ))}
      </>;
    }

    const adapter = extra?.adapter ?? testAdapter({ session: () => session });
    const tree = (tick = 0) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs><Host tick={tick} /></PlatformProvider></I18nProvider>;
    const view = render(tree(0));
    return {
      view,
      rerender: (tick: number) => view.rerender(tree(tick)),
      probes,
      renders,
      tabs: () => hostTabs,
      mainTabs: () => mainTabsApi,
      leave: () => req,
      discarded: disc,
      setGuardOptions: (id: string, opts: UnsavedGuardOptions) => { guardOpts = { ...guardOpts, [id]: opts }; },
      closeId: (id: string) => mainTabsApi.writeSide(hostTabs.screenKey, { do: 'close', id }, { kind: 'navigate' }),
    };
  }

  it('keeps untouched side screen objects and render counts across an edit of the 2nd and Back (2.5)', async () => {
    const m = mountMulti([third, { ...second, id: 'b' }, { ...hiding, id: 'c' }]);
    const before = m.tabs().sides;
    expect(before.map(s => s.id)).toEqual(['side', 'b', 'c']);
    const rSide = m.renders.side!, rC = m.renders.c!;

    act(() => { m.probes.b!.platform.setPage({ q: 'edited' }); });
    const afterEdit = m.tabs().sides;
    expect(afterEdit[0]).toBe(before[0]);
    expect(afterEdit[2]).toBe(before[2]);
    expect(afterEdit[1]).not.toBe(before[1]);
    expect(m.renders.side).toBe(rSide);
    expect(m.renders.c).toBe(rC);

    await go(-1);
    const afterBack = m.tabs().sides;
    expect(afterBack[0]).toBe(before[0]);
    expect(afterBack[2]).toBe(before[2]);
    expect(m.renders.side).toBe(rSide);
    expect(m.renders.c).toBe(rC);
  });

  it('guards only the dirty side id: closing the 1st does not ask, closing or Back dropping the 2nd asks once, unrelated render keeps the question, reorder does not ask', async () => {
    const m = mountMulti([third, { ...second, id: 'b' }]);
    act(() => { m.probes.b!.setDraft('dirty-b'); });

    // Closing the 1st does not ask.
    act(() => { expect(m.closeId('side')).toBe(true); });
    expect([m.leave(), m.tabs().sides.map(s => s.id)]).toEqual([null, ['b']]);

    // Closing the 2nd asks once.
    act(() => { expect(m.closeId('b')).toBe(false); });
    const firstQuestion = m.leave();
    expect(firstQuestion).not.toBeNull();

    // Unrelated render keeps the open question.
    act(() => { m.rerender(1); });
    expect(m.leave()).toBe(firstQuestion);
    act(() => firstQuestion!.cancel());
    expect(m.leave()).toBeNull();

    // Back that drops the 2nd asks once.
    const m2 = (() => {
      cleanup();
      const inst = mountMulti([third]);
      act(() => {
        inst.mainTabs().writeSide(inst.tabs().screenKey, { do: 'open', over: null, screen: second }, { kind: 'navigate', opens: true });
      });
      return inst;
    })();
    const secondId = m2.tabs().sides[1]!.id;
    // Mount a provider for the newly opened id by using a fresh render with pin.
    expect(secondId).not.toBe('side');

    cleanup();
    window.history.replaceState({ apIdx: 0, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: [third] } }, '', '/mars/first?v=1');
    window.history.pushState({ apIdx: 1, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: [third, { ...second, id: 'b' }] } }, '', '/mars/first?v=1');
    const m3 = (() => {
      const probes: Record<string, MultiProbe> = {};
      let req: LeaveRequest | null = null;
      function Slot({ slotId }: { slotId: string }) {
        const [draft, setDraft] = useState('');
        const [note, setNote] = useState('');
        useUnsavedGuard(draft !== '');
        probes[slotId] = { platform: useHostPlatform(), draft, setDraft, note, setNote };
        return null;
      }
      function Host() {
        req = useLeaveRequest();
        return <><Slot slotId="main" /><SideScreenProvider side="side" onLeave={onLeave}><Slot slotId="side" /></SideScreenProvider><SideScreenProvider side="b" onLeave={onLeave}><Slot slotId="b" /></SideScreenProvider></>;
      }
      render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Host /></PlatformProvider></I18nProvider>);
      return { probes, leave: () => req };
    })();
    act(() => { m3.probes.b!.setDraft('dirty-b'); });
    await go(-1);
    expect(m3.leave()).not.toBeNull();
    act(() => m3.leave()!.cancel());
    expect(m3.leave()).toBeNull();

    // Back to a reorder of the same ids does not ask.
    cleanup();
    window.history.replaceState({ apIdx: 0, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: [{ ...second, id: 'b' }, { ...third, id: 'side' }] } }, '', '/mars/first?v=1');
    window.history.pushState({ apIdx: 1, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: [third, { ...second, id: 'b' }] } }, '', '/mars/first?v=1');
    const m4 = (() => {
      const probes: Record<string, MultiProbe> = {};
      let req: LeaveRequest | null = null;
      let hostTabs!: ReturnType<typeof useMainTab>;
      function Slot({ slotId }: { slotId: string }) {
        const [draft, setDraft] = useState('');
        const [note, setNote] = useState('');
        useUnsavedGuard(draft !== '');
        probes[slotId] = { platform: useHostPlatform(), draft, setDraft, note, setNote };
        return null;
      }
      function Host() {
        hostTabs = useMainTab();
        req = useLeaveRequest();
        return <><Slot slotId="main" /><SideScreenProvider side="side" onLeave={onLeave}><Slot slotId="side" /></SideScreenProvider><SideScreenProvider side="b" onLeave={onLeave}><Slot slotId="b" /></SideScreenProvider></>;
      }
      render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Host /></PlatformProvider></I18nProvider>);
      return { probes, leave: () => req, tabs: () => hostTabs };
    })();
    act(() => { m4.probes.b!.setDraft('dirty-b'); });
    await go(-1);
    expect(m4.leave()).toBeNull();
    expect(m4.tabs().sides.map(s => s.id)).toEqual(['b', 'side']);
  });

  it('2.3 (a): closing the 1st while a question about the 2nd is open drops the question and keeps the 2nd and its input', () => {
    const m = mountMulti([third, { ...second, id: 'b' }]);
    act(() => { m.probes.b!.setDraft('dirty-b'); });
    act(() => { m.probes.b!.platform.navigate('/mars/hiding'); });
    expect(m.leave()).not.toBeNull();
    act(() => { expect(m.closeId('side')).toBe(true); });
    expect(m.leave()).toBeNull();
    expect(m.tabs().sides.map(s => [s.id, s.screen.menuId])).toEqual([['b', 'second']]);
    expect(m.probes.b!.draft).toBe('dirty-b');
  });

  it('2.3 (b): discard handler of the 2nd closes the 1st; navigate of the 2nd lands under its own id and the 1st stays closed in the written entry', () => {
    const m = mountMulti([third, { ...second, id: 'b' }]);
    m.setGuardOptions('b', { onDiscard: () => { flushSync(() => m.probes.b!.setDraft('')); m.closeId('side'); } });
    act(() => { m.probes.b!.setDraft('dirty-b'); });
    act(() => { m.probes.b!.platform.navigate('/mars/hiding'); });
    expect(m.leave()).not.toBeNull();
    act(() => { m.leave()!.confirm(); });
    expect(m.leave()).toBeNull();
    expect(m.tabs().sides.map(s => [s.id, s.screen.menuId])).toEqual([['b', 'hiding']]);
    const saved = stamped() as (PaneScreen & { id?: string })[];
    expect(saved).toEqual([{ ...hiding, id: 'b' }]);
  });

  it('2.3 (c): discard handler of the 2nd closes the 1st; an amending write of the 2nd is refused with NavMovedUnderWrite', () => {
    const reported = vi.fn();
    const adapter = testAdapter({ session: () => session, reportClientError: reported });
    const m = mountMulti([third, { ...second, id: 'b' }], { adapter });
    m.setGuardOptions('b', { leaves: 'address', onDiscard: () => { flushSync(() => m.probes.b!.setDraft('')); m.closeId('side'); } });
    act(() => { m.probes.b!.setDraft('dirty-b'); });
    act(() => { m.probes.b!.platform.setPage({ q: 'amend' }); });
    expect(m.leave()).not.toBeNull();
    act(() => { m.leave()!.confirm(); });
    expect(m.leave()).toBeNull();
    expect(m.tabs().sides.map(s => [s.id, s.screen.query])).toEqual([['b', '']]);
    expect(reported.mock.calls.map(([e]) => (e as { name: string }).name)).toEqual(['NavMovedUnderWrite']);
  });

  it('2.3 (d): host run closes a neighbour; the write is refused with NavMovedUnderWrite', () => {
    const reported = vi.fn();
    const adapter = testAdapter({ session: () => session, reportClientError: reported });
    const m = mountMulti([third, { ...second, id: 'b' }], { adapter });
    let written: boolean | undefined;
    act(() => {
      written = m.probes.b!.platform.navigate('/mars/hiding', { run: () => { m.closeId('side'); return true; } });
    });
    expect(written).toBe(false);
    expect(m.tabs().sides.map(s => [s.id, s.screen.menuId])).toEqual([['b', 'second']]);
    expect(reported.mock.calls.map(([e]) => (e as { name: string }).name)).toEqual(['NavMovedUnderWrite']);
  });

  it('keeps component state separate for two side screens with the same menu when the first closes, uses id in paneId, and refuses late writes of closed or replaced ids (2.12)', () => {
    // Un-pinned SideScreenProvider shows the first; when 'side' closes and 'b' (same menu) moves up, React key changes so state does not leak.
    window.history.replaceState({ apIdx: 0, apSeg: 's', apTab: { v: 1, owner, tab: 'a', side: [third, { ...third, id: 'b' }] } }, '', '/mars/first?v=1');
    let unpinned!: { note: string; setNote: (v: string) => void; paneId: string | null };
    let hostTabs!: ReturnType<typeof useMainTab>;
    function StateProbe() {
      const [note, setNote] = useState('');
      const { paneId } = useHostPlatform();
      unpinned = { note, setNote, paneId };
      return null;
    }
    function UnpinnedHost() {
      hostTabs = useMainTab();
      return <SideScreenProvider onLeave={onLeave}><StateProbe /></SideScreenProvider>;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><UnpinnedHost /></PlatformProvider></I18nProvider>);
    expect(unpinned.paneId).toBe('side:');
    act(() => { unpinned.setNote('state-of-first'); });
    expect(unpinned.note).toBe('state-of-first');
    act(() => { hostTabs.setSide(null); });
    expect(unpinned.paneId).toBe('side::b');
    expect(unpinned.note).toBe('');

    // Two pinned providers: late write of closed id and of same id with another menu are refused.
    cleanup();
    const m = mountMulti([third, { ...third, id: 'b' }]);
    expect(m.probes.side!.platform.paneId).toBe('side:');
    expect(m.probes.b!.platform.paneId).toBe('side::b');
    const staleClosed = m.probes.side!.platform;
    act(() => { m.closeId('side'); });
    const onWrittenClosed = vi.fn();
    act(() => { staleClosed.setPage({ q: 'late' }, { onWritten: onWrittenClosed }); });
    expect(onWrittenClosed).not.toHaveBeenCalled();
    expect(m.tabs().sides).toEqual([{ id: 'b', screen: third }]);

    const staleReplaced = m.probes.b!.platform;
    act(() => { m.probes.b!.platform.navigate('/mars/second'); });
    expect(m.tabs().sides).toEqual([{ id: 'b', screen: second }]);
    const onWrittenReplaced = vi.fn();
    act(() => { staleReplaced.setPage({ q: 'late' }, { onWritten: onWrittenReplaced }); });
    expect(onWrittenReplaced).not.toHaveBeenCalled();
    expect(m.tabs().sides).toEqual([{ id: 'b', screen: second }]);
  });
});

describe('closing the first screen (#4523)', () => {
  it('asks before closing the first of two copies at the same address and accepts Back and Forward', async () => {
    open('/mars/first?v=1&q=same', { menuId: 'first', params: {}, query: '?v=1&q=same' });
    const id = tabs.sides[0]!.id;
    const previous = left().navigate;
    const length = history.length;
    dirty('left');
    act(() => { expect(tabs.closeFirst(id)).toBe(false); });
    expect(leave).not.toBeNull();
    act(() => { leave!.cancel(); });
    expect([tabs.first, tabs.sides[0]?.id, shown.left!.draft, history.length]).toEqual([undefined, id, 'typed left', length]);
    act(() => { tabs.closeFirst(id); });
    act(() => { leave!.confirm(); });
    expect([tabs.first, tabs.sides.length, history.length]).toEqual([id, 0, length + 1]);
    expect(previous('/mars/third')).toBe(false);
    act(() => { shown.left!.setDraft(''); }); // The fixture's Probe is outside the Shell outlet.
    await go(-1);
    expect([tabs.first, tabs.sides[0]?.id]).toEqual([undefined, id]);
    await go(1);
    expect([tabs.first, tabs.sides.length, here()]).toEqual([id, 0, '/mars/first?v=1&q=same']);
  });

  it.each(['host', 'browser'])('keeps both screens when the %s refuses the close', refusal => {
    open();
    const id = tabs.sides[0]!.id;
    const state = history.state;
    const onWritten = vi.fn();
    if (refusal === 'browser') vi.spyOn(history, 'pushState').mockImplementation(() => {});
    act(() => { expect(tabs.closeFirst(id, { onWritten, ...(refusal === 'host' && { run: () => false }) })).toBe(false); });
    expect([history.state, tabs.first, tabs.sides[0]?.id, here()]).toEqual([state, undefined, id, '/mars/first?v=1']);
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('closes first twice and restores each set of places on Back', async () => {
    open();
    act(() => { tabs.open('b', '/mars/first?v=1', { side: [{ id: 'side', screen: second }, { id: 'other', screen: third }] }); });
    act(() => { expect(tabs.closeFirst('side')).toBe(true); });
    expect([tabs.first, here(), tabs.sides.map(({ id }) => id)]).toEqual(['side', '/mars/second', ['other']]);
    act(() => { expect(tabs.closeFirst('other')).toBe(true); });
    expect([tabs.first, here(), tabs.sides.length]).toEqual(['other', '/mars/third', 0]);
    await go(-1);
    expect([tabs.first, tabs.sides.map(({ id }) => id)]).toEqual(['side', ['other']]);
    await go(-1);
    expect([tabs.first, tabs.sides.map(({ id }) => id)]).toEqual([undefined, ['side', 'other']]);
  });
});
