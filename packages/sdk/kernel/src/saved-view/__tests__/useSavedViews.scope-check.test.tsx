import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type PlatformAdapter, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels } from '../../index';
import { useHostPlatform, useSavedViewTableState, useSavedViews, type SavedViews } from '../../host';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSpace } from '../../testing';

// What a view hands to a screen part that is not ready yet waits for it; a Scope check that ends on the same screen leaves it waiting (#4612).
const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: [] };
const menu = (id: string, path: string, autoApplyDefault: boolean) => ({
  id, group: groupId('g'), primary: id === 'home', path, icon: House, label: { ko: id, en: id }, description: { ko: '', en: '' }, permission: 'platform:view' as const, requiresScope: false,
  context: { ...noContext, time: 'apply' as const }, query: { mode: 'apply' as const, ...(autoApplyDefault ? { autoApplyDefault: true as const } : {}) }, pageType: 'analysis' as const, pageKeys: [],
  features: { export: false, savedView: true, annotate: false, compare: false, board: false }, savedViewSupport: { ...support, menuId: id },
});
const registryOf = (autoApplyDefault: boolean) => createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [menu('home', '/', autoApplyDefault), menu('other', '/other', autoApplyDefault)],
});
const grouped: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:a', label: 'A', members: ['a'] }] } };
const panels: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'trend', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [{ key: 'room', dimension: 'room', shape: 'set' }] },
    { id: 'detail', source: { kind: 'declared', panel: 'detail' }, inputs: [{ key: 'room', from: 'trend.room', mode: 'hold', value: { shape: 'set', values: ['R1'] } }], outputs: [] },
  ],
};
const saved = testSavedView({ id: 'saved', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM', context: {}, page: [], chartOptions: {}, layout: null, panels, tables: { raw: grouped } });
const SELECTED = `platform:saved-view:main-selected:v2:${JSON.stringify(['u1', 'home'])}`;

let host: ReturnType<typeof useHostPlatform>;
let views: SavedViews;
let setReady: (ready: boolean) => void;
const tableGiven = vi.fn();
const panelsGiven = vi.fn();
let panelsViewId: string | undefined;

function Parts() {
  const [table, setTable] = useState<TableViewState>({});
  const [value, setPanels] = useState<MenuViewPanels | null>(null);
  useSavedViewTableState('raw', { value: table, basis: '[]', apply: next => { tableGiven(next); setTable(next); } });
  useSavedViewPanels({ value, onOpen: (next, viewId) => { panelsGiven(next); panelsViewId = viewId; if (next !== 'unreadable') setPanels(next); } });
  return null;
}
function Screen() {
  const [ready, update] = useState(false);
  setReady = update;
  host = useHostPlatform();
  views = useSavedViews();
  return ready ? <Parts /> : null;
}

type Verdict = 'valid' | 'forbidden' | 'unknown_scope' | 'error';
async function open({ defaults, autoApplyDefault = false }: { defaults?: Record<string, string>; autoApplyDefault?: boolean } = {}) {
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const answers: ((verdict: Verdict) => void)[] = [];
  const validateScope: PlatformAdapter['validateScope'] = () => new Promise((resolve, reject) => {
    answers.push(verdict => { if (verdict === 'error') reject(new Error('down')); else resolve({ status: verdict, grantedRooms: [] }); });
  });
  const registry = registryOf(autoApplyDefault);
  const store = createFakeSavedViewStore([saved], defaults);
  const tree = (now: { adapter?: PlatformAdapter; store?: typeof store } = {}) => <I18nProvider><PlatformProvider registry={registry} adapter={now.adapter ?? adapter} savedViews={now.store ?? store}><Screen /></PlatformProvider></I18nProvider>;
  const adapter = testAdapter({ validateScope });
  const { rerender } = render(tree());
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(host.scope.status).toBe('validating');
  const answer = async (verdict: Verdict) => {
    await act(async () => { answers.at(-1)!(verdict); });
    await waitFor(() => { expect(host.scope.status).toBe(verdict); expect(views.status).toBe('ready'); });
  };
  const swap = async (now: Parameters<typeof tree>[0]) => { await act(async () => { rerender(tree(now)); }); };
  return { store, answer, swap, validateScope };
}
const pick = async () => { await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); }); };

beforeEach(() => { window.sessionStorage.clear(); tableGiven.mockClear(); panelsGiven.mockClear(); panelsViewId = undefined; });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

it.each([false, true])('a view picked during the check reaches a table and panels that come up after it, once, and a save keeps them (the screen decides the entry: %s)', async autoApplyDefault => {
  const { store, answer } = await open({ autoApplyDefault });
  await pick();
  await answer('valid');
  act(() => setReady(true));
  expect(tableGiven).toHaveBeenCalledExactlyOnceWith(grouped);
  expect(panelsGiven).toHaveBeenCalledExactlyOnceWith(panels);
  // A screen keeps its panel arrangement and sizes under this id.
  expect(panelsViewId).toBe('saved');
  expect(views.state.modified).toBe(false);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(store.rows.get('saved')).toMatchObject({ version: 2, panels, tables: { raw: grouped } });
});

it('a personal default applied during the check reaches both', async () => {
  const { answer } = await open({ defaults: { 'u1:home': 'saved' } });
  await waitFor(() => expect(views.selected?.view.id).toBe('saved'));
  await answer('valid');
  act(() => setReady(true));
  expect(tableGiven).toHaveBeenCalledExactlyOnceWith(grouped);
  expect(panelsGiven).toHaveBeenCalledExactlyOnceWith(panels);
});

it('the view a reload restores during the check reaches the panels; tables keep the user preference', async () => {
  window.sessionStorage.setItem(SELECTED, 'saved');
  const { answer } = await open();
  await waitFor(() => expect(views.selected?.view.id).toBe('saved'));
  await answer('valid');
  act(() => setReady(true));
  expect(panelsGiven).toHaveBeenCalledExactlyOnceWith(panels);
  expect(tableGiven).not.toHaveBeenCalled();
});

it.each(['forbidden', 'unknown_scope', 'error'] as const)('a check that ends in %s leaves the view open and its values waiting for the same Scope to be confirmed', async verdict => {
  const { answer } = await open();
  await pick();
  await answer(verdict);
  expect(views.selected?.view.id).toBe('saved');
  act(() => host.retryScope());
  await answer('valid');
  act(() => setReady(true));
  expect(tableGiven).toHaveBeenCalledExactlyOnceWith(grouped);
  expect(panelsGiven).toHaveBeenCalledExactlyOnceWith(panels);
});

it.each(['another Scope', 'another Scope after a refusal', 'another menu'])('%s drops what waits, also on the way back', async change => {
  const { answer } = await open();
  await pick();
  await answer(change === 'another Scope after a refusal' ? 'forbidden' : 'valid');
  if (change === 'another menu') act(() => { host.navigate('/other?scopeId=MEM'); });
  else act(() => host.setGlobal({ scopeId: 'FAB' }));
  await waitFor(() => expect(change === 'another menu' ? host.route?.menu.id : host.global.scopeId).toBe(change === 'another menu' ? 'other' : 'FAB'));
  if (change === 'another menu') act(() => { host.navigate('/?scopeId=MEM'); });
  else act(() => host.setGlobal({ scopeId: 'MEM' }));
  await waitFor(() => { expect(host.route?.menu.id).toBe('home'); expect(host.global.scopeId).toBe('MEM'); });
  act(() => setReady(true));
  expect(tableGiven).not.toHaveBeenCalled();
});

it.each(['session', 'user', 'adapter', 'store'])('another %s drops what waits', async change => {
  const { answer, swap, validateScope } = await open();
  await pick();
  await answer('valid');
  if (change === 'store') await swap({ store: createFakeSavedViewStore([saved]) });
  else {
    const next = testAdapter({ validateScope });
    if (change !== 'adapter') {
      const session = { ...next.session(), ...(change === 'user' ? { user: { ...next.session().user, id: 'u2' } } : {}) };
      next.session = () => session;
    }
    await swap({ adapter: next });
  }
  act(() => setReady(true));
  expect(tableGiven).not.toHaveBeenCalled();
  expect(panelsGiven).not.toHaveBeenCalled();
});
