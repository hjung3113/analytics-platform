// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu, Inbox } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, type AccessRequestSlot, type AccessRequestState, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import {
  contextCapabilities,
  defineAction,
  groupId,
  menuPermission,
  NO_FEATURES,
  spaceId,
  type ActionResponse,
  type ApiResponse,
  type MenuPermission,
  type MenuQuery,
  type Permission,
} from '@ap/contracts';
import { vfMyQueue, type VfMyQueueResponse, type VfMyQueueRow } from '../../endpoints';
import { manifests } from '../../index';
import MyQueuePage from '../MyQueuePage';

vi.setConfig({ testTimeout: 30_000 });

const MODEL_1 = '14470000-0000-4000-8000-000000000001';
const MODEL_2 = '14470000-0000-4000-8000-000000003428';
const PROJECT_1 = '14470000-0000-4000-8000-000000000101';
const ROUND_1 = '14470000-0000-4000-8000-000000000201';
const REQUEST_1 = '14470000-0000-4000-8000-000000000301';
const ATTEMPT_1 = '14470000-0000-4000-8000-000000000401';
const ACTOR_1 = '14470000-0000-4000-8000-000000342641';

const ok = (data: VfMyQueueResponse): ApiResponse<never> => ({
  outcome: 'ok', data: data as unknown, assessments: [], trust: null, correlationId: 'fixture',
}) as ApiResponse<never>;

const forbidden: ApiResponse<never> = {
  outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture',
} as ApiResponse<never>;

// A timeout answer is always retryable: the http adapter marks every client timeout `recovery.retryable` (calls.ts).
const errorResponse = (message: string, outcome: 'error' | 'timeout' = 'error'): ApiResponse<never> => ({
  outcome, data: null, message, assessments: [], trust: null, correlationId: 'fixture',
  ...(outcome === 'timeout' ? { recovery: { retryable: true } } : {}),
}) as ApiResponse<never>;

function makeRow(overrides: Partial<VfMyQueueRow> = {}): VfMyQueueRow {
  return {
    requestId: REQUEST_1,
    projectId: PROJECT_1,
    roundId: ROUND_1,
    attemptId: ATTEMPT_1,
    modelId: MODEL_1,
    modelCode: 'ETCH-300',
    softwareId: '14470000-0000-4000-8000-000000000031',
    softwareLabel: '3.2.1',
    validationIssueId: null,
    issueLink: 'none',
    roundSeq: 3,
    itemId: 'VF-002',
    itemKind: 'single',
    checkIds: ['sample-check'],
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    waitingSince: '2026-12-01T00:05:00Z',
    waitingReason: 'undecided',
    roundPendingCount: 3,
    ...overrides,
  };
}

function makeResponse(overrides: Partial<VfMyQueueResponse> = {}): VfMyQueueResponse {
  const rows = overrides.rows ?? [makeRow()];
  return {
    rows,
    total: overrides.total ?? rows.length,
    nextCursor: overrides.nextCursor ?? null,
  };
}

const modelsMenu: MenuEntry = {
  id: 'log-models',
  primary: true,
  group: groupId('logModels'),
  label: { ko: '모델 목록', en: 'Models' },
  description: { ko: '모델 목록', en: 'Models' },
  path: '/log/models',
  icon: Cpu,
  permission: 'platform:view',
  requiresScope: false,
  pageType: 'management',
  context: contextCapabilities(),
  features: NO_FEATURES,
  pageKeys: [],
};

const roundMenu = (permission: Permission = 'platform:view'): MenuEntry => ({
  id: 'log-model-project',
  parent: 'log-models',
  navHidden: true,
  group: groupId('logModels'),
  label: { ko: 'Round 상세', en: 'Round detail' },
  description: { ko: 'Round 상세', en: 'Round detail' },
  path: '/log/models/:projectId',
  icon: Cpu,
  permission,
  requiresScope: false,
  pageType: 'management',
  context: contextCapabilities(),
  features: NO_FEATURES,
  pageKeys: ['round', 'stage', 'view', 'request', 'attempt', 'vfItem', 'issue', 'returnTo'],
});

const testInvalidateAction = defineAction<Record<string, unknown>, Record<string, unknown>>({
  id: 'logLifecycle.testRefreshVfMyQueue',
  menuId: 'log-my-queue',
  permission: 'platform:view',
  requiresScope: false,
  inputKeys: {},
  concurrency: 'none',
  invalidates: [vfMyQueue],
});

let restoreGeometry: () => void;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  restoreGeometry = stubCompactTableGeometry(1200);
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreGeometry();
  vi.restoreAllMocks();
});

function createHarness(
  handler: (q: MenuQuery<Record<string, unknown>>) => Promise<ApiResponse<never>> | ApiResponse<never>,
  options: { includeRoundMenu?: boolean; roundPermission?: Permission; permissions?: Permission[]; accessRequest?: AccessRequestSlot; queuePermission?: MenuPermission } = {},
) {
  const { includeRoundMenu = true, roundPermission = 'platform:view', permissions = ['platform:view'], accessRequest, queuePermission } = options;
  const menus: MenuEntry[] = [
    ...manifests.map(menu => menu.id === 'log-my-queue' && menu.module === undefined && queuePermission !== undefined
      ? { ...menu, permission: queuePermission, additionalPermissions: [menu.permission] }
      : menu),
    ...(includeRoundMenu ? [modelsMenu, roundMenu(roundPermission)] : []),
  ];
  const registry = createRegistry({
    permissions: queuePermission === undefined ? [] : [queuePermission],
    spaces: [{ id: spaceId('log-dev'), label: { ko: '표준 로그 개발', en: 'Log dev' }, description: { ko: '표준 로그 개발', en: 'Log dev' }, homeMenuId: 'log-my-queue' }],
    groups: [
      { id: groupId('logMyWork'), label: { ko: '내 작업', en: 'My work' }, icon: Inbox, space: spaceId('log-dev') },
      ...(includeRoundMenu ? [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('log-dev') }] : []),
    ],
    menus,
  });
  const queries: MenuQuery<Record<string, unknown>>[] = [];
  const listeners = new Set<() => void>();
  let session = testSession(permissions, { user: { id: ACTOR_1 } });
  const adapter = testAdapter({
    session: () => session,
    subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
    menuQuery: async q => {
      const typed = q as MenuQuery<Record<string, unknown>>;
      queries.push(typed);
      return handler(typed);
    },
    menuAction: async () => ({ outcome: 'ok', data: {}, version: '1', fieldErrors: [], replayed: false, correlationId: 'fixture' } as ActionResponse<unknown>),
  });
  let triggerRefresh: () => Promise<unknown> = async () => undefined;
  function RefreshDriver() {
    const action = useMenuAction(testInvalidateAction);
    triggerRefresh = () => action.run({});
    return null;
  }

  function renderPage(mounted = true) {
    window.history.replaceState(null, '', '/log/my-queue?v=1');
    act(() => root.render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry} slots={accessRequest ? { accessRequest } : undefined}>
          <RefreshDriver />
          {mounted ? <MyQueuePage params={{}} /> : null}
        </PlatformProvider>
      </I18nProvider>,
    ));
  }

  renderPage(true);
  const renewSession = (nextPermissions: Permission[] = permissions) => act(() => { session = testSession(nextPermissions, { user: { id: ACTOR_1 } }); listeners.forEach(l => l()); });
  return { queries, registry, triggerRefresh: () => triggerRefresh(), renderPage, renewSession };
}

function element(selector: string, parent: ParentNode = document): HTMLElement {
  const found = parent.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}

function button(name: string | RegExp, parent: ParentNode = document): HTMLButtonElement {
  const found = [...parent.querySelectorAll<HTMLButtonElement>('button')].find(
    b => typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''),
  );
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

const click = (node: HTMLElement) => act(() => node.click());
const network = (online: boolean) => act(() => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });

async function waitFor(assertion: () => void) {
  for (let i = 0; i < 60; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 59) throw error; }
  }
}

async function selectOption(ariaLabel: string, optionText: string) {
  click(element(`[role="combobox"][aria-label="${ariaLabel}"]`));
  await waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    node => node.textContent?.trim() === optionText,
  );
  if (!option) throw new Error(`Missing option ${optionText}`);
  click(option);
}

describe('MyQueuePage', () => {

  it('reserves authored and legacy request labels for each exact queue destination', async () => {
    const first = makeRow({ itemId: 'signal-a', title: 'Seal  check' });
    const legacy = makeRow({ itemId: 'legacy-item' });
    const otherRequest = '24470000-0000-4000-8000-000000000302';
    const rows = [
      first,
      makeRow({ itemId: 'signal-b', title: 'Seal check' }),
      makeRow({ itemId: 'signal-c', title: 'Seal check · signal-a' }),
      makeRow({ itemId: 'signal-d', title: 'Seal check · signal-a · 2' }),
      makeRow({ itemId: 'signal-e', title: 'legacy-item · 요청 14470000' }),
      legacy,
      { ...legacy, requestId: otherRequest },
    ];
    createHarness(() => ok(makeResponse({ rows })));
    const links = () => [...container.querySelectorAll<HTMLAnchorElement>('a[href*="vfItem="]')];
    await waitFor(() => expect(links().map(link => link.textContent)).toEqual([
      'Seal  check · signal-a · 3', 'Seal check · signal-b', 'Seal check · signal-a', 'Seal check · signal-a · 2',
      'legacy-item · 요청 14470000 · signal-e', 'legacy-item · 요청 14470000', 'legacy-item · 요청 24470000',
    ]));
    expect(new Set(links().map(link => link.getAttribute('aria-label')?.replace(/ +/g, ' '))).size).toBe(rows.length);
    expect(links().map(link => {
      const url = new URL(link.href);
      return [url.searchParams.get('request'), url.searchParams.get('vfItem')];
    })).toEqual(rows.map(row => [row.requestId, row.itemId]));
  });

  const itemLabelCases = [
    { scenario: 'same item at different minutes', changes: {}, tagged: true },
    { scenario: 'different item IDs', changes: { itemId: 'VF-004' }, tagged: false },
    { scenario: 'different models', changes: { modelId: MODEL_2, modelCode: 'MODEL-B' }, tagged: false },
    { scenario: 'different SW', changes: { softwareLabel: '3.2.2' }, tagged: true },
    { scenario: 'different Round IDs', changes: { roundId: MODEL_2 }, tagged: true },
    { scenario: 'different Round numbers', changes: { roundId: MODEL_2, roundSeq: 4 }, tagged: false },
  ] as const;

  const itemLinks = () => [...container.querySelectorAll<HTMLAnchorElement>('a[href*="vfItem="]')];

  it.each(itemLabelCases.flatMap(test => (['ko', 'en'] as const).map(lang => ({ ...test, lang }))))(
    'names queue requests for the same full item ID, model code, and Round number ($scenario, $lang)',
    async ({ changes, tagged, lang }) => {
      const storage = memoryStorage();
      storage.setItem('platform:lang', lang);
      vi.stubGlobal('localStorage', storage);
      const first = makeRow();
      const second = makeRow({
        requestId: '24470000-0000-4000-8000-000000000302', waitingSince: '2026-12-01T00:17:00Z', ...changes,
      });
      const rows = [first, second];
      createHarness(() => ok(makeResponse({ rows })));

      await waitFor(() => expect(itemLinks()).toHaveLength(rows.length));
      const links = itemLinks();
      for (const [index, row] of rows.entries()) {
        const link = links[index]!;
        const request = lang === 'ko' ? '요청' : 'request';
        const suffix = tagged ? ` · ${request} ${index === 0 ? '14470000' : '24470000'}` : '';
        const label = row.itemId + suffix;
        expect(link.textContent).toBe(label);
        expect(link.getAttribute('aria-label')).toBe(lang === 'ko' ? `로그 검증 항목 ${label} 열기` : `Open log validation item ${label}`);
        expect(new URL(link.href).searchParams.get('request')).toBe(row.requestId);
        if (tagged) expect(link.classList.contains('truncate')).toBe(false);
      }
    },
  );

  const queueIdentityCases = [
    { scenario: 'one request', crossRequest: false },
    { scenario: 'RECHECK19 with two items in one request', crossRequest: true },
  ];

  it.each(queueIdentityCases.flatMap(test => (['ko', 'en'] as const).map(lang => ({ ...test, lang }))))(
    'renders queue item identity ($scenario, $lang)',
    async ({ crossRequest, lang }) => {
      const storage = memoryStorage();
      storage.setItem('platform:lang', lang);
      vi.stubGlobal('localStorage', storage);
      const first = makeRow({ itemId: '12345678-0000-4000-8000-000000000001' });
      const second = { ...first, itemId: '12345678-0000-4000-8000-000000000002' };
      const third = { ...first, requestId: '14470000-1000-4000-8000-000000000302' };
      const rows = crossRequest ? [first, second, third] : [first, second];
      createHarness(() => ok(makeResponse({ rows })));

      await waitFor(() => expect(itemLinks()).toHaveLength(rows.length));
      const links = itemLinks();
      for (const [index, row] of rows.entries()) {
        const link = links[index]!;
        const request = lang === 'ko' ? '요청' : 'request';
        const prefix = index === 0 ? '14470000-0' : '14470000-1';
        const suffix = crossRequest && index !== 1 ? ` · ${request} ${prefix}` : '';
        const label = row.itemId + suffix;
        expect(link.textContent).toBe(label);
        expect(link.getAttribute('aria-label')).toBe(lang === 'ko' ? `로그 검증 항목 ${label} 열기` : `Open log validation item ${label}`);
        expect(link.querySelector('[title]')?.getAttribute('title')).toBe(row.itemId);
        expect(link.classList.contains('truncate')).toBe(false);
        expect(new URL(link.href).searchParams.get('request')).toBe(row.requestId);
        expect(new URL(link.href).searchParams.get('vfItem')).toBe(row.itemId);
      }
      expect(new Set(links.map(link => link.textContent)).size).toBe(rows.length);
      expect(new Set(links.map(link => link.getAttribute('aria-label'))).size).toBe(rows.length);
    },
  );

  it('names the screen after the menu label in the session language (#3690)', async () => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    createHarness(() => ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' })], total: 1 })));

    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    expect(document.querySelector('h1')?.textContent).toBe('Review queue');
    expect(document.querySelector('[role="group"][aria-label]')?.getAttribute('aria-label')).toBe('Review queue');
  });

  it.each([
    [
      'loaded',
      ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' }), makeRow({ itemId: 'VF-004', reviewKind: 'review_candidate', waitingReason: 'binding_changed' })], total: 2 })),
      'VF-002',
      () => {
        expect(document.querySelector('a[aria-label="Open log validation item VF-002"]')).not.toBeNull();
        expect(document.querySelector('a[aria-label="Open log validation item VF-004"]')).not.toBeNull();
        expect(document.querySelector('[role="combobox"][aria-label="Sort"]')).not.toBeNull();
        expect(document.querySelector('[role="group"][aria-label="Review queue"]')).not.toBeNull();
      },
    ],
    [
      'empty',
      ok(makeResponse({ rows: [], total: 0 })),
      'No log validation items to decide.',
      () => {
        expect(document.querySelector('h1')?.textContent).toBe('Review queue');
      },
    ],
    [
      'denied',
      forbidden,
      'Decide log validation items',
      () => {
        expect(document.querySelector('h1')?.textContent).toBe('Review queue');
        expect(document.body.textContent).toContain('You do not have permission to decide log validation items.');
      },
    ],
  ] as const)('leaves no Hangul UI copy in English mode (%s) (#3722)', async (_case, answer, marker, assertAccessible) => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    createHarness(() => answer);
    await waitFor(() => expect(document.body.textContent).toContain(marker));
    assertAccessible();
    expect(document.body.textContent).not.toMatch(/[\uAC00-\uD7A3\u3131-\u318E]/);
  });

  it('renders Round pending count, kind, waiting reason (with binding_changed mark) and waiting time columns', async () => {
    const row1 = makeRow({
      itemId: 'VF-002',
      reviewKind: 'defect_candidate',
      waitingReason: 'undecided',
      waitingSince: '2026-12-01T00:05:00Z',
      roundPendingCount: 3,
    });
    const row2 = makeRow({
      requestId: '14470000-0000-4000-8000-000000003438',
      roundId: '14470000-0000-4000-8000-000000003428',
      modelId: MODEL_2,
      modelCode: 'MODEL-B',
      roundSeq: 1,
      itemId: 'VF-008',
      reviewKind: 'review_candidate',
      waitingReason: 'undecided',
      waitingSince: '2026-12-01T00:16:00Z',
      roundPendingCount: 1,
    });
    const row3 = makeRow({
      itemId: 'VF-004',
      reviewKind: 'defect_candidate',
      waitingReason: 'binding_changed',
      waitingSince: '2026-12-01T00:27:00Z',
      roundPendingCount: 3,
    });

    createHarness(() => ok(makeResponse({ rows: [row1, row2, row3], total: 3 })));

    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    const text = document.body.textContent ?? '';
    expect(text).toContain('검수 대기');
    expect(text).toContain('ETCH-300');
    expect(text).toContain('3차');
    expect(text).toContain('3건');
    expect(text).toContain('MODEL-B');
    expect(text).toContain('1차');
    expect(text).toContain('1건');
    expect(text).toContain('결함 후보');
    expect(text).toContain('검토 후보');
    expect(text).toContain('결정 필요');
    expect(text).toContain('근거 변경 · 다시 결정');
    expect(document.querySelector('time[dateTime="2026-12-01T00:05:00Z"]')).not.toBeNull();
    expect(document.querySelector('time[dateTime="2026-12-01T00:27:00Z"]')).not.toBeNull();
  });

  it('defaults to oldest-first and resets the cursor when toggling order', async () => {
    const host = createHarness(q => ok(makeResponse({
      rows: [makeRow({ itemId: q.params.cursor ? 'VF-004' : 'VF-002' })],
      total: 2,
      nextCursor: q.params.cursor ? null : 'queue-c2',
    })));

    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    expect(host.queries[0]?.params).toMatchObject({ order: 'oldest', limit: 50 });
    expect(host.queries[0]?.params.cursor).toBeUndefined();

    click(button('다음'));
    await waitFor(() => expect(document.body.textContent).toContain('VF-004'));
    expect(host.queries.at(-1)?.params).toMatchObject({ order: 'oldest', cursor: 'queue-c2' });

    await selectOption('정렬', '대기 시작 최신순');
    await waitFor(() => expect(host.queries.at(-1)?.params.order).toBe('newest'));
    expect(host.queries.at(-1)?.params.cursor).toBeUndefined();
  });

  it('builds item and Round links through resolveLink with vfItem and returnTo, and renders plain text when resolveLink returns none or disallowed', async () => {
    const host = createHarness(() => ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' })] })), { includeRoundMenu: true });
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));

    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')];
    const roundAnchor = links.find(a => a.textContent?.includes('ETCH-300'));
    const itemAnchor = links.find(a => a.textContent?.trim() === 'VF-002');
    expect(roundAnchor).toBeDefined();
    expect(itemAnchor).toBeDefined();

    const roundUrl = new URL(roundAnchor!.getAttribute('href')!, 'http://localhost');
    expect(host.registry.matchRoute(roundUrl.pathname)).toMatchObject({
      menu: { id: 'log-model-project' },
      params: { projectId: PROJECT_1 },
    });
    expect(roundUrl.searchParams.get('round')).toBe(ROUND_1);
    expect(roundUrl.searchParams.get('request')).toBe(REQUEST_1);
    expect(roundUrl.searchParams.get('attempt')).toBe(ATTEMPT_1);
    expect(roundUrl.searchParams.get('vfItem')).toBeNull();
    expect(roundUrl.searchParams.get('returnTo')).toContain('/log-dev/log-my-queue');

    const itemUrl = new URL(itemAnchor!.getAttribute('href')!, 'http://localhost');
    expect(host.registry.matchRoute(itemUrl.pathname)).toMatchObject({
      menu: { id: 'log-model-project' },
      params: { projectId: PROJECT_1 },
    });
    expect(itemUrl.searchParams.get('round')).toBe(ROUND_1);
    expect(itemUrl.searchParams.get('request')).toBe(REQUEST_1);
    expect(itemUrl.searchParams.get('attempt')).toBe(ATTEMPT_1);
    expect(itemUrl.searchParams.get('vfItem')).toBe('VF-002');
    expect(itemUrl.searchParams.get('returnTo')).toContain('/log-dev/log-my-queue');

    // Absent log-model-project → resolveLink returns kind: 'none' → no link
    act(() => root.unmount());
    root = createRoot(container);
    createHarness(() => ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' })] })), { includeRoundMenu: false });
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    expect(document.querySelectorAll('a[href]')).toHaveLength(0);

    // Present log-model-project without permission → allowed: false → no link
    act(() => root.unmount());
    root = createRoot(container);
    createHarness(() => ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' })] })), { includeRoundMenu: true, roundPermission: 'console:access' });
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    expect(document.querySelectorAll('a[href]')).toHaveLength(0);
  });

  it('re-reads on return without showing the prior answer while the second read is pending', async () => {
    let call = 0;
    let resolveSecond!: (value: ApiResponse<never>) => void;
    const host = createHarness(() => {
      call++;
      if (call === 1) return ok(makeResponse({ rows: [makeRow({ itemId: 'VF-RETURN-A' })] }));
      return new Promise<ApiResponse<never>>(resolve => { resolveSecond = resolve; });
    });

    await waitFor(() => expect(document.body.textContent).toContain('VF-RETURN-A'));
    expect(host.queries).toHaveLength(1);

    // Unmount (navigated to Round drawer) and remount (returned to My Queue) under the same PlatformProvider/QueryClient
    host.renderPage(false);
    host.renderPage(true);

    await waitFor(() => expect(host.queries).toHaveLength(2));
    expect(document.body.textContent).not.toContain('VF-RETURN-A');
    expect(document.body.textContent).toContain('불러오는 중');

    await act(async () => {
      resolveSecond(ok(makeResponse({ rows: [makeRow({ itemId: 'VF-RETURN-B' })] })));
      await settleQueries();
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-RETURN-B'));
    expect(document.body.textContent).not.toContain('VF-RETURN-A');

    // Offline return variant: unmounting and remounting while offline must not replay VF-RETURN-B from a shared cache
    host.renderPage(false);
    network(false);
    try {
      host.renderPage(true);
      await act(async () => { await settleQueries(); });
      expect(document.body.textContent).not.toContain('VF-RETURN-B');
      expect(host.queries).toHaveLength(2);
    } finally {
      network(true);
    }
  });

  it('shows both empty copy lines without a table when there are no waiting items', async () => {
    createHarness(() => ok(makeResponse({ rows: [], total: 0 })));
    await waitFor(() => expect(document.body.textContent).toContain('결정할 로그 검증 항목이 없습니다.'));
    expect(document.body.textContent).toContain('보류 중인 항목은 결정할 수 없어 여기 나오지 않습니다.');
    expect(document.querySelector('[role="table"]')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    createHarness(() => ({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>);
    await waitFor(() => expect(document.body.textContent).toContain('결정할 로그 검증 항목이 없습니다.'));
    expect(document.body.textContent).toContain('보류 중인 항목은 결정할 수 없어 여기 나오지 않습니다.');
    expect(document.querySelector('[role="table"]')).toBeNull();
  });

  it('shows the denied panel (never empty) on initial forbidden and withdraws rows/counts when forbidden follows ok', async () => {
    createHarness(() => forbidden);
    await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정'));
    expect(document.body.textContent).toContain('내가 결정할 로그 검증 항목');
    expect(document.body.textContent).not.toContain('결정할 로그 검증 항목이 없습니다.');
    // #3728: a denial is a neutral notice; asking again cannot change the answer, so there is no retry.
    expect([...document.querySelectorAll('h2')].map(heading => heading.textContent)).toContain('로그 검증 항목 결정 권한이 없습니다.');
    expect(document.querySelector('[role="status"]')?.textContent).toContain('‘로그 검증 항목 결정’ 권한을 요청해 주세요.');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).not.toContain('다시 시도');

    act(() => root.unmount());
    root = createRoot(container);

    let denied = false;
    createHarness(q => {
      if (denied) return forbidden;
      return ok(makeResponse({
        rows: [makeRow({ itemId: q.params.cursor ? 'VF-004' : 'VF-002', roundPendingCount: 5 })],
        total: 5,
        nextCursor: q.params.cursor ? null : 'page-2',
      }));
    });

    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    expect(document.body.textContent).toContain('5건');

    denied = true;
    click(button('다음'));
    await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정'));
    expect(document.body.textContent).not.toContain('VF-002');
    expect(document.body.textContent).not.toContain('ETCH-300');
    expect(document.body.textContent).not.toContain('5건');
    expect(document.body.textContent).not.toContain('결정할 로그 검증 항목이 없습니다.');

    // #3728: the notice offers no retry. A later read needs a new access (another session or Scope) or a fresh mount of the page.
    expect([...document.querySelectorAll('h2')].map(heading => heading.textContent)).toContain('로그 검증 항목 결정 권한이 없습니다.');
    expect(document.querySelector('[role="status"]')?.textContent).toContain('‘로그 검증 항목 결정’ 권한을 요청해 주세요.');
    expect(document.body.textContent).not.toContain('다시 시도');
  });

  // L-03 (#3764): the denial offers what the shell's menu denial offers — the app's form link for this menu (the app fills the
  // declared decide capability and the return address), busy while the read checks and absent with a reason when it failed.
  describe('with the app request slot', () => {
    const FORM = '/permission-requests?v=1&capability=lifecycle.item.decide&returnTo=%2Flog-dev%2Flog-my-queue';
    const targets: unknown[] = [];
    const slotWith = (state: AccessRequestState): AccessRequestSlot => ({
      Pending: ({ target, children }) => { targets.push(target); return <>{children(state)}</>; },
      // The real slot draws no dialog for a permission target.
      Dialog: () => null,
    });
    beforeEach(() => { targets.length = 0; });

    it('links to the prefilled request form for this menu and asks for the request', async () => {
      createHarness(() => forbidden, { accessRequest: slotWith({ pending: false, statusHref: null, requestHref: FORM }) });
      await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정 권한이 없습니다.'));
      expect(targets.at(-1)).toEqual({ kind: 'permission', permission: 'platform:view' });
      const request = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(link => link.textContent === '권한 요청');
      expect(request?.getAttribute('href')).toBe(FORM);
      expect(document.querySelector('[role="status"]')?.textContent).toContain('‘로그 검증 항목 결정’ 권한을 요청하세요.');
      expect(document.querySelector('[role="status"]')?.textContent).not.toContain('관리자에게');
    });

    it('targets the assembled menu permission when an open queue is denied on refresh', async () => {
      const decision = menuPermission('lifecycle:item-decide');
      let revoked = false;
      const host = createHarness(() => revoked ? forbidden : ok(makeResponse()), {
        permissions: ['platform:view', decision],
        queuePermission: decision,
        accessRequest: slotWith({ pending: false, statusHref: null, requestHref: FORM }),
      });
      await waitFor(() => expect(document.body.textContent).toContain('VF-002'));

      revoked = true;
      await act(async () => { await host.triggerRefresh(); });
      await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정 권한이 없습니다.'));
      expect(document.body.textContent).not.toContain('VF-002');
      expect(targets.at(-1)).toEqual({ kind: 'permission', permission: decision });
      const request = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(link => link.textContent === '권한 요청');
      expect(request?.getAttribute('href')).toBe(FORM);
    });

    // C4 (#3764): an administrator who may self-approve can still grant directly when no request form exists for this menu.
    it('keeps the direct grant link when no request can be made', async () => {
      const GRANT = '/operations/permission-grants?v=1&grantCapability=lifecycle.item.decide&returnTo=%2Flog-dev%2Flog-my-queue';
      createHarness(() => forbidden, { accessRequest: slotWith({ pending: false, statusHref: null, requestHref: null, grantHref: GRANT }) });
      await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정 권한이 없습니다.'));
      const grant = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(link => link.textContent === '운영 콘솔에서 직접 부여');
      expect(grant?.getAttribute('href')).toBe(GRANT);
      expect([...document.querySelectorAll('a, button')].filter(node => node.textContent === '권한 요청')).toEqual([]);
      expect(document.querySelector('[data-request-status="not-requestable"]')).not.toBeNull();
    });

    it('shows no grant link when the slot offers none and no request can be made', async () => {
      createHarness(() => forbidden, { accessRequest: slotWith({ pending: false, statusHref: null, requestHref: null }) });
      await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정 권한이 없습니다.'));
      expect(document.body.textContent).not.toContain('운영 콘솔에서 직접 부여');
      // With nothing to offer the card draws no action row at all (not an empty one).
      expect(document.querySelector('[data-access-request]')).toBeNull();
    });

    it('says the request state could not be read and offers retry, with no request that leads nowhere', async () => {
      const retry = vi.fn();
      createHarness(() => forbidden, { accessRequest: slotWith({ pending: null, statusHref: null, read: 'error', retry }) });
      await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정 권한이 없습니다.'));
      expect([...document.querySelectorAll('a, button')].filter(node => node.textContent === '권한 요청')).toEqual([]);
      expect(document.querySelector('[role="status"]')?.textContent).toContain('요청 상태를 확인하지 못했습니다.');
      click(button('다시 시도'));
      expect(retry).toHaveBeenCalledTimes(1);
    });
  });

  it('never replays a cached page offline when paging back and reads afresh on reconnect', async () => {
    let revoked = false;
    const host = createHarness(q => {
      if (revoked) return forbidden;
      return ok(makeResponse({
        rows: [makeRow({ itemId: q.params.cursor ? 'VF-PAGE-2' : 'VF-PAGE-1' })],
        total: 2,
        nextCursor: q.params.cursor ? null : 'page-2',
      }));
    });

    await waitFor(() => expect(document.body.textContent).toContain('VF-PAGE-1'));
    click(button('다음'));
    await waitFor(() => expect(document.body.textContent).toContain('VF-PAGE-2'));

    revoked = true;
    network(false);
    try {
      const before = host.queries.length;
      click(button('이전'));
      await act(async () => { await settleQueries(); });
      expect(document.body.textContent).not.toContain('VF-PAGE-1');
      expect(document.body.textContent).not.toContain('VF-PAGE-2');
      expect(host.queries).toHaveLength(before);

      network(true);
      await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정'));
      expect(host.queries).toHaveLength(before + 1);
      expect(document.body.textContent).not.toContain('VF-PAGE-1');
    } finally {
      network(true);
    }
  });

  it('handles cursor_invalid by restarting at page 1 once with a notice, while keeping page 2 on timeout/errors', async () => {
    let mode: 'ok' | 'timeout' | 'cursor_invalid' = 'ok';
    const host = createHarness(q => {
      if (q.params.cursor && mode === 'timeout') return errorResponse('client_timeout', 'timeout');
      if (q.params.cursor && mode === 'cursor_invalid') return errorResponse('cursor_invalid', 'error');
      return ok(makeResponse({
        rows: [makeRow({ itemId: q.params.cursor ? 'VF-004' : 'VF-002' })],
        total: 2,
        nextCursor: q.params.cursor ? null : 'page-2',
      }));
    });

    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));

    // Timeout on page 2 keeps page 2 cursor and retries page 2
    mode = 'timeout';
    click(button('다음'));
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.body.textContent).not.toContain('결정할 로그 검증 항목이 없습니다.');
    expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2']);

    mode = 'ok';
    click(button('다시 시도'));
    await waitFor(() => expect(document.body.textContent).toContain('VF-004'));
    expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2', 'page-2']);

    // cursor_invalid on page 2 restarts at page 1 once with notice
    click(button('이전'));
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    const beforeInvalid = host.queries.length;
    mode = 'cursor_invalid';
    click(button('다음'));
    await waitFor(() => {
      expect(document.body.textContent).toContain('목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.');
      expect(document.body.textContent).toContain('VF-002');
    });
    expect(host.queries.slice(beforeInvalid).map(q => q.params.cursor)).toEqual(['page-2', undefined]);
  });

  it('shows the cursor-reset notice only with the first page answer, not while loading or on error', async () => {
    let resolveFirst: ((value: ApiResponse<never>) => void) | null = null;
    let mode: 'ok' | 'pendingFirst' | 'failFirst' = 'ok';
    const host = createHarness(q => {
      if (q.params.cursor && mode !== 'ok') return errorResponse('cursor_invalid', 'error');
      if (!q.params.cursor && mode === 'pendingFirst') {
        return new Promise<ApiResponse<never>>(resolve => { resolveFirst = resolve; });
      }
      if (!q.params.cursor && mode === 'failFirst') return errorResponse('client_timeout', 'timeout');
      return ok(makeResponse({
        rows: [makeRow({ itemId: q.params.cursor ? 'VF-004' : 'VF-002' })],
        total: 2,
        nextCursor: q.params.cursor ? null : 'page-2',
      }));
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));

    mode = 'pendingFirst';
    click(button('다음'));
    await waitFor(() => expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2', undefined]));
    expect(document.body.textContent).toContain('불러오는 중');
    expect(document.body.textContent).not.toContain('목록 기준이 바뀌어');

    await act(async () => {
      resolveFirst!(ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' })], total: 2, nextCursor: 'page-2' })));
      await settleQueries();
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.');
      expect(document.body.textContent).toContain('VF-002');
    });

    mode = 'failFirst';
    click(button('다음'));
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.body.textContent).not.toContain('목록 기준이 바뀌어');

    mode = 'ok';
    click(button('다시 시도'));
    await waitFor(() => expect(document.body.textContent).toContain('목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.'));
  });

  it('drops prior response while refreshing instead of keeping stale data visible', async () => {
    let call = 0;
    let resolveSecond!: (value: ApiResponse<never>) => void;
    const host = createHarness(() => {
      call++;
      if (call === 1) return ok(makeResponse({ rows: [makeRow({ itemId: 'VF-BEFORE-REFRESH' })] }));
      return new Promise<ApiResponse<never>>(resolve => { resolveSecond = resolve; });
    });

    await waitFor(() => expect(document.body.textContent).toContain('VF-BEFORE-REFRESH'));
    await act(async () => {
      await host.triggerRefresh();
      await settleQueries();
    });
    expect(host.queries).toHaveLength(2);
    expect(document.body.textContent).not.toContain('VF-BEFORE-REFRESH');
    expect(document.body.textContent).toContain('불러오는 중');

    await act(async () => {
      resolveSecond(ok(makeResponse({ rows: [makeRow({ itemId: 'VF-AFTER-REFRESH' })] })));
      await settleQueries();
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-AFTER-REFRESH'));
  });

  it('hides every protected surface when a same-page invalidation pauses offline and shows denied on reconnect', async () => {
    let revoked = false;
    const host = createHarness(() => (revoked ? forbidden : ok(makeResponse({
      rows: [makeRow({ itemId: 'VF-PROTECTED', roundPendingCount: 7 })],
      total: 7,
    }))));

    await waitFor(() => expect(document.body.textContent).toContain('VF-PROTECTED'));
    expect(document.body.textContent).toContain('7건 · 1페이지');

    revoked = true;
    network(false);
    try {
      const before = host.queries.length;
      await act(async () => {
        void host.triggerRefresh();
        await settleQueries();
      });
      await act(async () => { await settleQueries(); });
      expect(host.queries).toHaveLength(before);
      const text = document.body.textContent ?? '';
      expect(text).not.toContain('VF-PROTECTED');
      expect(text).not.toContain('ETCH-300');
      expect(text).not.toContain('7건');
      const sortSelect = document.querySelector('[role="combobox"][aria-label="정렬"]');
      expect(sortSelect).not.toBeNull();
      expect(sortSelect?.textContent ?? '').not.toContain('ETCH-300');
      expect(sortSelect?.textContent ?? '').not.toContain('7건');

      network(true);
      await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목 결정'));
      expect(host.queries).toHaveLength(before + 1);
      expect(document.body.textContent).not.toContain('VF-PROTECTED');
    } finally {
      network(true);
    }
  });

  it('keeps focus on the sort select while the read runs and after it settles (#4819)', async () => {
    let resolveNext: ((value: ApiResponse<never>) => void) | null = null;
    let call = 0;
    createHarness(() => {
      call++;
      if (call === 1) return ok(makeResponse({ rows: [makeRow({ itemId: 'VF-001' })] }));
      return new Promise<ApiResponse<never>>(resolve => { resolveNext = resolve; });
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const trigger = element('[role="combobox"][aria-label="정렬"]');
    act(() => trigger.focus());
    expect(document.activeElement).toBe(trigger);

    await selectOption('정렬', '대기 시작 최신순');
    await waitFor(() => expect(resolveNext).not.toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(document.body.textContent).not.toContain('VF-001');

    await act(async () => {
      resolveNext!(ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' })] })));
      await settleQueries();
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    expect(document.activeElement).toBe(trigger);
  });

  it('does not steal focus moved elsewhere while a sort read is in flight (#4819)', async () => {
    let resolveNext: ((value: ApiResponse<never>) => void) | null = null;
    let call = 0;
    createHarness(() => {
      call++;
      if (call === 1) return ok(makeResponse({ rows: [makeRow({ itemId: 'VF-001' })] }));
      return new Promise<ApiResponse<never>>(resolve => { resolveNext = resolve; });
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const trigger = element('[role="combobox"][aria-label="정렬"]');
    act(() => trigger.focus());
    await selectOption('정렬', '대기 시작 최신순');
    await waitFor(() => expect(resolveNext).not.toBeNull());

    const outside = document.createElement('button');
    outside.textContent = 'outside';
    document.body.append(outside);
    try {
      act(() => outside.focus());
      expect(document.activeElement).toBe(outside);

      await act(async () => {
        resolveNext!(ok(makeResponse({ rows: [makeRow({ itemId: 'VF-002' })] })));
        await settleQueries();
      });
      await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('draws no table on list read failure and focuses the queue region (#4819)', async () => {
    let fail = false;
    createHarness(() => (fail ? errorResponse('client_timeout', 'timeout') : ok(makeResponse({ rows: [makeRow({ itemId: 'VF-001' })] }))));
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    fail = true;
    const sort = element('[role="combobox"][aria-label="정렬"]');
    act(() => sort.focus());
    await selectOption('정렬', '대기 시작 최신순');
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.querySelector('[data-testid="vf-my-queue-table"]')).toBeNull();
    expect(document.body.textContent).not.toContain('표시할 데이터가 없습니다');
    expect(document.body.textContent).not.toContain('VF-001');
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[role="region"][tabindex="-1"]')));
  });

  it('removes former queue text on failure, refusal, and permission change and focuses region on empty sort (#4819-R)', async () => {
    let mode: 'ok' | 'error' | 'forbidden' | 'empty' = 'ok';
    const harness = createHarness(() => {
      if (mode === 'error') return errorResponse('timeout', 'timeout');
      if (mode === 'forbidden') return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' } as unknown as ApiResponse<never>;
      if (mode === 'empty') return ok(makeResponse({ rows: [], total: 0 }));
      return ok(makeResponse({ rows: [makeRow({ itemId: 'VF-Q-SECRET' })], total: 1 }));
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-Q-SECRET'));
    const region = element('[role="region"][tabindex="-1"]');

    // 1. Failure: removes former text and draws no table.
    mode = 'error';
    await selectOption('정렬', '대기 시작 최신순');
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.body.textContent).not.toContain('VF-Q-SECRET');
    expect(document.querySelector('[data-testid="vf-my-queue-table"]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(region));

    // 2. Empty answer after sort change -> focuses region.
    mode = 'ok';
    act(() => { element('button', region).click(); });
    await waitFor(() => expect(document.body.textContent).toContain('VF-Q-SECRET'));
    mode = 'empty';
    const sort = element('[role="combobox"][aria-label="정렬"]');
    act(() => sort.focus());
    await selectOption('정렬', '대기 시작 오래된 순');
    await waitFor(() => expect(document.body.textContent).not.toContain('VF-Q-SECRET'));
    expect(document.querySelector('[data-testid="vf-my-queue-table"]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(region));

    // 3. Refusal (forbidden): removes former text.
    mode = 'ok';
    harness.renewSession();
    await waitFor(() => expect(document.body.textContent).toContain('VF-Q-SECRET'));
    mode = 'forbidden';
    await selectOption('정렬', '대기 시작 최신순');
    await waitFor(() => expect(document.body.textContent).not.toContain('VF-Q-SECRET'));

    // 4. Permission change: removes former text.
    mode = 'ok';
    harness.renewSession();
    await waitFor(() => expect(document.body.textContent).toContain('VF-Q-SECRET'));
    mode = 'forbidden';
    harness.renewSession([]);
    await waitFor(() => expect(document.body.textContent).not.toContain('VF-Q-SECRET'));
  });

  it('keeps focus on the sort select when picking a sort while offline (#4819)', async () => {
    createHarness(() => ok(makeResponse({ rows: [makeRow({ itemId: 'VF-001' })] })));
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const sort = element('[role="combobox"][aria-label="정렬"]');
    network(false);
    try {
      act(() => sort.focus());
      expect(document.activeElement).toBe(sort);
      await selectOption('정렬', '대기 시작 최신순');
      await act(async () => { await settleQueries(); });
      expect(document.activeElement).toBe(sort);
    } finally {
      network(true);
    }
  });
});
