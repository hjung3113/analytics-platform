import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId, type PanelInstance, type Session } from '@ap/contracts';
import { AnalysisSelectionInstances } from '../../context/analysisSelection';
import { I18nProvider, PlatformProvider, createRegistry, useDrill, useUnsavedGuard, type DrillState } from '../../index';
import { PaneQueryDraftProvider, PaneScreenProvider, SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, useRecentScreens, type HostPlatform, type LeaveRequest, type PaneScreen, type RecentScreens } from '../../host';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';

const label = (text: string) => ({ ko: text, en: text });
/** The bases the menu refuses now. */
const refused = new Set<string>();
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: label(id), description: label(''), icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true },
  pageKeys: ['type', 'module', 'basis', 'picked', 'row', 'source', 'returnTo'], repeatedPageKeys: ['picked'], contextResetKeys: ['type', 'module', 'basis', 'picked'],
  drill: {
    levels: [{ key: 'type', label: label('Type') }, { key: 'module', label: label('Module'), basisKey: 'basis', bases: [{ id: 'day', label: 'Day' }, { id: 'shift', label: 'Shift' }], valueLabel: (value: string) => `#${value}` }],
    resetKeys: ['picked', 'row', 'source'], viewKeys: ['source'], isBasisAvailable: (_: string, id: string) => !refused.has(id),
  }, ...extra,
});
const TEAM = 'team';
const MAKER = 'maker';
const AXES = [TEAM, MAKER].map(id => ({ id, label: label(id), membershipHistory: false }));
/** A menu whose conditions are in the page too: a preset and two categories. */
const conditional = entry('cond', {
  pageType: 'analysis', query: { mode: 'live' }, context: contextCapabilities({ time: 'apply', condition: 'apply' }),
  pageKeys: ['type', 'module', 'basis', 'picked', 'row', 'source', 'returnTo', 'q', 'area', 'by'],
  pageConditions: { categories: ['q', 'area'].map(key => ({ id: key, label: label(key), kind: { type: 'search', key } })) },
  conditionPresets: [{ id: TEAM, label: label('Team'), axes: [TEAM] }, { id: MAKER, label: label('Maker'), axes: [MAKER] }], conditionPreset: { key: 'by', default: TEAM },
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: label('G'), icon: House, space: spaceId('mars') }],
  menus: [entry('a', { primary: true }), entry('b'), entry('one', { path: '/mars/one/:id' }), conditional],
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
const chart: PanelInstance = {
  id: 'chart', source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'unit', type: 'category' }, measures: [{ field: 'count' }] } },
  inputs: [], outputs: [{ key: 'selection', dimension: 'unit', shape: 'set' }],
};
const CHART_KEY = 'chart.selection';
/** The steps at which the person's own chart stands. */
let chartAt = (_type: string | undefined) => false;
let redraw = () => {};
function Frame() {
  const type = useHostPlatform().pageParam('type') ?? undefined;
  const [, count] = useState(0);
  redraw = () => { count(n => n + 1); };
  tabs = useMainTab();
  leave = useLeaveRequest();
  return <><AnalysisSelectionInstances instances={chartAt(type) ? [chart] : []}>{null}</AnalysisSelectionInstances><Probe name="main" /><SideScreenProvider onLeave={vi.fn()}><Probe name="side" /></SideScreenProvider></>;
}
const main = () => shown.main!;
const side = () => shown.side!;
/** The rows other than the screen that is shown, newest first: the values of their steps. */
const seen = ({ recent } = main()) => recent.screens.filter(row => !row.current).map(row => row.trail.map(step => step.value).join('/') || 'all');
const drill = (key: string, value: string, screen = main) => { act(() => { screen().drill.enter(key, value); }); };

const person = testSession(['platform:view']);
const app = (session: Session = person) => <StrictMode><I18nProvider>
  <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} equipmentAxes={AXES} mainTabs><Frame /></PlatformProvider>
</I18nProvider></StrictMode>;
const open = (address = at('a')) => { window.history.replaceState(null, '', address); return render(app()); };
const travel = (delta: number) => act(async () => { const popped = new Promise(done => { window.addEventListener('popstate', done, { once: true }); }); window.history.go(delta); await popped; });
const here = () => window.location.pathname + window.location.search;
const pairs = () => new URLSearchParams(window.location.search);

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); leave = null; refused.clear(); chartAt = () => false; vi.restoreAllMocks(); for (const name of Object.keys(shown)) delete shown[name]; vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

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

  it('and not by the settings window over it, whose key is in no row (#4648)', async () => {
    open(at('a', '&type=PM'));
    act(() => { main().platform.setSettingsOpen(true); });
    expect([main().platform.settingsOpen, pairs().has('personal-settings'), seen()]).toEqual([true, true, []]);
    drill('module', '1');
    await act(async () => { const popped = new Promise(done => { window.addEventListener('popstate', done, { once: true }); }); main().platform.setSettingsOpen(false); await popped; });
    expect([main().platform.settingsOpen, seen()]).toEqual([false, ['PM']]);
    expect(JSON.stringify(main().recent.screens)).not.toContain('personal-settings');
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

  it('by a link of the same menu to another view or step, and not by one that replaces or stays at the same step', () => {
    open(at('a', '&type=PM'));
    act(() => { main().platform.navigate(at('a', '&type=PM&picked=x')); });
    act(() => { main().platform.navigate(at('a', '&type=PM&source=runs'), { replace: true }); });
    expect(seen()).toEqual([]);
    act(() => { main().platform.navigate(at('a', '&type=PM')); });
    expect(main().recent.screens.map(({ page }) => page.find(([key]) => key === 'source')?.[1])).toEqual([undefined, 'runs']);
    act(() => { main().platform.navigate(at('a')); });
    expect(seen()).toEqual(['PM', 'PM']);
  });

  it('and not by an edit of a condition in the page', () => {
    open(at('cond', '&type=PM'));
    act(() => { main().platform.setPage({ q: 'x' }); });
    act(() => { main().platform.setPage({ by: MAKER }); });
    expect(seen()).toEqual([]);
  });

  it('and not by a write or a link that changes a condition together with the step', () => {
    open(at('cond', '&type=PM&q=x'));
    act(() => { main().platform.setPage({ q: 'y', type: null }); });
    expect([pairs().get('q'), pairs().get('type'), seen()]).toEqual(['y', null, []]);
    act(() => { main().platform.navigate(at('cond', '&type=TR&q=y').replace('2026-09-01', '2026-09-02')); });
    expect([pairs().get('type'), seen()]).toEqual(['TR', []]);
  });

  it('and not when the browser dropped the write', () => {
    open(at('a', '&type=PM'));
    vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
    drill('type', 'TR');
    expect(pairs().get('type')).toBe('PM');
    act(() => { main().platform.setPage({ type: 'AL' }, { replace: true }); });
    expect(seen()).toEqual([]);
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

describe('the scroll place of the main screen', () => {
  const scrolled = () => {
    const place = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'platform-main' }));
    onTestFinished(() => { place.remove(); });
    return place.scrollTo = vi.fn();
  };

  it('stays when setPage only opens or closes another view of the same step', () => {
    open(at('a', '&type=PM'));
    const scrollTo = scrolled();
    act(() => { main().platform.setPage({ source: 'runs' }); });
    act(() => { main().platform.setPage({ source: null }); });
    expect([seen(), scrollTo.mock.calls]).toEqual([['PM'], []]);
  });

  it('stays when the write also names page keys that keep their values', () => {
    open(at('a', '&picked=x&picked=y&row=r&module=1&type=PM'));
    const scrollTo = scrolled();
    const same = { type: 'PM', module: '1', basis: null, row: 'r', picked: ['x', 'y'] };
    act(() => { main().platform.setPage({ ...same, source: 'runs' }); });
    expect(pairs().get('source')).toBe('runs');
    act(() => { main().platform.setPage({ ...same, source: null }); });
    expect([seen(), scrollTo.mock.calls]).toEqual([['PM/1'], []]);
  });

  it.each([
    ['another value', { row: 's' }],
    ['a value taken out', { row: null }],
    ['a list with one value less', { picked: ['x'] }],
  ])('stays when a non-drill page key changes with the view: %s', (_, change) => {
    open(at('a', '&type=PM&picked=x&picked=y&row=r'));
    const scrollTo = scrolled();
    act(() => { main().platform.setPage({ type: 'PM', source: 'runs', ...change }); });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('goes to the top when the step or basis changes, and stays when another page key changes', () => {
    open(at('a', '&type=PM'));
    const scrollTo = scrolled();
    act(() => { main().platform.setPage({ source: 'runs', module: '1' }); });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    act(() => { main().platform.setPage({ source: null, row: 'x' }); });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('keeps the scroll on a push setPage that leaves menu, drill step and basis unchanged, and goes to the top when step or basis changes', () => {
    open(at('a', '&type=PM&module=1&basis=day&row=r'));
    const scrollTo = scrolled();
    act(() => { main().platform.setPage({ row: 's' }); });
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => { main().platform.setPage({ row: 't' }, { focus: 'page' }); });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    act(() => { main().platform.setPage({ basis: 'shift' }); });
    expect(scrollTo).toHaveBeenCalledTimes(2);
    act(() => { main().platform.setPage({ module: '2' }); });
    expect(scrollTo).toHaveBeenCalledTimes(3);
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

  it('takes another preset as other conditions, and the preset in force as the same one with or without its key', () => {
    open(at('cond', `&type=PM&equipmentGroup=${encodeURIComponent(JSON.stringify({ [TEAM]: ['T1'], [MAKER]: ['M1'] }))}`));
    drill('type', 'TR');
    const row = () => main().recent.screens.find(screen => screen.trail[0]?.value === 'PM')!;
    act(() => { main().platform.setPage({ by: TEAM }); });
    expect(row().older).toBe(false);
    act(() => { main().platform.setPage({ by: MAKER }); });
    expect(row().older).toBe(true);
    act(() => { main().recent.open(row().id); });
    expect([pairs().get('type'), pairs().get('by')]).toEqual(['TR', MAKER]);
  });

  it('takes the conditions of the page as the same in any order in the address', () => {
    open(at('cond', '&type=PM&q=x&area=y'));
    drill('type', 'TR');
    act(() => { main().platform.setPage({ q: 'x' }); });
    expect([...pairs().keys()].filter(key => key === 'q' || key === 'area')).toEqual(['area', 'q']);
    expect(main().recent.screens.map(({ older }) => older)).toEqual([false, false]);
  });

  it('opens nothing by an action kept from before the record was emptied or the row dropped', () => {
    open(at('a', '&type=PM'));
    drill('type', 'TR');
    const kept = main().recent;
    const pick = () => { act(() => { kept.open(kept.screens[1]!.id); }); };
    act(() => { main().platform.setGlobal({ scopeId: 'S2' }); });
    act(() => { main().platform.setGlobal({ scopeId: 'S1' }); });
    const address = here();
    pick();
    expect(here()).toBe(address);
    drill('type', 'PM');
    for (let i = 0; i < 10; i++) drill('type', `T${i}`);
    pick();
    expect(pairs().get('type')).toBe('T9');
  });

  it('asks the record again when a pick that waited for the question about unsaved input goes on', () => {
    open(at('a', '&type=PM'));
    drill('type', 'TR');
    act(() => { main().edit(true); });
    act(() => { main().recent.open(main().recent.screens[1]!.id); });
    act(() => { tabs.forget(tabs.tab); });
    act(() => { leave!.confirm(); });
    expect(pairs().get('type')).toBe('TR');
  });

  it.each([
    ['its basis is refused', '&type=PM&module=1&basis=shift', () => { refused.add('shift'); }],
    ['its chart is removed', '&type=PM', () => { chartAt = () => false; }],
  ])('writes nothing when %s while the question about unsaved input is open', async (_, more, change) => {
    chartAt = () => true;
    open(at('a', more));
    act(() => { main().platform.setPage({ [CHART_KEY]: ['u1'] }); });
    drill('type', 'TR');
    act(() => { main().platform.setPage({ [CHART_KEY]: null }); });
    act(() => { main().edit(true); });
    const written = vi.fn();
    act(() => { main().recent.open(main().recent.screens[1]!.id, { onWritten: written }); });
    const address = here();
    change();
    await act(async () => { redraw(); });
    act(() => { leave!.confirm(); });
    await act(async () => {});
    expect([here(), pairs().get('type'), written.mock.calls.length]).toEqual([address, 'TR', 0]);
  });

  it('says which row has a basis the person may no longer use, and does not open it', () => {
    open(at('a', '&type=PM&module=1&basis=shift'));
    act(() => { main().drill.enter('module', '1', { basis: 'day' }); });
    act(() => { main().drill.goTo(1); });
    refused.add('shift');
    drill('type', 'TR');
    expect(main().recent.screens.map(({ page, basisRejected }) => [page.find(([key]) => key === 'basis')?.[1], basisRejected]))
      .toEqual([[undefined, false], [undefined, false], ['day', false], ['shift', true]]);
    const address = here();
    act(() => { main().recent.open(main().recent.screens[3]!.id); });
    expect([here(), main().platform.queryPolicy.ready]).toEqual([address, true]);
  });

  it.each([
    ['and the row has its value', () => {}],
    ['and only an older record of the row had it', () => { drill('type', 'PM'); drill('type', 'AL'); }],
  ])('brings back no value of a chart that is gone %s, and keeps what it does not know', async (_, before) => {
    let gone = false;
    chartAt = type => !gone && type === 'PM';
    open(at('a', '&type=PM&campaign=c'));
    act(() => { main().platform.setPage({ [CHART_KEY]: ['u1'] }); });
    gone = true;
    drill('type', 'TR');
    await act(async () => {});
    expect(pairs().get(CHART_KEY)).toBe('u1');
    before();
    const row = main().recent.screens.at(-1)!;
    act(() => { main().recent.open(row.id); });
    expect([pairs().get('type'), pairs().get(CHART_KEY), pairs().get('campaign')]).toEqual([row.trail[0]?.value, null, 'c']);
  });

  it('brings back the value of a chart that is still there', () => {
    chartAt = () => true;
    open(at('a', '&type=PM'));
    act(() => { main().platform.setPage({ [CHART_KEY]: ['u1'] }); });
    drill('type', 'TR');
    act(() => { main().platform.setPage({ [CHART_KEY]: ['u2'] }); });
    act(() => { main().recent.open(main().recent.screens[1]!.id); });
    expect([pairs().get('type'), pairs().getAll(CHART_KEY)]).toEqual(['PM', ['u1']]);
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

  it.each([['the full-screen board', '/board'], ['an address of no menu', '/mars/nowhere']])('is there again after %s in the same tab', async (_, address) => {
    open();
    visit();
    act(() => { main().platform.navigate(address); });
    expect([window.location.pathname, main().recent.screens]).toEqual([address, []]);
    await travel(-1);
    expect([pairs().get('type'), seen()]).toEqual(['PM', ['all']]);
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

  it.each([['the full-screen board', '/board'], ['a share address', '/share/0123456789abcdef'], ['an address of no menu', '/mars/nowhere']])('is there again in the side screen after %s', async (_, address) => {
    open();
    act(() => { tabs.setSide({ menuId: 'a', params: {}, query: at('a').slice('/mars/a'.length) }); });
    drill('type', 'SIDE', side);
    act(() => { main().platform.navigate(address); });
    expect([window.location.pathname, tabs.side]).toEqual([address, null]);
    await travel(-1);
    expect([side().platform.pageParam('type'), seen(side())]).toEqual(['SIDE', ['all']]);
  });

  it('is empty in the side screen once Back went to before it was opened, or a menu was shown without it after the board', async () => {
    open();
    const beside: PaneScreen = { menuId: 'a', params: {}, query: at('a').slice('/mars/a'.length) };
    act(() => { tabs.setSide(beside); });
    drill('type', 'SIDE', side);
    await travel(-2);
    await travel(2);
    expect([side().platform.pageParam('type'), seen(side())]).toEqual(['SIDE', []]);
    drill('type', 'NEXT', side);
    expect(seen(side())).toEqual(['SIDE']);
    act(() => { main().platform.navigate('/board'); });
    act(() => { main().platform.navigate(at('a')); });
    expect(tabs.side).toBeNull();
    await travel(-2);
    expect([side().platform.pageParam('type'), seen(side())]).toEqual(['NEXT', []]);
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

  it('is not kept in a board pane', () => {
    window.history.replaceState(null, '', at('b'));
    function Board() {
      const [screen, setScreen] = useState<PaneScreen>({ menuId: 'a', params: {}, query: at('a').slice('/mars/a'.length) });
      return <PaneQueryDraftProvider screens={{ p1: screen }}><PaneScreenProvider paneId="p1" screen={screen} onChange={setScreen} onLeave={vi.fn()}><Probe name="p1" /></PaneScreenProvider></PaneQueryDraftProvider>;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => person })} registry={registry} equipmentAxes={AXES}><Board /></PlatformProvider></I18nProvider>);
    drill('type', 'PM', () => shown.p1!);
    expect([shown.p1!.drill.trail.map(({ value }) => value), shown.p1!.recent.screens]).toEqual([['PM'], []]);
  });
});
