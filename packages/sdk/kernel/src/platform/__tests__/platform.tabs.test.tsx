import { useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSessionDraft, useUnsavedGuard } from '../../index';
import { useHostPlatform, useLeaveRequest, useMainTab, useScreenIdentity, type LeaveRequest } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';

const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, pageKeys: string[], extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys, group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, features, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'editor' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('editor', ['q'], { primary: true }), entry('other', []), entry('third', ['returnTo', 'focus'])],
});
const session = testSession(['platform:view']);
const side = [{ menuId: 'other', params: {}, query: '' }];

let platform: ReturnType<typeof useHostPlatform>;
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;
let setDirty: (dirty: boolean) => void = () => {};
let identity = '';
let kept = '';
let setKept: (value: string) => void = () => {};
function Probe() {
  const [dirty, set] = useState(false);
  setDirty = set;
  useUnsavedGuard(dirty);
  platform = useHostPlatform();
  leave = useLeaveRequest();
  identity = useScreenIdentity();
  [kept, setKept] = useSessionDraft('input', '');
  return null;
}
/** The part of a shell that binds the window's tab. */
function Binding() {
  tabs = useMainTab();
  return null;
}
// Eight zero-delay hops cover a history traversal in jsdom (see platform.nav-guard.test.tsx).
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); });
const go = async (delta: number) => { act(() => window.history.go(delta)); await settle(); };
const here = () => window.location.pathname + window.location.search;
const stamp = () => (window.history.state as { apTab?: { tab: string; side: unknown[] } } | null)?.apTab;
type Over = Parameters<typeof testAdapter>[0];
const host = (adapter: ReturnType<typeof testAdapter>, bound: boolean, over: object = {}) => <I18nProvider>
  <PlatformProvider adapter={adapter} registry={registry} {...over}><Probe />{bound && <Binding />}</PlatformProvider>
</I18nProvider>;
/** Mounts on the current history entry, as a new document does. */
function load(over: Over = { session: () => session }, { bound = true, provider = {} } = {}) {
  const adapter = testAdapter(over);
  const view = render(host(adapter, bound, provider));
  return { unmount: view.unmount, bind: (next: boolean) => view.rerender(host(adapter, next, provider)) };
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
    notice: (next = current) => act(async () => { current = next; listeners.forEach(listener => listener()); }),
  };
}
const block = () => vi.stubGlobal('sessionStorage', {
  getItem: () => { throw new DOMException('blocked', 'SecurityError'); },
  setItem: () => { throw new DOMException('blocked', 'SecurityError'); },
});
const owner = (userId: string, deployment = window.location.origin + '/') => JSON.stringify([deployment, userId]);
/** This window's live tab of the signed-in person is 'a'. */
const nameWindowTab = () => sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); nameWindowTab(); });
afterEach(() => { cleanup(); document.getElementById('platform-main')?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('the main screen tab in the address (#4523)', () => {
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
    act(() => { tabs.activate('a', '/mars/editor', side); });
    expect(window.history.length).toBe(length + 1);
    expect(stamp()?.side).toEqual(side);
    expect(visit.isCurrent()).toBe(true);
    await go(-1);
    expect(stamp()?.side).toEqual([]);
    expect(visit.isCurrent()).toBe(true);
  });

  it('keeps the destination tab when a confirmed Back between tabs cannot be replayed', async () => {
    mount('/mars/editor?v=1');
    act(() => { tabs.activate('b', '/mars/editor?v=1'); });
    act(() => setDirty(true));
    await go(-1);
    expect(leave).not.toBeNull();
    expect(tabs.screenKey).toBe('b');
    const real = window.history.go.bind(window.history);
    vi.spyOn(window.history, 'go').mockImplementation((d?: number) => { if (d !== undefined && d < 0) throw new DOMException('rate', 'SecurityError'); real(d); });
    act(() => leave!.confirm());
    await settle();
    expect([stamp()?.tab, tabs.screenKey]).toEqual(['a', '']);
  });

  it('retires a pending leave question when Back removes a side screen', async () => {
    mount('/mars/editor?v=1');
    act(() => { tabs.activate('a', '/mars/editor?v=1', side); });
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
    const theirs = sessionStorage.getItem('platform:tab:other');
    const screen = identity;
    act(() => setDirty(true));
    for (const step of [-1, -1]) {
      await go(step);
      expect([leave, tabs.screenKey, identity]).toEqual([null, '', screen]);
    }
    await go(1);
    act(() => { platform.setPage({ q: 'y' }, { replace: true }); });
    expect([stamp()?.tab, stamp()?.side]).toEqual([theirs, []]);
  });

  it('gives the current entry to the new person also where the address is kept short', async () => {
    const live = liveSession();
    const addressStates = {
      put: async () => ({ ok: false, reason: 'unavailable' }) as const,
      open: async () => ({ ok: false, reason: 'unavailable' }) as const,
    };
    mount('/mars/other', live.over, { provider: { addressMode: 'state', addressStates } });
    act(() => { tabs.activate('b', '/mars/other', side); });
    await live.notice(otherSession);
    act(() => { platform.navigate('/mars/third'); });
    expect([stamp()?.tab, stamp()?.side, tabs.screenKey]).toEqual([sessionStorage.getItem('platform:tab:other'), [], '']);
  });

  it('keeps the live tab and its side screens when the same person is bound again', async () => {
    const live = liveSession();
    mount('/mars/editor', live.over);
    act(() => { tabs.activate('b', '/mars/editor', side); });
    await live.notice();
    expect(tabs.screenKey).toBe('b');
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

  it('neither reads nor writes a stamp in a host that binds no tab', async () => {
    window.history.replaceState(null, '', '/mars/editor?v=1&q=old');
    window.history.pushState(null, '', '/mars/editor?v=1');
    const first = load();
    act(() => { tabs.activate('b', '/mars/editor?v=1', side); });
    first.unmount();
    load(undefined, { bound: false });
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

  it('stops reading and writing stamps when the host lets go of the tab', async () => {
    const view = mount('/mars/editor?v=1');
    act(() => { tabs.activate('b', '/mars/editor?v=1'); });
    view.bind(false);
    expect(JSON.parse(identity)).toHaveLength(5);
    view.bind(true);
    expect(JSON.parse(identity).at(-1)).toBe('b');
    view.bind(false);
    const length = window.history.length;
    expect([tabs.activate('c', '/mars/other'), window.history.length]).toEqual([false, length]);
    act(() => setDirty(true));
    await go(-1);
    expect(leave).toBeNull();
    act(() => setDirty(false));
    act(() => { platform.navigate('/mars/other'); });
    expect(window.history.state).not.toHaveProperty('apTab');
  });
});
