import { useState, type ComponentProps } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createBrowserLocation, createRegistry, useSessionDraft, useTabWork, useUnsavedGuard } from '../../index';
import { useHostPlatform, useLeaveRequest, useMainTab, useScreenIdentity, type LeaveRequest } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { originPosition } from '../return-origin';

const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, pageKeys: string[], extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys, group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, features, ...extra,
});
const declarations = {
  spaces: [testSpace({ homeMenuId: 'editor' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('editor', ['q'], { primary: true }), entry('other', []), entry('third', ['returnTo', 'focus']), entry('hiding', ['h'], { hiddenPageKeys: ['h'] }),
    entry('apply', ['q'], { query: { mode: 'apply' as const }, context: { ...noContext, time: 'apply' as const } })],
};
const registry = createRegistry(declarations);
/** The same menus with `third` declared another way. */
const registryWithThird = (extra: object) => createRegistry({ ...declarations, menus: declarations.menus.map(menu => menu.id === 'third' ? { ...menu, ...extra } : menu) });
const session = testSession(['platform:view']);
const side = [{ menuId: 'other', params: {}, query: '' }];

let platform: ReturnType<typeof useHostPlatform>;
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;
const asked = vi.fn();
/** Every screen key drawn, in order. */
let drawn: string[] = [];
let setDirty: (dirty: boolean) => void = () => {};
let identity = '';
let kept = '';
let setKept: (value: string) => void = () => {};
let keepWork: ((value: string, unsaved: boolean) => boolean) | null = null;
function Probe() {
  const [dirty, set] = useState(false);
  setDirty = set;
  useUnsavedGuard(dirty, { onRequest: asked });
  const work = useTabWork<string>();
  keepWork = work ? (value, unsaved) => work.keep(value, unsaved) : null;
  platform = useHostPlatform();
  leave = useLeaveRequest();
  identity = useScreenIdentity();
  [kept, setKept] = useSessionDraft('input', '');
  return null;
}
/** The part of a shell that shows the tabs. */
function Caller() {
  tabs = useMainTab();
  drawn.push(tabs.screenKey);
  return null;
}
/** Runs `move` and waits until the browser has delivered `pops` traversals, after the Provider has handled each. */
const traverse = (move: () => void, pops = 1) => act(() => new Promise<void>(resolve => {
  let left = pops;
  const onPop = () => { if (--left === 0) { window.removeEventListener('popstate', onPop); resolve(); } };
  window.addEventListener('popstate', onPop);
  move();
}));
const go = (delta: number) => traverse(() => window.history.go(delta));
/** A Back the guard blocks: the move itself, then the correction that returns to the entry it left. */
const blockedBack = () => traverse(() => window.history.go(-1), 2);
const here = () => window.location.pathname + window.location.search;
const stamp = () => (window.history.state as { apTab?: { tab: string; side: unknown[] } } | null)?.apTab;
type Over = Parameters<typeof testAdapter>[0];
type Host = { mainTabs?: boolean; caller?: boolean; provider?: Partial<ComponentProps<typeof PlatformProvider>> };
const host = (adapter: ReturnType<typeof testAdapter>, { mainTabs = true, caller = mainTabs, provider }: Host) => <I18nProvider>
  <PlatformProvider adapter={adapter} registry={registry} mainTabs={mainTabs} {...provider}><Probe />{caller && <Caller />}</PlatformProvider>
</I18nProvider>;
/** Mounts on the current history entry, as a new document does. */
function load(over: Over = { session: () => session }, options: Host = {}) {
  const adapter = testAdapter(over);
  const view = render(host(adapter, options));
  return { unmount: view.unmount, change: (next: Host) => view.rerender(host(adapter, { ...options, ...next })) };
}
function mount(url: string, over?: Over, options?: Parameters<typeof load>[1]) {
  window.history.replaceState(null, '', url);
  return load(over, options);
}
const otherSession = testSession(['platform:view'], { user: { id: 'other' } });
/** A session that changes in place, with the notice the adapter sends. */
function liveSession() {
  let current = session;
  const listeners = new Set<() => void>();
  return {
    over: { session: () => current, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } },
    /** The adapter reports `next`; nothing has been drawn for it yet. */
    report: (next: typeof session) => { current = next; listeners.forEach(listener => listener()); },
    notice: (next = current) => act(async () => { current = next; listeners.forEach(listener => listener()); }),
  };
}
const block = () => vi.stubGlobal('sessionStorage', {
  getItem: () => { throw new DOMException('blocked', 'SecurityError'); },
  setItem: () => { throw new DOMException('blocked', 'SecurityError'); },
});
const owner = (userId: string, deployment = window.location.origin + '/') => JSON.stringify([deployment, userId]);
const elsewhere = 'http://elsewhere.invalid';
/** The same browser history read as another deployment's. */
const movedLocation = { ...createBrowserLocation(), absoluteUrl: (url: string) => elsewhere + url };
/** History refuses to go back, as a browser that limits the calls does. */
function refuseBack() {
  const real = window.history.go.bind(window.history);
  vi.spyOn(window.history, 'go').mockImplementation((d?: number) => { if (d !== undefined && d < 0) throw new DOMException('rate', 'SecurityError'); real(d); });
}
/** This window's live tab of the signed-in person is 'a'. */
const nameWindowTab = () => sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); nameWindowTab(); asked.mockClear(); drawn = []; });
afterEach(() => { cleanup(); document.getElementById('platform-main')?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('the main screen tab in the address (#4523)', () => {
  const addressStates = {
    put: async () => ({ ok: false, reason: 'unavailable' }) as const,
    open: async () => ({ ok: false, reason: 'unavailable' }) as const,
  };

  it('keeps the entry tab through a filter replace on a menu without hidden keys, then Back and Forward', async () => {
    mount('/mars/other');
    act(() => { tabs.activate('b', '/mars/editor'); });
    act(() => { platform.setPage({ q: 'x' }, { replace: true }); });
    expect(stamp()?.tab).toBe('b');
    act(() => { platform.navigate('/mars/other'); });
    expect(stamp()?.tab).toBe('b');
    await go(-1);
    expect([here(), stamp()?.tab, tabs.screenKey]).toEqual(['/mars/editor?v=1&q=x', 'b', 'b']);
    await go(-1);
    expect([here(), stamp()?.tab, tabs.screenKey]).toEqual(['/mars/other', 'a', '']);
    await go(1);
    expect([stamp()?.tab, tabs.screenKey]).toEqual(['b', 'b']);
  });

  it('shows an entry without a stamp in the window tab and leaves the other tab entry alone', async () => {
    window.history.replaceState(null, '', '/mars/editor?v=1&q=old');
    window.history.pushState(null, '', '/mars/editor?v=1&q=link');
    mount('/mars/editor?v=1&q=link');
    act(() => { tabs.activate('b', '/mars/third'); });
    await go(-2);
    expect([here(), tabs.screenKey]).toEqual(['/mars/editor?v=1&q=old', '']);
    await go(2);
    expect([stamp()?.tab, tabs.screenKey]).toEqual(['b', 'b']);
  });

  it('stays in the tab its entry names, with its side screens, when the same person loads the document again', () => {
    const first = mount('/mars/editor');
    act(() => { tabs.activate('b', '/mars/editor', side); });
    first.unmount();
    load();
    act(() => { platform.navigate('/mars/other'); });
    expect([stamp()?.tab, stamp()?.side, tabs.screenKey]).toEqual(['b', side, '']);
  });

  it('counts another tab as another visit, also on the same address', () => {
    mount('/mars/editor');
    const visit = platform.visit;
    act(() => { tabs.activate('b', '/mars/editor'); });
    expect(stamp()?.tab).toBe('b');
    expect(visit.isCurrent()).toBe(false);
  });

  it('keeps the primary visit when a side screen enters history and when Back removes it', async () => {
    mount('/mars/editor');
    const visit = platform.visit;
    const length = window.history.length;
    act(() => { tabs.setSide(side[0]!); });
    expect(window.history.length).toBe(length + 1);
    expect(stamp()?.side).toEqual([{ ...side[0], id: tabs.sides[0]!.id }]);
    expect(visit.isCurrent()).toBe(true);
    await go(-1);
    expect(stamp()?.side).toEqual([]);
    expect(visit.isCurrent()).toBe(true);
  });

  it('keeps the destination tab when a confirmed Back between tabs cannot be replayed', async () => {
    mount('/mars/editor?v=1');
    act(() => { tabs.activate('b', '/mars/editor?v=1'); });
    act(() => setDirty(true));
    await blockedBack();
    expect(leave).not.toBeNull();
    expect(tabs.screenKey).toBe('b');
    refuseBack();
    act(() => leave!.confirm());
    expect([stamp()?.tab, tabs.screenKey]).toEqual(['a', '']);
  });

  it('keeps the primary visit when Back removes a side screen from an entry whose address is shortened on arrival', async () => {
    const entryOf = (apIdx: number, screens: typeof side) => ({ apIdx, apTab: { v: 1, owner: owner(session.user.id), tab: 'a', side: screens, step: 'e1' } });
    window.history.replaceState(entryOf(0, []), '', '/mars/hiding?v=1&h=x');
    window.history.pushState(entryOf(1, side), '', '/mars/hiding?v=1&h=x');
    load();
    const { visit } = platform;
    await go(-1);
    expect([here(), stamp()?.side, visit.isCurrent()]).toEqual(['/mars/hiding?v=1', [], true]);
  });

  // The version before drops the step it does not know from an entry it rewrites, and leaves the ones after it.
  it('arrives at an entry that an earlier version gave another address, though a later entry still names its step', async () => {
    const entryOf = (apIdx: number, screens: typeof side, step?: string) => ({ apIdx, apTab: { v: 1, owner: owner(session.user.id), tab: 'a', side: screens, ...(step && { step }) } });
    window.history.replaceState(entryOf(0, []), '', '/mars/editor?v=1&q=rewritten');
    window.history.pushState(entryOf(1, side, originPosition(null, 0)), '', '/mars/editor?v=1');
    load();
    const { visit } = platform;
    await go(-1);
    expect([here(), platform.pageParam('q'), visit.isCurrent()]).toEqual(['/mars/editor?v=1&q=rewritten', 'rewritten', false]);
  });

  it('retires a pending leave question when Back removes a side screen', async () => {
    mount('/mars/editor?v=1');
    act(() => { tabs.setSide(side[0]!); });
    act(() => setDirty(true));
    act(() => { platform.navigate('/mars/other'); });
    expect(leave).not.toBeNull();
    await go(-1);
    expect(stamp()?.side).toEqual([]);
    expect(leave).toBeNull();
  });

  it('takes the new person\'s own tab when the user changes, and shows the earlier entries in it', async () => {
    const other = testSession(['platform:view'], { user: { id: 'other' } });
    let current = session;
    const listeners = new Set<() => void>();
    mount('/mars/editor?v=1', { session: () => current, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    act(() => { platform.navigate('/mars/other'); });
    expect(stamp()?.tab).toBe('a');
    current = other;
    await act(async () => { listeners.forEach(listener => listener()); });
    act(() => { platform.navigate('/mars/editor?v=1'); });
    const theirs = sessionStorage.getItem('platform:tab:other');
    expect(theirs).not.toBeNull();
    expect([stamp()?.tab, tabs.screenKey]).toEqual([theirs, '']);
    const visit = platform.visit;
    await go(-2);
    expect([here(), tabs.screenKey]).toEqual(['/mars/editor?v=1', '']);
    expect(visit.isCurrent()).toBe(false);
    act(() => { platform.navigate('/mars/other'); });
    expect(stamp()?.tab).toBe(theirs);
  });

  it('records no origin, does not scroll and claims no focus when a tab is activated', () => {
    const main = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'platform-main' }));
    const scrollTo = vi.fn();
    main.scrollTo = scrollTo;
    mount('/mars/editor?v=1');
    act(() => { tabs.activate('b', `/mars/third?v=1&focus=x&returnTo=${encodeURIComponent('/mars/editor?v=1')}`); });
    expect(window.location.pathname).toBe('/mars/third');
    expect(platform.returnOrigin()).toMatchObject({ accepted: true, recorded: false });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(platform.pageNavigation.claimsDetailFocus()).toBe(false);
  });

  it.each([
    ['an owner who is someone else', { v: 1, owner: owner('other'), tab: 'b', side }],
    ['an owner in another deployment', { v: 1, owner: owner(session.user.id, 'http://elsewhere.invalid/'), tab: 'b', side }],
    ['no owner', { v: 1, tab: 'b', side }],
    ['an unsupported version', { v: 2, owner: owner(session.user.id), tab: 'b', side }],
    ['an empty tab id', { v: 1, owner: owner(session.user.id), tab: '', side }],
    ['a side list that is not a list', { v: 1, owner: owner(session.user.id), tab: 'b', side: {} }],
    ['a side screen with a number parameter', { v: 1, owner: owner(session.user.id), tab: 'b', side: [{ menuId: 'other', params: { id: 1 }, query: '' }] }],
    ['a side query without its question mark', { v: 1, owner: owner(session.user.id), tab: 'b', side: [{ menuId: 'other', params: {}, query: 'q=1' }] }],
  ])('opens an entry whose stamp has %s as an ordinary link', (_name, apTab) => {
    window.history.replaceState({ apTab }, '', '/mars/editor?v=1&q=link');
    load();
    expect([here(), platform.pageParam('q'), tabs.screenKey]).toEqual(['/mars/editor?v=1&q=link', 'link', '']);
    act(() => { platform.navigate('/mars/other'); });
    expect([stamp()?.tab, stamp()?.side]).toEqual(['a', []]);
  });

  it('reads a side screen with a full query back from its own stamp', () => {
    const screens = [{ menuId: 'other', params: {}, query: '?q=1' }];
    window.history.replaceState({ apTab: { v: 1, owner: owner(session.user.id), tab: 'b', side: screens } }, '', '/mars/editor');
    load();
    act(() => { platform.navigate('/mars/other'); });
    expect([stamp()?.tab, stamp()?.side]).toEqual(['b', screens]);
  });

  it.each([['in the same document', false], ['after a reload', true]])('leaves the live tab alone on Back to an entry of the person before, %s', async (_name, reload) => {
    const live = liveSession();
    const first = mount('/mars/editor?v=1', live.over);
    act(() => { tabs.activate('b', '/mars/editor?v=1', side); });
    act(() => { platform.setPage({ q: 'x' }); });
    expect([stamp()?.tab, stamp()?.side]).toEqual(['b', side]);
    if (reload) {
      first.unmount();
      load({ session: () => otherSession });
    } else await live.notice(otherSession);
    const screen = identity;
    act(() => setDirty(true));
    for (const step of [-1, -1]) {
      await go(step);
      expect([leave, tabs.screenKey, identity]).toEqual([null, '', screen]);
    }
    await go(1);
    act(() => { platform.setPage({ q: 'y' }, { replace: true }); });
    expect([stamp()?.tab, stamp()?.side]).toEqual([sessionStorage.getItem('platform:tab:other'), []]);
  });

  it('gives the current entry to the new person also where the address is kept short', async () => {
    const live = liveSession();
    mount('/mars/other', live.over, { provider: { addressMode: 'state', addressStates } });
    act(() => { tabs.activate('b', '/mars/other', side); });
    await live.notice(otherSession);
    act(() => { platform.navigate('/mars/third'); });
    expect([stamp()?.tab, stamp()?.side, tabs.screenKey]).toEqual([sessionStorage.getItem('platform:tab:other'), [], '']);
  });

  it('keeps the live tab and its side screens when the same person gets a new session', async () => {
    const live = liveSession();
    mount('/mars/editor', live.over);
    act(() => { tabs.activate('b', '/mars/editor', side); });
    act(() => setKept('draft'));
    drawn = [];
    await live.notice();
    expect([kept, tabs.screenKey, new Set(drawn)]).toEqual(['draft', 'b', new Set(['b'])]);
    act(() => { platform.navigate('/mars/other'); });
    expect([stamp()?.tab, stamp()?.side]).toEqual(['b', side]);
  });

  it('keeps a person\'s tab id while the document lives where sessionStorage is blocked', async () => {
    block();
    const live = liveSession();
    mount('/mars/editor?v=1', live.over);
    act(() => { platform.navigate('/mars/other'); });
    const mine = stamp()?.tab;
    await live.notice();
    act(() => { platform.navigate('/mars/editor?v=1'); });
    expect([stamp()?.tab, tabs.screenKey]).toEqual([mine, '']);
    await live.notice(otherSession);
    act(() => { platform.navigate('/mars/other'); });
    expect(stamp()?.tab).not.toBe(mine);
    await live.notice(session);
    act(() => { platform.navigate('/mars/editor?v=1'); });
    expect(stamp()?.tab).toBe(mine);
  });

  it('neither reads nor writes a stamp in a host that did not ask for tabs', async () => {
    window.history.replaceState(null, '', '/mars/editor?v=1&q=old');
    window.history.pushState(null, '', '/mars/editor?v=1');
    const first = load();
    act(() => { tabs.activate('b', '/mars/editor?v=1', side); });
    first.unmount();
    load(undefined, { mainTabs: false });
    expect(JSON.parse(identity)).toHaveLength(5);
    const screen = identity;
    act(() => setKept('draft'));
    act(() => setDirty(true));
    for (const step of [-1, -1, 2]) {
      await go(step);
      expect([leave, identity, kept]).toEqual([null, screen, 'draft']);
    }
    act(() => setDirty(false));
    act(() => { platform.setPage({ q: 'x' }, { replace: true }); });
    expect(window.history.state).not.toHaveProperty('apTab');
    act(() => { platform.navigate('/mars/other'); });
    expect(window.history.state).not.toHaveProperty('apTab');
  });

  it.each([['later on', false, true], ['later off', true, false]])('fixes the choice when the document starts, whatever the host passes %s', async (_name, first, later) => {
    const view = mount('/mars/editor?v=1', undefined, { mainTabs: first, caller: false });
    view.change({ mainTabs: later });
    act(() => { platform.navigate('/mars/other'); });
    expect(stamp()?.tab).toBe(first ? 'a' : undefined);
  });

  it('names the missing option when a host reads tabs it did not ask for', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => mount('/mars/editor', undefined, { mainTabs: false, caller: true })).toThrow(/mainTabs/);
  });

  it('finishes a held activation after the component that asked for it is gone', () => {
    const view = mount('/mars/editor?v=1');
    act(() => setDirty(true));
    act(() => { tabs.activate('b', '/mars/other', side); });
    view.change({ caller: false });
    act(() => leave!.confirm());
    expect([here(), stamp()?.tab, stamp()?.side, JSON.parse(identity).at(-1)]).toEqual(['/mars/other', 'b', side, 'b']);
  });

  const reportOnPop = (report: () => void) => window.addEventListener('popstate', report, { capture: true, once: true });

  it.each([['full', {}], ['short', { addressMode: 'state' as const, addressStates }]])('lets Back pass while another person is reported but not yet drawn, with a %s address', async (_name, provider) => {
    const live = liveSession();
    mount('/mars/third', live.over, { provider });
    act(() => { tabs.activate('b', '/mars/third', side); });
    act(() => { tabs.activate('a', '/mars/third'); });
    act(() => setDirty(true));
    const moves = vi.spyOn(window.history, 'go');
    reportOnPop(() => live.report(otherSession));
    await go(-1);
    expect(asked).not.toHaveBeenCalled();
    expect(moves.mock.calls).toEqual([[-1]]);
    expect([leave, tabs.screenKey]).toEqual([null, '']);
    act(() => setDirty(false));
    act(() => { platform.navigate('/mars/other'); });
    expect([stamp()?.tab, stamp()?.side]).toEqual([sessionStorage.getItem('platform:tab:other'), []]);
  });

  it('finds the tab of an entry reached while the same person\'s new session was reported but not yet drawn', async () => {
    const live = liveSession();
    mount('/mars/other', live.over);
    act(() => { tabs.activate('b', '/mars/editor', side); });
    await go(-1);
    reportOnPop(() => live.report(testSession(['platform:view'])));
    await go(1);
    expect(tabs.screenKey).toBe('b');
    act(() => { platform.navigate('/mars/other'); });
    expect([stamp()?.tab, stamp()?.side]).toEqual(['b', side]);
  });

  type Change = (view: ReturnType<typeof load>, live: ReturnType<typeof liveSession>) => void | Promise<void>;
  const changePerson: Change = (_view, live) => live.notice(otherSession);
  const reportPerson: Change = (_view, live) => live.report(otherSession);

  it.each([['the person changed', changePerson], ['another person was reported', reportPerson]])('writes nothing for a held activation confirmed after %s', async (_name, change) => {
    const live = liveSession();
    const view = mount('/mars/editor?v=1', live.over);
    act(() => setDirty(true));
    act(() => { tabs.activate('b', '/mars/other', side); });
    const held = leave!;
    const length = window.history.length;
    await change(view, live);
    act(() => held.confirm());
    expect([here(), window.history.length, stamp(), tabs.screenKey]).toEqual(['/mars/editor?v=1', length, undefined, '']);
  });

  it.each<[string, Change, unknown[]]>([
    ['nothing changed', () => {}, ['/mars/editor?v=1', owner(session.user.id), 'b', side]],
    ['the person changed', changePerson, ['/mars/other', owner(session.user.id), 'a', []]],
    ['another person was reported', reportPerson, ['/mars/other', owner(session.user.id), 'a', []]],
  ])('brings back the tab of a confirmed Back that fails only while its owner counts: %s', async (_name, change, expected) => {
    const live = liveSession();
    const view = mount('/mars/editor?v=1', live.over);
    act(() => { tabs.activate('b', '/mars/editor?v=1', side); });
    act(() => { tabs.activate('a', '/mars/other'); });
    act(() => setDirty(true));
    await blockedBack();
    const held = leave!;
    await change(view, live);
    refuseBack();
    act(() => held.confirm());
    expect([here(), (stamp() as { owner?: string }).owner, stamp()?.tab, stamp()?.side]).toEqual(expected);
    expect(tabs.screenKey).toBe(expected[2] === 'b' ? 'b' : '');
  });

  it('lands a confirmed Back that fails while the browser still shows its destination', async () => {
    mount('/mars/editor?v=1');
    act(() => { platform.navigate('/mars/other'); });
    act(() => setDirty(true));
    refuseBack();
    const { visit } = platform;
    window.history.replaceState({ ...window.history.state as object, apIdx: 0 }, '', '/mars/editor?v=1');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    // Confirmed before the correction that returns to the departure has arrived.
    expect(here()).toBe('/mars/editor?v=1');
    act(() => leave!.confirm());
    expect([platform.pathname, visit.isCurrent()]).toEqual(['/mars/editor', false]);
    expect((window.history.state as { apIdx: number }).apIdx).toBe(1);
  });

  const recorded = (origin: string) => {
    const real = createBrowserLocation();
    return { ...real, absoluteUrl: (url: string) => origin + url, push: vi.fn(real.push), replace: vi.fn(real.replace) };
  };
  const modes: [string, Host['provider']][] = [['full', {}], ['short', { addressMode: 'state', addressStates }]];

  it.each(modes)('keeps the location of the first render, whatever the host passes later, with a %s address', (_name, provider) => {
    const first = recorded(window.location.origin), later = recorded(elsewhere);
    const view = mount('/mars/editor?v=1', undefined, { provider: { ...provider, location: first } });
    const { location } = platform;
    view.change({ provider: { ...provider, location: later } });
    expect([platform.location === location, platform.absoluteUrl('/mars/other')]).toEqual([true, window.location.origin + '/mars/other']);
    act(() => { platform.navigate('/mars/other'); });
    expect(first.push).toHaveBeenCalledOnce();
    expect([later.push.mock.calls, later.replace.mock.calls]).toEqual([[], []]);
    expect(stamp()).toMatchObject({ owner: owner(session.user.id), tab: 'a' });
  });

  it.each(modes)('lands a link whose host drew again with a new object for the same location on the way, with a %s address', (_name, provider) => {
    const location = createBrowserLocation();
    const view = mount('/mars/editor?v=1', undefined, { provider: { ...provider, location } });
    let written: boolean | undefined;
    const run = () => { flushSync(() => view.change({ provider: { ...provider, location: { ...location } } })); return true; };
    act(() => { written = platform.navigate('/mars/other', { run }); });
    expect([written, platform.pathname, window.location.pathname]).toEqual([true, '/mars/other', '/mars/other']);
  });

  const hidesFocus = registryWithThird({ hiddenPageKeys: ['focus'] });
  const shortThird = '/mars/third?s=' + addressStateId('/mars/third?v=1&focus=x');
  it.each<[string, Host['provider'], Host['provider'], string, unknown]>([
    ['a Registry that hides a key', {}, { registry: hidesFocus }, '/mars/third?v=1', { v: 1, pairs: [['focus', 'x']] }],
    ['a Registry, with short addresses', modes[1]![1], { ...modes[1]![1], registry: hidesFocus }, shortThird, undefined],
    ['short addresses', {}, modes[1]![1], shortThird, undefined],
    ['full addresses', modes[1]![1], {}, '/mars/third?v=1&focus=x', undefined],
  ])('writes a link by what its host committed on the way: %s', (_name, before, after, address, hidden) => {
    const view = mount('/mars/editor?v=1', undefined, { provider: before });
    let written: boolean | undefined;
    const run = () => { flushSync(() => view.change({ provider: after })); return true; };
    act(() => { written = platform.navigate('/mars/third?v=1&focus=x', { run }); });
    expect([written, here(), (window.history.state as { apHidden?: unknown }).apHidden]).toEqual([true, address, hidden]);
    expect(platform.pageParam('focus')).toBe('x');
  });

  it('refuses a short address to a menu its host closed on the way', () => {
    const view = mount('/mars/editor?v=1', undefined, { provider: modes[1]![1] });
    const before = here();
    let written: boolean | undefined;
    const run = () => { flushSync(() => view.change({ provider: { ...modes[1]![1], registry: registryWithThird({ permission: 'console:access' }) } })); return true; };
    act(() => { written = platform.navigate('/mars/third?v=1&focus=x', { run }); });
    expect([written, here()]).toEqual([false, before]);
  });

  it('writes nothing for a link whose host changed the person on the way', () => {
    const live = liveSession();
    mount('/mars/editor?v=1', live.over);
    let written: boolean | undefined;
    const run = () => { flushSync(() => live.report(otherSession)); return true; };
    act(() => { written = platform.navigate('/mars/other', { run }); });
    expect([written, here(), stamp()]).toEqual([false, '/mars/editor?v=1', undefined]);
  });

  /** Opens `logical` by its short address in full mode, then turns short addresses on; `leaving` runs in that commit, with what was shown before it, ahead of the new mode. */
  function turnShort(logical: string, location: ReturnType<typeof createBrowserLocation>, leaving: (before: { platform: typeof platform; tabs: typeof tabs }) => void) {
    window.history.replaceState({ apAddr: { v: 1, href: logical }, apAddrOwner: owner(session.user.id) }, '', '/mars/editor?s=' + addressStateId(logical));
    // React detaches the old ref while it commits.
    let before = { platform, tabs };
    const Leaves = () => <i ref={() => () => leaving(before)} />;
    const adapter = testAdapter({ session: () => session });
    const tree = (provider: Host['provider']) => <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} mainTabs location={location} {...provider}><Probe /><Caller /><Leaves /></PlatformProvider>
    </I18nProvider>;
    const view = render(tree({}));
    before = { platform, tabs };
    view.rerender(tree(modes[1]![1]));
  }

  it('keeps the side screens that entered history while a new address mode was being read', () => {
    const logical = '/mars/editor?v=1&q=x';
    let opened = false;
    turnShort(logical, createBrowserLocation(), before => { if (!opened) opened = before.tabs.setSide(side[0]!); });
    expect([opened, platform.url]).toEqual([true, logical]);
    act(() => { platform.navigate('/mars/other'); });
    expect(stamp()?.side).toEqual([{ ...side[0], id: tabs.sides[0]!.id }]);
  });

  it('shows the address a new address mode reads although a write that failed meanwhile numbered the entry', () => {
    const logical = '/mars/editor?v=1&q=x';
    const location = createBrowserLocation();
    location.push = () => { throw new DOMException('rate', 'SecurityError'); };
    let failed = 0;
    turnShort(logical, location, before => { try { before.platform.navigate('/mars/other'); } catch { failed += 1; } });
    expect(failed).toBeGreaterThan(0);
    expect(window.history.state).toMatchObject({ apIdx: 0, apTab: { tab: 'a' } });
    expect([platform.url, platform.pageParam('q')]).toEqual([logical, 'x']);
  });

  it('goes on from what a rewrite left in the entry, not from the stamp it opened with', async () => {
    window.history.replaceState({ apTab: { v: 1, owner: owner(session.user.id), tab: 'b', side } }, '', '/mars/hiding?v=1&h=x');
    const live = liveSession();
    live.report(otherSession);
    load(live.over);
    expect([here(), stamp()]).toMatchObject(['/mars/hiding?v=1', { owner: owner('other'), side: [] }]);
    await live.notice(session);
    act(() => { platform.navigate('/mars/other'); });
    // The document opened on this person's tab 'b', which stays their home; the side screens went with the rewrite.
    expect([stamp(), tabs.screenKey]).toMatchObject([{ owner: owner(session.user.id), tab: 'b', side: [] }, '']);
  });

  it('keeps unapplied conditions over entries that carry stamps in a host that did not ask for tabs', async () => {
    const entryOf = (tab: string) => ({ apTab: { v: 1, owner: owner(session.user.id), tab, side: [] } });
    window.history.replaceState(entryOf('a'), '', '/mars/apply?v=1');
    window.history.pushState(entryOf('b'), '', '/mars/apply?v=1');
    load(undefined, { mainTabs: false });
    act(() => platform.queryDraft.setDraftPage({ q: 'kept' }));
    await go(-1);
    expect([stamp()?.tab, platform.queryDraft.draft.page]).toEqual(['a', [['q', 'kept']]]);
  });

  it.each<[string, (move: () => boolean) => boolean]>([
    ['on the way', move => move()],
    ['and drew on the way', move => flushSync(move)],
  ])('drops a link of a tab that its host leaves %s', (_name, drawn) => {
    mount('/mars/editor?v=1');
    let moved: boolean | undefined;
    act(() => { moved = platform.navigate('/mars/other', { run: () => drawn(() => tabs.activate('b', '/mars/third', side)) }); });
    expect([moved, here(), stamp()?.tab, stamp()?.side]).toEqual([false, '/mars/third', 'b', side]);
  });

  it.each([
    ['the first address', 'their own', session.user.id, false],
    ['the first address', 'another person\'s', 'other', false],
    ['an address reached by Back', 'their own', session.user.id, true],
    ['an address reached by Back', 'another person\'s', 'other', true],
  ])('writes the shown tab when %s is shortened over %s stamp', async (_name, _whose, userId, pop) => {
    window.history.replaceState({ apTab: { v: 1, owner: owner(userId), tab: 'b', side } }, '', '/mars/hiding?v=1&h=x');
    if (pop) window.history.pushState(null, '', '/mars/other');
    load();
    if (pop) await go(-1);
    expect([here(), stamp()]).toMatchObject(['/mars/hiding?v=1', { owner: owner(session.user.id), ...(userId === 'other' ? { tab: 'a', side: [] } : { tab: 'b', side }) }]);
  });

  it('refuses an activation kept from before the person changed', async () => {
    const live = liveSession();
    mount('/mars/editor?v=1', live.over);
    const { activate } = tabs;
    await live.notice(otherSession);
    let written: boolean | undefined;
    act(() => { written = activate('b', '/mars/other', side); });
    expect([written, here(), stamp()]).toEqual([false, '/mars/editor?v=1', undefined]);
  });

  it('opens the entries of another deployment as ordinary links in a new document', async () => {
    const first = mount('/mars/editor?v=1');
    act(() => { tabs.activate('b', '/mars/editor?v=1', side); });
    act(() => { tabs.activate('c', '/mars/editor?v=1', side); });
    first.unmount();
    const start = sessionStorage.getItem(`platform:tab:${session.user.id}`);
    load(undefined, { provider: { location: movedLocation } });
    act(() => setDirty(true));
    for (const step of [-1, -1, 2]) {
      await go(step);
      expect([leave, tabs.screenKey]).toEqual([null, '']);
    }
    act(() => { platform.setPage({ q: 'y' }, { replace: true }); });
    expect(stamp()).toMatchObject({ owner: owner(session.user.id, elsewhere + '/'), tab: start, side: [] });
  });

  it('leaves the browser entry to the earlier person until the next write', async () => {
    const live = liveSession();
    mount('/mars/editor?v=1', live.over);
    act(() => { tabs.activate('b', '/mars/editor?v=1', side); });
    const theirs = stamp();
    await live.notice(otherSession);
    expect([stamp(), tabs.screenKey]).toEqual([theirs, '']);
    act(() => { platform.setPage({ q: 'x' }, { replace: true }); });
    expect(stamp()).toMatchObject({ owner: owner('other'), side: [] });
  });

  it.each(['open', 'closed'] as const)('keeps %s hidden tab work guarded when a confirmed destination is refused by run', state => {
    mount('/mars/editor?v=1');
    act(() => { tabs.holdTabs(['a', 'b'], []); keepWork?.('chart', true); });
    act(() => { platform.navigate('/board'); });
    if (state === 'closed') act(() => { tabs.holdTabs(['b'], ['a']); });
    const unload = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(unload()).toBe(state === 'open');
    act(() => { platform.navigate('/mars/other', { run: () => false }); });
    expect(leave).not.toBeNull();
    act(() => leave!.confirm());
    expect([here(), unload()]).toEqual(['/board', state === 'open']);
    // Next move to a losing destination must ask again.
    act(() => { platform.navigate('/mars/other'); });
    expect(leave).not.toBeNull();
    expect(here()).toBe('/board');
  });

  it('keeps hidden tab work guarded when a confirmed destination is overtaken by another write', () => {
    mount('/mars/editor?v=1');
    act(() => { tabs.holdTabs(['a', 'b'], []); keepWork?.('chart', true); });
    act(() => { platform.navigate('/board'); });
    const unload = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    act(() => {
      platform.navigate('/mars/other', { run: () => { platform.navigate('/board?x=1'); return true; } });
    });
    expect(leave).not.toBeNull();
    act(() => leave!.confirm());
    expect([here(), unload()]).toEqual(['/board?x=1', true]);
    act(() => { platform.navigate('/mars/other'); });
    expect(leave).not.toBeNull();
  });
});
