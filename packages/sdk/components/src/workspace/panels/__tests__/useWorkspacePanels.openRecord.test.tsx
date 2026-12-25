// @vitest-environment jsdom
// A saved view saved over from a live tab whose panels are real ones (#4523): what the next save of that tab goes over, and what the store then holds.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, spaceId, type MenuViewPanels, type PanelInstance } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useMainTab } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useLeaveRequest, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { panelSlots } from '../model';
import { useWorkspacePanels, type WorkspacePanels } from '../useWorkspacePanels';

type Store = ReturnType<typeof createFakeSavedViewStore>;
/** A drill keeps what a view or the person holds, and a query change what is pinned. */
const RULES = panelSlots({
  source: { panel: 'bars', reserved: 'held-source' },
  keep: { query: 'pinned', depth: 'held' }, pins: 'pins', layoutPerView: true,
  panels: { bars: {}, detail: {} },
});
const permission = menuPermission('analytics:view');
const endpoint = defineEndpoint<Record<string, never>, string>({
  id: 'demo.main', menuId: 'demo', permission, requiresScope: true, paramKeys: {}, kinds: [], mergeTimeDomain: false, context: { time: 'apply' },
});
const pageKeys = ['q', 'pins'];
const group = groupId('demo');
const registry = createRegistry({
  permissions: [permission], spaces: [testSpace({ homeMenuId: 'demo' })],
  groups: [{ id: group, label: { ko: '데모', en: 'Demo' }, icon: (() => null) as never, space: spaceId('mars') }],
  menus: [testMenu({
    id: 'demo', path: '/demo', group, permission, requiresScope: true, context: contextCapabilities(endpoint.context), query: { mode: 'apply', autoApplyDefault: true },
    features: { ...NO_FEATURES, savedView: true }, pageKeys, repeatedPageKeys: ['pins'], savedViewSupport: { menuId: 'demo', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys },
  }), testMenu({ id: 'other', path: '/other', group, permission, primary: false })],
});
const RANGE = { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
const HOME = '/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00&q=1', OTHER = '/mars/other?v=1';

const chart = (id: string, field = 'quantity'): PanelInstance =>
  ({ id, source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field }] } }, inputs: [], outputs: [] });
const HELD: MenuViewPanels = { version: 1, instances: [chart('held')] };
const viewOf = (panels: MenuViewPanels | null, id = 'view') => testSavedView({
  id, name: id, kind: 'menu-view', menuId: 'demo', menuSchemaVersion: 1, context: RANGE, page: [['q', '1']], chartOptions: {}, layout: null, panels,
});

let root: Root;
let views: SavedViews;
let platform: ReturnType<typeof useHostPlatform>;
let tabs: ReturnType<typeof useMainTab>;
let leave: ReturnType<typeof useLeaveRequest>;
let panels: WorkspacePanels<undefined> | null;
let renew: () => Promise<void>;
let drill: (depth: number) => Promise<void>;

function Panels({ depth }: { depth: number }) { panels = useWorkspacePanels(RULES, { depth }); return null; }
/** The selector stands above the outlet; a tab or a menu of its own is another screen in it. */
function Frame({ depth, drawsPanels }: { depth: number; drawsPanels: boolean }) {
  platform = useHostPlatform();
  views = useSavedViews();
  tabs = useMainTab();
  leave = useLeaveRequest();
  return platform.route?.menu.id === 'demo' && drawsPanels ? <Panels key={tabs.screenKey} depth={depth} /> : null;
}

const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(done => setTimeout(done, 0)); });
const step = async (go: () => unknown) => { await act(async () => { await go(); }); await settle(); };
async function mount(rows: Parameters<typeof createFakeSavedViewStore>[0], drawsPanels = true) {
  window.history.replaceState(null, '', HOME);
  const session = testSession(['analytics:view']), listeners = new Set<() => void>(), store = createFakeSavedViewStore(rows);
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  renew = () => step(() => { listeners.forEach(listener => listener()); });
  drill = depth => step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={depth} drawsPanels={drawsPanels} /></PlatformProvider></I18nProvider>));
  await drill(2);
  await step(() => { tabs.setSeveral(true); });
  await open('view');
  return store;
}
const open = (id: string) => step(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
const make = (instance: PanelInstance, pin = false) => step(() => { panels!.addChart(instance, { pin }); });
const edit = (q: string) => step(() => { platform.setPage({ q }); });
const overwrite = async () => { let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>; await step(async () => { result = await views.saveToSelected(); }); return result.ok ? 'saved' : result.reason; };
const storedIds = (store: Store, id = 'view') => { const row = store.rows.get(id); return row?.kind === 'menu-view' ? row.panels?.instances.map(instance => instance.id) ?? [] : null; };
const storedQ = (store: Store) => { const row = store.rows.get('view'); return row?.kind === 'menu-view' ? new URLSearchParams(row.page as [string, string][]).get('q') : null; };
const shownIds = () => panels!.open.map(({ slot }) => slot.replace('saved-instance-', ''));

/** Starts an overwrite. It lands when the answer is given; with `atOnce` the store has it already and only the answer waits. */
async function slowSave(store: Store, atOnce = false) {
  const { update } = store;
  let release = () => {};
  const waits = new Promise<void>(done => { release = done; });
  store.update = async (...args) => {
    store.update = update;
    if (!atOnce) { await waits; return update.apply(store, args); }
    const result = await update.apply(store, args);
    await waits;
    return result;
  };
  await step(() => { void views.saveToSelected(); });
  return () => step(() => { release(); });
}
/** The person goes on, also where they are asked about a chart no view holds. */
const go = async (move: () => unknown) => { await step(move); if (leave) await step(() => leave!.confirm()); };
let left = '';
const hide = async () => {
  left = window.location.pathname + window.location.search;
  await go(() => { tabs.activate('b', OTHER); });
  expect(tabs.tab).toBe('b');
};
const show = async () => { await go(() => { tabs.activate('a', left); }); expect(tabs.tab).toBe('a'); };
/** The tabs the shell has open, and the ones it can open again. */
const hold = (open: string[], closed: string[]) => step(() => { (tabs as Partial<typeof tabs>).holdTabs?.(open, closed); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${testSession(['analytics:view']).user.id}`, 'a');
  root = createRoot(document.createElement('div'));
  panels = null;
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('a slow overwrite that lands after something else happened', () => {
  type Kind = 'none' | 'unchanged' | 'made' | 'made and pinned';
  const ALL: readonly Kind[] = ['none', 'unchanged', 'made'];
  const reset = () => go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
  const nothing = () => {};
  const WAYS = {
    'nothing': [nothing, nothing],
    'the tab hidden': [hide, show],
    'the tab hidden and shown': [async () => { await hide(); await show(); }, nothing],
    'the tab hidden, shown and hidden': [async () => { await hide(); await show(); await hide(); }, show],
    'the same view opened again': [() => open('view'), nothing],
    'another view opened': [() => open('second'), nothing],
    'the selection cleared': [() => step(() => { views.clearSelection(); }), nothing],
    'a condition set opened': [() => open('set'), nothing],
    'another Scope': [() => go(() => { platform.setGlobal({ scopeId: 'MEM2' }); }), nothing],
    'the same Scope checked again': [() => step(() => { platform.retryScope(); }), nothing],
    'the session renewed': [() => renew(), nothing],
    'another menu in the same tab, and back': [async () => { await go(() => { platform.navigate(OTHER); }); expect(platform.route?.menu.id).toBe('other'); await go(() => { window.history.back(); }); }, nothing],
    'the tab closed and opened again': [async () => { await hide(); await step(() => { tabs.forget('a'); }); await hold(['b'], ['a']); await show(); }, nothing],
    'the tab gone from the closed ones, and its address opened in it': [async () => { await hold(['a', 'b'], []); await hide(); await hold(['b'], []); await show(); }, nothing],
    'a change of the query': [reset, nothing],
    'a drill': [() => drill(3), nothing],
  } as const satisfies Record<string, readonly [() => unknown, () => unknown]>;
  type Way = keyof typeof WAYS;
  const row = (way: Way, kinds: readonly Kind[], next: string, reason: string, unsaved: 'costly' | null = null) => kinds.map(kind => [way, kind, next, reason, unsaved] as const);

  it.each([
    ...row('nothing', ALL, 'saved', 'the record is the one that sent it'),
    ...row('the tab hidden', ALL, 'saved', 'the record of a hidden tab lives on'),
    ...row('the tab hidden and shown', ['none', 'unchanged'], 'saved', 'the same panels came back'),
    ...row('the tab hidden and shown', ['made'], 'conflict', 'the made chart was lost on leaving'),
    ...row('the tab hidden, shown and hidden', ALL, 'saved', 'the last return takes the stored copy whole'),
    ...row('the same view opened again', ALL, 'conflict', 'an open is a new record at the version that was read'),
    ...row('another view opened', ALL, 'saved', 'it goes over the other view'),
    ...row('the selection cleared', ALL, 'unavailable', 'nothing is open'),
    ...row('a condition set opened', ALL, 'saved', 'it goes over the set'),
    ...row('another Scope', ALL, 'conflict', 'another Scope ends the record'),
    ...row('the same Scope checked again', ALL, 'saved', 'a check ends nothing'),
    ...row('the session renewed', ALL, 'conflict', 'a renewal ends the record'),
    ...row('another menu in the same tab, and back', ALL, 'conflict', 'another menu in its place ends the record'),
    ...row('the tab closed and opened again', ['none', 'unchanged'], 'saved', 'a closed tab keeps its record while it can be opened again'),
    ...row('the tab closed and opened again', ['made'], 'conflict', 'the made chart was lost on closing'),
    ...row('the tab gone from the closed ones, and its address opened in it', ALL, 'conflict', 'its record went with it'),
    ...row('a change of the query', ['none', 'unchanged', 'made and pinned'], 'saved', 'it closed no made chart that no view holds'),
    ...row('a change of the query', ['made'], 'conflict', 'it closed the made chart'),
    ...row('a drill', ['none', 'unchanged', 'made and pinned'], 'saved', 'it closed no made chart that no view holds'),
    ...row('a drill', ['made'], 'conflict', 'it closed the made chart'),
  ])('%s, with panels «%s»: the next save is «%s», since %s', async (way, kind, next, _reason, unsaved) => {
    const graph = kind === 'none' ? null : HELD, made = kind.startsWith('made');
    const store = await mount([viewOf(graph), viewOf(graph, 'second'), testSavedView({ id: 'set', kind: 'condition-set', context: RANGE })], kind !== 'none');
    if (made) await make(chart('new'), kind === 'made and pinned');
    const [between, after] = WAYS[way];
    const land = await slowSave(store);
    await between();
    await land();
    await after();
    const saved = kind === 'none' ? [] : made ? ['held', 'new'] : ['held'];
    expect([storedIds(store), views.unsavedPanels]).toEqual([saved, unsaved]);
    await edit('2');
    expect(await overwrite()).toBe(next);
    // A refused save changes nothing, and one that goes through brings what the screen shows.
    const own = next === 'saved' && way !== 'another view opened' && way !== 'a condition set opened';
    expect([storedIds(store), storedQ(store)]).toEqual([saved, own ? '2' : '1']);
  });

  it.each(['the selection cleared', 'a condition set opened'] as const)('%s: the made chart is still bound to its view, so a drill keeps it', async way => {
    const store = await mount([viewOf(HELD), testSavedView({ id: 'set', kind: 'condition-set', context: RANGE })]);
    await make(chart('new'));
    const land = await slowSave(store);
    await WAYS[way][0]();
    expect(views.unsavedPanels).toBe('costly');
    await land();
    expect(views.unsavedPanels).toBeNull();
    await drill(3);
    expect(shownIds()).toEqual(['held', 'new']);
  });

  it('a change of the query that closes a panel of the view keeps the arrangement, so the next save goes over the own one', async () => {
    const store = await mount([viewOf({ version: 1, instances: [chart('held'), { id: 'detail', source: { kind: 'declared', panel: 'detail' }, inputs: [], outputs: [] }] })]);
    expect(shownIds()).toHaveLength(2);
    const land = await slowSave(store);
    await reset();
    expect(shownIds()).toEqual(['held']);
    await land();
    expect([await overwrite(), storedIds(store)]).toEqual(['saved', ['held']]);
  });

  it.each([
    ['pinned, so only the list panel closes', true, ['held', 'new'], 'saved', ['held', 'new']],
    ['not pinned, so it closes too', false, ['held'], 'conflict', ['held', 'detail', 'new']],
  ] as const)('a change of the query while a made chart is being saved, %s', async (_name, pin, shown, next, stored) => {
    const store = await mount([viewOf({ version: 1, instances: [chart('held'), { id: 'detail', source: { kind: 'declared', panel: 'detail' }, inputs: [], outputs: [] }] })]);
    await make(chart('new'), pin);
    const { version } = store.rows.get('view')!;
    const land = await slowSave(store);
    await reset();
    expect(shownIds()).toEqual(shown);
    await land();
    expect([shownIds(), views.unsavedPanels, store.rows.get('view')!.version, storedIds(store)]).toEqual([shown, null, version + 1, ['held', 'detail', 'new']]);
    expect([await overwrite(), storedIds(store)]).toEqual([next, stored]);
  });

  it('a change of the query keeps the arrangement when no made chart closes, so the next save goes over the own one', async () => {
    const store = await mount([viewOf(HELD)]);
    await edit('2');
    const land = await slowSave(store);
    await reset();
    await land();
    expect([await overwrite(), storedQ(store)]).toEqual(['saved', '2']);
  });
});

describe('panels that come back with their tab while a save is on its way', () => {
  it('a chart an earlier save holds comes back from the view, and the reply finds the same panels: nothing is unsaved and the next save goes through', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'));
    expect(await overwrite()).toBe('saved');
    await edit('2');
    const land = await slowSave(store);
    await hide();
    await show();
    await land();
    expect([shownIds(), views.unsavedPanels, views.state.modified]).toEqual([['held', 'new'], null, false]);
    await edit('3');
    expect([await overwrite(), storedIds(store), storedQ(store)]).toEqual(['saved', ['held', 'new'], '3']);
  });

  it.each(['without an edit', 'with a condition edited after the save started'])('the list holds the save already when the tab returns, and the reply lands after it, %s: the next save goes through', async how => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'));
    const answer = await slowSave(store, true);
    if (how !== 'without an edit') await edit('2');
    await hide();
    await show();
    expect(shownIds()).toEqual(['held', 'new']);
    await answer();
    expect(views.unsavedPanels).toBeNull();
    await edit('3');
    expect([await overwrite(), storedIds(store), storedQ(store)]).toEqual(['saved', ['held', 'new'], '3']);
  });

  it('a chart made after the save started is lost on leaving: the next save is a conflict while an edited condition is from before', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'));
    const answer = await slowSave(store, true);
    await make(chart('later'));
    await edit('2');
    await hide();
    await show();
    await answer();
    expect([await overwrite(), storedIds(store), storedQ(store)]).toEqual(['conflict', ['held', 'new'], '1']);
  });
});

describe('two overwrites of one view', () => {
  it('a second save pressed while the first is on its way keeps the chart made in between', async () => {
    const store = await mount([viewOf(HELD)]);
    const land = await slowSave(store);
    await make(chart('new'));
    let second!: Promise<Awaited<ReturnType<SavedViews['saveToSelected']>>>;
    await step(() => { second = views.saveToSelected(); });
    await land();
    await step(async () => { expect(await second).toMatchObject({ ok: true }); });
    expect([storedIds(store), store.rows.get('view')!.version, views.unsavedPanels]).toEqual([['held', 'new'], 3, null]);
  });
});

describe('the layout of an opened view', () => {
  it('a save that lands after the query was changed does not give the screen back the layout it left', async () => {
    const store = await mount([viewOf(HELD)]);
    const land = await slowSave(store);
    await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
    const { scope } = panels!.workspace;
    await land();
    expect(panels!.workspace.scope).toBe(scope);
  });
});
