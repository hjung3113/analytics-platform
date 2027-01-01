import { useContext } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildQuery, contextCapabilities, emptyGlobal, parseQuery, type Capability, type ContextKey, groupId, spaceId, type GlobalContext, type PanelInstance } from '@ap/contracts';
import { applyScreenConditions, applyScreenGlobal } from '../../context/paneContext';
import { AnalysisSelectionInstances } from '../../context/analysisSelection';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '../../index';
import {
  SideScreenProvider, applyConditions, conditionsPatch, restoreConditions, useHostPlatform, useLeaveRequest, useMainTab,
  type ConditionsSource, type HostPlatform, type LeaveRequest, type PaneScreen, type Place, type WrittenCondition,
} from '../../host';
import { MainTabContext, type MainTabs } from '../contexts';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const label = (text: string) => ({ ko: text, en: text });
const menuDef = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: label(id), description: label(''), icon: House,
  permission: 'platform:view' as const, requiresScope: false,
  context: contextCapabilities({ time: 'apply', condition: 'apply' }),
  pageType: 'overview' as const,
  pageKeys: ['q', 'page', 'secret'],
  contextResetKeys: ['page'],
  hiddenPageKeys: ['secret'],
  features,
  ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'm0' })],
  groups: [{ id: groupId('g'), label: label('G'), icon: House, space: spaceId('mars') }],
  menus: [menuDef('m0', { primary: true }), menuDef('m1'), menuDef('m2'), menuDef('plain', { features: { ...features, board: false } })],
});
const applyRegistry = createRegistry({
  spaces: registry.spaces,
  groups: registry.groups,
  menus: [
    ...registry.menus,
    menuDef('periodless', { context: contextCapabilities({ time: 'reference', metric: 'apply', lot: 'apply' }), initializesMetric: true }),
    menuDef('timed-metric', { context: contextCapabilities({ time: 'apply', metric: 'apply' }), initializesMetric: true }),
  ],
});
const session = testSession(['platform:view']);

const chart: PanelInstance = {
  id: 'chart',
  source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'unit', type: 'category' }, measures: [{ field: 'count' }] } },
  inputs: [],
  outputs: [{ key: 'selection', dimension: 'unit', shape: 'set' }],
};
const CHART_KEY = 'chart.selection';

const FROM_1 = '2026-09-01T00:00:00';
const TO_1 = '2026-09-10T00:00:00';
const FROM_2 = '2026-09-11T00:00:00';
const TO_2 = '2026-09-20T00:00:00';
const BASE_GLOBAL: GlobalContext = { ...emptyGlobal, scopeId: 'S1', from: FROM_1, to: TO_1 };
const NEXT_GLOBAL: GlobalContext = { ...emptyGlobal, scopeId: 'S1', from: FROM_2, to: TO_2 };

const startUrl = `/mars/m0?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`;
const screen = (menuId: string, query: string, extra: Partial<PaneScreen> = {}): PaneScreen => ({ menuId, params: {}, query, ...extra });

type GuardCfg = { dirty: boolean; leaves?: 'path' | 'address' | { pageKeys: readonly string[] }; onDiscard?: () => void };

let tabs: ReturnType<typeof useMainTab>;
let mainTabsApi: MainTabs;
let mainHost: HostPlatform;
let leave: LeaveRequest | null;
const sideHosts = new Map<string, HostPlatform>();

function Harness({
  guards = {},
  chartsOn = new Set<Place>(),
}: {
  guards?: Partial<Record<Place, GuardCfg>>;
  chartsOn?: ReadonlySet<Place>;
}) {
  tabs = useMainTab();
  mainTabsApi = useContext(MainTabContext)!;
  mainHost = useHostPlatform();
  leave = useLeaveRequest();
  const mainGuard = guards.main;
  useUnsavedGuard(mainGuard?.dirty === true, { leaves: mainGuard?.leaves ?? 'address', onDiscard: mainGuard?.onDiscard });
  return <>
    <AnalysisSelectionInstances instances={chartsOn.has('main') ? [chart] : []}>{null}</AnalysisSelectionInstances>
    {tabs.sides.map(({ id }) => (
      <SideScreenProvider key={id} side={id} onLeave={vi.fn()}>
        <SideProbe id={id} guard={guards[`side:${id}`]} hasChart={chartsOn.has(`side:${id}`)} />
      </SideScreenProvider>
    ))}
  </>;
}

function SideProbe({ id, guard, hasChart }: { id: string; guard?: GuardCfg; hasChart: boolean }) {
  sideHosts.set(id, useHostPlatform());
  useUnsavedGuard(guard?.dirty === true, { leaves: guard?.leaves ?? 'address', onDiscard: guard?.onDiscard });
  return <AnalysisSelectionInstances instances={hasChart ? [chart] : []}>{null}</AnalysisSelectionInstances>;
}

let tabSeq = 0;
const nextTabId = () => `cond-tab-${++tabSeq}`;

const tree = (props: Parameters<typeof Harness>[0] = {}) => (
  <I18nProvider>
    <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
      <Harness {...props} />
    </PlatformProvider>
  </I18nProvider>
);
const mount = (props: Parameters<typeof Harness>[0] = {}) => render(tree(props));
const move = async (go: () => void) => {
  await act(async () => {
    const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
    go();
    await popped;
  });
};

beforeEach(() => {
  sideHosts.clear();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', startUrl);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('applyConditions and restoreConditions (#4523)', () => {
  it.each([
    { name: 'side', place: 'side:s1', parked: false, metric: false },
    { name: 'main', place: 'main', parked: false, metric: false },
    { name: 'parked side', place: 'side:s1', parked: true, metric: false },
    { name: 'side receiving an incomplete metric', place: 'side:s1', parked: false, metric: true },
  ] as const)('keeps the decided period and metric in the $name recipient, including after traversal', async ({ place, parked, metric }) => {
    const mainReceives = place === 'main';
    const sourceQuery = '?v=1&scopeId=S1&lotIds=next' + (metric ? '&metricId=cycle' : '');
    const recipientQuery = startUrl.slice(startUrl.indexOf('?')) + (metric ? '&metricId=original&metricVersion=2' : '');
    const adapter = testAdapter({ session: () => session });
    const hosts = new Map<string, HostPlatform>();
    function Probe({ id }: { id: string }) {
      hosts.set(id, useHostPlatform());
      return null;
    }
    function Board({ showSide }: { showSide: boolean }) {
      tabs = useMainTab();
      return <>
        <Probe id="main" />
        {showSide && tabs.sides.length > 0 && <SideScreenProvider side="s1" onLeave={() => false}><Probe id="side:s1" /></SideScreenProvider>}
      </>;
    }
    const board = (showSide: boolean) => <I18nProvider>
      <PlatformProvider adapter={adapter} registry={applyRegistry} mainTabs><Board showSide={showSide} /></PlatformProvider>
    </I18nProvider>;
    const view = render(board(!parked));
    act(() => {
      expect(tabs.open(nextTabId(), mainReceives ? startUrl : '/mars/periodless' + sourceQuery, {
        side: [{ id: 's1', screen: mainReceives ? screen('periodless', sourceQuery) : screen(metric ? 'timed-metric' : 'm1', recipientQuery) }],
      })).toBe(true);
    });
    const source = hosts.get(mainReceives ? 'side:s1' : 'main')!;
    expect(source.global.from).toBeNull();
    if (metric) expect(source.global).toMatchObject({ metricId: 'cycle', metricVersion: null });
    const recipient = () => hosts.get(place)!;
    if (parked) expect(recipient()).toBeUndefined();
    else expect(recipient().global.from).toBe(FROM_1);

    const idx = () => (window.history.state as { apIdx: number }).apIdx;
    const beforeApply = idx();
    const replace = vi.spyOn(window.history, 'replaceState');
    let written: readonly WrittenCondition[] = [];
    act(() => {
      expect(tabs.act(applyConditions({ to: [place], global: conditionsPatch(applyRegistry.menuById('periodless'), source.global) }, { onWritten: result => { written = result; } }))).toBe(true);
    });
    if (parked) view.rerender(board(true));
    const expectRecipient = (lotIds: string[] | null) => {
      expect(recipient().global).toMatchObject({
        from: FROM_1, to: TO_1, lotIds,
        metricId: metric ? 'original' : null, metricVersion: metric ? '2' : null,
      });
    };
    expectRecipient(['next']);
    expect(idx()).toBe(beforeApply + 1);
    expect(replace).not.toHaveBeenCalled();
    replace.mockRestore();

    await move(() => { window.history.back(); });
    if (parked) view.rerender(board(true));
    expectRecipient(null);
    await move(() => { window.history.forward(); });
    expectRecipient(['next']);
    expect(idx()).toBe(beforeApply + 1);

    act(() => { expect(tabs.act(restoreConditions(written))).toBe(true); });
    expect(idx()).toBe(beforeApply + 2);
    expectRecipient(null);
  });

  function openRecipient() {
    const adapter = testAdapter({ session: () => session });
    render(<I18nProvider>
      <PlatformProvider adapter={adapter} registry={applyRegistry} mainTabs><Harness /></PlatformProvider>
    </I18nProvider>);
    act(() => {
      tabs.open(nextTabId(), '/mars/periodless?v=1&scopeId=S1', {
        side: [{ id: 's1', screen: screen('m1', startUrl.slice(startUrl.indexOf('?'))) }],
      });
    });
    return () => sideHosts.get('s1')!;
  }

  function applyToSide(global: GlobalContext) {
    const onWritten = vi.fn<(written: readonly WrittenCondition[]) => void>();
    act(() => { expect(tabs.act(applyConditions({ to: ['side:s1'], global }, { onWritten }))).toBe(true); });
    return onWritten.mock.calls[0]![0];
  }

  const historyIndex = () => (window.history.state as { apIdx: number }).apIdx;

  it('uses parsed-value Undo after two Applies with the same explicit source period', () => {
    const recipient = openRecipient();
    const source = { ...mainHost.global, from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00' };
    const first = applyToSide(source);
    const firstShown = recipient().global;
    expect(firstShown).toMatchObject({ from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00' });
    act(() => { recipient().setGlobal({ from: FROM_2, to: TO_2 }); });
    expect(recipient().global.from).toBe(FROM_2);
    const second = applyToSide(source);
    expect(recipient().global).toEqual(firstShown);
    expect(first[0]?.after.query).toBe(second[0]?.after.query);
    const beforeUndo = historyIndex();
    act(() => { expect(tabs.act(restoreConditions(first))).toBe(true); });
    expect(historyIndex()).toBe(beforeUndo + 1);
    expect(recipient().global.from).toBe(FROM_1);
  });

  it('moves main and two sides together in one history entry, so one Back and one Forward move all three together', async () => {
    mount();
    const s1Before = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&q=one`);
    const s2Before = screen('m2', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&q=two`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1Before }, { id: 's2', screen: s2Before }] }); });

    const beforeIdx = (window.history.state as { apIdx?: number } | null)?.apIdx;
    let written: readonly WrittenCondition[] | undefined;
    let ok = false;
    act(() => {
      ok = tabs.act(applyConditions(
        { to: ['main', 'side:s1', 'side:s2'], global: NEXT_GLOBAL },
        { onWritten: result => { written = result; } },
      ));
    });
    expect(ok).toBe(true);
    expect(written?.map(item => item.place)).toEqual(['main', 'side:s1', 'side:s2']);
    expect((window.history.state as { apIdx?: number } | null)?.apIdx).toBe((beforeIdx ?? 0) + 1);
    expect(mainHost.global.from).toBe(FROM_2);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_2);
    expect(sideHosts.get('s2')!.global.from).toBe(FROM_2);

    await move(() => { window.history.back(); });
    expect(mainHost.global.from).toBe(FROM_1);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_1);
    expect(sideHosts.get('s2')!.global.from).toBe(FROM_1);

    await move(() => { window.history.forward(); });
    expect(mainHost.global.from).toBe(FROM_2);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_2);
    expect(sideHosts.get('s2')!.global.from).toBe(FROM_2);
  });

  it('restores all three in one new entry (including carried and hidden values), and refuses after a change in any one of them', () => {
    mount();
    const mainWithHidden = `${startUrl}&secret=keep-me&extra=1&page=3`;
    const carried = { menuId: 'm0', before: { from: '2026-08-01T00:00:00', to: '2026-08-10T00:00:00' } };
    const s1Before = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&q=one`, { carried });
    const s2Before = screen('m2', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&q=two`);
    act(() => { tabs.open(nextTabId(), mainWithHidden, { side: [{ id: 's1', screen: s1Before }, { id: 's2', screen: s2Before }] }); });
    expect(mainHost.pageParam('secret')).toBe('keep-me');
    expect(tabs.sides[0]!.screen.carried).toEqual(carried);

    let written: readonly WrittenCondition[] = [];
    act(() => {
      expect(tabs.act(applyConditions(
        { to: ['main', 'side:s1', 'side:s2'], global: NEXT_GLOBAL },
        { onWritten: result => { written = result; } },
      ))).toBe(true);
    });
    expect(mainHost.pageParam('secret')).toBe('keep-me');
    expect(mainHost.pageParam('page')).toBeNull();
    expect(tabs.sides[0]!.screen.carried).toBeUndefined();

    // Undo restores all three in one new entry, including carried on s1 and hidden/reset keys on main
    const idxBeforeUndo = (window.history.state as { apIdx?: number } | null)?.apIdx;
    const onUndo = vi.fn();
    act(() => { expect(tabs.act(restoreConditions(written, { onWritten: onUndo }))).toBe(true); });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect((window.history.state as { apIdx?: number } | null)?.apIdx).toBe((idxBeforeUndo ?? 0) + 1);
    expect(mainHost.global.from).toBe(FROM_1);
    expect(mainHost.pageParam('secret')).toBe('keep-me');
    expect(mainHost.pageParam('page')).toBe('3');
    expect(tabs.sides[0]!.screen.carried).toEqual(carried);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_1);
    expect(sideHosts.get('s2')!.global.from).toBe(FROM_1);

    // Apply again, then change one pane (s2) -> Undo must refuse and write nothing
    let written2: readonly WrittenCondition[] = [];
    act(() => {
      tabs.act(applyConditions(
        { to: ['main', 'side:s1', 'side:s2'], global: NEXT_GLOBAL },
        { onWritten: result => { written2 = result; } },
      ));
    });
    act(() => { sideHosts.get('s2')!.setPage({ q: 'changed' }); });
    const idxAfterChange = (window.history.state as { apIdx?: number } | null)?.apIdx;
    const onRefused = vi.fn();
    act(() => { expect(tabs.act(restoreConditions(written2, { onWritten: onRefused }))).toBe(false); });
    expect(onRefused).not.toHaveBeenCalled();
    expect((window.history.state as { apIdx?: number } | null)?.apIdx).toBe(idxAfterChange);
    expect(mainHost.global.from).toBe(FROM_2);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_2);
  });

  it.each([
    ['the first screen', () => ({ place: 'main', url: mainHost.appliedUrl, first: tabs.first } as const), () => { mainHost.navigate('/mars/m0?v=1&scopeId=S1'); }, ['side:s1']],
    ['a side screen', () => ({ place: 'side:s1', screen: tabs.sides[0]!.screen } as const), () => { sideHosts.get('s1')!.setPage({ q: 'changed' }); }, ['main']],
  ] as const)('applies conditions read from %s, but not once that place has another address, also before it is drawn', (_name, read, change, to) => {
    window.history.replaceState(null, '', `${startUrl}&extra=1`);
    mount();
    act(() => { tabs.open(nextTabId(), `${startUrl}&extra=1`, { side: [{ id: 's1', screen: screen('m1', '?v=1&scopeId=S1&q=one') }] }); });
    const onWritten = vi.fn();
    const onRefused = vi.fn();
    const from = read();
    act(() => { expect(tabs.act(applyConditions({ from, to, global: NEXT_GLOBAL }, { onWritten, onRefused }))).toBe(true); });
    expect([onWritten.mock.calls.length, onRefused.mock.calls.length]).toEqual([1, 0]);
    act(() => {
      change();
      expect(tabs.act(applyConditions({ from, to, global: BASE_GLOBAL }, { onWritten, onRefused }))).toBe(false);
    });
    expect([onWritten.mock.calls.length, onRefused.mock.calls.length]).toEqual([1, 1]);
    expect((to[0] === 'main' ? mainHost : sideHosts.get('s1')!).global.from).toBe(FROM_2);
  });

  it('a dropped combined push returns false, skips onWritten, and keeps the browser entry number', async () => {
    const view = mount();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }] }); });
    const idxBefore = (window.history.state as { apIdx?: number } | null)?.apIdx;
    // Create a forward entry so we can verify Forward after dropped push still asks about input
    act(() => { mainHost.navigate('/mars/m1?v=1'); });
    await move(() => { window.history.back(); });
    expect((window.history.state as { apIdx?: number } | null)?.apIdx).toBe(idxBefore);

    const onWritten = vi.fn();
    const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
    let ok: boolean | undefined;
    act(() => {
      ok = tabs.act(applyConditions({ to: ['main', 'side:s1'], global: NEXT_GLOBAL }, { onWritten }));
    });
    push.mockRestore();
    expect([ok, onWritten.mock.calls.length, (window.history.state as { apIdx?: number } | null)?.apIdx]).toEqual([false, 0, idxBefore]);
    expect(mainHost.global.from).toBe(FROM_1);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_1);

    // Next Forward still sees the real move and asks about unsaved input
    view.rerender(tree({ guards: { main: { dirty: true, leaves: 'path' } } }));
    await move(() => { window.history.forward(); });
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 20); }); });
    expect(leave).not.toBeNull();
  });

  it('keeps the Forward selection Undo after a refused combined push', async () => {
    mount({ chartsOn: new Set(['main']) });
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: screen('m1', '?v=1&scopeId=S1') }] }); });
    act(() => { mainHost.setPage({ [CHART_KEY]: 'u1' }); });
    expect(mainHost.pageParam(CHART_KEY)).toBe('u1');
    await move(() => { window.history.back(); });
    const onRefused = vi.fn();
    const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
    try {
      act(() => {
        expect(tabs.act(applyConditions({ to: ['main', 'side:s1'], global: NEXT_GLOBAL }, { onRefused }))).toBe(false);
      });
    } finally {
      push.mockRestore();
    }
    await move(() => { window.history.forward(); });
    const undo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true, bubbles: true });
    act(() => { document.body.dispatchEvent(undo); });
    expect(undo.defaultPrevented).toBe(true);
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it('reports a membership conflict introduced on discard before a held Apply resumes', () => {
    const view = mount();
    const current = screen('m1', buildQuery({ ...BASE_GLOBAL, prcGroups: ['kept'] }, [['page', '2']]));
    const historical = screen('m1', buildQuery({ ...BASE_GLOBAL, prcGroups: ['kept'], membershipBasis: 'asOf' }, [['page', '2']]));
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: current }] }); });
    view.rerender(tree({ guards: { main: {
      dirty: true, onDiscard: () => {
        mainTabsApi.writeSide(tabs.screenKey, { do: 'edit', id: 's1', screen: historical }, { kind: 'materialize', replace: true });
      },
    } } }));
    const onMembershipConflicts = vi.fn();
    const onWritten = vi.fn();
    act(() => { tabs.act(applyConditions({
      to: ['main', 'side:s1'], global: { condition: { customGroup: ['given'] }, membershipBasis: null },
    }, { onMembershipConflicts, onWritten })); });
    expect(leave).not.toBeNull();
    expect(onMembershipConflicts).not.toHaveBeenCalled();
    expect(onWritten).not.toHaveBeenCalled();
    act(() => { leave!.confirm(); });
    expect(tabs.sides[0]?.screen).toEqual(historical);
    expect(onMembershipConflicts).toHaveBeenCalledExactlyOnceWith([{ place: 'side:s1', menuId: 'm1' }]);
    expect(onWritten).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ place: 'main' })]);
  });

  it.each([
    { name: 'contextResetKeys on main', place: 'main' as Place, query: `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&page=4&q=stay`, hasChart: false, carried: undefined },
    { name: 'person-made chart channel on main', place: 'main' as Place, query: `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&${CHART_KEY}=u1&q=stay`, hasChart: true, carried: undefined },
    { name: 'hidden keys and extras on main', place: 'main' as Place, query: `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&secret=hid&extra=val&page=2`, hasChart: false, carried: undefined },
    { name: 'person-made chart channel and contextResetKeys on side', place: 'side:s1' as Place, query: `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&page=4&${CHART_KEY}=u1&q=stay&extra=val`, hasChart: true, carried: undefined },
    { name: 'side with carried period', place: 'side:s1' as Place, query: `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&q=stay`, hasChart: false, carried: { menuId: 'm0', before: { from: '2026-08-01T00:00:00', to: '2026-08-10T00:00:00' } } },
  ])('matches setGlobal for $name', ({ place, query, hasChart, carried }) => {
    const chartsOn = hasChart ? new Set<Place>([place]) : new Set<Place>();
    // Run 1: setGlobal on the screen directly
    const view1 = mount({ chartsOn });
    act(() => {
      tabs.open(
        nextTabId(),
        place === 'main' ? `/mars/m0${query}` : startUrl,
        { side: [{ id: 's1', screen: screen('m1', place === 'side:s1' ? query : `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`, carried ? { carried } : {}) }] },
      );
    });
    act(() => {
      (place === 'main' ? mainHost : sideHosts.get('s1')!).setGlobal(NEXT_GLOBAL);
    });
    const bySetGlobal = place === 'main'
      ? { url: mainHost.appliedUrl, secret: mainHost.pageParam('secret'), page: mainHost.pageParam('page'), extras: mainHost.extras }
      : { query: tabs.sides[0]!.screen.query, carried: tabs.sides[0]!.screen.carried };
    view1.unmount();

    // Run 2: applyConditions on the same screen
    window.history.replaceState(null, '', startUrl);
    const view2 = mount({ chartsOn });
    act(() => {
      tabs.open(
        nextTabId(),
        place === 'main' ? `/mars/m0${query}` : startUrl,
        { side: [{ id: 's1', screen: screen('m1', place === 'side:s1' ? query : `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`, carried ? { carried } : {}) }] },
      );
    });
    act(() => {
      expect(tabs.act(applyConditions({ to: [place], global: NEXT_GLOBAL }))).toBe(true);
    });
    const byApply = place === 'main'
      ? { url: mainHost.appliedUrl, secret: mainHost.pageParam('secret'), page: mainHost.pageParam('page'), extras: mainHost.extras }
      : { query: tabs.sides[0]!.screen.query, carried: tabs.sides[0]!.screen.carried };
    view2.unmount();

    expect(byApply).toEqual(bySetGlobal);
  });

  it('bypasses the unsaved guard as scope-change when any receiving place changes Scope, and holds when none does', () => {
    const view = mount();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    const s2 = screen('m2', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S2`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }, { id: 's2', screen: s2 }] }); });
    view.rerender(tree({ guards: { main: { dirty: true, leaves: 'address' }, 'side:s1': { dirty: true, leaves: 'address' } } }));

    // Same Scope (S1) for main and s1 only -> held by guard
    act(() => { expect(tabs.act(applyConditions({ to: ['main', 'side:s1'], global: NEXT_GLOBAL }))).toBe(false); });
    expect(leave).not.toBeNull();
    act(() => { leave!.cancel(); });

    // Mixed Scope (s2 is S2, target is S1) -> scope-change bypasses guard and writes all three immediately
    act(() => { expect(tabs.act(applyConditions({ to: ['main', 'side:s1', 'side:s2'], global: NEXT_GLOBAL }))).toBe(true); });
    expect(leave).toBeNull();
    expect([mainHost.global.scopeId, sideHosts.get('s1')!.global.scopeId, sideHosts.get('s2')!.global.scopeId]).toEqual(['S1', 'S1', 'S1']);
    expect([mainHost.global.from, sideHosts.get('s1')!.global.from, sideHosts.get('s2')!.global.from]).toEqual([FROM_2, FROM_2, FROM_2]);
  });

  it('recomputes a held write from the live screens after onDiscard materializes a receiver, and refuses with NavMovedUnderWrite when onDiscard moves history', () => {
    const reported = vi.fn();
    const mountWithReport = (props: Parameters<typeof Harness>[0] = {}) => render(
      <I18nProvider>
        <PlatformProvider adapter={testAdapter({ session: () => session, reportClientError: reported })} registry={registry} mainTabs>
          <Harness {...props} />
        </PlatformProvider>
      </I18nProvider>,
    );

    const view = mountWithReport();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&q=before`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }] }); });
    view.rerender(
      <I18nProvider>
        <PlatformProvider adapter={testAdapter({ session: () => session, reportClientError: reported })} registry={registry} mainTabs>
          <Harness guards={{
            main: {
              dirty: true,
              leaves: 'address',
              onDiscard: () => {
                // In-place materialization (shows: 'same') updates s1 without moving history
                mainTabsApi.writeSide(
                  tabs.screenKey,
                  { do: 'edit', id: 's1', screen: screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1&q=after-discard`) },
                  { kind: 'materialize', replace: true },
                );
              },
            },
          }} />
        </PlatformProvider>
      </I18nProvider>,
    );

    let written: readonly WrittenCondition[] | undefined;
    act(() => {
      expect(tabs.act(applyConditions({ to: ['main', 'side:s1'], global: NEXT_GLOBAL }, { onWritten: r => { written = r; } }))).toBe(false);
    });
    expect(leave).not.toBeNull();

    act(() => { leave!.confirm(); });
    expect(mainHost.global.from).toBe(FROM_2);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_2);
    // The receiver's post-discard `q=after-discard` was preserved instead of stale `q=before`
    expect(sideHosts.get('s1')!.pageParam('q')).toBe('after-discard');
    expect(written?.find(w => w.place === 'side:s1')?.before).toMatchObject({ query: expect.stringContaining('q=after-discard') });

    // When onDiscard moves history (amends: true), the held write is refused with NavMovedUnderWrite
    view.rerender(
      <I18nProvider>
        <PlatformProvider adapter={testAdapter({ session: () => session, reportClientError: reported })} registry={registry} mainTabs>
          <Harness guards={{
            main: {
              dirty: true,
              leaves: 'address',
              onDiscard: () => { sideHosts.get('s1')!.setPage({ q: 'moved-history' }); },
            },
          }} />
        </PlatformProvider>
      </I18nProvider>,
    );
    const onWritten = vi.fn();
    const onRefused = vi.fn();
    act(() => {
      expect(tabs.act(applyConditions({ to: ['main', 'side:s1'], global: BASE_GLOBAL }, { onWritten, onRefused }))).toBe(false);
    });
    expect(leave).not.toBeNull();
    expect(onRefused).not.toHaveBeenCalled();
    act(() => { leave!.confirm(); });
    expect(onWritten).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(mainHost.global.from).toBe(FROM_2);
    expect(reported.mock.calls.map(([e]) => (e as { name: string }).name)).toEqual(['NavMovedUnderWrite']);
  });

  it('refuses a held write when the tab changed while held', () => {
    const view = mount();
    const tabA = nextTabId();
    const tabB = nextTabId();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    act(() => { tabs.open(tabA, startUrl, { side: [{ id: 's1', screen: s1 }] }); });
    view.rerender(tree({ guards: { main: { dirty: true, leaves: 'address' } } }));

    const onWritten = vi.fn();
    act(() => { expect(tabs.act(applyConditions({ to: ['main', 'side:s1'], global: NEXT_GLOBAL }, { onWritten }))).toBe(false); });
    expect(leave).not.toBeNull();
    const held = leave!;

    // Switch to another tab before confirming
    view.rerender(tree({}));
    act(() => { tabs.open(tabB, startUrl); });
    expect(tabs.tab).toBe(tabB);

    act(() => { held.confirm(); });
    expect(onWritten).not.toHaveBeenCalled();
    expect(mainHost.global.from).toBe(FROM_1);
  });

  it.each([
    { prcGroups: ['given'], membershipBasis: 'asOf', kept: { condition: { vendor: ['kept'] } } },
    { condition: { vendor: ['given'] }, membershipBasis: null, kept: { prcGroups: ['kept'], membershipBasis: 'asOf' } },
  ] satisfies (Partial<GlobalContext> & { kept: Partial<GlobalContext> })[])('leaves a recipient whole when two membership bases would be needed: %j', ({ kept, ...given }) => {
    mount();
    const original = screen('m1', buildQuery({ ...BASE_GLOBAL, ...kept }, [['page', '2']]));
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: original }] }); });
    const before = tabs.sides[0]?.screen;
    const onWritten = vi.fn();
    const onRefused = vi.fn();
    act(() => { tabs.act(applyConditions({ to: ['side:s1'], global: { ...given, from: FROM_2, to: TO_2 } }, { onWritten, onRefused })); });
    expect(tabs.sides[0]?.screen).toEqual(before);
    expect(onWritten).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it('replaces in place under an open settings window, keeping the window open as setGlobal does', () => {
    mount();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }] }); });
    act(() => { mainHost.setSettingsOpen(true); });
    expect(mainHost.settingsOpen).toBe(true);
    const idxWithWindow = (window.history.state as { apIdx?: number } | null)?.apIdx;

    act(() => { expect(tabs.act(applyConditions({ to: ['main', 'side:s1'], global: NEXT_GLOBAL }))).toBe(true); });
    expect(mainHost.settingsOpen).toBe(true);
    expect((window.history.state as { apIdx?: number } | null)?.apIdx).toBe(idxWithWindow);
    expect(mainHost.global.from).toBe(FROM_2);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_2);
  });

  it('stays a side write when main is not among the written places, leaving the first screen visit untouched', () => {
    mount();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    const s2 = screen('m2', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }, { id: 's2', screen: s2 }] }); });
    const visitBefore = mainHost.visit;

    act(() => { expect(tabs.act(applyConditions({ to: ['side:s1', 'side:s2'], global: NEXT_GLOBAL }))).toBe(true); });
    expect(mainHost.visit).toBe(visitBefore);
    expect(mainHost.global.from).toBe(FROM_1);
    expect(sideHosts.get('s1')!.global.from).toBe(FROM_2);
    expect(sideHosts.get('s2')!.global.from).toBe(FROM_2);
  });

  it('leaves out places that are gone or already match, and writes nothing when nothing is left', () => {
    mount();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }] }); });

    const onWritten = vi.fn();
    act(() => { expect(tabs.act(applyConditions({ to: ['side:gone', 'main', 'side:s1'], global: BASE_GLOBAL }, { onWritten }))).toBe(false); });
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('applies from a side screen after closing the first screen, keeps the promoted first identity, and Back/Undo restore cleanly (#5120)', async () => {
    mount();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    const s2 = screen('m2', `?v=1&from=${encodeURIComponent(FROM_2)}&to=${encodeURIComponent(TO_2)}&scopeId=S1`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }, { id: 's2', screen: s2 }] }); });
    act(() => { expect(tabs.closeFirst('s1')).toBe(true); });
    expect(tabs.first).toBe('s1');
    expect(mainHost.route?.menu.id).toBe('m1');
    expect(mainHost.global.from).toBe(FROM_1);
    expect(tabs.sides.map(side => side.id)).toEqual(['s2']);

    let written: readonly WrittenCondition[] = [];
    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    act(() => {
      expect(tabs.act(applyConditions(
        { from: { place: 'side:s2', screen: tabs.sides[0]!.screen }, to: ['main'], global: NEXT_GLOBAL },
        { onWritten: result => { written = result; } },
      ))).toBe(true);
    });
    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore + 1);
    expect(tabs.first).toBe('s1');
    expect(mainHost.global.from).toBe(FROM_2);
    expect(written).toHaveLength(1);
    expect(written[0]?.place).toBe('main');

    // Back undoes the apply in one step while keeping the promoted first screen.
    await move(() => { window.history.back(); });
    expect(tabs.first).toBe('s1');
    expect(mainHost.route?.menu.id).toBe('m1');
    expect(mainHost.global.from).toBe(FROM_1);

    await move(() => { window.history.forward(); });
    expect(tabs.first).toBe('s1');
    expect(mainHost.global.from).toBe(FROM_2);

    // Undo restores the promoted first screen's prior conditions.
    act(() => { expect(tabs.act(restoreConditions(written))).toBe(true); });
    expect(tabs.first).toBe('s1');
    expect(mainHost.global.from).toBe(FROM_1);
  });

  it('refuses stale source and Undo when the first screen is closed and promoted to a same-menu, same-query side (#5120)', () => {
    mount();
    const s1 = screen('m0', buildQuery(NEXT_GLOBAL));
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }] }); });

    let written: readonly WrittenCondition[] = [];
    act(() => {
      expect(tabs.act(applyConditions(
        { from: { place: 'side:s1', screen: tabs.sides[0]!.screen }, to: ['main'], global: NEXT_GLOBAL },
        { onWritten: result => { written = result; } },
      ))).toBe(true);
    });
    const urlBeforeClose = mainHost.appliedUrl;
    expect(mainHost.global.from).toBe(FROM_2);

    // Closing the first screen promotes s1, which has the exact same menu and query.
    act(() => { expect(tabs.closeFirst('s1')).toBe(true); });
    expect(tabs.first).toBe('s1');
    expect(mainHost.appliedUrl).toBe(urlBeforeClose);

    // A stale main source with first: undefined must be refused.
    const onApplyRefused = vi.fn();
    act(() => {
      expect(tabs.act(applyConditions(
        { from: { place: 'main', url: urlBeforeClose, first: undefined }, to: ['main'], global: BASE_GLOBAL },
        { onRefused: onApplyRefused },
      ))).toBe(false);
    });
    expect(onApplyRefused).toHaveBeenCalledTimes(1);

    // Even if a caller omits `first` at runtime, isLiveSource refuses a replaced first screen (Q1).
    // @ts-expect-error first is required on main ConditionsSource
    const omittedFirst: ConditionsSource = { place: 'main', url: urlBeforeClose };
    const onOmittedRefused = vi.fn();
    act(() => {
      expect(tabs.act(applyConditions(
        { from: omittedFirst, to: ['main'], global: BASE_GLOBAL },
        { onRefused: onOmittedRefused },
      ))).toBe(false);
    });
    expect(onOmittedRefused).toHaveBeenCalledTimes(1);
    expect(mainHost.global.from).toBe(FROM_2);

    // Undo of the closed first screen must be refused as stale, leaving promoted s1 untouched.
    const onRestoreRefused = vi.fn();
    act(() => {
      expect(tabs.act(restoreConditions(written, { onRefused: onRestoreRefused }))).toBe(false);
    });
    expect(onRestoreRefused).toHaveBeenCalledWith('stale');
    expect(mainHost.global.from).toBe(FROM_2);
  });

  it('refuses a held write when a receiver is no longer allowed at replay (C2)', () => {
    const view = mount();
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }] }); });
    const plainSide = screen('plain', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    view.rerender(tree({ guards: {
      'side:s1': {
        dirty: true,
        leaves: 'address',
        onDiscard: () => {
          mainTabsApi.writeSide(tabs.screenKey, { do: 'edit', id: 's1', screen: plainSide }, { kind: 'materialize', replace: true });
        },
      },
    } }));

    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    const onWritten = vi.fn();
    const onRefused = vi.fn();
    act(() => {
      expect(tabs.act(applyConditions({ to: ['side:s1'], global: NEXT_GLOBAL }, { onWritten, onRefused }))).toBe(false);
    });
    expect(leave).not.toBeNull();
    act(() => { leave!.confirm(); });
    expect(onWritten).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore);
    expect(tabs.sides[0]?.screen).toEqual(plainSide);
  });

  it('refuses a held write when a Registry-only permission change denies the receiver under the same adapter and session (C2)', () => {
    const sameAdapter = testAdapter({ session: () => session });
    const makeRegistry = (m1Permission: 'platform:view' | 'console:access') => createRegistry({
      spaces: [testSpace({ homeMenuId: 'm0' })],
      groups: [{ id: groupId('g'), label: label('G'), icon: House, space: spaceId('mars') }],
      menus: [menuDef('m0', { primary: true }), menuDef('m1', { permission: m1Permission })],
    });
    const renderWith = (reg: ReturnType<typeof makeRegistry>, guards?: Parameters<typeof Harness>[0]['guards']) => (
      <I18nProvider>
        <PlatformProvider adapter={sameAdapter} registry={reg} mainTabs>
          <Harness guards={guards} />
        </PlatformProvider>
      </I18nProvider>
    );
    const view = render(renderWith(makeRegistry('platform:view')));
    const s1 = screen('m1', `?v=1&from=${encodeURIComponent(FROM_1)}&to=${encodeURIComponent(TO_1)}&scopeId=S1`);
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: s1 }] }); });
    const dirtyGuards: Parameters<typeof Harness>[0]['guards'] = { 'side:s1': { dirty: true, leaves: 'address' } };
    view.rerender(renderWith(makeRegistry('platform:view'), dirtyGuards));

    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    const onWritten = vi.fn();
    const onRefused = vi.fn();
    act(() => {
      expect(tabs.act(applyConditions({ to: ['side:s1'], global: NEXT_GLOBAL }, { onWritten, onRefused }))).toBe(false);
    });
    expect(leave).not.toBeNull();

    view.rerender(renderWith(makeRegistry('console:access'), dirtyGuards));
    act(() => { leave!.confirm(); });
    expect(onWritten).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore);
    expect(tabs.sides[0]?.screen).toEqual(s1);
  });

  it('applies, undoes, and traverses Back in a tab assembled by putBeside (#5133)', async () => {
    mount();
    const tabA = nextTabId();
    const tabB = nextTabId();
    act(() => { tabs.open(tabA, startUrl); });
    const sideFromB = screen('m1', `?v=1&from=${encodeURIComponent(FROM_2)}&to=${encodeURIComponent(TO_2)}&scopeId=S1`);
    act(() => { tabs.open(tabB, `/mars/m1?v=1&from=${encodeURIComponent(FROM_2)}&to=${encodeURIComponent(TO_2)}&scopeId=S1`); });
    act(() => { tabs.activate(tabA, startUrl); });

    let putIds: readonly string[] = [];
    act(() => {
      expect(tabs.putBeside(tabB, [{ place: 'main', screen: sideFromB }], { onWritten: ids => { putIds = ids; } })).toBe(true);
    });
    expect(putIds).toHaveLength(1);
    const putId = putIds[0]!;
    expect(tabs.sides.map(side => side.id)).toEqual([putId]);
    expect(sideHosts.get(putId)!.global.from).toBe(FROM_2);

    let written: readonly WrittenCondition[] = [];
    act(() => {
      expect(tabs.act(applyConditions(
        { from: { place: 'main', url: mainHost.appliedUrl, first: tabs.first }, to: [`side:${putId}`], global: BASE_GLOBAL },
        { onWritten: result => { written = result; } },
      ))).toBe(true);
    });
    expect(sideHosts.get(putId)!.global.from).toBe(FROM_1);

    // Undo restores the put-beside pane's original conditions.
    act(() => { expect(tabs.act(restoreConditions(written))).toBe(true); });
    expect(sideHosts.get(putId)!.global.from).toBe(FROM_2);

    // Back traverses: Undo -> Applied -> Pre-apply putBeside -> Before putBeside.
    await move(() => { window.history.back(); });
    expect(sideHosts.get(putId)!.global.from).toBe(FROM_1);
    await move(() => { window.history.back(); });
    expect(sideHosts.get(putId)!.global.from).toBe(FROM_2);
    await move(() => { window.history.back(); });
    expect(tabs.sides).toEqual([]);
  });
});

describe('the conditions a source gives', () => {
  const fixtures = {
    time: { from: FROM_2, to: TO_2 },
    roomNames: { roomNames: ['room'] },
    line: { lineNames: ['line'] },
    prcGroup: { prcGroups: ['group'], membershipBasis: 'asOf' },
    condition: { condition: { stgroup: ['group'] }, membershipBasis: 'asOf' },
    selection: { selection: ['equipment'] },
    lot: { lotIds: ['lot'] },
    ppid: { ppid: 'ppid' },
    recipe: { recipeIds: ['recipe'] },
    metric: { metricId: 'metric', metricVersion: '2' },
  } satisfies Record<ContextKey, Partial<GlobalContext>>;
  const capabilities: Capability[] = ['apply', 'reference', 'unsupported'];

  it.each(Object.entries(fixtures).flatMap(([key, value]) => capabilities.map(capability => ({
    key: key as ContextKey, value, capability,
  }))))('$key ($capability) gives or keeps a set value and gives, clears or keeps an empty one', ({ key, value, capability }) => {
    const menu = { context: contextCapabilities({ [key]: capability }) };
    const set = { ...emptyGlobal, ...value };
    const withValue = applyScreenGlobal(null, buildQuery(emptyGlobal), conditionsPatch(menu, set));
    expect(withValue.global).toEqual(capability === 'unsupported' ? emptyGlobal : set);
    const withEmpty = applyScreenGlobal(null, buildQuery(set), conditionsPatch(menu, emptyGlobal));
    expect(withEmpty.global).toEqual(capability === 'apply' && key !== 'time' && key !== 'metric' ? emptyGlobal : set);
  });

  it('has no write when the only difference is the recipient’s decided period', () => {
    const menu = { context: contextCapabilities({ time: 'reference' }) };
    const applied = applyScreenGlobal(null, buildQuery(BASE_GLOBAL), conditionsPatch(menu, { ...emptyGlobal, scopeId: 'S1' }));
    expect(applied.changed).toBe(false);
    expect(applied.query).toBe(buildQuery(BASE_GLOBAL));
  });

  it('gives a decided Scope, drops old site-bound values, and gives no empty Scope', () => {
    const menu = { context: contextCapabilities() };
    const recipient = { ...BASE_GLOBAL, lotIds: ['old'] };
    expect(applyScreenGlobal(null, buildQuery(recipient), conditionsPatch(menu, emptyGlobal)).global).toEqual(recipient);
    expect(applyScreenGlobal(null, buildQuery(recipient), conditionsPatch(menu, { ...emptyGlobal, scopeId: 'S2' })).global)
      .toEqual({ ...BASE_GLOBAL, scopeId: 'S2' });
  });

  it('gives explicit empty selections and keeps an incomplete period or metric pair', () => {
    const menu = { context: contextCapabilities({ time: 'apply', metric: 'apply', selection: 'reference' }) };
    expect(conditionsPatch(menu, { ...emptyGlobal, to: TO_2, metricVersion: '2', selection: [] })).toEqual({ selection: [] });
  });

  it('keeps a basis with a retained membership field and clears it with its last field', () => {
    const menu = { context: contextCapabilities({ condition: 'apply' }) };
    const withBoth = { ...emptyGlobal, ...fixtures.condition, prcGroups: ['retained'] };
    const withCondition = { ...emptyGlobal, ...fixtures.condition };
    const patch = conditionsPatch(menu, emptyGlobal);
    const retained = applyScreenGlobal(null, buildQuery(withBoth), patch);
    expect(parseQuery(retained.query).global).toEqual({ ...withBoth, condition: null });
    const cleared = applyScreenGlobal(null, buildQuery(withCondition), patch);
    expect(cleared.global).toEqual(emptyGlobal);
    expect(parseQuery(cleared.query).global).toEqual(emptyGlobal);
  });

  it('never transfers a basis from an unsupported membership field', () => {
    const menu = { context: contextCapabilities({ condition: 'apply' }) };
    expect(conditionsPatch(menu, { ...emptyGlobal, ...fixtures.prcGroup })).toEqual({ condition: null });
  });

  it.each([
    ['same basis', { condition: { stgroup: ['given'] }, membershipBasis: 'asOf' }, { prcGroups: ['retained'], condition: { stgroup: ['given'] }, membershipBasis: 'asOf' }],
    ['different Scope', { scopeId: 'S2', condition: { customGroup: ['given'] }, membershipBasis: null }, { scopeId: 'S2', prcGroups: null, condition: { customGroup: ['given'] }, membershipBasis: null }],
    ['empty PRC groups', { condition: { customGroup: ['given'] }, membershipBasis: null }, { prcGroups: [], condition: { customGroup: ['given'] }, membershipBasis: null }],
    ['cleared Condition', { condition: null }, { prcGroups: ['retained'], condition: null, membershipBasis: 'asOf' }],
  ] satisfies [string, Partial<GlobalContext>, Partial<GlobalContext>][])('permits %s when the result needs only one membership basis', (name, patch, expected) => {
    const recipient: GlobalContext = {
      ...BASE_GLOBAL,
      prcGroups: name === 'empty PRC groups' ? [] : ['retained'],
      condition: name === 'cleared Condition' ? { stgroup: ['old'] } : null,
      membershipBasis: 'asOf',
    };
    expect(applyScreenConditions(null, buildQuery(recipient), patch)?.global).toMatchObject(expected);
  });

  it('reports why applyConditions did not write: same, conflict, or refused', () => {
    mount();
    const original = screen('m2', buildQuery({ ...BASE_GLOBAL, prcGroups: ['P'], membershipBasis: 'asOf' }));
    act(() => { tabs.open(nextTabId(), startUrl, { side: [{ id: 's1', screen: original }] }); });
    const reasons: string[] = [];

    // Already matching -> 'same'
    act(() => {
      expect(tabs.act(applyConditions({ to: ['side:s1'], global: { from: FROM_1, to: TO_1 } }, {
        onRefused: reason => { reasons.push(reason); },
      }))).toBe(false);
    });

    // Only membership conflict -> 'conflict'
    act(() => {
      expect(tabs.act(applyConditions({ to: ['side:s1'], global: { condition: { customGroup: ['G'] }, membershipBasis: null } }, {
        onRefused: reason => { reasons.push(reason); },
      }))).toBe(false);
    });

    // Stale source -> 'refused'
    act(() => {
      expect(tabs.act(applyConditions({
        from: { place: 'main', url: `/m1${buildQuery(NEXT_GLOBAL)}`, first: undefined },
        to: ['side:s1'],
        global: NEXT_GLOBAL,
      }, { onRefused: reason => { reasons.push(reason); } }))).toBe(false);
    });

    expect(reasons).toEqual(['same', 'conflict', 'refused']);
  });
});
