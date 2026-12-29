import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { defineEndpoint, buildQuery, emptyGlobal, type Pair, type QueryHistoryEntry, type QueryHistoryStore, groupId, spaceId } from '@ap/contracts';
import { useLayoutEffect, useState } from 'react';
import { useMenuQuery } from '../query';
import { PaneQueryDraftProvider, PaneScreenProvider, type PaneScreen, PlatformProvider, useHostPlatform } from '../../platform/platform';
import { useSubscribeScreen } from '../../platform/subscriptions';
import { canonicalHistoryQuery, useQueryHistory } from '../query-history';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testSession, testSpace } from '../../testing';
import { I18nProvider } from '../../i18n';
import { at } from '../../test-support';

const menu = { id: 'home', group: groupId('overview'), primary: true, path: '/', icon: House, label: { ko: '조회', en: 'Query' }, description: { ko: '', en: '' }, permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, pageType: 'analysis' as const, features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: ['filter', 'page'], contextResetKeys: ['page'], query: { mode: 'apply' as const } };
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }], menus: [menu] });
const global = { ...emptyGlobal, from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const entry = (query = buildQuery(global, [['filter', 'old']])): QueryHistoryEntry => ({ id: 'one', query, schemaVersion: 1, count: 1, lastAppliedAt: 1 });
const endpoint = defineEndpoint<{}, null>({ id: 'fixture.history', menuId: 'home', permission: 'platform:view', requiresScope: false, context: { time: 'apply' }, paramKeys: {}, kinds: [], mergeTimeDomain: false });
let history: ReturnType<typeof useQueryHistory>;
let screen: ReturnType<typeof useHostPlatform>;
function Probe() { history = useQueryHistory(); screen = useHostPlatform(); useMenuQuery(endpoint, {}); return <p>{history.entries.map(e => e.status === 'ready' ? e.candidate.page.map(p => p[1]).join() : e.status).join()}</p>; }
function mount(entries: QueryHistoryEntry[], url = '/', chosen = registry) {
  window.history.replaceState(null, '', url);
  const session = testSession(['platform:view']);
  const store: QueryHistoryStore = { list: vi.fn(async () => entries), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const send = vi.fn(async () => ({ outcome: 'empty' as const, data: null, assessments: [], trust: null, correlationId: 'test' }));
  const adapter = testAdapter({ session: () => session, menuQuery: send });
  const view = render(<I18nProvider><PlatformProvider registry={chosen} adapter={adapter} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  return { store, adapter, view, send };
}
afterEach(cleanup);

const basisPage: Pair[] = [['page', 'PHOTO'], ['basis', 'alt']];
function basisRegistry(isBasisAvailable: () => boolean) {
  return createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{
    ...menu, pageKeys: [...menu.pageKeys, 'basis'], contextResetKeys: [...menu.contextResetKeys, 'basis'],
    drill: { levels: [{ key: 'page', label: menu.label, basisKey: 'basis', bases: [{ id: 'alt', label: 'Alternative' }] }], isBasisAvailable },
  }] });
}

it('rejects a recent query whose basis is no longer available and never records it', async () => {
  const { store, send, view } = mount([entry(buildQuery(global, basisPage))], '/', basisRegistry(() => false));
  await waitFor(() => expect(['ready', 'unavailable']).toContain(history.entries[0]?.status));
  const row = at(history.entries, 0);
  let restored = false;
  await act(async () => {
    restored = await history.restore(row);
    if (restored) screen.queryDraft.apply();
  });
  expect(store.record).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(row).toMatchObject({ status: 'unavailable', reason: 'invalid' });
  expect(restored).toBe(false);
  expect(view.container.textContent).not.toContain('alt');
});

it('validates a restored draft basis again on Apply', async () => {
  let available = true;
  const { store, send } = mount([entry(buildQuery(global, basisPage))], '/', basisRegistry(() => available));
  await waitFor(() => expect(screen.queryDraft.draft.page).toContainEqual(['basis', 'alt']));
  available = false;
  await act(async () => { screen.queryDraft.apply(); });
  expect(store.record).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(window.location.search).toBe('');
});

it('does not record a pane Apply whose basis is rejected when the address is acknowledged', async () => {
  let available = true;
  const chosen = basisRegistry(() => available);
  const store = { list: vi.fn(async () => []), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const changed = vi.fn<(value: PaneScreen, how: 'push' | 'replace') => void>();
  let echo!: (value: PaneScreen) => void;
  function Pane() {
    const [value, setValue] = useState<PaneScreen>({ menuId: 'home', params: {}, query: buildQuery(global) });
    useLayoutEffect(() => { echo = setValue; }, []);
    return <PaneQueryDraftProvider screens={{ one: value }}><PaneScreenProvider paneId="one" screen={value} onChange={changed} onLeave={() => {}}><Probe /></PaneScreenProvider></PaneQueryDraftProvider>;
  }
  window.history.replaceState(null, '', '/');
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} queryHistory={store}><Pane /></PlatformProvider></I18nProvider>);
  act(() => { screen.queryDraft.setDraftPage({ page: 'PHOTO', basis: 'alt' }); screen.queryDraft.apply(); });
  expect(changed.mock.calls[0]?.[1]).toBe('push');
  available = false;
  await act(async () => { echo(at(changed.mock.calls, 0)[0]); });
  expect(store.record).not.toHaveBeenCalled();
  expect(changed.mock.calls[1]?.[1]).toBe('replace');
});
it('restores newest bare-route history only to draft and records once after explicit Apply acknowledgement', async () => {
  const { store, send } = mount([entry()]);
  await waitFor(() => expect(screen.queryDraft.draft.page).toEqual([['filter', 'old']]));
  expect(screen.global.from).toBeNull();
  expect(screen.page).toEqual([]);
  expect(window.location.search).toBe('');
  expect(store.record).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  act(() => screen.queryDraft.apply());
  await waitFor(() => expect(store.record).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.record).toHaveBeenCalledWith({ userId: screen.user.id, menuId: 'home', scopeId: null }, expect.objectContaining({ count: 1, query: buildQuery(global, [['filter', 'old']]) }));
});

it.each(['recent restore', 'direct edit'])('pushes and records a no-bases drill gap after %s while blocking analysis', async source => {
  const chosen = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{
    ...menu, contextResetKeys: ['filter', 'page'], drill: { levels: [{ key: 'filter', label: menu.label }, { key: 'page', label: menu.label }] },
  }] });
  const query = '?v=1&from=2026-09-01T00%3A00%3A00&to=2026-09-02T00%3A00%3A00&page=PHOTO';
  const fromHistory = source === 'recent restore';
  const { store, send } = mount(fromHistory ? [entry(query)] : [], '/' + buildQuery(global), chosen);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

  if (fromHistory) {
    act(() => history.open());
    await waitFor(() => expect(['ready', 'unavailable']).toContain(history.entries[0]?.status));
    expect(history.entries[0]?.status).toBe('ready');
    await act(async () => { expect(await history.restore(at(history.entries, 0))).toBe(true); });
  } else {
    act(() => screen.queryDraft.setDraftPage({ page: 'PHOTO' }));
  }
  expect(screen.queryDraft.draft.page).toEqual([['page', 'PHOTO']]);
  expect(screen.queryDraft.canApply).toBe(true);
  const start = window.history.length;
  await act(async () => { screen.queryDraft.apply(); });
  expect(window.location.search).toBe(query);
  expect(window.history.length).toBe(start + 1);
  expect(screen.queryPolicy.drillGap).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.record).toHaveBeenCalledTimes(1);
  expect(store.record).toHaveBeenCalledWith({ userId: screen.user.id, menuId: 'home', scopeId: null }, expect.objectContaining({ count: 1, query }));
});
it.each([
  ['bad period', '?v=1&from=bad&to=worse'],
  ['unknown axis', buildQuery({ ...global, condition: { missing: ['PRIVATE'] } })],
  ['cross Scope', buildQuery({ ...global, scopeId: 'other' })],
  ['stale page key', buildQuery(global, [['removed', 'PRIVATE']])],
  ['returnTo', buildQuery(global, [], [['returnTo', '/secret']])],
  ['incomplete metric', buildQuery({ ...global, metricId: 'metric' })],
  ['revoked room', buildQuery({ ...global, roomNames: ['PRIVATE'] })],
])('keeps %s unavailable without partial draft writes', async (_name, query) => {
  const { view } = mount([entry(query)]);
  await waitFor(() => expect(history.entries[0]?.status).toBe('unavailable'));
  const before = screen.queryDraft.draft;
  expect(await history.restore(at(history.entries, 0))).toBe(false);
  expect(screen.queryDraft.draft).toEqual(before);
  expect(view.container.innerHTML).not.toContain('PRIVATE');
  expect(screen.global.from).toBeNull();
});
it.each(['?filter=explicit', '?ppid=carried', '?from=bad', buildQuery(global)])('does not replace explicit applied address %s with history', async url => {
  mount([entry()], '/' + url);
  await waitFor(() => expect(history.status).toBe('ready'));
  expect(screen.queryDraft.draft.page).not.toContainEqual(['filter', 'old']);
});
it('restores page reset keys atomically across a changed global and clears absent old keys', async () => {
  mount([entry(buildQuery(global, [['page', '7']]))], '/' + buildQuery({ ...global, from: '2026-08-01T00:00:00' }, [['filter', 'discard']]));
  await waitFor(() => expect(history.status).toBe('ready'));
  act(() => history.open());
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  await act(async () => { expect(await history.restore(at(history.entries, 0))).toBe(true); });
  expect(screen.queryDraft.draft.page).toEqual([['page', '7']]);
  expect(screen.page).toEqual([['filter', 'discard']]);
  act(() => screen.queryDraft.apply());
  expect(screen.page).toEqual([['page', '7']]);
});
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
it.each(['edit-undone', 'reset', 'revert'] as const)('delayed lookup never overwrites a %s interaction', async action => {
  const pending = deferred<readonly QueryHistoryEntry[]>();
  const store = { list: vi.fn(() => pending.promise), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const session = testSession(['platform:view']); window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  act(() => {
    if (action === 'edit-undone') { screen.queryDraft.setDraftPage({ filter: 'edit' }); screen.queryDraft.setDraftPage({ filter: null }); }
    else screen.queryDraft[action]();
  });
  await act(async () => pending.resolve([entry()]));
  await waitFor(() => expect(history.status).toBe('ready'));
  expect(screen.queryDraft.draft.page).toEqual([]);
});
it('masks old rows during a user replacement and rejects captured old actions and list completions', async () => {
  const a = testSession(['platform:view']); const b = { ...a, user: { ...a.user, id: 'B' } }; let session = a;
  const listeners = new Set<() => void>(); const late = deferred<readonly QueryHistoryEntry[]>();
  const store: QueryHistoryStore = { list: vi.fn(key => key.userId === b.user.id ? Promise.resolve([]) : late.promise), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } });
  window.history.replaceState(null, '', '/');
  const view = render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  const stale = history;
  act(() => { session = b; listeners.forEach(listener => listener()); });
  expect(view.container.innerHTML).not.toContain('old');
  await act(async () => { late.resolve([entry()]); await stale.clear(); await stale.remove('one'); });
  await waitFor(() => expect(history.status).toBe('ready'));
  expect(history.entries).toEqual([]);
  expect(store.remove).not.toHaveBeenCalled(); expect(store.clear).not.toHaveBeenCalled();
  expect(screen.queryDraft.draft.page).toEqual([]);
});
it.each(['list', 'record', 'remove', 'clear'] as const)('exposes a rejected %s as unavailable while ordinary Apply still works', async method => {
  const store: QueryHistoryStore = { list: vi.fn(async () => [entry()]), record: vi.fn(async () => {}), remove: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  store[method] = vi.fn(async () => { throw new Error('PRIVATE'); });
  const session = testSession(['platform:view']); window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  if (method !== 'list') {
    await waitFor(() => expect(history.status).toBe('ready'));
    await act(async () => {
      if (method === 'record') screen.queryDraft.apply();
      else if (method === 'clear') await history.clear();
      else await history.remove('one');
    });
  }
  await waitFor(() => expect(history.status).toBe('unavailable'));
  act(() => { screen.queryDraft.setDraftPage({ filter: 'still works' }); screen.queryDraft.apply(); });
  expect(screen.page).toEqual([['filter', 'still works']]);
});
it('keeps the rows, unchecked, while the same list is read again after a removal, and shows none of them to another user (#5063)', async () => {
  let rows = [entry(), { ...entry(), id: 'two', lastAppliedAt: 0 }];
  let answer!: () => void;
  let wait = false;
  const store: QueryHistoryStore = {
    list: vi.fn(async () => { if (wait) await new Promise<void>(resolve => { answer = resolve; }); return rows; }),
    record: vi.fn(async () => {}), remove: vi.fn(async (_, id) => { rows = rows.filter(row => row.id !== id); }), clear: vi.fn(async () => {}),
  };
  window.history.replaceState(null, '', '/');
  const app = (userId: string) => { const session = testSession(['platform:view'], { user: { id: userId } }); return <I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>; };
  const view = render(app('first'));
  await waitFor(() => expect(history.entries.map(row => row.id)).toEqual(['one', 'two']));
  wait = true;
  await act(async () => { await history.remove('one'); });
  expect(history.status).toBe('loading');
  expect(history.entries.map(row => [row.id, row.status])).toEqual([['one', 'loading'], ['two', 'loading']]);
  await act(async () => { answer(); });
  expect(history.entries.map(row => row.id)).toEqual(['two']);
  view.rerender(app('second'));
  expect(history.entries).toEqual([]);
});
it('a row keeps its key when rows with one id change their order, and the key does not tell the condition (#5063)', async () => {
  const two = (first: number, second: number) => [
    { ...entry(buildQuery(global, [['filter', 'own']])), lastAppliedAt: first },
    { ...entry(buildQuery(global, [['filter', 'other']])), lastAppliedAt: second },
  ];
  let rows = [...two(3, 2), { ...entry(), id: 'gone', lastAppliedAt: 1 }];
  const { store } = mount(rows);
  vi.mocked(store.list).mockImplementation(async () => rows);
  await waitFor(() => expect(history.entries).toHaveLength(3));
  await act(async () => { history.open(); });
  await waitFor(() => expect(history.entries.every(row => row.status === 'ready')).toBe(true));
  const keys = () => Object.fromEntries(history.entries.map(row => [row.status === 'ready' ? row.candidate.page[0]?.[1] : row.status, row.key]));
  const before = keys();
  expect(new Set(Object.values(before)).size).toBe(3);
  expect(JSON.stringify(before.own)).not.toContain('own');
  rows = two(2, 3);
  await act(async () => { await history.remove('gone'); });
  await waitFor(() => expect(history.entries.map(row => row.status)).toEqual(['ready', 'ready']));
  expect(Object.keys(keys())).toEqual(['other', 'own']);
  expect(keys()).toEqual({ own: before.own, other: before.other });
});
it('keeps the newer list when an older read of it fails later (#5063)', async () => {
  let rows = ['one', 'two', 'three'].map((id, at) => ({ ...entry(), id, lastAppliedAt: 9 - at }));
  const reads: { answer: () => void; refuse: () => void }[] = [];
  const { store } = mount(rows);
  await waitFor(() => expect(history.entries).toHaveLength(3));
  vi.mocked(store.list).mockImplementation(() => new Promise((resolve, reject) => { const now = rows; reads.push({ answer: () => resolve(now), refuse: () => reject(new Error('late')) }); }));
  vi.mocked(store.remove).mockImplementation(async (_, id) => { rows = rows.filter(row => row.id !== id); });
  await act(async () => { await history.remove('one'); });
  await act(async () => { await history.remove('two'); });
  await act(async () => { at(reads, 1).answer(); });
  await act(async () => { at(reads, 0).refuse(); });
  expect(history.status).toBe('ready');
  expect(history.entries.map(row => row.id)).toEqual(['three']);
});
it('refreshes the open history list after an acknowledged record', async () => {
  const items: QueryHistoryEntry[] = [];
  const store: QueryHistoryStore = { list: async () => [...items], record: async (_key, item) => { items.push(item); }, remove: async () => {}, clear: async () => {} };
  const session = testSession(['platform:view']); window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(history.status).toBe('ready'));
  act(() => { history.open(); screen.queryDraft.setDraftPage({ filter: 'new-record' }); screen.queryDraft.apply(); });
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  const recorded = at(history.entries, 0);
  expect(recorded.status === 'ready' && recorded.candidate.page).toEqual([['filter', 'new-record']]);
});
it.each(['forbidden', 'not_found', 'throw', 'ok'] as const)('authorizes a listed EquipmentID as %s before exposing values or restoring', async outcome => {
  const scoped = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...menu, requiresScope: true }] });
  const session = testSession(['platform:view']);
  const pending = deferred<Awaited<ReturnType<ReturnType<typeof testAdapter>['resolveSelection']>>>();
  const resolve = vi.fn(() => pending.promise);
  const list = [entry(buildQuery({ ...global, scopeId: 'MEM', roomNames: ['PHOTO'], selection: ['PRIVATE-ID'] }, [['filter', 'PRIVATE-VALUE']]))];
  const store: QueryHistoryStore = { list: async () => list, record: async () => {}, remove: async () => {}, clear: async () => {} };
  window.history.replaceState(null, '', '/' + buildQuery({ ...global, scopeId: 'MEM' }));
  const view = render(<I18nProvider><PlatformProvider registry={scoped} adapter={testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO'] }), resolveSelection: resolve })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(screen.scope.status).toBe('valid'));
  await waitFor(() => expect(history.status).toBe('ready'));
  act(() => history.open());
  await waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
  expect(history.entries[0]?.status).toBe('loading');
  expect(view.container.innerHTML).not.toContain('PRIVATE');
  await act(async () => {
    if (outcome === 'throw') pending.resolve(Promise.reject(new Error('PRIVATE')) as never);
    else pending.resolve({ items: outcome === 'ok' ? [{ id: 'PRIVATE-ID', status: 'ok', summary: { equipmentId: 'PRIVATE-ID', room: 'PHOTO', axes: {} } }] : [{ id: 'PRIVATE-ID', status: outcome }] });
  });
  await waitFor(() => expect(history.entries[0]?.status).toBe(outcome === 'ok' ? 'ready' : 'unavailable'));
  if (outcome !== 'ok') { expect(view.container.innerHTML).not.toContain('PRIVATE'); expect(await history.restore(at(history.entries, 0))).toBe(false); }
});
it('masks an open history on same-user revision change and rejects a pending authorization and captured restore', async () => {
  const scoped = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...menu, requiresScope: true }] });
  const session = testSession(['platform:view']); const listeners = new Set<() => void>();
  let rooms = ['PHOTO'];
  const store: QueryHistoryStore = { list: async () => [entry(buildQuery({ ...global, scopeId: 'MEM', roomNames: ['PHOTO'] }, [['filter', 'PRIVATE']]))], record: async () => {}, remove: vi.fn(async () => {}), clear: async () => {} };
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const view = render(<I18nProvider><PlatformProvider registry={scoped} adapter={testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); }, validateScope: async () => ({ status: 'valid', grantedRooms: rooms }) })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  const oldHistory = history; const oldRow = at(history.entries, 0);
  act(() => { rooms = []; listeners.forEach(listener => listener()); });
  expect(view.container.innerHTML).not.toContain('PRIVATE');
  await act(async () => { expect(await oldHistory.restore(oldRow)).toBe(false); await oldHistory.remove('one'); });
  expect(store.remove).not.toHaveBeenCalled();
  await waitFor(() => expect(history.entries[0]?.status).toBe('unavailable'));
});
it.each(['acknowledge', 'supersede', 'throw'] as const)('records the captured click candidate exactly once with delayed pane commit: %s', async scenario => {
  const session = testSession(['platform:view']);
  const record = vi.fn(async () => {}); const changed = vi.fn();
  const store: QueryHistoryStore = { list: async () => [], record, remove: async () => {}, clear: async () => {} };
  let echo!: (value: PaneScreen) => void;
  function Pane() {
    const [value, setValue] = useState<PaneScreen>({ menuId: 'home', params: {}, query: '' }); echo = setValue;
    return <PaneQueryDraftProvider screens={{ one: value }}><PaneScreenProvider paneId="one" screen={value} onChange={next => { if (scenario === 'throw') throw new Error('commit failed'); changed(next); }} onLeave={() => {}}><Probe /></PaneScreenProvider></PaneQueryDraftProvider>;
  }
  window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Pane /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(history.status).toBe('ready'));
  act(() => screen.queryDraft.setDraftPage({ filter: 'clicked' }));
  if (scenario === 'throw') { act(() => expect(() => screen.queryDraft.apply()).toThrow('commit failed')); expect(record).not.toHaveBeenCalled(); return; }
  act(() => screen.queryDraft.apply());
  act(() => screen.queryDraft.setDraftPage({ filter: 'after-click' }));
  expect(record).not.toHaveBeenCalled();
  act(() => echo(scenario === 'acknowledge' ? at(changed.mock.calls, 0)[0] : { menuId: 'home', params: {}, query: buildQuery(global, [['filter', 'external']]) }));
  await act(async () => {});
  if (scenario === 'acknowledge') {
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ query: expect.stringContaining('filter=clicked') })]);
    expect(screen.queryDraft.draft.page).toEqual([['filter', 'after-click']]);
  } else expect(record).not.toHaveBeenCalled();
});

it.each([false, true])('rechecks history room grants on revision without revalidating or masking the screen Scope (serverPreferences=%s)', async serverPreferences => {
  const scoped = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...menu, requiresScope: true }] });
  const session = testSession(['platform:view']); const listeners = new Set<() => void>();
  let rooms = ['PHOTO'];
  const validateScope = vi.fn(async () => ({ status: 'valid' as const, grantedRooms: rooms }));
  const statuses: string[] = [];
  function ScopeProbe() { const value = useHostPlatform(); statuses.push(value.scope.status); return <Probe />; }
  const store: QueryHistoryStore = { list: async () => [entry(buildQuery({ ...global, scopeId: 'MEM', roomNames: ['PHOTO'] }))], record: async () => {}, remove: async () => {}, clear: async () => {} };
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); }, validateScope });
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const view = render(<I18nProvider><PlatformProvider registry={scoped} adapter={adapter} queryHistory={store} serverPreferences={serverPreferences}><ScopeProbe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  // The screen and the history check each own one Scope request.
  expect(validateScope).toHaveBeenCalledTimes(2);
  const screenScope = screen.scope;
  statuses.length = 0;
  act(() => { rooms = []; listeners.forEach(listener => listener()); });
  await waitFor(() => expect(history.entries[0]?.status).toBe('unavailable'));
  expect(history.entries[0]).toMatchObject({ reason: 'permission' });
  expect(validateScope).toHaveBeenCalledTimes(3);
  expect(statuses.length).toBeGreaterThan(0);
  expect(statuses.every(status => status === 'valid')).toBe(true);
  expect(screen.scope).toBe(screenScope);
  view.unmount();
});
it.each(['scope', 'selection'] as const)('aborts pending history %s checks on revision replacement and unmount', async phase => {
  const scoped = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...menu, requiresScope: true }] });
  const session = testSession(['platform:view']); const listeners = new Set<() => void>();
  const signals: AbortSignal[] = [];
  let scopeCalls = 0;
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    validateScope: (_scopeId, signal) => {
      if (!signal) throw new Error('missing Scope abort signal');
      scopeCalls++;
      if (phase === 'scope' && scopeCalls > 1) { signals.push(signal); return new Promise(() => {}); }
      return Promise.resolve({ status: 'valid', grantedRooms: ['PHOTO'] });
    },
    resolveSelection: (_input, signal) => { if (!signal) throw new Error('missing selection abort signal'); signals.push(signal); return new Promise(() => {}); },
  });
  const store: QueryHistoryStore = { list: async () => [entry(buildQuery({ ...global, scopeId: 'MEM', selection: ['PRIVATE-ID'] }))], record: async () => {}, remove: async () => {}, clear: async () => {} };
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const view = render(<I18nProvider><PlatformProvider registry={scoped} adapter={adapter} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(signals).toHaveLength(1));
  expect(history.entries[0]?.status).toBe('loading');
  expect(signals[0]?.aborted).toBe(false);
  act(() => listeners.forEach(listener => listener()));
  expect(signals[0]?.aborted).toBe(true);
  await waitFor(() => expect(signals).toHaveLength(2));
  expect(signals[1]?.aborted).toBe(false);
  view.unmount();
  expect(signals[1]?.aborted).toBe(true);
});

it.each([false, true])('rejects a pending restore after a same-route address rebase (return to original: %s)', async returnToOriginal => {
  const session = testSession(['platform:view']);
  const pending = deferred<{ status: 'valid'; grantedRooms: string[] }>();
  let delay = false;
  const adapter = testAdapter({ session: () => session, validateScope: () => delay ? pending.promise : Promise.resolve({ status: 'valid', grantedRooms: [] }) });
  const applied = { ...global, scopeId: 'MEM' };
  const store: QueryHistoryStore = { list: async () => [entry(buildQuery(applied, [['filter', 'restored']]))], record: async () => {}, remove: async () => {}, clear: async () => {} };
  const original = '/' + buildQuery(applied, [['filter', 'original']]);
  window.history.replaceState(null, '', original);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(screen.scope.status).toBe('valid'));
  act(() => history.open());
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  delay = true;
  let restoring!: Promise<boolean>;
  act(() => { restoring = history.restore(at(history.entries, 0)); });
  act(() => { window.history.pushState(null, '', '/' + buildQuery(applied, [['filter', 'external']])); window.dispatchEvent(new PopStateEvent('popstate')); });
  if (returnToOriginal) act(() => { window.history.replaceState(null, '', original); window.dispatchEvent(new PopStateEvent('popstate')); });
  const rebased = screen.queryDraft.draft;
  await act(async () => { pending.resolve({ status: 'valid', grantedRooms: [] }); expect(await restoring).toBe(false); });
  expect(screen.queryDraft.draft).toEqual(rebased);
  expect(screen.queryDraft.draft.page).toEqual([['filter', returnToOriginal ? 'original' : 'external']]);
});

it('preserves restored reset-key provenance after an older pane Apply acknowledgement', async () => {
  const session = testSession(['platform:view']);
  const changed = vi.fn();
  const restored = { ...global, from: '2026-08-01T00:00:00' };
  const store: QueryHistoryStore = { list: async () => [entry(buildQuery(restored, [['page', '7']]))], record: async () => {}, remove: async () => {}, clear: async () => {} };
  let echo!: (value: PaneScreen) => void;
  function Pane() {
    const [value, setValue] = useState<PaneScreen>({ menuId: 'home', params: {}, query: buildQuery(global) }); echo = setValue;
    return <PaneQueryDraftProvider screens={{ one: value }}><PaneScreenProvider paneId="one" screen={value} onChange={changed} onLeave={() => {}}><Probe /></PaneScreenProvider></PaneQueryDraftProvider>;
  }
  window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Pane /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(history.status).toBe('ready'));
  act(() => history.open());
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  act(() => { screen.queryDraft.setDraftPage({ filter: 'clicked' }); screen.queryDraft.apply(); });
  expect(changed).toHaveBeenCalledTimes(1);
  await act(async () => { expect(await history.restore(at(history.entries, 0))).toBe(true); });
  act(() => echo(at(changed.mock.calls, 0)[0]));
  expect(screen.queryDraft.draft).toEqual({ global: restored, page: [['page', '7']] });
  act(() => screen.queryDraft.apply());
  expect(changed).toHaveBeenCalledTimes(2);
  expect(changed.mock.calls[1]?.[0].query).toBe(buildQuery(restored, [['page', '7']]));
});

const scopedRegistry = () => createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...menu, requiresScope: true }] });
it.each(['success', 'rejection', 'replacement', 'session change'])('settles a pane Apply echoed during Scope validation after %s', async scenario => {
  const scoped = { ...global, scopeId: 'MEM' };
  const start = { menuId: 'home', params: {}, query: buildQuery(scoped) };
  const store: QueryHistoryStore = { list: async () => [], record: vi.fn(async () => {}), remove: async () => {}, clear: async () => {} };
  const changed = vi.fn<(value: PaneScreen, how: 'push' | 'replace') => void>();
  let echo!: (value: PaneScreen) => void;
  function Pane() {
    const [value, setValue] = useState<PaneScreen>(start);
    useLayoutEffect(() => { echo = setValue; }, []);
    return <PaneQueryDraftProvider screens={{ one: value }}><PaneScreenProvider paneId="one" screen={value} onChange={changed} onLeave={() => {}}><Probe /></PaneScreenProvider></PaneQueryDraftProvider>;
  }
  let session = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  const valid = { status: 'valid' as const, grantedRooms: [] };
  const held = deferred<Awaited<ReturnType<ReturnType<typeof testAdapter>['validateScope']>>>();
  let hold = false;
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    validateScope: () => hold ? held.promise : Promise.resolve(valid),
  });
  window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={scopedRegistry()} adapter={adapter} queryHistory={store}><Pane /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(screen.scope.status).toBe('valid'));
  act(() => { screen.queryDraft.setDraftPage({ filter: 'new' }); screen.queryDraft.apply(); });
  const [target, how] = at(changed.mock.calls, 0);
  expect(how).toBe('push');
  hold = true;
  act(() => screen.retryScope());
  expect(screen.scope.status).toBe('validating');
  await act(async () => { echo(target); });
  expect(screen.page).toEqual([['filter', 'new']]);
  expect(store.record).not.toHaveBeenCalled();

  if (scenario === 'replacement') {
    act(() => { echo(start); });
    act(() => { echo(target); });
  }
  if (scenario === 'session change') {
    act(() => { session = testSession(['platform:view']); listeners.forEach(listener => listener()); });
  }
  hold = false;
  await act(async () => { held.resolve(scenario === 'rejection' ? { status: 'forbidden', grantedRooms: [] } : valid); });
  if (scenario === 'rejection') {
    expect(screen.scope.status).toBe('forbidden');
    await act(async () => { screen.retryScope(); });
  }
  expect(screen.scope.status).toBe('valid');
  if (scenario === 'success') {
    expect(store.record).toHaveBeenCalledTimes(1);
    expect(store.record).toHaveBeenCalledWith({ userId: session.user.id, menuId: 'home', scopeId: 'MEM' }, expect.objectContaining({ count: 1, query: target.query }));
  } else {
    expect(store.record).not.toHaveBeenCalled();
  }
});

it('masks ready rows while the same Scope re-validates without a render loop, then shows them again (#824 F1)', async () => {
  const session = testSession(['platform:view']);
  let hold: ReturnType<typeof deferred<{ status: 'valid'; grantedRooms: string[] }>> | null = null;
  const validateScope = vi.fn(() => hold ? hold.promise : Promise.resolve({ status: 'valid' as const, grantedRooms: ['PHOTO'] }));
  const store: QueryHistoryStore = { list: async () => [entry(buildQuery({ ...global, scopeId: 'MEM' }, [['filter', 'PRIVATE']]))], record: async () => {}, remove: async () => {}, clear: async () => {} };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const view = render(<I18nProvider><PlatformProvider registry={scopedRegistry()} adapter={testAdapter({ session: () => session, validateScope })} queryHistory={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  hold = deferred();
  act(() => screen.retryScope());
  expect(screen.scope.status).toBe('validating');
  expect(history.entries[0]).toMatchObject({ status: 'loading', reason: 'checking' });
  expect(view.container.innerHTML).not.toContain('PRIVATE');
  const masked = history.entries[0];
  await act(async () => {});
  expect(history.entries[0]).toBe(masked);
  await act(async () => hold!.resolve({ status: 'valid', grantedRooms: ['PHOTO'] }));
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  expect(errors.mock.calls.flat().join(' ')).not.toMatch(/Maximum update depth|Too many re-renders/);
  errors.mockRestore();
});
it('a descendant layout effect calling restore() in the commit where the same Scope became valid acts on the new input (#824 F2)', async () => {
  const session = testSession(['platform:view']);
  let hold: ReturnType<typeof deferred<{ status: 'valid'; grantedRooms: string[] }>> | null = null;
  const validateScope = vi.fn(() => hold ? hold.promise : Promise.resolve({ status: 'valid' as const, grantedRooms: [] }));
  const list = vi.fn(async () => [entry(buildQuery({ ...global, scopeId: 'MEM' }))]);
  const store: QueryHistoryStore = { list, record: async () => {}, remove: async () => {}, clear: async () => {} };
  let openOnValid = false;
  let restored: Promise<boolean> | null = null;
  function Opener() {
    const value = useQueryHistory(); const host = useHostPlatform();
    useLayoutEffect(() => { if (openOnValid && host.scope.status === 'valid') { openOnValid = false; restored = value.restore(at(value.entries, 0)); } });
    return null;
  }
  window.history.replaceState(null, '', '/?scopeId=MEM');
  render(<I18nProvider><PlatformProvider registry={scopedRegistry()} adapter={testAdapter({ session: () => session, validateScope })} queryHistory={store}><Probe /><Opener /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(history.status).toBe('ready'));
  hold = deferred();
  act(() => screen.retryScope());
  expect(screen.scope.status).toBe('validating');
  openOnValid = true;
  await act(async () => hold!.resolve({ status: 'valid', grantedRooms: [] }));
  // A restore() issued in the layout effect of the `valid` commit sees the `valid` Scope; on the earlier `validating` input it would return false.
  expect(openOnValid).toBe(false);
  expect(await restored).toBe(true);
});

it('applied-query history keeps the order of a repeated key: z,a and a,z are different canonical queries (F6)', () => {
  const values = (filters: string[]) => ({ global, page: filters.map((v): [string, string] => ['filter', v]) });
  const z = canonicalHistoryQuery(values(['z', 'a']), ['filter'], ['filter']);
  expect(z).toContain('filter=z&filter=a');
  expect(canonicalHistoryQuery(values(['a', 'z']), ['filter'], ['filter'])).not.toBe(z);
});

/** Counts the renders of a whole-platform consumer and the notices of its screen from the call on. */
function mountCounted(entries: QueryHistoryEntry[], url: string) {
  const seen = { renders: 0, notices: 0 };
  function Watcher() {
    const subscribe = useSubscribeScreen();
    useHostPlatform();
    seen.renders += 1;
    useLayoutEffect(() => subscribe(() => { seen.notices += 1; }), [subscribe]);
    return null;
  }
  window.history.replaceState(null, '', url);
  const session = testSession(['platform:view']);
  const store: QueryHistoryStore = { list: async () => entries, record: vi.fn(async () => {}), remove: async () => {}, clear: async () => {} };
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} queryHistory={store}><Probe /><Watcher /></PlatformProvider></I18nProvider>);
  return { seen, store, reset: () => { Object.assign(seen, { renders: 0, notices: 0 }); } };
}
it('one address write draws a screen with query history once: neither the draft nor its history mark is announced again', async () => {
  const { seen, reset } = mountCounted([entry()], '/' + buildQuery(global, [['filter', 'a']]));
  act(() => history.open());
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  for (const page of ['2', '3']) {
    reset();
    act(() => screen.setPage({ page }));
    expect(screen.pageParam('page')).toBe(page);
    expect(seen).toEqual({ renders: 1, notices: 1 });
    expect(screen.queryDraft).toMatchObject({ draft: { page: [['filter', 'a'], ['page', page]] }, dirty: [], canApply: true });
  }
  // History can still replace the draft that was written down without a notice.
  await act(async () => { expect(await history.restore(at(history.entries, 0))).toBe(true); });
  expect(screen.queryDraft.draft.page).toEqual([['filter', 'old']]);
});
it('shows the end of an Apply when its address arrives, and records it once', async () => {
  const { store } = mountCounted([], '/' + buildQuery(global));
  await waitFor(() => expect(history.status).toBe('ready'));
  act(() => screen.queryDraft.setDraftPage({ filter: 'new' }));
  expect(screen.queryDraft).toMatchObject({ dirty: ['filter'], canApply: true, applying: false });
  const revision = screen.queryDraft.appliedRevision ?? 0;
  act(() => screen.queryDraft.apply());
  expect(screen.page).toEqual([['filter', 'new']]);
  expect(screen.queryDraft).toMatchObject({ dirty: [], canApply: true, applying: false });
  expect(screen.queryDraft.appliedRevision).toBeGreaterThan(revision);
  await waitFor(() => expect(store.record).toHaveBeenCalledTimes(1));
  expect(store.record).toHaveBeenCalledWith({ userId: screen.user.id, menuId: 'home', scopeId: null }, expect.objectContaining({ query: buildQuery(global, [['filter', 'new']]) }));
});
it('shows the newest history row restored into an empty draft on the first visit', async () => {
  mountCounted([entry()], '/');
  expect(screen.queryDraft.draft.page).toEqual([]);
  await waitFor(() => expect(history.status).toBe('ready'));
  await waitFor(() => expect(history.entries[0]?.status).toBe('ready'));
  expect(screen.queryDraft).toMatchObject({ draft: { global: { from: global.from, to: global.to }, page: [['filter', 'old']] }, canApply: true });
  expect(screen.queryDraft.dirty).toContain('filter');
  expect(screen.page).toEqual([]);
});
