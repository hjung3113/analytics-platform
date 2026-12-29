import { createContext, Profiler, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { defineEndpoint, groupId, HierarchyFailure, isAnswered, spaceId, type ApiResponse, type HierarchyPage, type HierarchySource, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuFetch, usePlatformQuery, useProtectedChunks, useProtectedPlatformQuery, useUnsavedGuard, type PlatformMenuEntry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { createSyntheticHierarchySource, stubHierarchyGeometry } from '@ap/components/testing';
import { AppShell } from '../AppShell';
import { useHostPlatform } from '@ap/kernel/host';
const subscriptions = vi.hoisted(() => ({ opened: vi.fn(), closed: vi.fn(), received: vi.fn() }));
vi.mock('@ap/kernel/host', async importOriginal => {
  const host = await importOriginal<typeof import('@ap/kernel/host')>();
  const { useCallback } = await import('react');
  return {
    ...host,
    useHierarchyRefreshSubscription() {
      const subscribe = host.useHierarchyRefreshSubscription();
      return useCallback<ReturnType<typeof host.useHierarchyRefreshSubscription>>(listener => {
        subscriptions.opened();
        const unsubscribe = subscribe(event => {
          subscriptions.received(event);
          listener(event);
        });
        return () => { subscriptions.closed(); unsubscribe(); };
      }, [subscribe]);
    },
  };
});

function RouteControl() { const { navigate, linkTo } = useHostPlatform(); return <button onClick={() => navigate(linkTo('fixture-plain'))}>Other group</button>; }
const SourceContext = createContext<HierarchySource | null>(null);
const mounted = vi.fn();
function Source({ children }: { children: (source: HierarchySource) => ReactNode }) { mounted(); return children(useContext(SourceContext)!); }
function Dirty() { useUnsavedGuard(true, { leaves: 'address' }); return null; }
const menu = (id: string, group: ReturnType<typeof groupId>, path: string): PlatformMenuEntry => ({ id, group, path, primary: true, label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'catalog', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['object'], hiddenPageKeys: ['object'] });
function fixtures(mode: 'drill' | 'tree' = 'drill', platform = false, visibleKey = false) {
  const navTree = { label: { ko: '동적 항목', en: 'Dynamic items' }, Source, mode, currentNodeId: (location: { page: (key: string) => string | null }) => location.page('object') };
  const home = menu('fixture-home', groupId('fixture-space'), '/fixture');
  const global = menu('fixture-platform', groupId('fixture-global'), '/global');
  return createRegistry({ spaces: [testSpace({ homeMenuId: home.id })], groups: [{ id: groupId('fixture-space'), space: spaceId('mars'), label: { ko: '공간', en: 'Space' }, icon: House }, { id: groupId('fixture-other'), space: spaceId('mars'), label: { ko: '다른 그룹', en: 'Other' }, icon: House }, { id: groupId('fixture-global'), space: null, label: { ko: '플랫폼', en: 'Platform' }, icon: House }], menus: [{ ...home, ...(visibleKey ? { hiddenPageKeys: undefined } : {}), navTree: platform ? undefined : navTree }, { ...global, navTree: platform ? navTree : undefined }, { ...menu('fixture-plain', groupId('fixture-other'), '/other'), primary: true }, { ...menu('fixture-child', groupId('fixture-space'), '/child'), primary: false, navHidden: true, parent: home.id }] });
}
function targetSource(menuId = 'fixture-home'): HierarchySource {
  const synthetic = createSyntheticHierarchySource({ nodes: 5000, depth: 6 });
  const target = (page: Awaited<ReturnType<HierarchySource['listChildren']>>) => ({ ...page, nodes: page.nodes.map(node => ({ ...node, target: { menuId, page: { object: node.id } } })) });
  return { listChildren: async args => target(await synthetic.listChildren(args)), resolveAncestors: synthetic.resolveAncestors, searchNodes: async args => target(await synthetic.searchNodes!(args)) };
}
let restore: () => void;
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false'); restore = stubHierarchyGeometry(); mounted.mockClear(); window.history.replaceState(null, '', '/fixture?v=1'); });
afterEach(() => { cleanup(); restore(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function mount(source = targetSource(), mode: 'drill' | 'tree' = 'drill', platform = false, dirty = false, visibleKey = false) {
  let session = testSession(['platform:view']);
  let notify = () => {};
  const adapter = testAdapter({ session: () => session, subscribe: listener => { notify = listener; return () => {}; } });
  const view = render(<SourceContext.Provider value={source}><I18nProvider><PlatformProvider registry={fixtures(mode, platform, visibleKey)} adapter={adapter}><AppShell><RouteControl />{dirty ? <Dirty /> : <input aria-label="editor" />}</AppShell></PlatformProvider></I18nProvider></SourceContext.Provider>);
  return { ...view, updateSession(next: Session) { act(() => { session = next; notify(); }); } };
}
it.each([false, true])('hosts declared hierarchy in the real AppShell (platform=%s)', async platform => {
  if (platform) window.history.replaceState(null, '', '/global?v=1');
  mount(targetSource(platform ? 'fixture-platform' : 'fixture-home'), platform ? 'tree' : 'drill', platform);
  const group = await screen.findByRole('group', { name: '동적 항목' });
  await within(group).findByRole('link', { name: 'Item 1' });
  expect(within(group).queryByRole('heading')).toBeNull();
  expect(within(group).queryByRole('region')).toBeNull();
  fireEvent.click(within(group).getByRole('link', { name: 'Item 1' }));
  await waitFor(() => expect(within(group).getByRole(platform ? 'treeitem' : 'link', { name: 'Item 1' }).getAttribute('aria-current')).toBe('location'));
  const navigation = group.closest('nav')!;
  expect(navigation.querySelectorAll('[aria-current="page"]').length).toBe(1);
  expect(navigation.querySelectorAll('[data-current-marker]').length).toBe(2);
});
it('never mounts Source for a denied declaring menu, and invalidates same-render on grant/session changes', async () => {
  localStorage.setItem('platform:sidebar-collapsed:v1:second:', 'false'); // This test needs the second account's hierarchy expanded too.
  const source = targetSource(); const list = vi.spyOn(source, 'listChildren');
  const view = mount(source);
  await screen.findByRole('link', { name: 'Item 1' });
  view.updateSession(testSession(['platform:view'], { user: { id: 'second' } }));
  expect(screen.queryByRole('link', { name: 'Item 1' })).toBeNull();
  await screen.findByRole('link', { name: 'Item 1' });
  expect(list).toHaveBeenCalledTimes(2);
  view.updateSession(testSession(['platform:view'], { user: { id: 'second' } }));
  expect(screen.queryByRole('link', { name: 'Item 1' })).toBeNull();
  await screen.findByRole('link', { name: 'Item 1' });
  expect(list).toHaveBeenCalledTimes(3);
  const mounts = mounted.mock.calls.length;
  view.updateSession(testSession([]));
  expect(screen.queryByRole('group', { name: '동적 항목' })).toBeNull();
  expect(mounted.mock.calls.length).toBe(mounts);
});
it('switches between declaring and plain groups without changing hook order', async () => {
  const error = vi.spyOn(console, 'error');
  mount();
  await screen.findByRole('link', { name: 'Item 1' });
  fireEvent.click(screen.getByRole('button', { name: 'Other group' }));
  await waitFor(() => expect(window.location.pathname).toContain('fixture-plain'));
  expect(error.mock.calls.some(args => /order of Hooks|Rendered (more|fewer) hooks/.test(String(args[0])))).toBe(false);
});

describe('a refusal accepted away from its owning screen', () => {
  const destinations = [
    { name: 'another hierarchy', hasHierarchy: true, sameGroup: false },
    { name: 'a plain section', hasHierarchy: false, sameGroup: false },
    { name: 'a plain screen in the same section', hasHierarchy: false, sameGroup: true },
  ];

  it.each(destinations)('withholds former names on return from $name', async ({ hasHierarchy, sameGroup }) => {
    subscriptions.received.mockClear();
    const homeGroup = groupId('fixture-space');
    const otherGroup = groupId('fixture-other');
    const home = menu('fixture-home', homeGroup, '/fixture');
    const other = { ...menu('fixture-other', sameGroup ? homeGroup : otherGroup, '/other'), primary: !sameGroup };
    const navTree = { label: { ko: '계층 A', en: 'Hierarchy A' }, Source };
    const originalName = 'Original A name';
    const freshName = 'Reread A name';
    const page = (label: string, menuId: string) => ({ nodes: [{ id: 'item', label, kind: 'leaf', hasChildren: false, target: { menuId } }] });
    let finishReread!: (answer: Awaited<ReturnType<HierarchySource['listChildren']>>) => void;
    const reread = new Promise<Awaited<ReturnType<HierarchySource['listChildren']>>>(resolve => { finishReread = resolve; });
    const source: HierarchySource = {
      listChildren: vi.fn<HierarchySource['listChildren']>().mockResolvedValueOnce(page(originalName, home.id)).mockReturnValue(reread),
      resolveAncestors: async () => [],
    };
    const otherSource: HierarchySource = {
      listChildren: async () => page('B name', other.id),
      resolveAncestors: async () => [],
    };
    const registry = createRegistry({
      spaces: [testSpace({ homeMenuId: home.id })],
      groups: [
        { id: homeGroup, space: spaceId('mars'), label: home.label, icon: House },
        ...sameGroup ? [] : [{ id: otherGroup, space: spaceId('mars'), label: other.label, icon: House }],
      ],
      menus: [
        { ...home, navTree },
        { ...other, navTree: hasHierarchy ? { label: { ko: '계층 B', en: 'Hierarchy B' }, Source: ({ children }) => children(otherSource) } : undefined },
      ],
    });
    let refuse!: (answer: ApiResponse<never>) => void;
    const run = vi.fn(() => new Promise<ApiResponse<never>>(resolve => { refuse = resolve; }));
    const refusalText = 'Fixture read refused';
    function Reader() {
      const { route, navigate, linkTo } = useHostPlatform();
      const { response } = useProtectedPlatformQuery(run, { endpointMenuId: home.id });
      return <>
        <output aria-label="Reader menu">{route?.menu.id}</output>
        <output>{response?.outcome === 'forbidden' ? refusalText : 'Waiting for fixture read'}</output>
        <button onClick={() => navigate(linkTo(other.id))}>Go to B</button>
        <button onClick={() => navigate(linkTo(home.id))}>Return to A</button>
      </>;
    }
    const commits: { originalNameVisible: boolean; rereadShown: boolean }[] = [];
    let returned = false;
    const session = testSession(['platform:view']);
    const adapter = testAdapter({ session: () => session });
    render(<Profiler id="shell" onRender={() => {
      if (!returned || screen.queryByLabelText('Reader menu')?.textContent !== home.id || !screen.queryByText(refusalText)) return;
      commits.push({ originalNameVisible: screen.queryByRole('link', { name: originalName }) !== null, rereadShown: screen.queryByRole('link', { name: freshName }) !== null });
    }}><SourceContext.Provider value={source}><I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
      <AppShell><Reader /></AppShell>
    </PlatformProvider></I18nProvider></SourceContext.Provider></Profiler>);

    await screen.findByRole('link', { name: originalName });
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Go to B' }));
    await waitFor(() => expect(screen.getByLabelText('Reader menu')).toHaveTextContent(other.id));
    if (hasHierarchy) await screen.findByRole('link', { name: 'B name' });
    expect(screen.queryByRole('group', { name: '계층 B' }) !== null).toBe(hasHierarchy);
    expect(screen.queryByRole('link', { name: originalName }) !== null).toBe(sameGroup);
    await act(async () => refuse({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' }));
    expect(screen.getByText(refusalText)).toBeVisible();
    const atAccept = subscriptions.received.mock.calls.length;
    if (sameGroup) {
      expect(subscriptions.received.mock.calls.filter(([event]) => event.reason === 'screen-refusal')).toEqual([
        [{ reason: 'screen-refusal', menuId: home.id }],
      ]);
    }

    returned = true;
    fireEvent.click(screen.getByRole('button', { name: 'Return to A' }));
    await waitFor(() => expect(screen.getByLabelText('Reader menu')).toHaveTextContent(home.id));
    expect(commits.length).toBeGreaterThan(0);
    expect(commits).not.toContainEqual({ originalNameVisible: true, rereadShown: false });
    expect(source.listChildren).toHaveBeenCalledTimes(2);
    expect(subscriptions.received.mock.calls.slice(atAccept).filter(([event]) => event.reason === 'screen-refusal')).toEqual([]);
    await act(async () => finishReread(page(freshName, home.id)));
    expect(await screen.findByRole('link', { name: freshName })).toBeVisible();
    expect(commits).not.toContainEqual({ originalNameVisible: true, rereadShown: false });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

it('retries the plain screen in its first layout while the declaring hierarchy stays open', async () => {
  subscriptions.received.mockClear();
  const group = groupId('fixture-space');
  const home = menu('fixture-home', group, '/fixture');
  const plain = { ...menu('fixture-plain', group, '/other'), primary: false };
  const source = targetSource();
  const list = vi.spyOn(source, 'listChildren');
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: home.id })],
    groups: [{ id: group, space: spaceId('mars'), label: home.label, icon: House }],
    menus: [{ ...home, navTree: { label: home.label, Source } }, plain],
  });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  const empty: ApiResponse<never> = { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' };
  let finish!: (answer: ApiResponse<never>) => void;
  const retryAnswer = new Promise<ApiResponse<never>>(resolve => { finish = resolve; });
  const transport = vi.fn<(menuId: string | undefined) => Promise<ApiResponse<never>>>()
    .mockResolvedValueOnce(empty).mockReturnValue(retryAnswer);
  const refusalFrames: { oldNameVisible: boolean; notices: number }[] = [];
  function Reader() {
    const { route } = useHostPlatform();
    const id = route?.menu.id;
    const { response, refetch } = usePlatformQuery(() => transport(id), { identity: 'session' });
    useLayoutEffect(() => {
      if (id === plain.id) refetch();
    }, [id, refetch]);
    useLayoutEffect(() => {
      if (response?.outcome === 'forbidden') {
        refusalFrames.push({
          oldNameVisible: screen.queryByRole('link', { name: 'Item 1' }) !== null,
          notices: subscriptions.received.mock.calls.filter(([event]) => event.reason === 'screen-refusal').length,
        });
      }
    });
    return <output>{response?.outcome ?? 'waiting'}</output>;
  }
  render(<SourceContext.Provider value={source}><I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    <AppShell><RouteControl /><Reader /></AppShell>
  </PlatformProvider></I18nProvider></SourceContext.Provider>);

  await screen.findByRole('link', { name: 'Item 1' });
  await screen.findByText('empty', { selector: 'output' });
  fireEvent.click(screen.getByRole('button', { name: 'Other group' }));
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
  await act(async () => finish({ ...empty, outcome: 'forbidden' }));
  await screen.findByText('forbidden', { selector: 'output' });
  expect(transport.mock.calls).toEqual([[home.id], [plain.id]]);
  expect(refusalFrames.length).toBeGreaterThan(0);
  expect(refusalFrames.every(frame => frame.oldNameVisible && frame.notices === 0)).toBe(true);
  expect(subscriptions.received.mock.calls.filter(([event]) => event.reason === 'screen-refusal')).toEqual([]);
  expect(list).toHaveBeenCalledTimes(1);
});

const hierarchyEndpoint = defineEndpoint<Record<string, never>, HierarchyPage>({
  id: 'fixture.hierarchy', menuId: 'fixture-home', paramKeys: {}, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});

function EndpointSource({ children }: { children: (source: HierarchySource) => ReactNode }) {
  const { fetch } = useMenuFetch(hierarchyEndpoint);
  const committed = useRef(fetch);
  useLayoutEffect(() => { committed.current = fetch; }, [fetch]);
  const source = useMemo<HierarchySource>(() => ({
    async listChildren({ signal }) {
      const response = await committed.current({}, signal);
      if (!isAnswered(response.outcome)) {
        const kind = response.outcome === 'forbidden' ? 'forbidden' : 'deleted';
        throw new HierarchyFailure(kind, kind, response);
      }
      return response.data ?? { nodes: [] };
    },
    resolveAncestors: async () => [],
  }), []);
  return children(source);
}

it.each([403, 404])('refreshes the hierarchy once when both the screen and the reread get HTTP %s', async status => {
  subscriptions.received.mockClear();
  const refusal: ApiResponse<never> = {
    outcome: status === 403 ? 'forbidden' : 'error',
    ...(status === 404 ? { message: 'http_404' } : {}),
    data: null, assessments: [], trust: null, correlationId: 'fixture',
  };
  const hierarchyRead = vi.fn<() => Promise<ApiResponse<HierarchyPage>>>()
    .mockResolvedValueOnce({
      ...refusal, outcome: 'ok',
      data: { nodes: [{ id: 'item', label: 'Original name', kind: 'leaf', hasChildren: false, target: { menuId: 'fixture-home' } }] },
    })
    .mockResolvedValue(refusal);
  const homeGroup = groupId('fixture-space');
  const home = menu('fixture-home', homeGroup, '/fixture');
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: home.id })],
    groups: [{ id: homeGroup, space: spaceId('mars'), label: home.label, icon: House }],
    menus: [{ ...home, navTree: { label: { ko: '계층', en: 'Hierarchy' }, Source: EndpointSource } }],
  });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session, menuQuery: hierarchyRead });
  let finish!: (answer: ApiResponse<never>) => void;
  const pending = new Promise<ApiResponse<never>>(resolve => { finish = resolve; });
  const run = () => pending;
  function Reader() {
    const { response } = useProtectedPlatformQuery(run);
    return <output>{response ? 'Screen refused' : 'Waiting for screen read'}</output>;
  }

  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><AppShell><Reader /></AppShell></PlatformProvider></I18nProvider>);
  const oldName = await screen.findByRole('link', { name: 'Original name' });
  expect(oldName).toBeVisible();
  expect(hierarchyRead).toHaveBeenCalledTimes(1);

  await act(async () => finish(refusal));
  expect(screen.getByText('Screen refused')).toBeVisible();
  const sidebarOutcome = status === 403 ? '이 Scope에 접근 권한이 없습니다' : '데이터를 불러오지 못했습니다';
  expect(within(screen.getByRole('group', { name: '계층' })).getByText(sidebarOutcome)).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Original name' })).toBeNull();
  expect(hierarchyRead).toHaveBeenCalledTimes(2);
  expect(subscriptions.received.mock.calls.filter(([event]) => event.reason === 'screen-refusal')).toEqual([
    [{ reason: 'screen-refusal', menuId: home.id }],
  ]);
});

it('restores hidden page keys on a navHidden child and keeps its parent menu current', async () => {
  window.history.replaceState(null, '', '/mars/fixture-child?v=1&object=node-0125');
  mount(targetSource('fixture-child'));
  const group = await screen.findByRole('group', { name: '동적 항목' });
  const current = await within(group).findByRole('link', { name: 'Item 125' });
  expect(current.getAttribute('aria-current')).toBe('location');
  expect(screen.getByRole('link', { name: 'fixture-home' }).getAttribute('aria-current')).toBe('page');
  expect(group.contains(document.activeElement)).toBe(false);
});

it('subscribes only while the declaring hierarchy is presented and allowed', async () => {
  subscriptions.opened.mockClear();
  subscriptions.closed.mockClear();
  const view = mount();
  await screen.findByRole('link', { name: 'Item 1' });
  expect(subscriptions.opened).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '사이드바 접기' }));
  expect(subscriptions.closed).toHaveBeenCalledTimes(1);
  fireEvent.click(within(screen.getByRole('navigation', { name: '시스템 레일' })).getByRole('button', { name: '공간 · 예정' }));
  await screen.findByRole('link', { name: 'Item 1' });
  expect(subscriptions.opened).toHaveBeenCalledTimes(2);
  view.updateSession(testSession([]));
  expect(subscriptions.closed).toHaveBeenCalledTimes(2);
  expect(subscriptions.opened).toHaveBeenCalledTimes(2);
});

it('refreshes a local drill breadcrumb from its confirmed parent page', async () => {
  let now = 100_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  let branchLabel = 'Old branch label';
  const branch = { id: 'branch', kind: 'group', hasChildren: true };
  mount({
    listChildren: async ({ parentId }) => ({ nodes: parentId === null
      ? [{ ...branch, label: branchLabel }]
      : [{ id: 'child', label: 'Child row', kind: 'leaf', hasChildren: false, target: { menuId: 'fixture-home' } }] }),
    resolveAncestors: async () => [],
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Old branch label 펼치기' }));
  await screen.findByRole('link', { name: 'Child row' });
  branchLabel = 'New branch label';
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  visibility.mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  now += 30_000;
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.getByText('Old branch label')).toBeVisible();
  expect(await screen.findByText('New branch label')).toBeVisible();
  expect(screen.queryByText('Old branch label')).toBeNull();
  expect(await screen.findByRole('link', { name: 'Child row' })).toBeVisible();
});

it.each(['focus first', 'visibility first'])('focus and visibility together publish one eligible return (%s)', async order => {
  let visibility: DocumentVisibilityState = 'visible';
  let now = 100_000;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  subscriptions.received.mockClear();
  const source = targetSource();
  const list = vi.spyOn(source, 'listChildren');
  mount(source);
  await screen.findByRole('link', { name: 'Item 1' });
  visibility = 'hidden';
  fireEvent(document, new Event('visibilitychange'));
  now += 30_000;
  visibility = 'visible';
  const focus = () => fireEvent(window, new Event('focus'));
  const reveal = () => fireEvent(document, new Event('visibilitychange'));
  if (order === 'focus first') { focus(); reveal(); }
  else { reveal(); focus(); }
  expect(subscriptions.received.mock.calls).toEqual([[{ reason: 'tab-return' }]]);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
});

const chunkEndpoint = defineEndpoint<{ from: string; to: string }, string[]>({
  id: 'fixture.chunks', menuId: 'fixture-home', paramKeys: { from: true, to: true },
  permission: 'platform:view', requiresScope: false, context: {}, kinds: ['collection'],
  mergeTimeDomain: false, chunk: { maxMinutes: 60 },
});
const chunkWindow = ['2026-09-25T08:00:00', '2026-09-25T09:00:00'] as const;
const missingChunk: ApiResponse<never> = {
  outcome: 'error', message: 'http_404', data: null, assessments: [], trust: null, correlationId: 'fixture',
};

function mountChunkRefusals(count: number) {
  const home = menu('fixture-home', groupId('fixture-space'), '/fixture');
  const other = menu('fixture-other', groupId('fixture-other'), '/other');
  const makeSource = (entry: PlatformMenuEntry, name: string) => ({
    listChildren: vi.fn<HierarchySource['listChildren']>().mockResolvedValue({
      nodes: [{ id: 'item', label: name, kind: 'leaf', hasChildren: false, target: { menuId: entry.id } }],
    }),
    resolveAncestors: async () => [],
  });
  const homeSource = makeSource(home, 'A name');
  const otherSource = makeSource(other, 'B name');
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: home.id }), testSpace({ id: spaceId('venus'), homeMenuId: other.id })],
    groups: [
      { id: home.group, space: spaceId('mars'), label: home.label, icon: House },
      { id: other.group, space: spaceId('venus'), label: other.label, icon: House },
    ],
    menus: [
      { ...home, navTree: { label: home.label, Source } },
      { ...other, navTree: { label: other.label, Source: ({ children }) => children(otherSource) } },
    ],
  });
  const pending: ((answer: ApiResponse<never>) => void)[] = [];
  const session = testSession(['platform:view']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: () => new Promise<ApiResponse<never>>(resolve => { pending.push(resolve); }),
  });
  const chunks = Array.from({ length: count }, (_, index) => ({
    key: String(index), params: { from: chunkWindow[0], to: chunkWindow[1] },
  }));
  function Reader() {
    const read = useProtectedChunks(chunkEndpoint, { chunks, first: chunkWindow, decode: data => data, empty: [] });
    const failed = read.status === 'open' ? [...read.parts.values()].filter(part => part.status === 'failed').length : 0;
    return <output aria-label="Failed chunks">{failed}</output>;
  }
  function Controls() {
    const { navigate, linkTo } = useHostPlatform();
    return <>
      <button onClick={() => navigate(linkTo(other.id))}>Go to B</button>
      <button onClick={() => navigate(linkTo(home.id))}>Return to A</button>
    </>;
  }
  const failureFrames: { namesVisible: boolean; reads: number }[] = [];
  render(<Profiler id="chunk-shell" onRender={() => {
    if (screen.queryByLabelText('Failed chunks')?.textContent !== String(count)) return;
    failureFrames.push({ namesVisible: !!screen.queryByRole('link', { name: 'A name' }), reads: homeSource.listChildren.mock.calls.length });
  }}><SourceContext.Provider value={homeSource}><I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    <AppShell><Controls /><Reader /></AppShell>
  </PlatformProvider></I18nProvider></SourceContext.Provider></Profiler>);
  return {
    homeSource, otherSource, pending, failureFrames,
    refuse: async (index: number) => {
      expect(pending[index]).toBeTypeOf('function');
      pending[index]!(missingChunk);
      for (let turn = 0; turn < 12; turn++) await Promise.resolve();
    },
  };
}

it('refreshes A for the second chunk refusal in a frame after returning from B', async () => {
  const h = mountChunkRefusals(2);
  await screen.findByRole('link', { name: 'A name' });
  fireEvent.click(screen.getByRole('button', { name: 'Go to B' }));
  await screen.findByRole('link', { name: 'B name' });
  expect(screen.queryByRole('link', { name: 'A name' })).toBeNull();
  expect(h.pending).toHaveLength(2);

  vi.useFakeTimers();
  await act(async () => h.refuse(0));
  expect(h.otherSource.listChildren).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Return to A' })); });
  expect(screen.getByRole('link', { name: 'A name' })).toBeVisible();
  expect(screen.getByLabelText('Failed chunks')).toHaveTextContent('0');
  const readsOnReturn = h.homeSource.listChildren.mock.calls.length;
  h.homeSource.listChildren.mockReturnValue(new Promise(() => {}));

  await act(async () => h.refuse(1));
  expect(screen.getByLabelText('Failed chunks')).toHaveTextContent('0');
  await act(async () => { await vi.advanceTimersByTimeAsync(60); });
  expect(screen.getByLabelText('Failed chunks')).toHaveTextContent('2');
  expect(h.failureFrames[0]).toEqual({ namesVisible: false, reads: readsOnReturn + 1 });
});

it('refreshes the real sidebar once for 100 accepted chunk refusals in one frame', async () => {
  subscriptions.received.mockClear();
  const h = mountChunkRefusals(100);
  await screen.findByRole('link', { name: 'A name' });
  expect(h.homeSource.listChildren).toHaveBeenCalledTimes(1);
  h.homeSource.listChildren.mockReturnValue(new Promise(() => {}));
  vi.useFakeTimers();

  await act(async () => {
    for (let index = 0; index < 100; index++) await h.refuse(index);
  });
  expect(subscriptions.received.mock.calls.filter(([event]) => event.reason === 'screen-refusal')).toHaveLength(100);
  expect(screen.getByLabelText('Failed chunks')).toHaveTextContent('0');
  expect(screen.queryByRole('link', { name: 'A name' })).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(60); });
  expect(screen.getByLabelText('Failed chunks')).toHaveTextContent('100');
  expect(h.homeSource.listChildren).toHaveBeenCalledTimes(2);
});
