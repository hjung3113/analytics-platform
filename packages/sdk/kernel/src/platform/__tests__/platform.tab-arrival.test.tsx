import { Suspense, use, useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createBrowserLocation, createRegistry, useUnsavedGuard } from '../../index';
import { clearAddressStateCache, useHostPlatform, useLeaveRequest, useMainTab, type LeaveRequest } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { useMainMetadata, useScreenMetadata } from '../subscriptions';

/** Opening, closing and starting tabs (ADR-0190). Which screens every entry shows is compared in `platform.tab-history.generated`. */
const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, pageKeys: string[], extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys, group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, features, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'editor' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('editor', ['q'], { primary: true }), entry('other', []), entry('third', ['returnTo', 'focus']), entry('hiding', ['h'], { hiddenPageKeys: ['h'] })],
});
const people = { me: testSession(['platform:view'], { user: { id: 'me' } }), you: testSession(['platform:view'], { user: { id: 'you' } }) };
const unavailable = async () => ({ ok: false, reason: 'unavailable' }) as const;

let platform: ReturnType<typeof useHostPlatform>;
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;
let arrived: object | null = null;
let setDirty: (dirty: boolean) => void = () => {};
let signIn: (person: keyof typeof people) => void = () => {};
function Probe() {
  const [dirty, set] = useState(false);
  setDirty = set;
  useUnsavedGuard(dirty);
  platform = useHostPlatform();
  leave = useLeaveRequest();
  tabs = useMainTab();
  arrived = useMainMetadata(main => main?.traversal ?? null);
  return null;
}
const stamp = () => (window.history.state as { apTab?: { tab: string; side: unknown[] } } | null)?.apTab;
const shows = () => ({ path: window.location.pathname, q: platform.pageParam('q'), tab: tabs.tab });
const start = (person = 'me') => [sessionStorage.getItem(`platform:tab:${person}`), sessionStorage.getItem(`platform:tab-at:${person}`)];
const back = () => act(() => new Promise<void>(resolve => {
  window.addEventListener('popstate', () => resolve(), { once: true });
  window.history.back();
}));

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); sessionStorage.setItem('platform:tab:me', 'a'); });
afterEach(() => { cleanup(); document.getElementById('platform-main')?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe.each([['full addresses', {}], ['short addresses', { addressMode: 'state', addressStates: { put: unavailable, open: unavailable } } as const]])('live tabs with %s (#4523)', (mode, host) => {
  /** A new document at the current history entry. */
  function load() {
    cleanup();
    let session = people.me;
    const listeners = new Set<() => void>();
    signIn = person => act(() => { session = people[person]; listeners.forEach(listener => listener()); });
    const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs {...host}><Probe /></PlatformProvider></I18nProvider>);
  }
  /** A new document whose entry names no tab: a pasted link, or the return from a login. */
  function link(url: string) {
    window.history.replaceState(null, '', url);
    load();
  }
  const severalAt = (tab: string, href: string) => act(() => { tabs.setSeveral(true); tabs.activate(tab, href); });

  it('arrives in a new tab as by a link: one entry, from the top, with focus and a way back', async () => {
    const main = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'platform-main' }));
    const scrollTo = main.scrollTo = vi.fn();
    link('/mars/editor?v=1&q=x');
    const { length } = window.history, onWritten = vi.fn();
    act(() => { expect(tabs.open('b', `/mars/third?v=1&returnTo=${encodeURIComponent('/mars/editor?v=1&q=x')}`, { onWritten })).toBe(true); });
    expect([shows(), stamp()?.tab, window.history.length]).toEqual([{ path: '/mars/third', q: null, tab: 'b' }, 'b', length + 1]);
    expect(platform.returnOrigin()).toMatchObject({ accepted: true, recorded: true });
    expect([scrollTo.mock.calls.length, onWritten.mock.calls.length, platform.pageNavigation.consume('/mars/third')]).toEqual([1, 1, 'page']);
    await back();
    expect(shows()).toEqual({ path: '/mars/editor', q: 'x', tab: 'a' });
  });

  it.each([
    ['a link', (href: string) => platform.navigate(href)],
    ['a new tab', (href: string, onWritten: () => void) => tabs.open('b', href, { onWritten })],
  ])('keeps the conditions that the address does not say for the way back from %s', (name, leaveBy) => {
    link('/mars/hiding?v=1&h=kept');
    const onWritten = vi.fn();
    act(() => { leaveBy(`/mars/third?v=1&returnTo=${encodeURIComponent(platform.url)}`, onWritten); });
    expect([shows().path, onWritten.mock.calls.length]).toEqual(['/mars/third', name === 'a link' ? 0 : 1]);
    act(() => { platform.navigate(platform.returnTarget()); });
    expect([shows().path, platform.pageParam('h')]).toEqual(['/mars/hiding', 'kept']);
  });

  it('brings the conditions back also where the way back opens in a new tab', () => {
    link('/mars/hiding?v=1&h=kept');
    act(() => { platform.navigate(`/mars/third?v=1&returnTo=${encodeURIComponent(platform.url)}`); });
    act(() => { tabs.open('b', platform.returnTarget()); });
    expect([tabs.tab, shows().path, platform.pageParam('h')]).toEqual(['b', '/mars/hiding', 'kept']);
  });

  it('remembers nothing for the way back of an opening that the person refused', () => {
    link('/mars/hiding?v=1&h=kept');
    const href = `/mars/third?v=1&returnTo=${encodeURIComponent('/mars/hiding?v=1')}`;
    act(() => setDirty(true));
    act(() => { tabs.open('b', href); });
    act(() => leave!.cancel());
    act(() => setDirty(false));
    act(() => { tabs.activate('c', href); });
    act(() => { platform.navigate(platform.returnTarget()); });
    expect(platform.pageParam('h')).toBeNull();
  });

  it('is another visit in a new tab at the same address', () => {
    link('/mars/editor?v=1&q=x');
    const { visit } = platform;
    // Read before the redraw: what the left screen still has under way must not land in the new tab.
    act(() => { tabs.open('b', '/mars/editor?v=1&q=x'); expect(visit.isCurrent()).toBe(false); });
    expect(shows()).toEqual({ path: '/mars/editor', q: 'x', tab: 'b' });
  });

  it('closes the shown tab in its own entry: nothing arrives, and Back goes to what was before it', async () => {
    link('/mars/other');
    act(() => { tabs.activate('b', '/mars/editor?v=1&q=x'); });
    const { length } = window.history, scrollTo = vi.fn();
    document.body.appendChild(Object.assign(document.createElement('div'), { id: 'platform-main', scrollTo }));
    act(() => { expect(tabs.activate('c', '/mars/editor?v=1&q=y', [], { replace: true })).toBe(true); });
    expect([shows(), stamp()?.tab, window.history.length]).toEqual([{ path: '/mars/editor', q: 'y', tab: 'c' }, 'c', length]);
    expect([scrollTo.mock.calls.length, platform.pageNavigation.consume('/mars/editor')]).toEqual([0, null]);
    await back();
    expect(shows()).toEqual({ path: '/mars/other', q: null, tab: 'a' });
  });

  it('gives a tab closed at the address of its neighbour another visit', () => {
    link('/mars/editor?v=1&q=x');
    const { visit } = platform;
    act(() => { tabs.activate('b', '/mars/editor?v=1&q=x', [], { replace: true }); expect(visit.isCurrent()).toBe(false); });
    expect(shows().tab).toBe('b');
  });

  it('does not take over how the closed tab was arrived at, also at the same address', async () => {
    link('/mars/other');
    act(() => { platform.navigate('/mars/third'); });
    await back();
    expect([shows().path, arrived !== null]).toEqual(['/mars/other', true]);
    act(() => { tabs.activate('b', '/mars/other', [], { replace: true }); });
    expect([shows().tab, arrived]).toEqual(['b', null]);
  });

  it('brings both screens of the shown tab back from an address without a menu in one step, where nothing arrives', async () => {
    link('/mars/other');
    act(() => { platform.navigate('/board'); });
    const { length } = window.history, scrollTo = vi.fn(), beside = { menuId: 'other', params: {}, query: '' };
    document.body.appendChild(Object.assign(document.createElement('div'), { id: 'platform-main', scrollTo }));
    act(() => { expect(tabs.activate('a', '/mars/editor?v=1&q=x', [beside])).toBe(true); });
    expect([shows(), tabs.side, window.history.length]).toEqual([{ path: '/mars/editor', q: 'x', tab: 'a' }, beside, length + 1]);
    expect([scrollTo.mock.calls.length, platform.pageNavigation.consume('/mars/editor')]).toEqual([0, null]);
    act(() => { expect(tabs.activate('a', '/mars/other')).toBe(false); });
    await back();
    expect([window.location.pathname, tabs.tab]).toEqual(['/board', 'a']);
  });

  it.each([
    ['opening', (onWritten: () => void) => tabs.open('b', '/mars/editor?v=1&q=x', { onWritten })],
    ['closing', (onWritten: () => void) => tabs.activate('b', '/mars/editor?v=1&q=x', [], { replace: true, onWritten })],
  ])('asks about unsaved input before %s a tab, also at the same address, and a refusal changes nothing', (_name, move) => {
    link('/mars/editor?v=1&q=x');
    act(() => { tabs.setSeveral(true); });
    const before = { shown: shows(), length: window.history.length, start: start(), state: window.history.state as unknown };
    const onWritten = vi.fn();
    act(() => setDirty(true));
    act(() => { expect(move(onWritten)).toBe(false); });
    act(() => leave!.cancel());
    expect({ shown: shows(), length: window.history.length, start: start(), state: window.history.state as unknown }).toEqual(before);
    act(() => { move(onWritten); });
    expect(onWritten).not.toHaveBeenCalled();
    act(() => leave!.confirm());
    expect([shows().tab, onWritten.mock.calls.length]).toEqual(['b', 1]);
  });

  it('shows a link in the one tab a person has', () => {
    link('/mars/editor?v=1&q=x');
    link('/mars/other');
    expect([shows().tab, start()]).toEqual(['a', ['a', null]]);
  });

  it('keeps a pasted link out of the shown tab once there are several, and in its own after a reload', () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    link('/mars/editor?v=1&q=pasted');
    const { tab } = tabs;
    expect(['a', 'b']).not.toContain(tab);
    expect([shows().q, tabs.several]).toEqual(['pasted', true]);
    load();
    expect(shows()).toEqual({ path: '/mars/editor', q: 'pasted', tab });
  });

  it('returns to the shown tab at the address it had last, as after a login', () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    // Kept with the write itself, so a page that leaves for a login right after it loses nothing.
    act(() => { platform.setPage({ q: 'y' }); expect(start()).toEqual(['b', '/mars/editor?v=1&q=y']); });
    link('/mars/editor?v=1&q=y');
    expect(shows()).toEqual({ path: '/mars/editor', q: 'y', tab: 'b' });
  });

  it('starts at the tab Back showed last', async () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    await back();
    expect(start()).toEqual(['a', '/mars/other']);
  });

  it('opens a reloaded entry in the tab it names, whatever tab the window started from', () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    sessionStorage.setItem('platform:tab:me', 'c');
    load();
    expect([shows().tab, start()[0]]).toEqual(['b', 'b']);
  });

  it('shows a link in the last tab again after the others were closed', () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    act(() => { tabs.setSeveral(false); });
    expect([tabs.several, start()]).toEqual([false, ['b', null]]);
    link('/mars/third');
    expect(shows().tab).toBe('b');
  });

  it('keeps each person\'s own tabs when another signs in to the document', () => {
    sessionStorage.setItem('platform:tab:you', 'y');
    sessionStorage.setItem('platform:tab-at:you', '/mars/other');
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    const mine = start();
    signIn('you');
    expect([tabs.several, ['a', 'b', 'y'].includes(tabs.tab), start('you')[0]]).toEqual([true, false, tabs.tab]);
    expect(start()).toEqual(mine);
    signIn('me');
    expect([tabs.tab, tabs.several]).toEqual(['b', true]);
  });

  it('does not give a person with one tab the several of the one before', () => {
    sessionStorage.setItem('platform:tab:you', 'y');
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    signIn('you');
    expect([tabs.several, tabs.tab, start('you')]).toEqual([false, 'y', ['y', null]]);
  });

  it('leaves the last shown tab recorded while a screen that has not come up yet reads its own', async () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    const before = start();
    cleanup();
    window.history.replaceState(null, '', '/mars/third');
    let resolve = () => {};
    const ready = new Promise<void>(done => { resolve = done; });
    function Waiting() { useMainTab(); use(ready); return <Probe />; }
    const view = render(<div />);
    await act(async () => { view.rerender(<Suspense fallback="loading"><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => people.me })} registry={registry} mainTabs {...host}><Waiting /></PlatformProvider></I18nProvider></Suspense>); });
    expect([view.container.textContent, start()]).toEqual(['loading', before]);
    await act(async () => { resolve(); await ready; });
    expect(view.container.textContent).toBe('');
    expect(['a', 'b']).not.toContain(tabs.tab);
    expect(start()).toEqual([tabs.tab, '/mars/third']);
  });

  it('starts the next person at the address their first screen comes up with', async () => {
    sessionStorage.setItem('platform:tab:you', 'y');
    window.history.replaceState(null, '', '/mars/third');
    let session = people.me, resolve = () => {};
    const listeners = new Set<() => void>();
    const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    const ready = new Promise<void>(done => { resolve = done; });
    function Waiting() { const { user } = useHostPlatform(); useMainTab(); if (user.id === 'you') use(ready); return <Probe />; }
    const view = render(<Suspense fallback="loading"><I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs {...host}><Waiting /></PlatformProvider></I18nProvider></Suspense>);
    act(() => { platform.navigate('/mars/editor?v=1&q=x'); });
    sessionStorage.setItem('platform:tab-at:you', '/mars/editor?v=1&q=x');
    await act(async () => { session = people.you; listeners.forEach(listener => listener()); });
    expect(view.container.textContent).toContain('loading');
    await back();
    await act(async () => { resolve(); await ready; });
    expect([platform.user.id, window.location.pathname, tabs.tab === 'y', start('you')[1]]).toEqual(['you', '/mars/third', false, '/mars/third']);
  });

  it('refuses the count of tabs from the screen of a person who left', () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    const mine = start(), { setSeveral } = tabs;
    signIn('you');
    act(() => { setSeveral(false); });
    expect(start()).toEqual(mine);
    signIn('me');
    expect([tabs.several, start()]).toEqual([true, mine]);
  });

  it.runIf(mode === 'short addresses')('returns to the shown tab at its short address, also before that is resolved', async () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    const short = window.location.pathname + window.location.search;
    expect(short).toMatch(/^\/mars\/editor\?s=/);
    clearAddressStateCache(createBrowserLocation(), 'me');
    link(short);
    expect([tabs.tab, start()[0]]).toEqual(['b', 'b']);
    // Left before it was resolved, and back from a login at the address it stands for.
    link('/mars/editor?v=1&q=x');
    expect(tabs.tab).toBe('b');
  });

  it.runIf(mode === 'short addresses')('starts a new tab at a short address of other conditions', () => {
    link('/mars/other');
    severalAt('b', '/mars/editor?v=1&q=x');
    act(() => { platform.setPage({ q: 'y' }); });
    const short = window.location.pathname + window.location.search;
    act(() => { platform.setPage({ q: 'x' }); });
    clearAddressStateCache(createBrowserLocation(), 'me');
    link(short);
    expect(['a', 'b']).not.toContain(tabs.tab);
  });

  it('arrives when a confirmed Back to another tab has to be written anew', async () => {
    link('/mars/editor?v=1&q=x');
    severalAt('b', '/mars/other');
    act(() => setDirty(true));
    act(() => { window.history.back(); });
    await act(async () => { while (!leave || window.location.pathname !== '/mars/other') await new Promise(done => setTimeout(done, 0)); await new Promise(done => setTimeout(done, 20)); });
    vi.spyOn(window.history, 'go').mockImplementation(() => { throw new DOMException('too many', 'SecurityError'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => leave!.confirm());
    expect([shows(), arrived !== null, platform.pageNavigation.consume('/mars/editor')]).toEqual([{ path: '/mars/editor', q: 'x', tab: 'a' }, true, 'page']);
  });

  it.runIf(mode === 'full addresses')('takes a link that adds a hidden page key for another address', () => {
    link('/mars/other');
    severalAt('b', '/mars/hiding?v=1');
    link('/mars/hiding?v=1&h=1');
    expect([platform.pageParam('h'), tabs.tab === 'b']).toEqual(['1', false]);
  });
});
