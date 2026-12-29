// @vitest-environment jsdom
import { Component, useState, type ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, NO_FEATURES, type MenuViewPanels, type PanelDeclaration, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, useSavedViewPanels, type MenuPlatform } from '@ap/kernel';
import { PaneQueryDraftProvider, PaneScreenProvider, type PaneScreen } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { groupId } from '@ap/contracts';
import { House } from 'lucide-react';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import { conditional, DeclaredWorkspace, declaredWorkspace, PanelWorkspace, split, tabs, usePanelOptions, workspace, type DeclaredWorkspaceProps, type PanelOption, type PanelOptionValues } from '../../../index';

// A neutral third menu: orders by region and store (#4493). It declares; it holds no state and wires no callback.
const text = (ko: string, en = ko) => ({ ko, en });
const ORDER: PanelOption = {
  id: 'order', kind: 'choice', pageKey: 'barOrder', label: text('정렬', 'Order'), default: 'name',
  choices: [{ value: 'name', label: text('이름순', 'By name') }, { value: 'sum', label: text('합계순', 'By sum') }],
};
const LABELS: PanelOption = { id: 'labels', kind: 'toggle', pageKey: 'barLabels', label: text('값 표시', 'Labels'), on: text('켬', 'On'), off: text('끔', 'Off') };
const declared = (id: string, title: string): PanelDeclaration => ({
  id, title: text(title), queryInputs: { context: ['time'], page: [{ key: 'region', label: text('지역', 'Region') }] }, displayInputs: {}, outputs: [],
  grain: `${id}Grain`, endpoints: [{ id: `orders.${id}`, menuId: 'orders', permission: 'platform:view' }], pieces: ['QueryView'],
});
const PAGE_KEYS = ['region', 'date', 'barOrder', 'barLabels'];
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'orders' })],
  groups: [{ id: groupId('overview'), label: text('개요', 'Overview'), icon: House, space: testSpace().id }],
  menus: [testMenu({
    id: 'orders', path: '/orders', label: text('주문', 'Orders'), pageType: 'analysis', query: { mode: 'apply' }, context: contextCapabilities({ time: 'apply' }),
    pageKeys: PAGE_KEYS, hiddenPageKeys: ['barOrder', 'barLabels'], contextResetKeys: ['region'], drill: { levels: [{ key: 'region', label: text('지역', 'Region') }] },
    panels: [declared('storeBars', '매장별 주문'), declared('dayTrend', '날짜별 주문')],
    features: { ...NO_FEATURES, savedView: true },
    savedViewSupport: { menuId: 'orders', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: PAGE_KEYS },
  })],
});

const barsDrawn = vi.fn();
function StoreBars({ options }: { options: PanelOptionValues }) {
  barsDrawn();
  return <p>막대 {String(options.order)} {String(options.labels)}</p>;
}
const declaration = {
  key: 'orders', label: text('주문', 'Orders'), primary: 'store-bars',
  roles: {
    'store-bars': { title: text('매장별 주문'), declarationId: 'storeBars', render: (options: PanelOptionValues) => <StoreBars options={options} /> },
    'day-trend': { title: text('날짜별 주문'), declarationId: 'dayTrend', placement: 'below', render: () => <p>추세 본문</p> },
  },
  layout: split([1, tabs('store-bars')], [1, tabs('day-trend')]),
} as const;
const WORKSPACE = declaredWorkspace({ ...declaration, options: { items: [ORDER, LABELS] }, explain: true });

const FROM = '2026-11-01T00:00:00';
const TO = '2026-11-08T00:00:00';
const BASE = `/orders?v=1&scopeId=MEM&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}`;
const GRAPH: MenuViewPanels = { version: 1, instances: [{ id: 'regionShare', source: { kind: 'declared', panel: 'regionShare' }, inputs: [], outputs: [] }] };
const view = (id: string, page: [string, string][], from = FROM, panels: MenuViewPanels | null = null) => testSavedView({
  id, kind: 'menu-view', name: id, menuId: 'orders', menuSchemaVersion: 1, context: { from, to: TO }, page, chartOptions: {}, layout: null, panels,
});

let platform: MenuPlatform;
let views: SavedViews;
class Caught extends Component<{ children: ReactNode }, { message: string | null }> {
  override state = { message: null };
  static getDerivedStateFromError(error: Error) { return { message: error.message }; }
  override render() { return this.state.message === null ? this.props.children : <p role="alert">{this.state.message}</p>; }
}
function Buttons() {
  platform = usePlatform();
  views = useSavedViews();
  return <>
    <button type="button" onClick={() => { void views.select('default-order'); }}>열기 기본</button>
    <button type="button" onClick={() => { void views.select('by-sum'); }}>열기 합계순</button>
    <button type="button" onClick={() => platform.setPage({ region: 'south' })}>드릴</button>
    <button type="button" onClick={() => platform.setGlobal({ from: '2026-11-03T00:00:00' })}>조회 변경</button>
    <button type="button" onClick={() => platform.setGlobal({ scopeId: 'FAB' })}>Scope 변경</button>
  </>;
}
const scopes = ['MEM', 'FAB'].map(id => ({ id, label: text(id) })) as unknown as Session['scopes'];
async function mount(ui: ReactNode = <DeclaredWorkspace {...WORKSPACE} />, search = '', menus = registry) {
  window.history.replaceState(null, '', BASE + search);
  let session = testSession(['platform:view'], { scopes });
  const listeners = new Set<() => void>();
  const connect = () => testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  let adapter = connect();
  const store = createFakeSavedViewStore([view('default-order', []), view('by-sum', [['barOrder', 'sum']]), view('graph', [], FROM, GRAPH)]);
  const tree = (node: ReactNode) => <I18nProvider><PlatformProvider adapter={adapter} registry={menus} savedViews={store}>
    <main tabIndex={-1}><Buttons /><Caught>{node}</Caught></main></PlatformProvider></I18nProvider>;
  const mounted = render(tree(ui));
  await waitFor(() => expect(views.status).toBe('ready'));
  return {
    store,
    rerender: (node: ReactNode) => act(async () => mounted.rerender(tree(node))),
    signIn: (id: string) => act(async () => {
      session = testSession(['platform:view'], { scopes, user: { id } });
      for (const listener of [...listeners]) listener();
    }),
    /** The same user at the same revision, on a new session. */
    replaceSession: () => act(async () => {
      session = testSession(['platform:view'], { scopes });
      adapter = connect();
      mounted.rerender(tree(ui));
    }),
  };
}
const press = async (name: string) => { await userEvent.click(screen.getByRole('button', { name })); };
const option = async (name: string, role = 'menuitemradio') => {
  await press('보기');
  await userEvent.click(await screen.findByRole(role, { name }));
};
const key = (id: string) => platform.pageParam(id);
const back = async (go: () => void = () => window.history.back()) => {
  await act(async () => {
    const arrived = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
    go();
    await arrived;
  });
};

const EXPLAIN = '이 패널 만든 방법';
const actionsOf = async (panel: string) => userEvent.click(await screen.findByRole('button', { name: `${panel} 동작` }));
const explain = async (panel = '날짜별 주문') => {
  await actionsOf(panel);
  await userEvent.click(await screen.findByRole('menuitem', { name: EXPLAIN }));
};
const explanations = () => screen.queryAllByRole('region', { name: EXPLAIN });
const trend = () => screen.queryByText('추세 본문');

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); window.sessionStorage.clear(); barsDrawn.mockClear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('declared options', () => {
  it('P15, P16: a choice redraws the body in one history entry; the default clears the key', async () => {
    await mount();
    expect(await screen.findByText('막대 name false')).toBeInTheDocument();
    const entries = window.history.length;
    await option('합계순');
    expect(screen.getByText('막대 sum false')).toBeInTheDocument();
    expect(key('barOrder')).toBe('sum');
    expect(window.history.length).toBe(entries + 1);
    await option('값 표시: 끔', 'menuitemcheckbox');
    expect(screen.getByText('막대 sum true')).toBeInTheDocument();
    expect([key('barOrder'), key('barLabels')]).toEqual(['sum', '1']);
    await option('이름순');
    expect(screen.getByText('막대 name true')).toBeInTheDocument();
    expect(platform.page.map(([name]) => name)).toEqual(['barLabels']);
  });

  it('W17: opening a view applies its value, or the default when it saved none', async () => {
    await mount();
    await screen.findByText('막대 name false');
    await press('열기 합계순');
    expect(await screen.findByText('막대 sum false')).toBeInTheDocument();
    await press('열기 기본');
    expect(await screen.findByText('막대 name false')).toBeInTheDocument();
    expect(key('barOrder')).toBeNull();
  });

  it('W18, W19, W20, W23: a drill, a query, a session, a Scope and a closed panel keep the value', async () => {
    const closing = (open: boolean) => <DeclaredWorkspace {...WORKSPACE} roles={{ ...WORKSPACE.roles, 'day-trend': conditional(declaration.roles['day-trend'], open) }} />;
    const { rerender, signIn } = await mount(closing(true));
    await screen.findByText('막대 name false');
    await option('합계순');
    await press('드릴');
    expect(key('region')).toBe('south');
    expect(screen.getByText('막대 sum false')).toBeInTheDocument();
    await press('조회 변경');
    expect(screen.getByText('막대 sum false')).toBeInTheDocument();
    await rerender(closing(false));
    expect(screen.getByText('막대 sum false')).toBeInTheDocument();
    await press('Scope 변경');
    expect(platform.global.scopeId).toBe('FAB');
    expect(key('barOrder')).toBe('sum');
    await signIn('u2');
    expect(key('barOrder')).toBe('sum');
  });

  it('W21: Back and Forward return the earlier value', async () => {
    await mount();
    await screen.findByText('막대 name false');
    await option('합계순');
    await back();
    expect(await screen.findByText('막대 name false')).toBeInTheDocument();
    await back(() => window.history.forward());
    expect(await screen.findByText('막대 sum false')).toBeInTheDocument();
  });

  it('W22: a bad value replaces the workspace with a warning, draws no body, and the reset recovers', async () => {
    await mount(undefined, '&barOrder=sideways');
    expect(await screen.findByText(/정렬.*sideways/)).toBeInTheDocument();
    expect(barsDrawn).not.toHaveBeenCalled();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(key('barOrder')).toBe('sideways');
    await press('초기화');
    expect(await screen.findByText('막대 name false')).toBeInTheDocument();
    expect(key('barOrder')).toBeNull();
  });

  it('a controlled menu owns the value; the address and the workspace keep nothing', async () => {
    function Menu() {
      const [value, onChange] = useState<PanelOptionValues>({ order: 'name', labels: false });
      return <DeclaredWorkspace {...WORKSPACE} options={{ items: [ORDER, LABELS], value, onChange }} />;
    }
    await mount(<Menu />);
    await screen.findByText('막대 name false');
    await option('합계순');
    expect(screen.getByText('막대 sum false')).toBeInTheDocument();
    expect(key('barOrder')).toBeNull();
  });

  it('refuses an option whose page key the manifest does not declare', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(<DeclaredWorkspace {...WORKSPACE} options={{ items: [{ ...ORDER, pageKey: 'barSort' }] }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('barSort');
  });

  it('refuses it also when the menu owns the value', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(<DeclaredWorkspace {...WORKSPACE} options={{ items: [{ ...ORDER, pageKey: 'barSort' }], value: { order: 'name' }, onChange: () => {} }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('barSort');
  });

  it('a menu that keeps the page keys itself can set and reset before a render: the last call wins', async () => {
    function Menu() {
      const { values, setValues } = usePanelOptions([ORDER, LABELS]);
      return <>
        <button type="button" onClick={() => { setValues({ ...values, order: 'sum', labels: true }); setValues({ ...values, order: 'name', labels: true }); }}>바꾸고 되돌리기</button>
        <DeclaredWorkspace {...WORKSPACE} options={{ items: [ORDER, LABELS], value: values, onChange: setValues }} />
      </>;
    }
    await mount(<Menu />);
    await screen.findByText('막대 name false');
    await press('바꾸고 되돌리기');
    expect(screen.getByText('막대 name true')).toBeInTheDocument();
    expect(platform.page).toEqual([['barLabels', '1']]);
  });

  it('choosing the current value again writes no history entry, also when a later key follows it in the address', async () => {
    await mount(<DeclaredWorkspace {...WORKSPACE} options={{ items: [{ ...ORDER, pageKey: 'date' }, LABELS] }} />);
    await screen.findByText('막대 name false');
    await option('합계순');
    await press('드릴');
    const entries = window.history.length;
    const address = window.location.href;
    await option('합계순');
    expect(window.history.length).toBe(entries);
    expect(window.location.href).toBe(address);
  });
});

describe('declared explanations', () => {
  it('P17, P18: opens on the reverse with the declared facts, one at a time, and closing returns focus to the panel', async () => {
    await mount();
    await explain();
    const [page] = explanations();
    expect(page).toHaveTextContent('dayTrendGrain');
    expect(page).toHaveTextContent('orders.dayTrend');
    expect(page).toHaveTextContent('지역');
    expect(trend()).toBeNull();
    await explain('매장별 주문');
    expect(explanations()).toHaveLength(1);
    expect(explanations()[0]).toHaveTextContent('storeBarsGrain');
    expect(trend()).toBeInTheDocument();
    await press('앞면으로');
    expect(explanations()).toHaveLength(0);
    const bars = screen.getByText('막대 name false');
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toContainElement(bars);
    expect(document.activeElement).not.toContainElement(trend());
  });

  it('W17: opening a view closes it, also the same view with the same conditions', async () => {
    await mount();
    await screen.findByText('추세 본문');
    await press('열기 합계순');
    await screen.findByText('막대 sum false');
    await explain();
    const address = window.location.href;
    await press('열기 합계순');
    await waitFor(() => expect(explanations()).toHaveLength(0));
    expect(window.location.href).toBe(address);
    await explain();
    await press('열기 기본');
    await waitFor(() => expect(explanations()).toHaveLength(0));
  });

  it('W17: in a board pane it closes on the pick that pane received, with another address and with the same one, and on no other', async () => {
    const picks: Record<string, SavedViews> = {};
    function Picker({ id }: { id: string }) { picks[id] = useSavedViews(); return null; }
    // As on a board: the pane's Context bar holds the picker in a provider of its own on the same pane, and the two share the pane's stores.
    function Pane({ id, children }: { id: string; children?: ReactNode }) {
      const [at, setAt] = useState<PaneScreen>({ menuId: 'orders', params: {}, query: BASE.slice(BASE.indexOf('?')) });
      const pane = { paneId: id, screen: at, onChange: setAt, onLeave: () => {} };
      return <PaneQueryDraftProvider screens={{ [id]: at }}><PaneScreenProvider {...pane} countUsage={false}><Picker id={id} /></PaneScreenProvider><PaneScreenProvider {...pane}>{children}</PaneScreenProvider></PaneQueryDraftProvider>;
    }
    await mount(<><Pane id="left"><DeclaredWorkspace {...WORKSPACE} /></Pane><Pane id="right" /></>);
    await waitFor(() => expect([picks.left!.status, picks.right!.status]).toEqual(['ready', 'ready']));
    const pick = (views: SavedViews) => act(async () => { expect(await views.select('by-sum')).toMatchObject({ ok: true }); });
    await screen.findByText('막대 name false');
    await explain();
    await pick(picks.left!);
    await screen.findByText('막대 sum false');
    expect(explanations()).toHaveLength(0);
    await explain();
    await pick(picks.right!);
    await pick(views);
    expect(explanations()).toHaveLength(1);
    await pick(picks.left!);
    expect(explanations()).toHaveLength(0);
  });

  it('W18, W21: a drill, Back and Forward leave it open', async () => {
    await mount();
    await explain();
    await press('드릴');
    expect(explanations()).toHaveLength(1);
    await back();
    expect(key('region')).toBeNull();
    await back(() => window.history.forward());
    expect(key('region')).toBe('south');
    expect(explanations()).toHaveLength(1);
  });

  it.each([['W19 query', '조회 변경'], ['W20 Scope', 'Scope 변경']])('%s change closes it for good', async (_row, change) => {
    await mount();
    await explain();
    await press(change);
    await waitFor(() => expect(trend()).toBeInTheDocument());
    expect(explanations()).toHaveLength(0);
    await back();
    expect(explanations()).toHaveLength(0);
  });

  it('W20: another user closes it', async () => {
    const { signIn } = await mount();
    await explain();
    await signIn('u2');
    await waitFor(() => expect(trend()).toBeInTheDocument());
    expect(explanations()).toHaveLength(0);
  });

  it('W20: another session of the same user at the same revision closes it', async () => {
    const { replaceSession } = await mount();
    await explain();
    const { revision } = platform;
    await replaceSession();
    expect(platform.revision).toBe(revision);
    await waitFor(() => expect(trend()).toBeInTheDocument());
    expect(explanations()).toHaveLength(0);
  });

  it('W23: it closes with its panel and stays closed when the panel returns', async () => {
    const closing = (open: boolean) => <DeclaredWorkspace {...WORKSPACE} roles={{ ...WORKSPACE.roles, 'day-trend': conditional(declaration.roles['day-trend'], open) }} />;
    const { rerender } = await mount(closing(true));
    await explain();
    await rerender(closing(false));
    expect(screen.queryByRole('tab', { name: '날짜별 주문' })).toBeNull();
    await rerender(closing(true));
    await userEvent.click(await screen.findByRole('tab', { name: '날짜별 주문' }));
    expect(await screen.findByText('추세 본문')).toBeInTheDocument();
    expect(explanations()).toHaveLength(0);
  });

  it('W22: nothing about it reaches the address or the saved view, and stored panels survive a save', async () => {
    const { store } = await mount();
    await screen.findByText('추세 본문');
    await act(async () => { await views.select('graph'); });
    expect(views.state.modified).toBe(false);
    await explain();
    expect(platform.page).toEqual([]);
    expect(views.state.modified).toBe(false);
    const update = vi.spyOn(store, 'update');
    await act(async () => { await views.saveToSelected(); });
    expect(update.mock.calls[0]![1]).not.toHaveProperty('panels');
  });

  it('beside a menu that saves its own panels, that menu still receives the Open and is the one saved', async () => {
    const opened = vi.fn();
    function Menu() {
      useSavedViewPanels({ value: GRAPH, onOpen: opened });
      return <DeclaredWorkspace {...WORKSPACE} />;
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mount(<Menu />);
    await explain();
    await act(async () => { await views.select('graph'); });
    expect(opened).toHaveBeenCalledWith(GRAPH, 'graph');
    await waitFor(() => expect(explanations()).toHaveLength(0));
    expect(warn.mock.calls.flat().join(' ')).not.toContain('one registration');
    await act(async () => { expect(await views.saveAs({ name: 'copy', kind: 'menu-view' })).toMatchObject({ ok: true, value: { view: { panels: GRAPH } } }); });
  });

  it.each([
    ['ko', '이 패널 만든 방법', '날짜별 주문 동작', '지역 · 지역 · 매장 이름 · 담당자 · 고른 매장 · 직접 붙인 이름 · 승인 상태'],
    ['en', 'How this panel is built', 'Orders by day actions', 'Region · Region · Store name · Clerk · Picked store · Own name · Approval status'],
  ])('names an input by the label the menu declared for its key, the panel\'s own label first (%s)', async (lang, item, actions, names) => {
    localStorage.setItem('platform:lang', lang);
    const pageKeys = ['region', 'regionBasis', 'store', 'clerk', 'picked', 'memo', 'bare'];
    // The required label is the weakest source: every key declares one, and only `bare` has no other.
    const required = { page: pageKeys.map(key => ({ key, label: key === 'bare' ? text('승인 상태', 'Approval status') : text('필수 조건', 'Required') })) };
    const trendPanel = { ...declared('dayTrend', ''), title: text('날짜별 주문', 'Orders by day') };
    const labelled = createRegistry({
      spaces: [testSpace({ homeMenuId: 'orders' })],
      groups: [{ id: groupId('overview'), label: text('개요', 'Overview'), icon: House, space: testSpace().id }],
      endpoints: [{ id: 'orders.people', menuId: 'orders' }],
      menus: [testMenu({
        id: 'orders', path: '/orders', label: text('주문', 'Orders'), pageType: 'analysis', query: { mode: 'apply', required }, context: contextCapabilities({ time: 'apply' }),
        pageKeys, repeatedPageKeys: ['store', 'clerk', 'picked'], contextResetKeys: ['region', 'regionBasis', 'picked'],
        drill: { levels: [{ key: 'region', label: text('지역', 'Region'), basisKey: 'regionBasis', bases: [{ id: 'day', label: 'Day' }] }] },
        pageConditions: { categories: [
          { id: 'people', label: text('사람과 매장', 'People and stores'), kind: { type: 'groupedChecks', source: 'orders.people', lists: [
            { id: 'stores', key: 'store', label: text('매장 이름', 'Store name') }, { id: 'clerks', key: 'clerk', label: text('담당자', 'Clerk') },
          ] } },
          { id: 'memo', label: text('메모', 'Memo'), kind: { type: 'search', key: 'memo' } },
        ] },
        panels: [
          { ...declared('storeBars', '매장별 주문'), queryInputs: {}, outputs: [{ key: 'picked', action: 'select', selection: { dimension: 'store', shape: 'set', label: text('고른 매장', 'Picked store') } }] },
          { ...trendPanel, queryInputs: { page: [{ key: 'region' }, { key: 'regionBasis' }, { key: 'store' }, { key: 'clerk' }, { key: 'picked', selection: 'filter' }, { key: 'memo', label: text('직접 붙인 이름', 'Own name') }, { key: 'bare' }] } },
        ],
        features: { ...NO_FEATURES, savedView: true },
        savedViewSupport: { menuId: 'orders', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys },
      })],
    });
    const roles = { ...declaration.roles, 'day-trend': { ...declaration.roles['day-trend'], title: trendPanel.title } };
    await mount(<DeclaredWorkspace {...declaredWorkspace({ ...declaration, roles, explain: true })} />, '', labelled);
    await userEvent.click(await screen.findByRole('button', { name: actions }));
    await userEvent.click(await screen.findByRole('menuitem', { name: item }));
    expect(screen.getByRole('region', { name: item })).toHaveTextContent(names);
  });

  it('a menu may replace the drawing without taking the state', async () => {
    await mount(<DeclaredWorkspace {...WORKSPACE} explain={{ back: (panel, close) => <button type="button" onClick={close}>{panel} 뒷면</button> }} />);
    await explain();
    await press('dayTrend 뒷면');
    expect(trend()).toBeInTheDocument();
  });

  it('a controlled menu owns the open slot, and the workspace asks it to close', async () => {
    const asked = vi.fn();
    function Menu() {
      const [value, set] = useState<string | null>(null);
      return <DeclaredWorkspace {...WORKSPACE} explain={{ value, onChange: next => { asked(next); set(next); } }} />;
    }
    await mount(<Menu />);
    await explain();
    expect(explanations()).toHaveLength(1);
    await press('조회 변경');
    await waitFor(() => expect(explanations()).toHaveLength(0));
    expect(asked.mock.calls).toEqual([['day-trend'], [null]]);
  });
});

describe('one owner per ability', () => {
  const items = [ORDER, LABELS];
  const value = { order: 'name', labels: false };
  const onChange = () => {};
  // @ts-expect-error -- `value` needs `onChange`
  const optionsValue: Partial<Pick<DeclaredWorkspaceProps, 'options' | 'explain'>> = { options: { items, value } };
  // @ts-expect-error -- `onChange` needs `value`
  const optionsChange: Partial<Pick<DeclaredWorkspaceProps, 'options' | 'explain'>> = { options: { items, onChange } };
  // @ts-expect-error -- `value` needs `onChange`
  const explainValue: Partial<Pick<DeclaredWorkspaceProps, 'options' | 'explain'>> = { explain: { value: null } };
  // @ts-expect-error -- `onChange` needs `value`
  const explainChange: Partial<Pick<DeclaredWorkspaceProps, 'options' | 'explain'>> = { explain: { onChange } };
  it.each([
    ['options', optionsValue], ['options', optionsChange], ['explain', explainValue], ['explain', explainChange],
  ] as const)('half a pair for %s throws at first render', async (name, half) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(<DeclaredWorkspace {...WORKSPACE} {...half} />);
    expect(screen.getByRole('alert')).toHaveTextContent(`"${name}"`);
  });

  it.each<[string, Partial<Pick<DeclaredWorkspaceProps, 'options' | 'explain'>>]>([
    ['options', { options: { items, value, onChange } }],
    ['explain', { explain: { value: null, onChange } }],
  ])('switching the owner of %s while mounted throws, in both directions', async (name, controlled) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = await mount();
    await screen.findByText('추세 본문');
    await first.rerender(<DeclaredWorkspace {...WORKSPACE} {...controlled} />);
    expect(screen.getByRole('alert')).toHaveTextContent(`"${name}"`);
    cleanup();
    const second = await mount(<DeclaredWorkspace {...WORKSPACE} {...controlled} />);
    await screen.findByText('추세 본문');
    await second.rerender(<DeclaredWorkspace {...WORKSPACE} />);
    expect(screen.getByRole('alert')).toHaveTextContent(`"${name}"`);
  });
});

it('conditional() infers its render from where it is declared', () => {
  const layout = tabs('main', 'bars');
  const main = { title: text('본문'), render: () => 'front' };
  const reading = declaredWorkspace({ key: 'orders', label: text('주문'), primary: 'main', layout, roles: {
    main, bars: conditional({ title: text('막대'), render: options => String(options.order) }),
  } });
  expect(reading.roles.bars?.render({ order: 'sum' })).toBe('sum');
  const plain = workspace({ key: 'orders', label: text('주문'), primary: 'main', layout, roles: {
    main, bars: conditional({ title: text('막대'), render: () => 'bars' }),
  } });
  expect(plain.panels.find(({ id }) => id === 'bars')?.render()).toBe('bars');
});

it('declaredWorkspace() refuses `recipe`', () => {
  const withRecipe = { ...declaration, recipe: () => undefined };
  // @ts-expect-error -- `explain` replaces `recipe`
  declaredWorkspace(withRecipe);
  // @ts-expect-error -- `explain` replaces `recipe`
  declaredWorkspace({ ...declaration, recipe: () => undefined });
});

it('a menu that declares neither looks as it does with plain workspace()', async () => {
  const look = async () => {
    await screen.findByText('추세 본문');
    const row = within(document.querySelector<HTMLElement>('[data-panel-workspace]')!).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent);
    await actionsOf('날짜별 주문');
    const items = (await screen.findAllByRole('menuitem')).map(item => item.textContent);
    cleanup();
    return { row, items };
  };
  const { 'store-bars': bars, 'day-trend': day } = declaration.roles;
  await mount(<PanelWorkspace {...workspace({ ...declaration, roles: { 'store-bars': { ...bars, render: () => <p>막대</p> }, 'day-trend': day } })} />);
  const plain = await look();
  await mount(<DeclaredWorkspace {...declaredWorkspace(declaration)} />);
  const untouched = await look();
  expect(untouched).toEqual(plain);
  expect(untouched.items).not.toContain(EXPLAIN);
});
