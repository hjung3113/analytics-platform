import { useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '../../index';
import { useHostPlatform, useLeaveRequest, useMainTab, type LeaveRequest } from '../../host';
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
function Probe() {
  const [dirty, set] = useState(false);
  setDirty = set;
  useUnsavedGuard(dirty);
  platform = useHostPlatform();
  tabs = useMainTab();
  leave = useLeaveRequest();
  return null;
}
// Eight zero-delay hops cover a history traversal in jsdom (see platform.nav-guard.test.tsx).
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); });
const go = async (delta: number) => { act(() => window.history.go(delta)); await settle(); };
const here = () => window.location.pathname + window.location.search;
const stamp = () => (window.history.state as { apTab?: { tab: string; side: unknown[] } } | null)?.apTab;
function mount(url: string, over: Parameters<typeof testAdapter>[0] = { session: () => session }) {
  window.history.replaceState(null, '', url);
  render(<I18nProvider><PlatformProvider adapter={testAdapter(over)} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
}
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

  it('stays in the tab its entry names when the document is loaded again', () => {
    window.history.replaceState({ apTab: { v: 1, tab: 'b', side: [] } }, '', '/mars/editor');
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
    act(() => { platform.navigate('/mars/other'); });
    expect([stamp()?.tab, tabs.screenKey]).toEqual(['b', '']);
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
});
