import { useAccessRequestState } from '../../../../test-support/access-request-host';
import type { ReactNode } from 'react';

import { PermissionBlockedPanel } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  permissionCheckQueryKey,
  permissionRequestsMineKey,
} from '../../../../lib/cross-system/usePermissionCheck';
import { permissionRequestsMineAllKey } from '../../../../lib/api/permission-requests';
import { HostSeamProvider } from '../../../../lib/host/host-seam';
import { registerAnchorLinkHost } from '../../../../test/anchor-link-host';
import { RequestAccessButton } from '../../../../components/request-access-button';

beforeAll(registerAnchorLinkHost);

const CAPABILITY = 'finding.manage';
const CAPABILITY_LABEL = 'Finding 관리';
const MANAGED_SYSTEM_ID = '11111111-1111-4111-8111-111111111111';
const RETURN_ROUTE = '/findings?selected=FND-274';
const REASON = 'Need scoped access to verify the distinct finding fixture.';
const CREATED_AT = '2026-08-03T09:30:00.000Z';

function success(id = 'PR-D8-001') {
  return new Response(JSON.stringify({ id, status: 'pending', created_at: CREATED_AT }), {
    status: 201,
    headers: { 'content-type': 'application/json' },
  });
}

function wrap(
  renderTrigger?: (open: () => void) => ReactNode,
  managedSystemId: string | null = MANAGED_SYSTEM_ID,
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
  render(
    <QueryClientProvider client={qc}>
      <RequestAccessButton
        capability={CAPABILITY}
        returnRouteIntent={RETURN_ROUTE}
        {...(managedSystemId !== null ? { managedSystemId } : {})}
        {...(renderTrigger !== undefined ? { renderTrigger } : {})}
      />
    </QueryClientProvider>,
  );
  return { invalidateSpy };
}

function openForm() {
  fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));
  expect(screen.getByTestId('permission-request-form')).toBeInTheDocument();
  expect(screen.getByText(CAPABILITY_LABEL)).toBeInTheDocument();
  expect(screen.queryByText(CAPABILITY)).not.toBeInTheDocument();
  expect(screen.getByLabelText('사유 · 필수')).toBeInTheDocument();
  expect(screen.getByText(MANAGED_SYSTEM_ID)).toBeInTheDocument();
}

function fillReasonAndSubmit(reason = REASON) {
  fireEvent.change(screen.getByTestId('permission-request-reason'), { target: { value: reason } });
  fireEvent.submit(screen.getByTestId('permission-request-form'));
}

// #1170: opening the dialog additionally fetches Managed System names via the
// shared ['managed-systems','all'] query. The pins below guard permission
// requests, so every helper counts POST calls only.
function postCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(
    (call) => (call[1] as RequestInit | undefined)?.method === 'POST',
  );
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>, index = 0) {
  const call = postCalls(fetchMock)[index];
  if (!call) throw new Error(`missing fetch call ${index}`);
  return JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>;
}

function idempotencyKey(fetchMock: ReturnType<typeof vi.fn>, index = 0) {
  const call = postCalls(fetchMock)[index];
  if (!call) throw new Error(`missing fetch call ${index}`);
  return ((call[1] as RequestInit).headers as Record<string, string>)['Idempotency-Key'];
}

describe('<RequestAccessButton>', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => new Response('not mocked', { status: 500 }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test('a hosted non-card trigger submits the caller’s target and return intent through the local dialog', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(permissionRequestsMineKey, { requests: [] });
    client.setQueryData(permissionRequestsMineAllKey, { requests: [] });
    const fetchMock = vi.fn(async () => success());
    globalThis.fetch = fetchMock;
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={{
          canLink: () => true,
          Link: ({ to, children }) => <a href={to}>{children}</a>,
          notifyError: vi.fn(),
          notifySuccess: vi.fn(),
          useAccessRequestState,
          usePermissionLinks: () => ({ permissionRequestHref: () => '/permission-requests' }),
        }}>
          <RequestAccessButton
            capability={CAPABILITY}
            managedSystemId={MANAGED_SYSTEM_ID}
            returnRouteIntent={RETURN_ROUTE}
          />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole('link', { name: '권한 요청' })).not.toBeInTheDocument();
    openForm();
    fillReasonAndSubmit();

    await waitFor(() => expect(postCalls(fetchMock)).toHaveLength(1));
    expect(requestBody(fetchMock)).toMatchObject({
      requested_capability: CAPABILITY,
      requested_managed_system_id: MANAGED_SYSTEM_ID,
      return_route_intent: RETURN_ROUTE,
    });
  });

  test('a local card checks cached empty status until the refetch finds the exact pending request', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(permissionRequestsMineKey, { requests: [] });
    let resolveRead!: (response: Response) => void;
    const read = new Promise<Response>((resolve) => { resolveRead = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input) === '/permission-requests/mine' ? read : new Response('not mocked', { status: 500 }),
    );
    globalThis.fetch = fetchMock;
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={{
          canLink: (href) => href === '/permission-requests',
          Link: ({ to, children, ...props }) => <a href={to} {...props}>{children}</a>,
          notifyError: vi.fn(),
          notifySuccess: vi.fn(),
        }}>
          <RequestAccessButton
            capability={CAPABILITY}
            managedSystemId={MANAGED_SYSTEM_ID}
            returnRouteIntent={RETURN_ROUTE}
            layout="card"
            renderTrigger={(_open, panel) => <PermissionBlockedPanel layout="card" state="request_access" category="Finding" {...panel} />}
          />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain('/permission-requests/mine'));
    expect(screen.queryByRole('button', { name: '권한 요청' })).not.toBeInTheDocument();
    expect(screen.getByText('요청 상태를 확인하는 중입니다.')).toHaveAttribute('role', 'status');

    resolveRead(Response.json({ requests: [{
      id: '22222222-2222-4222-8222-222222222222', requested_capability: CAPABILITY,
      requested_managed_system_id: MANAGED_SYSTEM_ID, requested_object_type: null, requested_object_id: null,
      source_object_type: null, source_object_id: null, source_action_id: null,
      requested_expiration: null, return_route_intent: null, revision: 1, status: 'pending',
      reason: REASON, created_at: CREATED_AT, updated_at: CREATED_AT,
    }] }));

    expect(await screen.findByRole('link', { name: '내 권한 요청 보기' })).toHaveAttribute('href', '/permission-requests');
    expect(screen.queryByText('요청 상태를 확인하는 중입니다.')).not.toBeInTheDocument();
  });

  test('an approval for another system offers the plain request form as remaining access', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const priorSystem = '22222222-2222-4222-8222-222222222222';
    client.setQueryData(permissionRequestsMineKey, { requests: [] });
    client.setQueryData(permissionRequestsMineAllKey, { requests: [{
      requested_capability: CAPABILITY,
      requested_managed_system_id: priorSystem,
      requested_object_id: null,
      status: 'approved',
    }] });
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={{
          canLink: () => true,
          Link: ({ to, children }) => <a href={to}>{children}</a>,
          notifyError: vi.fn(),
          notifySuccess: vi.fn(),
          useAccessRequestState,
          usePermissionLinks: () => ({ permissionRequestHref: () => '/permission-requests' }),
        }}>
          <RequestAccessButton capability={CAPABILITY} managedSystemId={MANAGED_SYSTEM_ID} returnRouteIntent={RETURN_ROUTE}
            layout="card"
            renderTrigger={(_open, panel) => <PermissionBlockedPanel layout="card" state="request_access" category="Finding" {...panel} />}
          />
        </HostSeamProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText(/승인됨/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '남은 권한 요청' })).toHaveAttribute(
      'href', '/permission-requests',
    );
  });

  test.each([
    { pending: false, href: '/company/permission-requests', label: '권한 요청', variant: 'bg-accent-primary' },
    { pending: true, href: '/company/permission-requests', label: '내 권한 요청 보기', variant: 'bg-surface-raised' },
    { pending: false, href: null, label: null, variant: null },
  ])('renders the card action for pending=$pending, href=$href', ({ pending, href, label, variant }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(permissionRequestsMineAllKey, { requests: [] });
    render(<QueryClientProvider client={client}><HostSeamProvider value={{
      canLink: () => true, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn(),
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionRequestHref: () => href, permissionHomeHref: '/company/' }),
    }}>
      <RequestAccessButton capability={CAPABILITY} returnRouteIntent={RETURN_ROUTE} pending={pending} layout="card"
        renderTrigger={(_open, panel) => <PermissionBlockedPanel layout="card" state="request_access" category="Finding" {...panel} />}
      />
    </HostSeamProvider></QueryClientProvider>);
    const home = screen.getByRole('link', { name: '홈으로' });
    expect(home).toHaveClass('bg-surface-raised');
    expect(home).toHaveAttribute('href', '/company/');
    if (label && variant) {
      const action = screen.getByRole('link', { name: label });
      expect(action).toHaveAttribute('href', href);
      expect(action).toHaveClass(variant);
      expect(Array.from(home.parentElement?.children ?? [])).toEqual([action, home]);
    } else {
      expect(Array.from(home.parentElement?.children ?? [])).toEqual([home]);
    }
    expect(screen.queryByRole('button', { name: '권한 요청' })).not.toBeInTheDocument();
    expect(screen.queryByText(/검토 중/)).not.toBeInTheDocument();
  });

  // #2638: the card's links follow inside the host, not by reloading the app.
  test.each([true, false])('follows the card links through the host seam (host follows: %s)', followed => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(permissionRequestsMineAllKey, { requests: [] });
    const follow = vi.fn(() => followed);
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    let openCard: (() => void) | undefined;
    render(<QueryClientProvider client={client}><HostSeamProvider value={{
      canLink: () => true, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn(),
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionRequestHref: () => '/company/permission-requests', permissionHomeHref: '/company/' }),
      useFollowHostHref: () => follow,
    }}>
      <RequestAccessButton capability={CAPABILITY} returnRouteIntent={RETURN_ROUTE} pending={false} layout="card"
        renderTrigger={(open, panel) => { openCard = open; return <PermissionBlockedPanel layout="card" state="request_access" category="Finding" {...panel} />; }}
      />
    </HostSeamProvider></QueryClientProvider>);
    expect(fireEvent.click(screen.getByRole('link', { name: '권한 요청' }))).toBe(!followed);
    expect(fireEvent.click(screen.getByRole('link', { name: '홈으로' }))).toBe(!followed);
    expect(follow.mock.calls).toEqual([['/company/permission-requests'], ['/company/']]);
    act(() => openCard?.());
    expect(follow).toHaveBeenLastCalledWith('/company/permission-requests');
    expect(assign).toHaveBeenCalledTimes(followed ? 0 : 1);
    vi.unstubAllGlobals();
  });

  test.each(['open', 'unavailable'])('keeps the request CTA hidden when open status is %s outside history', async (status) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const pending = {
      id: '22222222-2222-4222-8222-222222222222', requested_capability: CAPABILITY,
      requested_managed_system_id: MANAGED_SYSTEM_ID, requested_object_id: null, status: 'pending',
      reason: 'Older pending request', created_at: CREATED_AT, revision: 1,
    };
    const recent = Array.from({ length: 50 }, (_, index) => ({
      ...pending, id: `recent-${index}`, reason: `Recent request ${index}`,
      status: index === 0 ? 'pending' : 'rejected', created_at: '2026-08-04T09:30:00.000Z',
    }));
    client.setQueryData(permissionRequestsMineAllKey, { requests: recent });
    if (status === 'open') client.setQueryData(permissionRequestsMineKey, { requests: [pending, recent[0]] });
    render(<QueryClientProvider client={client}><HostSeamProvider value={{
      canLink: () => true, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn(),
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionRequestHref: () => '/permission-requests' }),
    }}>
      <RequestAccessButton capability={CAPABILITY} managedSystemId={MANAGED_SYSTEM_ID} returnRouteIntent={RETURN_ROUTE}
        layout="card"
        renderTrigger={(_open, panel) => <PermissionBlockedPanel layout="card" state="request_access" category="Finding" {...panel} />} />
    </HostSeamProvider></QueryClientProvider>);
    if (status === 'unavailable') {
      expect(await screen.findByRole('alert')).toHaveTextContent('확인하지 못했습니다');
      expect(screen.queryByRole('link', { name: '권한 요청' })).toBeNull();
      return;
    }
    const link = await screen.findByRole('link', { name: '내 권한 요청 보기' });
    expect(screen.queryByRole('link', { name: '권한 요청' })).toBeNull();
    expect(link).toHaveAttribute('href', '/permission-requests');
  });

  test('hands the pending explanation to a rendered blocked panel instead of the request sentence', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const pending = {
      id: '33333333-3333-4333-8333-333333333333', requested_capability: CAPABILITY,
      requested_managed_system_id: MANAGED_SYSTEM_ID, requested_object_id: null, status: 'pending',
      reason: 'Pending request', created_at: CREATED_AT, revision: 1,
    };
    client.setQueryData(permissionRequestsMineAllKey, { requests: [pending] });
    client.setQueryData(permissionRequestsMineKey, { requests: [pending] });
    render(<QueryClientProvider client={client}><HostSeamProvider value={{
      canLink: () => true, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn(),
      useAccessRequestState,
      usePermissionLinks: () => ({ permissionRequestHref: () => '/permission-requests' }),
    }}>
      <RequestAccessButton capability={CAPABILITY} managedSystemId={MANAGED_SYSTEM_ID} returnRouteIntent={RETURN_ROUTE}
        layout="card"
        renderTrigger={(_open, panel) => <PermissionBlockedPanel layout="card" state="request_access" category="VOC" {...panel} />} />
    </HostSeamProvider></QueryClientProvider>);
    expect(await screen.findByText('보낸 권한 요청을 검토하고 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText('이 항목에 접근하려면 권한 요청이 필요합니다.')).toBeNull();
  });

  test('AC-D8a clicking Request access renders confirmation before exactly zero POSTs', async () => {
    const fetchMock = vi.fn(async () => success());
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap();

    openForm();
    await act(async () => {
      await Promise.resolve();
    });

    expect(postCalls(fetchMock)).toHaveLength(0);
  });

  test('replaces the dialog trigger with the pending link after a successful request', async () => {
    let pending = false;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (init?.method === 'POST') {
        pending = true;
        return success();
      }
      if (String(input) === '/permission-requests/mine') return Response.json({ requests: pending ? [{
        id: '22222222-2222-4222-8222-222222222222', requested_capability: CAPABILITY,
        requested_managed_system_id: null, requested_object_type: null, requested_object_id: null,
        source_object_type: null, source_object_id: null, source_action_id: null,
        requested_expiration: null, return_route_intent: null, revision: 1, status: 'pending',
        reason: REASON, created_at: CREATED_AT, updated_at: CREATED_AT,
      }] : [] });
      return new Response('not mocked', { status: 500 });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><HostSeamProvider value={{
      canLink: (href) => href === '/permission-requests',
      Link: ({ to, children, ...props }) => <a href={to} {...props}>{children}</a>,
      notifyError: vi.fn(), notifySuccess: vi.fn(), permissionHomeHref: '/company/',
    }}>
      <RequestAccessButton capability={CAPABILITY} returnRouteIntent={RETURN_ROUTE} layout="card"
        renderTrigger={(_open, panel) => <PermissionBlockedPanel layout="card" state="request_access" category="Finding" {...panel} />}
      />
    </HostSeamProvider></QueryClientProvider>);
    const request = await screen.findByRole('button', { name: '권한 요청' });
    const home = screen.getByRole('link', { name: '홈으로' });
    expect(request).toHaveClass('bg-accent-primary');
    expect(Array.from(home.parentElement?.children ?? [])).toEqual([request, home]);
    fireEvent.click(request);
    fillReasonAndSubmit();
    fireEvent.click(await screen.findByRole('button', { name: '확인' }));
    const status = screen.getByRole('link', { name: '내 권한 요청 보기' });
    expect(status).toHaveAttribute('href', '/permission-requests');
    expect(status).toHaveClass('bg-surface-raised');
    expect(Array.from(home.parentElement?.children ?? [])).toEqual([status, home]);
    expect(screen.getByRole('status')).toHaveTextContent('보낸 권한 요청을 검토하고 있습니다.');
    expect(screen.queryByText(/검토 중/)).not.toBeInTheDocument();
  });

  test('renders a workspace-wide request scope in Korean', () => {
    wrap(undefined, null);

    fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));

    expect(screen.getByText('전체')).toBeInTheDocument();
    expect(screen.getByText(CAPABILITY_LABEL)).toBeInTheDocument();
  });

  test('a request-access panel trigger opens the existing permission request form', () => {
    const fetchMock = vi.fn(async () => success());
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap((open) => (
      <PermissionBlockedPanel state="request_access" category="VOC Inbox" onRequestAccess={open} />
    ));

    fireEvent.click(screen.getByRole('button', { name: '권한 요청하기' }));

    expect(screen.getByTestId('permission-request-form')).toBeInTheDocument();
    expect(screen.getByText(CAPABILITY_LABEL)).toBeInTheDocument();
    expect(screen.getByText(MANAGED_SYSTEM_ID)).toBeInTheDocument();
    expect(postCalls(fetchMock)).toHaveLength(0);
  });

  test('the dialog scope summaries show the Managed System name, not the UUID', async () => {
    const requestId = 'e8e8e8e8-e8e8-48e8-88e8-e8e8e8e8e8e8';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === '/managed-systems') {
        return new Response(
          JSON.stringify({ items: [{ id: MANAGED_SYSTEM_ID, name: 'Tableau' }], total: 1 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (path === `/permission-requests/${requestId}`) return Response.json({
        id: requestId, requester_actor_id: requestId, revision: 1, status: 'pending',
        requested_capability: CAPABILITY, requested_managed_system_id: MANAGED_SYSTEM_ID,
        requested_expiration: null, reason: REASON,
        requested_object_type: null, requested_object_id: null, source_object_type: null,
        source_object_id: null, source_action_id: null, source_summary: null, return_route_intent: null,
        created_at: CREATED_AT, updated_at: CREATED_AT,
        latest_admin_question: null, editable_scope_candidates: [], allowed_actions: ['withdraw'],
      });
      return success(requestId);
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap();
    fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));

    expect(await screen.findByText('Tableau')).toBeInTheDocument();
    expect(screen.queryByText(MANAGED_SYSTEM_ID)).not.toBeInTheDocument();

    fillReasonAndSubmit();

    expect(await screen.findByText('권한 요청 완료')).toBeInTheDocument();
    expect(await screen.findByText('Tableau')).toBeInTheDocument();
    expect(screen.queryByText(MANAGED_SYSTEM_ID)).not.toBeInTheDocument();
  });

  test('AC-D8b submitting sends exactly one matching non-hardcoded reason', async () => {
    const fetchMock = vi.fn(async () => success());
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap();
    openForm();

    fillReasonAndSubmit();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = requestBody(fetchMock);
    expect(body.reason).toBe(REASON);
    expect(body.reason).not.toBe('Requested via permission gate');
  });

  test('AC-D8c empty expiration sends capability and exactly no expiration key', async () => {
    const fetchMock = vi.fn(async () => success());
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap();
    openForm();

    fillReasonAndSubmit();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = requestBody(fetchMock);
    expect(body.requested_capability).toBe(CAPABILITY);
    expect(body).not.toHaveProperty('requested_expiration');
  });

  test('AC-D8d expiration sends its end-of-day ISO value exactly once', async () => {
    const fetchMock = vi.fn(async () => success());
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap();
    openForm();
    fireEvent.change(screen.getByTestId('permission-request-expiration'), {
      target: { value: '2026-09-30' },
    });

    fillReasonAndSubmit();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(requestBody(fetchMock).requested_expiration).toBe('2026-09-30T23:59:59.000Z');
  });

  test('AC-D8f successful submit acknowledges the write before its receipt GET settles', async () => {
    const requestId = 'd8d8d8d8-d8d8-48d8-88d8-d8d8d8d8d8d8';
    let finishRead!: (response: Response) => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith(`/permission-requests/${requestId}`)
        ? new Promise<Response>((resolve) => { finishRead = resolve; })
        : success(requestId),
    );
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap();
    openForm();
    fireEvent.change(screen.getByTestId('permission-request-expiration'), {
      target: { value: '2026-09-30' },
    });

    fillReasonAndSubmit();

    expect(await screen.findByText('권한 요청 완료')).toBeInTheDocument();
    await waitFor(() => expect(finishRead).toBeTypeOf('function'));
    expect(screen.queryByTestId('permission-request-id')).toBeNull();
    finishRead(Response.json({
      id: requestId, requester_actor_id: requestId, revision: 1, status: 'pending',
      requested_capability: CAPABILITY, requested_managed_system_id: MANAGED_SYSTEM_ID,
      requested_expiration: '2026-09-30T23:59:59.000Z', reason: REASON,
      requested_object_type: null, requested_object_id: null, source_object_type: null,
      source_object_id: null, source_action_id: null, source_summary: null, return_route_intent: null,
      created_at: '2026-09-03T00:00:00.000Z', updated_at: '2026-09-03T00:00:00.000Z',
      latest_admin_question: null, editable_scope_candidates: [], allowed_actions: ['withdraw'],
    }));
    expect(await screen.findByTestId('permission-request-id')).toHaveTextContent(requestId);
    expect(screen.getByText(CAPABILITY_LABEL)).toBeInTheDocument();
    expect(screen.queryByText(CAPABILITY)).not.toBeInTheDocument();
    expect(screen.getByText('권한')).toBeInTheDocument();
    expect(screen.getByText(MANAGED_SYSTEM_ID)).toBeInTheDocument();
    expect(screen.getByText('사유')).toBeInTheDocument();
    expect(screen.getByText(REASON)).toBeInTheDocument();
    expect(screen.getByText('상태')).toBeInTheDocument();
    expect(screen.getByText('요청일')).toBeInTheDocument();
    expect(screen.getByText('만료일')).toBeInTheDocument();
    expect(screen.getByText('검토 중')).toBeInTheDocument();
    expect(screen.queryByText('pending')).not.toBeInTheDocument();
    expect(screen.getByText('summary:2026-09-03T00:00:00.000Z')).toHaveAttribute('datetime', '2026-09-03T00:00:00.000Z');
    expect(screen.queryByText(CREATED_AT)).not.toBeInTheDocument();
  });

  test('AC-D8g capability-already-granted shows no error and invalidates queries', async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: 'conflict.capability_already_granted',
            message: 'already granted',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
    ) as typeof globalThis.fetch;
    const { invalidateSpy } = wrap();
    openForm();

    fillReasonAndSubmit();

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: permissionCheckQueryKey({
          capability: CAPABILITY,
          managedSystemId: MANAGED_SYSTEM_ID,
        }),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: permissionRequestsMineKey });
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('#1907 duplicate request conflict explains itself in the open dialog, links to the status page and refetches', async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: 'conflict.permission_request_duplicate', message: 'dup' }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
    ) as typeof globalThis.fetch;
    const { invalidateSpy } = wrap();
    openForm();

    fillReasonAndSubmit();

    const notice = await screen.findByTestId('permission-request-conflict');
    expect(notice).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(notice).toHaveTextContent('이미 같은 대상의 요청이 검토 중입니다');
    expect(screen.getByRole('link', { name: '요청 상태 보기' })).toHaveAttribute(
      'href',
      '/permission-requests',
    );
    expect(screen.getByTestId('permission-request-form')).toBeInTheDocument();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: permissionRequestsMineKey });
  });

  test('#1907 already-granted conflict shows the plain message without a status link', async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: 'conflict.capability_already_granted', message: 'granted' }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
    ) as typeof globalThis.fetch;
    wrap();
    openForm();

    fillReasonAndSubmit();

    const notice = await screen.findByTestId('permission-request-conflict');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('이미 권한이 부여되어 있습니다.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '요청 상태 보기' })).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-request-form')).toBeInTheDocument();
  });

  test('#1907 another 409 stays an ordinary error: mapped alert, no status notice or link, no recoverable refetch', async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: 'conflict.idempotency_key_reuse', message: 'reuse' }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
    ) as typeof globalThis.fetch;
    const { invalidateSpy } = wrap();
    openForm();

    fillReasonAndSubmit();

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '이미 처리됐을 수 있습니다. 반영됐는지 먼저 확인해 주세요.',
      ),
    );
    expect(screen.queryByTestId('permission-request-conflict')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '요청 상태 보기' })).not.toBeInTheDocument();
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('permission-request-form')).toBeInTheDocument();
  });

  test('AC-D8h failed retry reuses the key and a post-success new intent rotates it', async () => {
    const fetchMock = vi
      .fn()
      // Leading 500: the dialog-open Managed System name lookup (retry:false).
      .mockResolvedValueOnce(new Response('failed', { status: 500 }))
      .mockResolvedValueOnce(new Response('failed', { status: 500 }))
      .mockResolvedValueOnce(success('PR-D8-RETRY'))
      .mockResolvedValueOnce(success('PR-D8-NEXT'));
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    wrap();
    openForm();

    fillReasonAndSubmit();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
      ),
    );
    fireEvent.submit(screen.getByTestId('permission-request-form'));
    await waitFor(() =>
      expect(screen.getByText('권한 요청 완료')).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: '다른 권한 요청' }));
    fillReasonAndSubmit('A distinct second intent after the successful request.');

    await waitFor(() => expect(postCalls(fetchMock)).toHaveLength(3));
    expect(idempotencyKey(fetchMock, 0)).toBe(idempotencyKey(fetchMock, 1));
    expect(idempotencyKey(fetchMock, 2)).not.toBe(idempotencyKey(fetchMock, 1));
  });
});
