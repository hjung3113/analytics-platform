import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useDrill, useUnsavedGuard, type DrillState } from '../../index';
import { PaneQueryDraftProvider, PaneScreenProvider, SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, useRecentScreens, type HostPlatform, type LeaveRequest, type PaneScreen, type RecentScreens } from '../../host';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';

const label = (text: string) => ({ ko: text, en: text });
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: label(id), description: label(''), icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true },
  pageKeys: ['type', 'module', 'basis', 'picked', 'row', 'source', 'returnTo'], repeatedPageKeys: ['picked'], contextResetKeys: ['type', 'module', 'basis', 'picked'],
  drill: {
    levels: [{ key: 'type', label: label('Type') }, { key: 'module', label: label('Module'), basisKey: 'basis', bases: [{ id: 'day', label: 'Day' }], valueLabel: (value: string) => `#${value}` }],
    resetKeys: ['picked', 'row', 'source'], viewKeys: ['source'],
  }, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: label('G'), icon: House, space: spaceId('mars') }],
  menus: [entry('a', { primary: true }), entry('b'), entry('one', { path: '/mars/one/:id' })],
});
const PERIOD = 'from=2026-09-01T00%3A00%3A00&to=2026-09-03T00%3A00%3A00';
const at = (menu: string, more = '') => `/mars/${menu}?v=1&${PERIOD}&scopeId=S1${more}`;

type Screen = { recent: RecentScreens; drill: DrillState; platform: HostPlatform; edit: (on: boolean) => void };
const shown: Partial<Record<string, Screen>> = {};
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;
function Probe({ name }: { name: string }) {
  const [dirty, edit] = useState(false);
  useUnsavedGuard(dirty, { leaves: 'address' });
  shown[name] = { recent: useRecentScreens(), drill: useDrill(), platform: useHostPlatform(), edit };
  return null;
}
function Frame() {
  tabs = useMainTab();
  leave = useLeaveRequest();
  return <><Probe name="main" /><SideScreenProvider onLeave={vi.fn()}><Probe name="side" /></SideScreenProvider></>;
}
const main = () => shown.main!;
const side = () => shown.side!;
/** The rows other than the screen that is shown, newest first: the values of their steps. */
const seen = ({ recent } = main()) => recent.screens.filter(row => !row.current).map(row => row.trail.map(step => step.value).join('/') || 'all');
const drill = (key: string, value: string, screen = main) => { act(() => { screen().drill.enter(key, value); }); };

const person = testSession(['platform:view']);
const app = (session: Session = person) => <StrictMode><I18nProvider>
  <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><Frame /></PlatformProvider>
</I18nProvider></StrictMode>;
const open = (address = at('a')) => { window.history.replaceState(null, '', address); return render(app()); };
const travel = (delta: number) => act(async () => { const popped = new Promise(done => { window.addEventListener('popstate', done, { once: true }); }); window.history.go(delta); await popped; });
const here = () => window.location.pathname + window.location.search;
const pairs = () => new URLSearchParams(window.location.search);

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); leave = null; for (const name of Object.keys(shown)) delete shown[name]; vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('a row is added when the person leaves a screen', () => {
  it('by a drill, a path step and a source view, newest first after the shown one', () => {
    open();
    drill('type', 'PM');
    drill('module', '1');
    act(() => { main().platform.setPage({ source: 'runs' }); });
    act(() => { main().drill.goTo(1); });
    expect(main().recent.screens.map(({ trail, current }) => [trail.map(step => step.valueLabel ?? step.value).join('/'), current]))
      .toEqual([['PM', true], ['PM/#1', false], ['PM/#1', false], ['', false]]);
    expect(main().recent.screens.map(({ page }) => page.find(([key]) => key === 'source')?.[1])).toEqual([undefined, 'runs', undefined, undefined]);
  });

  it('and not by a selection, a replace, Back, or other conditions', async () => {
    open(at('a', '&type=PM'));
    act(() => { main().platform.setPage({ picked: ['x'] }); });
    act(() => { main().platform.setPage({ type: 'TR' }, { replace: true }); });
    act(() => { main().platform.setGlobal({ from: '2026-09-02T00:00:00' }); });
    await travel(-1);
    expect(seen()).toEqual([]);
  });

  it('and not while the question about unsaved input is open or refused', () => {
    open();
    act(() => { main().edit(true); });
    drill('type', 'PM');
    expect(seen()).toEqual([]);
    act(() => { leave!.cancel(); });
    expect([seen(), pairs().get('type')]).toEqual([[], null]);
    // The shown screen is not listed twice, so a row added too early shows only from another one.
    act(() => { main().platform.setPage({ type: 'TR' }, { replace: true }); });
    expect(seen()).toEqual([]);
    drill('type', 'PM');
    act(() => { leave!.confirm(); });
    expect(seen()).toEqual(['TR']);
  });

  it('once: the same screen moves to the top with its last selection', () => {
    open();
    drill('type', 'PM');
    drill('type', 'TR');
    drill('type', 'PM');
    act(() => { main().platform.setPage({ picked: ['x', 'y'] }); });
    drill('type', 'AL');
    expect(seen()).toEqual(['PM', 'TR', 'all']);
    expect(main().recent.screens[1]?.page.filter(([key]) => key === 'picked')).toEqual([['picked', 'x'], ['picked', 'y']]);
  });

  it('as another screen for another basis', () => {
    open(at('a', '&type=PM&module=1'));
    act(() => { main().drill.enter('module', '1', { basis: 'day' }); });
    act(() => { main().drill.goTo(1); });
    expect(main().recent.screens.map(({ trail }) => trail.at(-1)?.basis)).toEqual([undefined, 'day', undefined]);
  });

  it('up to ten rows with the shown one, dropping the oldest', () => {
    open();
    for (let i = 1; i <= 12; i++) drill('type', `T${i}`);
    expect(main().recent.screens).toHaveLength(10);
    expect(seen()).toEqual(['T11', 'T10', 'T9', 'T8', 'T7', 'T6', 'T5', 'T4', 'T3']);
  });
});

describe('picking a row', () => {
  it('brings its page pairs back in the same tab as one Back step and keeps the way back to where the tab came from', async () => {
    open(at('a', '&type=PM&module=1&picked=x&picked=y&row=r&returnTo=%2Fmars%2Fb'));
    const before = here();
    drill('type', 'TR');
    const { length } = window.history;
    const written = vi.fn();
    act(() => { main().recent.open(main().recent.screens[1]!.id, { onWritten: written }); });
    expect([Object.fromEntries(pairs()), pairs().getAll('picked')]).toEqual([Object.fromEntries(new URLSearchParams(before.split('?')[1])), ['x', 'y']]);
    expect([window.history.length, written.mock.calls.length]).toEqual([length + 1, 1]);
    expect(seen()).toEqual(['TR']);
    await travel(-1);
    expect([pairs().get('type'), pairs().get('module'), pairs().get('row')]).toEqual(['TR', null, null]);
  });

  it('clears what the shown screen has and the row has not', () => {
    open();
    drill('type', 'PM');
    act(() => { main().platform.setPage({ row: 'r', picked: ['x'] }); });
    act(() => { main().recent.open(main().recent.screens[1]!.id); });
    expect([...pairs().keys()].sort()).toEqual(['from', 'scopeId', 'to', 'v']);
  });

  it('opens nothing seen under older conditions, and does once they are back', () => {
    open();
    drill('type', 'PM');
    act(() => { main().platform.setGlobal({ from: '2026-09-02T00:00:00' }); });
    const old = () => main().recent.screens.find(row => !row.current && row.trail.length === 0 && row.global.from === '2026-09-01T00:00:00')!;
    expect(old().older).toBe(true);
    const address = here();
    act(() => { main().recent.open(old().id); });
    expect(here()).toBe(address);
    act(() => { main().platform.setGlobal({ from: '2026-09-01T00:00:00' }); });
    drill('type', 'TR');
    expect(old().older).toBe(false);
  });
});

/** What empties the list and what does not: one case for each cell of the lifetime of a record. */
describe('the record', () => {
  const visit = () => { drill('type', 'PM'); expect(seen()).toEqual(['all']); };

  it('is empty after a reload', () => {
    const view = open();
    visit();
    view.unmount();
    render(app());
    expect([pairs().get('type'), seen()]).toEqual(['PM', []]);
  });

  it('is empty once another menu was shown in its place, also after Back', async () => {
    open();
    visit();
    act(() => { main().platform.navigate(at('b')); });
    expect(seen()).toEqual([]);
    await travel(-1);
    expect([pairs().get('type'), seen()]).toEqual(['PM', []]);
  });

  it('is empty for the same menu at another object in its path', () => {
    open(at('one/1'));
    visit();
    act(() => { main().platform.navigate(at('one/2')); });
    expect(seen()).toEqual([]);
  });

  it('is empty in another Scope, also back in the first one', async () => {
    open();
    visit();
    act(() => { main().platform.setGlobal({ scopeId: 'S2' }); });
    expect(seen()).toEqual([]);
    await travel(-1);
    expect(seen()).toEqual([]);
  });

  it.each([
    ['another person', { ...person, user: { ...person.user, id: 'another-person' } }],
    ['another session of the same person', { ...person }],
  ])('is empty for %s, in a tab that was not shown too, and stays so for the first one', (_, next) => {
    const view = open();
    visit();
    const first = tabs.tab;
    act(() => { tabs.activate('t2', at('a')); });
    visit();
    view.rerender(app(next));
    expect(seen()).toEqual([]);
    view.rerender(app(person));
    expect(seen()).toEqual([]);
    act(() => { tabs.activate(first, at('a', '&type=PM')); });
    expect(seen()).toEqual([]);
  });

  it('belongs to its tab and is there again after another tab', () => {
    open();
    visit();
    const first = tabs.tab;
    act(() => { tabs.activate('t2', at('a')); });
    expect(seen()).toEqual([]);
    drill('type', 'TR');
    drill('type', 'AL');
    act(() => { tabs.activate(first, at('a', '&type=PM')); });
    expect(seen()).toEqual(['all']);
    act(() => { tabs.activate('t2', at('a', '&type=AL')); });
    expect(seen()).toEqual(['TR', 'all']);
  });

  it('is empty in a tab that was closed and is opened again', () => {
    open();
    visit();
    const first = tabs.tab;
    act(() => { tabs.activate('t2', at('b'), [], { replace: true }); tabs.forget(first); });
    act(() => { tabs.activate(first, at('a', '&type=PM')); });
    expect(seen()).toEqual([]);
  });

  it('belongs to the side screen apart from the main one, stays over a tab switch and is empty once the side screen was closed', () => {
    open();
    const beside: PaneScreen = { menuId: 'a', params: {}, query: at('a').slice('/mars/a'.length) };
    act(() => { tabs.setSide(beside); });
    drill('type', 'SIDE', side);
    drill('type', 'NEXT', side);
    expect([seen(side()), seen()]).toEqual([['SIDE', 'all'], []]);
    const first = tabs.tab;
    const shownSide = tabs.side!;
    act(() => { tabs.activate('t2', at('b')); });
    act(() => { tabs.activate(first, at('a'), [shownSide]); });
    expect(seen(side())).toEqual(['SIDE', 'all']);
    act(() => { tabs.setSide(null); });
    act(() => { tabs.setSide(shownSide); });
    expect(seen(side())).toEqual([]);
  });

  it('is empty in the side screen once another menu was shown there', () => {
    open();
    const beside: PaneScreen = { menuId: 'a', params: {}, query: at('a').slice('/mars/a'.length) };
    act(() => { tabs.setSide(beside); });
    drill('type', 'SIDE', side);
    act(() => { tabs.setSide({ ...beside, menuId: 'b' }); });
    act(() => { tabs.setSide(beside); });
    expect(seen(side())).toEqual([]);
  });

  it('belongs to one board pane and lives over a remount of what the pane draws and the closing of another pane', () => {
    window.history.replaceState(null, '', at('b'));
    const query = at('a').slice('/mars/a'.length);
    let remount: (key: number) => void;
    let close: (id: string) => void;
    function Board() {
      const [screens, setScreens] = useState<Record<string, PaneScreen>>({ p1: { menuId: 'a', params: {}, query }, p2: { menuId: 'a', params: {}, query } });
      const [key, setKey] = useState(0);
      remount = setKey;
      close = id => { setScreens(({ [id]: _, ...rest }) => rest); };
      return <PaneQueryDraftProvider screens={screens}>{Object.entries(screens).map(([id, screen]) => <PaneScreenProvider key={`${id}${key}`} paneId={id} screen={screen}
        onChange={next => { setScreens(all => ({ ...all, [id]: next })); }} onLeave={vi.fn()}><Probe name={id} /></PaneScreenProvider>)}</PaneQueryDraftProvider>;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => person })} registry={registry}><Board /></PlatformProvider></I18nProvider>);
    drill('type', 'PM', () => shown.p1!);
    act(() => { remount(1); });
    expect([seen(shown.p1), seen(shown.p2)]).toEqual([['all'], []]);
    act(() => { close('p2'); });
    expect(seen(shown.p1)).toEqual(['all']);
  });
});
