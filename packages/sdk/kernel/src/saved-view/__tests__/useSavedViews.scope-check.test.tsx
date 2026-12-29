import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type PlatformAdapter, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels } from '../../index';
import { useHostPlatform, useSavedViewTableState, useSavedViews, type SavedViews } from '../../host';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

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
let tableShown: TableViewState = {};
const panelsGiven = vi.fn();
let panelsViewId: string | undefined;

function Parts() {
  const [value, setPanels] = useState<MenuViewPanels | null>(null);
  tableShown = useSavedViewTableState('raw', { personal: {}, basis: '[]' }).shown;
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

beforeEach(() => { window.sessionStorage.clear(); tableShown = {}; panelsGiven.mockClear(); panelsViewId = undefined; });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

it.each([false, true])('a view picked during the check reaches a table and panels that come up after it, once, and a save keeps them (the screen decides the entry: %s)', async autoApplyDefault => {
  const { store, answer } = await open({ autoApplyDefault });
  await pick();
  await answer('valid');
  act(() => setReady(true));
  expect(tableShown).toEqual(grouped);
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
  expect(tableShown).toEqual(grouped);
  expect(panelsGiven).toHaveBeenCalledExactlyOnceWith(panels);
});

it('the view a reload restores during the check reaches both panels and tables (#4826)', async () => {
  window.sessionStorage.setItem(SELECTED, 'saved');
  const { answer } = await open();
  await waitFor(() => expect(views.selected?.view.id).toBe('saved'));
  await answer('valid');
  act(() => setReady(true));
  expect(panelsGiven).toHaveBeenCalledExactlyOnceWith(panels);
  expect(tableShown).toEqual(grouped);
});

it.each(['forbidden', 'unknown_scope', 'error'] as const)('a check that ends in %s leaves the view open and its values waiting for the same Scope to be confirmed', async verdict => {
  const { answer } = await open();
  await pick();
  await answer(verdict);
  expect(views.selected?.view.id).toBe('saved');
  act(() => host.retryScope());
  await answer('valid');
  act(() => setReady(true));
  expect(tableShown).toEqual(grouped);
  expect(panelsGiven).toHaveBeenCalledExactlyOnceWith(panels);
});

it.each(['another Scope', 'another Scope after a refusal', 'another menu'])('%s drops waiting panels and keeps or reacquires the opening on return', async change => {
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
  // Returning to the same menu & Scope restores the accepted view (O2/O3), while the old waiting delivery was dropped.
  expect(tableShown).toEqual(grouped);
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
  // O4: store replacement for the same person preserves the opening; user change drops it (O10); session/adapter renewal awaits reopen in P (C1).
  expect(tableShown).toEqual(change === 'store' ? grouped : {});
  expect(panelsGiven).not.toHaveBeenCalled();
});

it('C1: Scope change while list is held shows personal groups (P), lets personal edits survive, and Save As from P omits unmounted old-opening keys', async () => {
  const personalGroups: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:p', label: 'Personal', members: ['a'] }] } };
  const editedPersonal: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:pe', label: 'PersonalEdited', members: ['a'] }] } };
  const returnedGroups: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:ret', label: 'Returned', members: ['a'] }] } };
  const unmountedOld: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:u', label: 'UnmountedOld', members: ['z'] }] } };
  const viewWithUnmounted = testSavedView<'menu-view'>({
    id: 'saved', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: {}, page: [], chartOptions: {}, layout: null, panels: null,
    tables: { raw: grouped, unmounted: unmountedOld },
  });
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const store = createFakeSavedViewStore([viewWithUnmounted]);
  const origList = store.list.bind(store);
  let holdList = false;
  const listGates: (() => void)[] = [];
  store.list = async k => {
    if (holdList) await new Promise<void>(resolve => { listGates.push(resolve); });
    return origList(k);
  };
  let personal = personalGroups;
  let setPersonalState!: (v: TableViewState) => void;
  let editAction!: (v: TableViewState) => void;
  let latestInView = false;
  function C1Screen() {
    const [p, setP] = useState(personalGroups);
    setPersonalState = next => { personal = next; setP(next); };
    host = useHostPlatform();
    views = useSavedViews();
    const t = useSavedViewTableState('raw', { personal: p, basis: '[]' });
    tableShown = t.shown;
    latestInView = t.inView;
    editAction = v => { if (!t.edit(v)) setPersonalState(v); };
    return null;
  }
  render(<I18nProvider><PlatformProvider registry={registryOf(false)} adapter={testAdapter()} savedViews={store}><C1Screen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await pick();
  expect(tableShown).toEqual(grouped);
  expect(latestInView).toBe(true);

  // Switch Scope to FAB while list read is held -> must immediately be P (personal groups), not old MEM opening.
  holdList = true;
  store.rows.set('saved', testSavedView({
    id: 'saved', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM', version: 2,
    context: {}, page: [], chartOptions: {}, layout: null, panels: null,
    tables: { raw: returnedGroups },
  }));
  act(() => host.setGlobal({ scopeId: 'FAB' }));
  await waitFor(() => expect(host.global.scopeId).toBe('FAB'));
  expect(latestInView).toBe(false);
  expect(tableShown).toEqual(personalGroups);

  // Edit in P goes to personal preferences and survives.
  act(() => editAction(editedPersonal));
  expect(personal).toEqual(editedPersonal);
  expect(tableShown).toEqual(editedPersonal);

  // Save As from P stores screen's personal groups and copies no unmounted keys from the old opening.
  await act(async () => {
    const res = await views.saveAs({ kind: 'menu-view', name: 'FromPScope' });
    expect(res).toMatchObject({ ok: true, value: { view: { tables: { raw: editedPersonal } } } });
    if (res.ok && res.value.view.kind === 'menu-view') {
      expect(res.value.view.tables).not.toHaveProperty('unmounted');
    }
  });

  // Clean up held list gates and verify personal edit remained in personal state.
  holdList = false;
  await act(async () => { while (listGates.length) listGates.shift()!(); });
  expect(personal).toEqual(editedPersonal);
});

it('C1: same-Scope session renewal is P while awaiting reopening, personal edit does not overtake reopens(), and held renewal Save As uses P', async () => {
  const personalGroups: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:p', label: 'Personal', members: ['a'] }] } };
  const editedPersonal: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:pe', label: 'PersonalEdited', members: ['a'] }] } };
  const unmountedOld: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:u', label: 'UnmountedOld', members: ['z'] }] } };
  const viewWithUnmounted = testSavedView({
    id: 'saved', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: {}, page: [], chartOptions: {}, layout: null, panels,
    tables: { raw: grouped, unmounted: unmountedOld },
  });
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const store = createFakeSavedViewStore([viewWithUnmounted]);
  const origList = store.list.bind(store);
  let holdList = false;
  const listGates: (() => void)[] = [];
  store.list = async k => {
    if (holdList) await new Promise<void>(resolve => { listGates.push(resolve); });
    return origList(k);
  };
  let setPersonalState!: (v: TableViewState) => void;
  let editAction!: (v: TableViewState) => void;
  let editPanels!: (next: MenuViewPanels) => void;
  let latestInView = false;
  function C1RenewalScreen() {
    const [p, setP] = useState(personalGroups);
    const [panelVal, setPanelVal] = useState<MenuViewPanels | null>(null);
    const [panelLifetime, setPanelLifetime] = useState(() => ({}));
    const [panelUnsaved, setPanelUnsaved] = useState<'costly' | null>(null);
    setPersonalState = setP;
    editPanels = next => { setPanelVal(next); setPanelUnsaved('costly'); };
    host = useHostPlatform();
    views = useSavedViews();
    const t = useSavedViewTableState('raw', { personal: p, basis: '[]' });
    useSavedViewPanels({
      value: panelVal,
      lifetime: panelLifetime,
      unsaved: panelUnsaved,
      onOpen: next => {
        if (next !== 'unreadable') {
          setPanelVal(next);
          setPanelLifetime({});
          setPanelUnsaved(null);
        }
      },
    });
    tableShown = t.shown;
    latestInView = t.inView;
    editAction = v => { if (!t.edit(v)) setPersonalState(v); };
    return null;
  }
  const reg = registryOf(false);
  const listeners = new Set<() => void>();
  let currentSession = testSession(['platform:view']);
  const adapter = testAdapter({
    session: () => currentSession,
    subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
  });
  render(<I18nProvider><PlatformProvider registry={reg} adapter={adapter} savedViews={store}><C1RenewalScreen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await pick();
  expect(tableShown).toEqual(grouped);
  expect(latestInView).toBe(true);

  // Renew session while list is held -> must be P (personalGroups), not old revision's opening.
  holdList = true;
  await act(async () => {
    currentSession = testSession(['platform:view']);
    listeners.forEach(l => l());
  });
  expect(latestInView).toBe(false);
  expect(tableShown).toEqual(personalGroups);

  // Personal edit in P while renewal list is held.
  act(() => editAction(editedPersonal));
  expect(tableShown).toEqual(editedPersonal);

  // New panel work makes reopens() hold back automatic handoff when list arrives.
  act(() => editPanels({ version: 1, instances: [{ id: 'new', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] }] }));
  holdList = false;
  await act(async () => { while (listGates.length) listGates.shift()!(); });
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(views.awaitsReopening()).toBe(true);
  expect(latestInView).toBe(false);
  expect(tableShown).toEqual(editedPersonal);

  // Save As while renewal is held uses P (editedPersonal) and copies no unmounted keys from old opening.
  await act(async () => {
    const res = await views.saveAs({ kind: 'menu-view', name: 'HeldRenewalSaveAs' });
    expect(res).toMatchObject({ ok: true, value: { view: { tables: { raw: editedPersonal } } } });
    if (res.ok && res.value.view.kind === 'menu-view') {
      expect(res.value.view.tables).not.toHaveProperty('unmounted');
    }
  });
});

it('C1: entering by address to another view of the same Scope while list is still read stays P and never shows old view groups', async () => {
  const personalGroups: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:p', label: 'Personal', members: ['a'] }] } };
  const viewBGroups: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:b', label: 'ViewB', members: ['a'] }] } };
  const viewB = testSavedView({
    id: 'view-b', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: {}, page: [], chartOptions: {}, layout: null, panels: null,
    tables: { raw: viewBGroups },
  });
  const viewA = testSavedView({
    id: 'saved', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: {}, page: [], chartOptions: {}, layout: null, panels: null,
    tables: { raw: grouped },
  });
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const store = createFakeSavedViewStore([viewA, viewB]);
  const origList = store.list.bind(store);
  let holdList = false;
  const listGates: (() => void)[] = [];
  store.list = async k => {
    if (holdList) await new Promise<void>(resolve => { listGates.push(resolve); });
    return origList(k);
  };
  let latestInView = false;
  function C1AddressScreen() {
    host = useHostPlatform();
    views = useSavedViews();
    const t = useSavedViewTableState('raw', { personal: personalGroups, basis: '[]' });
    tableShown = t.shown;
    latestInView = t.inView;
    return null;
  }
  render(<I18nProvider><PlatformProvider registry={registryOf(false)} adapter={testAdapter()} savedViews={store}><C1AddressScreen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await pick();
  expect(tableShown).toEqual(grouped);

  // Leave to /other, set selected ID to view-b, hold list, and return to /?scopeId=MEM.
  act(() => { host.navigate('/other?scopeId=MEM'); });
  await waitFor(() => expect(host.route?.menu.id).toBe('other'));
  window.sessionStorage.setItem(SELECTED, 'view-b');
  holdList = true;
  act(() => { host.navigate('/?scopeId=MEM'); });
  await waitFor(() => expect(host.route?.menu.id).toBe('home'));
  // While list is still reading for view-b, table must NOT present view A's groups as view-b's.
  expect(latestInView).toBe(false);
  expect(tableShown).toEqual(personalGroups);

  // Once list resolves, view-b is accepted and its groups appear.
  holdList = false;
  await act(async () => { while (listGates.length) listGates.shift()!(); });
  await waitFor(() => expect(tableShown).toEqual(viewBGroups));
});

// C2 (#4745): waiting for a list read belongs to the controller across generations on the same screen, and settles when reading stops.
it('C2: a save waiting on a held list read survives a same-Scope validating -> valid transition with a condition set and resolves once', async () => {
  const condSet = testSavedView({ id: 'cs1', kind: 'condition-set', name: '조건 세트', context: {} });
  window.history.replaceState(null, '', '/?scopeId=MEM');
  let resolveScope: ((v: { status: 'valid'; grantedRooms: string[] }) => void) | null = null;
  const validateScope: PlatformAdapter['validateScope'] = () => new Promise(resolve => { resolveScope = resolve; });
  const reg = registryOf(false);
  const store = createFakeSavedViewStore([condSet]);
  const origList = store.list.bind(store);
  let holdList = false;
  const listGates: (() => void)[] = [];
  store.list = async key => {
    if (holdList) await new Promise<void>(resolve => { listGates.push(resolve); });
    return origList(key);
  };
  const sent: number[] = [];
  const origUpdate = store.update.bind(store);
  store.update = async (id, patch, opts) => {
    sent.push(opts.expectedVersion);
    return origUpdate(id, patch, opts);
  };
  const adapter = testAdapter({ validateScope });
  render(<I18nProvider><PlatformProvider registry={reg} adapter={adapter} savedViews={store}><Screen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(host.scope.status).toBe('validating');
  await act(async () => { expect(await views.select('cs1')).toMatchObject({ ok: true }); });

  // Another client writes v2; conflict on v1 while list refresh is held.
  store.rows.set('cs1', testSavedView({ id: 'cs1', kind: 'condition-set', name: '조건 세트', version: 2, context: { roomNames: ['ETCH'] } }));
  holdList = true;
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, reason: 'conflict' }); });
  expect(sent).toEqual([1]);

  // Press save again while list is held -> waiting promise.
  const over = views.startSave().overwrite();
  expect(over.waiting).not.toBeNull();
  let settled: Awaited<NonNullable<typeof over.waiting>> | null = null;
  const waiter = over.waiting!.then(next => { settled = next; return next; });

  // Same-Scope validating -> valid advances `gen` while keeping `screen`.
  await act(async () => { resolveScope!({ status: 'valid', grantedRooms: [] }); });
  await waitFor(() => expect(host.scope.status).toBe('valid'));
  expect(settled).toBeNull();

  // Release all held list reads: waiter must resolve once with v2 newerCopy and no recursion error.
  holdList = false;
  await act(async () => { while (listGates.length) listGates.shift()!(); });
  const next = await waiter;
  expect(next.refused).toBeNull();
  expect(next.loss?.newerCopy?.version).toBe(2);
  expect(sent).toEqual([1]);
});

it('C2: a save waiting on a held list read settles immediately with list-unread when the last reader unmounts', async () => {
  const condSet = testSavedView({ id: 'cs1', kind: 'condition-set', name: '조건 세트', context: {} });
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const reg = registryOf(true);
  const store = createFakeSavedViewStore([condSet]);
  const origList = store.list.bind(store);
  let holdList = false;
  const listGates: (() => void)[] = [];
  store.list = async key => {
    if (holdList) await new Promise<void>(resolve => { listGates.push(resolve); });
    return origList(key);
  };
  let setShowPicker!: (show: boolean) => void;
  let capturedViews!: SavedViews;
  function Picker() {
    capturedViews = useSavedViews();
    return null;
  }
  function Host() {
    const [show, setShow] = useState(true);
    setShowPicker = setShow;
    return show ? <Picker /> : null;
  }
  const sess = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => sess });
  render(<I18nProvider><PlatformProvider registry={reg} adapter={adapter} savedViews={store}><Host /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(capturedViews.status).toBe('ready'));
  await act(async () => { expect(await capturedViews.select('cs1')).toMatchObject({ ok: true }); });

  store.rows.set('cs1', testSavedView({ id: 'cs1', kind: 'condition-set', name: '조건 세트', version: 2, context: { roomNames: ['ETCH'] } }));
  holdList = true;
  await act(async () => { expect(await capturedViews.saveToSelected()).toMatchObject({ ok: false, reason: 'conflict' }); });
  const over = capturedViews.startSave().overwrite();
  expect(over.waiting).not.toBeNull();

  // Unmount the last reader while list is still held: waiter must settle immediately with list-unread.
  act(() => { setShowPicker(false); });
  const result = await Promise.race([
    over.waiting!.then(next => next.refused),
    new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 200)),
  ]);
  expect(result).toMatchObject({ ok: false, reason: 'unavailable', code: 'list-unread' });
  holdList = false;
  while (listGates.length) listGates.shift()!();
});

it('C2: a save waiting on a held list read survives a cancelled-and-replaced read and wakes when the newer read finishes', async () => {
  const condSet = testSavedView({ id: 'cs1', kind: 'condition-set', name: '조건 세트', context: {} });
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const reg = registryOf(false);
  const store = createFakeSavedViewStore([condSet]);
  const origList = store.list.bind(store);
  let holdList = false;
  const listGates: (() => void)[] = [];
  store.list = async key => {
    if (holdList) await new Promise<void>(resolve => { listGates.push(resolve); });
    return origList(key);
  };
  const adapter = testAdapter();
  render(<I18nProvider><PlatformProvider registry={reg} adapter={adapter} savedViews={store}><Screen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('cs1')).toMatchObject({ ok: true }); });

  store.rows.set('cs1', testSavedView({ id: 'cs1', kind: 'condition-set', name: '조건 세트', version: 2, context: { roomNames: ['ETCH'] } }));
  holdList = true;
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, reason: 'conflict' }); });
  const over = views.startSave().overwrite();
  expect(over.waiting).not.toBeNull();
  let settled: Awaited<NonNullable<typeof over.waiting>> | null = null;
  const waiter = over.waiting!.then(next => { settled = next; return next; });

  // Cancel first read and start a replacement read with v3.
  const firstBatch = listGates.splice(0);
  store.rows.set('cs1', testSavedView({ id: 'cs1', kind: 'condition-set', name: '조건 세트', version: 3, context: { roomNames: ['DIFF'] } }));
  act(() => { views.refresh(); });
  // Resolving the cancelled first read must not wake the waiter.
  await act(async () => { for (const release of firstBatch) release(); });
  expect(settled).toBeNull();

  // Resolving the replacement read wakes the waiter with v3.
  holdList = false;
  await act(async () => { while (listGates.length) listGates.shift()!(); });
  const next = await waiter;
  expect(next.loss?.newerCopy?.version).toBe(3);
});
