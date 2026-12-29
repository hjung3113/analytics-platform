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
  panels: { bars: {}, detail: { address: { item: 'item' } } },
});
const permission = menuPermission('analytics:view');
const endpoint = defineEndpoint<Record<string, never>, string>({
  id: 'demo.main', menuId: 'demo', permission, requiresScope: true, paramKeys: {}, kinds: [], mergeTimeDomain: false, context: { time: 'apply' },
});
const pageKeys = ['q', 'pins', 'item'];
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
  return platform.route?.menu.id === 'demo' && drawsPanels && !pageAway ? <Panels key={`${tabs.screenKey}|${platform.revision}`} depth={depth} /> : null;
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
const make = (instance: PanelInstance) => step(() => { panels!.addChart(instance); });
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
const go = async (move: () => unknown) => { await step(move); if (leave) { asked += 1; await step(() => leave!.confirm()); } };
let asked = 0;
let left = '';
const hide = async () => {
  left = window.location.pathname + window.location.search;
  await go(() => { tabs.activate('b', OTHER); });
  expect(tabs.tab).toBe('b');
};
const show = async () => { await go(() => { tabs.activate('a', left); }); expect(tabs.tab).toBe('a'); };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${testSession(['analytics:view']).user.id}`, 'a');
  root = createRoot(document.createElement('div'));
  panels = null;
  pageAway = false;
  asked = 0;
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('a slow overwrite that lands after something else happened', () => {
  type Kind = 'none' | 'unchanged' | 'made';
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
    'the tab closed, and opened again after the answer': [async () => { await hide(); await step(() => { tabs.forget('a'); }); }, show],
    'the tab closed and opened again': [async () => { await hide(); await step(() => { tabs.forget('a'); }); await show(); }, nothing],
    'a change of the query': [reset, nothing],
    'a drill': [() => drill(3), nothing],
  } as const satisfies Record<string, readonly [() => unknown, () => unknown]>;
  type Way = keyof typeof WAYS;
  const row = (way: Way, kinds: readonly Kind[], next: string, reason: string) => kinds.map(kind => [way, kind, next, reason] as const);

  it.each([
    ...row('nothing', ALL, 'saved', 'the record is the one that sent it'),
    ...row('the tab hidden', ALL, 'saved', 'the record of a hidden tab lives on'),
    ...row('the tab hidden and shown', ALL, 'saved', 'the kept panels and record live on'),
    ...row('the tab hidden, shown and hidden', ALL, 'saved', 'the kept panels and record live on'),
    ...row('the same view opened again', ALL, 'conflict', 'an open is a new record at the version that was read'),
    ...row('another view opened', ALL, 'saved', 'it goes over the other view'),
    ...row('the selection cleared', ALL, 'unavailable', 'nothing is open'),
    ...row('a condition set opened', ALL, 'saved', 'it goes over the set'),
    ...row('another Scope', ALL, 'conflict', 'another Scope ends the record'),
    ...row('the same Scope checked again', ALL, 'saved', 'a check ends nothing'),
    ...row('the session renewed', ['none', 'unchanged'], 'conflict', 'the renewal began a new record that the old answer does not raise'),
    ...row('the session renewed', ['made'], 'saved', 'the renewed screen kept the panels and the overwrite record'),
    ...row('another menu in the same tab, and back', ['none', 'unchanged'], 'saved', 'the same panels came back'),
    ...row('another menu in the same tab, and back', ['made'], 'conflict', 'the made chart was lost on leaving'),
    ...row('the tab closed, and opened again after the answer', ALL, 'saved', 'the answer raised the version kept for the tab'),
    ...row('the tab closed and opened again', ALL, 'conflict', 'a closed tab drops its record, and the answer finds a newer one'),
    ...row('a change of the query', ['none', 'unchanged'], 'saved', 'it closed no made chart'),
    ...row('a drill', ['none', 'unchanged'], 'saved', 'it closed no made chart'),
  ])('%s, with panels «%s»: the next save is «%s», since %s', async (way, kind, next) => {
    const graph = kind === 'none' ? null : HELD, made = kind === 'made';
    const store = await mount([viewOf(graph), viewOf(graph, 'second'), testSavedView({ id: 'set', kind: 'condition-set', context: RANGE })], kind !== 'none');
    if (made) await make(chart('new'));
    const [between, after] = WAYS[way];
    const land = await slowSave(store);
    await between();
    if (way === 'the session renewed' && made) expect(shownIds()).toEqual(['held', 'new']);
    await land();
    await after();
    const saved = kind === 'none' ? [] : made ? ['held', 'new'] : ['held'];
    expect(storedIds(store)).toEqual(saved);
    await edit('2');
    expect(await overwrite()).toBe(next);
    // A refused save changes nothing, and one that goes through brings what the screen shows.
    const own = next === 'saved' && way !== 'another view opened' && way !== 'a condition set opened';
    expect([storedIds(store), storedQ(store)]).toEqual([saved, own ? '2' : '1']);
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

  it('a chart made after the save started comes back with the tab, and a later save stores it with the edited condition', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'));
    const answer = await slowSave(store, true);
    await make(chart('later'));
    await edit('2');
    await hide();
    await show();
    await answer();
    expect([shownIds(), views.unsavedPanels]).toEqual([['held', 'new', 'later'], 'costly']);
    expect([await overwrite(), storedIds(store), storedQ(store)]).toEqual(['saved', ['held', 'new', 'later'], '2']);
  });
});

describe('two overwrites of one view', () => {
  it('a save pressed while the first is on its way is refused, and pressed again after it stores the chart made in between', async () => {
    const store = await mount([viewOf(HELD)]);
    const land = await slowSave(store);
    await make(chart('new'));
    await step(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, code: 'saving' }); });
    expect([shownIds(), views.unsavedPanels]).toEqual([['held', 'new'], 'costly']);
    await land();
    expect([storedIds(store), shownIds(), views.unsavedPanels]).toEqual([['held'], ['held', 'new'], 'costly']);
    expect(await overwrite()).toBe('saved');
    expect([storedIds(store), store.rows.get('view')!.version, views.unsavedPanels]).toEqual([['held', 'new'], 3, null]);
  });
});

/** Starts a «save as new». It lands when the answer is given. */
async function slowSaveAs(store: Store) {
  const { save } = store;
  let release = () => {};
  const waits = new Promise<void>(done => { release = done; });
  store.save = async (...args) => { store.save = save; await waits; return save.apply(store, args); };
  await step(() => { void views.saveAs({ name: 'made', kind: 'menu-view' }); });
  return () => step(() => { release(); });
}
const selectedId = () => views.selected?.view.id ?? null;

describe('what the host changes while a save is on its way', () => {
  it.each(['an overwrite', 'a «save as new»'])('%s of a store that was replaced binds no panels to its view', async what => {
    const [first, other] = [createFakeSavedViewStore([viewOf(HELD)]), createFakeSavedViewStore([viewOf(HELD)])];
    const session = testSession(['analytics:view']), adapter = testAdapter({ session: () => session });
    const draw = (store: Store) => step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={2} drawsPanels /></PlatformProvider></I18nProvider>));
    window.history.replaceState(null, '', HOME);
    await draw(first);
    await open('view');
    await make(chart('new'));
    const land = what === 'an overwrite' ? await slowSave(first) : await slowSaveAs(first);
    await draw(other);
    await land();
    expect([shownIds(), views.unsavedPanels, storedIds(other)]).toEqual([['held', 'new'], 'costly', ['held']]);
  });
});

/** Another window of the person, or a colleague, saves over the view. */
const theirs = (store: Store, instances: readonly PanelInstance[], id = 'view') => store.update(id, { panels: { version: 1, instances: [...instances] } }, { expectedVersion: store.rows.get(id)!.version });
const NEW = chart('new');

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

describe('another store takes the place of the first (#4523)', () => {
  const GRAPHS = [['no panels', null], ['a list of none', { version: 1, instances: [] }]] satisfies [string, MenuViewPanels | null][];
  it.each(['store', 'adapter'].flatMap(what => ['on its way', 'finished'].flatMap(when => GRAPHS.map(([name, graph]) => [what, name, when, graph] as const))))('S3: another %s, whose view has %s, with a save %s: the charts stay, and nothing of the first store is written there', async (what, _name, when, graph) => {
    const [first, other] = [createFakeSavedViewStore([viewOf(HELD)]), createFakeSavedViewStore([viewOf(graph)])], session = testSession(['analytics:view']);
    const adapters = [testAdapter({ session: () => session }), testAdapter({ session: () => session })] as const;
    const draw = (store: Store, adapter: (typeof adapters)[number]) => step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={2} drawsPanels /></PlatformProvider></I18nProvider>));
    window.history.replaceState(null, '', HOME);
    await draw(first, adapters[0]);
    await open('view');
    await make(NEW);
    const land = await slowSave(first);
    if (when === 'finished') {
      await land();
      expect([storedIds(first), views.unsavedPanels]).toEqual([['held', 'new'], null]);
    }
    await draw(other, what === 'store' ? adapters[0] : adapters[1]);
    if (when !== 'finished') await land();
    // The new store holds neither chart, whatever the first one was told.
    expect([selectedId(), shownIds(), storedIds(first), other.calls]).toEqual(['view', ['held', 'new'], ['held', 'new'], []]);
    expect([views.state.modified, views.unsavedPanels]).toEqual([true, when === 'finished' ? null : 'costly']);
    await theirs(other, []);
    if (when === 'finished') await theirs(other, []);
    const { version } = other.rows.get('view')!;
    expect([await overwrite(), storedIds(other), other.rows.get('view')!.version]).toEqual(['conflict', [], version]);
  });
});

describe('Section 1: kept panels never silently overwrite a colleague\'s panel change (#4523)', () => {
  const COLLEAGUE = [
    ['changes a panel', [chart('held', 'cost')]],
    ['adds a panel', [chart('held'), chart('colleague')]],
    ['removes a panel', []],
  ] as const;

  it.each(COLLEAGUE.flatMap(([what, instances]) => (['hidden', 'closed', 'shown before own save answers'] as const).map(when => [what, when, instances] as const)))(
    'colleague %s while the tab is %s: kept panels stay, and the next overwrite conflicts',
    async (_what, when, instances) => {
      const store = await mount([viewOf(HELD)]);
      await make(chart('new'));
      let land: (() => Promise<void>) | undefined;
      if (when === 'shown before own save answers') land = await slowSave(store);
      await hide();
      if (when === 'closed') {
        await step(() => { tabs.forget('a'); tabs.holdTabs(['b'], ['a']); });
      }
      await theirs(store, instances);
      if (when === 'closed') {
        await step(() => { tabs.holdTabs(['a', 'b'], []); });
      }
      await show();
      if (land) await land();
      expect(shownIds()).toEqual(['held', 'new']);
      expect([await overwrite(), store.rows.get('view')!.version, storedIds(store)]).toEqual(['conflict', 2, instances.map(({ id }) => id)]);
    },
  );

  it('where kept panels come back and a newer copy has the same panels, tables and conditions, the record moves to it', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'));
    await hide();
    await store.update('view', { name: 'renamed' }, { expectedVersion: 1 });
    await show();
    expect(shownIds()).toEqual(['held', 'new']);
    expect([await overwrite(), store.rows.get('view')!.version, storedIds(store)]).toEqual(['saved', 3, ['held', 'new']]);
  });

  it('after a tab was closed and opened again, only the version is known: kept panels conflict even if the newer copy has the same panels', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('new'));
    await hide();
    await step(() => { tabs.forget('a'); tabs.holdTabs(['b'], ['a']); });
    await store.update('view', { name: 'renamed' }, { expectedVersion: 1 });
    await step(() => { tabs.holdTabs(['a', 'b'], []); });
    await show();
    expect(shownIds()).toEqual(['held', 'new']);
    expect([await overwrite(), store.rows.get('view')!.version, storedIds(store)]).toEqual(['conflict', 2, ['held']]);
  });
});

describe('views whose panels a workspace cannot give back verbatim still save on the first press (#4523)', () => {
  const unknownPanel: PanelInstance = { id: 'gone', source: { kind: 'declared', panel: 'no-longer-declared' }, inputs: [], outputs: [] };
  const CASES = [
    ['undeclared panel', () => viewOf({ version: 1, instances: [chart('held'), unknownPanel] })],
    ['unreadable list', () => ({ ...viewOf(null), panelsUnreadable: true as const })],
    ['empty list', () => viewOf({ version: 1, instances: [] })],
    ['address opening one more panel', () => ({ ...viewOf(HELD), page: [['q', '1'], ['item', 'x']] as [string, string][] })],
    ['pin in the address', () => ({ ...viewOf(HELD), page: [['q', '1'], ['pins', 'detail']] as [string, string][] })],
    ['reserved-only panel list (graph normalizes to null)', () => viewOf({ version: 1, instances: [{ id: 'held-source', source: { kind: 'declared', panel: 'bars' }, inputs: [], outputs: [] }] })],
  ] as const;

  it.each(CASES)('%s: saves on the first press after a pick, a reload and a tab return', async (_name, makeView) => {
    const store = createFakeSavedViewStore([makeView()]);
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session });
    const renderApp = (address: string) => {
      window.history.replaceState(null, '', address);
      return step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={2} drawsPanels /></PlatformProvider></I18nProvider>));
    };
    await renderApp(HOME);
    await step(() => { tabs.setSeveral(true); });
    // 1. After a pick
    await open('view');
    await edit('2');
    expect(await overwrite()).toBe('saved');
    // 2. After a reload (unmount + remount at the current address)
    const afterPick = window.location.pathname + window.location.search;
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    await renderApp(afterPick);
    await step(() => { tabs.setSeveral(true); });
    await edit('3');
    expect(await overwrite()).toBe('saved');
    // 3. After a tab return
    await hide();
    await show();
    await edit('4');
    expect(await overwrite()).toBe('saved');
    expect(storedQ(store)).toBe('4');
  });
});

describe('IMPL4 red tests (#4523)', () => {
  it('T1 (Finding 1): condition-set overwrite landing while hidden keeps beforeunload guard and costly state', async () => {
    const cond = testSavedView({ id: 'cond', name: 'cond', kind: 'condition-set', context: RANGE });
    const store = await mount([viewOf(HELD), cond]);
    await open('cond');
    await make(chart('made'));
    const release = await slowSave(store);
    await hide();
    await release();
    const row = store.rows.get('cond')!;
    expect(row.kind).toBe('condition-set');
    expect('panels' in row).toBe(false);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await show();
    expect(views.unsavedPanels).toBe('costly');
  });

  it('T5 (Finding 3): depth alone with costly chart asks on Back to another page filter', async () => {
    const store = await mount([viewOf(HELD)]);
    await edit('2');
    await make(chart('made'));
    await hide();
    // Move directly to older entry of tab a (q=1)
    await step(() => { tabs.activate('a', HOME); });
    expect(leave).not.toBeNull();
    // Stay keeps the chart on tab a's latest address
    await step(() => { leave!.cancel(); });
    expect(tabs.tab).toBe('b');
    await show();
    expect(shownIds()).toEqual(['held', 'made']);
    // Agree lands at HOME with what the step keeps (depth is still 2)
    await hide();
    await step(() => { tabs.activate('a', HOME); });
    expect(leave).not.toBeNull();
    await step(() => { leave!.confirm(); });
    expect(tabs.tab).toBe('a');
    expect(new URLSearchParams(window.location.search).get('q')).toBe('1');
    expect(shownIds()).toEqual(['held', 'made']);
  });

  it('T6 (Finding 3): depthOf returning the same step asks no question on Back to another page filter', async () => {
    const store = createFakeSavedViewStore([viewOf(HELD)]);
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session });
    function PanelsWithDepthOf() {
      panels = useWorkspacePanels(RULES, { depth: 2, depthOf: () => 2 });
      return null;
    }
    function FrameWithDepthOf() {
      platform = useHostPlatform();
      views = useSavedViews();
      tabs = useMainTab();
      leave = useLeaveRequest();
      return platform.route?.menu.id === 'demo' ? <PanelsWithDepthOf key={tabs.screenKey} /> : null;
    }
    window.history.replaceState(null, '', HOME);
    await step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><FrameWithDepthOf /></PlatformProvider></I18nProvider>));
    await step(() => { tabs.setSeveral(true); });
    await open('view');
    await edit('2');
    await make(chart('made'));
    await hide();
    await step(() => { tabs.activate('a', HOME); });
    expect(leave).toBeNull();
    expect(tabs.tab).toBe('a');
    expect(shownIds()).toEqual(['held', 'made']);
  });

  it('T9 (H2): late Save As landing after tab return while restore is pending does not drop kept charts', async () => {
    const store = await mount([viewOf(HELD)]);
    await make(chart('first'));
    const releaseSaveAs = await slowSaveAs(store);
    await make(chart('added'));
    await hide();
    // Hold store.list so the returning tab's view restore waits until after Save As answers
    const origList = store.list.bind(store);
    let releaseList = () => {};
    const listWaits = new Promise<void>(done => { releaseList = done; });
    store.list = async (...args) => { await listWaits; store.list = origList; return origList(...args); };
    await show();
    // Save As lands while the view restore has not run yet
    await releaseSaveAs();
    // Now release the view restore
    await step(() => { releaseList(); });
    expect(shownIds()).toEqual(['held', 'first', 'added']);
    expect(views.unsavedPanels).toBe('costly');
    expect(views.selected?.view.id).toBe('view');
  });

  it('T11 (H4): edited following list panel reopened bare by its address asks before dropping the edit', async () => {
    const RULES_H4 = panelSlots({
      source: { panel: 'bars', reserved: 'held-source' },
      keep: { query: 'pinned', depth: 'held' }, pins: 'pins', layoutPerView: true,
      panels: {
        bars: {},
        detail: {
          address: { item: 'item' },
          inputs: { eq: { dimension: 'equipment', shape: 'set' } },
        },
      },
    });
    const store = createFakeSavedViewStore([viewOf(HELD)]);
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session });
    function PanelsH4() {
      panels = useWorkspacePanels(RULES_H4, { depth: 2 });
      return null;
    }
    function FrameH4() {
      platform = useHostPlatform();
      views = useSavedViews();
      tabs = useMainTab();
      leave = useLeaveRequest();
      return platform.route?.menu.id === 'demo' ? <PanelsH4 key={tabs.screenKey} /> : null;
    }
    const withItem = `${HOME}&item=x`;
    const olderPeriodWithItem = `/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-03T00%3A00%3A00&q=1&item=x`;
    window.history.replaceState(null, '', withItem);
    await step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><FrameH4 /></PlatformProvider></I18nProvider>));
    await step(() => { tabs.setSeveral(true); });
    // detail is opened by address (item=x). Edit its input to highlight (costly edit).
    const detail = panels!.open.find(p => p.panel === 'detail')!;
    expect(detail).toBeDefined();
    await step(() => {
      panels!.edit({
        ...detail.instance,
        inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'follow', use: 'highlight' }],
      });
    });
    expect(views.unsavedPanels).toBe('costly');
    await hide();
    // Move to older period entry that still has item=x (keepEntries drops user edit and reopens bare detail with same id)
    await step(() => { tabs.activate('a', olderPeriodWithItem); });
    expect(leave).not.toBeNull();
    // Stay keeps the edit
    await step(() => { leave!.cancel(); });
    await show();
    const keptDetail = panels!.open.find(p => p.panel === 'detail')!;
    expect(keptDetail.instance.inputs[0]?.use).toBe('highlight');
  });

  it('T13 (Change 9 guard): layoutPerView overwrite on shown screen after period change restores viewId', async () => {
    const store = await mount([viewOf(HELD)]);
    expect(panels!.workspace.scope).toBe(JSON.stringify(['MEM', 'view']));
    // Period change clears panels.viewId to null
    await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
    expect(panels!.workspace.scope).toBe(JSON.stringify(['MEM', null]));
    expect(await overwrite()).toBe('saved');
    expect(panels!.workspace.scope).toBe(JSON.stringify(['MEM', 'view']));
  });

  it('T14 (Change 8): role at depth + 1 for an edited panel and unread short address both ask', async () => {
    const RULES_ROLE = panelSlots({
      source: { panel: 'bars', reserved: 'held-source' },
      keep: { query: 'pinned', depth: 'held' }, pins: 'pins', layoutPerView: true,
      panels: {
        bars: {},
        detail: {
          address: { item: 'item' },
          role: { depth: 3, slot: 'detail' },
          inputs: { eq: { dimension: 'equipment', shape: 'set' } },
        },
      },
    });
    const store = createFakeSavedViewStore([viewOf(HELD)]);
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session });
    function PanelsRole() {
      panels = useWorkspacePanels(RULES_ROLE, { depth: 2 });
      return null;
    }
    function FrameRole() {
      platform = useHostPlatform();
      views = useSavedViews();
      tabs = useMainTab();
      leave = useLeaveRequest();
      return platform.route?.menu.id === 'demo' ? <PanelsRole key={tabs.screenKey} /> : null;
    }
    const withItem = `${HOME}&item=x`;
    const otherFilter = `/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00&q=2&item=x`;
    window.history.replaceState(null, '', withItem);
    await step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><FrameRole /></PlatformProvider></I18nProvider>));
    await step(() => { tabs.setSeveral(true); });
    const detail = panels!.open.find(p => p.panel === 'detail')!;
    await step(() => {
      panels!.edit({
        ...detail.instance,
        inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'follow', use: 'highlight' }],
      });
    });
    await hide();
    // Another page filter with depth alone (unknown step) asks even when depth + 1 is detail's role depth
    await step(() => { tabs.activate('a', otherFilter); });
    expect(leave).not.toBeNull();
    await step(() => { leave!.cancel(); });
    // Unread short address also asks
    await step(() => { tabs.activate('a', '/mars/demo?s=unread123'); });
    expect(leave).not.toBeNull();
    await step(() => { leave!.cancel(); });
  });
});

describe('IMPL5 red tests (#4523)', () => {
  it('IMPL5-2: period changed, chart made, Save As, tab left and returned before list read, Save As answers, list read completes -> chart stays unsaved', async () => {
    const store = await mount([viewOf(HELD)]);
    await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
    await make(chart('made'));
    const releaseSaveAs = await slowSaveAs(store);
    await make(chart('extra'));
    await hide();
    const origList = store.list.bind(store);
    let releaseList = () => {};
    const listWaits = new Promise<void>(done => { releaseList = done; });
    store.list = async (...args) => { await listWaits; store.list = origList; return origList(...args); };
    await show();
    await releaseSaveAs();
    await step(() => { releaseList(); });
    expect(shownIds()).toEqual(['held', 'made', 'extra']);
    expect(views.unsavedPanels).toBe('costly');
  });

  it('IMPL5-3a: as IMPL5-2 but every chart on screen is in the Save As answer -> chart stays and is unsaved', async () => {
    const store = await mount([viewOf(HELD)]);
    await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
    await make(chart('made'));
    const releaseSaveAs = await slowSaveAs(store);
    await hide();
    const origList = store.list.bind(store);
    let releaseList = () => {};
    const listWaits = new Promise<void>(done => { releaseList = done; });
    store.list = async (...args) => { await listWaits; store.list = origList; return origList(...args); };
    await show();
    await releaseSaveAs();
    await step(() => { releaseList(); });
    expect(shownIds()).toEqual(['held', 'made']);
    expect(views.unsavedPanels).toBe('costly');
  });

  describe('IMPL5-3b: Table B2 at workspace level with layout viewId cleared by period change', () => {
    it('B2 row 1 (unsaved: something, heldBy: selected view): stored panels do not replace it', async () => {
      const store = await mount([viewOf(HELD)]);
      await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
      expect(panels!.workspace.scope).toBe(JSON.stringify(['MEM', null]));
      await make(chart('made'));
      await hide();
      await theirs(store, [chart('held', 'cost')]);
      await show();
      expect(shownIds()).toEqual(['held', 'made']);
      expect(views.unsavedPanels).toBe('costly');
    });

    it('B2 row 2 (unsaved: nothing, heldBy: selected view): stored panels replace it', async () => {
      const store = await mount([viewOf(HELD)]);
      await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
      expect(panels!.workspace.scope).toBe(JSON.stringify(['MEM', null]));
      await hide();
      await theirs(store, [chart('held', 'cost')]);
      await show();
      expect(panels!.graph?.instances).toEqual([chart('held', 'cost')]);
      expect(views.unsavedPanels).toBeNull();
    });

    it('B2 row 3 (unsaved: nothing, heldBy: another view): stored panels do not replace it', async () => {
      const OTHER_GRAPH: MenuViewPanels = { version: 1, instances: [chart('other-held')] };
      const store = await mount([viewOf(HELD), viewOf(OTHER_GRAPH, 'other')]);
      await open('other');
      await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
      expect(panels!.workspace.scope).toBe(JSON.stringify(['MEM', null]));
      await hide();
      // Simulate the tab's selected view being 'view' when returning to the arrangement held by 'other'.
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const key = sessionStorage.key(i)!;
        if (sessionStorage.getItem(key) === 'other') sessionStorage.setItem(key, 'view');
      }
      await show();
      expect(views.selected?.view.id).toBe('view');
      expect(shownIds()).toEqual(['other-held']);
      expect(panels!.graph?.instances).toEqual([chart('other-held')]);
      expect(views.startSave().overwrite().loss?.newerCopy?.removedPanels.map(({ id }) => id)).toEqual(['held']);
      expect([await overwrite(), storedIds(store)]).toEqual(['conflict', ['held']]);
    });

    it('B2 row 4 (unsaved: nothing, heldBy: nothing, untouched declared panels left before first read): stored panels replace it', async () => {
      const store = await mount([viewOf(HELD)]);
      const addr = window.location.pathname + window.location.search;
      act(() => root.unmount());
      root = createRoot(document.createElement('div'));
      const origList = store.list.bind(store);
      let releaseFirstList = () => {};
      const firstListWaits = new Promise<void>(done => { releaseFirstList = done; });
      let holdList = true;
      store.list = async (...args) => {
        if (holdList) await firstListWaits;
        return origList(...args);
      };
      const session = testSession(['analytics:view']);
      const adapter = testAdapter({ session: () => session });
      window.history.replaceState(null, '', addr);
      await step(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame depth={2} drawsPanels /></PlatformProvider></I18nProvider>));
      await step(() => { tabs.setSeveral(true); });
      // Panels have not received the view yet (heldBy = null, unsaved = null).
      expect(shownIds()).toEqual([]);
      // Leave tab before first read completes, then return and let the list complete.
      await hide();
      holdList = false;
      releaseFirstList();
      await show();
      expect(shownIds()).toEqual(['held']);
      expect(views.unsavedPanels).toBeNull();
    });
  });

  describe('IMPL5-4: overwrite (v2) vs stale list read (v1) after tab leave and return', () => {
    const CASES = (['before-answer', 'after-answer', 'after-answer-same-tick'] as const).flatMap(readTiming =>
      (['one-chart', 'edited-after-send'] as const).flatMap(chartCase =>
        (['same-period', 'period-changed'] as const).map(periodCase => [readTiming, chartCase, periodCase] as const),
      ),
    );

    it.each(CASES)('read %s, %s, %s: v1 list never replaces v2 panels or drops a chart', async (readTiming, chartCase, periodCase) => {
      const store = await mount([viewOf(HELD)]);
      if (periodCase === 'period-changed') {
        await go(() => { platform.setGlobal({ to: '2026-11-03T00:00:00' }); });
      }
      await make(chart('new'));
      // Intercept store.update so we can release it directly without settling React effects first in 'after-answer-same-tick'.
      const origUpdate = store.update.bind(store);
      let releaseUpdate = () => {};
      const updateWaits = new Promise<void>(done => { releaseUpdate = done; });
      let updateDone!: Promise<unknown>;
      store.update = (...args) => {
        store.update = origUpdate;
        updateDone = (async () => { await updateWaits; return origUpdate(...args); })();
        return updateDone as ReturnType<Store['update']>;
      };
      await step(() => { void views.saveToSelected(); });
      if (chartCase === 'edited-after-send') {
        await step(() => { panels!.edit(chart('new', 'cost')); });
      }
      await hide();

      // Intercept store.list so the list read started on show() captures v1 immediately, and resolves when we release it.
      const origList = store.list.bind(store);
      const releases: (() => void)[] = [];
      let intercepted = 0;
      store.list = async (...args) => {
        intercepted += 1;
        if (intercepted <= 2) {
          const snapshot = await origList(...args);
          await new Promise<void>(done => { releases.push(done); });
          return snapshot;
        }
        return origList(...args);
      };
      const releaseStaleList = () => { releases.splice(0).forEach(fn => fn()); };

      await show();
      expect(releases.length).toBeGreaterThan(0);

      if (readTiming === 'before-answer') {
        await step(() => { releaseStaleList(); });
        await step(async () => { releaseUpdate(); await updateDone; });
      } else if (readTiming === 'after-answer') {
        await step(async () => { releaseUpdate(); await updateDone; });
        await step(() => { releaseStaleList(); });
      } else {
        // Release update, await its promise (so deliverPanels + publishChange run), then release stale list in the same act BEFORE effect cleanup cancels it.
        await act(async () => {
          releaseUpdate();
          await updateDone;
          releaseStaleList();
        });
        expect(shownIds()).toEqual(['held', 'new']);
        await settle();
      }

      expect(shownIds()).toEqual(['held', 'new']);
      if (chartCase === 'edited-after-send') {
        expect(panels!.graph?.instances).toEqual([chart('held'), chart('new', 'cost')]);
        expect(views.unsavedPanels).toBe('costly');
      } else {
        expect(panels!.graph?.instances).toEqual([chart('held'), chart('new')]);
        expect(views.unsavedPanels).toBeNull();
      }
    });
  });
});

describe('a view that arrives by itself on panels nobody saved', () => {
  /** Holds every list read until the returned step. */
  function holdList(store: Store) {
    const { list } = store;
    let release = () => {};
    const waits = new Promise<void>(done => { release = done; });
    store.list = async (...args) => { const rows = await list.apply(store, args); await waits; return rows; };
    return () => step(() => { store.list = list; release(); });
  }
  /** The page is loaded again at the address of the open view, and its list is still being read. */
  async function reload(store: Store) {
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    const read = holdList(store);
    await drill(2);
    await step(() => { tabs.setSeveral(true); });
    return read;
  }
  async function otherScope(store: Store) {
    const read = holdList(store);
    await go(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
    return read;
  }
  async function renewed(store: Store) {
    const read = holdList(store);
    await renew();
    return read;
  }
  const refetched = async (store: Store) => {
    const read = holdList(store);
    await step(() => views.refresh());
    return read;
  };
  const backInTab = async (store: Store) => {
    await hide();
    const read = holdList(store);
    await show();
    return read;
  };
  /** The charts of the view that an overwrite asks about, or null where it asks nothing. */
  const asksAbout = () => views.startSave().overwrite().loss?.newerCopy?.removedPanels.map(({ id }) => id) ?? null;
  const confirm = async () => {
    const save = views.startSave().overwrite();
    let result!: Awaited<ReturnType<typeof save.save>>;
    await step(async () => { result = await save.save({ confirmedVersion: save.loss!.newerCopy!.version }); });
    return result.ok;
  };
  const LEAVES = ['the tab stays', 'the tab is left and shown again before the read', 'the tab is left and shown again after the read'] as const;
  const ARRIVALS = [['a reload at its address', reload], ['another Scope', otherScope]] as const;

  it.each(ARRIVALS.flatMap(([name, arrive]) => LEAVES.map(leaves => [name, leaves, arrive] as const)))(
    'after %s, %s: a chart made before the read stays, and saving over the view asks about the charts it never showed', async (_name, leaves, arrive) => {
      const store = await mount([viewOf(HELD)]);
      const read = await arrive(store);
      expect([shownIds(), views.selected]).toEqual([[], null]);
      await make(chart('new'));
      if (leaves === LEAVES[1]) { await hide(); await show(); }
      await read();
      if (leaves === LEAVES[2]) { await hide(); await show(); }
      expect([shownIds(), views.selected?.view.id, views.unsavedPanels]).toEqual([['new'], 'view', 'costly']);
      expect(asksAbout()).toEqual(['held']);
      expect([await overwrite(), storedIds(store)]).toEqual(['conflict', ['held']]);
      // Agreed to once, the panels are the view's: nothing is unsaved and the next save asks nothing.
      expect([await confirm(), storedIds(store), views.unsavedPanels]).toEqual([true, ['new'], null]);
      await make(chart('next'));
      expect([asksAbout(), await overwrite(), storedIds(store)]).toEqual([null, 'saved', ['new', 'next']]);
      // The chart stays in its tab, so leaving the tab asked nothing.
      expect(asked).toBe(0);
    });

  it('after a renewed session, a chart made before the read stays, and the view is not saved over without a question', async () => {
    const store = await mount([viewOf(HELD)]);
    const read = await renewed(store);
    await make(chart('new'));
    await read();
    expect([shownIds(), storedIds(store)]).toEqual([['new'], ['held']]);
    await step(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, code: 'not-reopened' }); });
    expect(storedIds(store)).toEqual(['held']);
    await hide();
    await show();
    expect([shownIds(), asksAbout(), await overwrite(), storedIds(store)]).toEqual([['new'], ['held'], 'conflict', ['held']]);
  });

  it.each([['a reload at its address', reload], ['another Scope', otherScope], ['a renewed session', renewed]] as const)(
    'after %s, panels nobody touched give way to the view, and saving over it asks nothing', async (_name, arrive) => {
      const store = await mount([viewOf(HELD)]);
      await (await arrive(store))();
      expect([shownIds(), views.selected?.view.id, views.unsavedPanels, asksAbout()]).toEqual([['held'], 'view', null, null]);
      expect([await overwrite(), storedIds(store)]).toEqual(['saved', ['held']]);
    });

  it.each([['a list read again', refetched], ['a tab return', backInTab]] as const)(
    'after %s, panels that came from the view keep the chart made on them, and saving over it asks nothing', async (_name, arrive) => {
      const store = await mount([viewOf(HELD)]);
      const read = await arrive(store);
      await make(chart('new'));
      await read();
      expect([shownIds(), views.unsavedPanels, asksAbout()]).toEqual([['held', 'new'], 'costly', null]);
      expect([await overwrite(), storedIds(store)]).toEqual(['saved', ['held', 'new']]);
    });

  it('a view the person opens after agreeing to lose the chart replaces it, and the first one comes back whole', async () => {
    const store = await mount([viewOf(HELD), viewOf({ version: 1, instances: [chart('theirs')] }, 'other')]);
    const read = await reload(store);
    await make(chart('new'));
    await read();
    await open('other');
    expect([shownIds(), asksAbout()]).toEqual([['theirs'], null]);
    await open('view');
    expect([shownIds(), asksAbout(), views.unsavedPanels]).toEqual([['held'], null, null]);
  });

  it('«save as new» keeps the chart in a view of its own, and the first view keeps its charts', async () => {
    const store = await mount([viewOf(HELD)]);
    const read = await reload(store);
    await make(chart('new'));
    await read();
    await step(async () => { expect(await views.saveAs({ name: 'Mine', kind: 'menu-view' })).toMatchObject({ ok: true }); });
    const { id } = views.selected!.view;
    expect([id === 'view', storedIds(store, id), storedIds(store), views.unsavedPanels, asksAbout()]).toEqual([false, ['new'], ['held'], null, null]);
  });

  it('a chart sent as a view of its own before the read arrives belongs to that view: it was still on screen, so nothing is unsaved', async () => {
    const store = await mount([viewOf(HELD)]);
    const read = await reload(store);
    await make(chart('new'));
    const { save } = store;
    let answer = () => {};
    const waits = new Promise<void>(done => { answer = done; });
    store.save = async (...args) => { const result = await save.apply(store, args); await waits; return result; };
    let saved!: ReturnType<SavedViews['saveAs']>;
    await step(() => { saved = views.saveAs({ name: 'Mine', kind: 'menu-view' }); });
    await read();
    expect([shownIds(), views.selected?.view.id, asksAbout()]).toEqual([['new'], 'view', ['held']]);
    await step(async () => { answer(); expect(await saved).toMatchObject({ ok: true }); });
    expect([shownIds(), views.selected?.view.name, views.unsavedPanels, storedIds(store)]).toEqual([['new'], 'Mine', null, ['held']]);
  });

  it.each(ARRIVALS)('after %s, a new view of panels nobody made is refused until the view has put its charts there, and then holds them (#4868)', async (_name, arrive) => {
    const store = await mount([viewOf(HELD)]);
    const read = await arrive(store);
    const sent: unknown[] = [];
    const { save } = store;
    store.save = async (...args) => { sent.push(args[0]); return save.apply(store, args); };
    await step(async () => { expect(await views.saveAs({ name: 'Mine', kind: 'menu-view' })).toMatchObject({ ok: false, code: 'blocked' }); });
    expect([sent, shownIds()]).toEqual([[], []]);
    await read();
    expect([shownIds(), views.selected?.view.id, views.unsavedPanels]).toEqual([['held'], 'view', null]);
    await step(async () => { expect(await views.saveAs({ name: 'Mine', kind: 'menu-view' })).toMatchObject({ ok: true }); });
    const { id } = views.selected!.view;
    expect([id === 'view', storedIds(store, id), storedIds(store)]).toEqual([false, ['held'], ['held']]);
  });

  it.each([
    ['the person opened the view again', () => open('view'), ['held']],
    ['the conditions changed', () => edit('2'), ['new']],
  ] as const)('a new view whose answer comes after %s takes nothing on the screen', async (_name, happen, shown) => {
    const store = await mount([viewOf(HELD)]);
    const read = await reload(store);
    const { save } = store;
    let answer = () => {};
    const waits = new Promise<void>(done => { answer = done; });
    store.save = async (...args) => { const result = await save.apply(store, args); await waits; return result; };
    let saved!: ReturnType<SavedViews['saveAs']>;
    const send = () => step(() => { saved = views.saveAs({ name: 'Mine', kind: 'menu-view' }); });
    if (_name === 'the person opened the view again') { await read(); await send(); await happen(); }
    else { await make(chart('new')); await send(); await happen(); await read(); }
    const before = [shownIds(), views.selected?.view.id ?? null, views.unsavedPanels];
    expect(before[0]).toEqual(shown);
    await step(async () => { answer(); expect(await saved).toMatchObject({ ok: true }); });
    expect([shownIds(), views.selected?.view.id ?? null, views.unsavedPanels]).toEqual(before);
  });

  it('after another Scope and back before any read, a chart made there stays, and saving over the view asks about the charts it no longer shows', async () => {
    const store = await mount([viewOf(HELD)]);
    const read = await otherScope(store);
    await go(() => { platform.setGlobal({ scopeId: 'MEM' }); });
    expect(shownIds()).toEqual([]);
    await make(chart('new'));
    await read();
    expect([shownIds(), views.selected?.view.id, views.unsavedPanels, asksAbout()]).toEqual([['new'], 'view', 'costly', ['held']]);
    expect([await overwrite(), storedIds(store)]).toEqual(['conflict', ['held']]);
  });

  it('after another Scope and back before any read, panels nobody touched give way to the view, and saving over it asks nothing', async () => {
    const store = await mount([viewOf(HELD)]);
    const read = await otherScope(store);
    await go(() => { platform.setGlobal({ scopeId: 'MEM' }); });
    await read();
    expect([shownIds(), views.unsavedPanels, asksAbout()]).toEqual([['held'], null, null]);
    expect([await overwrite(), storedIds(store)]).toEqual(['saved', ['held']]);
  });
});
