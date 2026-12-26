// InboxRoute.test.tsx — unit tests for InboxScreen (C9 of Slice 3 #20, bridge-safe in #761 i).
//
// Strategy: mount InboxScreen under a HostSeamProvider whose search is `searchState` and whose
// navigate is a spy taking the complete feature href and the replace flag. The detail the
// host renders for the selected VOC is a stub.
// Asserting:
//   - 3 mocked VocList rows render
//   - clicking a row navigates to an href carrying `selected`
//   - the host's detail is rendered when `selected` is set

import { ApiError } from '../../../../lib/api/types';
import { LIST_SEARCH_PLACEHOLDER } from '../../../../lib/copy/list-search';
import * as workspaceActors from '../../../../lib/cross-system/useWorkspaceActors';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { listVocsQuerySchema } from '@ap/feature-shared';
import { Button, DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UseVocListPagesModule from '../../hooks/useVocListPages';

// ── Mocks ─────────────────────────────────────────────────────────────────────

const navigateMock = vi.fn();
let searchState: Record<string, unknown> = {};
const apiClientMock = vi.hoisted(() => vi.fn());
const openRequestAccessMock = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));

vi.mock('../../../../components/request-access-button', () => ({
  RequestAccessButton: ({
    capability,
    managedSystemId,
    returnRouteIntent,
    renderTrigger,
  }: {
    capability: string;
    managedSystemId?: string;
    returnRouteIntent: string;
    renderTrigger?: (open: () => void, panel: { requestAction: React.ReactNode }) => React.ReactNode;
  }) => (
    <div
      data-testid="request-access-flow"
      data-capability={capability}
      data-managed-system-id={managedSystemId}
      data-return-route-intent={returnRouteIntent}
    >
      {renderTrigger !== undefined ? (
        renderTrigger(openRequestAccessMock, {
          requestAction: <Button type="button" size="sm" variant="primary" onClick={openRequestAccessMock}>권한 요청</Button>,
        })
      ) : (
        <button type="button" data-testid="request-access">
          {capability}
        </button>
      )}
    </div>
  ),
}));

vi.mock('../../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/api')>();
  return { ...actual, apiClient: apiClientMock };
});

// useVocList imports the client module directly (bridge-safe graph, #654), not the barrel mocked above.
vi.mock('../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/client')>()),
  apiClient: apiClientMock,
}));

// ── Stub useVocListPages ────────────────────────────────────────────────────────────

const MOCK_VOC_ITEMS = [
  {
    id: '00000000-0000-0000-0000-000000000001',
    display_id: 'VOC-001',
    title: '피드백 1',
    primary_managed_system_id: 'aaaaaaaa-0000-4000-8000-000000000001',
    analytics_area_id: null,
    reporter_id: 'u1',
    owner_user_id: null,
    owner_team_id: null,
    severity: 'high' as const,
    reporter_facing_status: 'received' as const,
    triage_state: 'untriaged' as const,
    source_context: 'direct_use' as const,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    similar_count: 0,
    attachment_count: 0,
  },
  {
    id: '00000000-0000-0000-0000-000000000002',
    display_id: 'VOC-002',
    title: '피드백 2',
    primary_managed_system_id: 'aaaaaaaa-0000-4000-8000-000000000001',
    analytics_area_id: null,
    reporter_id: 'u2',
    owner_user_id: null,
    owner_team_id: null,
    severity: 'low' as const,
    reporter_facing_status: 'reviewing' as const,
    triage_state: 'untriaged' as const,
    source_context: 'proxy_report' as const,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    similar_count: 0,
    attachment_count: 0,
  },
  {
    id: '00000000-0000-0000-0000-000000000003',
    display_id: 'VOC-003',
    title: '피드백 3',
    primary_managed_system_id: 'aaaaaaaa-0000-4000-8000-000000000002',
    analytics_area_id: null,
    reporter_id: 'u3',
    owner_user_id: null,
    owner_team_id: null,
    severity: null,
    reporter_facing_status: 'assigned' as const,
    triage_state: 'triaged' as const,
    source_context: 'stakeholder_request' as const,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    similar_count: 0,
    attachment_count: 0,
  },
];

const useVocListMock = vi.hoisted(() => vi.fn());

vi.mock('../../hooks/useVocListPages', () => ({
  useVocListPages: useVocListMock,
}));

/** An infinite-query-shaped result for the stubbed pages hook. */
function pagesResult(
  items: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    data: { pages: [{ items, page: { has_more: false } }], pageParams: [undefined] },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: vi.fn(),
    ...extra,
  };
}

// The Area control has its own route-level suite (InboxRoute.paging-area.test.tsx);
// this file's react-query stub returns an items-shaped object for every useQuery.
vi.mock('../../components/VocAreaFilterSelect', () => ({ VocAreaFilterSelect: () => null }));

// ── The host's detail stub ───────────────────────────────────────────────────

function DetailStub({
  vocId,
  managedSystemId,
  onClose,
}: {
  vocId: string;
  managedSystemId?: string | undefined;
  onClose: () => void;
}) {
  useEffect(() => {
    if (managedSystemId !== undefined && managedSystemId !== 'aaaaaaaa-0000-4000-8000-000000000001') onClose();
  }, [managedSystemId, onClose]);

  return (
    <div
      data-testid="voc-detail-panel-stub"
      data-managed-system-id={managedSystemId}
      data-voc-id={vocId}
    >
      <button type="button" onClick={onClose}>
        닫기
      </button>
    </div>
  );
}

// ── Stub VocList to use real component but mock managed-systems query ─────────

// VocList imports useQuery for managed-systems — stub @tanstack/react-query
const stubQueryClient = {
  getQueryCache: () => ({ find: () => undefined, findAll: () => [], get: () => undefined, remove: () => undefined }),
};
vi.mock('@tanstack/react-query', () => ({
  // The real useVocListPages imports these. Its placeholder data is not exercised here.
  hashKey: (key: unknown) => JSON.stringify(key),
  notifyManager: { batch: <T,>(fn: () => T) => fn() },
  useQueryClient: () => stubQueryClient,
  useInfiniteQuery: (options: {
    queryKey?: readonly unknown[];
    queryFn?: (context: {
      signal: AbortSignal;
      pageParam: string | undefined;
      queryKey: readonly unknown[];
    }) => Promise<unknown>;
  }) => {
    if (options.queryKey?.[0] === 'vocs' && options.queryFn) {
      void options.queryFn({ signal: new AbortController().signal, pageParam: undefined, queryKey: options.queryKey });
    }
    return {
      data: { pages: [{ items: [], page: { has_more: false } }], pageParams: [undefined] },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      hasNextPage: false,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      fetchNextPage: vi.fn(),
    };
  },
  useQuery: () => {
    return { data: { items: [] }, isLoading: false, error: null, refetch: vi.fn() };
  },
}));

// ── Test harness ──────────────────────────────────────────────────────────────

import { validateVocSearch } from '../voc-search';
import { SEARCH_DEBOUNCE_MS, SEARCH_HANGUL_DEBOUNCE_MS } from '../../../../lib/forms/search-debounce';
import { InboxScreen } from '../InboxScreen';

// One object per `searchState` value, like a real host's one per navigation: the screen drops its
// pending-write fold whenever the object changes.
let hostSearchCache: { from: Record<string, unknown>; search: Record<string, string> } | undefined;
function hostSearchFor(state: Record<string, unknown>): Record<string, string> {
  if (hostSearchCache?.from !== state) {
    hostSearchCache = {
      from: state,
      search: Object.fromEntries(
        Object.entries(state).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      ),
    };
  }
  return hostSearchCache.search;
}

const TEST_SEAM: HostSeam = {
  canLink: () => true,
  Link: ({ to, children, className }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  notifyError: () => {},
  notifySuccess: () => {},
  useNavigate: () => navigateMock,
  useSearch: () => hostSearchFor(searchState),
};

// ListShell forwards the detail to AppFrame's slot; the harness hosts it like the app does.
function DetailPanelSlotHost() {
  const { ref } = useDetailPanelSlotHost();
  return <div ref={ref} />;
}

function InboxTestHarness({ view }: { view: 'inbox' | 'my' }) {
  return (
    <HostSeamProvider value={TEST_SEAM}>
      <DetailPanelSlotProvider>
        <InboxScreen
          view={view}
          renderDetail={(vocId, { managedSystemId, onClose }) => (
            <DetailStub vocId={vocId} managedSystemId={managedSystemId} onClose={onClose} />
          )}
        />
        <DetailPanelSlotHost />
      </DetailPanelSlotProvider>
    </HostSeamProvider>
  );
}

/** One seam navigation: the feature href split into its path and (raw string) search, and the replace flag. */
function navigationOf([href, options]: [string, { replace?: boolean } | undefined]) {
  const url = new URL(href, 'http://platform.local');
  return {
    to: url.pathname,
    search: Object.fromEntries(url.searchParams) as Record<string, string>,
    replace: options?.replace === true,
  };
}
function navigations() {
  return navigateMock.mock.calls.map((call) =>
    navigationOf(call as [string, { replace?: boolean } | undefined]),
  );
}
function lastNav() {
  const calls = navigations();
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1] as ReturnType<typeof navigationOf>;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('InboxScreen', () => {
  beforeEach(() => {
    searchState = {};
    navigateMock.mockClear();
    apiClientMock.mockReset();
    openRequestAccessMock.mockReset();
    apiClientMock.mockResolvedValue({ data: { items: [] } });
    useVocListMock.mockReturnValue(pagesResult(MOCK_VOC_ITEMS));
  });

  it.each(['my', 'inbox'] as const)('%s only exposes permitted severity controls', (view) => {
    render(<InboxTestHarness view={view} />);
    const high = screen.queryAllByRole('tab', { name: /^높음/ });
    expect(high).toHaveLength(view === 'my' ? 0 : 1);
    fireEvent.click(screen.getByRole('button', { name: /정렬/ }));
    if (view === 'my') {
      expect(screen.queryByText('심각도 높은순')).not.toBeInTheDocument();
      expect(screen.queryByText('심각도 낮은순')).not.toBeInTheDocument();
    } else {
      expect(screen.getByText('심각도 높은순')).toBeInTheDocument();
      expect(screen.getByText('심각도 낮은순')).toBeInTheDocument();
    }
  });

  it.each(['my', 'inbox'] as const)('%s severity filter follows the list perspective', (view) => {
    searchState = { 'filter.severity': 'high' };
    render(<InboxTestHarness view={view} />);
    fireEvent.click(screen.getByRole('button', { name: /^필터/ }));
    if (view === 'my') {
      expect(screen.queryByText('심각도')).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: '높음' })).not.toBeInTheDocument();
    } else {
      expect(screen.getByText('심각도')).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: '높음' })).toBeChecked();
    }
  });

  it.each(['high', 'high-no-link'] as const)(
    'restores My VOC with a stale severity sort and %s tab using safe defaults',
    async (tab) => {
      const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
        '../../hooks/useVocListPages',
      );
      useVocListMock.mockImplementation(useVocListPages);
      searchState = { view: 'my', sort: 'severity:desc', tab, 'filter.severity': 'high' };
      render(<InboxTestHarness view="my" />);
      await waitFor(() => expect(apiClientMock).toHaveBeenCalled());
      for (const [method, url] of apiClientMock.mock.calls) {
        if (method !== 'GET' || !String(url).startsWith('/vocs?')) continue;
        const params = new URL(String(url), 'http://localhost').searchParams;
        expect(params.get('sort')).toBe('created_at:desc');
        expect(params.has('tab')).toBe(false);
        expect(params.has('filter.severity')).toBe(false);
        expect(listVocsQuerySchema.safeParse(Object.fromEntries(params)).success).toBe(true);
      }
      const navigation = navigations().find((navigation) => navigation.replace);
      expect(navigation?.search).toEqual({ view: 'my' });
    },
  );

  it('keeps Inbox severity sorting and tabs when restoring a URL', () => {
    searchState = { view: 'inbox', sort: 'severity:desc', tab: 'high' };
    render(<InboxTestHarness view="inbox" />);
    expect(useVocListMock).toHaveBeenCalledWith(
      expect.objectContaining({ sort: 'severity:desc', tab: 'high' }),
    );
  });

  it('forwards filter.analytics_area=unset from inbox search to the fetch URL', async () => {
    const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
      '../../hooks/useVocListPages',
    );
    useVocListMock.mockImplementation(useVocListPages);
    searchState = validateVocSearch({ view: 'inbox', 'filter.analytics_area': 'unset' });

    render(<InboxTestHarness view="inbox" />);

    await waitFor(() => {
      const requestUrl = apiClientMock.mock.calls.find(([method]) => method === 'GET')?.[1];
      expect(requestUrl).toEqual(expect.any(String));
      if (typeof requestUrl !== 'string') return;

      const query = new URL(requestUrl, 'http://localhost').searchParams;
      expect(query.get('filter.analytics_area')).toBe('unset');
      expect(query.has('tab')).toBe(false);
      expect(screen.getByRole('tab', { name: '미분류' })).toHaveAttribute('aria-selected', 'false');
    });
  });

  it.each(['11111111-1111-4111-8111-111111111111', 'unset'])(
    'forwards Area %s and removes only the Area key',
    async (area) => {
      const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
        '../../hooks/useVocListPages',
      );
      useVocListMock.mockImplementation(useVocListPages);
      searchState = {
        view: 'inbox',
        managedSystem: 'all',
        tab: 'no-task',
        'filter.analytics_area': area,
      };
      render(<InboxTestHarness view="inbox" />);
      await waitFor(() => {
        const request = apiClientMock.mock.calls.find(([method]) => method === 'GET')?.[1];
        expect(typeof request).toBe('string');
        const query = listVocsQuerySchema.parse(
          Object.fromEntries(new URL(request, 'http://localhost').searchParams),
        );
        expect(query['filter.analytics_area']).toBe(area);
        expect(query.tab).toBe('no-task');
      });
      const label = area === 'unset' ? '분석 영역: 미지정' : '분석 영역: 선택한 영역';
      fireEvent.click(screen.getByRole('button', { name: `${label} 필터 제거` }));
      const navigation = lastNav();
      expect(navigation.search).toEqual({
        view: 'inbox',
        managedSystem: 'all',
        tab: 'no-task',
      });
      fireEvent.click(screen.getByRole('button', { name: '필터 초기화' }));
      expect(lastNav().search).toEqual({
        view: 'inbox',
        managedSystem: 'all',
        tab: 'no-task',
      });
    },
  );

  it('UUID Area without a tab fetches the full non-archived Inbox', async () => {
    const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
      '../../hooks/useVocListPages',
    );
    useVocListMock.mockImplementation(useVocListPages);
    const area = '11111111-1111-4111-8111-111111111111';
    searchState = { view: 'inbox', 'filter.analytics_area': area };
    render(<InboxTestHarness view="inbox" />);
    await waitFor(() => {
      const request = apiClientMock.mock.calls.find(([method]) => method === 'GET')?.[1];
      const query = listVocsQuerySchema.parse(
        Object.fromEntries(new URL(request, 'http://localhost').searchParams),
      );
      expect(query['filter.analytics_area']).toBe(area);
      expect(query.tab).toBeUndefined();
    });
    expect(screen.getByRole('tab', { name: '미분류' })).toHaveAttribute('aria-selected', 'false');
  });

  it.each([
    ['11111111-1111-4111-8111-111111111111', '분석 영역: 선택한 영역'],
    ['unset', '분석 영역: 미지정'],
  ])(
    'shows filtered-empty Inbox copy for Area %s with a single reset control',
    async (area, label) => {
      useVocListMock.mockReturnValue(pagesResult([]));
      searchState = { view: 'inbox', 'filter.analytics_area': area };
      render(<InboxTestHarness view="inbox" />);

      expect(await screen.findByText('현재 조건에 맞는 VOC가 없습니다')).toBeInTheDocument();
      expect(screen.getByText(`${label} 조건으로 표시 중입니다.`)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+ 새 VOC 작성' })).not.toBeInTheDocument();
      expect(screen.queryByText('큐가 비었습니다')).not.toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: '필터 초기화' })).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: '필터 초기화' }));
      expect(lastNav().search).toEqual({ view: 'inbox' });
    },
  );

  it('renders 3 VocList rows for inbox view', async () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    await waitFor(() => {
      expect(screen.getByText('피드백 1')).toBeInTheDocument();
      expect(screen.getByText('피드백 2')).toBeInTheDocument();
      expect(screen.getByText('피드백 3')).toBeInTheDocument();
    });
  });

  it('pairs the Inbox identity roles with full person names and the unassigned status', () => {
    const ownerName = 'A very long assignee name that exceeds its Inbox column';
    const reporterName = '박서연';
    const actors = vi.spyOn(workspaceActors, 'useWorkspaceActors').mockReturnValue({
      actors: [
        { id: 'owner', display_name: ownerName, email: '', role_level: 'developer', actor_type: 'internal_member' },
        { id: 'u1', display_name: reporterName, email: '', role_level: 'user', actor_type: 'internal_member' },
      ],
      isPending: false,
    } as workspaceActors.UseWorkspaceActorsResult);
    try {
      const [assigned, unassigned] = MOCK_VOC_ITEMS;
      useVocListMock.mockReturnValue(pagesResult([
        { ...assigned, owner_user_id: 'owner' },
        { ...unassigned, reporter_id: 'u1' },
      ]));
      render(<InboxTestHarness view="inbox" />);

      const assignedRow = within(screen.getByRole('row', { name: /VOC-001/ }));
      expect(assignedRow.getAllByRole('term').map((term) => term.textContent)).toEqual(['담당자', '신고자']);
      const owner = assignedRow.getByTitle(ownerName);
      const reporter = assignedRow.getByTitle(reporterName);
      expect(owner).toHaveTextContent(ownerName);
      expect(owner.previousElementSibling).toHaveTextContent('담당자');
      expect(reporter).toHaveTextContent(reporterName);
      expect(reporter.previousElementSibling).toHaveTextContent('신고자');

      const unassignedRow = within(screen.getByRole('row', { name: /VOC-002/ }));
      expect(unassignedRow.getAllByRole('term').map((term) => term.textContent)).toEqual(['담당자', '신고자']);
      expect(unassignedRow.getByText('담당자 없음')).toBeVisible();
      expect(unassignedRow.getByText(reporterName)).toBeVisible();
    } finally {
      actors.mockRestore();
    }
  });

  it.each([
    { isPending: true, expected: '…' },
    { isPending: false, expected: '이름 확인 불가' },
  ])('shows both Inbox person fallbacks when actor resolution is pending=$isPending', ({ isPending, expected }) => {
    const actors = vi.spyOn(workspaceActors, 'useWorkspaceActors').mockReturnValue({
      actors: undefined,
      isPending,
    } as workspaceActors.UseWorkspaceActorsResult);
    try {
      useVocListMock.mockReturnValue(pagesResult([{ ...MOCK_VOC_ITEMS[0], owner_user_id: 'missing-owner' }]));
      render(<InboxTestHarness view="inbox" />);

      const row = within(screen.getByRole('row', { name: /VOC-001/ }));
      expect(row.getAllByText(expected)).toHaveLength(2);
      expect(row.queryByText('담당자 없음')).not.toBeInTheDocument();
    } finally {
      actors.mockRestore();
    }
  });

  it('keeps the identity columns out of My VOCs', () => {
    render(<InboxTestHarness view="my" />);

    const row = within(screen.getByRole('row', { name: /VOC-001/ }));
    expect(row.queryByText('담당자')).not.toBeInTheDocument();
    expect(row.queryByText('신고자')).not.toBeInTheDocument();
    expect(row.queryByText('담당자 없음')).not.toBeInTheDocument();
  });

  it('renders prototype inbox tab icons and native tips without synthetic counts', () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    const expectedTips: Array<[string, string]> = [
      ['미분류', '아직 분류되지 않은 VOC'],
      ['높음', '높음 · 심각 심각도'],
      ['미배정', '담당자 미지정'],
    ];
    for (const [label, tip] of expectedTips) {
      const tab = screen.getByRole('tab', { name: label });
      expect(tab).toHaveAttribute('title', tip);
      expect(tab.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(tab).not.toHaveTextContent(/\d/);
    }

    // The other three live in the 「더보기」 menu with the same tips and no counts.
    const more = screen.getByRole('button', { name: /^더보기/ });
    expect(more).toHaveTextContent('3');
    fireEvent.keyDown(more, { key: 'Enter' });
    const hiddenTips: Array<[string, string | null]> = [
      ['연결 없음', 'Finding / Task 연결 없음'],
      ['높음 · 연결 없음', '높음 이상인데 Finding / Task 연결 없음'],
      ['Task 없음', null],
    ];
    for (const [label, tip] of hiddenTips) {
      const item = screen.getByRole('menuitem', { name: label });
      if (tip === null) expect(item).not.toHaveAttribute('title');
      else expect(item).toHaveAttribute('title', tip);
      expect(item.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(item).not.toHaveTextContent(/\d/);
    }
  });

  it('keeps the selected inbox tab in URL state', () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    fireEvent.mouseDown(screen.getByRole('tab', { name: '높음' }));

    const navigation = lastNav();
    expect(navigation.to).toBe('/vocs');
    expect(navigation.search).toEqual({ view: 'inbox', tab: 'high' });
  });

  it('renders 3 VocList rows for my view', async () => {
    searchState = { view: 'my' };
    render(<InboxTestHarness view="my" />);

    await waitFor(() => {
      expect(screen.getByText('피드백 1')).toBeInTheDocument();
      expect(screen.getByText('피드백 2')).toBeInTheDocument();
      expect(screen.getByText('피드백 3')).toBeInTheDocument();
    });
  });

  it('opens VOC creation when the 내 VOC empty-state button is clicked', () => {
    searchState = { view: 'my' };
    useVocListMock.mockReturnValue(pagesResult([]));
    render(<InboxTestHarness view="my" />);

    fireEvent.click(screen.getByRole('button', { name: '+ 새 VOC 작성' }));

    const navigation = lastNav();
    expect(navigation.to).toBe('/vocs');
    expect(navigation.search).toEqual({ view: 'my', action: 'create' });
  });

  it('clicking a row calls navigate with selected param', async () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    await waitFor(() => {
      expect(screen.getByText('피드백 1')).toBeInTheDocument();
    });

    // VocRow emits click on the row element. Find the first row.
    const row = screen.getAllByRole('row')[0];
    if (row) {
      fireEvent.click(row);
    } else {
      // Fallback: click the title text directly (VocRow may use different role)
      fireEvent.click(screen.getByText('피드백 1'));
    }

    expect(navigateMock).toHaveBeenCalled();
    const [callArg] = navigations();
    expect(callArg?.to).toBe('/vocs');
    expect(callArg?.search).toHaveProperty('selected');
  });

  it('mounts VocDetailPanel when selected is set in URL', async () => {
    searchState = {
      view: 'inbox',
      selected: '00000000-0000-0000-0000-000000000001',
    };
    render(<InboxTestHarness view="inbox" />);

    await waitFor(() => {
      expect(screen.getByTestId('voc-detail-panel-stub')).toBeInTheDocument();
    });
    expect(screen.getByTestId('voc-detail-panel-stub').getAttribute('data-voc-id')).toBe(
      '00000000-0000-0000-0000-000000000001',
    );
  });

  it('clears selected after the URL 시스템 changes outside the open VOC scope', async () => {
    const selected = '00000000-0000-0000-0000-000000000001';
    searchState = { view: 'inbox', managedSystem: 'aaaaaaaa-0000-4000-8000-000000000001', selected };
    const { rerender } = render(<InboxTestHarness view="inbox" />);

    await screen.findByTestId('voc-detail-panel-stub');

    searchState = { view: 'inbox', managedSystem: 'aaaaaaaa-0000-4000-8000-000000000002', selected };
    rerender(<InboxTestHarness view="inbox" />);

    await waitFor(() => expect(navigateMock).toHaveBeenCalled());
    const navigation = lastNav();
    expect(navigation.search).toEqual({ view: 'inbox', managedSystem: 'aaaaaaaa-0000-4000-8000-000000000002' });

    searchState = navigation.search;
    rerender(<InboxTestHarness view="inbox" />);
    expect(screen.queryByTestId('voc-detail-panel-stub')).not.toBeInTheDocument();
  });

  it('passes the selected 시스템 to the open detail panel', async () => {
    searchState = {
      view: 'my',
      managedSystem: 'aaaaaaaa-0000-4000-8000-000000000001',
      selected: '00000000-0000-0000-0000-000000000001',
    };
    render(<InboxTestHarness view="my" />);

    expect(await screen.findByTestId('voc-detail-panel-stub')).toHaveAttribute(
      'data-managed-system-id',
      'aaaaaaaa-0000-4000-8000-000000000001',
    );
  });

  it('clears VocDetailPanel when selected is not set', async () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    await waitFor(() => {
      expect(screen.queryByTestId('voc-detail-panel-stub')).not.toBeInTheDocument();
    });
  });

  it('inbox view renders tab labels', async () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    await waitFor(() => {
      // The same-Managed-System peer tab keeps its URL value `similar`.
      expect(screen.getByText('미분류')).toBeInTheDocument();
    });
  });

  it('restores a historical Inbox selection from the host address with a bare default', () => {
    const { rerender } = render(<InboxTestHarness view="inbox" />);
    expect(screen.getByRole('tab', { name: '미분류' })).toHaveAttribute('aria-selected', 'true');
    expect(useVocListMock).toHaveBeenLastCalledWith(expect.objectContaining({ tab: 'untriaged' }));
    for (const [label, tab] of [['전체', 'all'], ['내 담당', 'mine'], ['미배정', 'unassigned']] as const) {
      fireEvent.mouseDown(screen.getByRole('tab', { name: label }));
      expect(lastNav().search).toEqual({ tab });
      searchState = lastNav().search;
      rerender(<InboxTestHarness view="inbox" />);
      expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true');
      expect(useVocListMock).toHaveBeenLastCalledWith(expect.objectContaining({ tab }));
    }
    for (const [label, tab] of [['내 담당', 'mine'], ['전체', 'all'], ['미배정', 'unassigned']] as const) {
      searchState = { tab };
      rerender(<InboxTestHarness view="inbox" />);
      expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true');
      expect(useVocListMock).toHaveBeenLastCalledWith(expect.objectContaining({ tab }));
    }
  });

  it.each(['all', 'mine'] as const)('sends the explicit %s selector to GET /vocs', async (tab) => {
    const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
      '../../hooks/useVocListPages',
    );
    useVocListMock.mockImplementation(useVocListPages);
    searchState = { view: 'inbox', tab, q: 'pump', sort: 'created_at:asc', 'filter.owner': 'assigned' };
    render(<InboxTestHarness view="inbox" />);
    await waitFor(() => {
      const request = apiClientMock.mock.calls.find(([method, url]) => method === 'GET' && url.startsWith('/vocs?'))?.[1];
      expect(request).toEqual(expect.any(String));
      const query = Object.fromEntries(new URL(request, 'http://localhost').searchParams);
      expect(query).toEqual({
        view: 'inbox',
        tab,
        q: 'pump',
        sort: 'created_at:asc',
        'filter.owner': 'assigned',
        limit: '50',
      });
    });
  });

  it.each(['all', 'mine'])('keeps explicit %s while a search starts and clears', (tab) => {
    searchState = { view: 'inbox', tab };
    const { rerender } = render(<InboxTestHarness view="inbox" />);
    const input = screen.getByPlaceholderText(LIST_SEARCH_PLACEHOLDER);
    fireEvent.change(input, { target: { value: 'pump' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(lastNav().search).toEqual({ view: 'inbox', tab, q: 'pump' });
    searchState = lastNav().search;
    rerender(<InboxTestHarness view="inbox" />);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(lastNav().search).toEqual({ view: 'inbox', tab });
  });

  it.each([
    ['success', {}, {}, '직접 담당한 VOC가 없습니다'],
    ['filtered', { 'filter.owner': 'unassigned' }, {}, '현재 조건에 맞는 VOC가 없습니다'],
    ['search', { q: 'pump' }, {}, '검색 결과가 없습니다.'],
    ['loading', {}, { data: undefined, isLoading: true }, 'VOC 목록 로딩 중'],
    ['placeholder', {}, { isPlaceholderData: true }, 'VOC 목록 로딩 중'],
    ['failure', {}, { error: new Error('failed') }, '불러오기 실패'],
    ['denied', {}, { error: new ApiError(403, { code: 'permission.denied', message: 'denied' }) }, 'VOC 처리함'],
  ])('renders the %s Mine outcome', (_state, filters, result, expected) => {
    searchState = { view: 'inbox', tab: 'mine', ...filters };
    useVocListMock.mockReturnValue(pagesResult([], result));
    render(<InboxTestHarness view="inbox" />);
    if (expected === 'VOC 목록 로딩 중') expect(screen.getByLabelText(expected)).toBeInTheDocument();
    else expect(screen.getByText(expected)).toBeInTheDocument();
    if (_state !== 'success') expect(screen.queryByText('직접 담당한 VOC가 없습니다')).not.toBeInTheDocument();
  });

  it('AC-E6a renders High · no link as the selected URL tab', async () => {
    searchState = { view: 'inbox', tab: 'high-no-link' };
    render(<InboxTestHarness view="inbox" />);

    const tab = await screen.findByRole('tab', { name: '높음 · 연결 없음' });
    expect(tab).toHaveAttribute('data-state', 'active');
    // A legacy menu selection gets an extra slot without displacing a primary queue.
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      '전체',
      '내 담당',
      '미분류',
      '높음',
      '미배정',
      '높음 · 연결 없음',
    ]);
    const more = screen.getByRole('button', { name: /^더보기/ });
    fireEvent.keyDown(more, { key: 'Enter' });
    expect(screen.getByRole('menuitem', { name: 'Task 없음' })).toBeInTheDocument();
  });

  it('AC-E6b renders five inbox tabs plus a 더보기 menu holding the rest in canonical order', async () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    await screen.findByRole('tab', { name: '미분류' });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['전체', '내 담당', '미분류', '높음', '미배정']);

    // Untriaged is already the active tab and Radix emits no onValueChange for
    // the selected value, so it is asserted through aria-selected instead of
    // through a navigation. The other four tabs and the three menu items each have to route.
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true');

    // Radix TabsTrigger activates on mousedown, not click. fireEvent.click left
    // navigateMock at 0, so the assertion below had nothing to beat.
    for (const tab of tabs.filter((tab) => tab !== tabs[2])) fireEvent.mouseDown(tab);
    expect(navigateMock).toHaveBeenCalledTimes(4);

    const menuValues = [
      ['연결 없음', 'no-link'],
      ['높음 · 연결 없음', 'high-no-link'],
      ['Task 없음', 'no-task'],
    ] as const;
    for (const [label] of menuValues) {
      fireEvent.keyDown(screen.getByRole('button', { name: /^더보기/ }), { key: 'Enter' });
      expect(
        screen.getAllByRole('menuitem').map((item) => item.textContent),
      ).toEqual(menuValues.map(([name]) => name));
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
    }
    expect(navigateMock).toHaveBeenCalledTimes(7);
    expect(navigations().map((navigation) => navigation.search.tab)).toEqual([
      'all',
      'mine',
      'high',
      'unassigned',
      'no-link',
      'high-no-link',
      'no-task',
    ]);
  });

  it('keeps focus usable when a 더보기 pick is applied to the URL and the promoted tab rerenders', async () => {
    searchState = { view: 'inbox' };
    const { rerender } = render(<InboxTestHarness view="inbox" />);
    await screen.findByRole('tab', { name: '미분류' });
    const more = screen.getByRole('button', { name: /^더보기/ });
    more.focus();
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: '연결 없음' }));

    // The host applies the navigation to the search and renders again.
    searchState = { view: 'inbox', ...lastNav().search };
    rerender(<InboxTestHarness view="inbox" />);

    const promoted = await screen.findByRole('tab', { name: '연결 없음' });
    expect(promoted).toHaveAttribute('data-state', 'active');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      '전체',
      '내 담당',
      '미분류',
      '높음',
      '미배정',
      '연결 없음',
    ]);
    // Focus lands on the 더보기 trigger, which stays mounted after selection.
    await waitFor(() => expect(screen.getByRole('button', { name: /^더보기/ })).toHaveFocus());
    fireEvent.keyDown(screen.getByRole('button', { name: /^더보기/ }), { key: 'Enter' });
    expect(screen.getByRole('menuitem', { name: 'Task 없음' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    // The strip stays keyboard-walkable after the rerender.
    promoted.focus();
    fireEvent.keyDown(promoted, { key: 'ArrowLeft' });
    await waitFor(() => expect(screen.getByRole('tab', { name: '미배정' })).toHaveFocus());
  });

  it('my view renders 내 VOC title instead of tabs', async () => {
    searchState = { view: 'my' };
    render(<InboxTestHarness view="my" />);

    await waitFor(() => {
      expect(screen.getByText('내 VOC')).toBeInTheDocument();
    });
  });

  it('renders permission denied instead of VocList failed-load copy for a 403', async () => {
    useVocListMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new ApiError(403, {
        code: 'permission.denied',
        message: 'no voc.read scope for actor',
      }),
      refetch: vi.fn(),
    });
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    const panel = await screen.findByRole('heading', { name: 'VOC 처리함', level: 3 });
    // #562: specs/voc.md R-VOC-INBOX — nothing requestable -> blocked_not_requestable.
    expect(panel.closest('[data-state]')).toHaveAttribute('data-state', 'blocked_not_requestable');
    expect(screen.queryByText('불러오기 실패')).not.toBeInTheDocument();
    expect(screen.queryByTestId('request-access')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.queryByPlaceholderText(LIST_SEARCH_PLACEHOLDER)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '정렬' })).not.toBeInTheDocument();
    const createLink = screen.getByRole('link', { name: 'VOC 생성' });
    expect(createLink).not.toHaveClass('bg-accent-primary');
    expect(screen.queryByRole('heading', { name: 'VOC 처리함', level: 2 })).not.toBeInTheDocument();
  });

  it('shows the Korean denied reason and links to 내 VOC for a 403', async () => {
    useVocListMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new ApiError(403, {
        code: 'permission.denied',
        message: 'no voc.read scope for actor',
      }),
      refetch: vi.fn(),
    });
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    expect(
      await screen.findByText(
        'VOC 처리함을 볼 권한이 없습니다.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('no voc.read scope for actor')).not.toBeInTheDocument();

    const myVocsLink = screen.getByRole('link', { name: '내 VOC' });
    expect(myVocsLink).toHaveAttribute('href', '/vocs?view=my');
  });

  it('uses a neutral unassigned badge in the Inbox unassigned tab', async () => {
    useVocListMock.mockReturnValue(pagesResult(MOCK_VOC_ITEMS));
    searchState = { view: 'inbox', tab: 'unassigned' };
    render(<InboxTestHarness view="inbox" />);

    const badge = await screen.findAllByText('담당자 없음');
    expect(badge[0]).toHaveClass('bg-surface-canvas', 'text-text-muted');
    expect(badge[0]).not.toHaveClass('bg-accent-danger/10', 'text-accent-danger');
  });

  it('adds a request-access CTA only when the Inbox error provides the permission', async () => {
    useVocListMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new ApiError(403, {
        code: 'permission.scope_required',
        message: 'voc.read capability required',
        requestable_permission: { permission: 'voc.read', managed_system_id: 'aaaaaaaa-0000-4000-8000-000000000001' },
      }),
      requestSystemId: 'aaaaaaaa-0000-4000-8000-000000000001',
      refetch: vi.fn(),
    });
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    const panel = await screen.findByRole('heading', { name: 'VOC 처리함', level: 3 });
    expect(panel.closest('[data-state]')).toHaveAttribute('data-state', 'request_access');
    const requestButton = screen.getByRole('button', { name: '권한 요청' });
    expect(screen.getAllByRole('button', { name: '권한 요청' })).toHaveLength(1);
    expect(requestButton).toHaveClass('bg-accent-primary');
    expect(Array.from(requestButton.parentElement?.children ?? [])).toEqual([requestButton]);
    const requestFlow = screen.getByTestId('request-access-flow');
    expect(requestFlow).toHaveAttribute('data-capability', 'voc.read');
    expect(requestFlow).toHaveAttribute('data-managed-system-id', 'aaaaaaaa-0000-4000-8000-000000000001');
    expect(requestFlow).toHaveAttribute('data-return-route-intent', '/vocs?view=inbox');
    fireEvent.click(requestButton);
    expect(openRequestAccessMock).toHaveBeenCalledTimes(1);
    // #562: an out-of-scope Managed System is not "no Inbox access" — no 내 VOC detour.
    expect(
      screen.getByText('선택한 시스템의 VOC를 볼 권한이 없습니다.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '내 VOC' })).not.toBeInTheDocument();
  });

  it.each([true, false])('removes the blocked Inbox toolbar when the host owns the page head (can create: %s)', async (canCreate) => {
    const managedSystemId = 'aaaaaaaa-0000-4000-8000-000000000001';
    useVocListMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new ApiError(403, {
        code: 'permission.scope_required',
        message: 'voc.read capability required',
        requestable_permission: { permission: 'voc.read', managed_system_id: managedSystemId },
      }),
      requestSystemId: managedSystemId,
      refetch: vi.fn(),
    });
    searchState = { managedSystem: managedSystemId };
    const actionTarget = document.createElement('div');
    const { container } = render(
      <HostSeamProvider value={{ ...TEST_SEAM, canLink: () => canCreate, usePrimaryActionTarget: () => actionTarget }}>
        <h1>VOC 처리함</h1>
        <DetailPanelSlotProvider>
          <InboxScreen view="inbox" renderDetail={() => null} />
        </DetailPanelSlotProvider>
      </HostSeamProvider>,
    );

    await screen.findByRole('heading', { name: 'VOC 처리함', level: 3 });
    expect(screen.getAllByRole('heading', { name: 'VOC 처리함' })).toHaveLength(2);
    expect(container.querySelector('[data-list-toolbar]')).not.toBeInTheDocument();
    if (canCreate) expect(actionTarget.querySelector('a')).toHaveAccessibleName('VOC 생성');
    else expect(actionTarget).toBeEmptyDOMElement();
  });

  it('keeps a non-permission error on VocList failed-load copy', async () => {
    useVocListMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new ApiError(500, { code: 'internal.unexpected', message: 'server failed' }),
      refetch: vi.fn(),
    });
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    expect(await screen.findByText('불러오기 실패')).toBeInTheDocument();
    expect(document.querySelector('[data-state="denied"]')).not.toBeInTheDocument();
  });

  // ── Filter-key round-trip regression (#89) ──────────────────────────────────
  //
  // Bug: the status filter category declared key `filter.reporter_facing_status`
  // while the URL read/write used `filter.reporterStatus`, so the URL key and the
  // ListFilterButton key were two different names bridged by hand-rolled
  // translation. This test pins BOTH directions to the single unified key
  // `filter.reporterStatus`:
  //   (read)  a status value in the URL marks the matching popover option checked
  //   (write) toggling a status option writes back under `filter.reporterStatus`
  describe('status filter-key round-trip', () => {
    it('reads filter.reporterStatus from the URL into the filter popover (checked)', async () => {
      searchState = { view: 'inbox', 'filter.reporterStatus': 'reviewing' };
      render(<InboxTestHarness view="inbox" />);

      // Open the filter popover.
      fireEvent.click(await screen.findByRole('button', { name: /필터/ }));

      // The 검토 중 option must be checked because the URL key matches the
      // category key. A mismatch would leave it unchecked.
      await waitFor(() => {
        const checkbox = screen.getByRole('checkbox', { name: '검토 중' });
        expect(checkbox).toHaveAttribute('data-state', 'checked');
      });
    });

    it('writes a toggled status filter back under filter.reporterStatus', async () => {
      searchState = { view: 'inbox' };
      render(<InboxTestHarness view="inbox" />);

      fireEvent.click(await screen.findByRole('button', { name: /필터/ }));
      fireEvent.click(await screen.findByRole('checkbox', { name: '접수됨' }));

      expect(navigateMock).toHaveBeenCalled();
      const call = lastNav();
      const result = call.search;
      // The unified key is present and carries the toggled value.
      expect(result['filter.reporterStatus']).toBe('received');
      // The legacy/long-form key must NOT leak into the URL.
      expect(result).not.toHaveProperty('filter.reporter_facing_status');
    });
  });

  it('shows the shared medium severity label in Inbox filters', async () => {
    searchState = { view: 'inbox' };
    render(<InboxTestHarness view="inbox" />);

    fireEvent.click(await screen.findByRole('button', { name: /필터/ }));

    const mediumOption = await screen.findByRole('checkbox', { name: '중간' });
    expect(mediumOption).toBeInTheDocument();
    fireEvent.click(mediumOption);

    const call = lastNav();
    expect(call.search['filter.severity']).toBe('medium');
  });

  // ── Server-side text search (#821) ──────────────────────────────────────────

  const SEARCH_BOX_ROLE = 'searchbox';
  const SEARCH_BOX_NAME = '제목 또는 ID';

  function searchBox() {
    return screen.getByRole(SEARCH_BOX_ROLE, { name: SEARCH_BOX_NAME });
  }

  const lastNavigateSearch = lastNav;

  async function lastListRequestUrl(): Promise<string> {
    await waitFor(() => {
      expect(apiClientMock.mock.calls.some(([method]) => method === 'GET')).toBe(true);
    });
    const url = apiClientMock.mock.calls.filter(([method]) => method === 'GET').at(-1)?.[1];
    expect(typeof url).toBe('string');
    return url as string;
  }

  function parseVocsQuery(url: string) {
    const raw = Object.fromEntries(new URL(url, 'http://localhost').searchParams);
    const parsed = listVocsQuerySchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    return parsed;
  }

  it('writes the debounced q to the URL and sends it on GET /vocs', async () => {
    const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
      '../../hooks/useVocListPages',
    );
    useVocListMock.mockImplementation(useVocListPages);
    searchState = validateVocSearch({ view: 'inbox' });
    const { rerender } = render(<InboxTestHarness view="inbox" />);

    fireEvent.change(searchBox(), { target: { value: 'login' } });

    // The URL write carries q with replace: true.
    await waitFor(() => expect(navigateMock).toHaveBeenCalled());
    const navigation = lastNavigateSearch();
    expect(navigation.to).toBe('/vocs');
    expect(navigation.replace).toBe(true);
    const nextSearch = navigation.search;
    expect(nextSearch.q).toBe('login');

    // The URL q is valid route state and drives the request.
    expect(validateVocSearch(nextSearch)).toEqual({
      view: 'inbox',
      q: 'login',
    });
    searchState = nextSearch;
    rerender(<InboxTestHarness view="inbox" />);

    const url = await lastListRequestUrl();
    const parsed = parseVocsQuery(url);
    expect(parsed.data?.view).toBe('inbox');
    expect(parsed.data?.q).toBe('login');
    // Owner decision: a search covers the whole inbox, so the default tab is not sent.
    expect(parsed.data?.tab).toBeUndefined();
  });

  it('drops the active tab while searching and restores it when the search is cleared', async () => {
    const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
      '../../hooks/useVocListPages',
    );
    useVocListMock.mockImplementation(useVocListPages);
    searchState = { view: 'inbox', tab: 'high' };
    const { rerender } = render(<InboxTestHarness view="inbox" />);

    fireEvent.change(searchBox(), { target: { value: 'login' } });
    await waitFor(() => expect(navigateMock).toHaveBeenCalled());
    const searching = lastNavigateSearch().search;
    expect(searching).toEqual({ view: 'inbox', q: 'login' });

    searchState = searching;
    rerender(<InboxTestHarness view="inbox" />);
    const parsed = parseVocsQuery(await lastListRequestUrl());
    expect(parsed.data?.tab).toBeUndefined();
    expect(parsed.data?.q).toBe('login');
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab).toHaveAttribute('aria-selected', 'false');
    }

    navigateMock.mockClear();
    fireEvent.change(searchBox(), { target: { value: '' } });
    await waitFor(() => expect(navigateMock).toHaveBeenCalled());
    expect(lastNavigateSearch().search).toEqual({ view: 'inbox', tab: 'high' });
  });

  it('removes q from the URL and the request when the box is emptied', async () => {
    const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
      '../../hooks/useVocListPages',
    );
    useVocListMock.mockImplementation(useVocListPages);
    searchState = { view: 'inbox', q: '로그인' };
    const { rerender } = render(<InboxTestHarness view="inbox" />);

    fireEvent.change(searchBox(), { target: { value: '' } });

    await waitFor(() => expect(navigateMock).toHaveBeenCalled());
    const nextSearch = lastNavigateSearch().search;
    expect(nextSearch).not.toHaveProperty('q');

    searchState = nextSearch;
    rerender(<InboxTestHarness view="inbox" />);

    const parsed = parseVocsQuery(await lastListRequestUrl());
    expect(parsed.data?.q).toBeUndefined();
  });

  it('keeps q across a tab change', async () => {
    searchState = { view: 'inbox', q: '로그인' };
    render(<InboxTestHarness view="inbox" />);

    fireEvent.mouseDown(await screen.findByRole('tab', { name: '높음' }));

    const nextSearch = lastNavigateSearch().search;
    expect(nextSearch.tab).toBe('high');
    expect(nextSearch.q).toBe('로그인');
  });

  it('searches inside a tab the user picks during the search', async () => {
    const { useVocListPages } = await vi.importActual<typeof UseVocListPagesModule>(
      '../../hooks/useVocListPages',
    );
    useVocListMock.mockImplementation(useVocListPages);
    searchState = { view: 'inbox', tab: 'high', q: '로그인' };
    render(<InboxTestHarness view="inbox" />);

    const parsed = parseVocsQuery(await lastListRequestUrl());
    expect(parsed.data?.tab).toBe('high');
    expect(parsed.data?.q).toBe('로그인');
    expect(await screen.findByRole('tab', { name: '높음' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('shows the search empty state when q is set and the list is empty', async () => {
    useVocListMock.mockReturnValue(pagesResult([]));
    searchState = { view: 'inbox', q: '없는 검색어' };
    render(<InboxTestHarness view="inbox" />);

    expect(await screen.findByText('검색 결과가 없습니다.')).toBeInTheDocument();
  });

  // ── Immediate search commit on Enter / blur (#864) ─────────────────────────

  it.each([
    ['Enter', (box: HTMLElement) => fireEvent.keyDown(box, { key: 'Enter' })],
    ['blur', (box: HTMLElement) => fireEvent.blur(box)],
  ])(
    'commits the draft to the URL at once on %s, before the debounce elapses',
    (_trigger, commit) => {
      vi.useFakeTimers();
      try {
        searchState = { view: 'inbox', tab: 'high' };
        render(<InboxTestHarness view="inbox" />);
        const box = searchBox();
        fireEvent.change(box, { target: { value: '로그인' } });
        expect(navigateMock).not.toHaveBeenCalled();

        commit(box);

        expect(navigateMock).toHaveBeenCalledTimes(1);
        const navigation = lastNavigateSearch();
        expect(navigation.to).toBe('/vocs');
        expect(navigation.replace).toBe(true);
        // Exact #821 tab rules: a starting search drops the active tab, exactly
        // like the debounced write does.
        expect(navigation.search).toEqual({ view: 'inbox', q: '로그인' });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('keeps a tab picked before a repeated commit is acknowledged', () => {
    vi.useFakeTimers();
    try {
      // 높음 is not the active tab, so picking it is a real change. The URL
      // still shows the pre-commit search when the tab and the blur run.
      searchState = { view: 'inbox', tab: 'untriaged' };
      render(<InboxTestHarness view="inbox" />);
      const box = searchBox();
      fireEvent.change(box, { target: { value: '로그인' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      // Radix TabsTrigger activates on mouseDown.
      fireEvent.mouseDown(screen.getByRole('tab', { name: '높음' }));
      fireEvent.blur(box);

      expect(navigateMock).toHaveBeenCalledTimes(2);
      expect(lastNav().search).toEqual({
        view: 'inbox',
        q: '로그인',
        tab: 'high',
      });

      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
      expect(navigateMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('commits a newer draft while the first commit is pending without dropping the tab', () => {
    vi.useFakeTimers();
    try {
      searchState = { view: 'inbox', tab: 'untriaged' };
      render(<InboxTestHarness view="inbox" />);
      const box = searchBox();
      fireEvent.change(box, { target: { value: '로그인' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      fireEvent.mouseDown(screen.getByRole('tab', { name: '높음' }));
      fireEvent.change(box, { target: { value: '로그인 오류' } });
      fireEvent.blur(box);

      expect(navigateMock).toHaveBeenCalledTimes(3);
      expect(lastNav().search).toEqual({
        view: 'inbox',
        q: '로그인 오류',
        tab: 'high',
      });

      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
      expect(navigateMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  // #891: Escape clears the box while the first q is still unacknowledged.
  // Acknowledging that q must leave the box empty, and the clear restores the
  // tab the search started from.
  it('keeps an Escape clear and restores the tab when the pending q is acknowledged', () => {
    vi.useFakeTimers();
    try {
      searchState = { view: 'inbox', tab: 'high' };
      const { rerender } = render(<InboxTestHarness view="inbox" />);

      fireEvent.change(searchBox(), { target: { value: 'login' } });
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
      expect(lastNavigateSearch().search).toEqual({ view: 'inbox', q: 'login' });

      fireEvent.keyDown(searchBox(), { key: 'Escape' });
      expect(searchBox()).toHaveValue('');

      searchState = { view: 'inbox', q: 'login' };
      rerender(<InboxTestHarness view="inbox" />);
      expect(searchBox()).toHaveValue('');

      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
      expect(searchBox()).toHaveValue('');
      expect(lastNavigateSearch().search).toEqual({ view: 'inbox', tab: 'high' });
    } finally {
      vi.useRealTimers();
    }
  });

  // ── Hangul debounce (#875) ──────────────────────────────────────────────────
  //
  // A draft ending in a Hangul character may still be a half-typed syllable
  // (로그이, heading for 로그인), so the URL waits for the longer debounce.
  // No composition events are involved: native macOS Korean input does not
  // always send them.

  it('does not navigate mid-syllable and commits after the Hangul debounce', () => {
    vi.useFakeTimers();
    try {
      searchState = { view: 'inbox' };
      render(<InboxTestHarness view="inbox" />);
      const box = searchBox();

      fireEvent.change(box, { target: { value: '로그이' } });
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
      expect(navigateMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(SEARCH_HANGUL_DEBOUNCE_MS - SEARCH_DEBOUNCE_MS - 1);
      expect(navigateMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);

      expect(navigateMock).toHaveBeenCalledTimes(1);
      const navigation = lastNavigateSearch();
      expect(navigation.to).toBe('/vocs');
      expect(navigation.replace).toBe(true);
      expect(navigation.search).toEqual({ view: 'inbox', q: '로그이' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows skeletons instead of the previous empty page while placeholder data is in flight', () => {
    useVocListMock.mockReturnValue(pagesResult([], { isPlaceholderData: true }));
    searchState = { view: 'inbox', q: '다음' };
    render(<InboxTestHarness view="inbox" />);

    expect(screen.queryByText('검색 결과가 없습니다.')).not.toBeInTheDocument();
    expect(screen.getByRole('rowgroup', { name: 'VOC 목록 로딩 중' })).toBeInTheDocument();
  });

  it('keeps previous rows mounted while the next page is placeholder data', () => {
    useVocListMock.mockReturnValue(pagesResult(MOCK_VOC_ITEMS, { isPlaceholderData: true }));
    searchState = { view: 'inbox', q: '다음' };
    render(<InboxTestHarness view="inbox" />);

    expect(screen.getByText('피드백 1')).toBeInTheDocument();
    expect(screen.queryByText('검색 결과가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('rowgroup', { name: 'VOC 목록 로딩 중' })).not.toBeInTheDocument();
  });
});
