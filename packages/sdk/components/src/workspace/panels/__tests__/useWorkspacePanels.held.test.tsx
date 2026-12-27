// @vitest-environment jsdom
// What the hook does with held equipment until this session confirms it (#4746). Real saved views, real tabs, one host that answers when told.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, PortError, spaceId, type MenuViewPanels, type PanelInstance, type PlatformAdapter } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { useMainTabOptional } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { panelSlots } from '../model';
import { useWorkspacePanels, type WorkspacePanels } from '../useWorkspacePanels';

const RULES = panelSlots({
  source: { panel: 'bars', reserved: 'held-source' },
  keep: { query: 'all', depth: 'all' },
  panels: { bars: {}, table: { beside: 'table-held', role: { depth: 2, slot: 'table-role' }, inputs: { eq: { dimension: 'equipmentId', shape: 'set' } } } },
});
const permission = menuPermission('analytics:view');
const endpoint = defineEndpoint<Record<string, never>, string>({ id: 'demo.main', menuId: 'demo', permission, requiresScope: true, paramKeys: {}, kinds: [], mergeTimeDomain: false, context: { time: 'apply' } });
const query = { context: ['scopeId' as const, 'time' as const], page: [] };
const registry = createRegistry({
  permissions: [permission], spaces: [testSpace({ homeMenuId: 'demo' })],
  groups: [{ id: groupId('demo'), label: { ko: '데모', en: 'Demo' }, icon: (() => null) as never, space: spaceId('mars') }],
  menus: [testMenu({
    id: 'demo', path: '/demo', group: groupId('demo'), permission, requiresScope: true,
    context: contextCapabilities(endpoint.context), query: { mode: 'apply', autoApplyDefault: true }, features: { ...NO_FEATURES, savedView: true }, pageKeys: ['eq'], repeatedPageKeys: ['eq'], contextResetKeys: ['eq'],
    savedViewSupport: { menuId: 'demo', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['eq'] },
    panels: [
      { id: 'bars', title: { ko: '막대', en: 'Bars' }, grain: 'item', endpoints: [endpoint], displayInputs: {}, queryInputs: query, outputs: [{ key: 'eq', action: 'select', selection: { dimension: 'equipmentId', shape: 'set', label: { ko: '설비', en: 'Equipment' } } }] },
      { id: 'table', title: { ko: '표', en: 'Table' }, grain: 'item', endpoints: [endpoint], displayInputs: {}, queryInputs: { ...query, page: [{ key: 'eq', selection: 'filter' as const }] }, outputs: [] },
    ],
  }), testMenu({ id: 'other', path: '/other', group: groupId('demo'), permission, primary: false })],
});
const SOURCE: PanelInstance = { id: 'held-source', source: { kind: 'declared', panel: 'bars' }, inputs: [], outputs: [{ key: 'eq', dimension: 'equipmentId', shape: 'set' }] };
const TABLE: PanelInstance = { id: 'table', source: { kind: 'declared', panel: 'table' }, inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'hold', value: { shape: 'set', values: ['EQ-HELD-B', 'EQ-HELD-A'] } }], outputs: [] };
const GRAPH: MenuViewPanels = { version: 1, instances: [SOURCE, TABLE] };

type Answer = Readonly<Record<string, 'ok' | 'forbidden' | 'not_found'>> | Error;
const OK: Answer = { 'EQ-HELD-A': 'ok', 'EQ-HELD-B': 'ok' }, PART: Answer = { 'EQ-HELD-A': 'ok', 'EQ-HELD-B': 'forbidden' };
let asked: { readonly scopeId: string; readonly answer: (answer: Answer) => Promise<void> }[];
let root: Root, host: HTMLDivElement;
let panels: WorkspacePanels<undefined>, views: SavedViews, platform: ReturnType<typeof usePlatform>, tabs: ReturnType<typeof useMainTabOptional>;
let renew: () => Promise<void>;
/** Everything any render gave to a reader, so one leaking render in between is seen too. */
let given: string;

function Harness({ depth }: { depth: number }) {
  platform = usePlatform();
  views = useSavedViews();
  panels = useWorkspacePanels(RULES, { depth });
  // The last four are all a copied link is built from (`ShareControl`).
  given += JSON.stringify([panels.open, panels.graph, panels.selection, panels.settings('table'), views.saveBlocked, platform.url, platform.page, platform.global, window.location.href]);
  return null;
}
function Tabbed(props: { depth: number }) {
  tabs = useMainTabOptional();
  return usePlatform().route?.menu.id === 'other' ? null : <Harness key={tabs?.screenKey} {...props} />;
}
const BASE = '/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00';
async function mount(savedScopeId?: string, graph: MenuViewPanels = GRAPH) {
  window.history.replaceState(null, '', BASE);
  const session = testSession(['analytics:view']), listeners = new Set<() => void>();
  const resolveSelection: PlatformAdapter['resolveSelection'] = ({ scopeId, ids }) => new Promise((resolve, reject) => {
    asked.push({ scopeId, answer: answer => act(async () => {
      if (answer instanceof Error) reject(answer);
      else resolve({ items: ids.map(id => answer[id] === 'ok'
        ? { id, status: 'ok' as const, summary: { equipmentId: id, room: 'R1', axes: {} } }
        : { id, status: answer[id] === 'forbidden' ? 'forbidden' as const : 'not_found' as const }) });
    }) });
  });
  const adapter = testAdapter({ session: () => session, resolveSelection, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  renew = () => act(async () => { listeners.forEach(listener => listener()); });
  const view = testSavedView({ id: 'view', kind: 'menu-view', menuId: 'demo', menuSchemaVersion: 1, context: { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' }, page: [], chartOptions: {}, layout: null, panels: graph, ...(savedScopeId && { savedScopeId }) });
  const store = createFakeSavedViewStore([view]);
  const draw = (depth: number) => act(async () => root.render(
    <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Tabbed depth={depth} /></PlatformProvider></I18nProvider>));
  await draw(1);
  return draw;
}
const openView = () => act(async () => { expect(await views.select('view')).toMatchObject({ ok: true }); });
const last = () => asked.at(-1)!;
const table = () => panels.open.find(({ slot }) => slot === 'table');
const values = () => table()?.instance.inputs.flatMap(input => input.mode === 'hold' && input.value.shape === 'set' ? input.value.values : []);
const reasons = () => views.saveBlocked.map(reason => typeof reason === 'string' ? reason : reason.ko);
const seen = () => ({ problem: table()?.problem, values: values(), modified: views.state.modified, unsaved: views.unsavedPanels, blocked: views.saveBlocked.length });
const HIDDEN = { values: [], modified: false, unsaved: null, blocked: 1 };
const SHOWN = { problem: null, values: ['EQ-HELD-B', 'EQ-HELD-A'], modified: false, unsaved: null, blocked: 0 };
async function savedNow() {
  let graph: MenuViewPanels | null | undefined;
  await act(async () => {
    const saved = await views.saveAs({ name: 'now', kind: 'menu-view' });
    expect(saved).toMatchObject({ ok: true });
    if (saved.ok && saved.value.view.kind === 'menu-view') graph = saved.value.view.panels;
  });
  return graph;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  asked = []; given = '';
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('an opened view gives nothing of its held equipment until it is confirmed, is not modified by that, and is then saved whole', async () => {
  await mount();
  await openView();
  expect(seen()).toEqual({ ...HIDDEN, problem: 'checking' });
  expect(reasons()).toEqual(['유지한 설비를 확인하는 중이라 아직 저장할 수 없습니다.']);
  await act(async () => { expect(await views.saveAs({ name: 'early', kind: 'menu-view' })).toMatchObject({ ok: false, code: 'blocked' }); });
  expect(given).not.toContain('EQ-HELD');
  await last().answer(OK);
  expect(seen()).toEqual(SHOWN);
  expect(await savedNow()).toEqual(GRAPH);
});

it('keeps only what is confirmed when the person asks for it, and never says which was refused', async () => {
  await mount();
  await openView();
  await last().answer(PART);
  expect(seen()).toEqual({ ...HIDDEN, problem: 'unconfirmed' });
  expect(table()?.confirmAction).toBe('keepConfirmed');
  expect(reasons()).toEqual(['확인할 수 없는 설비를 유지하는 패널이 있어 저장할 수 없습니다. 패널에서 «확인된 설비만 유지»를 누르거나, 따라가기로 바꾸거나 패널을 닫으세요.']);
  expect(given).not.toContain('EQ-HELD');
  await act(async () => panels.keepConfirmed('table'));
  expect(views.state.modified).toBe(true);
  await last().answer({ 'EQ-HELD-A': 'ok' });
  expect(seen()).toEqual({ problem: null, values: ['EQ-HELD-A'], modified: true, unsaved: 'easy', blocked: 0 });
  expect(given).not.toContain('EQ-HELD-B');
  expect((await savedNow())?.instances.find(({ id }) => id === 'table')?.inputs).toEqual([{ ...TABLE.inputs[0], value: { shape: 'set', values: ['EQ-HELD-A'] } }]);
});

it('offers no narrowing when nothing is confirmed, and following or closing the panel frees the save', async () => {
  await mount();
  await openView();
  await last().answer({});
  expect(table()).toMatchObject({ problem: 'unconfirmed', confirmAction: null });
  expect(reasons()).toEqual(['확인할 수 없는 설비를 유지하는 패널이 있어 저장할 수 없습니다. 따라가기로 바꾸거나 패널을 닫으세요.']);
  await act(async () => panels.keepConfirmed('table'));
  expect(seen()).toEqual({ ...HIDDEN, problem: 'unconfirmed' });
  await act(async () => panels.follow('table'));
  expect([table()?.problem, views.saveBlocked]).toEqual([null, []]);
  expect(JSON.stringify(await savedNow())).not.toContain('EQ-HELD');
  expect(given).not.toContain('EQ-HELD');
});

it('asks again after a failed check', async () => {
  await mount();
  await openView();
  await last().answer(new Error('offline'));
  expect(seen()).toEqual({ ...HIDDEN, problem: 'checkFailed' });
  expect(table()?.confirmAction).toBe('retry');
  const before = asked.length;
  await act(async () => panels.retryConfirm());
  expect([asked.length, table()?.problem]).toEqual([before + 1, 'checking']);
  await last().answer(OK);
  expect(seen()).toEqual(SHOWN);
});

it('does not advise asking again when that cannot change the answer', async () => {
  await mount();
  await openView();
  await last().answer(new PortError('scope_forbidden', 'refused'));
  expect(table()).toMatchObject({ problem: 'checkFailed', confirmAction: null });
  expect(reasons()).toEqual(['유지한 설비를 확인하지 못해 저장할 수 없습니다. 따라가기로 바꾸거나 패널을 닫으세요.']);
});

it('holds back equipment whose stored publisher names a dimension the menu no longer uses, on the screen and in both ways to save', async () => {
  await mount(undefined, { version: 1, instances: [{ ...SOURCE, outputs: [{ key: 'eq', dimension: 'stale-equipment', shape: 'set' }] }, TABLE] });
  await openView();
  expect(table()?.problem).toBe('unreadable');
  await last().answer({});
  expect(reasons()).toEqual(['확인할 수 없는 설비를 유지하는 패널이 있어 저장할 수 없습니다. 따라가기로 바꾸거나 패널을 닫으세요.']);
  await act(async () => { expect(await views.saveAs({ name: 'copy', kind: 'menu-view' })).toMatchObject({ ok: false, code: 'blocked' }); });
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, code: 'blocked' }); });
  expect(given).not.toContain('EQ-HELD');
});

it('a renewed session starts without the earlier answer, and a late one of the earlier session changes nothing', async () => {
  await mount();
  await openView();
  const early = last();
  await renew();
  given = '';
  await early.answer(OK);
  expect(last()).not.toBe(early);
  expect(given).not.toContain('EQ-HELD');
  await last().answer(PART);
  expect(seen()).toEqual({ ...HIDDEN, problem: 'unconfirmed' });
  expect(given).not.toContain('EQ-HELD');
});

it('equipment confirmed before a renewal is not given after it until it is confirmed again', async () => {
  await mount();
  await openView();
  await last().answer(OK);
  expect(seen()).toEqual(SHOWN);
  given = '';
  const before = asked.length;
  await renew();
  expect(asked.length).toBeGreaterThan(before);
  expect(given).not.toContain('EQ-HELD');
  await last().answer(OK);
  expect(seen()).toEqual(SHOWN);
});

it('another Scope is not asked about equipment a view of the first Scope holds', async () => {
  await mount('MEM');
  await openView();
  await last().answer(OK);
  given = '';
  await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
  expect(given).not.toContain('EQ-HELD');
  expect(asked.some(({ scopeId }) => scopeId === 'MEM2')).toBe(false);
});

it('a view that does not say its Scope is asked about anew in another Scope, without the first answer', async () => {
  await mount();
  await openView();
  await last().answer(OK);
  given = '';
  await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
  expect(last().scopeId).toBe('MEM2');
  expect(given).not.toContain('EQ-HELD');
  await last().answer({});
  expect(given).not.toContain('EQ-HELD');
});

it('equipment confirmed in a Scope is not given on the return to it until it is confirmed again', async () => {
  await mount();
  await openView();
  await last().answer(OK);
  await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
  await last().answer({});
  given = '';
  const before = asked.length;
  await act(async () => platform.setGlobal({ scopeId: 'MEM' }));
  expect(asked.length).toBe(before + 1);
  expect(given).not.toContain('EQ-HELD');
});

it('a hidden tab comes back with the panel, asking nothing again while the session is the same', async () => {
  await mount();
  await openView();
  await last().answer(OK);
  const from = tabs!.tab!, address = window.location.pathname + window.location.search;
  await act(async () => { tabs!.activate('b', '/mars/other?v=1&scopeId=MEM', []); });
  await act(async () => { tabs!.activate(from, address, []); });
  expect(values()).toEqual(['EQ-HELD-B', 'EQ-HELD-A']);
  expect(table()?.problem).toBeNull();
});

it('a tab hidden during a renewal gives nothing on return until it is confirmed again', async () => {
  await mount();
  await openView();
  await last().answer(OK);
  const from = tabs!.tab!, address = window.location.pathname + window.location.search;
  await act(async () => { tabs!.activate('b', '/mars/other?v=1&scopeId=MEM', []); });
  await renew();
  given = '';
  await act(async () => { tabs!.activate(from, address, []); });
  expect(given).not.toContain('EQ-HELD');
});

it('says where to go when only a panel this step does not show holds unconfirmed equipment', async () => {
  const draw = await mount();
  await openView();
  await last().answer({});
  await draw(2);
  expect(panels.open.map(({ slot, problem }) => [slot, problem])).toEqual([['table-role', null]]);
  expect(reasons()).toEqual(['지금 보이지 않는 패널이 확인할 수 없는 설비를 유지하고 있어 저장할 수 없습니다. 그 패널이 보이는 단계에서 따라가기로 바꾸거나 닫으세요.']);
  expect(given).not.toContain('EQ-HELD');
  await draw(1);
  expect(table()?.problem).toBe('unconfirmed');
});
