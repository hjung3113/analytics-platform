import { personStates } from '../../../test/person-states';
import {
  type NotificationDto,
  type NotificationEventType,
  notificationDtoSchema,
} from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerNotificationAdminRecheck } from '../../../lib/api/notifications';
import { HOME_INBOX_COPY } from '../../../lib/copy/home';
import { type HostSeam, HostSeamProvider } from '../../../lib/host/host-seam';
import { tanstackHost } from '../../../test/host-adapters/lib/host/tanstack-host';
import { InboxPanel, notificationTarget } from '../InboxPanel';
import { jsonResponse } from '../../../test/json-response';

const VOC_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOTIFICATION_ID = '11111111-1111-4111-8111-111111111111';
const REFERENCED_NOTIFICATION_ID = '22222222-2222-4222-8222-222222222222';
const UNAVAILABLE_NOTIFICATION_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const LONG_SUBJECT_TITLE =
  'A long VOC title that should remain available to people who need the complete subject text';

function makeNotification(overrides: Partial<NotificationDto> = {}): NotificationDto {
  return notificationDtoSchema.parse({
    id: NOTIFICATION_ID,
    event_type: 'voc.assigned_to_me',
    subject_type: 'voc',
    subject_id: NOTIFICATION_ID,
    summary: 'VOC 담당자로 지정되었습니다.',
    detail: { voc_id: VOC_ID },
    created_at: '2026-07-27T00:00:00.000Z',
    read_at: null,
    archived_at: null,
    ...overrides,
  });
}

const TARGET_CASES: Array<{
  eventType: NotificationEventType;
  subjectType: NotificationDto['subject_type'];
  detail: Record<string, unknown>;
  target: string | null;
}> = [
  {
    eventType: 'voc.assigned_to_me',
    subjectType: 'voc',
    detail: { voc_id: VOC_ID },
    target: `/vocs?view=inbox&selected=${VOC_ID}`,
  },
  {
    eventType: 'voc.reporter_replied',
    subjectType: 'voc',
    detail: { voc_id: VOC_ID },
    target: `/vocs?view=inbox&selected=${VOC_ID}`,
  },
  {
    eventType: 'voc.public_update_posted',
    subjectType: 'voc',
    detail: { voc_id: VOC_ID },
    target: `/vocs?view=my&selected=${encodeURIComponent(VOC_ID)}`,
  },
  {
    eventType: 'voc.severity_set_high_or_critical',
    subjectType: 'voc',
    detail: { voc_id: VOC_ID },
    target: `/vocs?view=inbox&selected=${VOC_ID}`,
  },
  {
    eventType: 'task.released',
    subjectType: 'public_update_review_candidate',
    detail: { voc_id: VOC_ID },
    target: `/vocs?view=inbox&selected=${VOC_ID}`,
  },
  {
    eventType: 'task.assigned_to_me',
    subjectType: 'task',
    detail: {},
    target: `/tasks?view=board&param=${NOTIFICATION_ID}`,
  },
  {
    eventType: 'improvement.assigned_to_me',
    subjectType: 'improvement_item',
    detail: {},
    target: `/improvement-items/${NOTIFICATION_ID}`,
  },
  {
    eventType: 'task_request.approved',
    subjectType: 'task_request',
    detail: {},
    target: `/tasks?view=requests&param=${NOTIFICATION_ID}`,
  },
  {
    eventType: 'task_request.rejected',
    subjectType: 'task_request',
    detail: {},
    target: `/tasks?view=requests&param=${NOTIFICATION_ID}`,
  },
  {
    eventType: 'task_request.needs_more_evidence',
    subjectType: 'task_request',
    detail: {},
    target: `/tasks?view=requests&param=${NOTIFICATION_ID}`,
  },
  {
    eventType: 'permission_request.submitted',
    subjectType: 'permission_request',
    detail: {},
    target: `/admin/permissions/requests?tab=all&selected=${NOTIFICATION_ID}`,
  },
  {
    eventType: 'permission_request.decided',
    subjectType: 'permission_request',
    detail: { permission_request_id: NOTIFICATION_ID },
    target: '/permission-requests',
  },
  {
    eventType: 'permission_grant.revoked',
    subjectType: 'permission_grant',
    detail: { permission_grant_id: NOTIFICATION_ID },
    target: '/permission-requests',
  },
];

function installNotificationFetch(
  initialItems: NotificationDto[],
  options: {
    failFirstListRequest?: boolean;
    hasMore?: boolean;
    holdSecondListRequest?: boolean;
    resolvedActors?: Array<{ id: string; display_name: string; email: string }>;
  } = {},
) {
  let items = [...initialItems];
  let listRequests = 0;
  let releaseHeldListRequest: (() => void) | undefined;
  const calls: Array<{ path: string; method: string }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const url = new URL(path, 'http://localhost');
    const method = init?.method ?? 'GET';
    calls.push({ path, method });

    if (url.pathname.endsWith('/actors/resolve') && method === 'GET') {
      return jsonResponse({ actors: options.resolvedActors ?? [], teams: [] });
    }

    if (url.pathname === '/notifications' && method === 'GET') {
      listRequests += 1;
      if (options.failFirstListRequest && listRequests === 1) {
        return jsonResponse({ code: 'internal.unexpected', message: 'temporary failure' }, 500);
      }
      const unread = url.searchParams.get('unread');
      const visible = items.filter((item) => item.archived_at === null);
      const filtered =
        unread === 'true' ? visible.filter((item) => item.read_at === null) : visible;
      const response = jsonResponse({
        items: filtered,
        page: {
          has_more: options.hasMore ?? false,
          ...(options.hasMore ? { cursor: 'next-page' } : {}),
        },
        unread_count: visible.filter((item) => item.read_at === null).length,
      });
      if (options.holdSecondListRequest && listRequests === 2) {
        return new Promise<Response>((resolve) => {
          releaseHeldListRequest = () => resolve(response);
        });
      }
      return response;
    }

    const mutation = url.pathname.match(/^\/notifications\/([^/]+)\/(read|archive)$/);
    if (mutation && method === 'POST') {
      const [, id, action] = mutation;
      const row = items.find((item) => item.id === id);
      if (!row) return jsonResponse({ code: 'not_found.record', message: 'record not found' }, 404);
      if (action === 'read') {
        const updated = { ...row, read_at: row.read_at ?? '2026-07-28T00:00:00.000Z' };
        items = items.map((item) => (item.id === id ? updated : item));
        return jsonResponse(updated);
      }
      const updated = { ...row, archived_at: '2026-07-28T00:00:00.000Z' };
      items = items.map((item) => (item.id === id ? updated : item));
      return jsonResponse(updated);
    }

    return jsonResponse({ code: 'internal.unexpected', message: 'not mocked' }, 500);
  });
  globalThis.fetch = fetchMock as typeof globalThis.fetch;
  return { calls, fetchMock, releaseHeldListRequest: () => releaseHeldListRequest?.() };
}

function renderInbox({ featureHooks = false }: { featureHooks?: boolean } = {}) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const home = createRoute({
    getParentRoute: () => root,
    path: '/home',
    component: () => <InboxPanel />,
  });
  const vocs = createRoute({ getParentRoute: () => root, path: '/vocs', component: () => null });
  const tasks = createRoute({ getParentRoute: () => root, path: '/tasks', component: () => null });
  const permissionRequests = createRoute({
    getParentRoute: () => root,
    path: '/admin/permissions/requests',
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, vocs, tasks, permissionRequests]),
    history: createMemoryHistory({ initialEntries: ['/home'] }),
  });
  const push = vi.spyOn(router.history, 'push');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The feature client's notification-read hook (#3407), on this no-retry test client.
  if (featureHooks) registerNotificationAdminRecheck(queryClient);
  render(
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={tanstackHost}>
        <RouterProvider router={router} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return { push, queryClient, router };
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('notificationTarget', () => {
  it.each(TARGET_CASES)(
    'maps $eventType to its in-app destination',
    ({ eventType, subjectType, detail, target }) => {
      expect(
        notificationTarget(
          makeNotification({
            event_type: eventType,
            subject_type: subjectType,
            detail,
          }),
        ),
      ).toBe(target);
    },
  );

  it('treats a VOC event without a string detail.voc_id as having no destination', () => {
    expect(notificationTarget(makeNotification({ detail: {} }))).toBeNull();
    expect(notificationTarget(makeNotification({ detail: { voc_id: 42 } }))).toBeNull();
    expect(
      notificationTarget(makeNotification({ event_type: 'voc.public_update_posted', detail: {} })),
    ).toBeNull();
  });
});

describe('InboxPanel', () => {
  it('passes each list response to the client notification-read hook, which rechecks workspace admin on a revocation (#3407)', async () => {
    const { calls } = installNotificationFetch([
      makeNotification({ event_type: 'permission_grant.revoked', subject_type: 'permission_grant', detail: { permission_grant_id: NOTIFICATION_ID } }),
    ]);
    renderInbox({ featureHooks: true });
    await waitFor(() => expect(calls.some(({ path }) => path.includes('/me/permissions/check'))).toBe(true));
  });

  it('adds a resolved actor and event state without showing actor IDs', async () => {
    const { calls } = installNotificationFetch(
      [
        makeNotification({
          event_type: 'permission_request.decided',
          subject_type: 'permission_request',
          summary: '권한 요청이 승인되었습니다.',
          detail: { permission_request_id: VOC_ID, actor_id: ACTOR_ID, status: 'approved' },
        }),
      ],
      { resolvedActors: [{ id: ACTOR_ID, display_name: 'Mock User Two', email: 'private@example.test' }] },
    );
    renderInbox();

    const row = await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);
    await waitFor(() =>
      expect(calls.some(({ path }) => path.includes('/actors/resolve'))).toBe(true),
    );
    expect(row).toHaveTextContent('Mock User Two');
    expect(row).toHaveTextContent('승인됨');
    expect(row).not.toHaveTextContent(ACTOR_ID);
    expect(row).not.toHaveTextContent('private@example.test');
  });

  it('shows allowed subject references and hides unavailable subject text', async () => {
    const allowed = makeNotification({
      id: REFERENCED_NOTIFICATION_ID,
      subject_ref: {
        visibility_state: 'allowed',
        display_id: 'VOC-0123',
        title: 'Could not submit the form',
      },
    });
    const unavailable = makeNotification({
      id: UNAVAILABLE_NOTIFICATION_ID,
      subject_ref: { visibility_state: 'unavailable' },
    });
    installNotificationFetch([allowed, unavailable]);
    renderInbox();

    const allowedRow = await screen.findByTestId(`home-inbox-row-${REFERENCED_NOTIFICATION_ID}`);
    const unavailableRow = await screen.findByTestId(
      `home-inbox-row-${UNAVAILABLE_NOTIFICATION_ID}`,
    );
    expect(within(allowedRow).getByText('VOC-0123')).toBeInTheDocument();
    expect(within(allowedRow).getByText('Could not submit the form')).toBeInTheDocument();
    expect(within(allowedRow).getByText('VOC-0123')).toHaveClass(
      'font-mono',
      'text-caption',
      'text-text-muted',
    );
    expect(within(unavailableRow).getByText('접근할 수 없는 항목')).toBeInTheDocument();
    expect(within(unavailableRow).queryByText('Could not submit the form')).not.toBeInTheDocument();
  });

  it.each(['permission_request', 'permission_grant'] as const)(
    'shows the shared capability label for a %s subject title carrying a raw key',
    async (subjectType) => {
      installNotificationFetch([
        makeNotification({
          event_type: 'permission_request.submitted',
          subject_type: subjectType,
          summary: '새 권한 요청이 접수되었습니다.',
          detail: {},
          subject_ref: {
            visibility_state: 'allowed',
            display_id: 'a1b2c3d4',
            title: 'workspace.admin',
          },
        }),
      ]);
      renderInbox();

      const row = await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);
      expect(row).toHaveTextContent('관리자 권한');
      expect(row).not.toHaveTextContent('workspace.admin');
    },
  );

  it.each([
    { subjectState: 'allowed', interaction: 'hover', shouldShowTooltip: true },
    { subjectState: 'allowed', interaction: 'focus', shouldShowTooltip: true },
    { subjectState: 'unavailable', interaction: 'hover', shouldShowTooltip: false },
    { subjectState: 'unavailable', interaction: 'focus', shouldShowTooltip: false },
  ] as const)(
    'handles $subjectState subject title on row $interaction',
    async ({ subjectState, interaction, shouldShowTooltip }) => {
      const allowed = makeNotification({
        id: REFERENCED_NOTIFICATION_ID,
        subject_ref: {
          visibility_state: 'allowed',
          display_id: 'VOC-0123',
          title: LONG_SUBJECT_TITLE,
        },
      });
      const unavailable = makeNotification({
        id: UNAVAILABLE_NOTIFICATION_ID,
        subject_ref: { visibility_state: 'unavailable' },
      });
      installNotificationFetch([allowed, unavailable]);
      renderInbox();

      const rowId =
        subjectState === 'allowed' ? REFERENCED_NOTIFICATION_ID : UNAVAILABLE_NOTIFICATION_ID;
      const row = await screen.findByTestId(`home-inbox-row-${rowId}`);
      const link = within(row).getByRole('link');
      expect(within(row).getAllByRole('link')).toHaveLength(1);
      expect(within(row).getAllByRole('button')).toHaveLength(2);

      if (interaction === 'hover') {
        fireEvent.pointerMove(link, { pointerType: 'mouse' });
      } else {
        fireEvent.focus(link);
      }

      if (shouldShowTooltip) {
        expect(await screen.findByRole('tooltip')).toHaveTextContent(LONG_SUBJECT_TITLE);
      } else {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 450));
        });
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      }
    },
  );

  it.each([
    { subjectState: 'allowed', interaction: 'hover', shouldShowTooltip: true },
    { subjectState: 'allowed', interaction: 'focus', shouldShowTooltip: true },
    { subjectState: 'unavailable', interaction: 'hover', shouldShowTooltip: false },
    { subjectState: 'unavailable', interaction: 'focus', shouldShowTooltip: false },
  ] as const)(
    'keeps the read/no-target Archive tab stop for a $subjectState subject on $interaction',
    async ({ subjectState, interaction, shouldShowTooltip }) => {
      const user = userEvent.setup();
      const readPermissionDecision = makeNotification({
        id: REFERENCED_NOTIFICATION_ID,
        event_type: 'voc.public_update_posted',
        subject_type: 'voc',
        summary: 'VOC 진행 상태가 변경되었습니다.',
        detail: {},
        read_at: '2026-07-27T01:00:00.000Z',
        subject_ref:
          subjectState === 'allowed'
            ? {
                visibility_state: 'allowed',
                display_id: 'PR-0123',
                title: LONG_SUBJECT_TITLE,
              }
            : { visibility_state: 'unavailable' },
      });
      installNotificationFetch([makeNotification(), readPermissionDecision]);
      renderInbox();

      await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);
      fireEvent.click(screen.getByRole('radio', { name: '전체' }));
      const row = await screen.findByTestId(`home-inbox-row-${REFERENCED_NOTIFICATION_ID}`);
      const archive = within(row).getByRole('button', { name: '보관' });

      expect(within(row).queryByRole('link')).not.toBeInTheDocument();
      expect(within(row).getAllByRole('button')).toEqual([archive]);
      expect(
        Array.from(
          row.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        ),
      ).toEqual([archive]);

      if (interaction === 'hover') {
        fireEvent.pointerMove(archive, { pointerType: 'mouse' });
      } else {
        screen.getByRole('radio', { name: '전체' }).focus();
        await user.tab();
        expect(screen.getByRole('button', { name: '모두 읽음' })).toHaveFocus();
        for (let tab = 0; tab < 4; tab += 1) await user.tab();
        expect(archive).toHaveFocus();
      }

      if (shouldShowTooltip) {
        expect(await screen.findByRole('tooltip')).toHaveTextContent(LONG_SUBJECT_TITLE);
      } else {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 450));
        });
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      }
    },
  );

  it('requests unread by default and omits the unread filter for All', async () => {
    const { calls } = installNotificationFetch([makeNotification()]);
    renderInbox();
    await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);

    expect(screen.getByRole('radio', { name: '읽지 않음' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('radio', { name: '전체' })).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(screen.getByRole('radio', { name: '전체' }));
    await waitFor(() =>
      expect(calls.some(({ path, method }) => method === 'GET' && path === '/notifications')).toBe(
        true,
      ),
    );

    expect(calls.some(({ path }) => path.includes('unread=true'))).toBe(true);
    expect(calls.some(({ path }) => path === '/notifications?unread=false')).toBe(false);
    expect(screen.getByRole('radio', { name: '읽지 않음' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('radio', { name: '전체' })).toHaveAttribute('aria-checked', 'true');
  });

  it('marks all unread notifications with one header action', async () => {
    const first = makeNotification();
    const second = makeNotification({ id: '33333333-3333-4333-8333-333333333333' });
    const { calls } = installNotificationFetch([first, second]);
    renderInbox();

    fireEvent.click(await screen.findByRole('button', { name: '모두 읽음' }));
    await screen.findByText('읽지 않은 알림이 없습니다.');
    expect(calls.filter(({ method }) => method === 'POST')).toEqual([first, second].map(({ id }) => ({
      path: `/notifications/${id}/read`, method: 'POST',
    })));
  });

  it('marks an unread VOC as read and navigates to its detail route', async () => {
    const { calls } = installNotificationFetch([makeNotification()]);
    const { push } = renderInbox();

    fireEvent.click(await screen.findByRole('link', { name: /VOC 담당자로/ }));

    await waitFor(() =>
      expect(
        calls.some(
          ({ path, method }) =>
            path === `/notifications/${NOTIFICATION_ID}/read` && method === 'POST',
        ),
      ).toBe(true),
    );
    expect(push.mock.calls[0]?.[0]).toBe(`/vocs?view=inbox&selected=${VOC_ID}`);
  });

  it('navigates from an already-read row without sending a read request', async () => {
    const { calls } = installNotificationFetch([
      makeNotification({ read_at: '2026-07-27T01:00:00.000Z' }),
    ]);
    const { push } = renderInbox();

    fireEvent.click(await screen.findByRole('radio', { name: '전체' }));
    fireEvent.click(await screen.findByRole('link', { name: /VOC 담당자로/ }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(calls.filter(({ method, path }) => method === 'POST' && path.endsWith('/read'))).toEqual(
      [],
    );
    expect(push.mock.calls[0]?.[0]).toBe(`/vocs?view=inbox&selected=${VOC_ID}`);
  });

  it('marks a permission decision as read from its sibling action without navigating', async () => {
    const permissionDecision = makeNotification({
      event_type: 'permission_request.decided',
      subject_type: 'permission_request',
      summary: '권한 요청이 처리되었습니다.',
      detail: {},
    });
    const { calls } = installNotificationFetch([permissionDecision]);
    const { push } = renderInbox();

    await screen.findByRole('link', { name: /권한 요청이 처리되었습니다/ });
    fireEvent.click(await screen.findByRole('button', { name: '읽음으로 표시' }));

    await waitFor(() =>
      expect(
        calls.some(
          ({ path, method }) =>
            path === `/notifications/${NOTIFICATION_ID}/read` && method === 'POST',
        ),
      ).toBe(true),
    );
    expect(push).not.toHaveBeenCalled();
  });

  it('links an already-read permission decision while keeping Archive as a sibling action', async () => {
    const permissionDecision = makeNotification({
      event_type: 'permission_request.decided',
      subject_type: 'permission_request',
      summary: '권한 요청이 처리되었습니다.',
      detail: {},
      read_at: '2026-07-27T01:00:00.000Z',
    });
    installNotificationFetch([permissionDecision]);
    renderInbox();

    fireEvent.click(await screen.findByRole('radio', { name: '전체' }));
    const row = await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);

    expect(within(row).getByRole('link', { name: /권한 요청이 처리되었습니다/ })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: '보관' })).toBeInTheDocument();
    expect(within(row).getAllByRole('button')).toHaveLength(1);
  });

  it('disables Load more while the notification list refetches', async () => {
    const { calls, releaseHeldListRequest } = installNotificationFetch([makeNotification()], {
      hasMore: true,
      holdSecondListRequest: true,
    });
    renderInbox();
    await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);

    const loadMore = screen.getByRole('button', { name: '더 불러오기' });
    expect(loadMore).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '보관' }));
    await waitFor(() =>
      expect(
        calls.filter(({ method, path }) => method === 'GET' && path.startsWith('/notifications')),
      ).toHaveLength(2),
    );
    await waitFor(() => expect(loadMore).toHaveAttribute('aria-disabled', 'true'));

    releaseHeldListRequest();
    await waitFor(() => expect(loadMore).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('archives a row and removes it after the list refetches', async () => {
    installNotificationFetch([makeNotification()]);
    renderInbox();
    await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);

    fireEvent.click(screen.getByRole('button', { name: '보관' }));

    await waitFor(() =>
      expect(screen.queryByTestId(`home-inbox-row-${NOTIFICATION_ID}`)).not.toBeInTheDocument(),
    );
  });

  it('shows both filter-specific empty states', async () => {
    installNotificationFetch([]);
    renderInbox();

    const unreadEmpty = await screen.findByTestId('list-state-message');
    expect(unreadEmpty).toHaveAttribute('data-variant', 'empty');
    expect(within(unreadEmpty).getByText('읽지 않은 알림이 없습니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '전체' }));
    const allEmpty = await screen.findByTestId('list-state-message');
    expect(allEmpty).toHaveAttribute('data-variant', 'empty');
    expect(within(allEmpty).getByText('받은 알림이 없습니다.')).toBeInTheDocument();
  });

  it('shows the list error and Retry refetches it', async () => {
    const { calls } = installNotificationFetch([], { failFirstListRequest: true });
    renderInbox();

    await screen.findByText('알림을 불러오지 못했습니다.');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByText('읽지 않은 알림이 없습니다.');
    expect(calls.filter(({ method }) => method === 'GET')).toHaveLength(2);
  });
});

describe('host seam', () => {
  function renderWithSeam(notifyError = vi.fn(), variant?: 'recent') {
    const seam: HostSeam = {
      canLink: () => false,
      Link: () => null,
      notifyError,
      notifySuccess: vi.fn(),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <HostSeamProvider value={seam}>
          <InboxPanel {...(variant ? { variant } : {})} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    return { notifyError };
  }

  it('renders an unread notification the host cannot link with a noninteractive body and explicit actions', async () => {
    const { calls } = installNotificationFetch([makeNotification()]);
    renderWithSeam();

    const row = await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
    expect(
      within(row).queryByRole('button', { name: /VOC 담당자로 지정되었습니다/ }),
    ).not.toBeInTheDocument();
    expect(
      within(row)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['읽음으로 표시', '보관']);
    fireEvent.click(within(row).getByText('VOC 담당자로 지정되었습니다.'));
    expect(calls.filter(({ method }) => method === 'POST')).toEqual([]);

    fireEvent.click(within(row).getByRole('button', { name: '읽음으로 표시' }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: `/notifications/${NOTIFICATION_ID}/read`,
        method: 'POST',
      }),
    );
  });

  it('keeps only the archive action on a read notification the host cannot link', async () => {
    installNotificationFetch([makeNotification({ read_at: '2026-07-27T01:00:00.000Z' })]);
    renderWithSeam();
    fireEvent.click(await screen.findByRole('radio', { name: '전체' }));

    const row = await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
    expect(within(row).getAllByRole('button')).toHaveLength(1);
    expect(within(row).getByRole('button', { name: '보관' })).toBeInTheDocument();
  });

  it('recent variant lists read and unread rows once, without the filter or load-more', async () => {
    const readId = '99999999-9999-4999-8999-999999999999';
    const { calls } = installNotificationFetch(
      [
        makeNotification(),
        makeNotification({ id: readId, subject_id: readId, read_at: '2026-07-27T01:00:00.000Z' }),
      ],
      { hasMore: true },
    );
    renderWithSeam(undefined, 'recent');

    expect(await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`)).toBeInTheDocument();
    expect(screen.getByTestId(`home-inbox-row-${readId}`)).toBeInTheDocument();
    expect(
      screen.queryByRole('group', { name: HOME_INBOX_COPY.filterLabel }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: HOME_INBOX_COPY.loadMore }),
    ).not.toBeInTheDocument();
    expect(calls.filter(({ method }) => method === 'GET').map(({ path }) => path)).toEqual([
      '/notifications?limit=10',
    ]);
  });

  it('reports a failed mark-read through the host', async () => {
    installNotificationFetch([makeNotification()]);
    const { notifyError } = renderWithSeam();
    await screen.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500),
    ) as typeof globalThis.fetch;

    fireEvent.click(screen.getByRole('button', { name: '읽음으로 표시' }));

    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifyError).toHaveBeenCalledWith(expect.any(String));
  });
});

describe('focus after a row action', () => {
  const ID_1 = '11111111-1111-4111-8111-111111111111';
  const ID_2 = '22222222-2222-4222-8222-222222222222';
  const ID_3 = '33333333-3333-4333-8333-333333333333';
  const row = (id: string) => screen.findByTestId(`home-inbox-row-${id}`);
  const three = () =>
    [ID_1, ID_2, ID_3].map((id) =>
      makeNotification({ id, subject_id: id, summary: `알림 ${id.slice(0, 1)}` }),
    );

  it('moves to the next row action after Mark as read removes the row from Unread', async () => {
    const user = userEvent.setup();
    installNotificationFetch(three());
    renderInbox();
    await user.click(within(await row(ID_2)).getByRole('button', { name: '읽음으로 표시' }));

    await waitFor(() =>
      expect(screen.queryByTestId(`home-inbox-row-${ID_2}`)).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(screen.getByTestId(`home-inbox-row-${ID_3}`)).getByRole('button', {
          name: '읽음으로 표시',
        }),
      ),
    );
  });

  it('moves to the previous row when the last row is archived', async () => {
    const user = userEvent.setup();
    installNotificationFetch(three());
    renderInbox();
    await user.click(within(await row(ID_3)).getByRole('button', { name: '보관' }));

    await waitFor(() =>
      expect(screen.queryByTestId(`home-inbox-row-${ID_3}`)).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(screen.getByTestId(`home-inbox-row-${ID_2}`)).getByRole('button', {
          name: '읽음으로 표시',
        }),
      ),
    );
  });

  it('moves to the empty state when the list empties', async () => {
    const user = userEvent.setup();
    installNotificationFetch([makeNotification()]);
    renderInbox();
    await user.click(within(await row(NOTIFICATION_ID)).getByRole('button', { name: '보관' }));

    const empty = await screen.findByText('읽지 않은 알림이 없습니다.');
    await waitFor(() => expect(document.activeElement).toBe(empty.closest('[tabindex="-1"]')));
  });

  it('moves to the same row Archive when Mark as read keeps the row in All', async () => {
    const user = userEvent.setup();
    installNotificationFetch(three());
    renderInbox();
    await user.click(await screen.findByRole('radio', { name: '전체' }));
    await user.click(within(await row(ID_2)).getByRole('button', { name: '읽음으로 표시' }));

    await waitFor(() =>
      expect(
        within(screen.getByTestId(`home-inbox-row-${ID_2}`)).queryByRole('button', {
          name: '읽음으로 표시',
        }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(screen.getByTestId(`home-inbox-row-${ID_2}`)).getByRole('button', { name: '보관' }),
      ),
    );
  });
});

describe('focus while a row action is pending', () => {
  const ID_1 = '11111111-1111-4111-8111-111111111111';
  const ID_2 = '22222222-2222-4222-8222-222222222222';

  it.each(['page', 'recent'] as const)(
    'loses focus while Mark as read is disabled, then focuses the same row Archive (%s)',
    async (variant) => {
      const user = userEvent.setup();
      const { fetchMock } = installNotificationFetch(
        [ID_1, ID_2].map((id) => makeNotification({ id, subject_id: id })),
      );
      const innerFetch = globalThis.fetch;
      let releasePost: (() => void) | undefined;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          await new Promise<void>((resolve) => {
            releasePost = resolve;
          });
        }
        return innerFetch(input, init);
      }) as typeof globalThis.fetch;
      const seam: HostSeam = {
        canLink: () => false,
        Link: () => null,
        notifyError: vi.fn(),
        notifySuccess: vi.fn(),
      };
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <HostSeamProvider value={seam}>
            <div data-testid="scope">
              <InboxPanel variant={variant} />
            </div>
          </HostSeamProvider>
        </QueryClientProvider>,
      );
      if (variant === 'page') await user.click(await screen.findByRole('radio', { name: '전체' }));
      const second = await screen.findByTestId(`home-inbox-row-${ID_2}`);
      const markRead = within(second).getByRole('button', { name: '읽음으로 표시' });
      markRead.focus();
      expect(markRead).toHaveFocus();
      fireEvent.click(markRead);

      await waitFor(() => expect(markRead).toBeDisabled());
      // The browser drops focus from the disabled button while the request is pending.
      await waitFor(() => expect(document.body).toHaveFocus());
      await act(async () => {
        releasePost?.();
      });

      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(screen.getByTestId(`home-inbox-row-${ID_2}`)).getByRole('button', {
            name: '보관',
          }),
        ),
      );
      expect(screen.getByTestId('scope')).toContainElement(document.activeElement as HTMLElement);
      expect(fetchMock).toHaveBeenCalled();
    },
  );
});

const bulkRows = [
  makeNotification({ summary: 'First inbox item' }),
  makeNotification({ id: REFERENCED_NOTIFICATION_ID, summary: 'Second inbox item' }),
  makeNotification({ id: UNAVAILABLE_NOTIFICATION_ID, summary: 'Third inbox item' }),
];

function bulkFetch({
  snapshot,
  write,
}: {
  snapshot?(signal: AbortSignal | null | undefined): Promise<void>;
  write?(id: string): Response | undefined;
} = {}) {
  const writes: string[] = [];
  const cursors: (string | null)[] = [];
  const read = new Set<string>();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input), 'http://localhost');
    const asRead = (row: NotificationDto) => ({ ...row, read_at: '2026-07-28T00:00:00.000Z' });
    if (pathname.endsWith('/notifications')) {
      const unread = bulkRows.filter(row => !read.has(row.id));
      if (searchParams.get('limit') === '100') {
        const cursor = searchParams.get('cursor');
        cursors.push(cursor);
        if (cursor === null) await snapshot?.(init?.signal);
        return Response.json({
          items: cursor === null ? unread.slice(0, 1) : unread.slice(1),
          page: cursor === null ? { has_more: true, cursor: 'older' } : { has_more: false },
          unread_count: unread.length,
        });
      }
      const items = searchParams.get('unread') === 'true' ? unread : bulkRows.map(row => read.has(row.id) ? asRead(row) : row);
      return Response.json({ items, page: { has_more: false }, unread_count: unread.length });
    }
    const id = pathname.match(/\/notifications\/([^/]+)\/read$/)?.[1];
    const row = bulkRows.find(item => item.id === id);
    if (row && init?.method === 'POST') {
      writes.push(row.id);
      const refusal = write?.(row.id);
      if (refusal) return refusal;
      read.add(row.id);
      return Response.json(asRead(row));
    }
    return Response.json({ code: 'internal.unexpected' }, { status: 500 });
  });
  return { writes, cursors };
}

function renderBulkPanels({ recent = false } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = { ...tanstackHost, canLink: () => false };
  const ui = (showRecent: boolean) => <QueryClientProvider client={queryClient}>
    <HostSeamProvider value={host}>
      <InboxPanel />
      {showRecent && <InboxPanel variant="recent" />}
    </HostSeamProvider>
  </QueryClientProvider>;
  const view = render(ui(recent));
  return { ...view, showRecent: (visible: boolean) => view.rerender(ui(visible)), queryClient };
}

it('shares one bulk lock with the bell, including single read, and consumes all unread cursor pages', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { writes, cursors } = bulkFetch({ snapshot: () => held });
  const { showRecent } = renderBulkPanels();
  fireEvent.click(await screen.findByRole('button', { name: '모두 읽음' }));
  await waitFor(() => expect(cursors).toEqual([null]));
  showRecent(true);
  const [, bellPanel] = await screen.findAllByTestId('home-inbox-list');
  if (!bellPanel) throw new Error('The bell Inbox is missing.');
  const bell = within(bellPanel);
  const firstRow = await bell.findByTestId(`home-inbox-row-${NOTIFICATION_ID}`);
  const bellRead = within(firstRow).getByRole('button', { name: HOME_INBOX_COPY.markAsRead });
  try {
    const bellBulk = bell.getByRole('button', { name: /모두 읽음|읽음으로 표시하는 중/ });
    fireEvent.click(bellBulk);
    fireEvent.click(bellRead);
    expect(bellBulk).toBeDisabled();
    expect(bellRead).toBeDisabled();
    expect(cursors).toEqual([null]);
    expect(writes).toEqual([]);
  } finally {
    release();
  }
  await waitFor(() => expect(writes).toEqual(bulkRows.map(row => row.id)));
  expect(cursors).toEqual([null, 'older']);
});

it('aborts the in-flight unread snapshot when the session cache is replaced', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let readSignal: AbortSignal | null | undefined;
  const { cursors, writes } = bulkFetch({ snapshot: signal => { readSignal = signal; return held; } });
  const { queryClient } = renderBulkPanels();
  fireEvent.click(await screen.findByRole('button', { name: '모두 읽음' }));
  await waitFor(() => expect(cursors).toEqual([null]));
  try {
    act(() => queryClient.clear());
    expect(readSignal?.aborted).toBe(true);
  } finally {
    await act(async () => { release(); });
  }
  expect(cursors).toEqual([null]);
  expect(writes).toEqual([]);
});

it('waits on Retry-After, resumes the same row, and reports the remaining refusal by kind', async () => {
  let limitOnce = true;
  const { writes, cursors } = bulkFetch({ write: id => {
    if (id === REFERENCED_NOTIFICATION_ID && limitOnce) {
      limitOnce = false;
      return Response.json({ code: 'rate_limited.actor' }, { status: 429, headers: { 'Retry-After': '3' } });
    }
    if (id === UNAVAILABLE_NOTIFICATION_ID) return Response.json({ code: 'not_found.record' }, { status: 404 });
    return undefined;
  } });
  renderBulkPanels();
  const trigger = await screen.findByRole('button', { name: '모두 읽음' });
  vi.useFakeTimers();
  try {
    fireEvent.click(trigger);
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeVisible();
    expect(screen.getByText('2개 알림 대기 중')).toBeVisible();
    expect(cursors).toEqual([null, 'older']);
    await act(() => vi.advanceTimersByTimeAsync(2900));
    expect(writes).toEqual([NOTIFICATION_ID, REFERENCED_NOTIFICATION_ID]);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(writes).toEqual([NOTIFICATION_ID, REFERENCED_NOTIFICATION_ID, REFERENCED_NOTIFICATION_ID, UNAVAILABLE_NOTIFICATION_ID]);
    expect(screen.getByRole('status')).toHaveTextContent('알림 2개를 읽음으로 표시했습니다.');
    expect(screen.getByRole('status')).toHaveTextContent('존재하지 않거나 접근할 수 없는 항목입니다.');
  } finally {
    vi.useRealTimers();
  }
});

it.each(['leaving the page', 'replacing the session'])('drops the waiting inbox queue on %s', async stop => {
  const { writes } = bulkFetch({ write: () =>
    Response.json({ code: 'rate_limited.actor' }, { status: 429, headers: { 'Retry-After': '3' } }),
  });
  const { unmount, queryClient } = renderBulkPanels();
  const trigger = await screen.findByRole('button', { name: '모두 읽음' });
  vi.useFakeTimers();
  try {
    fireEvent.click(trigger);
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeVisible();
    if (stop === 'leaving the page') unmount();
    else act(() => queryClient.clear());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(writes).toEqual([NOTIFICATION_ID]);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['name', 'login', 'blank', 'uuid', 'failed'] as const)('uses only a readable inbox actor prefix in the %s state', async state => {
  const person = personStates[state];
  const summary = '권한 요청이 승인되었습니다.';
  installNotificationFetch([makeNotification({
    event_type: 'permission_request.decided',
    subject_type: 'permission_request',
    summary,
    detail: { permission_request_id: VOC_ID, actor_id: ACTOR_ID, status: 'approved' },
  })], { resolvedActors: person.displayName === undefined ? [] : [{ id: ACTOR_ID, display_name: person.displayName, email: person.email ?? '' }] });
  renderInbox();
  const expected = state === 'name' || state === 'login'
    ? HOME_INBOX_COPY.notificationActorSummary(person.label, summary)
    : summary;
  expect(await screen.findByText(expected)).toBeInTheDocument();
});
