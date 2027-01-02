// T1–T5 — the platform home `내 할 일` panel. fetch is mocked directly (house style), with the bridge's `/api/features` base path.

import { surveyKeys } from '../../../surveys/hooks/useSurveys';
import { adminSessionQuery, readAdminList } from '../../../../lib/api/admin-read-denial';
import { ApiError } from '../../../../lib/api/types';
import { configureApiClient } from '../../../../lib/api/client';
import { registerNotificationAdminRecheck } from '../../../../lib/api/notifications';
import { notificationsQueryKey } from '../../../../lib/api/notifications';
import { permissionRequestsMineAllKey } from '../../../../lib/api/permission-requests';
import { useUnreadNotificationCount } from '../../../../lib/cross-system/useUnreadNotificationCount';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { PermissionGate } from '../../../admin/permissions/permission-gate';
import { permissionRequestsReviewKey } from '../../../admin/permissions/useDecidePermissionRequest';
import { NAV_COUNTS_QUERY_KEY } from '../../../../lib/query/navCounts';
import { type HostLinkProps, type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeTodoPanel } from '../HomeTodoPanel';

const NOW = new Date('2026-10-24T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const uuid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;

const survey = (n: number) => ({
  survey_id: uuid(n),
  display_id: `SRV-${n}`,
  title: `설문 ${n}`,
  type: 'discovery',
  question_count: 3,
  opened_at: '2026-10-20T00:00:00.000Z',
});
const surveysOf = (count: number, hasMore = false) => ({
  items: Array.from({ length: count }, (_, i) => survey(i + 1)),
  page: { has_more: hasMore },
});

const notification = (n: number, over: Record<string, unknown> = {}) => ({
  id: uuid(100 + n),
  event_type: 'voc.public_update_posted',
  subject_type: 'voc',
  subject_id: uuid(100 + n),
  subject_ref: { visibility_state: 'allowed', display_id: `VOC-${n}`, title: `VOC 제목 ${n}` },
  summary: '담당자 답변이 올라왔습니다.',
  detail: { voc_id: uuid(200 + n) },
  created_at: ago(n * 60_000),
  read_at: null,
  archived_at: null,
  ...over,
});

const request = (n: number, status: string, updatedAt: string, capability = 'voc.read') => ({
  id: uuid(300 + n),
  requested_capability: capability,
  requested_managed_system_id: null,
  reason: '사유',
  requested_object_type: null,
  requested_object_id: null,
  source_object_type: null,
  source_object_id: null,
  source_action_id: null,
  revision: 1,
  requested_expiration: null,
  updated_at: updatedAt,
  return_route_intent: null,
  status,
  created_at: updatedAt,
});

const reviewRequest = (n: number, status: string, batchId: string | null = null) => ({
  id: uuid(400 + n),
  status,
  batch_id: batchId,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Answer = unknown | 'fail';
let urls: Array<{ url: string; method: string }> = [];
let answers: { surveys: Answer; notifications: Answer; requests: Answer };
const empty = () => ({
  surveys: { items: [], page: { has_more: false } },
  notifications: { items: [], page: { has_more: false }, unread_count: 0 },
  requests: { requests: [] },
});

function installFetch() {
  urls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push({ url, method: init?.method ?? 'GET' });
    const path = new URL(url, 'http://x').pathname;
    const body =
      path === '/api/features/me/answerable-surveys'
        ? answers.surveys
        : path === '/api/features/notifications'
          ? answers.notifications
          : path === '/api/features/permission-requests/mine'
            ? answers.requests
            : undefined;
    if (body === undefined) return new Response('not mocked', { status: 500 });
    const answer = await body;
    return answer === 'fail' ? json({ error: 'x' }, 500) : json(answer);
  }) as typeof fetch;
}

function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const seam = {
    canLink: () => true,
    Link: ({ to, children }: HostLinkProps) => <a href={to}>{children}</a>,
    notifyError: vi.fn(),
    notifySuccess: vi.fn(),
  } satisfies HostSeam;
  const view = render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <HomeTodoPanel />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return { client, view };
}

function installQueueFetch(data: {
  navCounts?: unknown;
  notifications?: unknown;
  permissionCheck?: unknown;
  reviewRequests?: unknown;
}) {
  urls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push({ url, method: init?.method ?? 'GET' });
    const parsedUrl = new URL(url, 'http://x');
    const path = parsedUrl.pathname;
    if (path === '/api/features/nav/counts' && data.navCounts instanceof Response) {
      return data.navCounts.clone();
    }
    if (path === '/api/features/permissions/requests' && data.reviewRequests === 'forbidden') {
      return json({ code: 'permission.denied', message: 'denied' }, 403);
    }
    const reviewResponse = (data.reviewRequests ?? { requests: [], count: 0 }) as {
      requests: Array<{ status: string }>;
      count: number;
    };
    const body =
      path === '/api/features/me/answerable-surveys'
        ? { items: [], page: { has_more: false } }
        : path === '/api/features/notifications'
          ? (data.notifications ?? { items: [], page: { has_more: false }, unread_count: 0 })
          : path === '/api/features/permission-requests/mine'
            ? { requests: [] }
            : path === '/api/features/nav/counts'
              ? (data.navCounts ?? { counts: {} })
              : path === '/api/features/me/permissions/check'
                ? (data.permissionCheck ?? { state: 'approved', decision: { allow: true } })
                : path === '/api/features/permissions/requests'
                  ? data.reviewRequests === 'fail'
                    ? 'fail'
                    : {
                      ...reviewResponse,
                      requests:
                        parsedUrl.searchParams.get('status') === 'pending'
                          ? reviewResponse.requests.filter((request) => request.status === 'pending')
                          : reviewResponse.requests,
                    }
                  : undefined;
    if (body === undefined) return new Response('not mocked', { status: 500 });
    const answer = await body;
    return answer === 'fail' ? json({ error: 'x' }, 500) : json(answer);
  }) as typeof fetch;
}

function mountQueuePanel(access: { canAccessFeatures: boolean; canReviewPermissionRequests: boolean; onState?: (state: string) => void }, sibling?: React.ReactNode, visited?: QueryClient) {
  const seam = {
    canLink: () => true,
    Link: ({ to, children }: HostLinkProps) => <a href={to}>{children}</a>,
    useHere: () => '/home',
    notifyError: vi.fn(),
    notifySuccess: vi.fn(),
  } satisfies HostSeam;
  const client = visited ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The feature client registers the notification watcher (#3407); this no-retry test client does the same.
  if (!visited) registerNotificationAdminRecheck(client);
  const view = render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <HomeTodoPanel {...access} />
        {sibling}
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return { client, view };
}

async function settleQueries(client: QueryClient) {
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await act(async () => { await Promise.resolve(); });
}

const originalFetch = globalThis.fetch;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  configureApiClient({ basePath: '/api/features' });
  answers = empty();
  installFetch();
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = originalFetch;
});

const todoLinks = () => within(screen.getByRole('region', { name: '내 할 일' })).getAllByRole('link');
const linksTo = (prefix: string) => todoLinks().filter(link => link.getAttribute('href')?.startsWith(prefix));

describe('HomeTodoPanel', () => {
  it('T1 renders one list in source order, linking through the seam, from the caller-scoped requests', async () => {
    answers = {
      surveys: surveysOf(1),
      notifications: { items: [notification(1)], page: { has_more: false }, unread_count: 1 },
      requests: { requests: [request(1, 'pending', ago(DAY))] },
    };
    const { client } = mount();
    const region = await screen.findByRole('region', { name: '내 할 일' });
    await settleQueries(client);
    expect(within(region).getByRole('heading', { level: 2, name: '내 할 일' })).toBeTruthy();
    const list = within(region).getByRole('list');
    expect(within(list).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      `/surveys/${uuid(1)}/respond`,
      `/vocs?view=my&selected=${uuid(201)}`,
      // Its one request is in the list: no «모두 보기».
      '/permission-requests',
    ]);
    expect(within(list).getByText('검토 중')).toBeTruthy();
    expect(urls.map((u) => u.url).sort()).toEqual([
      '/api/features/me/answerable-surveys',
      '/api/features/notifications?unread=true&limit=100',
      '/api/features/permission-requests/mine?status=all',
    ]);
    expect(client.getQueryCache().find({ queryKey: permissionRequestsMineAllKey })).toBeDefined();
    expect(urls.every((u) => u.method === 'GET')).toBe(true);
  });

  it('T2 all groups empty renders nothing', async () => {
    const { client, view } = mount();
    await waitFor(() => expect(urls).toHaveLength(3));
    await settleQueries(client);
    expect(view.container.innerHTML).toBe('');
  });

  it('T2 reserves the 내 할 일 region with a compact loading state while reads are pending (#4694 C3)', () => {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as typeof fetch;
    mount();
    const region = screen.getByRole('region', { name: '내 할 일 불러오는 중' });
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(within(region).getByRole('heading', { level: 2, name: '내 할 일' })).toBeInTheDocument();
    expect(within(region).getByTestId('home-todo-loading')).toBeInTheDocument();
  });

  it('T2 keeps the loading state while enabled queue reads are pending, then collapses on confirmed absence (#4694 C3)', async () => {
    let resolveNav!: (value: unknown) => void;
    installQueueFetch({
      navCounts: new Promise((resolve) => { resolveNav = resolve; }),
    });
    const { client, view } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: false });

    // The three personal groups resolve empty immediately, while navCounts is still in flight.
    await waitFor(() => {
      expect(client.getQueryState(permissionRequestsMineAllKey)?.status).toBe('success');
      expect(client.getQueryState([...notificationsQueryKey, 'home-todo'])?.status).toBe('success');
      expect(urls.some((entry) => entry.url.includes('/me/answerable-surveys'))).toBe(true);
      expect(urls.some((entry) => entry.url.includes('/nav/counts'))).toBe(true);
    });
    const region = screen.getByRole('region', { name: '내 할 일 불러오는 중' });
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(within(region).getByTestId('home-todo-loading')).toBeInTheDocument();

    resolveNav({ counts: { 'voc.tab.unassigned': 0 } });
    await settleQueries(client);
    expect(view.container.innerHTML).toBe('');
  });

  it('T2 transitions from loading to queue counts without collapsing when the queue arrives (#4694 C3)', async () => {
    let resolveNav!: (value: unknown) => void;
    installQueueFetch({
      navCounts: new Promise((resolve) => { resolveNav = resolve; }),
    });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: false });

    const region = screen.getByRole('region', { name: '내 할 일 불러오는 중' });
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(within(region).getByTestId('home-todo-loading')).toBeInTheDocument();

    resolveNav({ counts: { 'voc.tab.unassigned': 3 } });
    await settleQueries(client);
    expect(screen.getByRole('link', { name: '분류할 VOC 3건' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '내 할 일' })).not.toHaveAttribute('aria-busy', 'true');
  });

  it('T2 shows whole permission-aware count rows that open exactly the counted queues', async () => {
    installQueueFetch({
      navCounts: { counts: { 'voc.triage': 8, 'voc.tab.unassigned': 3 } },
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: {
        requests: [
          reviewRequest(1, 'pending', uuid(500)),
          reviewRequest(2, 'needs_more_info', uuid(500)),
          reviewRequest(3, 'pending'),
          reviewRequest(4, 'needs_more_info'),
        ],
        count: 4,
      },
    });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });

    await waitFor(() => {
      expect(client.getQueryState([...NAV_COUNTS_QUERY_KEY, undefined])?.status).toBe('success');
      expect(client.getQueryState([...permissionRequestsReviewKey, 'pending'])?.status).toBe('success');
    });
    await settleQueries(client);
    const links = todoLinks();
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '/admin/permissions/requests',
      '/vocs?view=triage&tab=unassigned',
    ]);
    expect(links[0]).toHaveAccessibleName('검토할 권한 요청 2건');
    expect(links[1]).toHaveAccessibleName('분류할 VOC 3건');
    expect(links.every(link => link.parentElement?.matches('li[data-list-row]'))).toBe(true);
    expect(urls.some((entry) => entry.url === '/api/features/permissions/requests?status=pending')).toBe(true);
  });

  it('T2 omits queues without their destination permissions and does not request their counts', async () => {
    installQueueFetch({
      navCounts: { counts: { 'voc.tab.unassigned': 3 } },
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    });
    mountQueuePanel({ canAccessFeatures: false, canReviewPermissionRequests: false });
    await waitFor(() => expect(urls).toHaveLength(3));

    expect(screen.queryByRole('link', { name: /분류할 VOC|검토할 권한 요청/ })).toBeNull();
    expect(urls.some((entry) => entry.url.includes('/nav/counts'))).toBe(false);
    expect(urls.some((entry) => entry.url.includes('/me/permissions/check'))).toBe(false);
    expect(urls.some((entry) => entry.url.includes('/permissions/requests'))).toBe(false);
  });

  it('T2 exposes VOC triage but not permission review without console access', async () => {
    installQueueFetch({ navCounts: { counts: { 'voc.tab.unassigned': 3 } } });
    mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: false });

    await screen.findByRole('link', { name: '분류할 VOC 3건' });
    await waitFor(() => expect(urls.some((entry) => entry.url.includes('/nav/counts'))).toBe(true));
    expect(urls.some((entry) => entry.url.includes('/me/permissions/check'))).toBe(false);
    expect(urls.some((entry) => entry.url.includes('/permissions/requests'))).toBe(false);
  });

  it('shows the wait for the enabled VOC triage queue when its count returns 429', async () => {
    installQueueFetch({
      navCounts: json({ code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 } }, 429),
    });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: false });
    await settleQueries(client);

    const panel = screen.getByRole('region', { name: '내 할 일' });
    expect(within(panel).getByText('분류할 VOC · 요청이 너무 많습니다. 7초 후 다시 시도해 주세요.')).toBeInTheDocument();
    expect(within(panel).queryByRole('link', { name: /분류할 VOC/ })).toBeNull();
    expect(urls.filter(({ url }) => url.endsWith('/nav/counts'))).toHaveLength(1);
  });

  it('T2 counts only the pending permission view and hides a zero queue', async () => {
    installQueueFetch({
      navCounts: { counts: { 'voc.triage': 9, 'voc.tab.unassigned': 5 } },
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: {
        requests: [reviewRequest(1, 'needs_more_info'), reviewRequest(2, 'approved')],
        count: 2,
      },
    });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });

    await waitFor(() => {
      expect(client.getQueryState([...NAV_COUNTS_QUERY_KEY, undefined])?.status).toBe('success');
      expect(client.getQueryState([...permissionRequestsReviewKey, 'pending'])?.status).toBe('success');
    });
    await settleQueries(client);
    await screen.findByRole('link', { name: '분류할 VOC 5건' });
    expect(todoLinks()).toHaveLength(1);
  });

  it('T2 omits permission review counts unless the destination workspace-admin check is approved', async () => {
    installQueueFetch({
      navCounts: { counts: { 'voc.tab.unassigned': 2 } },
      permissionCheck: { state: 'request_access', decision: { allow: false } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });

    const checkKey = permissionCheckQueryKey({ capability: 'workspace.admin' });
    await waitFor(() =>
      expect(client.getQueryData(checkKey)).toEqual({ state: 'request_access', decision: { allow: false } }),
    );
    await settleQueries(client);
    await screen.findByRole('link', { name: '분류할 VOC 2건' });
    expect(urls.some((entry) => entry.url.includes('/me/permissions/check'))).toBe(true);
    expect(urls.some((entry) => entry.url.includes('/permissions/requests'))).toBe(false);
  });

  it.each(['grants', 'pending requests'])('hides the cached review count after a 403 on %s and a denied check', async (source) => {
    const response: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });
    expect(await screen.findByRole('link', { name: '검토할 권한 요청 1건' })).toBeInTheDocument();

    response.permissionCheck = { state: 'blocked_non_requestable', decision: { allow: false } };
    await act(async () => {
      if (source === 'pending requests') {
        response.reviewRequests = 'forbidden';
        await client.refetchQueries({ queryKey: [...permissionRequestsReviewKey, 'pending'] });
      } else {
        await expect(readAdminList(client, ['permission-grants', 'admin'], () =>
          Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' })),
        )).rejects.toBeInstanceOf(ApiError);
      }
    });
    await settleQueries(client);
    expect(screen.queryByRole('link', { name: '검토할 권한 요청 1건' })).not.toBeInTheDocument();
    expect(client.getQueryData(permissionCheckQueryKey({ capability: 'workspace.admin' }))).toEqual(response.permissionCheck);
  });

  it.each(['grants 403', 'Home notification'])('hides the Home count while the check prompted by %s is held', async signal => {
    const response: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client } = mountQueuePanel(
      { canAccessFeatures: true, canReviewPermissionRequests: true },
      <PermissionGate capability="workspace.admin"><p>Protected content</p></PermissionGate>,
    );
    const link = await screen.findByRole('link', { name: '검토할 권한 요청 1건' });
    const protectedContent = screen.getByText('Protected content');
    const denied = { state: 'blocked_non_requestable', decision: { allow: false } };
    let release!: () => void;
    response.permissionCheck = new Promise(resolve => { release = () => resolve(denied); });
    try {
      if (signal === 'grants 403') {
        await act(async () => {
          await expect(readAdminList(client, ['permission-grants', 'admin'], () =>
            Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' })),
          )).rejects.toBeInstanceOf(ApiError);
        });
      } else {
        response.notifications = {
          items: [notification(1, { event_type: 'permission_grant.revoked', subject_type: 'permission_grant', subject_ref: undefined })],
          page: { has_more: false },
          unread_count: 1,
        };
        await act(() => client.refetchQueries({ queryKey: ['notifications'] }));
      }
      await waitFor(() => {
        expect(link).not.toBeInTheDocument();
        expect(protectedContent).not.toBeInTheDocument();
      });
    } finally {
      await act(async () => release());
    }
  });

  it('does not loop when the count endpoint keeps refusing an approved workspace admin', async () => {
    const approval = { state: 'approved', decision: { allow: true } };
    const response: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: approval,
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });
    const link = await screen.findByRole('link', { name: '검토할 권한 요청 1건' });
    const reviewKey = [...permissionRequestsReviewKey, 'pending'];
    const reads = () => urls.filter(({ url }) => url.includes('/permissions/requests')).length;
    const checks = () => urls.filter(({ url }) => url.includes('/me/permissions/check')).length;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    response.permissionCheck = new Promise(resolve => { releaseFirst = () => resolve(approval); });

    try {
      response.reviewRequests = 'forbidden';
      await act(() => client.refetchQueries({ queryKey: reviewKey }));
      await waitFor(() => expect(link).not.toBeInTheDocument());
      response.permissionCheck = new Promise(resolve => { releaseSecond = () => resolve(approval); });
      await act(async () => releaseFirst());
      await waitFor(() => expect(checks()).toBe(3));
      await act(async () => releaseSecond());
      await settleQueries(client);
      expect(reads()).toBe(3);
      expect(checks()).toBe(3);
      expect(screen.queryByRole('link', { name: '검토할 권한 요청 1건' })).not.toBeInTheDocument();
    } finally {
      await act(async () => { releaseFirst(); releaseSecond?.(); });
    }
  });

  // #3407 reversed #3398's choice: the badge read feeds the recheck like every other notification read.
  it('rechecks workspace admin from the one-item badge response and still shows only its unread count', async () => {
    installQueueFetch({
      notifications: {
        items: [notification(1, { event_type: 'permission_grant.revoked', subject_type: 'permission_grant', subject_ref: undefined })],
        page: { has_more: true },
        unread_count: 2,
      },
    });
    const client = new QueryClient();
    registerNotificationAdminRecheck(client);
    const key = permissionCheckQueryKey({ capability: 'workspace.admin' });
    const approval = { state: 'approved', decision: { allow: true } };
    client.setQueryData(key, approval);
    const { result } = renderHook(() => useUnreadNotificationCount(), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.data).toBe(2));
    await waitFor(() => expect(urls.filter(({ url }) => url.includes('/me/permissions/check'))).toHaveLength(1));
  });

  it('rechecks workspace admin when a revocation notification arrives and deduplicates repeated reads', async () => {
    const response: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });
    expect(await screen.findByRole('link', { name: '검토할 권한 요청 1건' })).toBeInTheDocument();

    response.permissionCheck = { state: 'blocked_non_requestable', decision: { allow: false } };
    response.notifications = {
      items: [notification(1, { event_type: 'permission_grant.revoked', subject_type: 'permission_grant', subject_ref: undefined })],
      page: { has_more: false },
      unread_count: 1,
    };
    const refresh = () => act(() => client.refetchQueries({ queryKey: ['notifications'] }));
    await refresh();
    await waitFor(() => expect(screen.queryByRole('link', { name: '검토할 권한 요청 1건' })).not.toBeInTheDocument());
    const checks = () => urls.filter(({ url }) => url.includes('/me/permissions/check')).length;
    expect(checks()).toBe(2);
    await refresh();
    expect(checks()).toBe(2);
  });

  it('T2 hides the count line when both accessible queues are empty', async () => {
    installQueueFetch({
      navCounts: { counts: { 'voc.tab.unassigned': 0 } },
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'needs_more_info')], count: 1 },
    });
    const { client, view } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });
    await waitFor(() => {
      expect(client.getQueryState([...NAV_COUNTS_QUERY_KEY, undefined])?.status).toBe('success');
      expect(client.getQueryState([...permissionRequestsReviewKey, 'pending'])?.status).toBe('success');
    });
    await settleQueries(client);

    expect(screen.queryByRole('link', { name: /분류할 VOC|검토할 권한 요청/ })).toBeNull();
    expect(view.container.innerHTML).toBe('');
  });

  it('T2 keeps the card with a neutral failure line when the VOC count read fails (500) without exposing the queue (#4694 C1)', async () => {
    installQueueFetch({ navCounts: 'fail' });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: false });

    await waitFor(() => expect(client.getQueryState([...NAV_COUNTS_QUERY_KEY, undefined])?.status).toBe('error'));
    await settleQueries(client);
    const region = screen.getByRole('region', { name: '내 할 일' });
    expect(within(region).getByRole('alert')).toHaveTextContent('불러오지 못했습니다');
    expect(within(region).queryByText(/분류할 VOC/)).toBeNull();
    expect(within(region).queryByRole('link', { name: /분류할 VOC|검토할 권한 요청/ })).toBeNull();
  });

  it('T2 keeps the card with a neutral failure line when the workspace-admin check fails without naming permission review (#4694 C1)', async () => {
    installQueueFetch({ permissionCheck: 'fail' });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });

    await waitFor(() =>
      expect(
        client.getQueryState(permissionCheckQueryKey({ capability: 'workspace.admin' }))?.status,
      ).toBe('error'),
    );
    await settleQueries(client);
    const region = screen.getByRole('region', { name: '내 할 일' });
    expect(within(region).getByRole('alert')).toHaveTextContent('불러오지 못했습니다');
    expect(within(region).queryByText(/검토할 권한 요청/)).toBeNull();
    expect(within(region).queryByRole('link', { name: /분류할 VOC|검토할 권한 요청/ })).toBeNull();
  });

  it('T2 names the permission-review queue when its approved read fails', async () => {
    installQueueFetch({ reviewRequests: 'fail' });
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });

    await waitFor(() =>
      expect(client.getQueryState([...permissionRequestsReviewKey, 'pending'])?.status).toBe('error'),
    );
    await settleQueries(client);
    expect(screen.getByRole('alert')).toHaveTextContent(
      '검토할 권한 요청을 불러오지 못했습니다.',
    );
    expect(screen.queryByRole('link', { name: /분류할 VOC|검토할 권한 요청/ })).toBeNull();
  });

  it('T2 keeps the authorized count link and focus on a failed refresh, adds the error line, and withdraws it only on denial (#4694 C1)', async () => {
    const response: Parameters<typeof installQueueFetch>[0] = {
      navCounts: { counts: { 'voc.tab.unassigned': 3 } },
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client } = mountQueuePanel({ canAccessFeatures: true, canReviewPermissionRequests: true });

    const reviewLink = await screen.findByRole('link', { name: '검토할 권한 요청 1건' });
    expect(screen.getByRole('link', { name: '분류할 VOC 3건' })).toBeInTheDocument();
    reviewLink.focus();
    expect(document.activeElement).toBe(reviewLink);

    // Transient 500 on review requests refresh keeps the link + focus and adds the failure line.
    response.reviewRequests = 'fail';
    await act(() => client.refetchQueries({ queryKey: [...permissionRequestsReviewKey, 'pending'] }));
    await settleQueries(client);
    expect(screen.getByRole('link', { name: '검토할 권한 요청 1건' })).toBe(reviewLink);
    expect(document.activeElement).toBe(reviewLink);
    expect(screen.getByRole('alert')).toHaveTextContent(
      '검토할 권한 요청을 불러오지 못했습니다.',
    );

    // Transient 500 on VOC nav counts keeps the VOC link too and adds its neutral failure line.
    response.navCounts = 'fail';
    await act(() => client.refetchQueries({ queryKey: [...NAV_COUNTS_QUERY_KEY, undefined] }));
    await settleQueries(client);
    expect(screen.getByRole('link', { name: '분류할 VOC 3건' })).toBeInTheDocument();
    expect(screen.getByText('불러오지 못했습니다')).toBeInTheDocument();

    // Confirmed denial withdraws the review link.
    response.permissionCheck = { state: 'blocked_non_requestable', decision: { allow: false } };
    await act(() => client.refetchQueries({ queryKey: permissionCheckQueryKey({ capability: 'workspace.admin' }) }));
    await settleQueries(client);
    expect(screen.queryByRole('link', { name: '검토할 권한 요청 1건' })).toBeNull();
  });

  it('T2 keeps the review link and focus when a routine workspace-admin check fails with 500, and withdraws it on confirmed denial (#4694 C1)', async () => {
    const response: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client } = mountQueuePanel({ canAccessFeatures: false, canReviewPermissionRequests: true });

    const reviewLink = await screen.findByRole('link', { name: '검토할 권한 요청 1건' });
    reviewLink.focus();
    expect(document.activeElement).toBe(reviewLink);

    // Routine workspace-admin check refresh fails with 500: keep the same link + focus and show failure line.
    response.permissionCheck = 'fail';
    await act(() => client.refetchQueries({ queryKey: permissionCheckQueryKey({ capability: 'workspace.admin' }) }));
    await settleQueries(client);
    expect(screen.getByRole('link', { name: '검토할 권한 요청 1건' })).toBe(reviewLink);
    expect(document.activeElement).toBe(reviewLink);
    expect(screen.getByRole('alert')).toHaveTextContent('불러오지 못했습니다');

    // Confirmed denial withdraws the link.
    response.permissionCheck = { state: 'blocked_non_requestable', decision: { allow: false } };
    await act(() => client.refetchQueries({ queryKey: permissionCheckQueryKey({ capability: 'workspace.admin' }) }));
    await settleQueries(client);
    expect(screen.queryByRole('link', { name: '검토할 권한 요청 1건' })).toBeNull();
  });

  it.each([
    ['surveys', '응답할 설문', '/vocs', '/surveys/participate'],
    ['notifications', '내 VOC', '/surveys', null],
    ['requests', '권한 요청', '/surveys', '/permission-requests'],
  ] as const)(
    'T2 a failing %s group shows its error line (and its 모두 보기 link, if it has one); the others still render',
    async (key, failed, other, moreHref) => {
      answers = {
        surveys: surveysOf(1),
        notifications: { items: [notification(1)], page: { has_more: false }, unread_count: 1 },
        requests: { requests: [request(1, 'pending', ago(DAY))] },
      };
      answers[key] = 'fail';
      const { client } = mount();
      const region = await screen.findByRole('region', { name: '내 할 일' });
      await settleQueries(client);
      const alert = await within(region).findByRole('alert');
      expect(alert).toHaveTextContent('불러오지 못했습니다');
      expect(within(region).getAllByRole('button', { name: '다시 시도' })).toHaveLength(1);
      if (moreHref === null) {
        expect(linksTo('/vocs')).toHaveLength(0);
        expect(linksTo('/notifications')).toHaveLength(0);
      } else {
        expect(within(region).getByRole('link', { name: `${failed} 모두 보기` }).getAttribute('href')).toBe(
          moreHref,
        );
      }
      expect(linksTo(other).length).toBeGreaterThan(0);
    },
  );

  it('T2 hides an empty group while another has items', async () => {
    answers.surveys = surveysOf(1);
    const { client } = mount();
    await screen.findByRole('region', { name: '내 할 일' });
    await settleQueries(client);
    expect(linksTo('/vocs')).toHaveLength(0);
    expect(linksTo('/permission-requests')).toHaveLength(0);
  });

  it('T3 keeps open requests and decided ones within 7 days (inclusive), open first, never cancelled', async () => {
    answers.requests = {
      requests: [
        request(1, 'approved', ago(2 * DAY), 'voc.read'),
        request(2, 'pending', ago(5 * DAY), 'voc.triage'),
        request(3, 'approved', ago(8 * DAY), 'survey.create'),
        request(4, 'cancelled', ago(DAY), 'task.manage'),
        request(5, 'rejected', ago(7 * DAY), 'survey.export'),
        request(6, 'needs_more_info', ago(6 * DAY), 'workspace.read'),
      ],
    };
    mount();
    await screen.findByRole('link', { name: /검토 중/ });
    const rows = linksTo('/permission-requests').filter(link => !link.textContent?.includes('모두 보기'));
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('검토 중'),
      expect.stringContaining('추가 정보 필요'),
      expect.stringContaining('승인됨'),
      expect.stringContaining('거절됨'),
    ]);
  });

  it('T4 collapses repeated updates of one VOC, skips other events, and never marks anything read', async () => {
    const sameVoc = { detail: { voc_id: uuid(201) } };
    answers.notifications = {
      items: [
        notification(1),
        notification(2, { ...sameVoc, id: uuid(150), created_at: ago(30_000) }),
        notification(3, { event_type: 'voc.assigned_to_me' }),
      ],
      page: { has_more: false },
      unread_count: 3,
    };
    mount();
    await screen.findByRole('link', { name: /VOC 제목 2/ });
    expect(linksTo('/vocs')).toHaveLength(1);
    expect(urls.some((u) => u.method === 'POST' || u.url.endsWith('/read'))).toBe(false);
  });

  it('T5 shows five surveys and a 모두 보기 link when more exist', async () => {
    answers.surveys = surveysOf(6);
    mount();
    await screen.findByRole('link', { name: '응답할 설문 모두 보기' });
    const links = linksTo('/surveys');
    expect(links).toHaveLength(6);
    expect(links.map((a) => a.getAttribute('href')).at(-1)).toBe('/surveys/participate');
    expect(links.at(-1)).toHaveAccessibleName('응답할 설문 모두 보기');
  });

  it.each([true, false])('shows the notification destination for an incomplete first page, even without VOC rows: %s', async (withVoc) => {
    answers.notifications = {
      items: withVoc ? [notification(1)] : [notification(1, { event_type: 'voc.assigned_to_me' })],
      page: { has_more: true, cursor: 'next' },
      unread_count: 101,
    };
    mount();
    expect(await screen.findByRole('link', { name: '내 VOC 모두 보기' })).toHaveAttribute('href', '/notifications');
  });

  it('Z1 renders a lone survey as one whole-row link', async () => {
    answers.surveys = surveysOf(1);
    mount();
    const link = await screen.findByRole('link', { name: '설문 1 응답할 설문 · SRV-1' });
    expect(link.closest('li')?.matches('[data-list-row]')).toBe(true);
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
    expect(link.tabIndex).toBe(0);
  });

  it('Z2 wraps the full title inside the link', async () => {
    answers.surveys = surveysOf(1);
    mount();
    expect(await screen.findByText('설문 1')).toHaveClass('wrap-anywhere');
  });

  it('Z3 a 내 VOC row shows its display id and time; an unavailable subject shows time only', async () => {
    answers.notifications = {
      items: [
        notification(1),
        notification(2, { subject_ref: { visibility_state: 'unavailable' } }),
      ],
      page: { has_more: false },
      unread_count: 2,
    };
    mount();
    await screen.findByRole('link', { name: /VOC-1/ });
    const rows = linksTo('/vocs');
    expect(rows[0]?.textContent).toContain('VOC-1 · ');
    expect(rows[1]?.textContent).not.toContain('·');
  });

  describe('with the surveys page having cached two pages', () => {
    const seed = () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(surveyKeys.answerable, {
        pages: [
          { items: [survey(1)], page: { has_more: true, cursor: 'c1' } },
          { items: [survey(2)], page: { has_more: true, cursor: 'c2' } },
        ],
        pageParams: [undefined, 'c1'],
      });
      return client;
    };
    const surveyGets = () =>
      urls.filter((u) => u.url.startsWith('/api/features/me/answerable-surveys'));

    it('Y1 reads one cursor-less survey page, three requests in total', async () => {
      answers.surveys = surveysOf(1);
      mount(seed());
      await screen.findByRole('region', { name: '내 할 일' });
      await waitFor(() => expect(urls).toHaveLength(3));
      expect(surveyGets().map((u) => u.url)).toEqual(['/api/features/me/answerable-surveys']);
      expect(urls.some((u) => u.url.includes('cursor='))).toBe(false);
    });

    it('Y2 invalidating the answerable key refetches the first page', async () => {
      answers.surveys = surveysOf(1);
      const client = seed();
      mount(client);
      await screen.findByRole('region', { name: '내 할 일' });
      await waitFor(() => expect(urls).toHaveLength(3));
      await client.invalidateQueries({ queryKey: surveyKeys.answerable });
      await waitFor(() => expect(surveyGets()).toHaveLength(2));
      expect(surveyGets().every((u) => !u.url.includes('cursor='))).toBe(true);
    });
  });
});

it('shows the rate-limit wait on Home when a to-do group read returns 429', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/features/notifications')) {
      return json({ code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 } }, 429);
    }
    return json(url.includes('answerable-surveys') ? empty().surveys : empty().requests);
  });
  configureApiClient({ basePath: '/api/features' });
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  try {
    mount();
    const region = await screen.findByRole('region', { name: '내 할 일' });
    expect(await within(region).findByRole('alert')).toHaveTextContent(
      '요청이 너무 많습니다. 7초 후 다시 시도해 주세요.',
    );
    expect(within(region).getAllByRole('button', { name: '다시 시도' })).toHaveLength(1);
  } finally {
    globalThis.fetch = original;
    configureApiClient({ basePath: '' });
  }
});

describe('HomeTodoPanel joined rendering and closed-gate retry (#4694 C8, C10)', () => {
  it('shows the loading surface beside a failure when another read is held with no rows (#4694 C8)', async () => {
    let resolveRequests!: (value: unknown) => void;
    answers = {
      surveys: 'fail',
      notifications: empty().notifications,
      requests: new Promise((resolve) => { resolveRequests = resolve; }),
    };
    const { client } = mount();

    await screen.findByRole('alert');
    const region = screen.getByRole('region', { name: '내 할 일' });
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(within(region).getByRole('alert')).toHaveTextContent('불러오지 못했습니다');
    expect(within(region).getByTestId('home-todo-loading')).toBeInTheDocument();

    resolveRequests(empty().requests);
    await settleQueries(client);
    expect(within(region).queryByTestId('home-todo-loading')).toBeNull();
    expect(within(region).getByRole('alert')).toHaveTextContent('불러오지 못했습니다');
  });

  it('draws one panel failure and one retry for two failed reads beside an answered group, retrying only the two failures (#4694 C8)', async () => {
    answers = {
      surveys: 'fail',
      notifications: 'fail',
      requests: { requests: [request(1, 'pending', ago(DAY))] },
    };
    const { client } = mount();
    await settleQueries(client);

    const region = screen.getByRole('region', { name: '내 할 일' });
    expect(within(region).getByRole('link', { name: /검토 중/ })).toBeInTheDocument();
    expect(within(region).getAllByRole('alert')).toHaveLength(1);
    const retryButtons = within(region).getAllByRole('button', { name: '다시 시도' });
    expect(retryButtons).toHaveLength(1);

    const countPath = (path: string) =>
      urls.filter((entry) => new URL(entry.url, 'http://x').pathname === path).length;
    const surveysBefore = countPath('/api/features/me/answerable-surveys');
    const notificationsBefore = countPath('/api/features/notifications');
    const requestsBefore = countPath('/api/features/permission-requests/mine');

    answers.surveys = surveysOf(1);
    answers.notifications = { items: [notification(1)], page: { has_more: false }, unread_count: 1 };
    fireEvent.click(within(region).getByRole('button', { name: '다시 시도' }));
    await settleQueries(client);

    expect(countPath('/api/features/me/answerable-surveys')).toBe(surveysBefore + 1);
    expect(countPath('/api/features/notifications')).toBe(notificationsBefore + 1);
    expect(countPath('/api/features/permission-requests/mine')).toBe(requestsBefore);
    expect(within(region).queryByRole('alert')).toBeNull();
    expect(within(region).getByRole('link', { name: /설문 1/ })).toBeInTheDocument();
    expect(within(region).getByRole('link', { name: /VOC-1/ })).toBeInTheDocument();
  });

  it('retries only the workspace-admin check and calls no review list when a reset approval check fails (#4694 C10)', async () => {
    const response: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client } = mountQueuePanel({ canAccessFeatures: false, canReviewPermissionRequests: true });
    expect(await screen.findByRole('link', { name: '검토할 권한 요청 1건' })).toBeInTheDocument();

    // Prior review list refresh fails with 500.
    response.reviewRequests = 'fail';
    await act(() => client.refetchQueries({ queryKey: [...permissionRequestsReviewKey, 'pending'] }));
    await settleQueries(client);

    // Revocation notification resets the approval check, and the fresh check returns 500.
    response.permissionCheck = 'fail';
    response.notifications = {
      items: [notification(1, { event_type: 'permission_grant.revoked', subject_type: 'permission_grant', subject_ref: undefined })],
      page: { has_more: false },
      unread_count: 1,
    };
    await act(() => client.refetchQueries({ queryKey: ['notifications'] }));
    await settleQueries(client);

    expect(screen.queryByRole('link', { name: '검토할 권한 요청 1건' })).toBeNull();
    const region = screen.getByRole('region', { name: '내 할 일' });
    const alert = within(region).getByRole('alert');
    expect(alert).toHaveTextContent('불러오지 못했습니다');
    expect(alert).not.toHaveTextContent('검토할 권한 요청');

    const countPath = (path: string) =>
      urls.filter((entry) => new URL(entry.url, 'http://x').pathname === path).length;
    const checksBefore = countPath('/api/features/me/permissions/check');
    const listBefore = countPath('/api/features/permissions/requests');

    // Hold the retried check, click retry: check is called once, list is NOT called.
    let resolveCheck!: (value: unknown) => void;
    response.permissionCheck = new Promise((resolve) => { resolveCheck = resolve; });
    fireEvent.click(within(region).getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(countPath('/api/features/me/permissions/check')).toBe(checksBefore + 1));
    expect(countPath('/api/features/permissions/requests')).toBe(listBefore);

    // Deny the held check: list is still never called.
    resolveCheck({ state: 'blocked_non_requestable', decision: { allow: false } });
    await settleQueries(client);
    expect(countPath('/api/features/permissions/requests')).toBe(listBefore);
  });

  const LIST = '/api/features/permissions/requests';
  const CHECK = '/api/features/me/permissions/check';
  const calls = (path: string) => urls.filter((entry) => new URL(entry.url, 'http://x').pathname === path).length;
  const revoked = (n: number) => ({
    items: [notification(n, { event_type: 'permission_grant.revoked', subject_type: 'permission_grant', subject_ref: undefined })],
    page: { has_more: false },
    unread_count: 1,
  });
  const openReview = async () => {
    const response: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [reviewRequest(1, 'pending')], count: 1 },
    };
    installQueueFetch(response);
    const { client, view } = mountQueuePanel({ canAccessFeatures: false, canReviewPermissionRequests: true });
    await screen.findByRole('link', { name: '검토할 권한 요청 1건' });
    const reread = async (key: readonly unknown[]) => {
      await act(() => client.refetchQueries({ queryKey: key }));
      await settleQueries(client);
    };
    return { response, client, view, reread, reviewKey: [...permissionRequestsReviewKey, 'pending'] };
  };
  const held = () => {
    let resolve!: (value: unknown) => void;
    return { promise: new Promise((done) => { resolve = done; }), resolve: (value: unknown) => resolve(value) };
  };

  it('a second permission signal after a failed check reads no list until the check approves (#4694 C10)', async () => {
    const { response, client, reread } = await openReview();
    response.permissionCheck = 'fail';
    response.notifications = revoked(1);
    await reread(['notifications']);
    const lists = calls(LIST);
    const checks = calls(CHECK);

    const check = held();
    response.permissionCheck = check.promise;
    response.notifications = revoked(2);
    await act(() => client.refetchQueries({ queryKey: ['notifications'] }));
    await waitFor(() => expect(calls(CHECK)).toBe(checks + 1));
    await act(async () => { await Promise.resolve(); });
    expect(calls(LIST)).toBe(lists);

    check.resolve({ state: 'approved', decision: { allow: true } });
    await settleQueries(client);
    expect(calls(LIST)).toBe(lists + 1);
    expect(screen.getByRole('link', { name: '검토할 권한 요청 1건' })).toBeInTheDocument();
  });

  it('retry after a routine check and the list both failed asks the check first (#4694 C10)', async () => {
    const { response, client, reread, reviewKey } = await openReview();
    response.reviewRequests = 'fail';
    await reread(reviewKey);
    response.permissionCheck = 'fail';
    await reread(adminSessionQuery(client)?.queryKey ?? []);
    const lists = calls(LIST);
    const checks = calls(CHECK);

    const check = held();
    response.permissionCheck = check.promise;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(calls(CHECK)).toBe(checks + 1));
    expect(calls(LIST)).toBe(lists);
    check.resolve({ state: 'blocked_non_requestable', decision: { allow: false } });
    await settleQueries(client);
  });

  it('a list refusal shows the check it started: loading, then its failure with retry (#4694 C14)', async () => {
    const { response, client, reviewKey } = await openReview();
    const check = held();
    response.permissionCheck = check.promise;
    response.reviewRequests = 'forbidden';
    await act(() => client.refetchQueries({ queryKey: reviewKey }));
    expect(await screen.findByTestId('home-todo-loading')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '검토할 권한 요청 1건' })).toBeNull();

    check.resolve('fail');
    await settleQueries(client);
    const lists = calls(LIST);
    const checks = calls(CHECK);
    response.permissionCheck = { state: 'blocked_non_requestable', decision: { allow: false } };
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(calls(CHECK)).toBe(checks + 1));
    await settleQueries(client);
    expect(calls(LIST)).toBe(lists);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a list that stays refused is read once more after the check approves, not twice (#4694 C15)', async () => {
    const { response, client, reviewKey } = await openReview();
    response.permissionCheck = 'fail';
    response.reviewRequests = 'forbidden';
    await act(() => client.refetchQueries({ queryKey: reviewKey }));
    await settleQueries(client);
    const lists = calls(LIST);

    const check = held();
    response.permissionCheck = check.promise;
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '다시 시도' }));
    await act(async () => { await Promise.resolve(); });
    expect(calls(LIST)).toBe(lists);
    response.permissionCheck = { state: 'approved', decision: { allow: true } };
    check.resolve({ state: 'approved', decision: { allow: true } });
    await settleQueries(client);
    await settleQueries(client);
    expect(calls(LIST)).toBe(lists + 1);
  });

  it('leaving during the retry keeps no claim: the next visit recovers from its own refusal (#4694 C16)', async () => {
    const { response, client, view, reviewKey } = await openReview();
    response.permissionCheck = 'fail';
    response.reviewRequests = 'forbidden';
    await act(() => client.refetchQueries({ queryKey: reviewKey }));
    await settleQueries(client);

    const answering = globalThis.fetch;
    const leaving = held();
    let holding = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = await answering(input, init);
      if (holding && String(input).includes(LIST)) await leaving.promise;
      return answer;
    });
    const lists = calls(LIST);
    response.permissionCheck = { state: 'approved', decision: { allow: true } };
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(calls(LIST)).toBe(lists + 1));
    view.unmount();
    holding = false;
    leaving.resolve(undefined);
    await act(async () => { await Promise.resolve(); });

    const check = held();
    response.permissionCheck = check.promise;
    const checks = calls(CHECK);
    mountQueuePanel({ canAccessFeatures: false, canReviewPermissionRequests: true }, undefined, client);
    await waitFor(() => expect(calls(CHECK)).toBeGreaterThan(checks));
    await waitFor(() => expect(calls(LIST)).toBe(lists + 2));
    response.reviewRequests = { requests: [reviewRequest(1, 'pending')], count: 1 };
    response.permissionCheck = { state: 'approved', decision: { allow: true } };
    check.resolve({ state: 'approved', decision: { allow: true } });
    expect(await screen.findByRole('link', { name: '검토할 권한 요청 1건' })).toBeInTheDocument();
    await settleQueries(client);
    expect(calls(LIST)).toBe(lists + 3);
  });

  it('the notification link does not hide loading beside a failure (#4694 C13)', async () => {
    const requests = held();
    answers = {
      surveys: 'fail',
      notifications: { items: [notification(1, { event_type: 'voc.assigned_to_me' })], page: { has_more: true, cursor: 'next' }, unread_count: 101 },
      requests: requests.promise,
    };
    const { client } = mount();
    const region = await screen.findByRole('region', { name: '내 할 일' });
    await within(region).findByRole('alert');
    expect(await within(region).findByRole('link', { name: '내 VOC 모두 보기' })).toBeInTheDocument();
    expect(within(region).getByTestId('home-todo-loading')).toBeInTheDocument();
    requests.resolve(empty().requests);
    await settleQueries(client);
  });

  it('reports refused when the workspace-admin check denies review access (#4694 C2)', async () => {
    installQueueFetch({
      permissionCheck: { state: 'request_access', decision: { allow: false } },
      reviewRequests: { requests: [], count: 0 },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    registerNotificationAdminRecheck(client);
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children }: HostLinkProps) => <a href={to}>{children}</a>,
      useHere: () => '/home',
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    const reported: string[] = [];
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <HomeTodoPanel
            canAccessFeatures={false}
            canReviewPermissionRequests={true}
            onState={(state) => reported.push(state)}
          />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await settleQueries(client);
    expect(reported.at(-1)).toBe('shown');
    expect(screen.getByText('일부 할 일 목록을 볼 권한이 없습니다.')).toBeTruthy();
  });

  it('says nothing is waiting, not that something is refused, to a person the server gives no triage count (#4694)', async () => {
    installQueueFetch({ navCounts: { counts: { 'voc.my': 0 } } });
    const reported: string[] = [];
    const { client, view } = mountQueuePanel(
      { canAccessFeatures: true, canReviewPermissionRequests: false, onState: (state) => reported.push(state) },
    );
    await waitFor(() => expect(client.getQueryState([...NAV_COUNTS_QUERY_KEY, undefined])?.status).toBe('success'));
    await settleQueries(client);
    expect(reported.at(-1)).toBe('empty');
    expect(view.container.textContent).not.toContain('권한이 없습니다');

    // Read again: «nothing» is not said before the answer, which can bring a queue of a new grant.
    let resolveNav!: (value: unknown) => void;
    installQueueFetch({ navCounts: new Promise((resolve) => { resolveNav = resolve; }) });
    act(() => { void client.refetchQueries({ queryKey: [...NAV_COUNTS_QUERY_KEY] }); });
    await waitFor(() => expect(reported.at(-1)).toBe('reading'));
    resolveNav({ counts: { 'voc.tab.unassigned': 2 } });
    expect(await screen.findByRole('link', { name: /분류할 VOC/ })).toBeInTheDocument();
    expect(reported.at(-1)).toBe('shown');
  });

  it('does not report empty while a cached empty notifications read is re-reading (#4694 C2)', async () => {
    const reported: string[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children }: HostLinkProps) => <a href={to}>{children}</a>,
      useHere: () => '/home',
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <HomeTodoPanel onState={(state) => reported.push(state)} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await settleQueries(client);
    expect(reported.at(-1)).toBe('empty');

    const refresh = held();
    answers.notifications = refresh.promise;
    const refetch = client.refetchQueries({ queryKey: [...notificationsQueryKey, 'home-todo'] });
    await waitFor(() => expect(client.isFetching({ queryKey: [...notificationsQueryKey, 'home-todo'] })).toBe(1));
    expect(reported.at(-1)).toBe('reading');
    refresh.resolve(empty().notifications);
    await refetch;
    await settleQueries(client);
    expect(reported.at(-1)).toBe('empty');
  });

  it('does not cancel and resend an in-flight retry on a second Retry press (#4694 C3)', async () => {
    answers = {
      surveys: surveysOf(1),
      notifications: { items: [notification(1)], page: { has_more: false }, unread_count: 1 },
      requests: empty().requests,
    };
    const { client } = mount();
    await settleQueries(client);

    answers.notifications = 'fail';
    await act(() => client.refetchQueries({ queryKey: [...notificationsQueryKey, 'home-todo'] }));
    await settleQueries(client);

    const retryHold = held();
    answers.notifications = retryHold.promise;
    const countNotifs = () => urls.filter((entry) => new URL(entry.url, 'http://x').pathname === '/api/features/notifications').length;
    const before = countNotifs();
    const retryButton = within(screen.getByRole('region', { name: '내 할 일' })).getByRole('button', { name: '다시 시도' });
    fireEvent.click(retryButton);
    await waitFor(() => expect(countNotifs()).toBe(before + 1));
    expect(retryButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(retryButton);
    await act(async () => { await Promise.resolve(); });
    expect(countNotifs()).toBe(before + 1);
    retryHold.resolve({ items: [notification(1)], page: { has_more: false }, unread_count: 1 });
    await settleQueries(client);
  });

  it('keeps permission-review reading while a cached workspace-admin check re-reads (#4694 C2)', async () => {
    const checkHold = held();
    const queue: Parameters<typeof installQueueFetch>[0] = {
      permissionCheck: { state: 'approved', decision: { allow: true } },
      reviewRequests: { requests: [], count: 0 },
    };
    installQueueFetch(queue);
    const reported: string[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    registerNotificationAdminRecheck(client);
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children }: HostLinkProps) => <a href={to}>{children}</a>,
      useHere: () => '/home',
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <HomeTodoPanel
            canAccessFeatures={false}
            canReviewPermissionRequests={true}
            onState={(state) => reported.push(state)}
          />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await settleQueries(client);
    expect(reported.at(-1)).toBe('empty');

    queue.permissionCheck = checkHold.promise;
    const adminRefetch = client.refetchQueries({ queryKey: permissionCheckQueryKey({ capability: 'workspace.admin' }) });
    await waitFor(() => expect(reported.at(-1)).toBe('reading'));
    checkHold.resolve({ state: 'approved', decision: { allow: true } });
    await adminRefetch;
    await settleQueries(client);
    expect(reported.at(-1)).toBe('empty');
  });

  it('offers Retry immediately for a 429 survey error (#4694 C10)', async () => {
    let attempt = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/me/answerable-surveys') {
        attempt += 1;
        if (attempt === 1) {
          return new Response(JSON.stringify({ code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 10 } }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '10' },
          });
        }
        return json(surveysOf(1));
      }
      if (path === '/api/features/notifications') return json(empty().notifications);
      if (path === '/api/features/permission-requests/mine') return json(empty().requests);
      return new Response('not mocked', { status: 500 });
    }) as typeof fetch;

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seam: HostSeam = {
      canLink: () => true,
      Link: ({ to, children }: HostLinkProps) => <a href={to}>{children}</a>,
      useHere: () => '/home',
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <HomeTodoPanel onState={() => {}} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    fireEvent.click(retry);
    expect(await screen.findByRole('link', { name: /설문 1/ })).toBeTruthy();
  });

  it.each([false, true])('keeps Retry focused from the first failed read through settlement (offline=%s)', async offline => {
    answers.surveys = 'fail';
    mount(new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnReconnect: false } } }));
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    const read = held();
    answers.surveys = read.promise;
    const sends = () => urls.filter(({ url }) => url.includes('/me/answerable-surveys')).length;
    if (offline) act(() => onlineManager.setOnline(false));
    try {
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: '다시 시도' }) === retry).toBe(true);
        expect(retry).toHaveAttribute('aria-busy', 'true');
        expect(retry).toHaveAttribute('aria-disabled', 'true');
      });
      expect(document.activeElement === retry).toBe(true);
      fireEvent.click(retry);
      expect(sends()).toBe(offline ? 1 : 2);
      if (offline) act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(sends()).toBe(2));
      expect(document.activeElement === retry).toBe(true);
      await act(async () => read.resolve(surveysOf(1)));
      await screen.findByRole('link', { name: /설문 1/ });
      expect(screen.queryByRole('button', { name: '다시 시도' }) === null).toBe(true);
      expect(sends()).toBe(2);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it('rejects a second press after one read settles ahead of observer delivery', async () => {
    answers.surveys = 'fail';
    answers.notifications = 'fail';
    const { client } = mount();
    await settleQueries(client);
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    const slow = held();
    answers.surveys = surveysOf(1);
    answers.notifications = slow.promise;
    const sends = (path: string) => urls.filter(({ url }) => url.includes(path)).length;
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      retry.focus();
      await act(async () => retry.click());
      expect(client.isFetching()).toBe(1);
      retry.click();
      expect(sends('/me/answerable-surveys')).toBe(2);
      expect(sends('/notifications')).toBe(2);
      expect(retry).toHaveAttribute('aria-busy', 'true');
      expect(document.activeElement === retry).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.queryByRole('button', { name: '다시 시도' }) === retry).toBe(true);
      expect(retry).toHaveAttribute('aria-busy', 'true');
      await act(async () => {
        slow.resolve(empty().notifications);
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.queryByRole('button', { name: '다시 시도' }) === null).toBe(true);
    } finally {
      slow.resolve(empty().notifications);
      vi.useRealTimers();
    }
  });
});
