// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, NO_FEATURES, PANEL_INSTANCES_MAX, type MenuChartFields, type MenuViewPanels, type PanelDeclaration, type PanelInstance, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useAnalysisSelectionInputs, usePlatform, type MenuPlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import { DeclaredWorkspace, declaredWorkspace, MadeChartFrame, panelSlots, split, tabs, type DeclaredWorkspaceProps, type MadeChartPanel, type OpenPanel, type PanelOption, type PanelOptionValues } from '../../../index';

const probe = await vi.hoisted(async () => (await import('../../../testing-engines')).mockEchartsCanvas());

// The third shape: orders by region and store (#4493). It declares; it holds no state and wires no callback.
const text = (ko: string, en = ko) => ({ ko, en });
const ORDER: PanelOption = { id: 'order', kind: 'choice', pageKey: 'barOrder', label: text('정렬'), default: 'name', choices: [{ value: 'name', label: text('이름순') }, { value: 'sum', label: text('합계순') }] };
const declared = (id: string, title: string, menuId = 'orders'): PanelDeclaration => ({
  id, title: text(title), queryInputs: { context: ['time'] }, displayInputs: {}, outputs: [], grain: `${id}Grain`,
  endpoints: [{ id: `orders.${id}`, menuId, permission: 'platform:view' }], pieces: ['QueryView'],
});
const FIELDS: MenuChartFields = {
  measures: [{ id: 'quantity', label: text('수량'), unit: 'ea', reaggregation: 'sum' }],
  breakdowns: [{ id: 'storeId', label: text('매장'), dimension: 'storeId' }],
  time: { field: 'date', label: text('날짜') },
};
/** A registered panel named like the slot of the first made chart. */
const NAMESAKE: PanelDeclaration = { ...declared('saved-instance-chart-1', '같은 이름'), grain: 'namesake' };
/** «매장별 주문» publishes the picked stores and «날짜별 주문» reads them. */
const STORES = 'pickedStores';
const PAGE_KEYS = ['region', 'pins', 'barOrder', STORES];
const registryOf = (chartFields: MenuChartFields | undefined, { id = 'orders', annotate = false, more = [] as readonly PanelDeclaration[] } = {}) => createRegistry({
  spaces: [testSpace({ homeMenuId: id })],
  groups: [{ id: groupId('overview'), label: text('개요'), icon: House, space: testSpace().id }],
  menus: [testMenu({
    id, path: '/orders', label: text('주문'), pageType: 'analysis', query: { mode: 'apply' }, context: contextCapabilities({ time: 'apply' }),
    pageKeys: PAGE_KEYS, repeatedPageKeys: ['pins', STORES], hiddenPageKeys: ['pins', 'barOrder'], contextResetKeys: ['region', STORES], drill: { levels: [{ key: 'region', label: text('지역') }] },
    panels: [
      ...more,
      { ...declared('stores', '매장별 주문', id), outputs: [{ key: STORES, action: 'select', selection: { dimension: 'storeId', shape: 'set', label: text('매장') } }] },
      { ...declared('days', '날짜별 주문', id), queryInputs: { context: ['time'], page: [{ key: STORES, selection: 'filter' }] } }, declared('regionShare', '지역 비중', id),
    ], ...(chartFields && { chartFields }),
    features: { ...NO_FEATURES, savedView: true, annotate }, savedViewSupport: { menuId: id, menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: PAGE_KEYS },
  })],
});

const ROWS = {
  line: ['south', 'west'].flatMap((storeId, store) => [1, 2].map(day => ({ storeId, date: `2026-11-0${day}T00:00:00`, quantity: day * 10 + store }))),
  bar: [{ storeId: 'south', quantity: 30 }, { storeId: 'west', quantity: 32 }],
};
const chartDrawn = vi.fn<(chart: MadeChartPanel) => void>();
function MadeChart({ chart, rows = ROWS[chart.kind] }: { chart: MadeChartPanel; rows?: Parameters<typeof MadeChartFrame>[0]['rows'] }) {
  chartDrawn(chart);
  return <MadeChartFrame chart={chart} rows={rows} />;
}
function DayTrend() {
  const { applied } = useAnalysisSelectionInputs('days');
  return <p>추세 {applied.map(({ selection }) => selection.shape === 'set' ? selection.values.join() : '').join() || '전체'}</p>;
}
const slots = {
  source: { panel: 'stores', reserved: 'held-source' }, keep: { depth: 'held', query: 'held' },
  panels: { stores: { role: true }, regionShare: {} },
} as const;
const PANELS = panelSlots({ ...slots, pins: 'pins' });
const declaration = {
  key: 'orders', label: text('주문'), primary: 'stores',
  roles: { stores: { title: text('매장별 주문'), render: () => <p>막대 본문</p> }, days: { title: text('날짜별 주문'), render: () => <DayTrend /> } },
  layout: split([1, tabs('stores')], [1, tabs('days', '*')]),
} as const;
const bodies = { regionShare: { title: text('지역 비중'), placement: 'below', render: (options: PanelOptionValues) => <p>비중 {String(options.order)}</p> } } as const;
const charts = { body: (chart: MadeChartPanel) => <MadeChart chart={chart} /> };
const abilities = { ...declaration, panels: PANELS, bodies, add: true, charts, options: { items: [ORDER] }, explain: true } as const;
const WORKSPACE = declaredWorkspace(abilities);

const chartOf = (id: string, field = 'quantity', stack = false): PanelInstance => ({
  id, inputs: [], outputs: [],
  source: { kind: 'chart', config: { version: 1, kind: 'line', x: { field: 'date', type: 'time' }, measures: [{ field }], split: { field: 'storeId' }, ...(stack && { stack: 'stack' }) } },
});
const gone = (id: string): PanelInstance => ({ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] });
const graph = (...instances: PanelInstance[]): MenuViewPanels => ({ version: 1, instances });
const CONTEXT = { from: '2026-11-01T00:00:00', to: '2026-11-08T00:00:00' };
const BASE = `/orders?v=1&scopeId=MEM&from=${encodeURIComponent(CONTEXT.from)}&to=${encodeURIComponent(CONTEXT.to)}`;
const VIEWS = {
  plain: null,
  chart: graph(chartOf('chart-1')),
  broken: graph(chartOf('chart-1', 'margin'), gone('retired')),
  full: graph(chartOf('chart-1'), ...Array.from({ length: PANEL_INSTANCES_MAX - 1 }, (_, index) => gone(`retired-${index}`))),
  held: graph({ ...gone('regionShare'), outputs: [{ key: 'store', dimension: 'storeId', shape: 'set' }] },
    { ...gone('returns'), inputs: [{ key: 'store', from: 'regionShare.store', mode: 'hold', value: { shape: 'set', values: ['south'] } }] }),
  unreadable: null,
};

let platform: MenuPlatform;
let views: SavedViews;
function Now() { platform = usePlatform(); views = useSavedViews(); return null; }
function DrawerSlot() { const { ref } = useDetailPanelSlotHost(); return <aside ref={ref} />; }
class Caught extends Component<{ children: ReactNode }, { message: string | null }> {
  override state = { message: null };
  static getDerivedStateFromError(error: Error) { return { message: error.message }; }
  override render() { return this.state.message === null ? this.props.children : <p role="alert">{this.state.message}</p>; }
}
const scopes = ['MEM', 'FAB'].map(id => ({ id, label: text(id) })) as unknown as Session['scopes'];
/** The charts whose notes the screen asked for. */
const noted: string[] = [];
async function mount(ui: ReactNode = <DeclaredWorkspace {...WORKSPACE} />, menus = registryOf(FIELDS)) {
  window.history.replaceState(null, '', BASE);
  const session = testSession(['platform:view', 'analytics:view'], { scopes });
  const adapter = testAdapter({ session: () => session, listAnnotations: async ({ chartId }) => {
    noted.push(chartId);
    return { outcome: 'empty', assessments: [], trust: null, correlationId: 'fixture', data: null };
  } });
  const store = createFakeSavedViewStore(Object.entries(VIEWS).map(([id, panels]) => testSavedView({
    id, kind: 'menu-view', name: id, menuId: 'orders', menuSchemaVersion: 1, context: CONTEXT, page: [], chartOptions: {}, layout: null, panels, ...(id === 'unreadable' && { panelsUnreadable: true as const }),
  })));
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={menus} savedViews={store}>
    <DetailPanelSlotProvider><DrawerSlot /><main tabIndex={-1}><Now /><Caught>{ui}</Caught></main></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
}

const press = async (name: string) => { await userEvent.click(await screen.findByRole('button', { name })); };
const choose = async (name: string) => { await userEvent.click(await screen.findByRole('radio', { name })); };
const open = (id: keyof typeof VIEWS) => act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
const go = (change: () => void) => act(async () => { change(); });
const travel = (move: () => void) => act(async () => {
  const arrived = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
  move();
  await arrived;
});
let copies = 0;
/** Saves the screen as a new view and returns what the store keeps. */
const save = async () => {
  const result = await act(() => views.saveAs({ name: `copy-${copies += 1}`, kind: 'menu-view' }));
  if (!result.ok || result.value.view.kind !== 'menu-view') throw new Error('not saved');
  return result.value.view;
};
const saved = async () => (await save()).panels;
const TITLE = '수량 · 매장';
const pick = async (panel: string) => { await userEvent.click(await screen.findByRole('option', { name: panel })); };
const tab = (name: string) => screen.queryByRole('tab', { name });
const drawer = () => screen.queryByRole('radiogroup', { name: '쌓기' });
const makeChart = async (kind = '선', measure = '수량') => {
  await press('패널 추가');
  await press('종류로 만들기');
  for (const name of [kind, measure, '매장']) await choose(name);
  await press('더하기');
  await screen.findByRole('tab', { name: `${measure} · 매장` });
};
const show = async (panel: string) => { await userEvent.click(await screen.findByRole('tab', { name: panel })); };
const choice = async (panel: string, item: string) => {
  await show(panel);
  await press(`${panel} 동작`);
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
};
const settings = async () => { await choice(TITLE, '패널 설정'); await waitFor(() => expect(drawer()).not.toBeNull()); };
/** Leaves the open drawer with a mapping that cannot be drawn. */
const spoil = () => press('수량 지우기');
/** What the made chart draws last: each series' stack and values. */
const drawn = () => {
  type Drawn = { id?: string; name?: string; stack?: string; data?: unknown[] };
  const last = probe.options.map(option => ((option as { series?: Drawn[] }).series ?? []).filter(({ id, data }) => !id?.startsWith('__') && data?.length)).filter(series => series.length > 1).at(-1) ?? [];
  return last.map(({ name, stack, data }) => ({ name, stack: Boolean(stack), data }));
};

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })));
  window.sessionStorage.clear();
  chartDrawn.mockClear();
  noted.length = 0;
  probe.options.length = 0;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('declared panels', () => {
  it('P1: «패널 추가» opens a declared panel with the options and the explanation of a fixed role, then says it is there', async () => {
    await mount();
    expect(tab('지역 비중')).toBeNull();
    await press('패널 추가');
    await pick('지역 비중');
    expect(await screen.findByText('비중 name')).toBeInTheDocument();
    expect(tab('지역 비중')).toHaveAttribute('aria-selected', 'true');
    await go(() => platform.setPage({ barOrder: 'sum' }));
    expect(screen.getByText('비중 sum')).toBeInTheDocument();
    await choice('지역 비중', '이 패널 만든 방법');
    expect(await screen.findByRole('region', { name: '이 패널 만든 방법' })).toHaveTextContent('regionShareGrain');
    await press('패널 추가');
    expect(await screen.findByRole('option', { name: '지역 비중' })).toHaveAccessibleDescription('이미 있음');
    expect(screen.getByRole('option')).not.toHaveAttribute('aria-disabled');
    expect((await saved())?.instances.map(({ id }) => id)).toEqual(['regionShare']);
  });

  it('`explain.except` draws a declared panel without the explanation and leaves the others theirs', async () => {
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...abilities, explain: { except: ['days'] } })} />);
    const explained = async (title: string) => {
      await show(title);
      await press(`${title} 동작`);
      await screen.findByRole('menu');
      const found = screen.queryByRole('menuitem', { name: '이 패널 만든 방법' }) !== null;
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      return found;
    };
    expect(await explained('날짜별 주문')).toBe(false);
    expect(await explained('매장별 주문')).toBe(true);
  });

  it('«추가하면 고정» pins in the same history entry, and is there only when the menu declares pins', async () => {
    await mount();
    await press('패널 추가');
    expect(await screen.findByRole('checkbox', { name: '추가하면 고정' })).toBeInTheDocument();
    const entries = window.history.length;
    await pick('지역 비중');
    await screen.findByText('비중 name');
    expect(platform.pageParams('pins')).toEqual(['regionShare']);
    expect(window.history.length).toBe(entries + 1);
    cleanup();
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...abilities, panels: panelSlots(slots) })} />);
    await press('패널 추가');
    expect(screen.queryByRole('checkbox', { name: '추가하면 고정' })).toBeNull();
    await pick('지역 비중');
    await screen.findByText('비중 name');
    expect(platform.page).toEqual([]);
  });

  it('a menu that declares only the panels gets no toolbar button', async () => {
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...declaration, panels: PANELS, bodies })} />);
    await screen.findByText('막대 본문');
    expect(screen.queryByRole('button', { name: '패널 추가' })).toBeNull();
  });
});

describe('a panel that holds, and the panel it holds from', () => {
  const FOLLOW = '따라가기로 바꾸기';
  const own = vi.fn();
  const holding = {
    ...slots, source: { panel: 'regionShare', reserved: 'held-source' },
    panels: { ...slots.panels, returns: { beside: 'returns-2', inputs: { store: { dimension: 'storeId', shape: 'set' } } } },
  } as const;
  const both = { ...bodies, returns: { title: text('반품'), menuItems: () => [{ id: 'own', label: text('내 항목'), onSelect: own }], render: (_options: PanelOptionValues, { mode }: OpenPanel) => <p>반품 {mode}</p> } } as const;
  const mountHolding = (rule: { unreadable?: 'panel'; closeSource?: false } = {}) =>
    mount(<DeclaredWorkspace {...declaredWorkspace({ ...declaration, panels: panelSlots({ ...holding, ...rule }), bodies: both })} />);
  const actions = async (panel: string) => { await show(panel); await press(`${panel} 동작`); return screen.findAllByRole('menuitem'); };

  it('a held panel is changed to follow from its actions, before the menu\'s own items; a following one has no such item', async () => {
    await mountHolding();
    await open('held');
    await show('반품');
    expect(await screen.findByText('반품 hold')).toBeInTheDocument();
    const names = (await actions('반품')).map(item => item.textContent);
    expect(names.slice(names.indexOf(FOLLOW))).toEqual([FOLLOW, '내 항목']);
    await userEvent.click(screen.getByRole('menuitem', { name: FOLLOW }));
    expect(await screen.findByText('반품 follow')).toBeInTheDocument();
    expect((await saved())?.instances.find(({ id }) => id === 'returns')?.inputs).toEqual([{ key: 'store', from: 'regionShare.store', mode: 'follow' }]);
    await actions('반품');
    expect(screen.queryByRole('menuitem', { name: FOLLOW })).toBeNull();
    await userEvent.click(screen.getByRole('menuitem', { name: '내 항목' }));
    expect(own).toHaveBeenCalledOnce();
  });

  it('the stand-in of a graph that could not be read is changed to follow in its place', async () => {
    await mountHolding({ unreadable: 'panel' });
    await open('unreadable');
    await show('반품');
    expect(screen.queryByText(/^반품 (hold|follow)$/)).toBeNull();
    await choice('반품', FOLLOW);
    expect(await screen.findByText('반품 follow')).toBeInTheDocument();
    expect((await saved())?.instances).toEqual([
      { id: 'returns-2', source: { kind: 'declared', panel: 'returns' }, inputs: [{ key: 'store', from: 'held-source.store', mode: 'follow' }], outputs: [] },
      { id: 'held-source', source: { kind: 'declared', panel: 'regionShare' }, inputs: [], outputs: [{ key: 'store', dimension: 'storeId', shape: 'set' }] },
    ]);
  });

  it('`closeSource: false`: the panel a hold names can be neither hidden nor deleted and says why, until nothing holds it', async () => {
    await mountHolding({ closeSource: false });
    await open('held');
    for (const name of ['숨기기', '삭제']) {
      await actions('지역 비중');
      const item = screen.getByRole('menuitem', { name });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveAccessibleDescription('이 차트의 선택을 유지 중인 패널이 있습니다');
      await userEvent.click(item);
      await userEvent.keyboard('{Escape}');
      expect(tab('지역 비중')).not.toBeNull();
    }
    expect(await saved()).toEqual(VIEWS.held);
    await choice('반품', FOLLOW);
    await screen.findByText('반품 follow');
    await choice('지역 비중', '숨기기');
    await waitFor(() => expect(tab('지역 비중')).toBeNull());
  });
});

describe('made charts', () => {
  it('P11, P14, P19: make, stack, save and reopen give the same graph and the same drawing', async () => {
    await mount();
    await makeChart();
    await waitFor(() => expect(drawn()).toEqual([expect.objectContaining({ name: 'south', stack: false }), expect.objectContaining({ name: 'west', stack: false })]));
    await settings();
    await choose('쌓기');
    await waitFor(() => expect(drawn().map(({ stack }) => stack)).toEqual([true, true]));
    expect(screen.getAllByRole('tab', { name: TITLE })).toHaveLength(1);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(drawer()).toBeNull());
    expect(screen.getByRole('button', { name: `${TITLE} 동작` })).toHaveFocus();
    const before = drawn();
    const { id: copy, panels: stored } = await save();
    expect(stored).toEqual(graph(chartOf('chart-1', 'quantity', true)));
    await open('plain');
    await waitFor(() => expect(tab(TITLE)).toBeNull());
    probe.options.length = 0;
    await act(async () => { await views.select(copy); });
    await show(TITLE);
    await waitFor(() => expect(drawn()).toEqual(before));
    expect(await saved()).toEqual(stored);
  });

  it('a bar reads one row per breakdown value and publishes the picked values', async () => {
    await mount();
    await makeChart('막대');
    expect(chartDrawn.mock.lastCall?.[0]).toMatchObject({ kind: 'bar', measure: { id: 'quantity' }, breakdown: { id: 'storeId' } });
    expect((await saved())?.instances[0]?.outputs).toEqual([{ key: 'selection', dimension: 'storeId', shape: 'set' }]);
  });

  it('a pick on a made bar is that chart\'s own; the fixed panels still read the fixed chart', async () => {
    await mount();
    await makeChart('막대');
    await show(TITLE);
    await userEvent.click(await screen.findByRole('button', { name: / 더보기$/ }));
    await press('이 지점만 선택');
    await waitFor(() => expect(platform.pageParams('chart-1.selection')).toEqual(['south']));
    expect(platform.pageParams(STORES)).toEqual([]);
    await go(() => platform.setPage({ [STORES]: ['west'] }));
    await show('날짜별 주문');
    expect(await screen.findByText('추세 west')).toBeInTheDocument();
  });

  it('a value the menu marks as not to be picked is drawn and left out of the picks', async () => {
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...abilities, charts: { body: (chart: MadeChartPanel) => <MadeChartFrame chart={chart} rows={ROWS.bar} isPointSelectable={({ x }) => x !== 'south'} /> } })} />);
    await makeChart('막대');
    await show(TITLE);
    await userEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    expect(await screen.findByRole('row', { name: /south/ })).toHaveTextContent('30');
    await userEvent.click(await screen.findByRole('button', { name: / 더보기$/ }));
    await press('이 지점만 선택');
    await waitFor(() => expect(platform.pageParams('chart-1.selection')).toEqual(['west']));
  });

  it.each([
    ['no rows', [], '조건에 맞는 결과가 없습니다'],
    ['rows that do not fit', [{ storeId: 'south', date: 'yesterday', quantity: 1 }], '받은 데이터로 이 차트를 그릴 수 없습니다: 날짜'],
  ])('%s say so in place of the chart', async (_what, rows, says) => {
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...abilities, charts: { body: (chart: MadeChartPanel) => <MadeChart chart={chart} rows={rows} /> } })} />);
    await open('chart');
    await show(TITLE);
    const [panel] = document.querySelectorAll<HTMLElement>('[data-dock-panel="saved-instance-chart-1"]');
    await waitFor(() => expect(panel).toHaveTextContent(says));
  });

  it('its notes are its own: another menu, or a new chart after it was deleted, does not share them, and a reopened view does', async () => {
    const fields: MenuChartFields = { ...FIELDS, measures: [...FIELDS.measures, { id: 'returned', label: text('반품'), unit: 'ea', reaggregation: 'sum' }] };
    const ui = <DeclaredWorkspace {...declaredWorkspace({ ...abilities, charts: { body: (chart: MadeChartPanel) => <MadeChart chart={chart} rows={ROWS.line.map(row => ({ ...row, returned: 1 }))} /> } })} />;
    const asked = async () => { await waitFor(() => expect(noted).not.toEqual([])); return [...new Set(noted.splice(0))]; };
    await mount(ui, registryOf(fields, { annotate: true }));
    await makeChart();
    const first = await asked();
    expect(first).toHaveLength(1);
    const { id: copy } = await save();
    await choice(TITLE, '삭제');
    await waitFor(() => expect(tab(TITLE)).toBeNull());
    noted.length = 0;
    await makeChart('선', '반품');
    expect((await saved())?.instances.map(({ id }) => id)).toEqual(['chart-1']);
    expect(await asked()).not.toEqual(first);
    await open('plain');
    noted.length = 0;
    await act(async () => { await views.select(copy); });
    await show(TITLE);
    await waitFor(() => expect(chartDrawn.mock.lastCall?.[0].measure.id).toBe('quantity'));
    // An answer may still be kept from before; then nothing is asked again, and nothing else may be asked either.
    expect(noted.filter(id => !first.includes(id))).toEqual([]);
    cleanup();
    noted.length = 0;
    await mount(ui, registryOf(fields, { id: 'returns', annotate: true }));
    await makeChart();
    expect(await asked()).not.toEqual(first);
  });

  it.each(['.', ':'])('its notes stay apart when the ids of two charts join to the same name with %s', async (mark) => {
    const [measure, breakdown] = [FIELDS.measures[0]!, FIELDS.breakdowns[0]!];
    const fields: MenuChartFields = { ...FIELDS,
      measures: [{ ...measure, id: `qty${mark}per`, label: text('개당 수량') }, { ...measure, id: 'qty' }],
      breakdowns: [{ ...breakdown, id: 'site', label: text('지점') }, { ...breakdown, id: `per${mark}site`, label: text('지점별') }] };
    const rows = ROWS.line.map(({ storeId, date, quantity }) => ({ site: storeId, [`per${mark}site`]: storeId, date, qty: quantity, [`qty${mark}per`]: quantity }));
    const ui = <DeclaredWorkspace {...declaredWorkspace({ ...abilities, charts: { body: (chart: MadeChartPanel) => <MadeChart chart={chart} rows={rows} /> } })} />;
    await mount(ui, registryOf(fields, { annotate: true }));
    const ids: string[] = [];
    for (const [name, by] of [['개당 수량', '지점'], ['수량', '지점별']] as const) {
      noted.length = 0;
      await press('패널 추가');
      await press('종류로 만들기');
      for (const chosen of ['선', name, by]) await choose(chosen);
      await press('더하기');
      const title = `${name} · ${by}`;
      await screen.findByRole('tab', { name: title });
      await waitFor(() => expect(noted).not.toEqual([]));
      ids.push(...new Set(noted));
      await choice(title, '삭제');
      await waitFor(() => expect(tab(title)).toBeNull());
    }
    const kept = encodeURIComponent(mark);
    expect(ids).toEqual([`made:orders:chart-1:qty${kept}per:site`, `made:orders:chart-1:qty:per${kept}site`]);
    // What the notes port takes as a chart id.
    for (const id of ids) expect(id).toMatch(/^[^?#&\s]{1,80}$/);
  });

  it('has no explanation, also when a registered panel is named like its slot', async () => {
    await mount(undefined, registryOf(FIELDS, { more: [NAMESAKE] }));
    await makeChart();
    await show(TITLE);
    await press(`${TITLE} 동작`);
    expect(await screen.findByRole('menuitem', { name: '패널 설정' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '이 패널 만든 방법' })).toBeNull();
    cleanup();
    // A menu that owns the state can name any slot.
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...abilities, explain: { value: 'saved-instance-chart-1', onChange: () => {} } })} />,
      registryOf(FIELDS, { more: [NAMESAKE] }));
    await makeChart();
    await waitFor(() => expect(drawn()).toHaveLength(2));
    expect(screen.queryByRole('region', { name: '이 패널 만든 방법' })).toBeNull();
  });

  it('joins the row as a tab without giving it a height, and gets a usable one in a row of its own', async () => {
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...abilities, layout: tabs('stores', 'days', '*') })} />);
    const rows = () => {
      window.dispatchEvent(new Event('pagehide'));
      const values = Array.from({ length: localStorage.length }, (_, index) => localStorage.getItem(localStorage.key(index)!)!);
      const stored = values.map(value => JSON.parse(value) as { layout?: { rows?: { px?: number; node: { panels?: string[] } }[] } } | null).find(value => value?.layout?.rows);
      return stored?.layout?.rows ?? [];
    };
    await makeChart();
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]?.node.panels).toContain('saved-instance-chart-1');
    expect(rows()[0]).not.toHaveProperty('px');
    await choice(TITLE, '아래 새 줄로 옮기기');
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map(({ px }) => px)).toEqual([768, 360]);
  });

  it('a refused draft blocks the save until it is dropped', async () => {
    await mount();
    await open('chart');
    await settings();
    await spoil();
    expect(views.saveBlocked).toEqual([text('지표와 기준을 고르세요', 'Choose a measure and a breakdown')]);
    expect(tab(TITLE)).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(views.saveBlocked).toEqual([]));
    expect(await saved()).toEqual(VIEWS.chart);
  });
});

describe('the settings drawer', () => {
  it('W17: opening a view, also the same one, closes it, drops the draft and frees the save', async () => {
    await mount();
    await open('chart');
    await settings();
    await spoil();
    await open('chart');
    await waitFor(() => expect(drawer()).toBeNull());
    expect(views.saveBlocked).toEqual([]);
    expect(await saved()).toEqual(VIEWS.chart);
  });

  it('W18, W21: a drill, Back and Forward leave it open while its panel stays', async () => {
    await mount();
    await makeChart();
    await settings();
    await go(() => platform.setPage({ region: 'south' }));
    expect(drawer()).not.toBeNull();
    await travel(() => window.history.back());
    expect(platform.pageParam('region')).toBeNull();
    expect(drawer()).not.toBeNull();
    await travel(() => window.history.forward());
    expect(platform.pageParam('region')).toBe('south');
    expect(drawer()).not.toBeNull();
  });

  it('W19: a query change closes it for good; its pinned chart stays', async () => {
    await mount();
    await makeChart();
    await settings();
    await go(() => platform.setGlobal({ from: '2026-11-03T00:00:00' }));
    await waitFor(() => expect(drawer()).toBeNull());
    expect(tab(TITLE)).not.toBeNull();
    await travel(() => window.history.back());
    expect(drawer()).toBeNull();
  });

  it('W20: a Scope change closes it and the panels go', async () => {
    await mount();
    await makeChart();
    await settings();
    await spoil();
    await go(() => platform.setGlobal({ scopeId: 'FAB' }));
    await waitFor(() => expect(drawer()).toBeNull());
    expect(tab(TITLE)).toBeNull();
    expect(views.saveBlocked).toEqual([]);
  });

  it('it goes with the workspace while a warning stands in its place: no draft blocks a save, and the recovered workspace has none', async () => {
    await mount();
    await open('chart');
    await settings();
    await spoil();
    expect(screen.getByRole('dialog', { name: TITLE })).toBeInTheDocument();
    await go(() => platform.setPage({ barOrder: 'zzz' }));
    const recover = await screen.findByRole('button', { name: /초기화|지우기/ });
    expect(tab(TITLE)).toBeNull();
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(views.saveBlocked).toEqual([]);
    await userEvent.click(recover);
    await screen.findByRole('tab', { name: TITLE });
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(views.saveBlocked).toEqual([]);
    expect(await saved()).toEqual(VIEWS.chart);
  });

  it('W23: it closes with its panel, and stays closed for the next chart in that slot', async () => {
    await mount();
    await makeChart();
    await settings();
    await choice(TITLE, '삭제');
    await waitFor(() => expect(tab(TITLE)).toBeNull());
    expect(drawer()).toBeNull();
    await makeChart();
    expect((await saved())?.instances.map(({ id }) => id)).toEqual(['chart-1']);
    expect(drawer()).toBeNull();
  });
});

describe('what cannot be drawn', () => {
  it('W22: a chart the menu can no longer make and an unknown panel say so, ask for no data, are saved back unchanged and can be deleted', async () => {
    await mount();
    await open('broken');
    await show('chart-1');
    expect(await screen.findByText('이 메뉴에 없는 지표입니다')).toBeInTheDocument();
    expect(chartDrawn).not.toHaveBeenCalled();
    expect(views.state.modified).toBe(false);
    expect(await saved()).toEqual(VIEWS.broken);
    await show('retired');
    expect(await screen.findByText('더 이상 지원하지 않는 화면 설정이 저장되어 있습니다: retired')).toBeInTheDocument();
    for (const id of ['chart-1', 'retired']) {
      await choice(id, '삭제');
      await waitFor(() => expect(tab(id)).toBeNull());
    }
    expect((await saved())?.instances ?? []).toEqual([]);
  });

  it('W24: at the limit every row and every chart kind says why, and the settings still work', async () => {
    const reason = '저장 한도 24개. 패널 ⋯에서 삭제하세요.';
    await mount();
    await open('full');
    await press('패널 추가');
    const row = await screen.findByRole('option', { name: '지역 비중' });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveAccessibleDescription(reason);
    await press('종류로 만들기');
    for (const kind of ['선', '막대']) {
      const chip = screen.getByRole('radio', { name: kind });
      expect(chip).toHaveAttribute('aria-disabled', 'true');
      expect(chip).toHaveAccessibleDescription(reason);
    }
    await userEvent.keyboard('{Escape}');
    await settings();
    await choose('쌓기');
    expect((await saved())?.instances[0]).toEqual(chartOf('chart-1', 'quantity', true));
  });
});

describe('the declaration', () => {
  it('refuses charts in a menu without chartFields at first render', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(undefined, registryOf(undefined));
    expect(await screen.findByRole('alert')).toHaveTextContent('chartFields');
  });

  it.each([
    ['a panel without a body', {}, '"regionShare" has no body'],
    ['a body of no declared panel', { ...bodies, typo: bodies.regionShare }, '"typo"'],
    ['a body of a panel that is always a fixed role', { ...bodies, stores: bodies.regionShare }, '"stores"'],
  ])('refuses %s at first render, also where the types cannot see it', async (_what, wrong, says) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(<DeclaredWorkspace {...{ ...WORKSPACE, bodies: wrong } as DeclaredWorkspaceProps} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(says);
  });

  it('takes panels that are all fixed roles, with no body', async () => {
    const fixed = panelSlots({ ...slots, panels: { stores: { role: true } } });
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...declaration, panels: fixed, bodies: {} })} />);
    expect(await screen.findByText('막대 본문')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes bodies for exactly the panels that open and close', () => {
    const role = bodies.regionShare;
    declaredWorkspace({ ...declaration, panels: PANELS, bodies: { regionShare: role } });
    // @ts-expect-error -- `regionShare` has no body
    declaredWorkspace({ ...declaration, panels: PANELS, bodies: {} });
    // @ts-expect-error -- `regionShares` is not a declared panel
    declaredWorkspace({ ...declaration, panels: PANELS, bodies: { regionShare: role, regionShares: role } });
    const fixed = panelSlots({ ...slots, panels: { stores: { role: true } } });
    declaredWorkspace({ ...declaration, panels: fixed, bodies: {} });
    // @ts-expect-error -- `bodies` is written also when it is empty
    declaredWorkspace({ ...declaration, panels: fixed });
    // @ts-expect-error -- `add` needs `panels`
    declaredWorkspace({ ...declaration, add: true });
    // @ts-expect-error -- `charts` needs `panels`
    declaredWorkspace({ ...declaration, charts });
    // @ts-expect-error -- the panels own what is added
    declaredWorkspace({ ...declaration, panels: PANELS, bodies, added: [] });
    // @ts-expect-error -- a layout names roles, as in `workspace()`
    declaredWorkspace({ ...declaration, panels: PANELS, bodies, layout: tabs('storeBar') });
    // Paired depth / depthOf options: both absent, depth-only, and paired depth+depthOf compile; depthOf alone fails.
    declaredWorkspace({ ...declaration, panels: PANELS, bodies });
    declaredWorkspace({ ...declaration, panels: PANELS, bodies, depth: 1 });
    declaredWorkspace({ ...declaration, panels: PANELS, bodies, depth: 1, depthOf: () => 1 });
    declaredWorkspace({ ...declaration, panels: PANELS, bodies, depth: undefined, depthOf: () => 1 });
    // @ts-expect-error -- `depthOf` requires `depth`
    declaredWorkspace({ ...declaration, panels: PANELS, bodies, depthOf: () => 1 });
    expect(within(document.body).queryByRole('alert')).toBeNull();
  });
});
