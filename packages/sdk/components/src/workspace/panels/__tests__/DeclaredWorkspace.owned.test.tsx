// @vitest-environment jsdom
import { useContext, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, NO_FEATURES, PANEL_INSTANCES_MAX, type MenuChartFields, type MenuViewPanels, type PanelDeclaration, type PanelInstance } from '@ap/contracts';
import { AnalysisSelectionInstances, createRegistry, holdsSelection, I18nProvider, PlatformProvider, usePlatform, type MenuPlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import { useNextAnalysisItems } from '../../../chart/NextAnalysisItems';
import { AnalysisPanelAddContext, type AnalysisPanelDestinations } from '../../PanelAdd';
import { conditional, declaredWorkspace, DeclaredWorkspace, panelSlots, split, tabs, useWorkspacePanels, type DeclaredWorkspaceProps, type OpenPanel, type PanelAddItem, type PanelWorkspaceProps, type WorkspacePanels } from '../../../index';

/** The selection providers on screen. */
const providers = vi.hoisted(() => ({ mounted: 0 }));
vi.mock('@ap/kernel', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/kernel')>();
  const { createElement, useEffect } = await import('react');
  return { ...actual, AnalysisSelectionInstances: (props: Parameters<typeof actual.AnalysisSelectionInstances>[0]) => {
    useEffect(() => { providers.mounted += 1; return () => { providers.mounted -= 1; }; }, []);
    return createElement(actual.AnalysisSelectionInstances, props);
  } };
});

/** What the workspace gives `PanelWorkspace`, which stays the real one. */
const props = vi.hoisted(() => vi.fn<(props: PanelWorkspaceProps) => void>());
vi.mock('../../PanelWorkspace', async importOriginal => {
  const actual = await importOriginal<typeof import('../../PanelWorkspace')>();
  const { createElement } = await import('react');
  return { ...actual, PanelWorkspace: (given: PanelWorkspaceProps) => { props(given); return createElement(actual.PanelWorkspace, given); } };
});

// Orders by store: «매장별 주문» publishes the picked stores and «날짜별 주문» reads them. The menu owns the hook where a test says so.
const text = (ko: string, en = ko) => ({ ko, en });
const STORES = 'pickedStores';
const PAGE_KEYS = ['region', 'pins', 'sort', STORES];
const FIELDS: MenuChartFields = {
  measures: [{ id: 'quantity', label: text('수량'), unit: 'ea', reaggregation: 'sum' }],
  breakdowns: [{ id: 'storeId', label: text('매장'), dimension: 'storeId' }], time: { field: 'date', label: text('날짜') },
};
const known = (id: string, title: string): PanelDeclaration => ({
  id, title: text(title), queryInputs: { context: ['time'] }, displayInputs: {}, outputs: [], grain: `${id}Grain`,
  endpoints: [{ id: `orders.${id}`, menuId: 'orders', permission: 'platform:view' }], pieces: ['QueryView'],
});
const REGISTRY = createRegistry({
  spaces: [testSpace({ homeMenuId: 'orders' })], groups: [{ id: groupId('overview'), label: text('개요'), icon: House, space: testSpace().id }],
  menus: [testMenu({
    id: 'orders', path: '/orders', label: text('주문'), pageType: 'analysis', query: { mode: 'apply' }, context: contextCapabilities({ time: 'apply' }),
    pageKeys: PAGE_KEYS, repeatedPageKeys: ['pins', STORES], hiddenPageKeys: ['pins'], contextResetKeys: ['region', STORES], drill: { levels: [{ key: 'region', label: text('지역') }] },
    panels: [
      { ...known('stores', '매장별 주문'), outputs: [{ key: STORES, action: 'select', selection: { dimension: 'storeId', shape: 'set', label: text('고른 매장') } }] },
      { ...known('days', '날짜별 주문'), queryInputs: { context: ['time'], page: [{ key: STORES, selection: 'filter' }] } }, known('regions', '지역 비중'), known('totals', '합계'),
    ],
    chartFields: FIELDS, features: { ...NO_FEATURES, savedView: true }, savedViewSupport: { menuId: 'orders', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: PAGE_KEYS },
  })],
});
const RULES = panelSlots({
  source: { panel: 'stores', reserved: 'held-source' }, keep: { depth: 'held', query: 'held' }, pins: 'pins',
  panels: { stores: { role: true }, days: { beside: 'days-held', inputs: { [STORES]: { dimension: 'storeId', shape: 'set' } } }, regions: { role: { depth: 1, slot: 'default-regions' } } },
});
const bodies = {
  days: { title: text('날짜별 주문'), placement: 'below', render: () => <p>날짜 본문</p> },
  regions: { title: text('지역 비중'), placement: 'below', render: () => <p>지역 본문</p> },
} as const;
/** What «새 패널» of a chart in this workspace offers. */
let offer: AnalysisPanelDestinations | null;
function Offer() { offer = useContext(AnalysisPanelAddContext); return null; }
const offered = () => offer?.items.map(({ id, again, slots }) => ({ id, again, slots }));
const declaration = {
  label: text('주문'), primary: 'stores',
  roles: {
    stores: { title: text('매장별 주문'), render: () => <><Offer /><p>막대 본문</p></> }, totals: { title: text('합계'), render: () => <p>합계 본문</p> },
    memo: { title: text('메모'), render: () => <p>메모 본문</p> },
  },
  layout: split([1, tabs('stores')], [1, tabs('totals', 'memo', '*')]),
} as const;

const CHART_SLOT = 'saved-instance-chart-1';
const chart = (field = 'quantity'): PanelInstance => ({
  id: 'chart-1', inputs: [], outputs: [], source: { kind: 'chart', config: { version: 1, kind: 'line', x: { field: 'date', type: 'time' }, measures: [{ field }], split: { field: 'storeId' } } },
});
const stored = (panel: string, dimension = 'storeId'): PanelInstance[] => [
  { id: 'stores', source: { kind: 'declared', panel: 'stores' }, inputs: [], outputs: [{ key: STORES, dimension, shape: 'set' }] },
  { id: panel, source: { kind: 'declared', panel }, outputs: [], inputs: panel === 'days' ? [{ key: STORES, from: `stores.${STORES}`, mode: 'hold', value: { shape: 'set', values: ['south'] } }] : [] },
];
const again = (id: string, values: string[]): PanelInstance => ({ ...stored('days')[1]!, id, inputs: [{ key: STORES, from: `stores.${STORES}`, mode: 'hold', value: { shape: 'set', values } }] });
const CONTEXT = { from: '2026-11-01T00:00:00', to: '2026-11-08T00:00:00' };
const VIEWS: Record<string, MenuViewPanels> = {
  chart: { version: 1, instances: [chart()] }, held: { version: 1, instances: stored('days') }, clash: { version: 1, instances: stored('days', 'region') },
  three: { version: 1, instances: [...stored('days'), again('days-held', ['west']), again('days-3', ['east'])] },
  regions: { version: 1, instances: ['regions', 'regions-2'].map(id => ({ id, source: { kind: 'declared', panel: 'regions' }, inputs: [], outputs: [] })) },
  source: { version: 1, instances: [
    { id: 'regions', source: { kind: 'declared', panel: 'regions' }, inputs: [], outputs: [{ key: STORES, dimension: 'storeId', shape: 'set' }] },
    { ...again('days', ['south']), inputs: [{ key: STORES, from: `regions.${STORES}`, mode: 'hold', value: { shape: 'set', values: ['south'] } }] },
  ] },
  retired: { version: 1, instances: [{ id: 'retired', source: { kind: 'declared', panel: 'retired' }, inputs: [], outputs: [] }] },
  full: { version: 1, instances: Array.from({ length: PANEL_INSTANCES_MAX }, (_, index) => ({ id: `retired-${index}`, source: { kind: 'declared', panel: 'retired' }, inputs: [], outputs: [] })) },
};

let platform: MenuPlatform;
let views: SavedViews;
function Now() { platform = usePlatform(); views = useSavedViews(); return null; }
function DrawerSlot() { const { ref } = useDetailPanelSlotHost(); return <aside ref={ref} />; }
async function mount(ui: ReactNode, address = '') {
  window.history.replaceState(null, '', `/orders?v=1&scopeId=MEM&from=${encodeURIComponent(CONTEXT.from)}&to=${encodeURIComponent(CONTEXT.to)}${address}`);
  const session = testSession(['platform:view', 'analytics:view']);
  const store = createFakeSavedViewStore([...Object.entries(VIEWS), ['unreadable', null] as const].map(([id, panels]) => testSavedView({
    id, kind: 'menu-view', name: id, menuId: 'orders', menuSchemaVersion: 1, context: CONTEXT, page: [], chartOptions: {}, layout: null, panels, ...(id === 'unreadable' && { panelsUnreadable: true as const }),
  })));
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={REGISTRY} savedViews={store}>
    <DetailPanelSlotProvider><DrawerSlot /><main tabIndex={-1}><Now />{ui}</main></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
}
type Declared = Partial<Omit<Extract<DeclaredWorkspaceProps, { readonly bodies: object }>, 'persistKey'>>;
/** A menu whose panels are declared only. */
const own = (more: Declared = {}) => <DeclaredWorkspace {...{ ...declaration, persistKey: 'orders', panels: RULES, bodies, charts, ...more } as DeclaredWorkspaceProps} />;
const charts = { body: () => <p>차트 본문</p> };
let panels: WorkspacePanels<undefined>;
/** A menu that calls the hook above its workspace, with its own provider and notice. */
function Owner(more: Declared) {
  panels = useWorkspacePanels(RULES, { depth: 0 });
  return <AnalysisSelectionInstances instances={panels.selection.instances} publishers={panels.selection.publishers}>
    {panels.notice && <p>메뉴의 알림</p>}
    {own({ ...more, panels })}
  </AnalysisSelectionInstances>;
}

const press = async (name: string) => { await userEvent.click(await screen.findByRole('button', { name })); };
const open = (id: string) => act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
const go = (change: () => void) => act(async () => { change(); });
const front = async (panel: string) => { await userEvent.click(await screen.findByRole('tab', { name: new RegExp(`^${panel}`) })); };
const menu = async (panel: string) => { await front(panel); await press(`${panel} 동작`); return (await screen.findAllByRole('menuitem')).map(item => item.textContent); };
const choice = async (panel: string, item: string) => { await menu(panel); await userEvent.click(screen.getByRole('menuitem', { name: item })); };
const drawer = (name: string) => screen.queryByRole('dialog', { name });
const received = (name: string) => within(drawer(name)!).getByRole('group', { name: '고른 매장' });
const checked = (name: string) => within(received(name)).getAllByRole('radio').filter(radio => radio.getAttribute('aria-checked') === 'true').map(radio => radio.textContent);

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })));
  window.sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('the result of the hook as `panels`', () => {
  it('draws the menu\'s panels under its one provider and its one notice', async () => {
    await mount(<Owner add />);
    expect(providers.mounted).toBe(1);
    await press('패널 추가');
    await userEvent.click(await screen.findByRole('option', { name: '날짜별 주문' }));
    expect(await screen.findByText('날짜 본문')).toBeInTheDocument();
    expect(panels.open.map(({ slot }) => slot)).toEqual(['days']);
    await open('unreadable');
    expect(await screen.findByText('메뉴의 알림')).toBeInTheDocument();
    expect(screen.queryByText(/저장된 패널 구성을 읽을 수 없어/)).toBeNull();
    expect(providers.mounted).toBe(1);
    cleanup();
    await mount(own());
    expect(providers.mounted).toBe(1);
  });

  it('a refused draft blocks the save of the menu\'s hook until the drawer closes', async () => {
    await mount(<Owner />);
    await open('chart');
    await choice('수량 · 매장', '패널 설정');
    await press('수량 지우기');
    expect(views.saveBlocked).toHaveLength(1);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(views.saveBlocked).toEqual([]));
  });

  it('a refused draft is a change of the opened view until it is repaired or dropped, and its graph is not', async () => {
    await mount(<Owner />);
    await open('chart');
    await choice('수량 · 매장', '패널 설정');
    expect(views.state.modified).toBe(false);
    await press('수량 지우기');
    expect(views.state.modified).toBe(true);
    expect(panels.graph).toEqual(VIEWS.chart);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(views.state.modified).toBe(false));
  });

  it('keeps a slot the menu calls away out of the drawing, and in the layout', async () => {
    await mount(<Owner away={['days']} />);
    await go(() => { panels.add('days'); });
    expect(panels.open.map(({ slot }) => slot)).toEqual(['days']);
    expect(screen.queryByRole('tab', { name: '날짜별 주문' })).toBeNull();
  });
});

describe('what the types and the first render refuse beside the result of the hook', () => {
  it('`depth`, which the menu gave the hook', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function Wrong() { return <DeclaredWorkspace {...{ ...own().props, panels: useWorkspacePanels(RULES), depth: 1 } as DeclaredWorkspaceProps} />; }
    await expect(mount(<Wrong />)).rejects.toThrow('"depth" belongs to the useWorkspacePanels call');
  });

  it('bodies that do not match the rules, and `depth`, already in the types', () => {
    const typed = (given: ReturnType<typeof useWorkspacePanels<typeof RULES.declaration.panels>>) => {
      const base = { ...declaration, key: 'orders', panels: given };
      declaredWorkspace({ ...base, bodies });
      // @ts-expect-error -- `regions` has no body
      declaredWorkspace({ ...base, bodies: { days: bodies.days } });
      // @ts-expect-error -- `day` is not a declared panel
      declaredWorkspace({ ...base, bodies: { ...bodies, day: bodies.days } });
      // @ts-expect-error -- the hook has its own `depth`
      declaredWorkspace({ ...base, bodies, depth: 1 });
    };
    expect(typed).toBeTypeOf('function');
  });
});

describe('what a body and a role say', () => {
  it('a body can be a function of the open panel', async () => {
    const days = (panel: { mode: string | null; slot: string }) => ({ ...bodies.days, title: text(panel.mode === 'hold' ? '선택 유지 날짜' : '날짜'), badge: { tone: 'neutral' as const, description: text(`배지 ${panel.slot}`) } });
    await mount(own({ bodies: { ...bodies, days } }));
    await open('held');
    expect(await screen.findByRole('tab', { name: /^선택 유지 날짜/ })).toBeInTheDocument();
    expect(screen.getByText('날짜 본문')).toBeInTheDocument();
  });

  it('`add: true` names a function body as the Registry does', async () => {
    await mount(own({ add: true, bodies: { ...bodies, days: () => bodies.days } }));
    await press('패널 추가');
    expect(await screen.findByRole('option', { name: '날짜별 주문' })).toBeInTheDocument();
  });

  it('a panel its depth draws takes the place of the role that names its slot; its body is written once', async () => {
    const place = conditional({ title: text('자리'), placement: 'below', render: () => <p>쓰지 않는 본문</p> }, false);
    const declared = { roles: { ...declaration.roles, 'default-regions': place }, layout: split([1, tabs('stores')], [1, tabs('totals', 'memo', '*')], [1, tabs('default-regions')]) };
    await mount(own(declared));
    expect(screen.queryByText('지역 본문')).toBeNull();
    await go(() => platform.setPage({ region: 'south' }));
    expect(await screen.findByText('지역 본문')).toBeInTheDocument();
    expect(screen.getAllByRole('tab', { name: '지역 비중' })).toHaveLength(1);
    expect(screen.queryByText('쓰지 않는 본문')).toBeNull();
    await go(() => platform.setPage({ region: null }));
    await waitFor(() => expect(screen.queryByText('지역 본문')).toBeNull());
  });

  it('`explain.back` gets the slot and the open panel', async () => {
    const back = vi.fn((panel: string) => <p>뒷면 {panel}</p>);
    await mount(own({ explain: { back } }));
    await open('held');
    await choice('날짜별 주문', '이 패널 만든 방법');
    expect(await screen.findByText('뒷면 days')).toBeInTheDocument();
    expect(back.mock.lastCall).toEqual(['days', expect.any(Function), { slot: 'days', panel: expect.objectContaining({ slot: 'days', mode: 'hold' }) }]);
    await choice('합계', '이 패널 만든 방법');
    expect(back.mock.lastCall).toEqual(['totals', expect.any(Function), { slot: 'totals' }]);
  });
});

describe('what the workspace itself puts in the menu of a function body', () => {
  const FOLLOW = '따라가기로 바꾸기';
  const NAMES: Record<string, string> = { days: '첫째', 'days-held': '둘째' };
  const days = vi.fn((panel: OpenPanel) => ({ ...bodies.days, title: text(NAMES[panel.instance.id] ?? '셋째'), menuItems: () => [{ id: 'own', label: text('내 항목'), onSelect: () => {} }] }));
  const seen = (id: string) => days.mock.calls.map(([panel]) => panel).filter(({ instance }) => instance.id === id).at(-1);

  it('«따라가기로 바꾸기» before the body\'s own items, and only where it changes what is drawn', async () => {
    await mount(own({ bodies: { ...bodies, days } }));
    await open('three');
    for (const name of ['첫째', '둘째']) {
      const items = await menu(name);
      expect(items.slice(items.indexOf(FOLLOW))).toEqual([FOLLOW, '내 항목']);
      await userEvent.keyboard('{Escape}');
    }
    expect(await menu('셋째')).not.toContain(FOLLOW);
    await userEvent.keyboard('{Escape}');
    await choice('둘째', FOLLOW);
    await waitFor(() => expect(seen('days-held')).toMatchObject({ mode: 'follow' }));
    expect(await menu('둘째')).not.toContain(FOLLOW);
    await userEvent.keyboard('{Escape}');
    await open('clash');
    const unreadable = await menu('첫째');
    expect(unreadable).not.toContain(FOLLOW);
    expect(unreadable).toContain('내 항목');
  });

  it('`closeSource: false` is said on a function body too', async () => {
    const rules = panelSlots({
      source: { panel: 'regions', reserved: 'held-source' }, keep: { query: 'held' }, closeSource: false,
      panels: { regions: {}, days: { inputs: { [STORES]: { dimension: 'storeId', shape: 'set' } } } },
    });
    await mount(own({ panels: rules, bodies: { ...bodies, regions: () => bodies.regions } }));
    await open('source');
    await menu('지역 비중');
    for (const name of ['숨기기', '삭제']) expect(screen.getByRole('menuitem', { name })).toHaveAccessibleDescription('이 차트의 선택을 유지 중인 패널이 있습니다');
  });

  it('the body reads the mode, the number and whether a pinned panel can be closed', async () => {
    const rules = panelSlots({ ...RULES.declaration, closePinned: false });
    await mount(own({ panels: rules, bodies: { ...bodies, days } }), '&pins=days');
    expect(seen('days')).toMatchObject({ mode: 'follow', numbered: false, closable: false, pin: { pinned: true } });
    expect(await menu('첫째')).not.toContain('삭제');
    await userEvent.keyboard('{Escape}');
    await open('three');
    expect(seen('days-held')).toMatchObject({ mode: 'hold', numbered: true, closable: true });
  });
});

describe('`add` with the menu\'s items', () => {
  const items: PanelAddItem[] = [{ id: 'days', title: text('날짜 항목') }, { id: 'regions', title: text('지역 항목'), disabledReason: text('지역을 먼저 고르세요') }];
  it('draws them with their reason, action and preview', async () => {
    const chosen = vi.fn();
    await mount(own({ add: { items, preview: item => <p>미리 보기 {item.id}</p>, reasonAction: ({ id }) => id === 'regions' ? { label: text('지역 고르기'), onSelect: chosen } : undefined } }));
    await press('패널 추가');
    const row = await screen.findByRole('option', { name: '날짜 항목' });
    await userEvent.hover(row);
    expect(await screen.findByText('미리 보기 days')).toBeInTheDocument();
    await userEvent.hover(screen.getByRole('option', { name: '지역 항목' }));
    await press('지역 고르기');
    expect(chosen).toHaveBeenCalledOnce();
  });

  it('`shown` marks an item as there although no panel is open', async () => {
    await mount(own({ add: { items, shown: ['days'] } }));
    await press('패널 추가');
    expect(await screen.findByRole('option', { name: /^날짜 항목/ })).toHaveTextContent('이미 있음');
  });

  const row = async (name: string) => { await press('패널 추가'); return screen.findByRole('option', { name }); };
  it('one press on an «이미 있음» row shows the following one of two open panels, and pins nothing', async () => {
    await mount(<Owner add={{ items }} />);
    await go(() => { panels.add('days', { [STORES]: { shape: 'set', values: ['south'] } }); });
    await go(() => { panels.add('days', undefined, { mode: 'follow' }); });
    const before = panels.open.map(({ slot }) => slot);
    expect(panels.open.map(({ instance }) => holdsSelection(instance))).toEqual([true, false]);
    await front('메모');
    await userEvent.click(await row('날짜 항목'));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-tab-panel-id', before[1]));
    expect(document.activeElement).toHaveAttribute('aria-selected', 'true');
    expect(panels.open.map(({ slot }) => slot)).toEqual(before);
    expect(platform.pageParams('pins')).toEqual([]);
  });

  it('a press on an «이미 있음» row brings back a hidden panel', async () => {
    await mount(<Owner add={{ items }} />);
    await go(() => { panels.add('days'); });
    await choice('날짜별 주문', '숨기기');
    await waitFor(() => expect(screen.queryByRole('tab', { name: '날짜별 주문' })).toBeNull());
    await userEvent.click(await row('날짜 항목'));
    await waitFor(() => expect(screen.getByRole('tab', { name: '날짜별 주문' })).toHaveFocus());
  });

  it('a press on an «이미 있음» row passes over a following third of the pair, which only says why it is not drawn', async () => {
    VIEWS.third = { version: 1, instances: [...stored('days'), again('days-held', ['west']), { ...again('days-3', []), inputs: [{ key: STORES, from: `stores.${STORES}`, mode: 'follow' }] }] };
    await mount(<Owner add={{ items }} />);
    delete VIEWS.third;
    await open('third');
    expect(panels.open.map(({ slot, problem }) => [slot, problem])).toEqual([['days', null], ['saved-instance-days-held', null], ['saved-instance-days-3', 'overflow']]);
    await front('메모');
    await userEvent.click(await row('날짜 항목'));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-tab-panel-id', 'days'));
  });

  it.each(['press', 'Enter'])('the plain list leaves the focus with the panel its «이미 있음» row brings back, by %s', async by => {
    await mount(<Owner add={{ items }} charts={undefined} />);
    await go(() => { panels.add('days'); });
    await choice('날짜별 주문', '숨기기');
    await waitFor(() => expect(screen.queryByRole('tab', { name: '날짜별 주문' })).toBeNull());
    await press('패널 추가');
    const shown = await screen.findByRole('menuitem', { name: /^날짜 항목/ });
    if (by === 'press') await userEvent.click(shown); else { act(() => shown.focus()); await userEvent.keyboard('{Enter}'); }
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // Radix returns the focus on the next timer tick.
    await act(async () => { await new Promise(done => { setTimeout(done, 50); }); });
    expect(screen.getByRole('tab', { name: '날짜별 주문' })).toHaveFocus();
  });

  it('a press on an item a fixed role draws shows that role; one no role is named for stays inert', async () => {
    const listed = [...items, { id: 'memo', title: text('메모 항목') }, { id: 'elsewhere', title: text('다른 항목') }];
    await mount(own({ add: { items: listed, shown: ['memo', 'elsewhere'] } }));
    await front('합계');
    expect(await row('다른 항목')).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('option', { name: '메모 항목' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '메모' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByRole('tab', { name: '메모' })).toHaveFocus();
  });

  it('`chartDisabledReason` given as `undefined` leaves the chart kinds open at the panel limit; without it they say why', async () => {
    const line = async (add: Extract<Declared['add'], object>) => {
      cleanup();
      await mount(own({ add }));
      await open('full');
      await press('패널 추가');
      await press('종류로 만들기');
      return screen.getByRole('radio', { name: '선' });
    };
    expect(await line({ items })).toHaveAttribute('aria-disabled', 'true');
    expect(await line({ items, chartDisabledReason: undefined })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('offers the same items in «새 패널», the other mode of a panel that is open once', async () => {
    await mount(<Owner add={{ items }} />);
    expect(offered()).toEqual([{ id: 'days', again: undefined, slots: undefined }, { id: 'regions', again: undefined, slots: undefined }]);
    // The rule of «날짜별 주문» has one input. «지역 비중» has none, so it can hold nothing.
    expect(offer?.items.map(({ holds }) => holds)).toEqual([[STORES], []]);
    await go(() => { offer!.onAdd({ source: 'orders/days', inputs: { [STORES]: { shape: 'set', values: ['south'] } }, mode: 'hold' }); });
    expect(panels.open.map(({ mode }) => mode)).toEqual(['hold']);
    expect(offered()?.[0]).toEqual({ id: 'days', again: 'follow', slots: ['days'] });
    await go(() => { offer!.onAdd({ source: 'orders/days', inputs: {}, mode: 'follow' }); });
    expect(panels.open.map(({ mode }) => mode).sort()).toEqual(['follow', 'hold']);
    expect(offered()?.map(({ id }) => id)).toEqual(['regions']);
  });
});

describe('«새 패널» with the menu\'s items offers what the panels allow', () => {
  const items: PanelAddItem[] = [{ id: 'days', title: text('날짜 항목') }];
  const { days } = RULES.declaration.panels;
  const rulesOf = (again?: false) => panelSlots({ ...RULES.declaration, unreadable: 'panel', panels: { ...RULES.declaration.panels, days: { ...days, ...(again === false && { again }) } } });
  /** `both`: a panel that is not there yet opens in either mode. */
  const modes = () => { const item = offer?.items.find(({ id }) => id === 'days'); return !item ? 'none' : item.placed ? item.again : 'both'; };
  const day = (id: string, mode: 'follow' | 'hold', from = 'stores'): PanelInstance => mode === 'hold' ? { ...again(id, ['south']), inputs: [{ ...again(id, ['south']).inputs[0]!, from: `${from}.${STORES}` }] }
    : { ...stored('days')[1]!, id, inputs: [{ key: STORES, from: `${from}.${STORES}`, mode }] };
  /** Its output has another dimension, so a panel connected to it cannot be read. */
  const clash: PanelInstance = { id: 'held-source', source: { kind: 'declared', panel: 'stores' }, inputs: [], outputs: [{ key: STORES, dimension: 'region', shape: 'set' }] };
  const [publisher] = stored('days');
  let hook: WorkspacePanels<undefined>;
  function Asked({ again, status }: { again?: false; status?: 'pending' }) {
    const [rules] = useState(() => rulesOf(again));
    hook = useWorkspacePanels(rules, { depth: 0, ...(status && { status: { days: status } }) });
    return <AnalysisSelectionInstances instances={hook.selection.instances} publishers={hook.selection.publishers}>{own({ add: { items }, panels: hook })}</AnalysisSelectionInstances>;
  }
  const show = async (ui: ReactNode, instances: readonly PanelInstance[]) => {
    VIEWS.asked = { version: 1, instances: [publisher!, clash, ...instances] };
    await mount(ui);
    delete VIEWS.asked;
    if (instances.length) await open('asked');
    expect(hook.open).toHaveLength(instances.length);
  };

  it.each<[string, PanelInstance[], string, string]>([
    ['nothing', [], 'both', 'none'],
    ['a following one', [day('days', 'follow')], 'hold', 'hold'],
    ['a held one', [day('days', 'hold')], 'follow', 'none'],
    ['one of each', [day('days', 'follow'), day('days-held', 'hold')], 'none', 'none'],
    ['two following ones', [day('days', 'follow'), day('days-2', 'follow')], 'hold', 'hold'],
    ['two held ones', [day('days', 'hold'), day('days-held', 'hold')], 'follow', 'none'],
    ['a following one under another id', [day('days-2', 'follow')], 'hold', 'none'],
    ['one stored following that cannot be read', [day('days', 'follow', 'held-source')], 'hold', 'none'],
    ['one stored held that cannot be read', [day('days', 'hold', 'held-source')], 'follow', 'none'],
    ['two stored following that cannot be read', [day('days', 'follow', 'held-source'), day('days-2', 'follow', 'held-source')], 'hold', 'none'],
  ])('with %s open', async (_name, instances, leftOut, never) => {
    await show(<Asked />, instances);
    expect(modes()).toBe(leftOut);
    cleanup();
    await show(<Asked again={false} />, instances);
    expect(modes()).toBe(never);
  });

  it.each<[string, Declared['add']]>([
    ['the declared list', true], ['a list of the menu', { items: [{ id: 'regions', title: text('지역 비중') }] }],
  ])('a panel its depth would draw is added while it is away, as any other away panel: %s', async (_name, add) => {
    function Away() {
      const [away, setAway] = useState<string[]>(['regions']);
      hook = useWorkspacePanels(RULES, { depth: 1, away });
      return <AnalysisSelectionInstances instances={hook.selection.instances} publishers={hook.selection.publishers}><button type="button" onClick={() => setAway([])}>돌아오기</button>{own({ add, panels: hook })}</AnalysisSelectionInstances>;
    }
    await mount(<Away />);
    await press('패널 추가');
    await userEvent.click(await screen.findByRole('option', { name: '지역 비중' }));
    expect(hook.open).toEqual([]);
    expect(hook.graph?.instances.map(({ id }) => id)).toEqual(['regions']);
    // The slot its depth draws is not on screen, so nothing brings it forward or changes the pin the picker added.
    expect(hook.workspace.reveal?.panelId).not.toBe('default-regions');
    await go(() => { hook.pin('default-regions', false); });
    expect(platform.pageParams('pins')).toEqual(['regions']);
    await press('돌아오기');
    expect(hook.open.map(({ slot, instance }) => [slot, instance.id])).toEqual([['default-regions', 'regions']]);
  });

  it('`again: false` offers a hold beside a following one, and nothing once that hold is open', async () => {
    await show(<Asked again={false} />, [day('days', 'follow')]);
    expect(modes()).toBe('hold');
    await go(() => { offer!.onAdd({ source: 'orders/days', inputs: { [STORES]: { shape: 'set', values: ['west'] } }, mode: 'hold' }); });
    expect(hook.open.map(({ slot, mode }) => [slot, mode])).toEqual([['days', 'follow'], ['saved-instance-days-held', 'hold']]);
    expect(modes()).toBe('none');
  });

  it.each([[undefined, 'hold'], [false, 'none']] as const)('beside the stand-in of an unreadable graph, `again` %s', async (again, expected) => {
    await mount(<Asked again={again} />);
    await open('unreadable');
    await go(() => { platform.setPage({ pins: ['days'] }); });
    expect(hook.open.map(({ slot, problem }) => [slot, problem])).toEqual([['days', null], ['days-held', 'unreadable']]);
    expect(modes()).toBe(expected);
  });

  it('a hidden panel is offered in either mode, but not with `again: false` once it holds', async () => {
    for (const [again, expected] of [[undefined, 'both'], [false, 'none']] as const) {
      await show(<Asked again={again} />, [day('days', 'hold')]);
      await choice('날짜별 주문', '숨기기');
      expect(props.mock.lastCall![0].panels.map(({ id }) => id)).toContain('days');
      expect(screen.queryByRole('tab', { name: /^날짜별 주문/ })).toBeNull();
      expect(modes()).toBe(expected);
      cleanup();
    }
  });

  const FOLLOW = '날짜 항목', HOLD = '날짜 항목 · 선택 유지';
  const F = day('days', 'follow'), H = day('days', 'hold'), F2 = day('days-2', 'follow'), H2 = day('days-held', 'hold');
  const DAYS = 'days', SECOND = 'saved-instance-days-2', COPY = 'saved-instance-days-held';
  type Followed = { open: [slot: string, mode: 'follow' | 'hold'][]; shown: string[] };
  /** In view (the menu's items, the titles of the hook), hidden, and what is open and shown after Follow. The titles of the hook are chosen in the toolbar. */
  describe.each(['the menu\'s items', 'the titles of the hook'] as const)('from %s', from => it.each<[string, false | undefined, PanelInstance[], string[], string[], string[], Followed?]>([
    ['a following one', undefined, [F], [HOLD], [HOLD], [FOLLOW, HOLD], { open: [[DAYS, 'follow']], shown: [DAYS] }],
    ['a following one', false, [F], [HOLD], [HOLD], [FOLLOW, HOLD], { open: [[DAYS, 'follow']], shown: [DAYS] }],
    ['two following ones', undefined, [F, F2], [HOLD], [HOLD], [FOLLOW, HOLD], { open: [[DAYS, 'follow'], [SECOND, 'follow']], shown: [DAYS] }],
    ['two following ones', false, [F, F2], [HOLD], [HOLD], [FOLLOW, HOLD], { open: [[DAYS, 'follow'], [SECOND, 'follow']], shown: [DAYS] }],
    ['one of each', undefined, [F, H2], [], [HOLD], [FOLLOW, HOLD], { open: [[DAYS, 'follow'], [COPY, 'hold']], shown: [DAYS] }],
    ['one of each', false, [F, H2], [], [], []],
    // As released, a held one is not followed: Follow opens a following one beside it.
    ['a held one', undefined, [H], [FOLLOW], [FOLLOW], [FOLLOW, HOLD], { open: [[DAYS, 'hold'], [SECOND, 'follow']], shown: [DAYS, SECOND] }],
    ['a held one', false, [H], [], [], []],
  ])('%s, `again` %s: «새 패널» in view, behind a tab and hidden, and what Follow brings back', async (_name, again, instances, fromItems, fromTitles, hidden, followed) => {
    function Listed() {
      const actions = useNextAnalysisItems({ workspace: useContext(AnalysisPanelAddContext), output: { panelId: 'stores', key: STORES }, selection: { shape: 'set', values: ['west'] } });
      return <ul aria-label="새 패널 목록">{actions.flatMap(({ choices = [] }) => choices).map(({ id, label, onSelect }) => <li key={id}><button onClick={() => { onSelect?.(); }}>{label}</button></li>)}</ul>;
    }
    const fromMenu = from === 'the menu\'s items';
    const choices = async () => {
      if (fromMenu) return within(screen.getByRole('list', { name: '새 패널 목록' })).queryAllByRole('button');
      const button = screen.queryByRole('button', { name: '새 패널' });
      if (!button) return [];
      if (button.getAttribute('aria-expanded') !== 'true') await userEvent.click(button);
      return within(await screen.findByRole('menu')).getAllByRole('menuitem');
    };
    const listed = async () => {
      const names = (await choices()).map(item => item.getAttribute('aria-label') ?? item.textContent);
      if (screen.queryByRole('menu')) await userEvent.keyboard('{Escape}');
      return names;
    };
    const tabs = () => screen.queryAllByRole('tab', { name: /^날짜별 주문/ });
    const roles = { ...declaration.roles, stores: { ...declaration.roles.stores, render: () => <Listed /> } };
    function Hidden() {
      const [rules] = useState(() => rulesOf(again));
      hook = useWorkspacePanels(rules, { depth: 0, ...(!fromMenu && { titles: { days: items[0]!.title } }) });
      return own({ ...(fromMenu && { add: { items } }), panels: hook, roles } as Declared);
    }
    const inView = fromMenu ? fromItems : fromTitles;
    await show(<Hidden />, instances);
    expect(await listed()).toEqual(inView);
    await front('메모');
    expect(await listed()).toEqual(inView);
    for (let left = instances.length; left > 0; left -= 1) {
      fireEvent.keyDown(tabs()[0]!, { key: 'F10', shiftKey: true });
      await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
      await waitFor(() => expect(tabs()).toHaveLength(left - 1));
    }
    expect(await listed()).toEqual(hidden);
    if (!followed) return;
    const before = hook.open.map(({ instance }) => instance);
    await userEvent.click((await choices())[0]!);
    await waitFor(() => expect(tabs().map(tab => tab.getAttribute('data-tab-panel-id')).sort()).toEqual(followed.shown));
    expect(hook.open.map(({ slot, mode }) => [slot, mode])).toEqual(followed.open);
    expect(hook.open.map(({ instance }) => instance).slice(0, before.length)).toEqual(before);
  }));

  it('a panel that takes its item from another key is offered only while that key has one', async () => {
    const rules = panelSlots({ ...RULES.declaration, panels: { ...RULES.declaration.panels, days: { ...days, address: { item: 'sort', inherits: 'region' } }, regions: { address: { item: 'region' } } } });
    await mount(own({ panels: rules, add: { items } }));
    expect(modes()).toBe('none');
    await go(() => { platform.setPage({ region: 'north' }); });
    expect(modes()).not.toBe('none');
  });

  it('offers no hold while the panel is not ready, and still lets a held one be followed', async () => {
    await show(<Asked status="pending" />, [day('days', 'follow')]);
    expect(modes()).toBe('none');
    cleanup();
    await show(<Asked status="pending" />, [day('days', 'hold')]);
    expect(modes()).toBe('follow');
  });
});

describe('`charts.height`', () => {
  it('is the height a made chart asks for; without it none', async () => {
    const heights = async (more: Declared) => {
      await mount(own({ ...more, reason: () => null }));
      await open('chart');
      const asked = props.mock.lastCall![0].panels.find(({ id }) => id === CHART_SLOT)!;
      cleanup();
      return asked.preferredHeight;
    };
    expect(await heights({ charts: { ...charts, height: 360 } })).toBe(360);
    expect(await heights({ charts })).toBeUndefined();
  });
});

describe('the SDK\'s sentence for a panel with a problem', () => {
  it.each([
    ['a panel this build does not have', 'retired', '더 이상 지원하지 않는 화면 설정이 저장되어 있습니다: retired'],
    ['one panel whose connection cannot be read', 'clash', '더 이상 찾을 수 없는 선택이 있습니다: 고른 매장'],
    ['a third of a pair', 'three', '같은 패널은 2개까지 함께 엽니다. 이 패널은 저장된 뷰에만 있습니다.'],
    ['the stand-in of a graph that cannot be read', 'unreadable', '저장된 패널 구성을 읽을 수 없어 기본 패널로 열었습니다.'],
  ])('%s', async (_name, view, sentence) => {
    const reason = vi.fn();
    await mount(own({ panels: panelSlots({ ...RULES.declaration, unreadable: 'panel' }), reason }));
    await open(view);
    await waitFor(() => expect(reason).toHaveBeenCalled());
    expect([...new Set(reason.mock.calls.map(([, said]) => said))]).toEqual([sentence]);
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });
});

describe('`reason`', () => {
  it('gets the sentence the SDK would say', async () => {
    const reason = vi.fn((_panel: unknown, sentence: string) => <p>메뉴: {sentence}</p>);
    await mount(own({ reason }));
    await open('retired');
    expect(await screen.findByText('메뉴: 더 이상 지원하지 않는 화면 설정이 저장되어 있습니다: retired')).toBeInTheDocument();
  });

  it('draws a problem panel in the menu\'s words; without an answer the SDK\'s stay', async () => {
    const days = (panel: { instance: PanelInstance }) => ({ ...bodies.days, title: text(holdsSelection(panel.instance) ? '선택 유지 날짜' : '날짜') });
    await mount(own({ settings: true, bodies: { ...bodies, days }, reason: panel => panel.panel === 'days' ? <p>연결할 수 없는 날짜</p> : undefined }));
    await open('clash');
    expect(await screen.findByText('연결할 수 없는 날짜')).toBeInTheDocument();
    expect(screen.queryByText('날짜 본문')).toBeNull();
    expect(await menu('선택 유지 날짜')).toContain('패널 설정');
    await userEvent.keyboard('{Escape}');
    await open('retired');
    expect(await screen.findByText('더 이상 지원하지 않는 화면 설정이 저장되어 있습니다: retired')).toBeInTheDocument();
  });
});

describe('`settings: true`', () => {
  it('an added panel: its input, the publisher\'s name, and a connection that is saved', async () => {
    await mount(own({ add: true, settings: true }), `&${STORES}=south`);
    await press('패널 추가');
    await userEvent.click(await screen.findByRole('option', { name: '날짜별 주문' }));
    await choice('날짜별 주문', '패널 설정');
    await waitFor(() => expect(drawer('날짜별 주문')).not.toBeNull());
    expect(received('날짜별 주문')).toHaveTextContent('매장별 주문 · 고른 매장');
    expect(checked('날짜별 주문')).toEqual(['거르기', '따라가기']);
    await userEvent.click(within(received('날짜별 주문')).getByRole('radio', { name: '선택 유지' }));
    await waitFor(() => expect(received('날짜별 주문')).toHaveTextContent('south'));
    expect(checked('날짜별 주문')).toEqual(['거르기', '선택 유지']);
  });

  it('every fixed role, also one the model does not keep or the Registry does not know; not one that sets its own', async () => {
    const roles = { ...declaration.roles, totals: { ...declaration.roles.totals, declarationId: 'totals' }, note: { title: text('쪽지'), onOpenSettings: undefined, render: () => <p>쪽지 본문</p> } };
    await mount(own({ settings: true, roles, layout: split([1, tabs('stores')], [1, tabs('totals', 'memo', 'note', '*')]) }));
    await choice('매장별 주문', '패널 설정');
    await waitFor(() => expect(drawer('매장별 주문')).toHaveTextContent('고른 매장'));
    await choice('합계', '패널 설정');
    await waitFor(() => expect(drawer('합계')).toHaveTextContent('없음'));
    await choice('메모', '패널 설정');
    await waitFor(() => expect(drawer('메모')).toHaveTextContent('없음'));
    expect(await menu('쪽지')).not.toContain('패널 설정');
  });

  it('a chart keeps its mapping and shape; without `settings` only a chart has any', async () => {
    await mount(own({ settings: true }));
    await open('chart');
    await choice('수량 · 매장', '패널 설정');
    expect(await screen.findByRole('radiogroup', { name: '쌓기' })).toBeInTheDocument();
    cleanup();
    await mount(own());
    await open('held');
    expect(await menu('날짜별 주문')).not.toContain('패널 설정');
    await userEvent.keyboard('{Escape}');
    expect(await menu('합계')).not.toContain('패널 설정');
  });
});

describe('`settings: { subject }`', () => {
  function Subject() { return own({ settings: { subject: usePlatform().pageParam('sort') ?? '' }, explain: true }); }
  it('closes the settings when it changes, and coming back does not reopen them', async () => {
    await mount(<Subject />);
    await choice('합계', '패널 설정');
    await waitFor(() => expect(drawer('합계')).not.toBeNull());
    await go(() => platform.setPage({ region: 'south' }));
    expect(drawer('합계')).not.toBeNull();
    await go(() => platform.setPage({ sort: 'name' }));
    await waitFor(() => expect(drawer('합계')).toBeNull());
    await go(() => platform.setPage({ sort: null }));
    expect(drawer('합계')).toBeNull();
  });

  it('leaves the explanation open', async () => {
    await mount(<Subject />);
    await choice('합계', '이 패널 만든 방법');
    await screen.findByRole('region', { name: '이 패널 만든 방법' });
    await go(() => platform.setPage({ sort: 'name' }));
    expect(screen.getByRole('region', { name: '이 패널 만든 방법' })).toBeInTheDocument();
  });
});

describe('an explanation over a drill to the step whose role draws the panel', () => {
  // «지역 비중» opens by its address key in slot `regions`; the first step of the drill draws it in slot `default-regions`.
  const drilled = panelSlots({
    source: { panel: 'stores', reserved: 'held-source' }, keep: { query: 'held' },
    panels: { stores: { role: true }, days: {}, regions: { address: { item: 'sort' }, role: { depth: 1, slot: 'default-regions' } } },
  });
  const twice = { ...bodies, regions: (panel: { by: string; slot: string }) => ({ ...bodies.regions, title: text(panel.slot.startsWith('saved') ? '둘째 지역' : '지역 비중') }) };
  /** The slots that show their reverse side. */
  const turned = () => screen.queryAllByRole('region', { name: '이 패널 만든 방법' }).map(side => side.closest('[data-dock-panel]')?.getAttribute('data-dock-panel'));
  const drill = (region: string | null) => go(() => platform.setPage({ region }));

  it('stays open there and back while the panel is open', async () => {
    await mount(own({ panels: drilled, bodies: twice, explain: true }), '&sort=name');
    await choice('지역 비중', '이 패널 만든 방법');
    await waitFor(() => expect(turned()).toEqual(['regions']));
    await drill('south');
    await waitFor(() => expect(turned()).toEqual(['default-regions']));
    await drill(null);
    await waitFor(() => expect(turned()).toEqual(['regions']));
  });

  it('closes when the drill closes the panel, and drilling again does not reopen it', async () => {
    await mount(own({ panels: drilled, bodies: twice, explain: true }), '&region=south');
    await choice('지역 비중', '이 패널 만든 방법');
    await waitFor(() => expect(turned()).toEqual(['default-regions']));
    await drill(null);
    await waitFor(() => expect(screen.queryByText('지역 본문')).toBeNull());
    expect(turned()).toEqual([]);
    await drill('south');
    expect(await screen.findByText('지역 본문')).toBeInTheDocument();
    expect(turned()).toEqual([]);
  });

  it.each([['지역 비중', 'regions', 'default-regions'], ['둘째 지역', 'saved-instance-regions-2', 'saved-instance-regions-2']])('turns only «%s» of two instances of one declaration', async (title, before, after) => {
    await mount(own({ panels: drilled, bodies: twice, explain: true }));
    await open('regions');
    await choice(title, '이 패널 만든 방법');
    await waitFor(() => expect(turned()).toEqual([before]));
    await drill('south');
    await waitFor(() => expect(turned()).toEqual([after]));
  });

  it('gives a menu that owns the state the same name', async () => {
    const changed = vi.fn();
    function Menu() {
      const [value, setValue] = useState<string | null>(null);
      return own({ panels: drilled, bodies: twice, explain: { value, onChange: next => { changed(next); setValue(next); } } });
    }
    await mount(<Menu />, '&region=south&sort=name');
    await choice('지역 비중', '이 패널 만든 방법');
    await waitFor(() => expect(turned()).toEqual(['default-regions']));
    await drill(null);
    await waitFor(() => expect(turned()).toEqual(['regions']));
    expect(changed.mock.calls).toEqual([['regions']]);
  });
});
