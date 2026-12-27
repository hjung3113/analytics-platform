import { useQuery } from '@tanstack/react-query';
import { customGroupListQueryOptions } from '../../saved-view/custom-group-list-cache';
import { equipmentFactsQueryKey, equipmentFactsQueryOptions } from '../../scope/equipment-facts-cache';
import { useCustomGroupList } from '../../saved-view/useCustomGroupList';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildQuery, defineEndpoint, groupId, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { errorGuidance, I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useQueryEngine } from '../../platform/platform';
import { useEquipmentFacts } from '../../scope/selection-ports';
import { menuRequest, useMenuFetch, useMenuQuery, type MenuFetch, type QueryState } from '../query';
import * as groupExpansion from '../../saved-view/expand-custom-groups';
import { createRegistry } from '../../registry/registry';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

const group = { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') };
const context = { ...noContext, time: 'apply' as const, condition: 'apply' as const, selection: 'apply' as const };
const registry = createRegistry({ spaces: [testSpace()], groups: [group], menus: [{
  id: 'home', group: group.id, primary: true, path: '/', label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view', requiresScope: true, context, query: { mode: 'apply', required: { context: ['time'] } },
  pageType: 'overview', pageKeys: [], features: { export: false, savedView: false, annotate: false, compare: false },
}] });
const endpoint = defineEndpoint<null, { hits: number }>({
  id: 'analytics.custom-group-fixture', menuId: 'home', paramKeys: {}, permission: 'platform:view', requiresScope: true,
  context: { time: 'apply', condition: 'apply', selection: 'apply' }, kinds: [], mergeTimeDomain: false,
});
const facts = { version: 'facts-1', items: [
  { equipmentId: 'E1', room: 'PHOTO', axes: { maker: ['A'] } },
  { equipmentId: 'E2', room: 'ETCH', axes: { maker: ['B'] } },
] };
const session = testSession(['platform:view']);
const period = { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' };
const queryAddress = (condition: Record<string, string[]>, selection: string[] | null = ['E1', 'E2']) => `/${buildQuery({
  scopeId: 'MEM', ...period, roomNames: null, lineNames: null, prcGroups: null, condition, membershipBasis: null,
  selection, lotIds: null, ppid: null, recipeIds: null, metricId: null, metricVersion: null,
})}`;

let state: QueryState<{ hits: number }> | undefined;
function QueryProbe() {
  const next = useMenuQuery(endpoint, null);
  useLayoutEffect(() => { state = next; });
  return null;
}
function FactsProbe() { useEquipmentFacts('MEM'); return null; }
function tree(adapter: Parameters<typeof testAdapter>[0], savedViews?: ReturnType<typeof createFakeSavedViewStore>, children = <QueryProbe />) {
  return <I18nProvider><PlatformProvider registry={registry} equipmentAxes={[{ id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: true }]} adapter={testAdapter(adapter)} savedViews={savedViews}>{children}</PlatformProvider></I18nProvider>;
}
function response(): ApiResponse<{ hits: number }> { return { outcome: 'ok', data: { hits: 1 }, assessments: [], trust: null, correlationId: 'query-ok' }; }
function menuQuerySpy() { return vi.fn(async (_request: MenuQuery) => response()); }
afterEach(() => { cleanup(); state = undefined; window.history.replaceState(null, '', '/'); });

it('expands groups into selection, strips the reserved axis, and shares equipment facts with the picker hook', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'], maker: ['A'] }));
  const savedViews = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const menuQuery = menuQuerySpy();
  const listEquipmentFacts = vi.fn(async () => facts);
  const adapter = testAdapter({ session: () => session, listEquipmentFacts, menuQuery });
  render(tree(adapter, savedViews, <><QueryProbe /><FactsProbe /></>));
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
  expect(menuQuery.mock.calls[0]?.[0].context).toMatchObject({
    scopeId: 'MEM', ...period, condition: { maker: ['A'] }, selection: ['E1'],
  });
  expect(menuQuery.mock.calls[0]?.[0].context.condition).not.toHaveProperty('customGroup');
  expect(listEquipmentFacts).toHaveBeenCalledTimes(1);
});

it('keeps a group request pending while the saved-group list is loading', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  let release!: () => void;
  const savedViews = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  savedViews.listHold = new Promise<void>(resolve => { release = resolve; });
  const menuQuery = menuQuerySpy();
  render(tree(testAdapter({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }), savedViews));
  await waitFor(() => expect(savedViews.reads).toContain('list'));
  expect(state).toMatchObject({ status: 'loading', response: null });
  expect(menuQuery).not.toHaveBeenCalled();
  await act(async () => { release(); });
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
});

it('keeps a group request pending while current Scope facts are loading', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const savedViews = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  let release!: (value: typeof facts) => void;
  const factsHold = new Promise<typeof facts>(resolve => { release = resolve; });
  const listEquipmentFacts = vi.fn(() => factsHold);
  const menuQuery = menuQuerySpy();
  render(tree(testAdapter({ session: () => session, menuQuery, listEquipmentFacts }), savedViews));
  await waitFor(() => expect(listEquipmentFacts).toHaveBeenCalledTimes(1));
  expect(state).toMatchObject({ status: 'loading', response: null });
  expect(menuQuery).not.toHaveBeenCalled();
  await act(async () => { release(facts); });
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
});

it('blocks a denied group with its ID and reason without calling the menu endpoint', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g-secret'] }, null));
  const savedViews = createFakeSavedViewStore();
  savedViews.list = async () => [{ id: 'g-secret', denied: true, reason: 'scope' }];
  const menuQuery = menuQuerySpy();
  const listEquipmentFacts = vi.fn(async () => facts);
  render(tree(testAdapter({ session: () => session, menuQuery, listEquipmentFacts }), savedViews));
  await waitFor(() => expect(state?.response?.outcome).toBe('error'));
  expect(state?.response?.message).toContain('g-secret (scope)');
  expect(errorGuidance(state?.response?.message).blocked).toBe(true);
  expect(menuQuery).not.toHaveBeenCalled();
  expect(listEquipmentFacts).not.toHaveBeenCalled();
});

it('reports a missing facts port without sending a group query', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const savedViews = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const menuQuery = menuQuerySpy();
  const adapter = testAdapter({ session: () => session, menuQuery, listEquipmentFacts: undefined });
  render(tree(adapter, savedViews));
  await waitFor(() => expect(state?.response?.outcome).toBe('error'));
  expect(state?.response?.message).toContain('listEquipmentFacts is not implemented');
  expect(errorGuidance(state?.response?.message).blocked).toBe(false);
  expect(menuQuery).not.toHaveBeenCalled();
});

it('blocks a failed current Scope facts request with a reason and does not call the menu endpoint', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const savedViews = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const menuQuery = menuQuerySpy();
  render(tree(testAdapter({ session: () => session, menuQuery, listEquipmentFacts: async () => { throw new Error('facts offline'); } }), savedViews));
  await waitFor(() => expect(state?.response?.outcome).toBe('error'));
  expect(state?.response?.message).toContain('equipment facts could not load');
  expect(state?.response?.message).toContain('listEquipmentFacts could not load current Scope facts');
  expect(menuQuery).not.toHaveBeenCalled();
});

it('leaves requests without customGroup unchanged and does not read groups or facts for expansion', async () => {
  window.history.replaceState(null, '', queryAddress({ maker: ['A'] }, ['E2']));
  const savedViews = createFakeSavedViewStore();
  const list = vi.spyOn(savedViews, 'list');
  const menuQuery = menuQuerySpy();
  const listEquipmentFacts = vi.fn(async () => facts);
  render(tree(testAdapter({ session: () => session, menuQuery, listEquipmentFacts }), savedViews));
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
  expect(menuQuery.mock.calls[0]?.[0].context).toMatchObject({ condition: { maker: ['A'] }, selection: ['E2'] });
  expect(menuQuery.mock.calls[0]?.[0].context.condition).not.toHaveProperty('customGroup');
  expect(list).not.toHaveBeenCalled();
  expect(listEquipmentFacts).not.toHaveBeenCalled();
});

it.each([undefined, 'reference'] as const)('blocks custom groups when endpoint Selection is %s', async selection => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const savedViews = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const menuQuery = menuQuerySpy();
  const unsupported = defineEndpoint<null, { hits: number }>({ ...endpoint, context: { time: 'apply', condition: 'apply', ...(selection ? { selection } : {}) } });
  function Probe() {
    const next = useMenuQuery(unsupported, null);
    useLayoutEffect(() => { state = next; });
    return null;
  }
  render(tree(testAdapter({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }), savedViews, <Probe />));
  await waitFor(() => expect(state?.response?.outcome).toBe('error'));
  expect(state?.response?.message).toContain('endpoint cannot receive custom-group members');
  expect(menuQuery).not.toHaveBeenCalled();
  // A pre-send refusal reads as a condition notice, not a server failure (#2440).
  expect(errorGuidance(state?.response?.message).blocked).toBe(true);
});

it('does not send when aborted between group expansion and the transport continuation', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const savedViews = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const menuQuery = menuQuerySpy();
  const controller = new AbortController();
  let send: (() => Promise<ApiResponse<{ hits: number }>>) | undefined;
  function Probe() {
    const platform = useHostPlatform();
    const queryEngine = useQueryEngine();
    useLayoutEffect(() => {
      const request = menuRequest(endpoint, { ...platform, queryEngine });
      send = request.ready ? () => request.send(null, controller.signal) : undefined;
    });
    return null;
  }
  render(tree(testAdapter({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }), savedViews, <Probe />));
  await waitFor(() => expect(send).toBeDefined());
  const expand = groupExpansion.expandCustomGroups;
  const spy = vi.spyOn(groupExpansion, 'expandCustomGroups').mockImplementationOnce(input => {
    const result = expand(input);
    // This microtask runs after expansion resolves and before send's continuation.
    queueMicrotask(() => controller.abort());
    return result;
  });
  try {
    await expect(send!()).rejects.toMatchObject({ name: 'AbortError' });
    expect(spy).toHaveBeenCalledOnce();
    expect(menuQuery).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});


it('shares one list read across three concurrent menu queries and rereads on the next Apply', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list');
  const menuQuery = menuQuerySpy();
  const states: QueryState<{ hits: number }>[] = [];
  function Concurrent({ index }: { index: number }) {
    const next = useMenuQuery({ ...endpoint, id: `${endpoint.id}-${index}` }, null);
    useLayoutEffect(() => { states[index] = next; });
    return null;
  }
  render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store,
    <>{[0, 1, 2].map(index => <Concurrent key={index} index={index} />)}</>));
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(3));
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => { states.forEach(next => next.refetch()); });
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(6));
  expect(list).toHaveBeenCalledTimes(2);
});

it('keeps the list failure refusal and retries the next run', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list').mockRejectedValueOnce(new Error('groups offline'));
  const menuQuery = menuQuerySpy();
  render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store));
  await waitFor(() => expect(state?.response?.message).toBe('customGroup expansion blocked: saved groups could not load (groups offline)'));
  expect(menuQuery).not.toHaveBeenCalled();
  act(() => state?.refetch());
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
  expect(list).toHaveBeenCalledTimes(2);
});

it.each(['saved groups', 'equipment facts'])('discards the previous success when %s fail before transport', async source => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list');
  const listEquipmentFacts = vi.fn(async () => facts);
  const menuQuery = menuQuerySpy();
  let engine!: ReturnType<typeof useQueryEngine>;
  function Probe() {
    const current = useQueryEngine();
    useLayoutEffect(() => { engine = current; });
    return <QueryProbe />;
  }
  render(tree({ session: () => session, menuQuery, listEquipmentFacts }, store, <Probe />));
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
  if (source === 'saved groups') list.mockRejectedValueOnce(new Error('offline'));
  else {
    listEquipmentFacts.mockRejectedValueOnce(new Error('offline'));
    engine.client.removeQueries({ queryKey: equipmentFactsQueryKey(engine.gen, 'MEM'), exact: true });
  }
  act(() => state?.refetch());
  await waitFor(() => expect(state?.response?.message).toContain(`customGroup expansion blocked: ${source} could not load`));
  expect(menuQuery).toHaveBeenCalledOnce();
  expect(state?.previousResult).toBeUndefined();
});

it('rechecks denial on a later Apply after sharing changes', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list');
  const menuQuery = menuQuerySpy();
  render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store));
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
  list.mockResolvedValue([{ id: 'g1', denied: true, reason: 'scope' }]);
  act(() => state?.refetch());
  await waitFor(() => expect(state?.response?.message).toBe('customGroup blocked: g1 (scope)'));
  expect(list).toHaveBeenCalledTimes(2);
  expect(menuQuery).toHaveBeenCalledTimes(1);
});

it('clears the cancelled observer’s values and source when a shared Custom Group is revoked', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list');
  const menuQuery = vi.fn(async () => ({ ...response(), trust: { source: 'Group source', updatedAt: period.to, dataThrough: null, coverage: null, provisional: false } }));
  let cancelledObserver!: QueryState<{ hits: number }>;
  function PanelProbe({ name }: { name: string }) {
    const query = useMenuQuery(endpoint, null);
    useLayoutEffect(() => { if (name === 'cancelled panel') cancelledObserver = query; });
    return <section aria-label={name}>
      {query.response?.data && <p>Hits: {query.response.data.hits}</p>}
      {query.response?.trust?.source && <p>{query.response.trust.source}</p>}
      <p>{query.response?.message}</p>
    </section>;
  }
  render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store,
    <><PanelProbe name="cancelled panel" /><PanelProbe name="active panel" /></>));
  const cancelled = within(screen.getByRole('region', { name: 'cancelled panel' }));
  const active = within(screen.getByRole('region', { name: 'active panel' }));
  expect(await cancelled.findByText('Hits: 1')).toBeVisible();
  expect(cancelled.getByText('Group source')).toBeVisible();
  let reportRevocation!: (value: Awaited<ReturnType<typeof store.list>>) => void;
  list.mockReturnValueOnce(new Promise(resolve => { reportRevocation = resolve; }));
  act(() => cancelledObserver.refetch());
  await waitFor(() => {
    expect(list).toHaveBeenCalledTimes(2);
    expect(cancelledObserver.cancel).toBeDefined();
  });
  act(() => cancelledObserver.cancel?.());
  expect(cancelledObserver.cancelled).toBe(true);
  expect(cancelled.getByText('Hits: 1')).toBeVisible();
  await act(async () => reportRevocation([{ id: 'g1', denied: true, reason: 'scope' }]));
  expect(await active.findByText('customGroup blocked: g1 (scope)')).toBeVisible();
  await waitFor(() => expect(cancelledObserver.response?.data).toBeNull());
  expect(cancelled.queryByText('Hits: 1')).toBeNull();
  expect(cancelled.queryByText('Group source')).toBeNull();
  expect(cancelledObserver.previousResult).toBeUndefined();
  expect(menuQuery).toHaveBeenCalledOnce();
});

it('reads a separate list in a new session generation without showing the old result', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list');
  const menuQuery = menuQuerySpy();
  const firstAdapter = testAdapter({ session: () => session, menuQuery, listEquipmentFacts: async () => facts });
  const view = render(tree(firstAdapter, store));
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
  let release!: () => void;
  store.listHold = new Promise<void>(resolve => { release = resolve; });
  const nextSession = testSession(['platform:view']);
  const nextAdapter = testAdapter({ session: () => nextSession, menuQuery, listEquipmentFacts: async () => facts });
  view.rerender(tree(nextAdapter, store));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(state?.response).toBeNull();
  expect(menuQuery).toHaveBeenCalledTimes(1);
  await act(async () => { release(); });
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(2));
});

it('an aborted waiter does not poison the shared list for another query', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list');
  let release!: () => void;
  store.listHold = new Promise<void>(resolve => { release = resolve; });
  const menuQuery = menuQuerySpy();
  let request: ReturnType<typeof menuRequest<null, { hits: number }>> | undefined;
  function SendProbe() {
    const platform = useHostPlatform();
    const queryEngine = useQueryEngine();
    useLayoutEffect(() => { request = menuRequest(endpoint, { ...platform, queryEngine }); });
    return null;
  }
  render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store, <SendProbe />));
  await waitFor(() => expect(request?.ready).toBe(true));
  const controller = new AbortController();
  const first = request!.send(null, controller.signal).catch((error: unknown) => error);
  const second = request!.send(null);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  controller.abort();
  await act(async () => { release(); });
  await expect(first).resolves.toMatchObject({ name: 'AbortError' });
  await expect(second).resolves.toMatchObject({ outcome: 'ok' });
  expect(menuQuery).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(1);
});


for (const resource of ['list', 'facts'] as const) {
  it.each(['disable', 'unmount'] as const)(`keeps a held ${resource} alive when its hook observer %s leaves (#2470 FIX1)`, async action => {
    window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
    const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    if (resource === 'list') store.listHold = hold;
    const list = vi.spyOn(store, 'list');
    const listEquipmentFacts = vi.fn(async () => { if (resource === 'facts') await hold; return facts; });
    const menuQuery = menuQuerySpy();
    const adapter = testAdapter({ session: () => session, menuQuery, listEquipmentFacts });
    let request: ReturnType<typeof menuRequest<null, { hits: number }>> | undefined;
    function ListObserver({ enabled }: { enabled: boolean }) {
      const { client, gen } = useQueryEngine();
      useQuery({ ...customGroupListQueryOptions(client, gen, store, session.user.id), enabled }, client);
      return null;
    }
    function FactsObserver({ enabled }: { enabled: boolean }) {
      const { client, gen } = useQueryEngine();
      useQuery({ ...equipmentFactsQueryOptions(client, gen, adapter, 'MEM'), enabled }, client);
      return null;
    }
    const Observer = resource === 'list' ? ListObserver : FactsObserver;
    function WaiterProbe() {
      const platform = useHostPlatform();
      const queryEngine = useQueryEngine();
      useLayoutEffect(() => { request = menuRequest(endpoint, { ...platform, queryEngine }); });
      return null;
    }
    const view = (show: boolean, enabled: boolean) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}>{show && <Observer enabled={enabled} />}<WaiterProbe /></PlatformProvider></I18nProvider>;
    const mounted = render(view(true, true));
    await waitFor(() => expect(request?.ready).toBe(true));
    const pending = request!.send(null);
    await waitFor(() => expect(resource === 'list' ? list : listEquipmentFacts).toHaveBeenCalledTimes(1));
    mounted.rerender(view(action !== 'unmount', false));
    await act(async () => { release(); });
    await expect(pending).resolves.toMatchObject({ outcome: 'ok' });
    expect(menuQuery).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(listEquipmentFacts).toHaveBeenCalledTimes(1);
  });
}

it('rechecks revoked A after remembering unrelated saved B (#2470 FIX1)', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const list = vi.spyOn(store, 'list');
  const menuQuery = menuQuerySpy();
  let release!: () => void;
  store.listHold = new Promise<void>(resolve => { release = resolve; });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store, <><Groups /><QueryProbe /></>));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  await act(async () => { release(); });
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
  const initialReads = list.mock.calls.length;
  list.mockResolvedValue([{ id: 'g1', denied: true, reason: 'scope' }]);
  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'B', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.remember(saved.value));
  expect(list).toHaveBeenCalledTimes(initialReads);
  menuQuery.mockClear();
  act(() => state?.refetch());
  await waitFor(() => expect(state?.response?.message).toBe('customGroup blocked: g1 (scope)'));
  expect(list).toHaveBeenCalledTimes(initialReads + 1);
  expect(menuQuery).not.toHaveBeenCalled();
});

it.each(['refresh', 'remember'] as const)(
  'expansion awaits the replacement read when %s retires an in-flight list read',
  async action => {
    window.history.replaceState(null, '', queryAddress({ customGroup: ['v1'] }, null));
    const store = createFakeSavedViewStore();
    const realList = store.list.bind(store);
    let releaseFirstList: (() => void) | null = null;
    let listCall = 0;
    const list = vi.spyOn(store, 'list').mockImplementation(async input => {
      const call = ++listCall;
      const snapshot = await realList(input);
      if (call === 1) {
        await new Promise<void>(resolve => { releaseFirstList = resolve; });
      }
      return snapshot;
    });
    const menuQuery = menuQuerySpy();
    let groups: ReturnType<typeof useCustomGroupList> | undefined;
    function Groups() { groups = useCustomGroupList('MEM', true); return null; }
    render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store, <><Groups /><QueryProbe /></>));
    await waitFor(() => expect(releaseFirstList).not.toBeNull());
    expect(menuQuery).not.toHaveBeenCalled();

    const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'New', savedScopeId: 'MEM', target: { fixed: ['E1'] } });
    if (!saved.ok) throw new Error('save failed');
    act(() => {
      if (action === 'refresh') groups?.refresh();
      else groups?.remember(saved.value);
    });
    await act(async () => { releaseFirstList!(); });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));

    await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
    expect(menuQuery).toHaveBeenCalledTimes(1);
    expect(menuQuery.mock.calls[0]?.[0].context.selection).toEqual(['E1']);
  },
);

it('keeps status loading when remember runs while the first list read is still out', async () => {
  const store = createFakeSavedViewStore([testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
  const realList = store.list.bind(store);
  let releaseFirst: (() => void) | null = null;
  let releaseSecond: (() => void) | null = null;
  let listCall = 0;
  vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 1) await new Promise<void>(resolve => { releaseFirst = resolve; });
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(releaseFirst).not.toBeNull());
  expect(groups?.status).toBe('loading');

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'New', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.remember(saved.value));
  await act(async () => { releaseFirst!(); });
  await waitFor(() => expect(releaseSecond).not.toBeNull());

  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([saved.value]);

  await act(async () => { releaseSecond!(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items).toHaveLength(2);
});

it.each(['omitted', 'live'] as const)(
  'ends an imperative expansion waiter on session change without restarting the old list read (%s signal)',
  async signalMode => {
    window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
    const store = createFakeSavedViewStore([testSavedView({ id: 'g1', kind: 'custom-group', savedScopeId: 'MEM', target: { fixed: ['E1'] } })]);
    let releaseList!: () => void;
    const list = vi.spyOn(store, 'list').mockImplementationOnce(
      () => new Promise(resolve => { releaseList = () => resolve([]); }),
    );
    const listEquipmentFacts = vi.fn(async () => facts);
    const menuQuery = menuQuerySpy();
    let fetcher: MenuFetch<null, { hits: number }> | undefined;
    function FetchProbe() {
      const next = useMenuFetch(endpoint);
      useLayoutEffect(() => { fetcher = next; });
      return null;
    }
    const firstAdapter = testAdapter({ session: () => session, menuQuery, listEquipmentFacts });
    const view = render(tree(firstAdapter, store, <FetchProbe />));
    await waitFor(() => expect(fetcher?.ready).toBe(true));

    const controller = new AbortController();
    const pending = fetcher!.fetch(null, signalMode === 'live' ? controller.signal : undefined);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    const nextSession = testSession(['platform:view']);
    const nextAdapter = testAdapter({ session: () => nextSession, menuQuery, listEquipmentFacts });
    view.rerender(tree(nextAdapter, store, <FetchProbe />));

    const settled = await Promise.race([
      pending.then(res => ({ kind: 'resolved' as const, res }), err => ({ kind: 'rejected' as const, err })),
      new Promise<{ kind: 'timeout' }>(resolve => setTimeout(() => resolve({ kind: 'timeout' }), 150)),
    ]);
    await act(async () => { releaseList(); });

    expect(settled.kind).not.toBe('timeout');
    if (settled.kind === 'resolved') expect(settled.res.outcome).toBe('error');
    expect(list).toHaveBeenCalledTimes(1);
    expect(listEquipmentFacts).not.toHaveBeenCalled();
    expect(menuQuery).not.toHaveBeenCalled();
  },
);

it('re-reads when a pre-write list failure settles after refresh', async () => {
  const store = createFakeSavedViewStore();
  const realList = store.list.bind(store);
  let rejectFirst!: (reason?: unknown) => void;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 1) {
      return new Promise((_, reject) => { rejectFirst = reject; });
    }
    return realList(input);
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'AfterFail', savedScopeId: 'MEM', target: { fixed: ['E1'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.refresh());
  await act(async () => { rejectFirst(new Error('transient')); });

  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(list).toHaveBeenCalledTimes(2);
  expect(groups?.items.map(item => ('view' in item ? item.view.name : item.id))).toEqual(['AfterFail']);
});

it('does not start a replacement list call after session change aborts a write-superseded read', async () => {
  const store = createFakeSavedViewStore();
  let releaseFirst!: () => void;
  const list = vi.spyOn(store, 'list').mockImplementationOnce(
    () => new Promise(resolve => { releaseFirst = () => resolve([]); }),
  );
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups({ enabled }: { enabled: boolean }) { groups = useCustomGroupList('MEM', enabled); return null; }
  const firstAdapter = testAdapter({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts });
  const view = render(tree(firstAdapter, store, <Groups enabled />));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

  act(() => groups?.refresh());
  const nextSession = testSession(['platform:view']);
  const nextAdapter = testAdapter({ session: () => nextSession, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts });
  view.rerender(tree(nextAdapter, store, <Groups enabled={false} />));

  await act(async () => { releaseFirst(); });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(list).toHaveBeenCalledTimes(1);
});

it('clears kept entries when identity changes to a new Scope while loading', async () => {
  const store = createFakeSavedViewStore();
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  let listCall = 0;
  vi.spyOn(store, 'list').mockImplementation(() => {
    const call = ++listCall;
    if (call === 1) return new Promise(resolve => { releaseFirst = () => resolve([]); });
    return new Promise(resolve => { releaseSecond = () => resolve([]); });
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups({ scopeId }: { scopeId: string }) { groups = useCustomGroupList(scopeId, true); return null; }
  const adapter = testAdapter({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts });
  const view = render(tree(adapter, store, <Groups scopeId="MEM" />));
  await waitFor(() => expect(listCall).toBe(1));

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'MemOnly', savedScopeId: 'MEM', target: { fixed: ['E1'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.remember(saved.value));
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([saved.value]);

  view.rerender(tree(adapter, store, <Groups scopeId="SYS" />));
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([]);

  await act(async () => { releaseFirst(); });
  await waitFor(() => expect(listCall).toBe(2));
  await act(async () => { releaseSecond(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
});

it('keeps previously shown groups offered when a refresh read fails after ready', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 2) {
      return new Promise((_, reject) => { rejectSecond = reject; });
    }
    return realList(input);
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);

  act(() => groups?.refresh());
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  await act(async () => { rejectSecond!(new Error('server offline')); });

  await waitFor(() => expect(groups?.status).toBe('error'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);
  expect(list).toHaveBeenCalledTimes(2);
});

it('offers a newly remembered group beside previously shown groups while errored and recovers with one new read', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 2) {
      return new Promise((_, reject) => { rejectSecond = reject; });
    }
    const snapshot = await realList(input);
    if (call === 3) {
      await new Promise<void>(resolve => { releaseThird = resolve; });
    }
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(groups?.status).toBe('ready'));

  act(() => groups?.refresh());
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  await act(async () => { rejectSecond!(new Error('server offline')); });
  await waitFor(() => expect(groups?.status).toBe('error'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'Recovered', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.remember(saved.value));
  await waitFor(() => expect(releaseThird).not.toBeNull());

  expect(groups?.status).toBe('error');
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0', saved.value.view.id]);

  await act(async () => { releaseThird!(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0', saved.value.view.id]);
  expect(list).toHaveBeenCalledTimes(3);
});

it('keeps previously shown groups while errored on refresh and recovers with one new read', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 2) {
      return new Promise((_, reject) => { rejectSecond = reject; });
    }
    const snapshot = await realList(input);
    if (call === 3) {
      await new Promise<void>(resolve => { releaseThird = resolve; });
    }
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(groups?.status).toBe('ready'));

  act(() => groups?.refresh());
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  await act(async () => { rejectSecond!(new Error('server offline')); });
  await waitFor(() => expect(groups?.status).toBe('error'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'UnknownSaved', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.refresh());
  await waitFor(() => expect(releaseThird).not.toBeNull());

  expect(groups?.status).toBe('error');
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);

  await act(async () => { releaseThird!(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0', saved.value.view.id]);
  expect(list).toHaveBeenCalledTimes(3);
});

it('replaces shown groups when a fresh list without a previously remembered group arrives', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let releaseFirst: (() => void) | null = null;
  let releaseSecond: (() => void) | null = null;
  let rejectThird: ((reason?: unknown) => void) | null = null;
  let listCall = 0;
  vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 3) {
      return new Promise((_, reject) => { rejectThird = reject; });
    }
    const snapshot = await realList(input);
    if (call === 1) await new Promise<void>(resolve => { releaseFirst = resolve; });
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(releaseFirst).not.toBeNull());

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'Ghost', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.remember(saved.value));
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([saved.value]);

  // Remove the remembered group before the fresh list reads so the answer omits it.
  store.rows.delete(saved.value.view.id);
  await act(async () => { releaseFirst!(); });
  await waitFor(() => expect(releaseSecond).not.toBeNull());
  await act(async () => { releaseSecond!(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);

  // A subsequent failed read must fall back to the fresh list, not the dropped remembered group.
  act(() => groups?.refresh());
  await waitFor(() => expect(rejectThird).not.toBeNull());
  await act(async () => { rejectThird!(new Error('offline')); });
  await waitFor(() => expect(groups?.status).toBe('error'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);
});

it.each(['remember', 'refresh'] as const)('ignores %s captured before a session change', async action => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const list = vi.spyOn(store, 'list');
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  const firstAdapter = testAdapter({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts });
  const view = render(tree(firstAdapter, store, <Groups />));
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(list).toHaveBeenCalledTimes(1);

  const oldRemember = groups!.remember;
  const oldRefresh = groups!.refresh;
  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'OldSession', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');
  store.rows.delete(saved.value.view.id);

  const nextSession = testSession(['platform:view']);
  const nextAdapter = testAdapter({ session: () => nextSession, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts });
  view.rerender(tree(nextAdapter, store, <Groups />));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(groups?.status).toBe('ready'));

  act(() => {
    if (action === 'remember') oldRemember(saved.value);
    else oldRefresh();
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(list).toHaveBeenCalledTimes(2);
  expect(groups?.status).toBe('ready');
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);
});

it('offers a remembered group while loading after a Scope change and reads again', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let releaseSecond: (() => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    if (call === 3) await new Promise<void>(resolve => { releaseThird = resolve; });
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups({ scopeId }: { scopeId: string }) { groups = useCustomGroupList(scopeId, true); return null; }
  const adapter = testAdapter({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts });
  const view = render(tree(adapter, store, <Groups scopeId="MEM" />));
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);

  view.rerender(tree(adapter, store, <Groups scopeId="SYS" />));
  await waitFor(() => expect(releaseSecond).not.toBeNull());
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([]);

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'SysGroup', savedScopeId: 'SYS', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.remember(saved.value));
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([saved.value]);

  await act(async () => { releaseSecond!(); });
  await waitFor(() => expect(releaseThird).not.toBeNull());
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([saved.value]);

  await act(async () => { releaseThird!(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0', saved.value.view.id]);
  expect(list).toHaveBeenCalledTimes(3);
});

it('offers both groups saved during one held read and rereads until no write overtakes it', async () => {
  const store = createFakeSavedViewStore();
  const realList = store.list.bind(store);
  let releaseFirst: (() => void) | null = null;
  let releaseSecond: (() => void) | null = null;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 1) await new Promise<void>(resolve => { releaseFirst = resolve; });
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(releaseFirst).not.toBeNull());

  const first = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'First', savedScopeId: 'MEM', target: { fixed: ['E1'] } });
  const second = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'Second', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!first.ok || !second.ok) throw new Error('save failed');
  act(() => {
    groups?.remember(first.value);
    groups?.remember(second.value);
  });
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([first.value, second.value]);

  await act(async () => { releaseFirst!(); });
  await waitFor(() => expect(releaseSecond).not.toBeNull());
  expect(groups?.status).toBe('loading');
  expect(groups?.items).toEqual([first.value, second.value]);

  await act(async () => { releaseSecond!(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual([first.value.view.id, second.value.view.id]);
  expect(list).toHaveBeenCalledTimes(2);
});

it('keeps a group remembered during a held refresh when the replacement read fails before React renders', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let releaseSecond: (() => void) | null = null;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 3) throw new Error('server offline');
    const snapshot = await realList(input);
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts }, store, <Groups />));
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0']);

  act(() => groups?.refresh());
  await waitFor(() => expect(releaseSecond).not.toBeNull());

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'SavedDuringRefresh', savedScopeId: 'MEM', target: { fixed: ['E2'] } });
  if (!saved.ok) throw new Error('save failed');

  await act(async () => {
    groups?.remember(saved.value);
    releaseSecond!();
  });

  await waitFor(() => expect(groups?.status).toBe('error'));
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g0', saved.value.view.id]);
  expect(list).toHaveBeenCalledTimes(3);
});

it('tracks hasLoaded per owner: stays false on initial failure and remember, turns true on ready, and resets on Scope change', async () => {
  const store = createFakeSavedViewStore();
  const realList = store.list.bind(store);
  let releaseSecond: (() => void) | null = null;
  let listCall = 0;
  vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 1 || call === 3) throw new Error('server offline');
    const snapshot = await realList(input);
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    return snapshot;
  });
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups({ scopeId }: { scopeId: string }) { groups = useCustomGroupList(scopeId, true); return null; }
  const adapter = testAdapter({ session: () => session, menuQuery: menuQuerySpy(), listEquipmentFacts: async () => facts });
  const view = render(tree(adapter, store, <Groups scopeId="MEM" />));

  await waitFor(() => expect(groups?.status).toBe('error'));
  expect(groups?.hasLoaded).toBe(false);

  const saved = await store.save({ schemaVersion: 1, kind: 'custom-group', name: 'FirstSaved', savedScopeId: 'MEM', target: { fixed: ['E1'] } });
  if (!saved.ok) throw new Error('save failed');
  act(() => groups?.remember(saved.value));
  await waitFor(() => expect(releaseSecond).not.toBeNull());
  expect(groups?.status).toBe('error');
  expect(groups?.hasLoaded).toBe(false);
  expect(groups?.items).toEqual([saved.value]);

  await act(async () => { releaseSecond!(); });
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.hasLoaded).toBe(true);

  act(() => groups?.refresh());
  await waitFor(() => expect(groups?.status).toBe('error'));
  expect(groups?.hasLoaded).toBe(true);

  view.rerender(tree(adapter, store, <Groups scopeId="SYS" />));
  expect(groups?.status).toBe('loading');
  expect(groups?.hasLoaded).toBe(false);
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(groups?.hasLoaded).toBe(true);
});

it('keeps error, retained groups and hasLoaded when a shared menu query fails, and re-reads current access on the next menu query', async () => {
  window.history.replaceState(null, '', queryAddress({ customGroup: ['g1'] }, null));
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g1', kind: 'custom-group', name: 'Existing', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  const list = vi.spyOn(store, 'list').mockImplementation(async input => {
    const call = ++listCall;
    if (call === 2) {
      return new Promise((_, reject) => { rejectSecond = reject; });
    }
    if (call === 3) {
      await new Promise<void>(resolve => { releaseThird = resolve; });
      return [{ id: 'g1', denied: true, reason: 'scope' }];
    }
    return realList(input);
  });
  const menuQuery = menuQuerySpy();
  let groups: ReturnType<typeof useCustomGroupList> | undefined;
  function Groups() { groups = useCustomGroupList('MEM', true); return null; }
  render(tree({ session: () => session, menuQuery, listEquipmentFacts: async () => facts }, store, <><Groups /><QueryProbe /></>));

  await waitFor(() => expect(groups?.status).toBe('ready'));
  await waitFor(() => expect(state?.response?.outcome).toBe('ok'));
  expect(groups?.hasLoaded).toBe(true);
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g1']);
  expect(menuQuery).toHaveBeenCalledTimes(1);

  menuQuery.mockClear();
  act(() => state?.refetch());
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  await act(async () => { rejectSecond!(new Error('server offline')); });

  await waitFor(() => expect(state?.response?.outcome).toBe('error'));
  expect(groups?.status).toBe('error');
  expect(groups?.hasLoaded).toBe(true);
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g1']);
  expect(menuQuery).not.toHaveBeenCalled();

  act(() => state?.refetch());
  await waitFor(() => expect(releaseThird).not.toBeNull());
  expect(list).toHaveBeenCalledTimes(3);
  expect(groups?.status).toBe('error');
  expect(groups?.hasLoaded).toBe(true);
  expect(groups?.items.map(item => ('view' in item ? item.view.id : item.id))).toEqual(['g1']);

  await act(async () => { releaseThird!(); });
  await waitFor(() => expect(state?.response?.message).toBe('customGroup blocked: g1 (scope)'));
  await waitFor(() => expect(groups?.status).toBe('ready'));
  expect(menuQuery).not.toHaveBeenCalled();
  expect(list).toHaveBeenCalledTimes(3);
});
