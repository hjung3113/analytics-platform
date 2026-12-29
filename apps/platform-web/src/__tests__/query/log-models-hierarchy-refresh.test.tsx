import { Profiler, useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import {
  defineAction, defineEndpoint, groupId, menuPermission, spaceId,
  type ApiResponse, type HierarchyNode, type HierarchyPage, type MenuQuery,
} from '@ap/contracts';
import { stubHierarchyGeometry } from '@ap/components/testing';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, useMenuQuery, usePlatform } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '@ap/menu-log-models';
import { AppShell, RouteOutlet } from '@ap/shell';

const projectManage = menuPermission('lifecycle:project-manage');
const space = spaceId('log-dev');
const group = groupId('logModels');
const makeRegistry = (mode: 'tree' | 'drill') => createRegistry({
  permissions: [projectManage],
  spaces: [{ id: space, label: { ko: '로그', en: 'Log' }, description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-models' }],
  groups: [{ id: group, label: { ko: '모델', en: 'Models' }, icon: Cpu, space }],
  menus: manifests.map(menu => menu.navTree && mode === 'drill' ? { ...menu, navTree: { ...menu.navTree, mode } } : menu),
});
const registry = makeRegistry('tree');
const hierarchy = defineEndpoint({
  id: 'logLifecycle.hierarchy', menuId: 'log-models', permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], paramKeys: {}, mergeTimeDomain: false,
});
const screenLocalEndpoint = defineEndpoint<{ stage: string | null }, unknown>({
  id: 'fixture.filterRead', menuId: 'log-models', permission: 'platform:view', requiresScope: false,
  paramKeys: { stage: true }, context: {}, kinds: [], mergeTimeDomain: false,
});
const relatedWrite = defineAction({
  id: 'fixture.rename', menuId: 'log-models', permission: projectManage, requiresScope: false,
  inputKeys: {}, concurrency: 'none', invalidates: [hierarchy],
});
const unrelatedWrite = defineAction({
  id: 'fixture.other', menuId: 'log-validation-requests', permission: projectManage, requiresScope: false,
  inputKeys: {}, concurrency: 'none', invalidates: [defineEndpoint({
    id: 'logLifecycle.requests', menuId: 'log-validation-requests', permission: 'platform:view',
    requiresScope: false, context: {}, kinds: [], paramKeys: {}, mergeTimeDomain: false,
  })],
});

const vendor = '11111111-1111-4111-8111-111111111111';
const child = '22222222-2222-4222-8222-222222222222';
const departed = '33333333-3333-4333-8333-333333333333';
const rootId = `v/${vendor}`;
const childId = `${rootId}/p/${child}`;
const oldName = 'Fixture vendor before';
const newName = 'Fixture vendor after';
const lateName = 'Fixture vendor from cancelled request';
const branchName = 'Fixture process before';
const newBranchName = 'Fixture process after';
const departedName = 'Fixture departed vendor';
const treeLabel = '모델 계층';
const modelPath = '/log-dev/log-models?v=1';
const modelRead = 'logLifecycle.models';
const otherRead = 'logLifecycle.requests';
const response = (data: unknown, outcome: ApiResponse<unknown>['outcome'] = 'ok'): ApiResponse<unknown> =>
  ({ outcome, data, assessments: [], trust: null, correlationId: 'fixture' });
const rootNode = (label: string): HierarchyNode => ({
  id: rootId, kind: 'vendor', label, hasChildren: true, target: { menuId: 'log-models', page: { vendorId: vendor } },
});
const otherNode: HierarchyNode = {
  id: `v/${departed}`, kind: 'vendor', label: departedName, hasChildren: false,
  target: { menuId: 'log-models', page: { vendorId: departed } },
};
const processNode = (label: string): HierarchyNode => ({
  id: childId, parentId: rootId, kind: 'process', label, hasChildren: false,
  target: { menuId: 'log-models', page: { vendorId: vendor, processId: child } },
});
const page = (...nodes: HierarchyNode[]): HierarchyPage => ({ nodes });
const emptyScreen = response({ rows: [], total: 0 });
const failedScreen = { ...response(null, 'error'), recovery: { retryable: true } };
const emptyTitle = '항목이 없습니다.';
const deniedTitle = '이 Scope에 접근 권한이 없습니다';
const retry = () => within(screen.getByTestId('log-models')).getByRole('button', { name: '다시 시도' });
const tree = () => within(screen.getByRole('group', { name: treeLabel }));
const search = () => tree().getByRole('searchbox', { name: '항목 검색…' });
const names = (label: string) => tree().queryByRole('link', { name: label });

type Read = {
  query: MenuQuery<Record<string, unknown>>;
  signal: AbortSignal | undefined;
  answer: (result: ApiResponse<unknown>) => void;
  reject: (error: Error) => void;
};

function FilterRead() {
  const { pageParam } = usePlatform();
  const stage = pageParam('stage');
  const { refetch } = useMenuQuery(screenLocalEndpoint, { stage });
  useEffect(() => {
    if (stage !== null) refetch();
  }, [stage, refetch]);
  return null;
}

function mount({ path = modelPath, mode = 'tree', filterRead = false }: {
  path?: string;
  mode?: 'tree' | 'drill';
  filterRead?: boolean;
} = {}) {
  window.history.replaceState(null, '', path);
  const scopes = ['fixture-a', 'fixture-b'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 }));
  let session = testSession(['platform:view', projectManage], { scopes });
  let rootPage = page(rootNode(oldName));
  const listeners = new Set<() => void>();
  const reads: Read[] = [];
  const writes: string[] = [];
  let platform!: ReturnType<typeof usePlatform>;
  let observeCommit: (() => void) | undefined;
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    menuQuery: (query, signal) => new Promise((resolve, reject) => {
      // Deliberately ignore abort. The caller must discard an answer from a superseded request.
      reads.push({ query: { ...query, params: query.params as Record<string, unknown> }, signal, answer: resolve, reject });
    }),
    menuAction: async action => {
      writes.push(action.action);
      return { outcome: 'ok', data: {}, version: '1', replayed: false, fieldErrors: [], correlationId: 'fixture' };
    },
  });
  function Controls() {
    platform = usePlatform();
    const write = useMenuAction(relatedWrite);
    const other = useMenuAction(unrelatedWrite);
    return <>
      <button onClick={() => { void write.run({}); }}>Fixture related write</button>
      <button onClick={() => { void other.run({}); }}>Fixture unrelated write</button>
    </>;
  }
  render(<I18nProvider><PlatformProvider registry={mode === 'tree' ? registry : makeRegistry(mode)} adapter={adapter}>
    <Profiler id="fixture-shell" onRender={() => observeCommit?.()}>
      <AppShell><Controls /><RouteOutlet />{filterRead && <FilterRead />}</AppShell>
    </Profiler>
  </PlatformProvider></I18nProvider>);
  const hierarchyReads = () => reads.filter(read => read.query.endpoint === hierarchy.id);
  const screenReads = (endpoint: string) => reads.filter(read => read.query.endpoint === endpoint);
  return {
    hierarchyReads, screenReads, writes,
    committedOldNames: (deliverEvent: () => void) => {
      const observations: boolean[] = [];
      observeCommit = () => { observations.push(screen.queryByRole('link', { name: oldName }) !== null); };
      try { deliverEvent(); } finally { observeCommit = undefined; }
      return observations;
    },
    observeCommits: async (observe: () => void, deliver: () => Promise<void>) => {
      observeCommit = observe;
      try { await deliver(); } finally { observeCommit = undefined; }
    },
    setServerPage: (next: HierarchyPage) => { rootPage = next; },
    answerRoot: (read: Read) => reply(read, response(rootPage)),
    setPage: (patch: Record<string, string>) => act(() => platform.setPage(patch)),
    navigate: (menuId: string) => act(() => platform.navigate(platform.linkTo(menuId))),
    setScope: (scopeId: string) => act(() => platform.setGlobal({ scopeId })),
    setAccess: ({ allowed, userId = 'u1' }: { allowed: boolean; userId?: string }) => act(() => {
      session = testSession(allowed ? ['platform:view', projectManage] : [], { user: { id: userId }, scopes });
      for (const listener of listeners) listener();
    }),
  };
}
type Host = ReturnType<typeof mount>;

async function reply(read: Read, answer: ApiResponse<unknown>) {
  await act(async () => { read.answer(answer); });
  await settleQueries();
}
async function readAt(reads: () => Read[], index: number) {
  return waitFor(() => {
    const read = reads()[index];
    expect(read, `transport request ${index + 1}`).toBeDefined();
    return read!;
  });
}
async function start(host: Host, screenAnswer = emptyScreen) {
  await reply(await readAt(() => host.screenReads(modelRead), 0), screenAnswer);
  const initial = await readAt(host.hierarchyReads, 0);
  expect(initial.query.params).toMatchObject({ op: 'children', parentId: null });
  return initial;
}
async function ready(host: Host, screenAnswer = emptyScreen) {
  await host.answerRoot(await start(host, screenAnswer));
  expect(await tree().findByRole('link', { name: oldName })).toBeVisible();
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function markVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(state === 'hidden');
}
function visibility(state: DocumentVisibilityState) {
  markVisibility(state);
  fireEvent(document, new Event('visibilitychange'));
}
function focus() {
  fireEvent(window, new Event('focus'));
}
function connection(event: 'online' | 'offline') {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(event === 'online');
  fireEvent(window, new Event(event));
}
function tabReturn() {
  visibility('hidden');
  visibility('visible');
}
function reconnect() {
  connection('offline');
  connection('online');
}
async function replacedRoot(host: Host, index: number) {
  await settleQueries();
  const reads = host.hierarchyReads();
  expect(reads).toHaveLength(index + 1);
  const replacement = reads[index]!;
  expect(replacement.query.params).toMatchObject({ op: 'children', parentId: null });
  expect(replacement.query.params.cursor).toBeUndefined();
  return replacement;
}

let restoreGeometry: () => void;
let now: number;
const advance = (ms: number) => { now += ms; };
function eligibleTabReturn() {
  advance(30_000);
  tabReturn();
}
beforeEach(() => {
  now = 100_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
  restoreGeometry = stubHierarchyGeometry();
  markVisibility('visible');
});
afterEach(() => {
  connection('online');
  cleanup();
  restoreGeometry();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('model sidebar hierarchy refresh', () => {
  it('hierarchy refresh: ready × tab return', async () => {
    const host = mount();
    await ready(host);
    host.setServerPage(page(rootNode(newName)));
    eligibleTabReturn();
    expect(names(oldName)).toBeVisible();
    await host.answerRoot(await replacedRoot(host, 1));
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
    expect(names(oldName)).toBeNull();
  });

  it('tab return before 30 seconds keeps the list without requesting', async () => {
    const host = mount();
    await ready(host);
    advance(29_999);
    tabReturn();
    await settleQueries();
    expect.soft(host.hierarchyReads()).toHaveLength(1);
    expect(names(oldName)).toBeVisible();
  });

  it('tab return at 30 seconds keeps the list and requests once', async () => {
    const host = mount();
    await ready(host);
    eligibleTabReturn();
    await replacedRoot(host, 1);
    expect(names(oldName)).toBeVisible();
  });

  it('tab return after 30 seconds starts a fresh 30-second window on completion', async () => {
    const host = mount();
    await ready(host);
    advance(30_001);
    tabReturn();
    const replacement = await replacedRoot(host, 1);
    advance(20_000);
    await host.answerRoot(replacement);
    advance(29_999);
    tabReturn();
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(2);
    advance(1);
    tabReturn();
    await replacedRoot(host, 2);
  });

  it('a refresh completed while hidden starts a fresh 30-second window', async () => {
    const host = mount();
    await ready(host);
    visibility('hidden');
    await deliver(host, 'related write');
    const replacement = await replacedRoot(host, 1);
    advance(40_000);
    await host.answerRoot(replacement);
    advance(29_999);
    visibility('visible');
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(2);
    advance(1);
    tabReturn();
    await replacedRoot(host, 2);
  });

  it.each([
    ['reconnect', 'reconnect'],
    ['write', 'related write'],
    ['manual retry', 'manual screen refresh'],
    ['screen refusal', 'owned screen refusal'],
  ] as const)('%s bypasses tab return age', async (_name, event) => {
    const host = mount();
    await ready(host, failedScreen);
    await deliver(host, event);
    await replacedRoot(host, 1);
    if (event === 'owned screen refusal') expect(names(oldName)).toBeNull();
    else expect(names(oldName)).toBeVisible();
  });

  it('warm paths retain rows during tab return and reconnect', async () => {
    const host = mount();
    await ready(host);
    fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
    await reply(await matching(host, 0, branchKey), response(page(processNode(branchName))));
    const from = host.hierarchyReads().length;
    eligibleTabReturn();
    const active = await matching(host, from, rootKey);
    expect(names(oldName)).toBeVisible();
    expect(names(branchName)).toBeVisible();
    reconnect();
    await matching(host, from + 1, rootKey);
    expect(active.signal?.aborted).toBe(true);
    expect(names(oldName)).toBeVisible();
    expect(names(branchName)).toBeVisible();
  });

  it('a removed name disappears only when the replacement answers', async () => {
    const host = mount();
    host.setServerPage(page(rootNode(oldName), otherNode));
    await ready(host);
    eligibleTabReturn();
    const replacement = await replacedRoot(host, 1);
    expect(names(departedName)).toBeVisible();
    await reply(replacement, response(page(rootNode(oldName))));
    expect(names(departedName)).toBeNull();
  });

  it.each(['related write', 'manual screen refresh'] as const)('hierarchy refresh: ready × %s', async event => {
    const host = mount();
    await ready(host, failedScreen);
    host.setServerPage(page(rootNode(newName)));
    if (event === 'manual screen refresh') {
      fireEvent.click(retry());
      await readAt(() => host.screenReads(modelRead), 1);
    } else {
      await act(async () => click('Fixture related write'));
      expect(host.writes).toEqual([relatedWrite.id]);
    }

    expect(names(oldName)).toBeVisible();
    const replacement = await replacedRoot(host, 1);
    expect(names(oldName)).toBeVisible();
    expect(names(newName)).toBeNull();
    await host.answerRoot(replacement);
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
    expect(names(oldName)).toBeNull();
  });

  it('normal screen queries send zero requests on tab return or reconnect', async () => {
    const host = mount();
    await ready(host);
    eligibleTabReturn();
    await replacedRoot(host, 1);
    expect(host.screenReads(modelRead)).toHaveLength(1);
    reconnect();
    await settleQueries();
    expect(host.screenReads(modelRead)).toHaveLength(1);
  });

  it('a different menu refusal never refreshes this hierarchy', async () => {
    const host = mount();
    await ready(host);
    host.navigate('log-validation-requests');
    await reply(await readAt(() => host.screenReads(otherRead), 0), response(null, 'forbidden'));
    expect(within(screen.getByTestId('log-validation-requests')).getByText(deniedTitle)).toBeVisible();
    expect(names(oldName)).toBeVisible();
    expect(host.hierarchyReads()).toHaveLength(1);
  });
});

const refusedScreenReads = [
  { code: 'forbidden', result: response(null, 'forbidden'), title: deniedTitle },
  { code: 'not_found', result: { ...response(null, 'error'), message: 'http_404' }, title: '데이터를 불러오지 못했습니다' },
];

describe.each(refusedScreenReads)('accepted screen refusal ($code)', ({ result, title }) => {
  it.each(['ready', 'retaining'] as const)('the first commit with an owning screen refusal has no prior hierarchy names (%s)', async state => {
    const host = mount();
    await ready(host);
    if (state === 'retaining') {
      eligibleTabReturn();
      await replacedRoot(host, 1);
    }
    host.setPage({ stage: 'alpha' });
    const screenRead = await readAt(() => host.screenReads(modelRead), 1);
    expect(names(oldName)).toBeVisible();
    const refusalCommits: boolean[] = [];
    await host.observeCommits(() => {
      const menu = screen.queryByTestId('log-models');
      if (menu && within(menu).queryByText(title)) {
        refusalCommits.push(sidebarGroup()?.textContent?.includes(oldName) ?? false);
      }
    }, () => reply(screenRead, result));
    expect(within(screen.getByTestId('log-models')).getByText(title)).toBeVisible();
    expect(refusalCommits[0], 'prior name in the first commit with the actual notice').toBe(false);
  });

  it('a refused hierarchy re-read stops without a feedback loop', async () => {
    const host = mount();
    await ready(host);
    host.setPage({ stage: 'alpha' });
    const screenRead = await readAt(() => host.screenReads(modelRead), 1);
    await reply(screenRead, result);
    expect(within(screen.getByTestId('log-models')).getByText(title)).toBeVisible();

    expect.soft(!!names(oldName), 'old names after the accepted screen refusal').toBe(false);
    await reply(await replacedRoot(host, 1), response(null, 'forbidden'));
    expect(await tree().findByText(deniedTitle)).toBeVisible();
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(2);
    expect(host.screenReads(modelRead)).toHaveLength(2);
  });
});

it('the next accepted refusal gates its first notice after an intervening success', async () => {
  const host = mount();
  await ready(host);
  host.setPage({ stage: 'alpha' });
  await reply(await readAt(() => host.screenReads(modelRead), 1), response(null, 'forbidden'));
  expect(within(screen.getByTestId('log-models')).getByText(deniedTitle)).toBeVisible();
  await reply(await replacedRoot(host, 1), response(page(rootNode(newName))));
  expect(names(newName)).toBeVisible();

  host.setPage({ stage: 'beta' });
  await reply(await readAt(() => host.screenReads(modelRead), 2), emptyScreen);
  expect(within(screen.getByTestId('log-models')).queryByText(deniedTitle)).toBeNull();
  host.setPage({ stage: 'completed' });
  const stale = await readAt(() => host.screenReads(modelRead), 3);
  host.setPage({ stage: 'cancelled' });
  const current = await readAt(() => host.screenReads(modelRead), 4);
  await reply(stale, response(null, 'forbidden'));
  expect(host.hierarchyReads()).toHaveLength(2);
  expect(names(newName)).toBeVisible();

  const refusalCommits: boolean[] = [];
  await host.observeCommits(() => {
    const menu = screen.queryByTestId('log-models');
    if (menu && within(menu).queryByText(deniedTitle)) {
      refusalCommits.push(sidebarGroup()?.textContent?.includes(newName) ?? false);
    }
  }, () => reply(current, response(null, 'forbidden')));
  expect(within(screen.getByTestId('log-models')).getByText(deniedTitle)).toBeVisible();
  expect(refusalCommits[0]).toBe(false);
  await replacedRoot(host, 2);
  expect(host.hierarchyReads()).toHaveLength(3);
});

it('Start Board Retry re-reads its preview without refreshing the hierarchy', async () => {
  const host = mount();
  await ready(host);
  host.navigate('log-start-board');
  const previews = () => host.screenReads(modelRead);
  await reply(await readAt(previews, 1), failedScreen);
  fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
  await reply(await readAt(previews, 2), emptyScreen);
  expect(previews()).toHaveLength(3);
  expect(host.hierarchyReads()).toHaveLength(1);
  expect(names(oldName)).toBeVisible();
});

const unrelatedEvents = ['unrelated endpoint write', 'filter', 'sort', 'search', 'page change'] as const;
type UnrelatedEvent = typeof unrelatedEvents[number];
const unrelatedPatch = {
  filter: { stage: 'beta' },
  sort: { sort: 'updatedAt' },
  search: { q: 'fixture search' },
  'page change': { page: '2' },
} satisfies Record<Exclude<UnrelatedEvent, 'unrelated endpoint write'>, Record<string, string>>;

async function unrelated(host: Host, event: UnrelatedEvent) {
  if (event === 'unrelated endpoint write') {
    await act(async () => click('Fixture unrelated write'));
    expect(host.writes.at(-1)).toBe(unrelatedWrite.id);
  } else {
    const index = host.screenReads(modelRead).length;
    host.setPage(unrelatedPatch[event]);
    await reply(await readAt(() => host.screenReads(modelRead), index), emptyScreen);
  }
  await settleQueries();
}

async function refuse(host: Host) {
  const index = host.screenReads(modelRead).length;
  host.setPage({ q: `fixture refusal ${index}` });
  await reply(await readAt(() => host.screenReads(modelRead), index), response(null, 'forbidden'));
  expect(within(screen.getByTestId('log-models')).getByText(deniedTitle)).toBeVisible();
}

const replacingEvents = ['related write', 'manual screen refresh', 'tab return', 'reconnect', 'owned screen refusal'] as const;
type ReplacingEvent = typeof replacingEvents[number];

async function deliver(host: Host, event: ReplacingEvent) {
  switch (event) {
    case 'related write':
      await act(async () => click('Fixture related write'));
      expect(host.writes.at(-1)).toBe(relatedWrite.id);
      break;
    case 'manual screen refresh': {
      const index = host.screenReads(modelRead).length;
      fireEvent.click(retry());
      await reply(await readAt(() => host.screenReads(modelRead), index), failedScreen);
      break;
    }
    case 'tab return':
      eligibleTabReturn();
      break;
    case 'reconnect':
      reconnect();
      break;
    case 'owned screen refusal':
      await refuse(host);
      break;
  }
}

const sidebar = {
  close: () => click('사이드바 접기'),
  open: () => fireEvent.click(within(screen.getByRole('navigation', { name: '시스템 레일' })).getByRole('button', { name: '모델' })),
};
const sidebarGroup = () => screen.queryByRole('group', { name: treeLabel });

describe('hierarchy refresh: hidden or denied', () => {
  it('hierarchy refresh: hidden or denied × admission', async () => {
    const host = mount();
    await ready(host);
    sidebar.close();
    host.setAccess({ allowed: false });
    expect(sidebarGroup()).toBeNull();
    host.setAccess({ allowed: true });
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(1);
    sidebar.open();
    await host.answerRoot(await replacedRoot(host, 1));
    expect(await tree().findByRole('link', { name: oldName })).toBeVisible();
  });

  it.each(replacingEvents)('hierarchy refresh: hidden or denied × %s', async event => {
    const host = mount();
    await ready(host, failedScreen);
    sidebar.close();
    host.setServerPage(page(rootNode(newName)));
    await deliver(host, event);
    expect(sidebarGroup()).toBeNull();
    expect(host.hierarchyReads()).toHaveLength(1);
    sidebar.open();
    await host.answerRoot(await replacedRoot(host, 1));
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
  });

  it('hierarchy refresh: hidden or denied × presentation change', async () => {
    const host = mount();
    await ready(host);
    sidebar.close();
    host.setAccess({ allowed: false });
    expect(sidebarGroup()).toBeNull();
    // The denied shell may remove the rail entirely. Show it first, then revoke with open presentation.
    host.setAccess({ allowed: true });
    sidebar.open();
    const reading = await replacedRoot(host, 1);
    host.setAccess({ allowed: false });
    expect(sidebarGroup()).toBeNull();
    expect(reading.signal?.aborted).toBe(true);
    expect(host.hierarchyReads()).toHaveLength(2);
  });

  it('hierarchy refresh: hidden or denied × access identity change', async () => {
    const host = mount();
    await ready(host);
    host.setAccess({ allowed: false });
    expect(sidebarGroup()).toBeNull();
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(1);
    host.setServerPage(page(rootNode(newName)));
    host.setAccess({ allowed: true });
    await host.answerRoot(await replacedRoot(host, 1));
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
  });
});

it('a denied hierarchy reply is terminal after sidebar re-entry', async () => {
  const host = mount();
  await ready(host);
  sidebar.close();
  sidebar.open();
  const issued = await replacedRoot(host, 1);
  await reply(issued, response(null, 'forbidden'));
  expect(await tree().findByText(deniedTitle)).toBeVisible();
  expect(names(oldName)).toBeNull();
  expect(tree().queryByRole('button', { name: '다시 시도' })).toBeNull();
  await settleQueries();
  expect(host.hierarchyReads()).toHaveLength(2);
});

const pendingStates = ['initial read pending', 'retaining refresh pending', 'withholding refresh pending'] as const;
type PendingState = typeof pendingStates[number];

async function pending(host: Host, state: PendingState) {
  const initial = await start(host, failedScreen);
  if (state === 'initial read pending') return initial;
  await host.answerRoot(initial);
  expect(await tree().findByRole('link', { name: oldName })).toBeVisible();
  await deliver(host, state === 'retaining refresh pending' ? 'related write' : 'owned screen refusal');
  if (state === 'withholding refresh pending') {
    const index = host.screenReads(modelRead).length;
    host.setPage({ q: 'fixture retryable screen' });
    await reply(await readAt(() => host.screenReads(modelRead), index), failedScreen);
  }
  return replacedRoot(host, 1);
}

describe.each(pendingStates)('pending hierarchy (%s)', state => {
  it(`hierarchy refresh: ${state} × admission`, async () => {
    const host = mount();
    const active = await pending(host, state);
    const count = host.hierarchyReads().length;
    host.navigate('log-models');
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(count);
    expect(active.signal?.aborted).toBe(false);
    expect(!!names(oldName)).toBe(state === 'retaining refresh pending');
  });

  it.each(replacingEvents)(`hierarchy refresh: ${state} × %s`, async event => {
    const host = mount();
    const active = await pending(host, state);
    const count = host.hierarchyReads().length;
    await deliver(host, event);

    const keepsPrevious = state === 'retaining refresh pending' && event !== 'owned screen refusal';
    expect.soft(!!names(oldName)).toBe(keepsPrevious);
    host.setServerPage(page(rootNode(newName)));
    if (event === 'tab return' || (state === 'withholding refresh pending' && event === 'owned screen refusal')) {
      expect(host.hierarchyReads()).toHaveLength(count);
      expect(active.signal?.aborted).toBe(false);
      await host.answerRoot(active);
    } else {
      const replacement = await replacedRoot(host, count);
      expect(active.signal?.aborted).toBe(true);
      await reply(active, response(page(rootNode(lateName))));
      expect(names(lateName)).toBeNull();
      expect(replacement.signal?.aborted).toBe(false);
      await host.answerRoot(replacement);
    }
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
    expect(names(oldName)).toBeNull();
  });

  it(`hierarchy refresh: ${state} × tab return (younger than 30 seconds)`, async () => {
    const host = mount();
    const active = await pending(host, state);
    const count = host.hierarchyReads().length;
    tabReturn();
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(count);
    expect(active.signal?.aborted).toBe(false);
    expect(!!names(oldName)).toBe(state === 'retaining refresh pending');
  });

  it(`hierarchy refresh: ${state} × presentation change`, async () => {
    const host = mount();
    const active = await pending(host, state);
    const count = host.hierarchyReads().length;
    sidebar.close();
    expect(sidebarGroup()).toBeNull();
    expect(active.signal?.aborted).toBe(true);
    tabReturn();
    expect(host.hierarchyReads()).toHaveLength(count);
    sidebar.open();
    host.setServerPage(page(rootNode(newName)));
    const replacement = await replacedRoot(host, count);
    await reply(active, response(page(rootNode(lateName))));
    expect(names(lateName)).toBeNull();
    expect(replacement.signal?.aborted).toBe(false);
    await host.answerRoot(replacement);
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
  });

  it(`hierarchy refresh: ${state} × access identity change`, async () => {
    const host = mount();
    const active = await pending(host, state);
    const count = host.hierarchyReads().length;
    host.setAccess({ allowed: false });
    expect(sidebarGroup()).toBeNull();
    expect(active.signal?.aborted).toBe(true);
    await reply(active, response(page(rootNode(lateName))));
    expect(host.hierarchyReads()).toHaveLength(count);
    host.setAccess({ allowed: true });
    host.setServerPage(page(rootNode(newName)));
    await host.answerRoot(await replacedRoot(host, count));
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
    expect(names(lateName)).toBeNull();
  });
});

const hierarchyFailure = { ...response(null, 'error'), recovery: { retryable: true } };
const terminalOutcomes = [
  { name: 'empty', result: response(null, 'empty'), title: emptyTitle },
  { name: 'failure', result: hierarchyFailure, title: '데이터를 불러오지 못했습니다' },
];
const terminalEvents = ['admission', ...replacingEvents, 'presentation change', 'access identity change'] as const;
describe.each(terminalOutcomes)('terminal hierarchy ($name)', ({ result, title }) => {
  it('hierarchy refresh: terminal empty or failure × tab return (younger than 30 seconds)', async () => {
    const host = mount();
    await reply(await start(host), result);
    expect(await tree().findByText(title)).toBeVisible();
    advance(29_999);
    tabReturn();
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(1);
    expect(tree().getByText(title)).toBeVisible();
  });

  it.each(terminalEvents)('hierarchy refresh: terminal empty or failure × %s', async event => {
    const host = mount();
    await reply(await start(host, failedScreen), result);
    expect(await tree().findByText(title)).toBeVisible();
    if (event === 'admission') {
      host.navigate('log-models');
      expect(tree().getByText(title)).toBeVisible();
      expect(host.hierarchyReads()).toHaveLength(1);
      return;
    }
    if (event === 'presentation change') {
      sidebar.close();
      expect(sidebarGroup()).toBeNull();
      expect(host.hierarchyReads()).toHaveLength(1);
      sidebar.open();
    } else if (event === 'access identity change') {
      host.setAccess({ allowed: false });
      expect(sidebarGroup()).toBeNull();
      expect(host.hierarchyReads()).toHaveLength(1);
      host.setAccess({ allowed: true });
    } else {
      await deliver(host, event);
      if (event !== 'manual screen refresh' && event !== 'related write') expect(tree().queryByText(title)).toBeNull();
    }
    host.setServerPage(page(rootNode(newName)));
    await host.answerRoot(await replacedRoot(host, 1));
    expect(await tree().findByRole('link', { name: newName })).toBeVisible();
    expect(tree().queryByText(title)).toBeNull();
  });
});

for (const state of ['hidden or denied', ...pendingStates, 'ready', 'terminal empty or failure'] as const) {
  it.each(unrelatedEvents)(`hierarchy refresh: ${state} × unrelated activity (%s)`, async event => {
    const host = mount();
    const terminal = state === 'terminal empty or failure';
    const hidden = state === 'hidden or denied';
    const keepsPrevious = state === 'ready' || state === 'retaining refresh pending';
    let active: Read | undefined;
    if (terminal) {
      await reply(await start(host), response(null, 'empty'));
      expect(await tree().findByText(emptyTitle)).toBeVisible();
    } else if (state === 'ready' || hidden) {
      await ready(host);
      if (hidden) sidebar.close();
    } else {
      active = await pending(host, state);
    }
    const count = host.hierarchyReads().length;
    await unrelated(host, event);
    expect(host.hierarchyReads()).toHaveLength(count);
    if (active) expect(active.signal?.aborted).toBe(false);
    if (hidden) expect(sidebarGroup()).toBeNull();
    else if (terminal) expect(tree().getByText(emptyTitle)).toBeVisible();
    else expect(!!names(oldName)).toBe(keepsPrevious);
  });
}

it.each(['admission', 'presentation change', 'access identity change'] as const)('hierarchy refresh: ready × %s', async event => {
  const host = mount();
  await ready(host);
  if (event === 'admission') {
    host.navigate('log-models');
    expect(names(oldName)).toBeVisible();
    expect(host.hierarchyReads()).toHaveLength(1);
    return;
  }
  if (event === 'presentation change') {
    sidebar.close();
    expect(sidebarGroup()).toBeNull();
    expect(host.hierarchyReads()).toHaveLength(1);
    sidebar.open();
  } else {
    host.setAccess({ allowed: false });
    expect(sidebarGroup()).toBeNull();
    expect(host.hierarchyReads()).toHaveLength(1);
    host.setAccess({ allowed: true });
  }
  host.setServerPage(page(rootNode(newName)));
  await host.answerRoot(await replacedRoot(host, 1));
  expect(await tree().findByRole('link', { name: newName })).toBeVisible();
});

it.each(['reconnect', 'owned screen refusal'] as const)('hierarchy refresh: ready × %s', async event => {
  const host = mount();
  await ready(host);
  await deliver(host, event);
  if (event === 'reconnect') expect(names(oldName)).toBeVisible();
  else expect(names(oldName)).toBeNull();
  host.setServerPage(page(rootNode(newName)));
  await host.answerRoot(await replacedRoot(host, 1));
  expect(await tree().findByRole('link', { name: newName })).toBeVisible();
});

describe.each(['visibility first', 'focus first'] as const)('return event order (%s)', order => {
  it('focus and visibility together publish one eligible return', async () => {
    const host = mount();
    await ready(host);
    visibility('hidden');
    advance(30_000);
    if (order === 'focus first') {
      markVisibility('visible');
      focus();
      visibility('visible');
    } else {
      visibility('visible');
      focus();
    }
    await host.answerRoot(await replacedRoot(host, 1));
    await settleQueries();
    expect(host.hierarchyReads()).toHaveLength(2);
  });
});

it('ordinary focus while already visible does not refresh', async () => {
  const host = mount();
  await ready(host);
  focus();
  await settleQueries();
  expect(host.hierarchyReads()).toHaveLength(1);
  expect(names(oldName)).toBeVisible();
});

it('online return resumes an offline activation without a duplicate', async () => {
  const host = mount();
  await ready(host);
  sidebar.close();
  connection('offline');
  sidebar.open();
  await settleQueries();
  expect(host.hierarchyReads(), 'an offline activation has no sent request').toHaveLength(1);
  connection('online');
  host.setServerPage(page(rootNode(newName)));
  await host.answerRoot(await replacedRoot(host, 1));
  expect(await tree().findByRole('link', { name: newName })).toBeVisible();
  expect(host.hierarchyReads()).toHaveLength(2);
});

it('a superseded read refusal is ignored', async () => {
  const host = mount();
  await ready(host);
  host.setPage({ stage: 'alpha' });
  const obsolete = await readAt(() => host.screenReads(modelRead), 1);
  host.setPage({ stage: 'beta' });
  const active = await readAt(() => host.screenReads(modelRead), 2);
  expect(obsolete.signal?.aborted).toBe(true);
  await reply(obsolete, response(null, 'forbidden'));
  expect(names(oldName)).toBeVisible();
  expect(host.hierarchyReads()).toHaveLength(1);
  await reply(active, emptyScreen);
  expect(host.hierarchyReads()).toHaveLength(1);
});

it('a filter-identity screen-local retry does not refresh the hierarchy', async () => {
  const host = mount({ filterRead: true });
  await ready(host);
  const filterReads = () => host.screenReads(screenLocalEndpoint.id);
  await reply(await readAt(filterReads, 0), emptyScreen);
  host.setPage({ stage: 'beta' });
  const next = await readAt(filterReads, 1);
  expect(next.query.params).toEqual({ stage: 'beta' });
  await reply(next, emptyScreen);
  await reply(await readAt(() => host.screenReads(modelRead), 1), emptyScreen);
  expect(filterReads()).toHaveLength(2);
  expect(host.hierarchyReads()).toHaveLength(1);
  expect(names(oldName)).toBeVisible();
});

it('a second owned screen refusal coalesces with an active refusal recheck', async () => {
  const host = mount();
  await ready(host);
  await refuse(host);
  const initialRecheck = await replacedRoot(host, 1);
  await deliver(host, 'related write');
  const active = await replacedRoot(host, 2);
  expect(initialRecheck.signal?.aborted).toBe(true);
  expect(names(oldName)).toBeNull();
  expect(active.signal?.aborted).toBe(false);
  await refuse(host);
  expect(names(oldName)).toBeNull();
  expect(host.hierarchyReads()).toHaveLength(3);
  expect(active.signal?.aborted).toBe(false);
  host.setServerPage(page(rootNode(newName)));
  await host.answerRoot(active);
  expect(await tree().findByRole('link', { name: newName })).toBeVisible();
});

it('collapsed hierarchy does not subscribe or request', async () => {
  const host = mount();
  await ready(host);
  sidebar.close();
  tabReturn();
  reconnect();
  await act(async () => click('Fixture related write'));
  await settleQueries();
  expect(sidebarGroup()).toBeNull();
  expect(host.hierarchyReads()).toHaveLength(1);
});

const readTypes = ['root page', 'expanded branch', 'drill branch', 'search page', 'deep-link ancestors', 'pagination chain'] as const;
const rootKey = { op: 'children', parentId: null };
const branchKey = { op: 'children', parentId: rootId };
const ancestorKey = { op: 'ancestors', nodeId: childId };
const searchKey = { op: 'search', query: 'process' };
const deepLink = `${modelPath}&vendorId=${vendor}&processId=${child}`;

function matching(host: Host, from: number, key: object) {
  return waitFor(() => {
    const matches = host.hierarchyReads().slice(from).filter(({ query }) =>
      Object.entries(key).every(([field, value]) => query.params[field] === value));
    expect(matches, `transport key ${JSON.stringify(key)}`).toHaveLength(1);
    return matches[0]!;
  });
}

async function resolveDeepLink(host: Host, from: number, label: string, nodes: HierarchyNode[]) {
  await reply(await matching(host, from, ancestorKey), response([rootNode(label)]));
  await reply(await matching(host, from, rootKey), response(page(rootNode(label))));
  await reply(await matching(host, from, branchKey), response(page(...nodes)));
}

it.each(readTypes)('refreshes the %s from its first request', async type => {
  const host = mount({ path: type === 'deep-link ancestors' ? deepLink : modelPath, mode: type === 'drill branch' ? 'drill' : 'tree' });
  let key: object = rootKey;
  let shown = oldName;
  let next = newName;
  switch (type) {
    case 'deep-link ancestors':
      await reply(await readAt(() => host.screenReads(modelRead), 0), emptyScreen);
      await resolveDeepLink(host, 0, oldName, [processNode(branchName)]);
      shown = branchName;
      next = newBranchName;
      key = ancestorKey;
      break;
    case 'search page':
      await ready(host);
      fireEvent.change(search(), { target: { value: 'process' } });
      await reply(await matching(host, 0, searchKey), response(page(processNode(branchName))));
      await reply(await matching(host, 0, ancestorKey), response([rootNode(oldName)]));
      shown = branchName;
      next = newBranchName;
      key = searchKey;
      break;
    case 'expanded branch':
    case 'drill branch':
      await ready(host);
      fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
      await reply(await matching(host, 0, branchKey), response(page(processNode(branchName))));
      shown = branchName;
      next = newBranchName;
      key = branchKey;
      break;
    case 'pagination chain':
      await reply(await start(host), response({ ...page(rootNode(oldName)), nextCursor: 'fixture-before-page-2' }));
      fireEvent.click(await tree().findByRole('button', { name: '더 불러오기' }));
      await reply(await matching(host, 0, { ...rootKey, cursor: 'fixture-before-page-2' }), response(page(otherNode)));
      shown = departedName;
      break;
    case 'root page':
      await ready(host);
      break;
  }
  expect(await tree().findByRole('link', { name: shown })).toBeVisible();
  const from = host.hierarchyReads().length;
  eligibleTabReturn();
  expect(names(shown)).toBeVisible();

  if (type === 'deep-link ancestors') {
    await resolveDeepLink(host, from, newName, [processNode(next)]);
  } else {
    if (type === 'expanded branch') {
      await reply(await matching(host, from, rootKey), response(page(rootNode(newName))));
    }
    const reading = await matching(host, from, key);
    expect(reading.query.params.cursor).toBeUndefined();
    if (type === 'search page' || type === 'expanded branch' || type === 'drill branch') {
      await reply(reading, response(page(processNode(next))));
      if (type === 'search page') await reply(await matching(host, from, ancestorKey), response([rootNode(newName)]));
    } else if (type === 'pagination chain') {
      const nextCursor = 'fixture-after-page-2';
      await reply(reading, response({ ...page(rootNode(next)), nextCursor }));
      expect(names(departedName)).toBeNull();
      fireEvent.click(await tree().findByRole('button', { name: '더 불러오기' }));
      const nextPage = await matching(host, from, { ...rootKey, cursor: nextCursor });
      const appended = { ...otherNode, label: 'Fixture new second page' };
      await reply(nextPage, response(page(appended)));
      expect(await tree().findByRole('link', { name: appended.label })).toBeVisible();
    } else {
      await reply(reading, response(page(rootNode(next))));
    }
  }

  expect(await tree().findByRole('link', { name: next })).toBeVisible();
  expect(names(shown)).toBeNull();
  if (type === 'pagination chain') {
    expect(names(oldName)).toBeNull();
    expect(host.hierarchyReads().slice(from)).toHaveLength(2);
  }
});

it('preserves search and surviving expansions', async () => {
  const host = mount();
  host.setServerPage(page(rootNode(oldName), { ...otherNode, hasChildren: true }));
  await ready(host);
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  await reply(await matching(host, 0, branchKey), response(page(processNode(branchName))));
  fireEvent.click(tree().getByRole('button', { name: `${departedName} 펼치기` }));
  await reply(await matching(host, 0, { op: 'children', parentId: otherNode.id }), response(page()));
  fireEvent.change(search(), { target: { value: 'process' } });
  await reply(await matching(host, 0, searchKey), response(page(processNode(branchName))));
  await reply(await matching(host, 0, ancestorKey), response([rootNode(oldName)]));
  expect(await tree().findByRole('link', { name: branchName })).toBeVisible();
  const from = host.hierarchyReads().length;
  eligibleTabReturn();
  expect(search()).toHaveValue('process');
  expect(names(branchName)).toBeVisible();
  await reply(await matching(host, from, searchKey), response(page(processNode(newBranchName))));
  await reply(await matching(host, from, ancestorKey), response([rootNode(newName)]));
  expect(await tree().findByRole('link', { name: newBranchName })).toBeVisible();

  fireEvent.change(search(), { target: { value: '' } });
  await reply(await matching(host, from, rootKey), response(page(rootNode(newName))));
  await reply(await matching(host, from, branchKey), response(page(processNode(newBranchName))));
  expect(await tree().findByRole('treeitem', { name: newName })).toHaveAttribute('aria-expanded', 'true');
  expect(names(departedName)).toBeNull();
  expect(host.hierarchyReads().slice(from).some(({ query }) => query.params.parentId === otherNode.id)).toBe(false);
});

it('a removed current row clears its selection', async () => {
  const host = mount({ path: deepLink });
  await reply(await readAt(() => host.screenReads(modelRead), 0), emptyScreen);
  await resolveDeepLink(host, 0, oldName, [processNode(branchName)]);
  expect(await tree().findByRole('treeitem', { name: branchName })).toHaveAttribute('aria-current', 'location');
  const from = host.hierarchyReads().length;

  eligibleTabReturn();
  expect(names(branchName)).toBeVisible();
  await resolveDeepLink(host, from, newName, []);
  expect(names(branchName)).toBeNull();
  expect(tree().queryAllByRole('treeitem', { current: 'location' })).toHaveLength(0);
});

const hierarchyFaults = [
  { event: 'own hierarchy refusal', label: 'forbidden', result: response(null, 'forbidden') },
  { event: 'own hierarchy refusal', label: 'not-found', result: { ...response(null, 'error'), message: 'http_404' } },
  { event: 'own network failure', label: 'network', result: null },
] as const;

async function failHierarchy(read: Read, result: ApiResponse<unknown> | null) {
  if (result) await reply(read, result);
  else {
    await act(async () => read.reject(new TypeError('Fixture network failure')));
    await settleQueries();
  }
}

describe.each(['hidden or denied', ...pendingStates, 'ready', 'terminal empty or failure'] as const)('hierarchy outcome (%s)', state => {
  it.each(hierarchyFaults)(`hierarchy refresh: ${state} × $event ($label)`, async ({ event, label, result }) => {
    const host = mount();
    let active: Read;
    if (state === 'hidden or denied') {
      active = await start(host);
      sidebar.close();
    } else if (state === 'ready') {
      await ready(host);
      await deliver(host, 'related write');
      active = await replacedRoot(host, 1);
    } else if (state === 'terminal empty or failure') {
      await reply(await start(host), hierarchyFailure);
      reconnect();
      active = await replacedRoot(host, 1);
    } else {
      active = await pending(host, state);
    }
    const requests = host.hierarchyReads().length;
    const screenRequests = host.screenReads(modelRead).length;
    await failHierarchy(active, result);
    expect(host.hierarchyReads()).toHaveLength(requests);
    expect(host.screenReads(modelRead)).toHaveLength(screenRequests);
    if (state === 'hidden or denied') {
      expect(sidebarGroup()).toBeNull();
      expect(active.signal?.aborted).toBe(true);
      return;
    }
    const retained = event === 'own network failure' && (state === 'ready' || state === 'retaining refresh pending');
    expect(!!names(oldName)).toBe(retained);
    if (label === 'forbidden') expect(await tree().findByText(deniedTitle)).toBeVisible();
    else if (label === 'not-found') expect(await tree().findByText('데이터를 불러오지 못했습니다')).toBeVisible();
    else expect(await tree().findByRole('button', { name: '다시 시도' })).toBeVisible();
  });
});

it('hierarchy refresh: terminal empty or failure × own network failure (prior allowed rows)', async () => {
  const host = mount();
  await ready(host);
  await deliver(host, 'related write');
  await failHierarchy(await replacedRoot(host, 1), null);
  expect(names(oldName)).toBeVisible();
  expect(await tree().findByRole('button', { name: '다시 시도' })).toBeVisible();
  reconnect();
  const replacement = await replacedRoot(host, 2);
  expect(names(oldName)).toBeVisible();
  await failHierarchy(replacement, null);
  expect(names(oldName)).toBeVisible();
  expect(await tree().findByRole('button', { name: '다시 시도' })).toBeVisible();
});

it('network failure keeps the previous rows and shows Retry below', async () => {
  const host = mount();
  await ready(host);
  eligibleTabReturn();
  await failHierarchy(await replacedRoot(host, 1), null);
  const old = names(oldName);
  const retryHierarchy = await tree().findByRole('button', { name: '다시 시도' });
  expect(old).toBeVisible();
  expect(old!.compareDocumentPosition(retryHierarchy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(retryHierarchy);
  const retryRead = await replacedRoot(host, 2);
  expect(names(oldName)).toBeVisible();
  await reply(retryRead, response(page(rootNode(newName))));
  expect(await tree().findByRole('link', { name: newName })).toBeVisible();
});

it.each(hierarchyFaults.slice(0, 2))('the hierarchy removes old rows on its own $label response', async ({ result }) => {
  const host = mount();
  await ready(host);
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  await reply(await matching(host, 0, branchKey), response(page(processNode(branchName))));
  await deliver(host, 'related write');
  await reply(await matching(host, 2, rootKey), response(page(rootNode(oldName))));
  await failHierarchy(await matching(host, 2, branchKey), result);
  expect(names(oldName)).toBeVisible();
  expect(names(branchName)).toBeNull();
  expect(host.hierarchyReads()).toHaveLength(4);
  expect(host.screenReads(modelRead)).toHaveLength(1);
});

it('a not-found response on the next cursor clears the affected branch', async () => {
  const host = mount();
  await ready(host);
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  await reply(await matching(host, 0, branchKey), response({ ...page(processNode(branchName)), nextCursor: 'fixture-next' }));
  fireEvent.click(await tree().findByRole('button', { name: '더 불러오기' }));
  await failHierarchy(await matching(host, 0, { ...branchKey, cursor: 'fixture-next' }), { ...response(null, 'error'), message: 'http_404' });
  expect(names(oldName)).toBeVisible();
  expect(names(branchName)).toBeNull();
  expect(host.hierarchyReads()).toHaveLength(3);
});

it('a branch refusal aborts a descendant request and its late answer cannot repopulate the branch', async () => {
  const host = mount();
  await ready(host);
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  const branch = { ...processNode(branchName), hasChildren: true };
  await reply(await matching(host, 0, branchKey), response({ ...page(branch), nextCursor: 'fixture-more' }));
  fireEvent.click(tree().getByRole('button', { name: `${branchName} 펼치기` }));
  const descendantKey = { op: 'children', parentId: branch.id };
  const leaf = { ...processNode('Fixture old leaf'), id: `${branch.id}/child`, parentId: branch.id };
  await reply(await matching(host, 0, descendantKey), response({ ...page(leaf), nextCursor: 'fixture-descendant-more' }));
  expect(await tree().findByRole('link', { name: leaf.label })).toBeVisible();
  fireEvent.click(tree().getAllByRole('button', { name: '더 불러오기' })[0]!);
  const cancelled = await matching(host, 0, { ...descendantKey, cursor: 'fixture-descendant-more' });
  fireEvent.click(tree().getByRole('button', { name: '더 불러오기' }));
  const refusal = await matching(host, 0, { ...branchKey, cursor: 'fixture-more' });
  await reply(refusal, response(null, 'forbidden'));
  expect(cancelled.signal?.aborted).toBe(true);
  expect(names(oldName)).toBeVisible();
  expect(names(branchName)).toBeNull();

  const from = host.hierarchyReads().length;
  await deliver(host, 'related write');
  await reply(await matching(host, from, rootKey), response(page(rootNode(oldName))));
  await reply(await matching(host, from, branchKey), response(page(branch)));
  const current = await matching(host, from, descendantKey);
  expect(names(leaf.label)).toBeNull();
  await reply(cancelled, response(page({ ...leaf, label: lateName })));
  expect(names(lateName)).toBeNull();
  await reply(current, response(page({ ...leaf, label: newBranchName })));
  expect(await tree().findByRole('link', { name: newBranchName })).toBeVisible();
});

it('a branch refusal drops affected cached search names before a fresh search answer', async () => {
  const host = mount();
  await ready(host);
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  await reply(await matching(host, 0, branchKey), response(page(processNode(branchName))));
  fireEvent.change(search(), { target: { value: 'process' } });
  await reply(await matching(host, 0, searchKey), response(page(processNode(branchName))));
  await reply(await matching(host, 0, ancestorKey), response([rootNode(oldName)]));
  expect(await tree().findByRole('link', { name: branchName })).toBeVisible();
  fireEvent.change(search(), { target: { value: '' } });
  await tree().findByRole('link', { name: oldName });
  const from = host.hierarchyReads().length;
  await deliver(host, 'related write');
  await reply(await matching(host, from, rootKey), response(page(rootNode(oldName))));
  await reply(await matching(host, from, branchKey), response(null, 'forbidden'));
  expect(names(oldName)).toBeVisible();
  expect(names(branchName)).toBeNull();
  fireEvent.change(search(), { target: { value: 'process' } });
  const freshSearch = await matching(host, from, searchKey);
  expect(names(branchName)).toBeNull();
  await reply(freshSearch, response(page()));
  expect(await tree().findByText(emptyTitle)).toBeVisible();
});

it('a current search can restore an unresolved name after branch refusal', async () => {
  const host = mount();
  await ready(host);
  const model = { ...processNode('Fixture unopened model'), id: 'opaque-model', hasChildren: true };
  const hit = { ...processNode('Fixture nested software'), id: 'opaque-software', parentId: model.id, kind: 'software' };
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  await reply(await matching(host, 0, branchKey), response(page(processNode(branchName))));
  fireEvent.change(search(), { target: { value: 'process' } });
  await reply(await matching(host, 0, searchKey), response({ ...page(hit, otherNode), nextCursor: 'old-cursor' }));
  const staleAncestors = await matching(host, 0, { op: 'ancestors', nodeId: hit.id });
  await reply(await matching(host, 0, { op: 'ancestors', nodeId: otherNode.id }), response([]));
  expect(names(hit.label)).toBeVisible();
  fireEvent.click(tree().getByRole('button', { name: '더 불러오기' }));
  const staleSearch = await matching(host, 0, { ...searchKey, cursor: 'old-cursor' });
  fireEvent.change(search(), { target: { value: '' } });
  expect(await tree().findByRole('link', { name: branchName })).toBeVisible();
  expect(staleAncestors.signal?.aborted).toBe(true);
  expect(staleSearch.signal?.aborted).toBe(true);

  const from = host.hierarchyReads().length;
  await deliver(host, 'related write');
  await reply(await matching(host, from, rootKey), response(page(rootNode(oldName), otherNode)));
  await reply(await matching(host, from, branchKey), response({ failure: 'deleted' }));
  expect(await tree().findByText('삭제되었거나 이동된 항목입니다.')).toBeVisible();
  fireEvent.change(search(), { target: { value: 'process' } });
  const current = await matching(host, from, searchKey);
  expect(current.query.params.cursor).toBeUndefined();
  expect(search()).toHaveValue('process');
  expect(names(departedName)).toBeVisible();
  expect.soft(names(hit.label)).toBeNull();
  await reply(staleAncestors, response([rootNode(oldName), processNode(branchName), model]));
  await reply(staleSearch, response(page({ ...hit, label: lateName })));
  expect.soft(names(hit.label)).toBeNull();
  expect(names(lateName)).toBeNull();
  expect(tree().queryByRole('button', { name: '더 불러오기' })).toBeNull();
  await reply(current, response(page({ ...hit, parentId: otherNode.id }, otherNode)));
  expect(await tree().findByRole('link', { name: hit.label })).toBeVisible();
  expect(search()).toHaveValue('process');
});

it.each([
  { refusal: response(null, 'forbidden'), notice: deniedTitle },
  { refusal: response({ failure: 'deleted' }), notice: '삭제되었거나 이동된 항목입니다.' },
])('a branch refusal removes a cached deeper search hit before the search responds ($notice)', async ({ refusal, notice }) => {
  const host = mount({ path: deepLink });
  const process = { ...processNode(branchName), hasChildren: true };
  const model = { ...processNode('Fixture nested model'), id: `${childId}/m/fixture-model`, parentId: childId, kind: 'model' };
  await reply(await readAt(() => host.screenReads(modelRead), 0), emptyScreen);
  await resolveDeepLink(host, 0, oldName, [process]);
  expect(await tree().findByRole('treeitem', { name: branchName, current: 'location' })).toBeVisible();
  expect(host.hierarchyReads().some(read => read.query.params.parentId === childId)).toBe(false);

  fireEvent.change(search(), { target: { value: 'process' } });
  await reply(await matching(host, 0, searchKey), response(page(model, otherNode)));
  await reply(await matching(host, 0, { op: 'ancestors', nodeId: model.id }), response([rootNode(oldName), process]));
  await reply(await matching(host, 0, { op: 'ancestors', nodeId: otherNode.id }), response([]));
  expect(await tree().findByRole('link', { name: model.label })).toBeVisible();
  fireEvent.change(search(), { target: { value: '' } });
  expect(await tree().findByRole('treeitem', { name: branchName, current: 'location' })).toBeVisible();

  const from = host.hierarchyReads().length;
  await deliver(host, 'related write');
  const staleRoute = await matching(host, from, ancestorKey);
  await reply(await matching(host, from, rootKey), response(page(rootNode(oldName), otherNode)));
  await reply(await matching(host, from, branchKey), refusal);
  expect(await tree().findByText(notice)).toBeVisible();
  expect(tree().queryByRole('treeitem', { current: 'location' })).toBeNull();
  expect(staleRoute.signal?.aborted).toBe(true);
  fireEvent.change(search(), { target: { value: 'process' } });
  const replacement = await matching(host, from, searchKey);
  expect.soft(names(model.label)).toBeNull();
  expect.soft(names(departedName)).toBeVisible();
  expect.soft(tree().queryByRole('link', { current: 'location' })).toBeNull();
  await reply(staleRoute, response([rootNode(lateName)]));
  expect(tree().queryByText(lateName)).toBeNull();
  await reply(replacement, response(page(otherNode)));
  expect(names(departedName)).toBeVisible();

  fireEvent.change(search(), { target: { value: '' } });
  const retryFrom = host.hierarchyReads().length;
  await deliver(host, 'related write');
  await resolveDeepLink(host, retryFrom, oldName, [process]);
  expect(await tree().findByRole('treeitem', { name: branchName, current: 'location' })).toBeVisible();
});

it('a transient ancestor failure retains the restored row and offers Retry below it', async () => {
  const host = mount({ path: deepLink });
  await reply(await readAt(() => host.screenReads(modelRead), 0), emptyScreen);
  await resolveDeepLink(host, 0, oldName, [processNode(branchName)]);
  const from = host.hierarchyReads().length;
  eligibleTabReturn();
  await failHierarchy(await matching(host, from, ancestorKey), null);
  await reply(await matching(host, from, rootKey), response(page(rootNode(oldName))));
  await reply(await matching(host, from, branchKey), response(page(processNode(branchName))));
  const old = names(branchName);
  const retryHierarchy = await tree().findByRole('button', { name: '다시 시도' });
  expect(old).toBeVisible();
  expect(old!.compareDocumentPosition(retryHierarchy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const retryFrom = host.hierarchyReads().length;
  fireEvent.click(retryHierarchy);
  const retryRead = await matching(host, retryFrom, ancestorKey);
  expect(names(branchName)).toBeVisible();
  await reply(retryRead, response(null, 'forbidden'));
  expect(names(branchName)).toBeNull();
  expect(await tree().findByText(deniedTitle)).toBeVisible();
});

it('a refusal during a retaining refresh clears names and a late reply cannot restore them', async () => {
  const host = mount();
  await ready(host);
  eligibleTabReturn();
  const obsolete = await replacedRoot(host, 1);
  expect.soft(names(oldName)).toBeVisible();
  await refuse(host);
  const active = await replacedRoot(host, 2);
  expect(names(oldName)).toBeNull();
  expect(obsolete.signal?.aborted).toBe(true);
  await reply(obsolete, response(page(rootNode(lateName))));
  expect(names(lateName)).toBeNull();
  await reply(active, response(null, 'forbidden'));
  expect(await tree().findByText(deniedTitle)).toBeVisible();
  expect(host.hierarchyReads()).toHaveLength(3);
});

it('a refusal from a hidden child refreshes its declaring menu', async () => {
  const project = '44444444-4444-4444-8444-444444444444';
  const round = '55555555-5555-4555-8555-555555555555';
  const host = mount({ path: `/log-dev/log-model-round/${project}/${round}?v=1` });
  const workspace = await readAt(() => host.screenReads('logLifecycle.roundWorkspace'), 0);
  expect(workspace.query.params).toMatchObject({ projectId: project });
  expect(window.location.pathname).toBe(`/log-dev/log-model-project/${project}`);
  expect(new URLSearchParams(window.location.search).get('round')).toBe(round);
  await host.answerRoot(await matching(host, 0, rootKey));
  expect(await tree().findByRole('link', { name: oldName })).toBeVisible();
  await reply(workspace, response(null, 'forbidden'));

  expect(names(oldName)).toBeNull();
  host.setServerPage(page(rootNode(newName)));
  await host.answerRoot(await replacedRoot(host, 1));
  expect(await tree().findByRole('link', { name: newName })).toBeVisible();
});

it.each(['session', 'scope'] as const)('session or scope changes quarantine old names before paint (%s)', async identity => {
  const host = mount({ path: `${modelPath}&scopeId=fixture-a` });
  await ready(host);
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  const obsolete = await matching(host, 0, branchKey);
  const committedOldNames = host.committedOldNames(() => {
    if (identity === 'session') host.setAccess({ allowed: true, userId: 'fixture-user' });
    else host.setScope('fixture-b');
  });

  expect(committedOldNames).not.toContain(true);
  expect(screen.queryByRole('link', { name: oldName })).toBeNull();
  expect(obsolete.signal?.aborted).toBe(true);
  host.setServerPage(page(rootNode(newName)));
  await host.answerRoot(await replacedRoot(host, 2));
  await reply(obsolete, response(page(processNode(lateName))));
  expect(await tree().findByRole('link', { name: newName })).toBeVisible();
  expect(names(lateName)).toBeNull();
});

it.runIf(process.env.AP_MEASURE_HIERARCHY_RETURNS === '1')('counts hierarchy transport during one minute of ordinary tab switching', async () => {
  vi.mocked(Date.now).mockRestore();
  const host = mount();
  await ready(host);
  fireEvent.click(tree().getByRole('button', { name: `${oldName} 펼치기` }));
  await reply(await matching(host, 0, branchKey), response(page(processNode(branchName))));
  expect(await tree().findByRole('link', { name: branchName })).toBeVisible();
  const initial = host.hierarchyReads().length;
  const returns = 6;
  const halfCycleMs = 5_000;
  let answered = initial;
  for (let index = 0; index < returns; index++) {
    visibility('hidden');
    await new Promise(resolve => setTimeout(resolve, halfCycleMs));
    visibility('visible');
    focus();
    await settleQueries();
    // Both keys use the same names and shape on either side of the measurement.
    while (answered < host.hierarchyReads().length) {
      const read = host.hierarchyReads()[answered]!;
      const nodes = read.query.params.parentId === null ? page(rootNode(oldName)) : page(processNode(branchName));
      await reply(read, response(nodes));
      answered++;
    }
    expect(await tree().findByRole('link', { name: branchName })).toBeVisible();
    await new Promise(resolve => setTimeout(resolve, halfCycleMs));
  }
  process.stdout.write(`Hierarchy transport: ${host.hierarchyReads().length - initial} requests across ${returns} returns\n`);
}, 75_000);
