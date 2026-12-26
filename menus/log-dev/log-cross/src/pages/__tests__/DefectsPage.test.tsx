// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertTriangle, Cpu } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { defineAction, groupId, NO_FEATURES, contextCapabilities, spaceId, type ActionResponse, type ApiResponse, type MenuQuery, type Permission } from '@ap/contracts';
import { vfDefects, type VfDefectRow, type VfDefectsResponse, type VfReconfirmRow } from '../../endpoints';
import { manifests } from '../../index';
import DefectsPage from '../DefectsPage';

vi.setConfig({ testTimeout: 30_000 });

const ID_1 = '14470000-0000-4000-8000-000000000001';
const ID_2 = '14470000-0000-4000-8000-000000000002';
const PROJECT_1 = '14470000-0000-4000-8000-000000000101';
const ROUND_1 = '14470000-0000-4000-8000-000000000201';
const REQUEST_1 = '14470000-0000-4000-8000-000000000301';
const ATTEMPT_1 = '14470000-0000-4000-8000-000000000401';
const ACTOR_1 = '14470000-0000-4000-8000-000000342641';

const ok = (data: VfDefectsResponse): ApiResponse<never> => ({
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

function makeDefect(overrides: Partial<VfDefectRow> = {}): VfDefectRow {
  return {
    requestId: REQUEST_1,
    projectId: PROJECT_1,
    roundId: ROUND_1,
    attemptId: ATTEMPT_1,
    modelId: ID_1,
    modelCode: 'ETCH-300',
    softwareId: '14470000-0000-4000-8000-000000000031',
    softwareLabel: '3.2.1',
    roundSeq: 3,
    itemId: 'VF-001',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '두 이벤트의 순서가 명세와 다릅니다. 전체 사유를 툴팁으로 확인합니다.',
    applyState: 'applied',
    issueLink: 'none',
    validationIssueId: null,
    confirmation: {
      decisionId: '14470000-0000-4000-8000-000000342651',
      choice: 'confirm',
      classification: 'defect',
      version: 1,
      actor: { id: ACTOR_1, displayName: '검토자 A' },
      recordedAt: '2026-12-01T00:20:00Z',
    },
    ...overrides,
  };
}

function makeReconfirm(overrides: Partial<VfReconfirmRow> = {}): VfReconfirmRow {
  return {
    requestId: REQUEST_1,
    projectId: PROJECT_1,
    roundId: ROUND_1,
    attemptId: ATTEMPT_1,
    modelId: ID_1,
    modelCode: 'ETCH-300',
    softwareId: '14470000-0000-4000-8000-000000000031',
    softwareLabel: '3.2.1',
    roundSeq: 3,
    itemId: 'VF-004',
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState: 'decidable',
    reason: '필드 값이 허용 범위를 벗어납니다.',
    applyState: 'changed',
    issueLink: 'none',
    validationIssueId: null,
    previousDecision: {
      decisionId: '14470000-0000-4000-8000-000000342654',
      choice: 'confirm',
      classification: 'defect',
      version: 1,
      actor: { id: ACTOR_1, displayName: '검토자 A' },
      recordedAt: '2026-12-01T00:20:00Z',
    },
    roundClosed: false,
    ...overrides,
  };
}

function makeResponse(overrides: Partial<VfDefectsResponse> = {}): VfDefectsResponse {
  const rows = overrides.rows ?? [makeDefect()];
  return {
    rows,
    total: overrides.total ?? rows.length,
    nextCursor: overrides.nextCursor ?? null,
    modelCounts: overrides.modelCounts ?? [
      { modelId: ID_1, modelCode: 'ETCH-300', count: 1 },
      { modelId: ID_2, modelCode: 'MODEL-B', count: 2 },
    ],
    reconfirm: overrides.reconfirm ?? {
      rows: [],
      total: 0,
      nextCursor: null,
      closedTotal: 0,
    },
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

const testInvalidateAction = defineAction<Record<string, unknown>, Record<string, unknown>>({
  id: 'logLifecycle.testRefreshVfDefects',
  menuId: 'log-defects',
  permission: 'platform:view',
  requiresScope: false,
  inputKeys: {},
  concurrency: 'none',
  invalidates: [vfDefects],
});

function mount(
  handler: (q: MenuQuery<Record<string, unknown>>) => Promise<ApiResponse<never>> | ApiResponse<never>,
  options: { includeRoundMenu?: boolean; roundPermission?: Permission; permissions?: Permission[] } = {},
) {
  const { includeRoundMenu = true, roundPermission = 'platform:view', permissions = ['platform:view'] } = options;
  const menus: MenuEntry[] = [
    ...manifests,
    ...(includeRoundMenu ? [modelsMenu, roundMenu(roundPermission)] : []),
  ];
  const registry = createRegistry({
    permissions: [],
    spaces: [{ id: spaceId('log-dev'), label: { ko: '표준 로그 개발', en: 'Log dev' }, description: { ko: '표준 로그 개발', en: 'Log dev' }, homeMenuId: 'log-defects' }],
    groups: [
      { id: groupId('logCross'), label: { ko: '전체 모아 보기', en: 'Across models' }, icon: AlertTriangle, space: spaceId('log-dev') },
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
  window.history.replaceState(null, '', '/log/defects?v=1');
  act(() => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <RefreshDriver />
        <DefectsPage params={{}} />
      </PlatformProvider>
    </I18nProvider>,
  ));
  // A fresh session of the same user, as the server issues after a granted right.
  const renewSession = (nextPermissions: Permission[] = permissions) => act(() => { session = testSession(nextPermissions, { user: { id: ACTOR_1 } }); listeners.forEach(l => l()); });
  return { queries, registry, triggerRefresh: () => triggerRefresh(), renewSession };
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

describe('DefectsPage', () => {
  it('names the screen and the table group after the menu label in the session language (#3690)', async () => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    mount(() => ok(makeResponse({ rows: [makeDefect({ itemId: 'VF-001' })], total: 1 })));

    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));
    expect(document.querySelector('h1')?.textContent).toBe('Defects');
    expect(document.querySelector('[role="group"][aria-label]')?.getAttribute('aria-label')).toBe('Defects');
  });

  it.each([
    [
      'loaded',
      makeResponse({
        rows: [
          makeDefect({ itemId: 'VF-001', applyState: 'applied' }),
          makeDefect({
            requestId: '14470000-0000-4000-8000-000000000302',
            itemId: 'VF-007',
            applyState: 'changed',
            reason: '동일한 이벤트가 두 번 기록됐습니다.',
            confirmation: { decisionId: 'd2', choice: 'confirm', classification: 'defect', version: 1, actor: { id: ACTOR_1, displayName: '' }, recordedAt: '2026-11-21T09:32:00Z' },
          }),
        ],
        total: 2,
        reconfirm: { rows: [makeReconfirm({ itemId: 'VF-004' })], total: 1, nextCursor: null, closedTotal: 1 },
      }),
      'VF-001',
      () => {
        expect(document.querySelector('a[aria-label="Open log validation item VF-001"]')).not.toBeNull();
        expect(document.querySelector('a[aria-label="Open log validation item VF-004"]')).not.toBeNull();
        expect(document.querySelector('[role="combobox"][aria-label="Model"]')).not.toBeNull();
        expect(document.querySelector('[role="combobox"][aria-label="Confirmed period"]')).not.toBeNull();
        expect(document.querySelector('[role="combobox"][aria-label="Sort"]')).not.toBeNull();
        expect(document.querySelector('section[aria-label="1 awaiting reconfirmation due to changed evidence"]')).not.toBeNull();
        expect(document.body.textContent).toContain('Name unavailable');
      },
    ],
    [
      'empty',
      makeResponse({ rows: [], total: 0, modelCounts: [], reconfirm: { rows: [], total: 0, nextCursor: null, closedTotal: 0 } }),
      'No confirmed defects.',
      () => {
        expect(document.querySelector('h1')?.textContent).toBe('Defects');
      },
    ],
  ] as const)('leaves no Hangul UI copy in English mode (%s) (#3722)', async (_case, response, marker, assertAccessible) => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    mount(() => ok(response));
    await waitFor(() => expect(document.body.textContent).toContain(marker));
    assertAccessible();
    let text = document.body.textContent ?? '';
    for (const mockValue of [
      '두 이벤트의 순서가 명세와 다릅니다. 전체 사유를 툴팁으로 확인합니다.',
      '동일한 이벤트가 두 번 기록됐습니다.',
      '필드 값이 허용 범위를 벗어납니다.',
      '검토자 A',
    ]) {
      text = text.replaceAll(mockValue, '');
    }
    expect(text).not.toMatch(/[\uAC00-\uD7A3\u3131-\u318E]/);
  });

  it('renders every column from fixture rows including fallback actor, null SW, apply badges, reason tooltip and null validationIssueId', async () => {
    const row1 = makeDefect({
      itemId: 'VF-001',
      softwareLabel: '3.2.1',
      applyState: 'applied',
      reason: '두 이벤트의 순서가 명세와 다릅니다.',
      validationIssueId: null,
      confirmation: { decisionId: 'd1', choice: 'confirm', classification: 'defect', version: 1, actor: { id: ACTOR_1, displayName: '검토자 A' }, recordedAt: '2026-12-01T00:20:00Z' },
    });
    const row2 = makeDefect({
      requestId: '14470000-0000-4000-8000-000000000302',
      itemId: 'VF-007',
      modelId: ID_2,
      modelCode: 'MODEL-B',
      roundSeq: 1,
      softwareLabel: null,
      applyState: 'changed',
      reason: '동일한 이벤트가 두 번 기록됐습니다.',
      issueLink: 'visible',
      validationIssueId: '14470000-0000-4000-8000-000000000501',
      confirmation: { decisionId: 'd2', choice: 'confirm', classification: 'defect', version: 1, actor: { id: ACTOR_1, displayName: '' }, recordedAt: '2026-11-21T09:32:00Z' },
    });
    const row3 = makeDefect({
      requestId: '14470000-0000-4000-8000-000000000303',
      itemId: 'VF-012',
      applyState: 'unapplied',
    });

    mount(() => ok(makeResponse({ rows: [row1, row2, row3], total: 3 })));

    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));
    expect(document.body.textContent).toContain('결함 목록');
    expect(document.body.textContent).toContain('ETCH-300');
    expect(document.body.textContent).toContain('3차');
    expect(document.body.textContent).toContain('3.2.1');
    expect(document.body.textContent).toContain('적용됨');
    expect(document.body.textContent).toContain('적용 뒤 변경');
    expect(document.body.textContent).toContain('미적용');
    expect(document.body.textContent).toContain('검토자 A');
    expect(document.body.textContent).toContain('이름 확인 불가');
    expect(document.body.textContent).toContain('—');
    // #3728: the reason is plain text in its cell; the full text opens on focus (see «reason cell keyboard access»), not through a native `title`.
    expect(document.querySelector('[data-testid="vf-defects-table"]')?.textContent).toContain('두 이벤트의 순서가 명세와 다릅니다.');
    expect(document.querySelector('[title="두 이벤트의 순서가 명세와 다릅니다."]')).toBeNull();
    expect(document.querySelector('time[dateTime="2026-12-01T00:20:00Z"]')).not.toBeNull();
    expect(document.body.textContent).toContain('사람 등록 항목 열기');
  });

  it('builds Round and item links through resolveLink (item carries vfItem, Round does not, no returnTo) and falls back to plain text when target is absent', async () => {
    const host = mount(() => ok(makeResponse({ rows: [makeDefect()] })), { includeRoundMenu: true });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')];
    const roundAnchor = links.find(a => a.textContent?.includes('ETCH-300'));
    const itemAnchor = links.find(a => a.textContent?.trim() === 'VF-001');
    expect(roundAnchor).toBeDefined();
    expect(itemAnchor).toBeDefined();

    const roundUrl = new URL(roundAnchor!.getAttribute('href')!, 'http://localhost');
    expect(host.registry.matchRoute(roundUrl.pathname)).toMatchObject({
      menu: { id: 'log-model-project' },
      params: { projectId: PROJECT_1 },
    });
    expect(roundUrl.searchParams.get('round')).toBe(ROUND_1);
    expect(roundUrl.searchParams.get('stage')).toBe('validate');
    expect(roundUrl.searchParams.get('view')).toBe('verify');
    expect(roundUrl.searchParams.get('request')).toBe(REQUEST_1);
    expect(roundUrl.searchParams.get('attempt')).toBe(ATTEMPT_1);
    expect(roundUrl.searchParams.get('vfItem')).toBeNull();
    expect(roundUrl.searchParams.get('returnTo')).toBeNull();

    const itemUrl = new URL(itemAnchor!.getAttribute('href')!, 'http://localhost');
    expect(host.registry.matchRoute(itemUrl.pathname)).toMatchObject({
      menu: { id: 'log-model-project' },
      params: { projectId: PROJECT_1 },
    });
    expect(itemUrl.searchParams.get('round')).toBe(ROUND_1);
    expect(itemUrl.searchParams.get('stage')).toBe('review');
    expect(itemUrl.searchParams.get('view')).toBe('vf-review');
    expect(itemUrl.searchParams.get('request')).toBe(REQUEST_1);
    expect(itemUrl.searchParams.get('attempt')).toBe(ATTEMPT_1);
    expect(itemUrl.searchParams.get('vfItem')).toBe('VF-001');
    expect(itemUrl.searchParams.get('returnTo')).toBeNull();

    // Re-mount without log-model-project in registry → resolveLink returns kind: 'none' → plain text
    act(() => root.unmount());
    root = createRoot(container);
    mount(() => ok(makeResponse({ rows: [makeDefect()] })), { includeRoundMenu: false });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));
    expect(document.querySelectorAll('a[href]')).toHaveLength(0);

    // Re-mount with log-model-project present but lacking permission → allowed: false → plain text
    act(() => root.unmount());
    root = createRoot(container);
    mount(() => ok(makeResponse({ rows: [makeDefect()] })), { includeRoundMenu: true, roundPermission: 'console:access' });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));
    expect(document.querySelectorAll('a[href]')).toHaveLength(0);
  });

  it('uses modelCounts, keeps selected model at 0건 when omitted, and resets both cursors when model, period or order changes', async () => {
    const host = mount(q => {
      const p = q.params;
      if (p.period === '7d') {
        return ok(makeResponse({
          rows: [],
          total: 0,
          modelCounts: [{ modelId: ID_1, modelCode: 'ETCH-300', count: 1 }],
        }));
      }
      return ok(makeResponse({
        rows: [makeDefect({ itemId: p.cursor ? 'VF-002' : 'VF-001' })],
        total: 2,
        nextCursor: p.cursor ? null : 'defect-c2',
        reconfirm: {
          rows: [makeReconfirm({ itemId: p.reconfirmCursor ? 'VF-005' : 'VF-004' })],
          total: 2,
          nextCursor: p.reconfirmCursor ? null : 'reconfirm-c2',
          closedTotal: 0,
        },
      }));
    });

    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));
    // Advance both cursors to page 2
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    click(button('다음', element('[data-testid="vf-defects-reconfirm"]')));
    await waitFor(() => expect(document.body.textContent).toContain('VF-005'));
    expect(host.queries.at(-1)?.params).toMatchObject({ cursor: 'defect-c2', reconfirmCursor: 'reconfirm-c2' });

    // Select MODEL-B from modelCounts → both cursors reset
    await selectOption('모델', 'MODEL-B · 2건');
    await waitFor(() => expect(host.queries.at(-1)?.params.modelId).toBe(ID_2));
    expect(host.queries.at(-1)?.params.cursor).toBeUndefined();
    expect(host.queries.at(-1)?.params.reconfirmCursor).toBeUndefined();

    // Advance cursor again, then change period to 7d → both cursors reset and MODEL-B kept as 0건
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(host.queries.at(-1)?.params.cursor).toBe('defect-c2'));
    await selectOption('확인 기간', '최근 7일');
    await waitFor(() => expect(host.queries.at(-1)?.params.period).toBe('7d'));
    expect(host.queries.at(-1)?.params.cursor).toBeUndefined();
    expect(host.queries.at(-1)?.params.reconfirmCursor).toBeUndefined();
    expect(element('[role="combobox"][aria-label="모델"]').textContent).toContain('선택한 모델 · 0건');

    // Change back to 전체 기간, advance cursor, then change order → both cursors reset
    await selectOption('확인 기간', '전체 기간');
    await waitFor(() => expect(host.queries.at(-1)?.params.period).toBe('all'));
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(host.queries.at(-1)?.params.cursor).toBe('defect-c2'));
    await selectOption('정렬', '확인 시각 오래된 순');
    await waitFor(() => expect(host.queries.at(-1)?.params.order).toBe('oldest'));
    expect(host.queries.at(-1)?.params.cursor).toBeUndefined();
    expect(host.queries.at(-1)?.params.reconfirmCursor).toBeUndefined();
  });

  it('distinguishes repeated titles in Defects, Reconfirm, and the summary while preserving link targets', async () => {
    const otherRequest = '14470000-0000-4000-8000-000000000302';
    const title = '합성 공정 검수';
    const defects = [makeDefect({ itemId: 'signal-a', title }), makeDefect({ itemId: 'signal-b', title })];
    const reconfirm = [
      makeReconfirm({ itemId: 'signal-a', title }),
      makeReconfirm({ itemId: 'signal-a', title, requestId: otherRequest }),
    ];
    mount(() => ok(makeResponse({
      rows: defects, total: defects.length,
      reconfirm: { rows: reconfirm, total: reconfirm.length, nextCursor: null, closedTotal: 0 },
    })));

    const links = (parent: ParentNode, scope = '') => Array.from(
      parent.querySelectorAll<HTMLAnchorElement>(`${scope}a[aria-label*="합성 공정 검수"]`),
    );
    await waitFor(() => {
      const confirmed = links(element('[data-testid="vf-defects-table"]'), '[data-column="item"] ');
      const awaiting = links(element('[data-testid="vf-defects-reconfirm"]'), '[data-column="item"] ');
      const summary = links(element('[role="group"][aria-label="결함 목록"] > span'));
      for (const [found, rows] of [[confirmed, defects], [awaiting, reconfirm], [summary, reconfirm]] as const) {
        expect(found).toHaveLength(2);
        expect(new Set(found.map(link => link.getAttribute('aria-label'))).size).toBe(2);
        expect(new Set(found.map(link => link.textContent)).size).toBe(2);
        expect(found.map(link => {
          const url = new URL(link.href);
          return [url.searchParams.get('request'), url.searchParams.get('vfItem')];
        })).toEqual(rows.map(row => [row.requestId, row.itemId]));
      }
    });
  });

  it('reserves authored Defects and Reconfirm names while preserving exact destinations', async () => {
    const otherRequest = '14470000-0000-4000-8000-000000000302';
    const base = 'Seal check';
    const repeated = `${base} · ${REQUEST_1}`;
    const fixtures = [
      { itemId: 'signal-a', requestId: REQUEST_1, title: 'Seal  check' },
      { itemId: 'signal-b', requestId: REQUEST_1, title: base },
      { itemId: 'signal-c', requestId: REQUEST_1, title: `${base} · signal-a` },
      { itemId: 'signal-d', requestId: REQUEST_1, title: `${base} · signal-a · 2` },
      { itemId: 'legacy-item', requestId: REQUEST_1 },
    ];
    const reconfirm = [
      { ...fixtures[0]! },
      { ...fixtures[0]!, requestId: otherRequest, title: base },
      { ...fixtures[2]!, title: repeated },
      { ...fixtures[3]!, title: `${repeated} · 2` },
      fixtures[4]!,
    ];
    mount(() => ok(makeResponse({
      rows: fixtures.map(row => makeDefect(row)), total: fixtures.length,
      reconfirm: { rows: reconfirm.map(row => makeReconfirm(row)), total: reconfirm.length, nextCursor: null, closedTotal: 0 },
    })));

    const assertLabels = (parent: ParentNode, selector: string, rows: typeof fixtures, names: string[]) => {
      const links = Array.from(parent.querySelectorAll<HTMLAnchorElement>(selector));
      expect(links.map(link => link.textContent?.replace(/ +/g, ' '))).toEqual(names);
      expect(links.map(link => link.getAttribute('aria-label')?.replace(/ +/g, ' '))).toEqual(names.map(name => `로그 검증 항목 ${name} 열기`));
      expect(links.map(link => {
        const url = new URL(link.href);
        return [url.searchParams.get('request'), url.searchParams.get('vfItem')];
      })).toEqual(rows.map(row => [row.requestId, row.itemId]));
    };
    await waitFor(() => {
      // Same-item rows use their request qualifier; the shared item suffix is reserved for distinct VF identities.
      const expected = [`${repeated} · 3`, `${base} · ${otherRequest}`, repeated, `${repeated} · 2`, 'legacy-item'];
      assertLabels(element('[data-testid="vf-defects-table"]'), '[data-column="item"] a', fixtures,
        ['Seal check · signal-a · 3', 'Seal check · signal-b', 'Seal check · signal-a', 'Seal check · signal-a · 2', 'legacy-item']);
      assertLabels(element('[data-testid="vf-defects-reconfirm"]'), '[data-column="item"] a', reconfirm, expected);
      assertLabels(element('[role="group"][aria-label="결함 목록"] > span'), 'a', reconfirm, expected);
    });
  });

  it('reserves the shared item label before adding request counters in Defects', async () => {
    const firstRequest = 'aaaaaaaa-0000-4000-8000-000000000001';
    const secondRequest = 'bbbbbbbb-0000-4000-8000-000000000002';
    const sharedTitle = 'Seal · aaaaaaaa…';
    const rows = [
      makeDefect({ itemId: '0', requestId: firstRequest, title: 'Seal' }),
      makeDefect({ itemId: '0', requestId: secondRequest, title: 'Seal' }),
      makeDefect({ itemId: '2', requestId: firstRequest, title: sharedTitle }),
      makeDefect({ itemId: 'z', requestId: firstRequest, title: sharedTitle }),
    ];
    mount(() => ok(makeResponse({
      rows, total: rows.length,
      reconfirm: {
        rows: rows.map(({ itemId, requestId, title }) => makeReconfirm({ itemId, requestId, title })),
        total: rows.length, nextCursor: null, closedTotal: 0,
      },
    })));
    await waitFor(() => {
      const selectors = [
        '[data-testid="vf-defects-table"] [data-column="item"] a',
        '[data-testid="vf-defects-reconfirm"] [data-column="item"] a',
        '[role="group"][aria-label="결함 목록"] > span a',
      ];
      const names = [`${sharedTitle} · 3`, 'Seal · bbbbbbbb…', `${sharedTitle} · 2`, `${sharedTitle} · z`];
      for (const selector of selectors) {
        const links = [...document.querySelectorAll<HTMLAnchorElement>(selector)];
        expect(links.map(link => link.textContent)).toEqual(names);
        expect(links.map(link => link.getAttribute('aria-label'))).toEqual(names.map(name => `로그 검증 항목 ${name} 열기`));
        expect(links.map(link => {
          const params = new URL(link.href).searchParams;
          return [params.get('request'), params.get('vfItem')];
        })).toEqual(rows.map(row => [row.requestId, row.itemId]));
      }
    });
  });

  it.each([false, true])('keeps separate generated aliases for the same item when reversed=%s', async reversed => {
    const requestA = 'aaaaaaaa-0000-4000-8000-000000000001';
    const requestB = 'bbbbbbbb-0000-4000-8000-000000000002';
    const requestC = 'cccccccc-0000-4000-8000-000000000003';
    const requestD = 'dddddddd-0000-4000-8000-000000000004';
    const fixtures = [
      { requestId: requestA, itemId: '3', title: 'Seal', label: 'Seal · 3 · 4' },
      { requestId: requestB, itemId: '3', title: 'Seal · 3', label: 'Seal · 3 · 3' },
      { requestId: requestA, itemId: 'signal-b', title: 'Seal', label: 'Seal · signal-b' },
      { requestId: requestB, itemId: 'signal-c', title: 'Seal · 3', label: 'Seal · 3 · signal-c' },
      { requestId: requestC, itemId: '3', title: 'Seal · 3 · 2', label: 'Seal · 3 · 2 · cccccccc…' },
      { requestId: requestD, itemId: '3', title: 'Seal · 3 · 2', label: 'Seal · 3 · 2 · dddddddd…' },
    ];
    if (reversed) fixtures.reverse();
    const input = fixtures.map(({ requestId, itemId, title }) => ({ requestId, itemId, title }));
    mount(() => ok(makeResponse({
      rows: input.map(makeDefect), total: input.length,
      reconfirm: { rows: input.map(makeReconfirm), total: input.length, nextCursor: null, closedTotal: 0 },
    })));

    await waitFor(() => {
      for (const selector of [
        '[data-testid="vf-defects-table"] [data-column="item"] a',
        '[data-testid="vf-defects-reconfirm"] [data-column="item"] a',
        '[role="group"][aria-label="결함 목록"] > span a',
      ]) {
        const links = [...document.querySelectorAll<HTMLAnchorElement>(selector)];
        expect(links.map(link => ({
          text: link.textContent,
          name: link.getAttribute('aria-label'),
          requestId: new URL(link.href).searchParams.get('request'),
          itemId: new URL(link.href).searchParams.get('vfItem'),
        }))).toEqual(fixtures.map(({ requestId, itemId, label }) => ({
          text: label, name: `로그 검증 항목 ${label} 열기`, requestId, itemId,
        })));
      }
    });
  });

  it('renders reconfirm section with total, closedTotal, read-only closed-Round rows, and independent reconfirmCursor paging', async () => {
    const openRow = makeReconfirm({ itemId: 'VF-004', roundClosed: false });
    const closedRow = makeReconfirm({
      requestId: '14470000-0000-4000-8000-000000000399',
      itemId: 'VF-009',
      modelId: ID_2,
      modelCode: 'MODEL-B',
      roundSeq: 1,
      roundClosed: true,
    });
    const host = mount(q => ok(makeResponse({
      rows: [makeDefect()],
      total: 1,
      reconfirm: {
        rows: q.params.reconfirmCursor ? [closedRow] : [openRow],
        total: 2,
        nextCursor: q.params.reconfirmCursor ? null : 'reconfirm-page-2',
        closedTotal: 1,
      },
    })));

    await waitFor(() => expect(document.body.textContent).toContain('근거 변경으로 재확인 대기 2건'));
    const reconfirmSection = () => element('[data-testid="vf-defects-reconfirm"]');
    expect(reconfirmSection().textContent).toContain('종료된 차수 1건');
    expect(reconfirmSection().textContent).toContain('VF-004');

    click(button('다음', reconfirmSection()));
    await waitFor(() => expect(reconfirmSection().textContent).toContain('VF-009'));
    expect(reconfirmSection().textContent).toContain('읽기 전용');
    expect(host.queries.at(-1)?.params.reconfirmCursor).toBe('reconfirm-page-2');
    expect(host.queries.at(-1)?.params.cursor).toBeUndefined();
  });

  it('shows empty state without table when no confirmed defects or reconfirm rows exist', async () => {
    mount(() => ok(makeResponse({ rows: [], total: 0, modelCounts: [], reconfirm: { rows: [], total: 0, nextCursor: null, closedTotal: 0 } })));
    await waitFor(() => expect(document.body.textContent).toContain('확인된 결함이 없습니다.'));
    expect(document.querySelector('[role="table"]')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    mount(() => ({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>);
    await waitFor(() => expect(document.body.textContent).toContain('확인된 결함이 없습니다.'));
    expect(document.querySelector('[role="table"]')).toBeNull();
  });

  it('withdraws every surface on forbidden after a prior ok read until a new session reads ok', async () => {
    let denied = false;
    const host = mount(q => {
      if (denied) return forbidden;
      return ok(makeResponse({
        rows: [makeDefect({ itemId: q.params.cursor ? 'VF-002' : 'VF-001', reason: '민감 확인 사유' })],
        total: 2,
        nextCursor: q.params.cursor ? null : 'page-2',
        reconfirm: { rows: [makeReconfirm({ itemId: 'VF-004' })], total: 1, nextCursor: null, closedTotal: 0 },
      }));
    });

    await waitFor(() => expect(document.body.textContent).toContain('민감 확인 사유'));
    expect(document.body.textContent).toContain('근거 변경으로 재확인 대기 1건');

    denied = true;
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(document.body.textContent).not.toContain('민감 확인 사유');
    expect(document.body.textContent).not.toContain('VF-001');
    expect(document.body.textContent).not.toContain('VF-004');
    expect(document.body.textContent).not.toContain('ETCH-300');
    expect(document.body.textContent).not.toContain('근거 변경으로 재확인 대기');
    expect(document.body.textContent).not.toContain('확인된 결함이 없습니다.');

    // A refusal offers no Retry (SDK outcome contract); the list reads again in the session a granted right brings.
    expect(() => button('다시 시도')).toThrow('Missing button');
    denied = false;
    host.renewSession();
    await waitFor(() => expect(document.body.textContent).toContain('민감 확인 사유'));
  });

  it('never replays a cached page offline when paging back and reads afresh on reconnect', async () => {
    let revoked = false;
    const host = mount(q => {
      if (revoked) return forbidden;
      return ok(makeResponse({
        rows: [makeDefect({ itemId: q.params.cursor ? 'VF-002' : 'VF-001', reason: q.params.cursor ? '2페이지 사유' : '1페이지 사유' })],
        total: 2,
        nextCursor: q.params.cursor ? null : 'page-2',
      }));
    });

    await waitFor(() => expect(document.body.textContent).toContain('1페이지 사유'));
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(document.body.textContent).toContain('2페이지 사유'));

    revoked = true;
    network(false);
    try {
      const before = host.queries.length;
      click(button('이전', element('[data-testid="vf-defects-table"]')));
      await act(async () => { await settleQueries(); });
      expect(document.body.textContent).not.toContain('1페이지 사유');
      expect(document.body.textContent).not.toContain('2페이지 사유');
      expect(host.queries).toHaveLength(before);

      network(true);
      await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
      expect(host.queries).toHaveLength(before + 1);
      expect(document.body.textContent).not.toContain('1페이지 사유');
    } finally {
      network(true);
    }
  });

  it('restarts at page 1 with exactly one extra request and a notice on cursor_invalid, while keeping page 2 on timeout/other errors', async () => {
    let mode: 'ok' | 'timeout' | 'cursor_invalid' = 'ok';
    const host = mount(q => {
      if (q.params.cursor && mode === 'timeout') return errorResponse('client_timeout', 'timeout');
      if (q.params.cursor && mode === 'cursor_invalid') return errorResponse('cursor_invalid', 'error');
      return ok(makeResponse({
        rows: [makeDefect({ itemId: q.params.cursor ? 'VF-002' : 'VF-001' })],
        total: 2,
        nextCursor: q.params.cursor ? null : 'page-2',
      }));
    });

    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    // Timeout on page 2 keeps page 2 cursor and retries page 2
    mode = 'timeout';
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.body.textContent).not.toContain('확인된 결함이 없습니다.');
    expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2']);

    // Retry sends the same page-2 cursor
    mode = 'ok';
    click(button('다시 시도'));
    await waitFor(() => expect(document.body.textContent).toContain('VF-002'));
    expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2', 'page-2']);

    // Go back to page 1, then trigger cursor_invalid on page 2 → lands on page 1 with 1 extra request + notice
    click(button('이전', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));
    const beforeInvalid = host.queries.length;
    mode = 'cursor_invalid';
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => {
      expect(document.body.textContent).toContain('목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.');
      expect(document.body.textContent).toContain('VF-001');
    });
    expect(host.queries.slice(beforeInvalid).map(q => q.params.cursor)).toEqual(['page-2', undefined]);
  });

  it('drops prior response while refreshing instead of keeping stale data visible', async () => {
    let call = 0;
    let resolveSecond!: (value: ApiResponse<never>) => void;
    const host = mount(() => {
      call++;
      if (call === 1) return ok(makeResponse({ rows: [makeDefect({ reason: '초기 확인 사유' })] }));
      return new Promise<ApiResponse<never>>(resolve => { resolveSecond = resolve; });
    });

    await waitFor(() => expect(document.body.textContent).toContain('초기 확인 사유'));
    await act(async () => {
      await host.triggerRefresh();
      await settleQueries();
    });
    expect(host.queries).toHaveLength(2);
    expect(document.body.textContent).not.toContain('초기 확인 사유');
    expect(document.body.textContent).toContain('불러오는 중');

    await act(async () => {
      resolveSecond(ok(makeResponse({ rows: [makeDefect({ reason: '새로고침 후 사유' })] })));
      await settleQueries();
    });
    await waitFor(() => expect(document.body.textContent).toContain('새로고침 후 사유'));
  });

  it('labels a selected model only from the current response: generic 0건 label while absent, its code once a response includes it again', async () => {
    const host = mount(q => {
      if (q.params.period === '7d') {
        return ok(makeResponse({ rows: [], total: 0, modelCounts: [{ modelId: ID_1, modelCode: 'ETCH-300', count: 1 }] }));
      }
      return ok(makeResponse({ rows: [makeDefect({ itemId: q.params.modelId === ID_2 ? 'VF-007' : 'VF-001' })] }));
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    await selectOption('모델', 'MODEL-B · 2건');
    await waitFor(() => expect(document.body.textContent).toContain('VF-007'));

    await selectOption('확인 기간', '최근 7일');
    await waitFor(() => expect(host.queries.at(-1)?.params).toMatchObject({ period: '7d', modelId: ID_2 }));
    await waitFor(() => expect(document.body.textContent).toContain('확인된 결함이 없습니다.'));
    const trigger = () => element('[role="combobox"][aria-label="모델"]');
    expect(trigger().textContent).toContain('선택한 모델 · 0건');
    expect(trigger().textContent).not.toContain('MODEL-B');
    click(trigger());
    await waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(node => node.textContent?.trim());
    expect(options).toEqual(['모든 모델', '선택한 모델 · 0건', 'ETCH-300 · 1건']);
    act(() => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await waitFor(() => expect(document.querySelector('[role="option"]')).toBeNull());

    await selectOption('확인 기간', '전체 기간');
    await waitFor(() => expect(host.queries.at(-1)?.params).toMatchObject({ period: 'all', modelId: ID_2 }));
    await waitFor(() => expect(trigger().textContent).toContain('MODEL-B · 2건'));
    expect(trigger().textContent).not.toContain('선택한 모델');
  });

  it('shows the cursor-reset notice only with the first page answer, not while that page loads', async () => {
    let resolveFirst: ((value: ApiResponse<never>) => void) | null = null;
    let invalid = false;
    const page = (cursor: unknown) => ok(makeResponse({
      rows: [makeDefect({ itemId: cursor ? 'VF-002' : 'VF-001' })],
      total: 2,
      nextCursor: cursor ? null : 'page-2',
    }));
    const host = mount(q => {
      if (q.params.cursor && invalid) return errorResponse('cursor_invalid', 'error');
      if (!q.params.cursor && invalid) return new Promise<ApiResponse<never>>(resolve => { resolveFirst = resolve; });
      return page(q.params.cursor);
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    invalid = true;
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2', undefined]));
    expect(document.body.textContent).toContain('불러오는 중');
    expect(document.body.textContent).not.toContain('목록 기준이 바뀌어');

    await act(async () => {
      resolveFirst!(page(undefined));
      await settleQueries();
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.');
      expect(document.body.textContent).toContain('VF-001');
    });
  });

  it('shows only the error and same-page retry when the first page after cursor_invalid fails, then the notice with its answer', async () => {
    let mode: 'ok' | 'invalid' | 'firstFails' = 'ok';
    const host = mount(q => {
      if (q.params.cursor && mode !== 'ok') return errorResponse('cursor_invalid', 'error');
      if (!q.params.cursor && mode === 'firstFails') return errorResponse('client_timeout', 'timeout');
      return ok(makeResponse({
        rows: [makeDefect({ itemId: q.params.cursor ? 'VF-002' : 'VF-001' })],
        total: 2,
        nextCursor: q.params.cursor ? null : 'page-2',
      }));
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    mode = 'firstFails';
    click(button('다음', element('[data-testid="vf-defects-table"]')));
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.body.textContent).not.toContain('목록 기준이 바뀌어');
    expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2', undefined]);

    mode = 'ok';
    click(button('다시 시도'));
    await waitFor(() => {
      expect(document.body.textContent).toContain('목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.');
      expect(document.body.textContent).toContain('VF-001');
    });
    expect(host.queries.map(q => q.params.cursor)).toEqual([undefined, 'page-2', undefined, undefined]);
  });

  it('hides every protected surface when a same-page invalidation pauses offline and shows the denied state on reconnect', async () => {
    let revoked = false;
    const host = mount(() => (revoked ? forbidden : ok(makeResponse({
      rows: [makeDefect({ reason: '오프라인 보호 사유', confirmation: { decisionId: 'd1', choice: 'confirm', classification: 'defect', version: 1, actor: { id: ACTOR_1, displayName: '보호 확인자' }, recordedAt: '2026-12-01T00:20:00Z' } })],
      total: 7,
      reconfirm: { rows: [makeReconfirm({ itemId: 'VF-004', reason: '재확인 보호 사유' })], total: 3, nextCursor: null, closedTotal: 1 },
    }))));

    await waitFor(() => expect(document.body.textContent).toContain('오프라인 보호 사유'));
    expect(document.body.textContent).toContain('보호 확인자');
    expect(document.body.textContent).toContain('7건 · 1페이지');
    expect(document.body.textContent).toContain('근거 변경으로 재확인 대기 3건');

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
      expect(text).not.toContain('오프라인 보호 사유');
      expect(text).not.toContain('재확인 보호 사유');
      expect(text).not.toContain('보호 확인자');
      expect(text).not.toContain('ETCH-300');
      expect(text).not.toContain('7건');
      expect(text).not.toContain('근거 변경으로 재확인 대기');
      expect(text).not.toContain('종료된 차수');
      expect(text).not.toContain('VF-004');
      const modelSelect = document.querySelector('[role="combobox"][aria-label="모델"]');
      expect(modelSelect).not.toBeNull();
      expect(modelSelect?.textContent ?? '').not.toContain('ETCH-300');
      expect(modelSelect?.textContent ?? '').not.toContain('7건');

      network(true);
      await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
      expect(host.queries).toHaveLength(before + 1);
      expect(document.body.textContent).not.toContain('오프라인 보호 사유');
    } finally {
      network(true);
    }
  });
});

// #3728: the reason cell was `truncate` + `title`, which a keyboard cannot open. The SDK's `longText` cell stops Tab when the text is clipped and shows all of it on focus.
describe('reason cell keyboard access (#3728)', () => {
  const REASONS = { confirmed: '확인 사유가 열 너비를 넘게 길어도 키보드로 끝까지 읽을 수 있어야 합니다', reconfirm: '재확인 대기 사유가 열 너비를 넘게 길어도 키보드로 끝까지 읽을 수 있어야 합니다' };
  // Each table's own reason cell is checked in its own table, so one column falling back to `truncate` + `title` fails alone.
  it.each([
    ['confirmed defects', '[data-testid="vf-defects-table"]', REASONS.confirmed],
    ['reconfirm waiting', '[data-testid="vf-defects-reconfirm"]', REASONS.reconfirm],
  ] as const)('stops Tab on a clipped reason in the %s table and shows the whole text on focus', async (_name, scope, REASON) => {
    const scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.tagName === 'SPAN' && this.textContent === REASON ? 400 : 0;
    });
    try {
      mount(() => ok(makeResponse({ rows: [makeDefect({ itemId: 'VF-001', reason: REASONS.confirmed })], total: 1, reconfirm: { rows: [makeReconfirm({ itemId: 'VF-004', reason: REASONS.reconfirm })], total: 1, nextCursor: null, closedTotal: 0 } })));
      await waitFor(() => expect(document.body.textContent).toContain('VF-004'));
      const cell = [...document.querySelectorAll<HTMLElement>(`${scope} span`)].find(node => node.textContent === REASON);
      if (!cell) throw new Error('Missing reason cell');
      expect(cell.tabIndex).toBe(0);
      act(() => cell.focus());
      await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(REASON));
    } finally {
      scrollWidth.mockRestore();
    }
  });
});

it.each(['', ACTOR_1, 'synthetic-actor-id'])('normalizes the defect verifier and previous decider for %j', async displayName => {
  const actor = { id: displayName === 'synthetic-actor-id' ? displayName : ACTOR_1, displayName };
  mount(() => ok(makeResponse({
    rows: [makeDefect({ confirmation: { ...makeDefect().confirmation, actor } })],
    reconfirm: { rows: [makeReconfirm({ previousDecision: { ...makeReconfirm().previousDecision, actor } })], total: 1, nextCursor: null, closedTotal: 0 },
  })));
  await waitFor(() => expect(document.body.textContent).toContain('VF-004'));
  expect(document.body.textContent?.match(/이름 확인 불가/g)).toHaveLength(2);
});

describe('focus continuity across reads (#4819)', () => {
  it.each([
    ['model', '모델', 'MODEL-B · 2건'],
    ['period', '확인 기간', '최근 7일'],
    ['sort', '정렬', '확인 시각 오래된 순'],
  ] as const)('keeps focus on the %s select while loading and after settling', async (_name, ariaLabel, optionText) => {
    let resolveNext: ((value: ApiResponse<never>) => void) | null = null;
    let call = 0;
    mount(() => {
      call++;
      if (call === 1) return ok(makeResponse());
      return new Promise<ApiResponse<never>>(resolve => { resolveNext = resolve; });
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const trigger = element(`[role="combobox"][aria-label="${ariaLabel}"]`);
    act(() => trigger.focus());
    expect(document.activeElement).toBe(trigger);

    await selectOption(ariaLabel, optionText);
    await waitFor(() => expect(resolveNext).not.toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(document.body.textContent).not.toContain('VF-001');

    await act(async () => {
      resolveNext!(ok(makeResponse({ rows: [makeDefect({ itemId: 'VF-009' })] })));
      await settleQueries();
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-009'));
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps focus on the period select when a filter settles to filtered zero-result or error', async () => {
    let mode: 'rows' | 'empty' | 'error' = 'rows';
    mount(() => {
      if (mode === 'empty') return ok(makeResponse({ rows: [], total: 0 }));
      if (mode === 'error') return errorResponse('client_timeout', 'timeout');
      return ok(makeResponse());
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const trigger = element('[role="combobox"][aria-label="확인 기간"]');
    act(() => trigger.focus());

    mode = 'empty';
    await selectOption('확인 기간', '최근 7일');
    await waitFor(() => expect(document.body.textContent).toContain('확인된 결함이 없습니다.'));
    expect(document.activeElement).toBe(trigger);

    mode = 'error';
    await selectOption('확인 기간', '최근 30일');
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.querySelector('[data-testid="vf-defects-table"]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[role="region"][tabindex="-1"]')));
  });

  it('does not steal focus moved elsewhere while a filter read is in flight', async () => {
    let resolveNext: ((value: ApiResponse<never>) => void) | null = null;
    let call = 0;
    mount(() => {
      call++;
      if (call === 1) return ok(makeResponse());
      return new Promise<ApiResponse<never>>(resolve => { resolveNext = resolve; });
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const period = element('[role="combobox"][aria-label="확인 기간"]');
    const sort = element('[role="combobox"][aria-label="정렬"]');
    act(() => period.focus());
    await selectOption('확인 기간', '최근 7일');
    await waitFor(() => expect(resolveNext).not.toBeNull());

    act(() => sort.focus());
    expect(document.activeElement).toBe(sort);

    await act(async () => {
      resolveNext!(ok(makeResponse({ rows: [makeDefect({ itemId: 'VF-010' })] })));
      await settleQueries();
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-010'));
    expect(document.activeElement).toBe(sort);
  });

  it('shows loading state rather than an empty table on first load', async () => {
    let resolveFirst!: (value: ApiResponse<never>) => void;
    mount(() => new Promise<ApiResponse<never>>(resolve => { resolveFirst = resolve; }));
    await waitFor(() => expect(document.body.textContent).toContain('불러오는 중'));
    expect(document.body.textContent).not.toContain('확인된 결함이 없습니다.');
    expect(document.body.textContent).not.toContain('표시할 데이터가 없습니다');

    await act(async () => {
      resolveFirst(ok(makeResponse()));
      await settleQueries();
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));
  });

  it('draws no table on list read failure and focuses the defects region (#4819)', async () => {
    let fail = false;
    mount(() => (fail ? errorResponse('client_timeout', 'timeout') : ok(makeResponse())));
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    fail = true;
    const sort = element('[role="combobox"][aria-label="정렬"]');
    act(() => sort.focus());
    await selectOption('정렬', '확인 시각 오래된 순');
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.querySelector('[data-testid="vf-defects-table"]')).toBeNull();
    expect(document.body.textContent).not.toContain('표시할 데이터가 없습니다');
    expect(document.body.textContent).not.toContain('확인된 결함이 없습니다.');
    expect(document.body.textContent).not.toContain('VF-001');
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[role="region"][tabindex="-1"]')));
  });

  it('removes former defect text on failure, refusal, and permission change and focuses region on unfiltered empty (#4819-R)', async () => {
    let mode: 'ok' | 'error' | 'forbidden' | 'empty' = 'ok';
    const harness = mount(() => {
      if (mode === 'error') return errorResponse('timeout', 'timeout');
      if (mode === 'forbidden') return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' } as unknown as ApiResponse<never>;
      if (mode === 'empty') return ok(makeResponse({ rows: [], total: 0 }));
      return ok(makeResponse({ rows: [makeDefect({ itemId: 'VF-SECRET-99' })], total: 1 }));
    });
    await waitFor(() => expect(document.body.textContent).toContain('VF-SECRET-99'));
    const region = element('[role="region"][tabindex="-1"]');

    // 1. Failure: removes former text and draws no table.
    mode = 'error';
    await selectOption('정렬', '확인 시각 오래된 순');
    await waitFor(() => expect(document.body.textContent).toContain('조회 시간이 초과되었습니다'));
    expect(document.body.textContent).not.toContain('VF-SECRET-99');
    expect(document.querySelector('[data-testid="vf-defects-table"]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(region));

    // Recover, then refusal (forbidden): removes former text.
    mode = 'ok';
    act(() => { element('button', region).click(); });
    await waitFor(() => expect(document.body.textContent).toContain('VF-SECRET-99'));
    mode = 'forbidden';
    await selectOption('정렬', '확인 시각 최신순');
    await waitFor(() => expect(document.body.textContent).not.toContain('VF-SECRET-99'));
    expect(document.querySelector('[data-testid="vf-defects-table"]')).toBeNull();

    // Recover, then unfiltered empty after sort/period change -> focuses region.
    mode = 'ok';
    harness.renewSession();
    await waitFor(() => expect(document.body.textContent).toContain('VF-SECRET-99'));
    mode = 'empty';
    const sort = element('[role="combobox"][aria-label="정렬"]');
    act(() => sort.focus());
    await selectOption('정렬', '확인 시각 오래된 순');
    await waitFor(() => expect(document.body.textContent).toContain('확인된 결함이 없습니다.'));
    expect(document.body.textContent).not.toContain('VF-SECRET-99');
    await waitFor(() => expect(document.activeElement).toBe(region));

    // Permission change (session loses permission): removes former text.
    mode = 'ok';
    harness.renewSession();
    await waitFor(() => expect(document.body.textContent).toContain('VF-SECRET-99'));
    mode = 'forbidden';
    harness.renewSession([]);
    await waitFor(() => expect(document.body.textContent).not.toContain('VF-SECRET-99'));
  });

  it('keeps focus on the sort select when picking a sort while offline', async () => {
    mount(() => ok(makeResponse()));
    await waitFor(() => expect(document.body.textContent).toContain('VF-001'));

    const sort = element('[role="combobox"][aria-label="정렬"]');
    network(false);
    try {
      act(() => sort.focus());
      expect(document.activeElement).toBe(sort);
      await selectOption('정렬', '확인 시각 오래된 순');
      await act(async () => { await settleQueries(); });
      expect(document.activeElement).toBe(sort);
    } finally {
      network(true);
    }
  });
});
