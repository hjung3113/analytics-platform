// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, NO_FEATURES, type AnalysisSelection, type MenuChartFields, type PanelDeclaration, type PanelInstance, type PanelInstanceInput } from '@ap/contracts';
import { AnalysisSelectionInstances, createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import type { PanelSlotRules } from '../model';
import { DeclaredWorkspace, panelSlots, split, tabs, useWorkspacePanels, type DeclaredWorkspaceProps, type WorkspacePanels } from '../../../index';

// Orders by store: «매장별 주문» publishes the picked stores for a panel that names no source, «합계» for one that names it, and «지역» is closed.
const text = (ko: string) => ({ ko, en: ko });
const KEY = 'pickedStores', LABEL = '고른 매장';
const output = { key: KEY, action: 'select' as const, selection: { dimension: 'storeId', shape: 'set' as const, label: text(LABEL) } };
/** A second key, for a panel that reads two. */
const AREA = 'pickedAreas', AREA_LABEL = '고른 구역';
const areaOutput = { key: AREA, action: 'select' as const, selection: { dimension: 'areaId', shape: 'set' as const, label: text(AREA_LABEL) } };
const panel = (id: string, title: string, more: Partial<PanelDeclaration> = {}): PanelDeclaration => ({
  id, title: text(title), queryInputs: { context: ['time'] }, displayInputs: {}, outputs: [], grain: `${id}Grain`,
  endpoints: [{ id: `orders.${id}`, menuId: 'orders', permission: 'platform:view' }], pieces: ['QueryView'], ...more,
});
const FIELDS: MenuChartFields = {
  measures: [{ id: 'quantity', label: text('수량'), unit: 'ea', reaggregation: 'sum' }],
  breakdowns: [{ id: 'storeId', label: text('매장'), dimension: 'storeId' }], time: { field: 'date', label: text('날짜') },
};
const REGISTRY = createRegistry({
  spaces: [testSpace({ homeMenuId: 'orders' })], groups: [{ id: groupId('overview'), label: text('개요'), icon: House, space: testSpace().id }],
  menus: [testMenu({
    id: 'orders', path: '/orders', label: text('주문'), pageType: 'analysis', query: { mode: 'apply' }, context: contextCapabilities({ time: 'apply' }),
    pageKeys: [KEY, AREA], repeatedPageKeys: [KEY, AREA], contextResetKeys: [KEY, AREA], chartFields: FIELDS,
    panels: [
      panel('stores', '매장별 주문', { outputs: [output] }), panel('totals', '합계', { outputs: [output] }), panel('regions', '지역', { outputs: [output] }),
      panel('days', '날짜별 주문', { queryInputs: { context: ['time'], page: [{ key: KEY, selection: 'filter' }] } }),
      panel('map', '매장 지도', { displayInputs: { page: [{ key: KEY, selection: 'highlight' }] } }),
      panel('areas', '구역', { outputs: [areaOutput] }),
      panel('both', '매장과 구역', { queryInputs: { context: ['time'], page: [{ key: AREA, selection: 'filter' }, { key: KEY, selection: 'filter' }] } }),
      panel('dates', '날짜', { queryInputs: { context: ['time'], page: [{ key: AREA, selection: 'filter' }] }, outputs: [output] }),
      panel('plan', '배치도', { displayInputs: { page: [{ key: KEY, selection: 'highlight' }] }, outputs: [areaOutput] }),
    ],
    features: { ...NO_FEATURES, savedView: true }, savedViewSupport: { menuId: 'orders', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: [KEY, AREA] },
  })],
});
const TITLES = { stores: '매장별 주문', totals: '합계', regions: '지역', days: '날짜별 주문', map: '매장 지도', areas: '구역', both: '매장과 구역', dates: '날짜', plan: '배치도' } as const;
type Reader = 'days' | 'map';
type Source = 'stores' | 'totals' | 'regions';
/** `other`: how the second reader connects. `closed`: the default publisher is a panel nobody opened. */
const rulesOf = (reader: Reader, from: Source, closed = false) => {
  const read = { dimension: 'storeId', shape: 'set' } as const;
  const other = reader === 'days' ? 'map' : 'days';
  return panelSlots({
    source: { panel: 'stores', reserved: 'held-source' }, keep: { query: 'all' },
    // One reader before and one after the edited one: neither decides what it is connected to.
    panels: {
      stores: closed ? {} : { role: true }, totals: { role: true }, regions: { inputs: { [KEY]: read } },
      [reader]: { inputs: { [KEY]: { ...read, ...(from !== 'stores' && { from }) } } }, [other]: { inputs: { [KEY]: read } },
    },
  });
};
const body = (id: keyof typeof TITLES) => ({ title: text(TITLES[id]), render: () => <p>{TITLES[id]} 본문</p> });

let views: SavedViews, panels: WorkspacePanels<undefined>;
function DrawerSlot() { const { ref } = useDetailPanelSlotHost(); return <aside ref={ref} />; }
function Menu({ rules, closed, alone }: { rules: PanelSlotRules; closed: boolean; alone: boolean }) {
  views = useSavedViews();
  panels = useWorkspacePanels(rules) as unknown as WorkspacePanels<undefined>;
  const roles = { ...(!closed && { stores: body('stores') }), ...(!alone && { totals: body('totals') }) };
  return <AnalysisSelectionInstances instances={panels.selection.instances} publishers={panels.selection.publishers}>
    <DeclaredWorkspace {...{
      persistKey: 'orders', label: text('주문'), primary: alone ? 'stores' : 'totals', roles, layout: alone ? tabs('stores', '*') : closed ? tabs('totals', '*') : split([1, tabs('stores')], [1, tabs('totals', '*')]),
      panels, bodies: alone ? Object.fromEntries(rules.panels.filter(({ role }) => !role).map(({ key }) => [key, body(key as keyof typeof TITLES)]))
        : { ...(closed && { stores: body('stores') }), regions: body('regions'), days: body('days'), map: body('map') }, settings: true,
      charts: { body: () => <p>차트 본문</p> },
    } as unknown as DeclaredWorkspaceProps} />
  </AnalysisSelectionInstances>;
}
const CONTEXT = { from: '2026-11-01T00:00:00', to: '2026-11-08T00:00:00' };
/** `alone`: «매장별 주문» is the only fixed role. */
async function mount(rules: PanelSlotRules, instances: readonly PanelInstance[], closed = false, alone = false) {
  window.history.replaceState(null, '', '/orders?v=1&scopeId=MEM');
  const session = testSession(['platform:view', 'analytics:view']);
  const store = createFakeSavedViewStore([testSavedView({
    id: 'asked', kind: 'menu-view', name: 'asked', menuId: 'orders', menuSchemaVersion: 1, context: CONTEXT, page: [[KEY, 'south'], [AREA, 'east']], chartOptions: {}, layout: null, panels: { version: 1, instances: [...instances] },
  })]);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={REGISTRY} savedViews={store}>
    <DetailPanelSlotProvider><DrawerSlot /><main tabIndex={-1}><Menu rules={rules} closed={closed} alone={alone} /></main></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('asked')).toMatchObject({ ok: true }); });
}
const openSettings = async (title: string) => {
  await userEvent.click(await screen.findByRole('tab', { name: new RegExp(`^${title}`) }));
  await userEvent.click(await screen.findByRole('button', { name: `${title} 동작` }));
  await userEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  return screen.findByRole('dialog', { name: title });
};
const group = (label = LABEL) => within(screen.getByRole('dialog')).getByRole('group', { name: label });
const radio = (name: string, label = LABEL) => within(group(label)).getByRole('radio', { name });
const checked = () => within(group()).getAllByRole('radio').filter(item => item.getAttribute('aria-checked') === 'true').map(item => item.textContent);
const choose = (name: string, label = LABEL) => userEvent.click(radio(name, label));
const stored = (id: string) => panels.graph!.instances.find(instance => instance.id === id)!.inputs;
const set = (...values: string[]): AnalysisSelection => ({ shape: 'set', values });

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })));
  window.sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const instance = (id: string, source: string, inputs: PanelInstanceInput[] = [], publishes = false): PanelInstance =>
  ({ id, source: { kind: 'declared', panel: source }, inputs, outputs: publishes ? [{ key: KEY, dimension: 'storeId', shape: 'set' }] : [] });
const FILTER = '거르기', HIGHLIGHT = '강조만', IGNORE = '무시', FOLLOW = '따라가기', HOLD = '붙잡기';
const USE = { [FILTER]: 'filter', [HIGHLIGHT]: 'highlight' } as const;
/** The record a closed source is listed as, and the title each source shows. */
const LISTED = { stores: ['stores', 'stores', '매장별 주문'], totals: ['totals', 'totals', '합계'], regions: ['held-source', 'stores', null] } as const;

describe.each([['days', FILTER, HIGHLIGHT], ['map', HIGHLIGHT, FILTER]] as const)('an input «%s» declares as %s', (reader, declared, other) => {
  describe.each(['stores', 'totals', 'regions'] as const)('from %s', from => {
    const [id, source, title] = LISTED[from];
    const connection = { key: KEY, from: `${id}.${KEY}` };
    const line = title === null ? `받는 선택 · ${LABEL}` : `받는 선택 · ${title} · ${LABEL}`;

    it('while it follows', async () => {
      await mount(rulesOf(reader, from), []);
      await act(async () => { panels.add(reader); });
      await openSettings(TITLES[reader]);
      // «지역» is closed and the other reader names «매장별 주문», the one publisher the page keeps for the key: the body reads that one.
      expect(group()).toHaveTextContent(title === null ? `받는 선택 · ${TITLES.stores} · ${LABEL}` : line);
      expect(checked()).toEqual([declared, FOLLOW]);
      await choose(other);
      expect(stored(reader)).toEqual([{ ...connection, mode: 'follow', use: USE[other] }]);
      // The live value of the page is what a hold takes.
      await choose(HOLD);
      expect(stored(reader)).toEqual([{ ...connection, mode: 'hold', use: USE[other], value: set('south') }]);
      expect(group()).toHaveTextContent(line);
      expect(checked()).toEqual([other, HOLD]);
      await choose(FOLLOW);
      await choose(IGNORE);
      expect(stored(reader)).toEqual([]);
      // A connection made again names the same source.
      await choose(declared);
      expect(stored(reader)).toEqual([{ ...connection, mode: 'follow', use: USE[declared] }]);
    });

    it('while it holds', async () => {
      const input = { ...connection, mode: 'hold' as const, value: set('west') };
      await mount(rulesOf(reader, from), [instance(id, source, [], true), instance(reader, reader, [input])]);
      await openSettings(TITLES[reader]);
      expect(group()).toHaveTextContent(line);
      expect(group()).toHaveTextContent('west');
      expect(checked()).toEqual([declared, HOLD]);
      await choose(other);
      expect(stored(reader)).toEqual([{ ...input, use: USE[other] }]);
      expect(checked()).toEqual([other, HOLD]);
      await choose(declared);
      // Only a filter is what an absent `use` means to every reader of the graph.
      const back = declared === HIGHLIGHT ? { use: USE[declared] } : {};
      expect(stored(reader)).toEqual([{ ...input, ...back }]);
      expect(checked()).toEqual([declared, HOLD]);
      await choose(FOLLOW);
      expect(stored(reader)).toEqual([{ ...connection, mode: 'follow', ...back }]);
      expect(radio(HOLD)).toBeEnabled();
    });
  });
});

it('a source the input names keeps its title and live value while the default publisher is not on screen', async () => {
  await mount(rulesOf('days', 'totals', true), [], true);
  await act(async () => { panels.add('days'); });
  expect(panels.selection.slot).toBeNull();
  await openSettings('날짜별 주문');
  expect(group()).toHaveTextContent(`합계 · ${LABEL}`);
  expect(radio(HOLD)).toBeEnabled();
  await choose(HOLD);
  expect(stored('days')).toEqual([{ key: KEY, from: `totals.${KEY}`, mode: 'hold', value: set('south') }]);
});

it('an edit of the shape leaves a use the chart already stores', async () => {
  const input = { key: KEY, from: `stores.${KEY}`, mode: 'hold' as const, use: 'filter' as const, value: set('west') };
  await mount(rulesOf('days', 'stores'), [instance('stores', 'stores', [], true), {
    id: 'chart-1', inputs: [input], outputs: [], source: { kind: 'chart', config: { version: 1, kind: 'line', x: { field: 'date', type: 'time' }, measures: [{ field: 'quantity' }], split: { field: 'storeId' } } },
  } as PanelInstance]);
  const drawer = await openSettings('수량 · 매장');
  const before = JSON.stringify(panels.graph!.instances.find(({ id }) => id === 'chart-1')!.source);
  const [choice] = within(drawer).getAllByRole('radio').filter(item => item.getAttribute('aria-checked') === 'false' && !group().contains(item) && item.getAttribute('aria-disabled') !== 'true');
  await userEvent.click(choice!);
  expect(JSON.stringify(panels.graph!.instances.find(({ id }) => id === 'chart-1')!.source)).not.toBe(before);
  expect(stored('chart-1')).toEqual([input]);
});

describe.each(['totals', 'held-source-totals'])('two inputs on two publishers, «합계» open as «%s»', id => {
  const store = { dimension: 'storeId', shape: 'set' } as const, area = { dimension: 'areaId', shape: 'set' } as const;
  it.each([['areas', LABEL, AREA_LABEL], ['totals', AREA_LABEL, LABEL]] as const)('with «%s» closed, each row reads its own', async (closed, openLabel, closedLabel) => {
    // «매장과 구역» lists 구역 first; which of the two is closed changes, so neither the first nor the last output can stand for both.
    const inputs = { [AREA]: { ...area, from: 'areas' }, [KEY]: { ...store, from: 'totals' } } as const;
    const shown = closed === 'areas' ? instance(id, 'totals') : instance(id.replace('totals', 'areas'), 'areas');
    await mount(panelSlots({ source: { panel: 'stores', reserved: 'held-source' }, keep: { query: 'all' }, panels: { stores: { role: true }, totals: {}, areas: {}, both: { inputs } } }), [shown], false, true);
    await act(async () => { panels.add('both'); });
    await openSettings('매장과 구역');
    expect(group(openLabel)).toHaveTextContent(`받는 선택 · ${closed === 'areas' ? '합계' : '구역'} · ${openLabel}`);
    expect(group(closedLabel)).toHaveTextContent(`받는 선택 · ${closedLabel}`);
    for (const label of [AREA_LABEL, LABEL]) await choose(HOLD, label);
    expect(stored('both')).toEqual([
      { key: AREA, from: expect.any(String), mode: 'hold', value: set('east') }, { key: KEY, from: expect.any(String), mode: 'hold', value: set('south') },
    ]);
  });
});

describe('two panels that read each other', () => {
  const mutual = panelSlots({ source: { panel: 'stores', reserved: 'held-source' }, keep: { query: 'all' }, panels: {
    stores: { role: true }, dates: { inputs: { [AREA]: { dimension: 'areaId', shape: 'set', from: 'plan' } } }, plan: { inputs: { [KEY]: { dimension: 'storeId', shape: 'set', from: 'dates' } } },
  } });
  const highlight = { key: KEY, from: `dates.${KEY}`, mode: 'follow' as const, use: 'highlight' as const };
  const open = () => mount(mutual, [
    { ...instance('dates', 'dates', [{ key: AREA, from: `plan.${AREA}`, mode: 'follow', use: 'filter' }]), outputs: [{ key: KEY, dimension: 'storeId', shape: 'set' }] },
    { ...instance('plan', 'plan', [highlight]), outputs: [{ key: AREA, dimension: 'areaId', shape: 'set' }] },
  ], false, true);

  it('a highlight can be held, and is stored as one', async () => {
    await open();
    await openSettings('배치도');
    await choose(HOLD);
    expect(checked()).toEqual([HIGHLIGHT, HOLD]);
    expect(stored('plan')).toEqual([{ ...highlight, mode: 'hold', value: set('south') }]);
  });

  it('a refused filter says why and changes nothing', async () => {
    await open();
    await openSettings('배치도');
    await choose(FILTER);
    expect(screen.getByRole('alert')).toHaveTextContent('거르기 연결이 순환합니다.');
    expect(stored('plan')).toEqual([highlight]);
  });
});

it('a hold that stops saying «강조만» on an input nothing declares stores no use', async () => {
  const input = { key: KEY, from: `stores.${KEY}`, mode: 'hold' as const, value: set('west') };
  await mount(rulesOf('days', 'stores'), [instance('stores', 'stores', [], true), {
    id: 'chart-1', inputs: [{ ...input, use: 'highlight' }], outputs: [], source: { kind: 'chart', config: { version: 1, kind: 'line', x: { field: 'date', type: 'time' }, measures: [{ field: 'quantity' }], split: { field: 'storeId' } } },
  } as PanelInstance]);
  await openSettings('수량 · 매장');
  await choose(FILTER);
  expect(stored('chart-1')).toEqual([input]);
});
