import { useEffect, useState, type ComponentProps } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createBasePathLocation, createRegistry, useUnsavedGuard, type MenuPlatform, type UnsavedGuardOptions } from '../../index';
import { SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTabOptional, useShareArrival, type LeaveRequest, type PaneScreen } from '../../host';
import { memoryStorage, noContext, testAdapter, testScreen, testSession, testSpace } from '../../testing';
import { stripDetailExpansion, withDetailExpansion, withPersonalSettings } from '../../links/detail-expansion';
import { readSpaceLast } from '../preferences';
import { splitWindow } from '../window-stamp';

const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys: ['q', 't'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House, component: testScreen,
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, features: { ...features, board: true }, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('first', { primary: true }), entry('second'), entry('third'), entry('hiding', { hiddenPageKeys: ['t'] }), entry('detail', { pageKeys: ['q', 'returnTo'] }),
    entry('refused', { permission: 'voc:view' }),
    entry('selecting', { repeatedPageKeys: ['q'], contextResetKeys: ['q'], panels: [{ id: 'source', title: { ko: '추세', en: 'Trend' }, queryInputs: {}, displayInputs: {}, grain: 'daily', endpoints: [],
      outputs: [{ key: 'q', action: 'pick', selection: { shape: 'set', dimension: 'equipment' } }] }] })],
});
const session = testSession(['platform:view']);
const KEY = 'personal-settings';
const third: PaneScreen = { menuId: 'third', params: {}, query: '?v=1&q=y' };

type At = 'left' | 'right';
type Screen = { platform: ReturnType<typeof useHostPlatform>; draft: string; setDraft: (draft: string) => void };
const shown: Partial<Record<At, Screen>> = {};
const mounts = { left: 0, right: 0 };
let tabs: ReturnType<typeof useMainTabOptional> = null;
let leave: LeaveRequest | null = null;
let share: ReturnType<typeof useShareArrival>;
let guardOptions: UnsavedGuardOptions = {};
function Probe({ at }: { at: At }) {
  const [draft, setDraft] = useState('');
  useUnsavedGuard(draft !== '', guardOptions);
  useEffect(() => { mounts[at] += 1; }, [at]);
  shown[at] = { platform: useHostPlatform(), draft, setDraft };
  return null;
}
/** One screen per tab and menu, as a shell keys it. */
function Keyed({ at }: { at: At }) {
  const { pathname } = useHostPlatform();
  return <Probe key={`${tabs?.screenKey ?? ''} ${pathname}`} at={at} />;
}
function Frame() {
  tabs = useMainTabOptional();
  leave = useLeaveRequest();
  share = useShareArrival();
  if (!tabs?.side) delete shown.right;
  return <><Keyed at="left" />{tabs && <SideScreenProvider onLeave={() => {}}><Keyed at="right" /></SideScreenProvider>}</>;
}
const left = () => shown.left!.platform;
const right = () => shown.right!.platform;

type Host = Partial<ComponentProps<typeof PlatformProvider>>;
const load = (host: Host = {}) => render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} {...host}><Frame /></PlatformProvider></I18nProvider>);
function start(url: string, host?: Host) {
  window.history.replaceState(null, '', url);
  return load(host);
}
/** jsdom runs a traversal as two chained zero-delay timers, and a guarded Back adds a correction: count hops, not time. */
const HOPS = 8;
const settle = (move: () => void) => act(async () => { move(); for (let i = 0; i < HOPS; i++) await new Promise(done => setTimeout(done, 0)); });
const go = (delta: number) => settle(() => window.history.go(delta));
const openWindow = () => act(() => { left().setSettingsOpen(true); });
const closeWindow = () => settle(() => { left().setSettingsOpen(false); });
const here = () => window.location.pathname + window.location.search;
const addressHasKey = () => new URLSearchParams(window.location.search).has(KEY);
const state = () => window.history.state as { apTab?: { side: PaneScreen[] }; apOver?: unknown } | null;
/** The window, as the host reads it, and what the address says. */
const isOpen = () => {
  expect(addressHasKey()).toBe(left().settingsOpen);
  return left().settingsOpen;
};
const both = [['with tabs', { mainTabs: true }], ['without tabs', {}]] as const;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
});
afterEach(() => {
  cleanup();
  document.getElementById('platform-main')?.remove();
  guardOptions = {}; leave = null; tabs = null;
  mounts.left = 0; mounts.right = 0;
  delete shown.left; delete shown.right;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe.each(both)('the covered screen moves while the window is open, %s', (_, host) => {
  it.each(['first', 'hiding'])('keeps the address %s wrote in place when the window closes', async menu => {
    start(`/mars/${menu}?v=1&q=x&t=old`, host);
    const { visit } = left();
    openWindow();
    act(() => { left().setPage({ q: 'y', t: 'new' }, { replace: true }); });
    expect(isOpen()).toBe(true);
    await closeWindow();
    expect([isOpen(), left().pageParam('q'), left().pageParam('t'), visit.isCurrent(), mounts.left]).toEqual([false, 'y', 'new', true, 1]);
    expect(here()).toBe(`/mars/${menu}?v=1&q=y${menu === 'hiding' ? '' : '&t=new'}`);
  });

  it('writes its own push in place, so one Back closes', async () => {
    start('/mars/hiding?v=1&q=x&t=old', host);
    openWindow();
    const { length } = window.history, { visit } = left();
    act(() => { left().setPage({ q: 'y', t: 'new' }); });
    act(() => { left().navigate('/mars/hiding?v=1&q=z&t=newer'); });
    expect([window.history.length, isOpen()]).toEqual([length, true]);
    await go(-1);
    expect([isOpen(), here(), left().pageParam('t'), visit.isCurrent(), mounts.left]).toEqual([false, '/mars/hiding?v=1&q=z', 'newer', true, 1]);
  });

  it('opens over the live address on Forward after a write in place', async () => {
    start('/mars/hiding?v=1&q=x&t=old', host);
    openWindow();
    await closeWindow();
    const { visit } = left();
    act(() => { left().setPage({ q: 'y', t: 'new' }, { replace: true }); });
    await go(1);
    expect([isOpen(), left().pageParam('q'), left().pageParam('t'), visit.isCurrent(), mounts.left]).toEqual([true, 'y', 'new', true, 1]);
    await closeWindow();
    expect([isOpen(), here(), left().pageParam('t')]).toEqual([false, '/mars/hiding?v=1&q=y', 'new']);
  });
});

describe('a screen beside the covered one', () => {
  const beside = () => [right().route?.menu.id, right().pageParam('q'), mounts.right];
  function openBeside() {
    const view = start('/mars/first?v=1&q=x', { mainTabs: true });
    act(() => { tabs!.setSide(third); });
    openWindow();
    return view;
  }

  it('stays on open and close, and both entries name it', async () => {
    openBeside();
    const side = [{ ...third, id: tabs!.sides[0]!.id }];
    expect([isOpen(), beside(), state()?.apTab?.side]).toEqual([true, ['third', 'y', 1], side]);
    await closeWindow();
    expect([isOpen(), beside(), state()?.apTab?.side]).toEqual([false, ['third', 'y', 1], side]);
  });

  it('stays when the window closes after a reload', async () => {
    const view = openBeside();
    const side = [{ ...third, id: tabs!.sides[0]!.id }];
    view.unmount();
    mounts.right = 0;
    load({ mainTabs: true });
    expect([isOpen(), beside()]).toEqual([true, ['third', 'y', 1]]);
    await closeWindow();
    expect([isOpen(), beside(), state()?.apTab?.side]).toEqual([false, ['third', 'y', 1], side]);
  });

  it.each([true, false])('keeps what it writes while covered, in place: %s', async replace => {
    openBeside();
    const { length } = window.history;
    act(() => { right().setPage({ q: 'late' }, { replace }); });
    expect([window.history.length, isOpen(), beside()]).toEqual([length, true, ['third', 'late', 1]]);
    await go(-1);
    expect([isOpen(), beside(), state()?.apTab?.side[0]?.query]).toEqual([false, ['third', 'late', 1], '?v=1&q=late']);
    await go(1);
    expect([isOpen(), beside()]).toEqual([true, ['third', 'late', 1]]);
  });

  it('keeps what it wrote while covered where the browser refuses to write it into the entry behind', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    openBeside();
    act(() => { right().setPage({ q: 'late' }, { replace: true }); });
    refuseNextReplace();
    await go(-1);
    expect([isOpen(), beside()]).toEqual([false, ['third', 'late', 1]]);
    act(() => { left().setPage({ q: 'y' }, { replace: true }); });
    expect(state()?.apTab?.side[0]?.query).toBe('?v=1&q=late');
  });
});

describe.each(both)('opening and closing over the same screen, %s', (_, host) => {
  const undo = () => settle(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true })); });
  const ways: [string, () => Promise<void>][] = [['the API', closeWindow], ['Back', () => go(-1)]];

  it.each(ways)('leaves the visit, the scroll and the way back alone, closed by %s', async (_way, close) => {
    start('/mars/first?v=1&q=x', host);
    act(() => { left().navigate(left().resolveLink('detail', { returnTo: true }).href!); });
    const scrollTo = vi.fn();
    document.body.appendChild(Object.assign(document.createElement('div'), { id: 'platform-main', scrollTo }));
    const { visit } = left(), url = here(), { length } = window.history, seen = () => [visit.isCurrent(), mounts.left, scrollTo.mock.calls.length, left().returnOrigin().recorded, left().url];
    const before = [true, 2, 0, true, url];
    expect(seen()).toEqual(before);
    openWindow();
    openWindow();
    expect([isOpen(), window.history.length, seen()]).toEqual([true, length + 1, before]);
    await close();
    expect([isOpen(), here(), seen()]).toEqual([false, url, before]);
    await go(1);
    expect([isOpen(), seen()]).toEqual([true, before]);
    await close();
    await go(-1);
    expect([left().route?.menu.id, isOpen()]).toEqual(['first', false]);
  });

  it.each(ways)('keeps the last selection undoable, and undoes nothing while open, closed by %s', async (_way, close) => {
    start('/mars/selecting?v=1', host);
    act(() => { left().setPage({ q: 'A' }); });
    openWindow();
    await undo();
    expect([isOpen(), left().pageParam('q')]).toEqual([true, 'A']);
    await close();
    await undo();
    expect([isOpen(), left().pageParam('q')]).toEqual([false, null]);
  });

  it.each(['', '=1', '=motion'])('opens over the screen of a link with the key%s and closes in place', async value => {
    start(`/mars/hiding?v=1&q=x&t=kept&${KEY}${value}`, host);
    const { visit } = left(), { length } = window.history;
    expect([isOpen(), mounts.left, left().url]).toEqual([true, 1, '/mars/hiding?v=1&q=x']);
    await closeWindow();
    expect([isOpen(), here(), left().pageParam('t'), window.history.length, visit.isCurrent(), mounts.left]).toEqual([false, '/mars/hiding?v=1&q=x', 'kept', length, true, 1]);
  });

  it('goes back when it closes after a reload', async () => {
    const view = start('/mars/first?v=1&q=x', host);
    openWindow();
    view.unmount();
    load(host);
    const back = vi.spyOn(window.history, 'go');
    await settle(() => { left().setSettingsOpen(false); left().setSettingsOpen(false); });
    expect([isOpen(), here(), back.mock.calls]).toEqual([false, '/mars/first?v=1&q=x', [[-1]]]);
    await go(1);
    expect(isOpen()).toBe(true);
  });

  it('closes in place where the browser refuses to go back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    start('/mars/first?v=1&q=x', host);
    openWindow();
    vi.spyOn(window.history, 'go').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
    await closeWindow();
    expect([isOpen(), here(), state()?.apOver]).toEqual([false, '/mars/first?v=1&q=x', { v: 1, step: expect.any(String) }]);
  });

  it.each([{ leaves: 'path' }, { leaves: 'address' }, { leaves: { pageKeys: ['q', KEY] } }] as const)('never asks about input under %o, but another menu does', async options => {
    guardOptions = options;
    start('/mars/first?v=1&q=x', host);
    act(() => { shown.left!.setDraft('typed'); });
    const asked = () => [leave, shown.left?.draft];
    openWindow();
    await closeWindow();
    expect([isOpen(), asked()]).toEqual([false, [null, 'typed']]);
    await go(1);
    expect([isOpen(), asked()]).toEqual([true, [null, 'typed']]);
    await go(-1);
    expect([isOpen(), asked()]).toEqual([false, [null, 'typed']]);
    openWindow();
    act(() => { left().navigate('/mars/second'); });
    expect([leave !== null, isOpen()]).toEqual([true, true]);
    act(() => { leave!.confirm(); });
    expect([here(), isOpen()]).toEqual(['/mars/second', false]);
  });

  it('is left behind by a move to another menu, and is there again on Back', async () => {
    start('/mars/first?v=1&q=x', host);
    openWindow();
    const { length } = window.history;
    act(() => { left().navigate(`/mars/second?v=1&${KEY}=1`); });
    expect([here(), isOpen(), window.history.length, state()?.apOver]).toEqual(['/mars/second?v=1', false, length + 1, undefined]);
    await go(-1);
    expect([left().pathname, isOpen()]).toEqual(['/mars/first', true]);
    await closeWindow();
    expect([here(), isOpen()]).toEqual(['/mars/first?v=1&q=x', false]);
  });

  it('closes in place once the entry behind shows another screen', async () => {
    start('/mars/first?v=1&q=x', host);
    openWindow();
    await closeWindow();
    act(() => { left().navigate('/mars/second?v=1', { replace: true }); });
    await go(1);
    expect([left().pathname, isOpen()]).toEqual(['/mars/first', true]);
    await closeWindow();
    expect([here(), isOpen()]).toEqual(['/mars/first?v=1&q=x', false]);
  });

  it('opens as one step from a link to the shown address', async () => {
    start('/mars/first?v=1&q=x', host);
    const { visit } = left();
    act(() => { left().navigate(`/mars/first?v=1&q=x&${KEY}=1`); });
    expect([isOpen(), visit.isCurrent()]).toEqual([true, true]);
    await closeWindow();
    expect([isOpen(), here(), visit.isCurrent()]).toEqual([false, '/mars/first?v=1&q=x', true]);
    await go(1);
    expect(isOpen()).toBe(true);
  });
});

describe.each(both)('an entry of the window reached another way than from the screen behind it, %s', (_, host) => {
  const replaced: [string, string, () => void][] = [
    ['the same path', '/mars/first?v=1&q=new', () => left().setPage({ q: 'new' }, { replace: true })],
    ['another path', '/mars/second?v=1&q=new', () => { left().navigate('/mars/second?v=1&q=new', { replace: true }); }],
  ];
  it.each(replaced.flatMap(([name, url, replace]) => [false, true].map(dirty => [name, dirty ? 'with' : 'without', url, replace, dirty] as const)))(
    'closes in place, and the entry behind keeps the address on %s it got since, %s typed input', async (_name, _typed, url, replace, dirty) => {
      guardOptions = { leaves: 'address' };
      start('/mars/first?v=1&q=old', host);
      openWindow();
      act(() => { left().navigate('/mars/third?v=1'); });
      await go(-2);
      act(replace);
      await go(2);
      await go(-1);
      expect([isOpen(), left().pathname, left().pageParam('q')]).toEqual([true, '/mars/first', 'old']);
      if (dirty) act(() => { shown.left!.setDraft('typed'); });
      const { visit } = left();
      await closeWindow();
      expect([isOpen(), here(), leave, visit.isCurrent(), shown.left!.draft]).toEqual([false, '/mars/first?v=1&q=old', null, true, dirty ? 'typed' : '']);
      if (dirty) act(() => { shown.left!.setDraft(''); });
      await go(-1);
      expect([isOpen(), here(), visit.isCurrent()]).toEqual([false, url, false]);
    });

  it('closes in place after another menu, and one more Back shows the same screen', async () => {
    start('/mars/first?v=1&q=x', host);
    const { visit } = left();
    openWindow();
    act(() => { left().navigate('/mars/second?v=1'); });
    await go(-1);
    const back = vi.spyOn(window.history, 'go'), again = left().visit;
    await closeWindow();
    expect([isOpen(), here(), back.mock.calls, visit.isCurrent(), again.isCurrent()]).toEqual([false, '/mars/first?v=1&q=x', [], false, true]);
    await go(-1);
    expect([isOpen(), here(), again.isCurrent()]).toEqual([false, '/mars/first?v=1&q=x', true]);
  });

  it('stays so after a reload', async () => {
    const view = start('/mars/first?v=1&q=x', host);
    openWindow();
    act(() => { left().navigate('/mars/second?v=1'); });
    await go(-1);
    view.unmount();
    load(host);
    const back = vi.spyOn(window.history, 'go');
    await closeWindow();
    expect([isOpen(), here(), back.mock.calls]).toEqual([false, '/mars/first?v=1&q=x', []]);
  });
});

describe.each(both)('a close in place keeps what the screen had, %s', (_, host) => {
  const undo = () => settle(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true })); });
  const ways: [string, () => Promise<void>][] = [
    ['after a refused Back', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(window.history, 'go').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
      await closeWindow();
    }],
    ['after a jump over the screen behind', async () => {
      await go(-2);
      await go(2);
      expect(isOpen()).toBe(true);
      await closeWindow();
    }],
  ];

  it.each(ways)('undoes the last selection at once %s', async (_way, close) => {
    start('/mars/selecting?v=1', host);
    act(() => { left().setPage({ q: 'A' }); });
    openWindow();
    await close();
    expect([isOpen(), left().pageParam('q')]).toEqual([false, 'A']);
    await undo();
    expect([isOpen(), left().pageParam('q')]).toEqual([false, null]);
  });

  it.each(ways)('undoes it once, as before the window, %s and Back', async (_way, close) => {
    start('/mars/selecting?v=1', host);
    act(() => { left().setPage({ q: 'A' }); });
    act(() => { left().setPage({ q: 'B' }); });
    openWindow();
    await close();
    await go(-1);
    expect(left().pageParam('q')).toBe('B');
    await undo();
    expect(left().pageParam('q')).toBe('A');
    await undo();
    expect(left().pageParam('q')).toBe(null);
  });

  it.each(ways)('keeps the visit and the recorded way back %s, then Back and Forward', async (_way, close) => {
    start('/mars/first?v=1&q=x', host);
    act(() => { left().navigate(left().resolveLink('detail', { returnTo: true }).href!); });
    const url = here();
    openWindow();
    await close();
    const { visit } = left(), seen = () => [isOpen(), here(), visit.isCurrent(), left().returnOrigin().recorded];
    expect(seen()).toEqual([false, url, true, true]);
    await go(-1);
    expect(seen()).toEqual([false, url, true, true]);
    await go(1);
    expect(seen()).toEqual([false, url, true, true]);
    await go(-2);
    expect(left().route?.menu.id).toBe('first');
    await go(2);
    expect([here(), left().returnOrigin().recorded]).toEqual([url, true]);
  });
});

const refuseNextReplace = () => vi.spyOn(window.history, 'replaceState').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
const unavailable = async () => ({ ok: false, reason: 'unavailable' }) as const;
const short: Host = { addressMode: 'state', addressStates: { put: unavailable, open: unavailable } };
const everyHost = both.flatMap(([name, host]) => [[`${name}, long addresses`, host], [`${name}, short addresses`, { ...host, ...short }]] as const);

describe.each(everyHost)('only the running document proves which entry is behind, %s', (_, host) => {
  const seen = () => [left().settingsOpen, left().route?.menu.id, left().pageParam('q')];
  /** Second, First at `before`, and the window over First, which wrote `edited` under it. */
  function writeUnderWindow() {
    start('/mars/second?v=1', host);
    act(() => { left().navigate('/mars/first?v=1&q=before'); });
    openWindow();
    act(() => { left().setPage({ q: 'edited' }, { replace: true }); });
  }

  it('keeps what was written under the window after a jump out and Forward one by one', async () => {
    writeUnderWindow();
    await go(-2);
    await go(1);
    expect(seen()).toEqual([false, 'first', 'before']);
    await go(1);
    expect(seen()).toEqual([true, 'first', 'edited']);
    await closeWindow();
    expect(seen()).toEqual([false, 'first', 'edited']);
    await go(-1);
    expect(seen()).toEqual([false, 'first', 'before']);
  });

  it('shows what the window entry says after a document loaded on the one behind', async () => {
    writeUnderWindow();
    await go(-2);
    await go(1);
    cleanup();
    load(host);
    await go(1);
    expect(seen()).toEqual([true, 'first', 'edited']);
  });

  it('shows the reached entry where the browser refuses to clear its marker, and writes to that one', async () => {
    const reported = vi.fn(async (_report: { name?: string }) => ({ accepted: true }));
    start('/mars/first?v=1&q=covered', { ...host, adapter: testAdapter({ session: () => session, reportClientError: reported }) });
    openWindow();
    act(() => { left().navigate('/mars/third?v=1&q=other'); });
    const refused = refuseNextReplace();
    await go(-1);
    expect(refused).toHaveBeenCalled();
    expect(seen()).toEqual([true, 'first', 'covered']);
    expect(reported.mock.calls.map(([{ name }]) => name)).toEqual(['SettingsWindowHistoryError']);
    expect(state()?.apOver).toMatchObject({ back: true });
    act(() => { left().setPage({ q: 'new' }, { replace: true }); });
    expect(state()?.apOver).toEqual({ v: 1, step: expect.any(String) });
    const back = vi.spyOn(window.history, 'go');
    await closeWindow();
    expect([seen(), back.mock.calls]).toEqual([[false, 'first', 'new'], []]);
    await go(1);
    expect(seen()).toEqual([false, 'third', 'other']);
    await go(-2);
    expect(seen()).toEqual([false, 'first', 'covered']);
  });

  it('keeps the pair where the person stays after a guarded Back, and ends it where they leave', async () => {
    start('/mars/second?v=1', host);
    act(() => { left().navigate('/mars/first?v=1&q=x'); });
    openWindow();
    act(() => { shown.left!.setDraft('typed'); });
    await go(-2);
    act(() => { leave!.cancel(); });
    const back = vi.spyOn(window.history, 'go');
    await closeWindow();
    expect([seen(), back.mock.calls, shown.left!.draft]).toEqual([[false, 'first', 'x'], [[-1]], 'typed']);
    await go(1);
    await go(-2);
    await settle(() => { leave!.confirm(); });
    expect(seen()).toEqual([false, 'second', null]);
    await go(2);
    back.mockClear();
    await closeWindow();
    expect([seen(), back.mock.calls]).toEqual([[false, 'first', 'x'], []]);
  });

  it('brings the live screen back where the browser refuses to write it into the entry behind', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeUnderWindow();
    refuseNextReplace();
    await go(-1);
    expect(seen()).toEqual([false, 'first', 'edited']);
    act(() => { left().setPage({ q: 'new' }, { replace: true }); });
    await go(1);
    expect(seen()).toEqual([true, 'first', 'new']);
  });
});

describe.each(both)('a refused rewrite of a reached entry says which one it was, %s', (_, host) => {
  const reported = vi.fn(async (_report: { name?: string }) => ({ accepted: true }));
  const names = () => reported.mock.calls.map(([{ name }]) => name);
  const reporting = () => ({ ...host, adapter: testAdapter({ session: () => session, reportClientError: reported }) });
  beforeEach(() => { reported.mockClear(); });

  it('an arrival whose address names a hidden key, where no window was ever open', async () => {
    window.history.replaceState(null, '', '/mars/hiding?v=1&q=x&t=kept');
    window.history.pushState(null, '', '/mars/third?v=1');
    load(reporting());
    const refused = refuseNextReplace();
    await go(-1);
    expect(refused).toHaveBeenCalled();
    expect([left().route?.menu.id, left().pageParam('q'), left().pageParam('t')]).toEqual(['hiding', 'x', 'kept']);
    act(() => { left().setPage({ q: 'new' }, { replace: true }); });
    expect([here(), left().pageParam('t'), window.history.state]).toEqual(['/mars/hiding?v=1&q=new', 'kept', expect.objectContaining({ apHidden: { v: 1, pairs: [['t', 'kept']] } })]);
    expect(names()).toEqual(['ArrivalRewriteError']);
  });

  it('the live screen written into the entry behind the window', async () => {
    start('/mars/first?v=1&q=before', reporting());
    openWindow();
    act(() => { left().setPage({ q: 'edited' }, { replace: true }); });
    const refused = refuseNextReplace();
    await go(-1);
    expect(refused).toHaveBeenCalled();
    expect([isOpen(), left().pageParam('q')]).toEqual([false, 'edited']);
    expect(names()).toEqual(['SettingsWindowHistoryError']);
  });
});

describe.each(everyHost)('a refused opening leaves the last selection undoable, %s', (_, host) => {
  const undo = () => settle(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true })); });
  const named = !('mainTabs' in host);
  const refusals: [string, () => void][] = [
    ...(named ? [['naming the covered entry', () => { refuseNextReplace(); }] satisfies [string, () => void]] : []),
    ['the push', () => { vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); }); }],
  ];
  it.each(refusals)('at %s', async (_at, refuse) => {
    start('/mars/selecting?v=1', host);
    act(() => { left().setPage({ q: 'A' }); });
    refuse();
    expect(openWindow).toThrow(DOMException);
    expect([left().settingsOpen, left().pageParam('q')]).toEqual([false, 'A']);
    await undo();
    expect(left().pageParam('q')).toBe(null);
  });

  it('also from the entry ahead, which undoes to the one that was named', async () => {
    start('/mars/selecting?v=1', host);
    act(() => { left().setPage({ q: 'A' }); });
    act(() => { left().setPage({ q: 'B' }); });
    await go(-1);
    vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => { throw new DOMException('rate', 'SecurityError'); });
    expect(openWindow).toThrow(DOMException);
    await go(1);
    const { length } = window.history;
    await undo();
    expect([left().pageParam('q'), window.history.length]).toEqual(['A', length]);
    await undo();
    expect(left().pageParam('q')).toBe(null);
  });
});

describe.each(both)('a link to the shown address with the key, %s', (_, host) => {
  it('keeps the hidden values it does not name', async () => {
    // A push drops the entries ahead that an earlier test left, which `history.length` counts.
    window.history.pushState(null, '', '/');
    start('/mars/hiding?v=1&q=x&t=kept', host);
    const { visit } = left(), { length } = window.history, seen = () => [isOpen(), left().pageParam('t'), visit.isCurrent(), window.history.length];
    act(() => { left().navigate(`/mars/hiding?v=1&q=x&${KEY}=1`); });
    expect([seen(), state()?.apOver]).toEqual([[true, 'kept', true, length + 1], expect.anything()]);
    await closeWindow();
    expect([seen(), here()]).toEqual([[false, 'kept', true, length + 1], '/mars/hiding?v=1&q=x']);
  });

  it('takes the hidden values it names', () => {
    start('/mars/hiding?v=1&q=x&t=kept', host);
    act(() => { left().navigate(`/mars/hiding?v=1&q=x&t=named&${KEY}=1`); });
    expect([isOpen(), left().pageParam('t')]).toEqual([true, 'named']);
  });
});

describe.each(both)('a location that cannot read entry state, %s', (_, host) => {
  it('opens and closes in place, and a covered write is not rolled back', async () => {
    const { readState: _readState, ...location } = createBasePathLocation('/');
    start('/mars/second?v=1', { ...host, location });
    act(() => { left().navigate('/mars/first?v=1&q=old'); });
    const { visit } = left(), { length } = window.history, seen = () => [isOpen(), left().pageParam('q'), visit.isCurrent(), window.history.length];
    openWindow();
    expect(seen()).toEqual([true, 'old', true, length]);
    act(() => { left().setPage({ q: 'new' }, { replace: true }); });
    await closeWindow();
    expect([seen(), here()]).toEqual([[false, 'new', true, length], '/mars/first?v=1&q=new']);
    openWindow();
    await go(-1);
    expect([isOpen(), here()]).toEqual([false, '/mars/second?v=1']);
    await go(1);
    expect([isOpen(), left().pageParam('q')]).toEqual([true, 'new']);
  });
});

describe.each([['long addresses', {}], ['short addresses', short]] as const)('screens that are no open menu, with %s', (_, host) => {
  it.each([['/board?sheet=s1', 'board'], ['/mars/refused', null], ['/mars/nowhere', null]] as const)('opens over %s and keeps what it shows', async (url, platformScreen) => {
    start(url, host);
    const screen = () => [left().url, left().platformScreen, mounts.left], before = [url, platformScreen, 1];
    expect(screen()).toEqual(before);
    openWindow();
    expect([left().settingsOpen, new URLSearchParams(window.location.search).get(KEY), screen()]).toEqual([true, '1', before]);
    await closeWindow();
    expect([left().settingsOpen, here(), screen()]).toEqual([false, url, before]);
    cleanup();
    mounts.left = 0;
    start(url + (url.includes('?') ? '&' : '?') + KEY + '=1', host);
    expect([left().settingsOpen, screen()]).toEqual([true, before]);
    await closeWindow();
    expect([left().settingsOpen, here(), screen()]).toEqual([false, url, before]);
  });

  it('stays closed on a share link that is not resolved', () => {
    start(`/share/AAAAAAAAAAAAAAAA?${KEY}=1`, host);
    expect([left().platformScreen, left().settingsOpen]).toEqual(['share', false]);
    const { length } = window.history;
    openWindow();
    expect([left().settingsOpen, window.history.length]).toEqual([false, length]);
  });
});

describe('short addresses', () => {
  it('names the open window in the stored address, and closes back to the one before', async () => {
    const view = start('/mars/first?v=1&q=x', short);
    const address = here();
    expect(address).toBe(`/mars/first?s=${addressStateId('/mars/first?v=1&q=x')}`);
    openWindow();
    expect([left().settingsOpen, here(), left().url]).toEqual([true, `/mars/first?s=${addressStateId(`/mars/first?v=1&q=x&${KEY}=1`)}`, '/mars/first?v=1&q=x']);
    view.unmount();
    load(short);
    expect([left().settingsOpen, left().pageParam('q')]).toEqual([true, 'x']);
    act(() => { left().setPage({ q: 'y' }); });
    await closeWindow();
    expect([left().settingsOpen, left().pageParam('q'), here()]).toEqual([false, 'y', `/mars/first?s=${addressStateId('/mars/first?v=1&q=y')}`]);
  });

  it.each(both)('stays short over a menu without a query, %s', async (_, host) => {
    const view = start('/mars/first', { ...short, ...host }), { visit } = left();
    const address = `/mars/first?s=${addressStateId(`/mars/first?v=1&${KEY}=1`)}`;
    openWindow();
    expect([left().settingsOpen, here(), left().url, visit.isCurrent()]).toEqual([true, address, '/mars/first', true]);
    await closeWindow();
    expect([left().settingsOpen, here(), left().url, visit.isCurrent()]).toEqual([false, '/mars/first', '/mars/first', true]);
    await go(1);
    expect([left().settingsOpen, here(), left().url, visit.isCurrent()]).toEqual([true, address, '/mars/first', true]);
    view.unmount();
    load({ ...short, ...host });
    expect([left().settingsOpen, here(), left().url]).toEqual([true, address, '/mars/first']);
    await go(-1);
    expect([left().settingsOpen, here(), left().url]).toEqual([false, '/mars/first', '/mars/first']);
  });

  it('opens over the screen of a long link, and closes in place', async () => {
    start(`/mars/first?${KEY}=1&q=x`, short);
    expect([left().settingsOpen, left().pageParam('q'), here()]).toEqual([true, 'x', expect.stringMatching(/^\/mars\/first\?s=\w+$/)]);
    await closeWindow();
    expect([left().settingsOpen, left().pageParam('q')]).toEqual([false, 'x']);
  });

  it('is not over a short link that is not resolved', async () => {
    const open = vi.fn(unavailable), id = addressStateId('/mars/first?v=1&q=z'), host: Host = { addressMode: 'state', addressStates: { put: unavailable, open } };
    // A short link holds its id alone, so one with the key is damaged and asks the server for nothing.
    const damaged = `/mars/first?s=${id}&${KEY}=1`, view = start(damaged, host);
    expect(splitWindow(damaged, true)).toEqual({ url: damaged });
    await settle(() => {});
    expect([left().settingsOpen, share, open.mock.calls.length]).toEqual([false, { kind: 'unavailable', fallbackHref: '/mars/first' }, 0]);
    view.unmount();
    start('/mars/first?v=1&q=x', host);
    openWindow();
    await settle(() => { left().navigate(`/mars/first?s=${id}`); });
    expect([left().settingsOpen, here()]).toEqual([false, `/mars/first?s=${id}`]);
    expect(open).toHaveBeenCalledWith(id, expect.anything());
  });

  it('copies the address of the screen without the window', async () => {
    const put = vi.fn(async (_href: string, { id }: { id: string }) => ({ ok: true as const, value: { id, expiresAt: Date.now() + 100_000 } }));
    start('/mars/first?v=1&q=x', { addressMode: 'state', addressStates: { put, open: unavailable } });
    const address = here();
    openWindow();
    await expect(left().ensureAddressStored!()).resolves.toBe(window.location.origin + address);
  });
});

describe('the key belongs to the platform', () => {
  it('stays through a write of the other presentation key, and the other way round', async () => {
    start('/mars/first?v=1&q=x', { mainTabs: true });
    act(() => { left().setDetailExpanded(true); });
    openWindow();
    expect(here()).toBe(`/mars/first?v=1&q=x&expand=1&${KEY}=1`);
    act(() => { left().setDetailExpanded(false); });
    expect([here(), isOpen()]).toEqual([`/mars/first?v=1&q=x&${KEY}=1`, true]);
    act(() => { left().setDetailExpanded(true); });
    await closeWindow();
    expect([left().detailExpanded, here()]).toEqual([true, '/mars/first?v=1&q=x&expand=1']);
    const url = `/a?q=1&expand=1&${KEY}=1`;
    expect([withDetailExpansion(url, false), withPersonalSettings(url, false), stripDetailExpansion(url)]).toEqual([`/a?q=1&${KEY}=1`, '/a?q=1&expand=1', '/a?q=1']);
  });

  it('is in nothing that is stored, copied or linked', () => {
    start(`/mars/second?v=1&q=x&${KEY}=1`, { mainTabs: true });
    act(() => { tabs!.setSeveral(true); left().toggleFavorite('second'); });
    act(() => { left().setPage({ q: 'y' }); });
    const host = left();
    expect(isOpen()).toBe(true);
    // Return origin, share link and VOC information are made of these.
    const said = [host.url, host.appliedUrl, host.page, host.extras, host.pageParam(KEY), host.resolveLink('detail', { returnTo: true }).href, host.resolveLink('first').href,
      host.readRecent(), host.spaceResume(spaceId('mars')), host.favorites, readSpaceLast(session.user.id)];
    expect(JSON.stringify(said)).not.toContain(KEY);
    expect(host.readRecent()).toHaveLength(1);
    for (const storage of [localStorage, sessionStorage]) for (let i = 0; i < storage.length; i++) expect(storage.getItem(storage.key(i)!)).not.toContain(KEY);
    expect(sessionStorage.getItem(`platform:tab-at:${session.user.id}`)).toBe('/mars/second?v=1&q=y');
    act(() => { host.navigate(host.resolveLink('detail', { returnTo: true }).href!); });
    expect(left().returnOrigin()).toMatchObject({ href: '/mars/second?v=1&q=y', recorded: true });
  });

  it('is refused by a page write', () => {
    start('/mars/first?v=1');
    expect(() => left().setPage({ [KEY]: '1' })).toThrow(`${KEY} is a reserved platform key`);
    expect(here()).toBe('/mars/first?v=1');
  });

  it('is no part of the menu surface, and a pane cannot open the window', () => {
    // @ts-expect-error the settings window is the host's
    type Open = MenuPlatform['settingsOpen'];
    // @ts-expect-error the settings window is the host's
    type SetOpen = MenuPlatform['setSettingsOpen'];
    void (null as unknown as [Open, SetOpen]);
    start('/mars/first?v=1', { mainTabs: true });
    act(() => { tabs!.setSide(third); });
    act(() => { right().setSettingsOpen(true); });
    expect([right().settingsOpen, isOpen()]).toEqual([false, false]);
    openWindow();
    act(() => { right().setSettingsOpen(false); });
    expect([right().settingsOpen, isOpen()]).toEqual([false, true]);
  });
});

describe('several tabs', () => {
  const at = () => sessionStorage.getItem(`platform:tab-at:${session.user.id}`);
  function openTwo() {
    start('/mars/first?v=1&q=x', { mainTabs: true });
    act(() => { tabs!.setSeveral(true); });
    openWindow();
    expect([isOpen(), at()]).toEqual([true, '/mars/first?v=1&q=x']);
  }
  const writes: [string, (url: string) => boolean][] = [['opens', url => tabs!.open('b', url)], ['closes', url => tabs!.activate('b', url, [], { replace: true })], ['changes', url => tabs!.activate('b', url)]];

  it.each(writes)('drops the window where a person %s a tab, also at the same address', (_, write) => {
    openTwo();
    act(() => { write('/mars/first?v=1&q=x'); });
    expect([tabs!.tab, isOpen(), state()?.apOver, at()]).toEqual(['b', false, undefined, '/mars/first?v=1&q=x']);
  });

  it('gives the tab and the screen that an entry names on the way back', async () => {
    openTwo();
    act(() => { tabs!.open('b', '/mars/second?v=1'); });
    openWindow();
    await go(-1);
    expect([tabs!.tab, left().pathname, isOpen()]).toEqual(['b', '/mars/second', false]);
    await go(-1);
    expect([tabs!.tab, left().url, isOpen(), at()]).toEqual(['a', '/mars/first?v=1&q=x', true, '/mars/first?v=1&q=x']);
    await go(-1);
    expect([tabs!.tab, here(), isOpen()]).toEqual(['a', '/mars/first?v=1&q=x', false]);
    act(() => { tabs!.activate('c', '/mars/first?v=1&q=x', [], { replace: true }); });
    await go(1);
    expect([tabs!.tab, left().url, isOpen()]).toEqual(['a', '/mars/first?v=1&q=x', true]);
    await closeWindow();
    expect([tabs!.tab, isOpen()]).toEqual(['a', false]);
  });
});

describe('where an address enters', () => {
  const at = () => sessionStorage.getItem(`platform:tab-at:${session.user.id}`);
  const long = '/mars/first?v=1&q=x', id = addressStateId(long), damaged = `/mars/first?s=${id}&${KEY}=1`;

  it.each([['a damaged short address', damaged, `/mars/first?s=${id}`], ['a valid short address', `/mars/first?s=${id}`, damaged]])('%s keeps a tab apart from the one it resembles', (_, shownUrl, url) => {
    const host: Host = { ...short, mainTabs: true };
    // The short address is known to this browser.
    start(long, host);
    cleanup();
    start(shownUrl, host);
    act(() => { tabs!.setSeveral(true); });
    expect(tabs!.tab).toBe('a');
    cleanup();
    start(url, host);
    expect([tabs!.several, tabs!.tab === 'a', left().settingsOpen]).toEqual([true, false, false]);
  });

  it.each<[string, string, Host]>([
    ['a share link, long addresses', `/share/AAAAAAAAAAAAAAAA?${KEY}=1`, {}], ['a share link, short addresses', `/share/AAAAAAAAAAAAAAAA?${KEY}=1`, short], ['a damaged short address', damaged, short],
  ])('that is not resolved never opens the window: %s', async (_, url, mode) => {
    const host: Host = { ...mode, mainTabs: true }, seen = () => [tabs!.tab, left().settingsOpen, here(), at()], as = ['a', false, url, url];
    start(url, host);
    act(() => { tabs!.setSeveral(true); });
    expect(seen()).toEqual(as);
    cleanup();
    load(host);
    expect([seen(), 'reload']).toEqual([as, 'reload']);
    cleanup();
    start(url, host);
    expect([seen(), 'login']).toEqual([as, 'login']);
    act(() => { tabs!.open('b', '/mars/second?v=1'); });
    expect([tabs!.tab, at()]).toEqual(['b', '/mars/second?v=1']);
    await go(-1);
    expect([seen(), 'shown again']).toEqual([as, 'shown again']);
  });

  it('finds the tab of an expanded screen by its long and its short address, also with an empty cache', () => {
    const url = `${long}&expand=1`, host: Host = { ...short, mainTabs: true };
    start(url, host);
    act(() => { tabs!.setSeveral(true); });
    expect([at(), left().detailExpanded]).toEqual([url, true]);
    for (const next of [url, `/mars/first?s=${addressStateId(url)}`, url]) {
      cleanup();
      localStorage.clear();
      start(next, host);
      expect([next, tabs!.tab]).toEqual([next, 'a']);
    }
  });
});

describe.each([['long addresses', {}], ['short addresses', short]] as const)('the screen beside the first one never has the key, with %s', (_, host) => {
  const query = `?v=1&expand=1&q=a%2Bb+c&${KEY}=1&t=x`, clean = { ...third, query: '?v=1&expand=1&q=a%2Bb+c&t=x' };
  const stored = () => [tabs!.side, state()?.apTab?.side];

  it.each<[string, () => boolean]>([
    ['set', () => tabs!.setSide({ ...third, query })],
    ['opened with a tab', () => tabs!.open('b', '/mars/second?v=1', { side: [{ ...third, query }] })],
    ['brought forward with a tab', () => tabs!.activate('b', '/mars/second?v=1', [{ ...third, query }])],
  ])('%s', (_way, write) => {
    start('/mars/first?v=1', { ...host, mainTabs: true });
    act(() => { expect(write()).toBe(true); });
    const saved = _way === 'set' ? { ...clean, id: tabs!.sides[0]!.id } : clean;
    expect([stored(), left().settingsOpen]).toEqual([[clean, [saved]], false]);
    const { length } = window.history;
    act(() => { expect(tabs!.setSide({ ...third, query })).toBe(false); });
    expect(window.history.length).toBe(length);
  });

  it('moved by its own menu, and read from an entry', () => {
    start('/mars/first?v=1', { ...host, mainTabs: true });
    act(() => { tabs!.setSide(third); });
    act(() => { right().navigate(`/mars/third${query}`); });
    expect([stored(), right().settingsOpen]).toEqual([[clean, [{ ...clean, id: tabs!.sides[0]!.id }]], false]);
    cleanup();
    const { apTab } = state()!;
    window.history.replaceState({ ...state(), apTab: { ...apTab, side: [{ ...third, query }] } }, '');
    load({ ...host, mainTabs: true });
    expect([tabs!.side, right().url, right().settingsOpen]).toEqual([clean, `/mars/third${clean.query}`, false]);
  });
});

describe.each(everyHost)('a login returns to the open window as a new document, %s', (_, host) => {
  it('closes in place and keeps the latest filter; the entry behind stays one more Back stop', async () => {
    start('/mars/third?v=1', host);
    act(() => { left().navigate('/mars/first?v=1&q=old'); });
    openWindow();
    act(() => { left().setPage({ q: 'latest' }, { replace: true }); });
    cleanup();
    // The new entry has no state of its own, so nothing in it says what is behind.
    start(`/mars/first?v=1&q=latest&${KEY}=1`, host);
    const go1 = vi.spyOn(window.history, 'go'), { length } = window.history;
    expect([left().settingsOpen, left().pageParam('q')]).toEqual([true, 'latest']);
    await closeWindow();
    expect([left().settingsOpen, left().pageParam('q'), go1.mock.calls.length, window.history.length]).toEqual([false, 'latest', 0, length]);
    await go(-1);
    expect([left().pathname, left().pageParam('q')]).toEqual(['/mars/first', 'old']);
    await go(-1);
    expect(left().pathname).toBe('/mars/third');
  });
});
