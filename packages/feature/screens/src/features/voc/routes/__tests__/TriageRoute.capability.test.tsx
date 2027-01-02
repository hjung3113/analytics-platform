// TriageRoute.capability.test.tsx — codex REV-2 P1 #9 + NEW-3
//
// REV-1's gate was role_level !== 'user'. That allowed a Developer (or any
// non-'user' role label) to enter the triage queue even when their actual
// voc.triage capability scope was empty. Per docs/product/features/09-permission-access.md
// the frontend must not derive authorization from display labels — capability
// is the authoritative signal. The fix wires the route to
// usePermissionCheck({ capability: 'voc.triage' }) and renders
// PermissionBlockedPanel for any non-approved state. The gate also runs
// BEFORE the triage queue fetch so a blocked actor never triggers a query.

import { registerTriageTestHost } from '../../../../test/triage-host';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// REV-3 Cluster Y: TriagePanel now uses useQueryClient (for the empty-body
// compensate refetch path). Tests must wrap renders in QueryClientProvider.
function renderWithQc(node: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

// ── Mocks ──────────────────────────────────────────────────────────────────────

const navigateMock = vi.fn();
let searchState: Record<string, unknown> = {};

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

// Mock the permission check hook (Group 5 wires this in).
vi.mock('../../../../lib/cross-system/usePermissionCheckBridge', () => ({
  usePermissionCheckBridge: vi.fn(),
  permissionCheckQueryKey: () => ['permission-check', 'voc.triage', null],
  permissionRequestsMineKey: ['permission-requests-mine'],
}));

vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    PermissionBlockedPanel: ({
      state,
      category,
      reason,
    }: {
      state: string;
      category: string;
      reason?: string;
    }) => (
      <div data-testid="permission-blocked-panel">
        <span data-testid="permission-blocked-state" data-state={state} />
        <span>{category}</span>
        {reason && <span>{reason}</span>}
      </div>
    ),
  };
});

vi.mock('../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel', () => ({
  VocDetailPanel: ({ vocId }: { vocId: string }) => (
    <div data-testid="voc-detail-panel-stub" data-voc-id={vocId} />
  ),
}));

import { useMe } from '../../../../lib/auth/useMe';
import { usePermissionCheckBridge as usePermissionCheck } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { TriageRoute } from '../../../../test/screen-host/features/voc/routes/TriageRoute';

// ── Fixtures ───────────────────────────────────────────────────────────────────

const DEVELOPER_ME = {
  data: {
    actor: {
      id: 'developer-uuid-1',
      external_id: 'dev-1',
      email: 'dev@test.local',
      display_name: '개발자',
      role_level: 'developer',
    },
    workspace_id: 'ws-1',
  },
  isLoading: false,
  isPending: false,
  fetchStatus: 'idle',
  isSuccess: true,
  status: 'success' as const,
};

beforeAll(() => registerTriageTestHost(() => searchState, navigateMock));

describe('TriageRoute capability gate (REV-2 #9 + NEW-3)', () => {
  beforeEach(() => {
    searchState = { view: 'triage' };
    navigateMock.mockClear();
    useTriagePagesMock.mockClear();
    useTriagePagesMock.mockReturnValue({
      data: { items: [], next_cursor: undefined },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });
    vi.mocked(useMe).mockReturnValue(DEVELOPER_ME as unknown as ReturnType<typeof useMe>);
    // Without a selected Managed System the scope decides; only an answered scope is a denial.
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ scope: { kind: 'scoped', managed_system_ids: [] } })));
  });

  it('Developer WITHOUT voc.triage capability sees PermissionBlockedPanel', async () => {
    vi.mocked(usePermissionCheck).mockReturnValue({
      isPending: false,
      fetchStatus: 'idle',
      isError: false,
      data: {
        state: 'blocked_non_requestable',
        decision: { allow: false, reason: 'no scope' },
      },
    } as unknown as ReturnType<typeof usePermissionCheck>);

    renderWithQc(<TriageRoute />);

    await waitFor(() => {
      expect(screen.getByTestId('permission-blocked-panel')).toBeInTheDocument();
    });
  });

  it('Admin WITH voc.triage approved sees the queue', async () => {
    vi.mocked(usePermissionCheck).mockReturnValue({
      isPending: false,
      fetchStatus: 'idle',
      isError: false,
      data: {
        state: 'approved',
        decision: { allow: true, via: 'role' },
      },
    } as unknown as ReturnType<typeof usePermissionCheck>);

    useTriagePagesMock.mockReturnValue({
      data: {
        items: [
          {
            id: '00000000-0000-0000-0000-000000000001',
            display_id: 'VOC-001',
            title: 'Approved queue VOC',
            primary_managed_system_id: 'ms-1',
            analytics_area_id: null,
            reporter_id: 'u1',
            owner_user_id: null,
            owner_team_id: null,
            severity: 'high',
            reporter_facing_status: 'received',
            triage_state: 'untriaged',
            source_context: 'direct_use',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
            similar_count: 0,
          },
        ],
        next_cursor: undefined,
      },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });

    renderWithQc(<TriageRoute />);

    await waitFor(() => {
      // Title appears at least once (queue row).
      expect(screen.getAllByText('Approved queue VOC').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('does not fetch the triage queue when permission check is blocked', async () => {
    vi.mocked(usePermissionCheck).mockReturnValue({
      isPending: false,
      fetchStatus: 'idle',
      isError: false,
      data: {
        state: 'blocked_non_requestable',
        decision: { allow: false, reason: 'no scope' },
      },
    } as unknown as ReturnType<typeof usePermissionCheck>);

    renderWithQc(<TriageRoute />);

    // useTriagePages must have been called with enabled:false (or not at all
    // executing the query). We assert on the queryFn never firing by checking
    // that the hook was called with enabled === false.
    const call = useTriagePagesMock.mock.calls[0];
    expect(call).toBeDefined();
    const params = call?.[0] as { enabled?: boolean } | undefined;
    expect(params?.enabled).toBe(false);
  });

  it.each([{ permissionState: 'revoked' }, { permissionState: 'expired' }] as const)(
    '$permissionState permission state maps to request_access in the triage gate',
    async ({ permissionState }) => {
      vi.mocked(usePermissionCheck).mockReturnValue({
        isPending: false,
        fetchStatus: 'idle',
        isError: false,
        data: {
          state: permissionState,
          decision: { allow: false, reason: permissionState },
        },
      } as unknown as ReturnType<typeof usePermissionCheck>);

      renderWithQc(<TriageRoute />);

      await waitFor(() => {
        expect(screen.getByTestId('permission-blocked-state')).toHaveAttribute(
          'data-state',
          'request_access',
        );
      });
    },
  );
});
