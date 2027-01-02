// TriageRoute.queuePending.test.tsx — #922 item 2
//
// Arrowing to a tab whose list is not cached used to swap the whole screen for
// the route-level loading state. The tablist unmounted and focus fell to
// <body>. The pending state must live at the queue level so the tab strip
// stays mounted and the focused tab keeps focus.

import { registerTriageTestHost } from '../../../../test/triage-host';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const navigateMock = vi.fn();
let searchState: Record<string, unknown> = {};

vi.mock('../../../../lib/api/nav', () => ({
  fetchNavCounts: vi.fn(),
}));

const useTriagePagesMock = vi.fn();
vi.mock('../../hooks/useTriagePages', () => ({
  // The paging fields the hook adds for the screen; the rows and the read state come from the mock.
  useTriagePages: (...args: unknown[]) => ({
    isFetching: false,
    markedStale: false,
    hasMore: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    loadMore: vi.fn(),
    ...useTriagePagesMock(...args),
  }),
}));

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [], isSuccess: true, isLoading: false, error: null }),
}));

const useMeMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/auth/useMe', () => ({ useMe: useMeMock }));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: useMeMock,
}));

vi.mock('../../../../lib/cross-system/usePermissionCheckBridge', () => ({
  usePermissionCheckBridge: vi.fn(),
  permissionCheckQueryKey: () => ['permission-check', 'voc.triage', null],
  permissionRequestsMineKey: ['permission-requests-mine'],
}));

import { fetchNavCounts } from '../../../../lib/api/nav';
import { useMe } from '../../../../lib/auth/useMe';
import { usePermissionCheckBridge as usePermissionCheck } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { TriageRoute } from '../../../../test/screen-host/features/voc/routes/TriageRoute';

const ADMIN_ME = {
  data: {
    actor: {
      id: 'admin-uuid-1',
      external_id: 'admin-1',
      email: 'admin@test.local',
      display_name: '관리자',
      role_level: 'admin',
    },
    workspace_id: 'ws-1',
  },
  isLoading: false,
  isError: false,
  isPending: false,
  isSuccess: true,
  error: null,
  status: 'success' as const,
  fetchStatus: 'idle' as const,
};

const QUEUED_VOC = {
  id: '00000000-0000-0000-0000-0000000000aa',
  display_id: 'VOC-101',
  title: 'Queued VOC',
  primary_managed_system_id: 'ms-1',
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
};

beforeAll(() => registerTriageTestHost(() => searchState, navigateMock));

describe('TriageRoute — pending tab keeps the screen mounted (#922)', () => {
  let qc: QueryClient;

  function renderRoute() {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
      <QueryClientProvider client={qc}>
        <TriageRoute />
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    searchState = { view: 'triage' };
    navigateMock.mockClear();
    useTriagePagesMock.mockReset();
    vi.mocked(fetchNavCounts)
      .mockReset()
      .mockResolvedValue({ counts: { 'voc.triage': 7 } });
    vi.mocked(useMe).mockReturnValue(ADMIN_ME as unknown as ReturnType<typeof useMe>);
    vi.mocked(usePermissionCheck).mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        state: 'approved',
        decision: { allow: true, via: 'role' },
      },
    } as unknown as ReturnType<typeof usePermissionCheck>);
    // The default tab is cached; every other tab is still loading.
    useTriagePagesMock.mockImplementation((params: { tab?: string }) =>
      params.tab === undefined || params.tab === 'unassigned'
        ? {
            data: { items: [QUEUED_VOC], next_cursor: undefined },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }
        : { data: undefined, isLoading: true, error: null, refetch: vi.fn() },
    );
  });

  it('keeps the newly active tab focused while its list request is pending', async () => {
    const view = renderRoute();
    const unassignedTab = await screen.findByRole('tab', { name: /미배정/ });
    unassignedTab.focus();
    expect(document.activeElement).toBe(unassignedTab);

    // Keyboard activation on the tablist: ArrowRight activates the adjacent
    // tab (Radix automatic activation). Roving focus moves the real focus
    // node after a timer, so wait for the activation to land before the
    // router hands back the new tab.
    fireEvent.keyDown(unassignedTab, { key: 'ArrowRight' });
    await waitFor(() => expect(navigateMock).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(view.getByRole('tab', { name: /미분류/ }));
    searchState = { view: 'triage', tab: 'untriaged' };
    view.rerender(
      <QueryClientProvider client={qc}>
        <TriageRoute />
      </QueryClientProvider>,
    );

    // The tab strip survived the uncached refetch...
    expect(view.getByRole('tablist')).toBeInTheDocument();
    const untriagedTab = view.getByRole('tab', { name: /미분류/ });
    expect(untriagedTab).toHaveAttribute('aria-selected', 'true');
    // ...and the newly active trigger kept keyboard focus — no route-level
    // screen swap dropped focus to <body>.
    expect(document.activeElement).toBe(untriagedTab);

    // The pending state lives in the queue column and is announced as a
    // status region, not mistaken for an empty queue.
    // (The toolbar's <output> total also has implicit role "status", so scope
    // the query to the tabpanel.)
    expect(within(view.getByRole('tabpanel')).getByRole('status')).toHaveTextContent(
      '불러오는 중…',
    );
    expect(screen.queryByText('큐가 비었습니다')).not.toBeInTheDocument();
    expect(screen.queryByText('Queued VOC')).not.toBeInTheDocument();
  });

  it('never shows the missing-target notice while a deep link resolves', async () => {
    searchState = { view: 'triage', selected: QUEUED_VOC.id };
    // Uncached deep link: the list request starts and stays unresolved.
    useTriagePagesMock.mockImplementation(() => ({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: vi.fn(),
    }));

    const view = renderRoute();

    // Pending: an empty queue is not evidence the target is missing.
    expect(screen.queryByTestId('triage-deeplink-missing')).not.toBeInTheDocument();
    expect(within(view.getByRole('tabpanel')).getByRole('status')).toHaveTextContent(
      '불러오는 중…',
    );

    // The request resolves with the pinned VOC present.
    useTriagePagesMock.mockImplementation(() => ({
      data: { items: [QUEUED_VOC], next_cursor: undefined },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    }));
    view.rerender(
      <QueryClientProvider client={qc}>
        <TriageRoute />
      </QueryClientProvider>,
    );

    // Settled with the VOC in the queue: the notice never appeared at any
    // point and the deep-link target's own panel is rendered.
    expect(screen.queryByTestId('triage-deeplink-missing')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Queued VOC' })).toBeInTheDocument();
  });
});
