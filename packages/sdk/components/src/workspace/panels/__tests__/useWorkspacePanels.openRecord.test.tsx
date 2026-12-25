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
/** The page that draws the panels is still on its way. */
let pageAway = false;

function Panels({ depth }: { depth: number }) { panels = useWorkspacePanels(RULES, { depth }); return null; }
/** The selector stands above the outlet; a tab or a menu of its own is another screen in it. */
function Frame({ depth, drawsPanels }: { depth: number; drawsPanels: boolean }) {
  platform = useHostPlatform();
  views = useSavedViews();
  tabs = useMainTab();
  leave = useLeaveRequest();
  return platform.route?.menu.id === 'demo' && drawsPanels && !pageAway ? <Panels key={tabs.screenKey} depth={depth} /> : null;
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
  pageAway = false;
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

/** Starts a «save as new». It lands when the answer is given; with `atOnce` the store has it already and only the answer waits. */
async function slowSaveAs(store: Store, atOnce = false) {
  const { save } = store;
  let release = () => {};
  const waits = new Promise<void>(done => { release = done; });
  const made: { id?: string; result?: Awaited<ReturnType<SavedViews['saveAs']>> } = {};
  store.save = async (...args) => {
    store.save = save;
    if (!atOnce) await waits;
    const result = await save.apply(store, args);
    if (result.ok) made.id = result.value.view.id;
    if (atOnce) await waits;
    return result;
  };
  await step(() => { void views.saveAs({ name: 'made', kind: 'menu-view' }).then(result => { made.result = result; }); });
  return { made, land: () => step(() => { release(); }) };
}
const remove = (store: Store, id: string) => step(async () => { expect(await views.remove(id, { expectedVersion: store.rows.get(id)!.version })).toMatchObject({ ok: true }); });
const selectedId = () => views.selected?.view.id ?? null;

describe('a «save as new» that lands too late to be opened', () => {
  async function late(made: boolean) {
    const store = await mount([viewOf(HELD)]);
    if (made) await make(chart('new'));
    const saving = await slowSaveAs(store);
    await edit('2');
    await saving.land();
    expect([selectedId(), views.unsavedPanels, storedIds(store, saving.made.id)]).toEqual(['view', null, made ? ['held', 'new'] : ['held']]);
    return { store, copy: saving.made.id! };
  }

  it.each([['a chart only the new view held is unsaved again', true, 'costly'], ['a chart the open view stores too stays saved', false, null]] as const)('is deleted: %s', async (_name, made, unsaved) => {
    const { store, copy } = await late(made);
    await remove(store, copy);
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual(['view', unsaved, made ? ['held', 'new'] : ['held']]);
    // What the open view goes over was never the new view's business.
    expect([await overwrite(), views.unsavedPanels, storedIds(store), store.rows.get('view')!.version]).toEqual(['saved', null, made ? ['held', 'new'] : ['held'], 2]);
  });

  it('holds the panels when the view that is open is deleted, until it is deleted too', async () => {
    const { store, copy } = await late(true);
    await remove(store, 'view');
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual([null, null, ['held', 'new']]);
    await remove(store, copy);
    expect([views.unsavedPanels, shownIds()]).toEqual(['costly', ['held', 'new']]);
  });

  it('is gone from a list read later: the chart is unsaved again', async () => {
    const { store, copy } = await late(true);
    store.rows.delete(copy);
    await step(() => { views.refresh(); });
    expect([selectedId(), views.unsavedPanels]).toEqual(['view', 'costly']);
  });

  it('leaves the version of the open view: another window that saved it since is a conflict', async () => {
    const { store } = await late(true);
    await store.update('view', { page: [['q', '7']] }, { expectedVersion: 1 });
    expect([await overwrite(), storedQ(store)]).toEqual(['conflict', '7']);
  });

  it('does not give the screen back the layout it left, nor does its deletion', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'), true);
    const saving = await slowSaveAs(store);
    await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
    const { scope } = panels!.workspace;
    await saving.land();
    expect([panels!.workspace.scope, views.unsavedPanels]).toEqual([scope, null]);
    await remove(store, saving.made.id!);
    expect([panels!.workspace.scope, views.unsavedPanels]).toEqual([scope, 'costly']);
  });

  it('and had no panels to save leaves the selected view and its layout as they are', async () => {
    const store = await mount([viewOf(null)]);
    const saving = await slowSaveAs(store);
    await edit('2');
    const { scope } = panels!.workspace;
    await saving.land();
    expect([saving.made.result?.ok, selectedId(), panels!.workspace.scope]).toEqual([true, 'view', scope]);
  });

  it('gives the panels back to the open view when that is saved, also when it is no longer selected by then', async () => {
    const { store } = await late(true);
    await make(chart('newer'));
    const land = await slowSave(store);
    await step(() => { views.clearSelection(); });
    await land();
    expect([selectedId(), views.unsavedPanels, storedIds(store)]).toEqual([null, null, ['held', 'new', 'newer']]);
    await remove(store, 'view');
    expect(views.unsavedPanels).toBe('costly');
  });

  it('is deleted: what the open view stores is not lost by a change of the rest', async () => {
    const { store, copy } = await late(true);
    expect(await overwrite()).toBe('saved');
    const saving = await slowSaveAs(store);
    await edit('3');
    await saving.land();
    await remove(store, copy);
    await remove(store, saving.made.id!);
    await step(() => { panels!.close(panels!.open.find(({ instance }) => instance?.id === 'new')!.slot); });
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual(['view', null, ['held']]);
  });

  it('leaves the layout the screen left alone when the open view is saved after it', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'), true);
    const saving = await slowSaveAs(store);
    await edit('2');
    await saving.land();
    const land = await slowSave(store);
    await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
    const { scope } = panels!.workspace;
    await land();
    expect([scope, panels!.workspace.scope, store.rows.get('view')!.version]).toEqual(['["MEM",null]', scope, 2]);
  });
});

describe('a «save as new» whose view is known to be deleted, or newer, when it answers', () => {
  it.each(['deleted', 'renamed'])('%s: it is not opened and holds no panels, and the answer is given as it is', async how => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'));
    const { made, land } = await slowSaveAs(store, true);
    await step(() => { views.refresh(); });
    if (how === 'deleted') await remove(store, made.id!);
    else await step(async () => { expect(await views.update(made.id!, { name: 'renamed' }, { expectedVersion: 1 })).toMatchObject({ ok: true }); });
    await land();
    expect(made.result).toMatchObject({ ok: true, value: { view: { id: made.id, version: 1 } } });
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual(['view', 'costly', ['held', 'new']]);
    expect([await overwrite(), storedIds(store)]).toEqual(['saved', ['held', 'new']]);
  });
});

describe('what the host changes while a save is on its way', () => {
  it.each(['an overwrite', 'a «save as new»'])('%s of a store that was replaced binds no panels to its view', async what => {
    const [first, other] = [createFakeSavedViewStore([viewOf(HELD)]), createFakeSavedViewStore([viewOf(HELD)])];
    const session = testSession(['analytics:view']), adapter = testAdapter({ session: () => session });
    const draw = (store: Store) => step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={2} drawsPanels /></PlatformProvider></I18nProvider>));
    window.history.replaceState(null, '', HOME);
    await draw(first);
    await open('view');
    await make(chart('new'));
    const land = what === 'an overwrite' ? await slowSave(first) : (await slowSaveAs(first)).land;
    await draw(other);
    await land();
    expect([shownIds(), views.unsavedPanels, storedIds(other)]).toEqual([['held', 'new'], 'costly', ['held']]);
  });

  it('a «save as new» from a view the screen cannot take binds no panels once the store was replaced', async () => {
    const stale = { ...viewOf(HELD), menuSchemaVersion: 2 }, [first, other] = [createFakeSavedViewStore([viewOf(HELD)]), createFakeSavedViewStore([stale, viewOf(null, 'v2')])];
    const listeners = new Set<() => void>(), session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    const draw = (store: Store) => step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={2} drawsPanels /></PlatformProvider></I18nProvider>));
    window.history.replaceState(null, '', HOME);
    await draw(first);
    await open('view');
    first.rows.set('view', stale);
    await step(() => { listeners.forEach(listener => listener()); });
    await make(chart('new'));
    expect([selectedId(), views.unsavedPanels]).toEqual(['view', 'costly']);
    const { made, land } = await slowSaveAs(first);
    await draw(other);
    await land();
    // The other store has a view of that very id, which holds nothing of this.
    expect([made.id, shownIds(), views.unsavedPanels]).toEqual(['v2', ['new'], 'costly']);
  });

  it.each([['the board', '/board', 'conflict'], ['a share link that is not read yet', '/share/abc', 'saved']])('a tab that leaves the list while %s is shown', async (_name, address, next) => {
    const store = await mount([viewOf(null)], false);
    await hold(['a', 'b'], []);
    await edit('2');
    const land = await slowSave(store);
    await edit('3');
    left = window.location.pathname + window.location.search;
    await go(() => { platform.navigate(address); });
    expect([window.location.pathname, platform.route]).toEqual([address, null]);
    await hold(['b'], []);
    await land();
    await go(() => { tabs.activate('b', OTHER); });
    await show();
    expect([await overwrite(), storedQ(store)]).toEqual([next, next === 'saved' ? '3' : '2']);
  });
});

/** Another window of the person, or a colleague, saves over the view. */
const theirs = (store: Store, instances: readonly PanelInstance[], id = 'view') => store.update(id, { panels: { version: 1, instances: [...instances] } }, { expectedVersion: store.rows.get(id)!.version });
const reread = () => step(() => { views.refresh(); });
const NEW = chart('new'), CHANGED = chart('new', 'cost');
/** The view is open and the person's chart is saved into it. */
async function savedChart() {
  const store = await mount([viewOf(HELD), testSavedView({ id: 'set', kind: 'condition-set', context: RANGE })]);
  await make(NEW);
  expect([await overwrite(), views.unsavedPanels, storedIds(store)]).toEqual(['saved', null, ['held', 'new']]);
  return store;
}
/** A chart made here that only a «save as new» which landed too late stores. */
async function savedBeside() {
  const store = await mount([viewOf(HELD)]);
  await make(NEW);
  const saving = await slowSaveAs(store);
  await edit('2');
  await saving.land();
  expect([selectedId(), views.unsavedPanels]).toEqual(['view', null]);
  return { store, copy: saving.made.id! };
}

describe('what counts as saved is what the views are known to store now (#4523)', () => {
  it('P4: a colleague took the chart out of the open view and the new view is deleted: it is stored nowhere', async () => {
    const { store, copy } = await savedBeside();
    expect(await overwrite()).toBe('saved');
    await theirs(store, HELD.instances);
    await reread();
    expect(views.unsavedPanels).toBeNull();
    await remove(store, copy);
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual(['view', 'costly', ['held', 'new']]);
    expect([await overwrite(), storedIds(store)]).toEqual(['conflict', ['held']]);
  });

  it('P5: a colleague changed the chart in the open view: the person\'s version is stored nowhere', async () => {
    const store = await savedChart();
    await theirs(store, [...HELD.instances, CHANGED]);
    await reread();
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual(['view', 'costly', ['held', 'new']]);
    expect(await overwrite()).toBe('conflict');
  });

  it.each([['changes', [chart('held', 'cost')]], ['removes', []]] as const)('P6: a colleague %s a panel the person never touched: no mark', async (_name, instances) => {
    const store = await mount([viewOf(HELD)]);
    await theirs(store, instances);
    await reread();
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual(['view', null, ['held']]);
  });

  it('P7: a view that is gone leaves its untouched panels in no view', async () => {
    const store = await mount([viewOf(HELD)]);
    store.rows.delete('view');
    await reread();
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual([null, 'costly', ['held']]);
  });

  it('P8: a saved chart that is changed and changed back is saved', async () => {
    await savedChart();
    await step(() => { panels!.edit(CHANGED); });
    expect(views.unsavedPanels).toBe('costly');
    await step(() => { panels!.edit(NEW); });
    expect(views.unsavedPanels).toBeNull();
  });

  it.each(['the selection cleared', 'a condition set opened'])('P9: with %s a saved chart stays saved', async how => {
    await savedChart();
    if (how === 'the selection cleared') await step(() => { views.clearSelection(); }); else await open('set');
    await reread();
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual([how === 'the selection cleared' ? null : 'set', null, ['held', 'new']]);
  });

  it('P10: a view that comes back denied has no copy that can be read', async () => {
    const store = await savedChart(), { list } = store;
    await step(() => { views.clearSelection(); });
    store.list = async (...args) => (await list(...args)).map(item => !item.denied && item.view.id === 'view' ? { id: 'view', denied: true, reason: 'no-access' } : item);
    await reread();
    expect([views.unsavedPanels, shownIds()]).toEqual(['costly', ['held', 'new']]);
  });
});

describe('whether a view is gone (#4523)', () => {
  type List = Store['list'];
  /** Every list from now on answers with what `rows` makes of the stored one, once it is let go. */
  function holdLists(store: Store, rows: (items: Awaited<ReturnType<List>>) => Awaited<ReturnType<List>> = items => items) {
    const list = store.list.bind(store);
    let release = () => {};
    const waits = new Promise<void>(done => { release = done; });
    store.list = async (...args) => { const items = await list(...args); await waits; return rows(items); };
    return { free: () => { store.list = list; }, land: () => step(() => { release(); }) };
  }
  const idOf = (item: Awaited<ReturnType<List>>[number]) => item.denied ? item.id : item.view.id;
  const lacking = (id: string) => (items: Awaited<ReturnType<List>>) => items.filter(item => idOf(item) !== id);

  it('G1: a new view that a list showed and a later one lacks is not opened by its late reply', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(NEW);
    const { made, land } = await slowSaveAs(store, true);
    await reread();
    store.rows.delete(made.id!);
    await reread();
    await land();
    expect(made.result).toMatchObject({ ok: true, value: { view: { id: made.id, version: 1 } } });
    expect([selectedId(), views.unsavedPanels, shownIds()]).toEqual(['view', 'costly', ['held', 'new']]);
  });

  it('G3: a list that fails says nothing', async () => {
    const { store } = await savedBeside();
    store.list = async () => { throw new Error('offline'); };
    await reread();
    expect([views.status, views.unsavedPanels]).toEqual(['unavailable', null]);
  });

  it('G4: a list that a newer read cancelled says nothing', async () => {
    const { store, copy } = await savedBeside();
    const first = holdLists(store, lacking(copy));
    await reread();
    first.free();
    const second = holdLists(store);
    await reread();
    await first.land();
    expect(views.unsavedPanels).toBeNull();
    await second.land();
    expect([views.status, views.unsavedPanels]).toEqual(['ready', null]);
  });

  it('G5: menu views that answer while the condition sets fail say nothing', async () => {
    const { store, copy } = await savedBeside(), { list } = store;
    store.list = async key => { if (key.menuId === null) throw new Error('offline'); return lacking(copy)(await list(key)); };
    await reread();
    expect([views.status, views.unsavedPanels]).toEqual(['unavailable', null]);
  });

  it('G6: a list of another Scope says nothing of a view that was seen in this one', async () => {
    const { store, copy } = await savedBeside(), list = store.list.bind(store), get = store.get.bind(store);
    // The first list there fails, so the one after the pick is the first that could say anything.
    store.list = async () => { throw new Error('offline'); };
    await go(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
    expect([platform.global.scopeId, views.status]).toEqual(['MEM2', 'unavailable']);
    store.list = async key => lacking(copy)(await list(key));
    // Only a view known to be gone is read a second time, and by then it cannot be read.
    let reads = 0, release = () => {};
    const waits = new Promise<void>(done => { release = done; });
    store.get = async id => { reads += 1; if (reads > 1) return null; const found = await get(id); await waits; return found; };
    let picked!: ReturnType<SavedViews['select']>;
    await step(() => { picked = views.select(copy); });
    await reread();
    expect([views.status, views.menuViews.map(idOf)]).toEqual(['ready', ['view']]);
    await step(() => { release(); });
    expect([(await picked).ok, reads]).toEqual([true, 1]);
  });

  it('G8: a new view that was deleted here before its reply is gone, also while no list can be read', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(NEW);
    const { made, land } = await slowSaveAs(store, true);
    await reread();
    store.list = async () => { throw new Error('offline'); };
    await remove(store, made.id!);
    await land();
    expect(made.result).toMatchObject({ ok: true, value: { view: { id: made.id, version: 1 } } });
    // Without a list the selector has no row of the open view either; the new one would be selected by its reply.
    expect([views.status, selectedId(), views.unsavedPanels, shownIds()]).toEqual(['unavailable', null, 'costly', ['held', 'new']]);
  });

  it('G7: a list that started before the view was seen says nothing of it', async () => {
    const store = await mount([viewOf(HELD)]);
    const early = holdLists(store, lacking('second'));
    await reread();
    store.rows.set('second', viewOf(HELD, 'second'));
    await open('second');
    expect([selectedId(), views.unsavedPanels]).toEqual(['second', null]);
    await early.land();
    expect([views.status, views.unsavedPanels, shownIds()]).toEqual(['ready', null, ['held']]);
  });

  it('G9: a view that is gone stays gone when an older read brings it, and a restore brings it back', async () => {
    const { store, copy } = await savedBeside(), stored = store.rows.get(copy)!, get = store.get.bind(store);
    let release = () => {};
    const waits = new Promise<void>(done => { release = done; });
    store.get = async id => { store.get = get; const found = await get(id); await waits; return found; };
    let picked!: ReturnType<SavedViews['select']>;
    await step(() => { picked = views.select(copy); });
    store.rows.delete(copy);
    await reread();
    expect(views.unsavedPanels).toBe('costly');
    await step(() => { release(); });
    expect([(await picked).ok, views.unsavedPanels, shownIds()]).toEqual([false, 'costly', ['held', 'new']]);
    store.restore = async id => { store.rows.set(id, { ...stored, version: 3 }); return { ok: true, value: { id, version: 3, notRestored: 0 } }; };
    await step(async () => { expect(await views.restore(copy, { expectedVersion: 2, idempotencyKey: 'k' })).toMatchObject({ ok: true }); });
    expect([views.unsavedPanels, shownIds()]).toEqual([null, ['held', 'new']]);
  });
});

describe('a newer copy whose panels are not those the tab was left with (#4523)', () => {
  it.each(['with the tab', 'after it, with a page of their own'])('T9: they arrive %s, and a condition is still the one changed before: the overwrite is a conflict', async when => {
    const store = await mount([viewOf(HELD)]);
    await edit('2');
    await hide();
    await theirs(store, [chart('held', 'cost')]);
    pageAway = when !== 'with the tab';
    await show();
    expect(views.selected?.view.version).toBe(2);
    if (pageAway) {
      // Nothing is saved without the panels.
      expect([await overwrite(), store.rows.get('view')!.version]).toEqual(['unavailable', 2]);
      pageAway = false;
      await drill(2);
    }
    expect(panels!.graph?.instances).toEqual([chart('held', 'cost')]);
    expect([await overwrite(), store.rows.get('view')!.version, storedQ(store)]).toEqual(['conflict', 2, '1']);
  });
});

describe('another store starts over (#4523)', () => {
  /** What the person has after the store, or the adapter with its store, was replaced by one whose view of the same id has other panels. */
  async function replaced(what: string, graph: MenuViewPanels | null) {
    const [first, other] = [createFakeSavedViewStore([viewOf(HELD)]), createFakeSavedViewStore([viewOf(graph)])], session = testSession(['analytics:view']);
    const adapters = [testAdapter({ session: () => session }), testAdapter({ session: () => session })] as const;
    const draw = (store: Store, adapter: (typeof adapters)[number]) => step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={2} drawsPanels /></PlatformProvider></I18nProvider>));
    window.history.replaceState(null, '', HOME);
    await draw(first, adapters[0]);
    await open('view');
    await make(NEW);
    expect([await overwrite(), views.unsavedPanels]).toEqual(['saved', null]);
    await draw(other, what === 'store' ? adapters[0] : adapters[1]);
    const after = { selected: selectedId(), unsaved: views.unsavedPanels, shown: shownIds(), next: await overwrite(), stored: storedIds(other) };
    return after;
  }

  it.each([['no panels', null], ['a list of none', { version: 1, instances: [] }]] satisfies [string, MenuViewPanels | null][])('S3: what was saved in the first is not saved in one whose view has %s, nor written there, as after another adapter', async (_name, graph) => {
    const after = await replaced('store', graph);
    expect(after).toEqual({ selected: 'view', unsaved: 'costly', shown: ['held', 'new'], next: 'conflict', stored: [] });
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    sessionStorage.clear();
    sessionStorage.setItem(`platform:tab:${testSession(['analytics:view']).user.id}`, 'a');
    expect(await replaced('adapter', graph)).toEqual(after);
  });
});

describe('a list of tabs that is told while a tab is shown (#4523)', () => {
  it.each([
    ['M2: that has it no more ends its record when another tab is shown', false, 'conflict'],
    ['M3: that is a step behind ends nothing once the next one has it', true, 'saved'],
  ] as const)('%s', async (_name, listed, next) => {
    const store = await mount([viewOf(null)], false);
    await hold(['b'], []);
    if (listed) await hold(['a', 'b'], []);
    await edit('2');
    const land = await slowSave(store);
    await edit('3');
    await hide();
    await land();
    await show();
    expect([await overwrite(), storedQ(store)]).toEqual([next, next === 'saved' ? '3' : '2']);
  });
});
