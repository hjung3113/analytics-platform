import { personStates } from '../../person-states';
// /admin/managed-systems route tests (issue #87 registry rebuild).
// Verifies admin sees the registry + header actions, non-admin sees the
// PermissionGate fallback, the registry renders rows with owner chips +
// analytics-area pills, the requests panel shows the live count, and the
// register dialog surfaces backend envelopes.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { readAdminList } from '../../../lib/api/admin-read-denial';
import { ApiError } from '../../../lib/api/types';
import { createFeatureQueryClient } from '../../../lib/query/query-client';
import { useManagedSystemsRequestsCount } from '../../../features/admin/managed-systems/useManagedSystemsRegistry';
import { type HostSeam, HostSeamProvider } from '../../../lib/host/host-seam';
import { ManagedSystemsAdminPage } from '../screens';
import { tanstackHost } from '../../host-adapters/lib/host/tanstack-host';
import { WORKSPACE_ADMIN_CHECK_KEY } from '../../workspace-admin';

function buildHarness({ initialPath }: { initialPath: string }) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/managed-systems',
    component: ManagedSystemsAdminPage,
  });
  // Stub target for the review-console link.
  const reqRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/permissions/requests',
    component: () => <div>requests console</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, reqRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { router, qc };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function holdResponse() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

interface FetchCase {
  permissionState: 'approved' | 'request_access' | 'blocked_non_requestable';
  managedSystems: Array<Record<string, unknown>>;
  analyticsAreas?: Array<Record<string, unknown>>;
  resolve?: { actors: unknown[]; teams: unknown[] };
  requestsCount?: number;
  createResponse?: { status: number; body: unknown };
  requests?: string[];
}

function installFetch(c: FetchCase) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    c.requests?.push(url);
    if (url.includes('/me/permissions/check')) {
      return jsonResponse({
        state: c.permissionState,
        decision: {
          allow: c.permissionState === 'approved',
          reason: c.permissionState === 'approved' ? undefined : 'no_grant',
          via: c.permissionState === 'approved' ? 'role' : undefined,
          requestable: c.permissionState === 'request_access' ? [{ workspace_id: 'ws' }] : null,
        },
      });
    }
    if (url.includes('/actors/resolve')) {
      return jsonResponse(c.resolve ?? { actors: [], teams: [] });
    }
    if (url.includes('/analytics-areas')) {
      return jsonResponse({
        items: c.analyticsAreas ?? [],
        total: (c.analyticsAreas ?? []).length,
      });
    }
    if (url.endsWith('/permissions/requests') && (!init?.method || init.method === 'GET')) {
      return jsonResponse({ requests: [], count: c.requestsCount ?? 0 });
    }
    if (url.endsWith('/managed-systems/default-diagnostics')) {
      return jsonResponse({ items: [] });
    }
    if (url.includes('/managed-systems/default-candidates')) {
      return jsonResponse({ owners: [], reviewers: [] });
    }
    if (url.includes('/managed-systems') && init?.method === 'POST') {
      const r = c.createResponse ?? { status: 201, body: c.managedSystems[0] };
      return jsonResponse(r.body, r.status);
    }
    if (url.includes('/managed-systems')) {
      const items =
        new URL(url, 'http://localhost').searchParams.get('include_archived') === 'true'
          ? c.managedSystems
          : c.managedSystems.filter((system) => system.archived_at === null);
      return jsonResponse({ items, total: items.length });
    }
    return new Response('not mocked', { status: 500 });
  }) as typeof globalThis.fetch;
}

const TABLEAU = {
  id: 'ms-1',
  workspace_id: 'ws',
  slug: 'tableau',
  name: 'Tableau',
  external_key: null,
  default_owner_actor_id: 'actor-1',
  default_owner_team_id: null,
  archived_at: null,
  archived_by_actor_id: null,
  created_at: '2026-05-17T00:00:00Z',
  updated_at: '2026-05-17T00:00:00Z',
};
const ARCHIVED_LOOKER = {
  ...TABLEAU,
  id: 'ms-archived',
  slug: 'looker',
  name: 'Looker',
  archived_at: '2026-06-01T00:00:00Z',
};

describe('/admin/managed-systems route', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function renderRoute(host?: HostSeam) {
    const { router, qc } = buildHarness({ initialPath: '/admin/managed-systems' });
    return render(
      <QueryClientProvider client={qc}>
        {host ? (
          <HostSeamProvider value={host}>
            <RouterProvider router={router} />
          </HostSeamProvider>
        ) : (
          <RouterProvider router={router} />
        )}
      </QueryClientProvider>,
    );
  }

  test('keeps a registry draft but blocks its writes if a successful read omits that system', async () => {
    const managedSystems: FetchCase['managedSystems'] = [TABLEAU];
    installFetch({ permissionState: 'approved', managedSystems });
    const { router, qc } = buildHarness({ initialPath: '/admin/managed-systems' });
    render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
    fireEvent.click(await screen.findByTestId('ms-configure-tableau'));
    const name = screen.getByTestId('name-input-tableau');
    fireEvent.change(name, { target: { value: 'Draft system name' } });
    managedSystems.splice(0, 1);
    await act(() => qc.invalidateQueries({ queryKey: ['managed-systems'] }));
    await waitFor(() => expect(screen.getByTestId('save-tableau')).toHaveAttribute('aria-disabled', 'true'));
    expect(name).toHaveValue('Draft system name');
    fireEvent.click(screen.getByTestId('save-tableau'));
    await act(async () => { await Promise.resolve(); });
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([, init]) => init?.method === 'PATCH' || init?.method === 'POST')).toBe(false);
  });

  test('bounds count recovery when the gate reopens after a persistent count refusal', async () => {
    installFetch({ permissionState: 'approved', managedSystems: [TABLEAU] });
    const fetchRegistry = globalThis.fetch;
    const approval = { state: 'approved', decision: { allow: true } };
    const firstRecheck = holdResponse();
    const secondRecheck = holdResponse();
    const unexpectedRead = holdResponse();
    const rechecks = [firstRecheck, secondRecheck];
    let countReads = 0;
    let pointChecks = 0;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/me/permissions/check')) {
        if (pointChecks++ > 0) {
          await rechecks.shift()?.promise;
        }
        return jsonResponse(approval);
      }
      if (url.endsWith('/permissions/requests')) {
        countReads += 1;
        if (countReads > 2) await unexpectedRead.promise;
        return jsonResponse({ code: 'permission.denied', message: 'denied' }, 403);
      }
      return fetchRegistry(input, init);
    };
    const { unmount } = renderRoute();
    try {
      await waitFor(() => {
        expect(pointChecks).toBe(2);
        expect(screen.queryByRole('heading', { name: '레지스트리' })).not.toBeInTheDocument();
      });
      await act(async () => firstRecheck.release());
      await waitFor(() => {
        expect(pointChecks).toBe(3);
        expect(screen.queryByRole('heading', { name: '레지스트리' })).not.toBeInTheDocument();
      });
      await act(async () => secondRecheck.release());
      await waitFor(() => {
        expect(screen.getByTestId('managed-systems-registry')).toBeInTheDocument();
        expect(countReads).toBe(2);
        expect(pointChecks).toBe(3);
      });
      expect(screen.queryByTestId('ms-requests-count')).not.toBeInTheDocument();
    } finally {
      unmount();
      await act(async () => {
        firstRecheck.release();
        secondRecheck.release();
        unexpectedRead.release();
      });
    }
  });

  test('cancels an admin-only diagnostics read on confirmed loss so its late answer never reaches reapproval', async () => {
    const system = { ...TABLEAU, id: '00000000-0000-4000-8000-0000000000a1' };
    installFetch({ permissionState: 'approved', managedSystems: [system] });
    const fetchRegistry = globalThis.fetch;
    const staleWarning = {
      managed_system_id: system.id,
      workflow: 'voc',
      responsibility: 'owner',
      rule: 'managed_system_owner',
      category: 'missing',
      origin: 'configuration',
      count: 1,
      last_failed_at: null,
    };
    const lateAnswer = holdResponse();
    const freshAnswer = holdResponse();
    const diagnosticsSignals: Array<AbortSignal | undefined> = [];
    let allow = true;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/me/permissions/check')) {
        return jsonResponse(allow
          ? { state: 'approved', decision: { allow: true } }
          : { state: 'blocked_non_requestable', decision: { allow: false, reason: 'no_grant' } });
      }
      if (url.endsWith('/managed-systems/default-diagnostics')) {
        diagnosticsSignals.push(init?.signal ?? undefined);
        const first = diagnosticsSignals.length === 1;
        await (first ? lateAnswer : freshAnswer).promise;
        return jsonResponse({ items: first ? [staleWarning] : [] });
      }
      return fetchRegistry(input, init);
    };
    const { router, qc } = buildHarness({ initialPath: '/admin/managed-systems' });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    try {
      await waitFor(() => {
        expect(screen.getByTestId('managed-systems-registry')).toBeInTheDocument();
        expect(diagnosticsSignals).toHaveLength(1);
      });

      allow = false;
      await act(async () => {
        await expect(readAdminList(qc, ['permission-grants', 'admin'], () =>
          Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' })),
        )).rejects.toBeInstanceOf(ApiError);
      });
      await waitFor(() => expect(screen.queryByTestId('managed-systems-registry')).not.toBeInTheDocument());
      expect(diagnosticsSignals[0]?.aborted).toBe(true);

      await act(async () => lateAnswer.release());
      await waitFor(() =>
        expect(qc.getQueryState(['managed-system-default-diagnostics'])?.fetchStatus ?? 'idle').toBe('idle'));
      expect(qc.getQueryData(['managed-system-default-diagnostics'])).toBeUndefined();

      allow = true;
      await act(async () => {
        await qc.invalidateQueries({ queryKey: WORKSPACE_ADMIN_CHECK_KEY });
      });
      await waitFor(() => {
        expect(screen.getByTestId('managed-systems-registry')).toBeInTheDocument();
        expect(diagnosticsSignals).toHaveLength(2);
      });
      expect(screen.queryByRole('button', { name: 'Tableau 설정 열기' })).not.toBeInTheDocument();
    } finally {
      unmount();
      await act(async () => {
        lateAnswer.release();
        freshAnswer.release();
      });
    }
  });

  test('hides a cached registry count after another admin list returns 403 and the permission check denies access', async () => {
    const response: FetchCase = { permissionState: 'approved', managedSystems: [TABLEAU], requestsCount: 3 };
    installFetch(response);
    const client = new QueryClient();
    await client.fetchQuery({
      queryKey: WORKSPACE_ADMIN_CHECK_KEY,
      queryFn: async () => ({ state: response.permissionState, decision: { allow: response.permissionState === 'approved' } }),
    });
    const { result } = renderHook(() => useManagedSystemsRequestsCount(), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current).toBe(3));

    response.permissionState = 'blocked_non_requestable';
    await act(async () => {
      await expect(readAdminList(client, ['permission-grants', 'admin'], () =>
        Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' })),
      )).rejects.toBeInstanceOf(ApiError);
    });
    await waitFor(() => expect(result.current).toBeUndefined());
  });

  test.each(['login', 'blank', 'uuid'] as const)('renders default system owner and reviewer in the %s state', async state => {
    const { displayName, email, label } = personStates[state];
    installFetch({
      permissionState: 'approved',
      managedSystems: [{ ...TABLEAU, default_reviewer_actor_id: TABLEAU.default_owner_actor_id }],
      resolve: { actors: [{ id: TABLEAU.default_owner_actor_id, display_name: displayName, email }], teams: [] },
    });
    renderRoute();
    expect(await screen.findAllByText(label, { exact: true })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Tableau 설정' }));
    await waitFor(() => {
      expect(screen.getByTestId('edit-default-owner-tableau')).toHaveTextContent(label);
      expect(screen.getByTestId('edit-default-reviewer-tableau')).toHaveTextContent(label);
    });
  });

  test('admin sees the registry, owner chip, area pill, and requests count', async () => {
    installFetch({
      permissionState: 'approved',
      managedSystems: [TABLEAU],
      analyticsAreas: [
        {
          id: 'aa-1',
          workspace_id: 'ws',
          managed_system_id: 'ms-1',
          slug: 'revenue',
          name: 'Revenue',
          owner_team_id: null,
          archived_at: null,
          archived_by_actor_id: null,
          created_at: '2026-05-17T00:00:00Z',
          updated_at: '2026-05-17T00:00:00Z',
        },
      ],
      resolve: { actors: [{ id: 'actor-1', display_name: '김지원', email: 'k@x.com' }], teams: [] },
      requestsCount: 3,
    });
    renderRoute();

    await waitFor(() => {
      expect(screen.getByTestId('managed-systems-registry')).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        '시스템은 권한과 집계의 기준 단위입니다. 기본 담당자·검토자, 분석 영역 매핑, 활성 상태를 관리합니다.',
      ),
    ).toBeVisible();
    expect(screen.getByTestId('managed-system-row-tableau')).toBeInTheDocument();
    expect(screen.getByText('managed-system/tableau')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('김지원')).toBeInTheDocument());
    expect(screen.getByText('Revenue')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('ms-requests-count')).toHaveTextContent('결정 대기 중인 요청 3건'),
    );
    const reviewConsoleLinks = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href') === '/admin/permissions/requests');
    expect(reviewConsoleLinks).toHaveLength(1);
    expect(reviewConsoleLinks[0]).toHaveTextContent('검토 콘솔 열기');
    expect(screen.getByTestId('ms-register-button')).toBeInTheDocument();
  });

  test.each([
    { label: 'mapped host route', available: true, visible: true },
    { label: 'unmapped host route', available: false, visible: false },
  ])(
    'uses the host link only when the review route is available ($label)',
    async ({ available, visible }) => {
      const canLink = vi.fn((_to: string) => available);
      const host: HostSeam = {
        ...tanstackHost,
        canLink,
        Link: ({ to, children, ...props }) => (
          <a href={to} {...props}>
            {children}
          </a>
        ),
        notifyError: () => undefined,
        notifySuccess: () => undefined,
      };
      installFetch({ permissionState: 'approved', managedSystems: [TABLEAU] });

      renderRoute(host);

      await waitFor(() =>
        expect(screen.getByTestId('managed-systems-registry')).toBeInTheDocument(),
      );
      expect(canLink).toHaveBeenCalledWith('/admin/permissions/requests');
      if (visible) {
        expect(screen.getByTestId('ms-open-review-console')).toHaveAttribute(
          'href',
          '/admin/permissions/requests',
        );
      } else {
        expect(screen.queryByTestId('ms-open-review-console')).not.toBeInTheDocument();
      }
    },
  );

  test('filters archived managed systems through the request and clears back to the active list', async () => {
    const requests: string[] = [];
    installFetch({
      permissionState: 'approved',
      managedSystems: [TABLEAU, ARCHIVED_LOOKER],
      requests,
    });
    renderRoute();

    await waitFor(() =>
      expect(screen.getByTestId('managed-system-row-tableau')).toBeInTheDocument(),
    );
    expect(screen.queryByTestId('managed-system-row-looker')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ms-filter-button'));
    fireEvent.click(screen.getByTestId('ms-filter-include-archived'));

    await waitFor(() => {
      expect(requests).toContain('/managed-systems?include_archived=true');
      expect(screen.getByTestId('managed-system-row-looker')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('ms-filter-include-archived'));
    await waitFor(() => {
      expect(requests.filter((url) => url === '/managed-systems').length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByTestId('managed-system-row-looker')).not.toBeInTheDocument();
    });
  });

  test('non-admin sees the gate, no registry rendered', async () => {
    installFetch({ permissionState: 'request_access', managedSystems: [] });
    renderRoute();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '권한 요청' })).toBeInTheDocument();
    });
    expect(screen.queryByTestId('managed-systems-registry')).not.toBeInTheDocument();
  });

  test('register dialog surfaces the duplicate-slug envelope', async () => {
    installFetch({
      permissionState: 'approved',
      managedSystems: [],
      createResponse: {
        status: 409,
        body: { code: 'conflict.duplicate_slug', message: 'slug already in use' },
      },
    });
    renderRoute();

    await waitFor(() => expect(screen.getByTestId('ms-register-button')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('ms-register-button'));
    await waitFor(() =>
      expect(screen.getByTestId('create-managed-system-form')).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByTestId('create-slug'), { target: { value: 'tableau' } });
    fireEvent.change(screen.getByTestId('create-name'), { target: { value: 'dup' } });
    fireEvent.click(screen.getByTestId('create-submit'));
    await waitFor(() => {
      expect(screen.getByTestId('create-error')).toHaveTextContent('이미 사용 중인 식별자입니다.');
    });
  });

  test.each(['held', 'failed', 'cancelled'] as const)('disarms only the acknowledged slug while the registry reread is %s', async (readState) => {
    installFetch({ permissionState: 'approved', managedSystems: [TABLEAU] });
    const baseFetch = globalThis.fetch;
    const reread = holdResponse();
    const registrations: string[] = [];
    const powerBi = { ...TABLEAU, id: 'ms-power-bi', slug: 'power-bi', name: 'Power BI' };
    let refreshStarted = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/managed-systems' && init?.method === 'POST') {
        const { slug } = JSON.parse(String(init.body)) as { slug: string };
        const duplicate = registrations.includes(slug);
        registrations.push(slug);
        return duplicate
          ? jsonResponse({ code: 'conflict.duplicate_slug', message: 'slug already in use' }, 409)
          : jsonResponse({ ...powerBi, id: `ms-${slug}`, slug }, 201);
      }
      if (String(input) === '/managed-systems' && registrations.length > 0) {
        refreshStarted = true;
        await reread.promise;
        if (readState === 'failed') {
          return jsonResponse({ code: 'internal.unexpected', message: 'Registry unavailable' }, 503);
        }
        return jsonResponse({ items: [TABLEAU, powerBi], total: 2 });
      }
      return baseFetch(input, init);
    });
    const { router } = buildHarness({ initialPath: '/admin/managed-systems' });
    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    async function openRegistration() {
      fireEvent.click(await screen.findByTestId('ms-register-button'));
      fireEvent.change(await screen.findByTestId('create-slug'), { target: { value: 'power-bi' } });
      fireEvent.change(screen.getByTestId('create-name'), { target: { value: 'Power BI' } });
    }

    try {
      await screen.findByTestId('managed-system-row-tableau');
      await openRegistration();
      fireEvent.click(screen.getByTestId('create-submit'));
      await waitFor(() => expect(refreshStarted).toBe(true));
      expect(screen.queryByTestId('ms-register-dialog') === null).toBe(true);
      if (readState === 'failed') {
        await act(async () => reread.release());
        await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.');
      }
      if (readState === 'cancelled') {
        await act(async () => client.cancelQueries({
          queryKey: ['managed-systems', { includeArchived: false }],
          exact: true,
        }));
      }
      if (readState !== 'held') {
        await waitFor(() => expect(client.isMutating()).toBe(0));
      }

      await openRegistration();
      fireEvent.click(screen.getByTestId('create-submit'));
      await act(async () => { await Promise.resolve(); });
      expect(registrations).toEqual(['power-bi']);

      fireEvent.change(screen.getByTestId('create-slug'), { target: { value: 'metabase' } });
      fireEvent.change(screen.getByTestId('create-name'), { target: { value: 'Metabase' } });
      fireEvent.click(screen.getByTestId('create-submit'));
      await waitFor(() => expect(registrations).toEqual(['power-bi', 'metabase']), {
        onTimeout: (error) => error,
        timeout: 2_000,
      });
    } finally {
      await act(async () => reread.release());
    }
  });

  test('blocks only the acknowledged slug before the first registry answer', async () => {
    installFetch({ permissionState: 'approved', managedSystems: [] });
    const baseFetch = globalThis.fetch;
    const registry = holdResponse();
    const registrations: string[] = [];
    let reads = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/managed-systems') return baseFetch(input, init);
      if (init?.method === 'POST') {
        const { slug } = JSON.parse(String(init.body)) as { slug: string };
        registrations.push(slug);
        return jsonResponse({ ...TABLEAU, id: `ms-${slug}`, slug }, 201);
      }
      reads += 1;
      await registry.promise;
      return jsonResponse({ items: [], total: 0 });
    });
    const { router } = buildHarness({ initialPath: '/admin/managed-systems' });
    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    async function openRegistration() {
      fireEvent.click(await screen.findByTestId('ms-register-button'));
      fireEvent.change(await screen.findByTestId('create-slug'), { target: { value: 'power-bi' } });
      fireEvent.change(screen.getByTestId('create-name'), { target: { value: 'Power BI' } });
    }

    try {
      await waitFor(() => expect(reads).toBe(1));
      await openRegistration();
      fireEvent.click(screen.getByTestId('create-submit'));
      await waitFor(() => expect(reads).toBe(2));
      expect(screen.queryByTestId('ms-register-dialog')).not.toBeInTheDocument();
      expect(screen.queryByTestId('managed-system-row-power-bi')).not.toBeInTheDocument();

      await openRegistration();
      fireEvent.click(screen.getByTestId('create-submit'));
      await act(async () => {});
      expect(registrations).toEqual(['power-bi']);
      expect(screen.getByTestId('create-submit')).toBeDisabled();

      fireEvent.change(screen.getByTestId('create-slug'), { target: { value: 'metabase' } });
      fireEvent.click(screen.getByTestId('create-submit'));
      await waitFor(() => expect(registrations).toEqual(['power-bi', 'metabase']));
    } finally {
      await act(async () => registry.release());
    }
  });

  test('C3: late stale re-read after closing with 버리기 does not reopen the edit dialog', async () => {
    const heldReload = holdResponse();
    let listReads = 0;
    const msId = '00000000-0000-4000-8000-000000000011';
    const baseRow = { ...TABLEAU, id: msId, name: 'Tableau', updated_at: '2026-05-17T00:00:00.000Z' };
    const freshRow = { ...TABLEAU, id: msId, name: 'Tableau Fresh', updated_at: '2026-05-17T00:01:00.000Z' };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/me/permissions/check')) {
        return jsonResponse({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
      }
      if (url.includes('/actors/resolve')) return jsonResponse({ actors: [], teams: [] });
      if (url.includes('/analytics-areas')) return jsonResponse({ items: [], total: 0 });
      if (url.endsWith('/permissions/requests')) return jsonResponse({ requests: [], count: 0 });
      if (url.endsWith('/managed-systems/default-diagnostics')) return jsonResponse({ items: [] });
      if (url.includes('/managed-systems/default-candidates')) return jsonResponse({ owners: [], reviewers: [] });
      if (url.includes('/managed-systems/') && init?.method === 'PATCH') {
        return jsonResponse(
          { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: freshRow.updated_at } },
          409,
        );
      }
      if (url.includes('/managed-systems')) {
        listReads += 1;
        if (listReads >= 2) {
          await heldReload.promise;
          return jsonResponse({ items: [freshRow], total: 1 });
        }
        return jsonResponse({ items: [baseRow], total: 1 });
      }
      return new Response('not mocked', { status: 500 });
    }) as typeof globalThis.fetch;

    renderRoute();
    fireEvent.click(await screen.findByTestId('ms-configure-tableau'));
    const nameInput = await screen.findByTestId('name-input-tableau');
    fireEvent.change(nameInput, { target: { value: 'Tableau Draft' } });
    fireEvent.click(screen.getByTestId('save-tableau'));
    await screen.findByTestId('row-error-tableau');

    // Close the dirty dialog via Escape -> 버리기 while re-read is still in flight.
    fireEvent.keyDown(screen.getByTestId('ms-edit-dialog'), { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByTestId('ms-edit-dialog')).not.toBeInTheDocument());

    // Now the late re-read resolves: the dialog must stay closed.
    await act(async () => {
      heldReload.release();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('managed-system-row-tableau')).toHaveTextContent('Tableau Fresh'));
    expect(screen.queryByTestId('ms-edit-dialog')).not.toBeInTheDocument();
  });

  test('C3: late stale re-read from row A does not replace row B opened meanwhile', async () => {
    const heldReload = holdResponse();
    let listReads = 0;
    const rowA = { ...TABLEAU, id: '00000000-0000-4000-8000-0000000000a1', slug: 'alpha', name: 'Alpha', updated_at: '2026-05-17T00:00:00.000Z' };
    const rowAFresh = { ...rowA, name: 'Alpha Fresh', updated_at: '2026-05-17T00:01:00.000Z' };
    const rowB = { ...TABLEAU, id: '00000000-0000-4000-8000-0000000000b2', slug: 'beta', name: 'Beta', updated_at: '2026-05-17T00:00:00.000Z' };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/me/permissions/check')) {
        return jsonResponse({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
      }
      if (url.includes('/actors/resolve')) return jsonResponse({ actors: [], teams: [] });
      if (url.includes('/analytics-areas')) return jsonResponse({ items: [], total: 0 });
      if (url.endsWith('/permissions/requests')) return jsonResponse({ requests: [], count: 0 });
      if (url.endsWith('/managed-systems/default-diagnostics')) return jsonResponse({ items: [] });
      if (url.includes('/managed-systems/default-candidates')) return jsonResponse({ owners: [], reviewers: [] });
      if (url.includes('/managed-systems/') && init?.method === 'PATCH') {
        return jsonResponse(
          { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: rowAFresh.updated_at } },
          409,
        );
      }
      if (url.includes('/managed-systems')) {
        listReads += 1;
        if (listReads === 2) {
          await heldReload.promise;
          return jsonResponse({ items: [rowAFresh, rowB], total: 2 });
        }
        return jsonResponse({ items: [rowA, rowB], total: 2 });
      }
      return new Response('not mocked', { status: 500 });
    }) as typeof globalThis.fetch;

    renderRoute();
    fireEvent.click(await screen.findByTestId('ms-configure-alpha'));
    fireEvent.change(await screen.findByTestId('name-input-alpha'), { target: { value: 'Alpha Draft' } });
    fireEvent.click(screen.getByTestId('save-alpha'));
    await screen.findByTestId('row-error-alpha');

    // Discard alpha and open beta while alpha's re-read is still in flight.
    fireEvent.keyDown(screen.getByTestId('ms-edit-dialog'), { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByTestId('ms-edit-dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('ms-configure-beta'));
    await screen.findByTestId('edit-managed-system-form-beta');

    // Alpha's late re-read arrives: dialog must stay on beta.
    await act(async () => {
      heldReload.release();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('managed-system-row-alpha')).toHaveTextContent('Alpha Fresh'));
    expect(screen.getByTestId('edit-managed-system-form-beta')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-managed-system-form-alpha')).not.toBeInTheDocument();
  });

  test.each(['conflict.record_archived', 'conflict.stale_write'] as const)(
    'C4: on %s when archived meanwhile (even if same slug is re-registered), loads archived row by id, keeps input, disables save, and asks on close',
    async (conflictCode) => {
      const origId = '00000000-0000-4000-8000-0000000000c1';
      const archivedRow = {
        ...TABLEAU,
        id: origId,
        slug: 'tableau',
        name: 'Tableau',
        external_key: 'ext-archived',
        archived_at: '2026-05-17T00:01:00.000Z',
        updated_at: '2026-05-17T00:01:00.000Z',
      };
      const reregisteredSameSlug = {
        ...TABLEAU,
        id: '00000000-0000-4000-8000-0000000000c2',
        slug: 'tableau',
        name: 'Tableau New',
        archived_at: null,
        updated_at: '2026-05-17T00:02:00.000Z',
      };
      let archivedNow = false;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/me/permissions/check')) {
          return jsonResponse({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
        }
        if (url.includes('/actors/resolve')) return jsonResponse({ actors: [], teams: [] });
        if (url.includes('/analytics-areas')) return jsonResponse({ items: [], total: 0 });
        if (url.endsWith('/permissions/requests')) return jsonResponse({ requests: [], count: 0 });
        if (url.endsWith('/managed-systems/default-diagnostics')) return jsonResponse({ items: [] });
        if (url.includes('/managed-systems/default-candidates')) return jsonResponse({ owners: [], reviewers: [] });
        if (url.includes('/managed-systems/') && init?.method === 'PATCH') {
          archivedNow = true;
          return jsonResponse(
            { code: conflictCode, message: 'conflict', detail: { current_updated_at: archivedRow.updated_at } },
            409,
          );
        }
        if (url.includes('/managed-systems')) {
          const withArchived = new URL(url, 'http://localhost').searchParams.get('include_archived') === 'true';
          if (!archivedNow) {
            return jsonResponse({ items: [{ ...TABLEAU, id: origId, updated_at: '2026-05-17T00:00:00.000Z' }], total: 1 });
          }
          // Active list has only the newly re-registered row with the same slug; archived list has both.
          const items = withArchived ? [reregisteredSameSlug, archivedRow] : [reregisteredSameSlug];
          return jsonResponse({ items, total: items.length });
        }
        return new Response('not mocked', { status: 500 });
      }) as typeof globalThis.fetch;

      renderRoute();
      fireEvent.click(await screen.findByTestId('ms-configure-tableau'));
      const nameInput = await screen.findByTestId('name-input-tableau');
      fireEvent.change(nameInput, { target: { value: 'Tableau Unsaved' } });
      fireEvent.click(screen.getByTestId('save-tableau'));

      await waitFor(() =>
        expect(screen.getByTestId('archived-immutable-note-tableau')).toBeInTheDocument(),
      );
      expect(screen.queryByTestId('save-tableau')).not.toBeInTheDocument();
      expect(screen.getByTestId('reregister-tableau')).toBeInTheDocument();
      expect(nameInput).toHaveValue('Tableau Unsaved');
      expect(nameInput).toHaveAttribute('readonly');
      expect(screen.getByTestId('external-key-input-tableau')).toHaveValue('ext-archived');

      // Closing with unsaved input still asks before discarding.
      fireEvent.keyDown(screen.getByTestId('ms-edit-dialog'), { key: 'Escape' });
      const discard = await screen.findByRole('button', { name: '버리기' });
      fireEvent.click(discard);
      await waitFor(() => expect(screen.queryByTestId('ms-edit-dialog')).not.toBeInTheDocument());
    },
  );
});
