import { adminDetailFixture } from '../../../permission-details';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { type AdminPermissionRequestRow, errorMapper } from '../../../../lib/api';
import { ADMIN_PERMISSIONS_COPY } from '../../../../lib/copy/admin-permissions';
import type { PermissionRiskIndicator } from '@ap/feature-shared';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({
  Toaster: () => null,
  toast,
}));
vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    ListShell: ({
      toolbar,
      tabs,
      notice,
      list,
      detailPanel,
    }: {
      toolbar?: { title?: string; subtitle?: string };
      tabs?: React.ReactNode;
      notice?: React.ReactNode;
      list: React.ReactNode;
      detailPanel?: React.ReactNode;
    }) => (
      <div data-shell="list">
        <header>
          <h2>{toolbar?.title}</h2>
          <span>{toolbar?.subtitle}</span>
        </header>
        {tabs}
        {notice}{list}
        {detailPanel}
      </div>
    ),
  };
});

import { PermissionRequestsConsolePage } from '../../screens';
import { PermissionRequestsScreen } from '../../../../features/admin/permissions/permission-requests-screen';

const REQUESTS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    requester_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
    requested_capability: 'workspace.read',
    requested_managed_system_id: null,
    requested_expiration: null,
    revision: 7,
    reason: 'need access',
    status: 'pending',
    created_at: '2026-07-17T00:00:00.000Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    requester_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
    requested_capability: 'workspace.write',
    requested_managed_system_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    requested_expiration: null,
    revision: 7,
    reason: 'need detail',
    status: 'needs_more_info',
    created_at: '2026-07-16T00:00:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    requester_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
    requested_capability: 'workspace.admin',
    requested_managed_system_id: null,
    requested_expiration: null,
    revision: 7,
    reason: 'done',
    status: 'approved',
    created_at: '2026-07-15T00:00:00.000Z',
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    requester_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
    requested_capability: 'workspace.delete',
    requested_managed_system_id: null,
    requested_expiration: null,
    revision: 7,
    reason: 'no',
    status: 'rejected',
    created_at: '2026-07-14T00:00:00.000Z',
  },
] as const;

const RISK_INDICATORS: PermissionRiskIndicator[] = [
  { code: 'sensitive_capability', evidence: { capability: 'workspace.read' } },
  { code: 'workspace_scope', evidence: { managed_system_id: null } },
  { code: 'no_expiration', evidence: { requested_expiration: null } },
  {
    code: 'active_deny',
    evidence: {
      denies: [{ id: '55555555-5555-4555-8555-555555555555', managed_system_id: null }],
    },
  },
];

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function buildHarness(component = PermissionRequestsConsolePage) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/permissions/requests',
    component,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({
      initialEntries: ['/admin/permissions/requests'],
    }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return { router, queryClient };
}

function installFetch(
  options: {
    decision?: { status: number; body: unknown };
    onList?: () => void;
    requests?: readonly AdminPermissionRequestRow[];
    actorId?: string;
    detail?: (row: AdminPermissionRequestRow) => unknown;
    managedSystems?: readonly { id: string; name: string; slug: string }[];
    selfApprovalPolicy?: 'allowed' | 'forbidden' | 'error' | 'pending';
  } = {},
) {
  const requests = options.requests ?? REQUESTS;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/me/permissions/check'))
      return response({ state: 'approved', decision: { allow: true } });
    if (url === '/me')
      return response({
        actor: {
          id: options.actorId ?? 'another-admin',
          external_id: 'admin',
          email: 'admin@example.test',
          display_name: 'Admin',
          role_level: 'admin',
        },
        workspace_id: 'workspace-1',
      });
    if (url === '/workspace/settings') {
      if (options.selfApprovalPolicy === 'error')
        return response({ code: 'internal.unexpected', message: 'settings unavailable' }, 500);
      if (options.selfApprovalPolicy === 'pending') return new Promise<Response>(() => {});
      return response({
        permission_self_approval: options.selfApprovalPolicy ?? 'allowed',
        survey_anonymity_threshold: 5,
      });
    }
    if (url === '/permissions/requests?status=all' && (!init?.method || init.method === 'GET')) {
      options.onList?.();
      return response({ requests, count: requests.length });
    }
    if (url.startsWith('/managed-systems?') && options.managedSystems) {
      return response({ items: options.managedSystems, total: options.managedSystems.length });
    }
    if (/^\/permissions\/requests\/[^/]+$/.test(url)) {
      const row = requests.find((candidate) => url.endsWith(candidate.id));
      if (row)
        return response(
          options.detail?.(row) ??
            adminDetailFixture(
              row,
              row.requester_actor_id === options.actorId,
              options.selfApprovalPolicy === 'forbidden' ? 'forbidden' : 'allowed',
            ),
        );
    }
    if (url.includes('/permissions/requests/') && init?.method === 'POST') {
      return response(
        options.decision?.body ?? {
          id: requests[0].id,
          revision: 8,
          updated_at: '2026-10-13T00:00:00.000Z',
          status: 'approved',
        },
        options.decision?.status ?? 200,
      );
    }
    return response({ code: 'internal.unexpected', message: 'unmocked' }, 500);
  }) as typeof globalThis.fetch;
}

function renderRoute(component?: typeof PermissionRequestsConsolePage) {
  const { router, queryClient } = buildHarness(component);
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function decisionPosts() {
  return (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
    ([, init]) => init?.method === 'POST',
  );
}

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('expected a value, got none');
  return value;
}

describe('/admin/permissions/requests', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    toast.success.mockReset();
    toast.error.mockReset();
  });

  test('a list refetch moving the selection out of the tab keeps the draft for stale review', async () => {
    let detail: AdminPermissionRequestRow = { ...REQUESTS[0] };
    const requests = [detail];
    installFetch({
      requests,
      detail: () => adminDetailFixture(detail),
      decision: {
        status: 409,
        body: { code: 'conflict.stale_write', message: 'stale', detail: { current_revision: 8 } },
      },
    });
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'preserved review' } });

    detail = { ...detail, status: 'needs_more_info', revision: 8, reason: 'latest request' };
    requests[0] = detail;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['permission-requests', 'review'] });
    });

    await within(screen.getByTestId('permission-requests-list')).findByText(
      '표시할 요청이 없습니다.',
    );
    expect(router.state.location.search).toEqual({ selected: REQUESTS[0].id });
    expect(screen.getByLabelText(/^사유/)).toHaveValue('preserved review');
    expect(screen.getByTestId('permission-decision-submit')).toBeEnabled();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await screen.findByText('latest request');
    expect(screen.getByTestId('permission-request-stale-alert')).toHaveTextContent(
      ADMIN_PERMISSIONS_COPY.reviewAgain,
    );
    expect(screen.getByLabelText(/^사유/)).toHaveValue('');
    expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(decisionPosts()).toHaveLength(1);
    const post = decisionPosts()[0];
    if (!post) throw new Error('Expected the stale decision POST');
    expect(JSON.parse(post[1].body as string)).toEqual({
      expected_revision: 7,
      reason: 'preserved review',
    });
    expect(router.state.location.search).toEqual({ selected: REQUESTS[0].id });
  });

  test('selected GET renders every supplied server risk signal and review fact', async () => {
    installFetch({
      detail: (row) =>
        adminDetailFixture(row, false, 'allowed', { risk_indicators: RISK_INDICATORS }),
    });
    renderRoute();

    const review = await screen.findByTestId('permission-request-risk-review');
    expect(review).toHaveTextContent('검토 시 확인할 사항');
    expect(review).toHaveTextContent('요청자 역할');
    expect(review).toHaveTextContent('사용자');
    expect(review).toHaveTextContent('요청 범위의 현재 권한');
    expect(review).toHaveTextContent('권한 없음');
    expect(review).toHaveTextContent('검토 권한');
    expect(review).toHaveTextContent('관리자 권한');
    expect(review).toHaveTextContent('민감한 권한 · 전체 읽기');
    expect(review).toHaveTextContent('전체 범위');
    expect(review).toHaveTextContent('요청 만료일 없음');
    expect(review).toHaveTextContent('겹치는 활성 차단 1건');
    expect(review).toHaveTextContent('겹치는 활성 차단 1건 · 전체');
  });

  test.each(['new decision', 'another request'] as const)(
    'detail revision refetch exposes the discarded reason until %s, without posting',
    async (dismissal) => {
      let revision = 7;
      installFetch({ detail: (row) => adminDetailFixture({ ...row, revision }) });
      const { router, queryClient } = buildHarness();
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
      await screen.findByTestId('permission-decision-section');
      fireEvent.click(screen.getByRole('radio', { name: '거절' }));
      fireEvent.change(screen.getByLabelText(/^사유/), {
        target: { value: 'discarded Admin reason' },
      });
      revision = 8;
      await act(async () => {
        await queryClient.invalidateQueries({
          queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
        });
      });
      const notice = await screen.findByTestId('permission-decision-reset-notice');
      expect(screen.getByTestId('permission-decision-section')).toContainElement(notice);
      expect(notice).toHaveTextContent(
        '다른 곳에서 요청이 변경되어 작성 중이던 결정을 초기화했습니다.',
      );
      expect(notice).toHaveTextContent('discarded Admin reason');
      expect(screen.getByLabelText(/^사유/)).toHaveValue('');
      expect(screen.getByRole('radio', { name: '거절' })).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
      await act(async () => {
        await Promise.resolve();
      });
      expect(decisionPosts()).toHaveLength(0);
      if (dismissal === 'new decision') {
        fireEvent.click(screen.getByRole('radio', { name: '거절' }));
      } else {
        fireEvent.mouseDown(screen.getByRole('tab', { name: /^추가 정보 필요/ }));
        await screen.findByText(REQUESTS[1].reason);
      }
      expect(screen.queryByTestId('permission-decision-reset-notice')).not.toBeInTheDocument();
    },
  );

  test.each([
    { action: '거절', status: 'rejected' },
    { action: '추가 정보 요청', status: 'needs_more_info' },
  ] as const)(
    'a $action this form submitted does not show the changed-elsewhere reset notice',
    async ({ action, status }) => {
      // Real order, no artificial delay: the detail refetch with revision+1 resolves, the mutation
      // settles in the following microtask, and React renders both in one batch.
      installFetch({
        detail: (row) =>
          decisionPosts().length > 0
            ? adminDetailFixture({ ...row, revision: 8, status })
            : adminDetailFixture(row),
      });
      renderRoute();
      await screen.findByTestId('permission-decision-section');
      fireEvent.click(screen.getByRole('radio', { name: action }));
      fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'my own reason' } });
      fireEvent.click(screen.getByTestId('permission-decision-submit'));
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('권한 요청이 처리되었습니다.'),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      expect(screen.queryByTestId('permission-decision-reset-notice')).not.toBeInTheDocument();
      expect(
        screen.queryByText(ADMIN_PERMISSIONS_COPY.discardedDecisionReason, { exact: false }),
      ).not.toBeInTheDocument();
    },
  );

  test("an external revision landing while this form's decision POST is pending keeps the notice and reason", async () => {
    let revision = 7;
    installFetch({ detail: (row) => adminDetailFixture({ ...row, revision }) });
    const fastFetch = globalThis.fetch;
    let releasePost: () => void = () => {};
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST')
        await new Promise<void>((resolve) => {
          releasePost = resolve;
        });
      return fastFetch(input, init);
    }) as typeof globalThis.fetch;
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'pending reason' } });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    revision = 9;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });
    const notice = await screen.findByTestId('permission-decision-reset-notice');
    expect(notice).toHaveTextContent('다른 곳에서 요청이 변경되어');
    expect(notice).toHaveTextContent('pending reason');
    releasePost();
  });

  test('same-ID revision updates its server risk evidence and clears the review draft', async () => {
    let revision = 7;
    const workspaceSignal: PermissionRiskIndicator = {
      code: 'workspace_scope',
      evidence: { managed_system_id: null },
    };
    const activeDenySignal: PermissionRiskIndicator = {
      code: 'active_deny',
      evidence: {
        denies: [{ id: '55555555-5555-4555-8555-555555555555', managed_system_id: null }],
      },
    };
    installFetch({
      detail: (row) =>
        adminDetailFixture({ ...row, revision }, false, 'allowed', {
          risk_indicators: [revision === 7 ? workspaceSignal : activeDenySignal],
        }),
    });
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText('전체 범위');
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByLabelText(/^사유/), {
      target: { value: 'old risk review' },
    });

    revision = 8;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });

    await screen.findByText('겹치는 활성 차단 1건 · 전체');
    const review = screen.getByTestId('permission-request-risk-review');
    expect(review).toHaveTextContent('겹치는 활성 차단 1건');
    expect(screen.queryByText('전체 범위')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('old risk review')).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
    expect(decisionPosts()).toHaveLength(0);
  });

  test('unchanged selected-detail refetch keeps its supplied risk evidence and draft', async () => {
    const noExpirationSignal: PermissionRiskIndicator = {
      code: 'no_expiration',
      evidence: { requested_expiration: null },
    };
    installFetch({
      detail: (row) =>
        adminDetailFixture(row, false, 'allowed', {
          risk_indicators: [noExpirationSignal],
        }),
    });
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByText('요청 만료일 없음');
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByLabelText(/^사유/), {
      target: { value: 'keep this review' },
    });

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });

    expect(screen.getByTestId('permission-request-risk-review')).toHaveTextContent(
      '요청 만료일 없음',
    );
    expect(screen.getByLabelText(/^사유/)).toHaveValue('keep this review');
    expect(screen.getByTestId('permission-decision-submit')).toBeEnabled();
  });

  test('same-ID revision refresh clears decision, reason, self envelope and expiry without resubmitting', async () => {
    let row: AdminPermissionRequestRow = { ...REQUESTS[0] };
    installFetch({ actorId: row.requester_actor_id, detail: () => adminDetailFixture(row, true) });
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'old reason' } });
    fireEvent.change(screen.getByLabelText(/정책 근거/), {
      target: { value: 'old policy citation' },
    });
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: 'old absence reason' },
    });
    fireEvent.click(screen.getByRole('radio', { name: '만료일 변경' }));
    fireEvent.change(screen.getByLabelText('새 만료일'), { target: { value: '2099-12-31' } });
    row = {
      ...row,
      revision: 8,
      reason: 'edited request',
      requested_managed_system_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    };
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', row.id],
      });
    });
    await screen.findByText('edited request');
    expect(screen.getByLabelText(/^사유/)).toHaveValue('');
    expect(screen.queryByTestId('self-approval-audit-capture')).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(decisionPosts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    expect(screen.getByLabelText(/정책 근거/)).toHaveValue('');
    expect(screen.getByLabelText(/동료 검토자 부재 사유/)).toHaveValue('');
    expect(screen.getByRole('radio', { name: '요청 만료일 유지 · 만료 없음' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByLabelText('새 만료일')).toHaveValue('');
  });

  test('an unchanged background refetch keeps the decision draft intact', async () => {
    installFetch();
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'kept review' } });
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });
    await waitFor(() => expect(screen.getByLabelText(/^사유/)).toHaveValue('kept review'));
    expect(screen.getByRole('radio', { name: '승인' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('permission-decision-submit')).toBeEnabled();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    expect(JSON.parse(present(decisionPosts()[0])[1].body as string)).toEqual({
      expected_revision: 7,
      reason: 'kept review',
    });
  });

  test.each([false, true])(
    'stale conflict refetches selected detail and never resubmits (failed refetch: %s)',
    async (failedRead) => {
      let reads = 0;
      installFetch({
        detail: (row) => {
          reads += 1;
          return adminDetailFixture({
            ...row,
            revision: reads === 1 ? 7 : 8,
            reason: reads === 1 ? row.reason : 'latest ask',
          });
        },
        decision: {
          status: 409,
          body: { code: 'conflict.stale_write', message: 'stale', detail: { current_revision: 8 } },
        },
      });
      const base = globalThis.fetch;
      let selectedReads = 0;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === `/permissions/requests/${REQUESTS[0].id}`) {
          selectedReads += 1;
          if (failedRead && selectedReads > 1)
            return response({ code: 'internal.unexpected', message: 'read failed' }, 500);
        }
        return base(input, init);
      }) as typeof fetch;
      renderRoute();
      await screen.findByTestId('permission-decision-section');
      fireEvent.click(screen.getByRole('radio', { name: '승인' }));
      fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'old review' } });
      fireEvent.click(screen.getByTestId('permission-decision-submit'));
      if (failedRead) {
        expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
        expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument();
        expect(within(screen.getByTestId('permission-request-detail-panel')).getByText(REQUESTS[0].reason)).toBeVisible();
        expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
        fireEvent.click(screen.getByTestId('permission-decision-submit'));
      } else {
        await screen.findByText('latest ask');
        expect(screen.getByLabelText(/^사유/)).toHaveValue('');
        expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
        fireEvent.click(screen.getByTestId('permission-decision-submit'));
      }
      await act(async () => {
        await Promise.resolve();
      });
      expect(selectedReads).toBe(2);
      expect(decisionPosts()).toHaveLength(1);
    },
  );

  test('an unchanged background refetch during a pending decision neither resets the lock nor duplicates the POST', async () => {
    installFetch();
    const base = globalThis.fetch;
    let finish: ((value: Response) => void) | undefined;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : base(input, init),
    ) as typeof fetch;
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(decisionPosts()).toHaveLength(1);
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(decisionPosts()).toHaveLength(1);
    await act(async () => {
      finish?.(
        response({
          id: REQUESTS[0].id,
          revision: 8,
          status: 'approved',
          updated_at: '2026-10-13T00:00:00.000Z',
        }),
      );
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(decisionPosts()).toHaveLength(1);
  });

  test('an unchanged background refetch does not rotate the identical retry key', async () => {
    installFetch({
      detail: (row) => adminDetailFixture({ ...row, revision: 7 }),
      decision: { status: 500, body: { code: 'internal.unexpected', message: 'uncertain' } },
    });
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });
    await waitFor(() => expect(screen.getByTestId('permission-decision-submit')).toBeEnabled());
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(2));
    expect(new Headers(present(decisionPosts()[1])[1].headers).get('Idempotency-Key')).toBe(
      new Headers(present(decisionPosts()[0])[1].headers).get('Idempotency-Key'),
    );
  });

  test('stale review latches a persistent focused inline notice until a new action is picked', async () => {
    let reads = 0;
    installFetch({
      detail: (row) => {
        reads += 1;
        return adminDetailFixture({
          ...row,
          revision: reads === 1 ? 7 : 8,
          reason: reads === 1 ? row.reason : 'latest ask',
        });
      },
      decision: {
        status: 409,
        body: { code: 'conflict.stale_write', message: 'stale', detail: { current_revision: 8 } },
      },
    });
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await screen.findByText('latest ask');
    const alerts = screen.getAllByText(ADMIN_PERMISSIONS_COPY.reviewAgain);
    expect(alerts).toHaveLength(1);
    const alert = screen.getByTestId('permission-request-stale-alert');
    await waitFor(() => expect(alert).toHaveFocus());
    // The notice persists after the refetch-triggered remount has settled.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('permission-request-stale-alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    expect(screen.queryByTestId('permission-request-stale-alert')).not.toBeInTheDocument();
  });

  test('stale stays blocked while selected refetch is pending even if expiry controls reset mutation errors', async () => {
    let reads = 0;
    installFetch({
      decision: {
        status: 409,
        body: { code: 'conflict.stale_write', message: 'stale', detail: { current_revision: 8 } },
      },
    });
    const base = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `/permissions/requests/${REQUESTS[0].id}` && ++reads > 1)
        return new Promise<Response>(() => {});
      return base(input, init);
    }) as typeof fetch;
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(reads).toBe(2));
    const clear = screen.queryByRole('radio', { name: '만료 없음' });
    if (clear) fireEvent.click(clear);
    expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(decisionPosts()).toHaveLength(1);
  });

  test('uncertain failure retries the identical intent key and rotates after explicit new revision review', async () => {
    let revision = 7;
    installFetch({
      detail: (row) => adminDetailFixture({ ...row, revision }),
      decision: { status: 500, body: { code: 'internal.unexpected', message: 'uncertain' } },
    });
    const { router, queryClient } = buildHarness();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(2));
    const key = (index: number) =>
      new Headers(present(decisionPosts()[index])[1].headers).get('Idempotency-Key');
    expect(key(1)).toBe(key(0));
    revision = 8;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });
    await waitFor(() => expect(screen.getByTestId('permission-decision-submit')).toBeDisabled());
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'fresh review' } });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(3));
    expect(key(2)).not.toBe(key(0));
    expect(JSON.parse(present(decisionPosts()[2])[1].body as string)).toEqual({
      expected_revision: 8,
      reason: 'fresh review',
    });
  });

  test('an old pending decision completion cannot change or populate the new selection', async () => {
    installFetch();
    const base = globalThis.fetch;
    let finish: ((value: Response) => void) | undefined;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : base(input, init),
    ) as typeof fetch;
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^추가 정보 필요/ }));
    await screen.findByText('need detail');
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'new selection review' } });
    await act(async () => {
      finish?.(
        response({
          id: REQUESTS[0].id,
          revision: 8,
          status: 'approved',
          updated_at: '2026-10-13T00:00:00.000Z',
        }),
      );
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.getByText('need detail')).toBeInTheDocument();
    expect(screen.getByLabelText(/^사유/)).toHaveValue('new selection review');
    expect(decisionPosts()).toHaveLength(1);
  });

  test.each(['option', 'radio'] as const)('shows distinct approval scopes as %ss and posts the selected target', async (role) => {
    const alpha = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Alpha', slug: 'alpha' };
    const otherAlpha = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Alpha', slug: 'other-alpha' };
    const reporting = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Alpha (alpha)', slug: 'reporting' };
    const beta = { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: 'Beta', slug: 'beta' };
    installFetch({
      requests: [{ ...REQUESTS[0], requested_capability: 'survey.export' }],
      managedSystems: [alpha, otherAlpha, reporting, beta],
      detail: (row) => ({
        ...adminDetailFixture(row),
        allowed_actions: ['approve'],
        approval_scope_candidates: [
          { managed_system_id: null },
          { managed_system_id: alpha.id },
          { managed_system_id: otherAlpha.id },
          { managed_system_id: reporting.id },
        ],
      }),
    });
    renderRoute(role === 'radio' ? () => (
      <PermissionRequestsScreen renderDetail={({ body, footer }) => <><main>{body}</main><footer>{footer}</footer></>} />
    ) : undefined);
    await screen.findByTestId('permission-decision-section');
    expect(screen.queryByRole('radio', { name: '거절' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '추가 정보 요청' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '명시적 거부' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    const scope = role === 'option' ? (() => {
      const select = screen.getByRole('combobox', { name: '승인 범위' });
      fireEvent.keyDown(select, { key: 'ArrowDown' });
      return select;
    })() : null;
    expect(await screen.findByRole(role, { name: 'Alpha (alpha)' })).toBeEnabled();
    const selectedLabel = 'Alpha (other-alpha)';
    const candidate = screen.getByRole(role, { name: selectedLabel });
    expect(candidate).toBeEnabled();
    expect(screen.getByRole(role, { name: /^전체/ })).toBeInTheDocument();
    expect(screen.queryByRole(role, { name: /^Beta/ })).not.toBeInTheDocument();
    expect(screen.getByRole(role, { name: 'Alpha (alpha) (reporting)' })).toBeEnabled();
    fireEvent.click(candidate);
    if (scope) {
      expect(scope).toHaveTextContent(selectedLabel);
    } else {
      expect(candidate).toBeChecked();
    }
    {
      const preview = present(screen.getByText('승인 후 열리는 것').parentElement);
      expect(preview).toHaveTextContent(/ · Alpha \(other-alpha\)$/);
    }
    const submit = screen.getByTestId('permission-decision-submit');
    if (role === 'radio') {
      expect(within(screen.getByRole('contentinfo')).getByTestId('permission-decision-submit')).toBe(submit);
    }
    expect(submit).toHaveAccessibleDescription(/Alpha \(other-alpha\)/);
    expect(submit).not.toHaveAccessibleDescription(new RegExp(otherAlpha.id));
    fireEvent.change(screen.getByLabelText('사유 · 필수'), { target: { value: 'Review survey export' } });
    fireEvent.click(submit);
    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    expect(JSON.parse(present(decisionPosts()[0])[1].body as string)).toEqual({
      expected_revision: 7,
      granted_managed_system_id: otherAlpha.id,
      reason: 'Review survey export',
    });
    if (scope) expect(screen.getByTestId('permission-request-detail-panel')).toHaveTextContent('전체');
  });

  test('explains a scope removed by a same-revision detail refresh and requires an explicit replacement', async () => {
    const alpha = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Alpha', slug: 'alpha' };
    let candidates: Array<{ managed_system_id: string | null }> = [
      { managed_system_id: null },
      { managed_system_id: alpha.id },
    ];
    installFetch({
      requests: [{ ...REQUESTS[0], requested_capability: 'survey.export' }],
      managedSystems: [alpha],
      detail: row => ({ ...adminDetailFixture(row), approval_scope_candidates: candidates }),
    });
    const { router, queryClient } = buildHarness(() => (
      <PermissionRequestsScreen renderDetail={({ body, footer }) => <><main>{body}</main><footer>{footer}</footer></>} />
    ));
    render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Alpha' }));
    fireEvent.change(screen.getByLabelText('사유 · 필수'), { target: { value: 'Review survey export' } });
    const submit = within(screen.getByRole('contentinfo')).getByTestId('permission-decision-submit');
    expect(submit).toHaveAccessibleDescription(/Alpha/);

    candidates = [{ managed_system_id: null }];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['permission-requests', 'admin-detail', REQUESTS[0].id],
      });
    });
    await waitFor(() => expect(screen.queryByRole('radio', { name: 'Alpha' })).not.toBeInTheDocument());
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    await act(async () => { await Promise.resolve(); });
    expect(decisionPosts()).toHaveLength(0);
    const reselect = '선택한 승인 범위를 더 이상 사용할 수 없습니다. 승인 범위를 다시 선택하세요.';
    // The status by the scope choice, and again under the footer button it blocks (#2574).
    expect(screen.getAllByText(reselect).map((node) => node.getAttribute('role'))).toEqual(['status', null]);
    expect(submit).toHaveAccessibleDescription(reselect);
    expect(screen.queryByText('승인 후 열리는 것')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: '항목별 요청 범위' }));
    expect(submit).toBeEnabled();
    expect(submit).toHaveAccessibleDescription(/전체 시스템/);
    fireEvent.click(submit);
    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    expect(JSON.parse(present(decisionPosts()[0])[1].body as string)).toEqual({
      expected_revision: 7,
      reason: 'Review survey export',
    });
  });

  test('folds unresolved approval IDs under Original and keeps an unidentified requested system unapprovable', async () => {
    const requestedSystem = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const alternateSystem = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    installFetch({
      managedSystems: [],
      detail: (row) => ({
        ...adminDetailFixture({ ...row, requested_managed_system_id: requestedSystem }),
        allowed_actions: ['approve'],
        approval_scope_candidates: [
          { managed_system_id: requestedSystem },
          { managed_system_id: alternateSystem },
        ],
      }),
    });
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    const decision = within(screen.getByTestId('permission-decision-section'));
    await decision.findByRole('button', { name: '시스템 이름 다시 불러오기' });
    const original = present(screen.getByText('원본').closest('details'));
    expect(original).not.toHaveAttribute('open');
    expect(original).toHaveTextContent(requestedSystem);
    expect(original).toHaveTextContent(alternateSystem);
    expect(decision.getByTestId('permission-decision-submit')).toBeDisabled();
    expect(decision.getByTestId('permission-decision-submit')).toHaveAccessibleDescription('시스템 이름 확인 불가');
    expect(decision.queryByText(requestedSystem)).not.toBeInTheDocument();
    expect(decision.queryByText(alternateSystem)).not.toBeInTheDocument();
    fireEvent.click(decision.getByTestId('permission-decision-submit'));
    expect(decisionPosts()).toHaveLength(0);
  });

  test('two submits in the same event turn send one decision intent', async () => {
    installFetch();
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    await act(async () => {
      fireEvent.click(screen.getByTestId('permission-decision-submit'));
      fireEvent.click(screen.getByTestId('permission-decision-submit'));
      await Promise.resolve();
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(decisionPosts()).toHaveLength(1);
  });

  test('switching request IDs clears the decision and reason and posts the new selected revision', async () => {
    installFetch();
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'first request draft' } });
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^추가 정보 필요/ }));
    await screen.findByText('need detail');
    expect(screen.getByLabelText(/^사유/)).toHaveValue('');
    expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: '추가 정보 요청' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: 'new question' } });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    expect(present(decisionPosts()[0])[0]).toBe(`/permissions/requests/${REQUESTS[1].id}/need-more-info`);
    expect(JSON.parse(present(decisionPosts()[0])[1].body as string)).toEqual({
      expected_revision: 7,
      note: 'new question',
    });
  });

  test('cancelled history uses the withdrawal label and has no decision controls', async () => {
    installFetch({ requests: [{ ...REQUESTS[0], status: 'cancelled' }] });
    renderRoute();
    await screen.findByRole('tab', { name: /^전체/ });
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^전체/ }));
    await waitFor(() =>
      expect(screen.getByTestId('permission-request-detail-panel')).toHaveTextContent('철회'),
    );
    expect(screen.queryByTestId('permission-decision-section')).not.toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(5);
  });

  test('renders five client tabs and filters mixed request statuses', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /^검토 중\s*,\s*1$/ })).toBeInTheDocument(),
    );
    expect(screen.getAllByRole('tab')).toHaveLength(5);
    expect(
      within(screen.getByTestId('permission-requests-list')).getByText('전체 읽기', {
        exact: false,
      }),
    ).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^승인됨\s*,\s*1$/ }));
    await waitFor(() =>
      expect(
        within(screen.getByTestId('permission-requests-list')).getByText(
          '관리자 권한',
          {
            exact: false,
          },
        ),
      ).toBeInTheDocument(),
    );
    expect(
      within(screen.getByTestId('permission-requests-list')).queryByText('전체 읽기', {
        exact: false,
      }),
    ).not.toBeInTheDocument();
  });

  test('keeps the detail panel closed until a row is selected or the tab changes', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-request-detail-panel')).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    await waitFor(() =>
      expect(screen.queryByTestId('permission-request-detail-panel')).not.toBeInTheDocument(),
    );

    fireEvent.mouseDown(screen.getByRole('tab', { name: /^추가 정보 필요\s*,\s*1$/ }));
    await waitFor(() =>
      expect(screen.getByTestId('permission-request-detail-panel')).toBeInTheDocument(),
    );
  });

  test('selects the first visible request when a selected request drops out on tab change', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-request-detail-panel')).toBeInTheDocument(),
    );

    fireEvent.mouseDown(screen.getByRole('tab', { name: /^승인됨\s*,\s*1$/ }));

    await waitFor(() =>
      expect(screen.getByTestId('permission-request-detail-panel')).toHaveTextContent(
        '관리자 권한',
      ),
    );
  });

  test.each([
    ['승인', '/approve', '승인 사유', { reason: '승인 사유' }],
    ['추가 정보 요청', '/need-more-info', '추가 정보 사유', { note: '추가 정보 사유' }],
    ['거절', '/reject', '정책 사유', { reason: '정책 사유' }],
    ['명시적 거부', '/deny', '명시적 거부 사유', { reason: '명시적 거부 사유' }],
  ])(
    'posts %s to %s with its exact decision body and an Idempotency-Key',
    async (action, suffix, reason, expectedBody) => {
      installFetch();
      renderRoute();
      await waitFor(() =>
        expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
      );
      fireEvent.click(screen.getByRole('radio', { name: action }));
      if (reason)
        fireEvent.change(screen.getByLabelText(/사유/), {
          target: { value: reason },
        });
      fireEvent.click(screen.getByTestId('permission-decision-submit'));
      await waitFor(() => {
        const posts = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
          ([, init]) => init?.method === 'POST',
        );
        expect(posts).toHaveLength(1);
      });
      const post = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
        ([, candidate]) => candidate?.method === 'POST',
      );
      if (!post) throw new Error('Expected a decision POST request');
      const [url, init] = post;
      expect(url).toBe(`/permissions/requests/${REQUESTS[0].id}${suffix}`);
      expect(new Headers(init.headers).get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/i);
      expect(JSON.parse(init.body as string)).toEqual({ ...expectedBody, expected_revision: 7 });
    },
  );

  test.each([
    ['mouse', ''],
    ['mouse', '   '],
    ['keyboard', ''],
    ['keyboard', '   '],
  ])(
    '#1184 U3-4 %s reject with reason %j shows the inline error, focuses the reason and sends nothing',
    async (input, reason) => {
      installFetch();
      renderRoute();
      await waitFor(() =>
        expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
      );
      fireEvent.click(screen.getByRole('radio', { name: '거절' }));
      const field = screen.getByLabelText(/사유/);
      if (reason) fireEvent.change(field, { target: { value: reason } });
      const submit = screen.getByTestId('permission-decision-submit');
      if (input === 'mouse') {
        fireEvent.click(submit);
      } else {
        submit.focus();
        await userEvent.keyboard('{Enter}');
      }

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('거절 사유를 입력해 주세요.');
      expect(field).toHaveFocus();
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAttribute('aria-describedby', alert.id);
      await act(async () => {
        await Promise.resolve();
      });
      const posts = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([, init]) => init?.method === 'POST',
      );
      expect(posts).toHaveLength(0);

      fireEvent.change(field, { target: { value: '사유' } });
      expect(screen.queryByText('거절 사유를 입력해 주세요.')).not.toBeInTheDocument();
    },
  );

  test('#524 no decision is pre-selected on entry, and submit stays disabled until one is chosen explicitly', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );

    for (const label of ['승인', '추가 정보 요청', '거절', '명시적 거부']) {
      expect(screen.getByRole('radio', { name: label })).toHaveAttribute('aria-checked', 'false');
    }
    expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    expect(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
        ([, init]) => init?.method === 'POST',
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    expect(screen.getByRole('radio', { name: '승인' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('permission-decision-submit')).toBeEnabled();
  });

  test('the self-approval audit preview names both actors in plain Korean without debug keys', async () => {
    installFetch({
      actorId: REQUESTS[0].requester_actor_id,
      detail: (row) =>
        adminDetailFixture(row, true, 'allowed', {
          requester: { id: row.requester_actor_id, display_name: '김하나', role_level: 'admin' },
        }),
    });
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));

    const capture = screen.getByTestId('self-approval-audit-capture');
    expect(capture).toHaveTextContent('감사 로그에 본인 승인으로 기록됩니다');
    await waitFor(() => expect(capture).toHaveTextContent('승인자: Admin · 요청자: 김하나'));
    expect(capture.textContent).not.toMatch(
      /SELF_APPROVAL|label:|actor:|subject:|policy_citation|no_peer_reviewer|aaaaaaaa/,
    );
  });

  // #2574 variant b: the capture can sit far above the footer button, so the button names what is missing.
  test('self-approval names the short audit fields under the disabled submit until both reach 8 characters', async () => {
    installFetch({ actorId: REQUESTS[0].requester_actor_id });
    renderRoute();
    await screen.findByTestId('permission-decision-section');
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    const submit = screen.getByTestId('permission-decision-submit');
    const incomplete = '정책 근거와 동료 검토자 부재 사유를 각각 8자 이상 입력하면 승인할 수 있습니다.';
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription(expect.stringContaining(incomplete));

    fireEvent.change(screen.getByLabelText(/정책 근거/), { target: { value: '운영 정책 §4.3 범위' } });
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), { target: { value: '다른 검토자가 모두 부재중' } });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(submit).not.toHaveAccessibleDescription(expect.stringContaining(incomplete));
  });

  test("AC-4 shows audit capture only for this Admin's approve action, not another request or another action", async () => {
    installFetch({ actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1' });
    renderRoute();

    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );
    expect(screen.queryByTestId('self-approval-audit-capture')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    expect(screen.getByTestId('self-approval-audit-capture')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    expect(screen.queryByTestId('self-approval-audit-capture')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    expect(screen.getByTestId('self-approval-audit-capture')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: /^추가 정보 필요\s*,\s*1$/ }));
    await waitFor(() =>
      expect(screen.queryByTestId('self-approval-audit-capture')).not.toBeInTheDocument(),
    );
  });

  test('AC-5 requires two trimmed eight-character audit fields and posts their exact envelope', async () => {
    installFetch({ actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1' });
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    await waitFor(() =>
      expect(screen.getByTestId('self-approval-audit-capture')).toBeInTheDocument(),
    );

    const submit = screen.getByTestId('permission-decision-submit');
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/정책 근거/), {
      target: { value: '  policy7  ' },
    });
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: '  reviewer absence  ' },
    });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/정책 근거/), {
      target: { value: '  policy-8  ' },
    });
    expect(submit).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: '  absence  ' },
    });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: '  reviewer  ' },
    });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    const [, init] = present(decisionPosts()[0]);
    expect(JSON.parse(init.body as string)).toEqual({
      expected_revision: 7,
      self_approval: {
        policy_citation: 'policy-8',
        peer_reviewer_absence: 'reviewer',
      },
    });
  });

  test('AC-6 disables self-approval under forbidden workspace policy without posting', async () => {
    installFetch({
      actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      selfApprovalPolicy: 'forbidden',
    });
    renderRoute();
    await waitFor(() =>
      expect(screen.getByText(/운영 정책에서 직접 승인을 금지합니다/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('radio', { name: '승인' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '승인' })).toHaveClass('disabled:opacity-50', 'disabled:pointer-events-none');
    expect(screen.getByTestId('permission-decision-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    expect(decisionPosts()).toHaveLength(0);
  });

  test('AC-7 blocks self-approval while workspace settings fail or remain unresolved, and handles a backend denial once allowed', async () => {
    for (const selfApprovalPolicy of ['error', 'pending'] as const) {
      installFetch({
        actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
        selfApprovalPolicy,
      });
      renderRoute();
      await waitFor(() =>
        expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
      );
      if (selfApprovalPolicy === 'error') {
        await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
        expect(screen.getByRole('button', { name: '다시 확인' })).toBeInTheDocument();
      } else {
        expect(screen.getByText('직접 승인 정책을 확인하는 중입니다.')).toBeInTheDocument();
      }
      expect(screen.getByRole('radio', { name: '승인' })).toBeDisabled();
      expect(decisionPosts()).toHaveLength(0);
      cleanup();
    }

    installFetch({
      actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      selfApprovalPolicy: 'allowed',
      decision: {
        status: 403,
        body: { code: 'permission.denied', message: 'self-approval denied' },
      },
    });
    renderRoute();
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: '승인' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    await waitFor(() =>
      expect(screen.getByTestId('self-approval-audit-capture')).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText(/정책 근거/), {
      target: { value: 'policy-8' },
    });
    fireEvent.change(screen.getByLabelText(/동료 검토자 부재 사유/), {
      target: { value: 'reviewer absence' },
    });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));

    await waitFor(() => expect(decisionPosts()).toHaveLength(1));
    const [, init] = present(decisionPosts()[0]);
    expect(JSON.parse(init.body as string)).toEqual({
      expected_revision: 7,
      self_approval: {
        policy_citation: 'policy-8',
        peer_reviewer_absence: 'reviewer absence',
      },
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('권한이 없습니다.'));
  });

  test('re-mints the Idempotency-Key after a successful decision', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));

    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() =>
      expect(
        (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
          ([, init]) => init?.method === 'POST',
        ),
      ).toHaveLength(1),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('권한 요청이 처리되었습니다.'));
    await waitFor(() => expect(screen.getByTestId('permission-decision-submit')).toBeDisabled());
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() =>
      expect(
        (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
          ([, init]) => init?.method === 'POST',
        ),
      ).toHaveLength(2),
    );

    const posts = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([, init]) => init?.method === 'POST',
    );
    const [firstPost, secondPost] = posts;
    if (!firstPost || !secondPost) throw new Error('Expected two decision POST requests');
    expect(new Headers(secondPost[1].headers).get('Idempotency-Key')).not.toBe(
      new Headers(firstPost[1].headers).get('Idempotency-Key'),
    );
  });

  test('blocks an empty reject reason, allows empty approve, refetches after success and stale write', async () => {
    let listCalls = 0;
    installFetch({
      onList: () => {
        listCalls += 1;
      },
    });
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    expect(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
        ([, init]) => init?.method === 'POST',
      ),
    ).toBe(false);
    fireEvent.change(screen.getByLabelText(/사유/), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    expect(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
        ([, init]) => init?.method === 'POST',
      ),
    ).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));

    installFetch({
      decision: {
        status: 409,
        body: { code: 'conflict.stale_write', message: 'stale', detail: { current_revision: 8 } },
      },
      onList: () => {
        listCalls += 1;
      },
    });
    await waitFor(() => expect(screen.getByTestId('permission-decision-submit')).toBeDisabled());
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '요청 내용이 변경되었습니다. 최신 요청을 확인한 후 다시 시도해 주세요.',
      ),
    );
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(3));
  });

  test('blocks a whitespace-only deny reason', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('radio', { name: '명시적 거부' }));
    fireEvent.change(screen.getByLabelText(/사유/), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));

    expect(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
        ([, init]) => init?.method === 'POST',
      ),
    ).toBe(false);
  });

  test('blocks an empty or whitespace-only need-more-info note', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('radio', { name: '추가 정보 요청' }));
    expect(screen.getByLabelText('사유 · 필수')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    fireEvent.change(screen.getByLabelText(/사유/), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByTestId('permission-decision-submit'));

    expect(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
        ([, init]) => init?.method === 'POST',
      ),
    ).toBe(false);
  });

  test('blocks an empty approve reason for a sensitive capability', async () => {
    installFetch({
      requests: [{ ...REQUESTS[0], requested_capability: 'workspace.admin' }],
    });
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    expect(screen.getByLabelText('사유 · 필수')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));

    expect(
      (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
        ([, init]) => init?.method === 'POST',
      ),
    ).toBe(false);
  });

  test('allows an empty approve reason for a non-sensitive capability', async () => {
    installFetch();
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    expect(screen.getByLabelText('사유 · 선택')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('permission-decision-submit'));

    await waitFor(() =>
      expect(
        (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
          ([, init]) => init?.method === 'POST',
        ),
      ).toBe(true),
    );
  });

  test('shows the errorMapper validation message for a sensitive decision', async () => {
    const envelope = {
      code: 'validation.sensitive_reason_required',
      message: 'reason required',
    } as const;
    installFetch({ decision: { status: 422, body: envelope } });
    renderRoute();
    await waitFor(() =>
      expect(screen.getByTestId('permission-decision-section')).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    fireEvent.click(screen.getByTestId('permission-decision-submit'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(errorMapper(envelope).message));
  });
});
