import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { usePermissionCheckBridge as usePermissionCheck } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { TriageRoute } from '../../../../test/screen-host/features/voc/routes/TriageRoute';
import { registerTriageTestHost } from '../../../../test/triage-host';
import { createPermissionRequestSchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

let search: Record<string, string> = {};
const useMeMock = vi.hoisted(() => vi.fn(() => ({ isLoading: false, data: { workspace_id: 'ws-1', actor: { id: 'actor-1', external_id: 'x', email: 'x@example.test', display_name: '운영자', role_level: 'developer' } } })));
vi.mock('../../../../lib/auth/useMe', () => ({ useMe: useMeMock }));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: useMeMock,
}));
vi.mock('../../../../lib/cross-system/usePermissionCheckBridge', () => ({
  usePermissionCheckBridge: vi.fn(),
  permissionCheckQueryKey: () => ['permission-check'],
  permissionRequestsMineKey: ['permission-requests-mine'],
}));

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const clients: QueryClient[] = [];
function mount(state: string, queueDenied = false, requestableSystem: string | null = B) {
  vi.mocked(usePermissionCheck).mockImplementation(({ capability, managedSystemId }) => ({
    isPending: false,
    fetchStatus: 'idle',
    data: capability === 'voc.read' && managedSystemId === requestableSystem
      ? { state: 'request_access', decision: { allow: false } }
      : { state, decision: { allow: state === 'approved' } },
  }) as unknown as ReturnType<typeof usePermissionCheck>);
  const requests: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      let body: unknown = { counts: {} };
      let status = 200;
      if (path === '/me/permissions/scope') {
        body = { scope: { kind: 'scoped', managed_system_ids: [] } };
      } else if (path === '/vocs' && queueDenied) {
        status = 403;
        body = {
          code: 'permission.denied',
          message: 'denied',
          requestable_permission: {
            permission: 'voc.read',
            managed_system_id: requestableSystem,
            reason_required: true,
          },
        };
      } else if (path === '/permission-requests/mine') {
        body = { requests: [] };
      } else if (path === '/permission-requests' && init?.method === 'POST') {
        requests.push(JSON.parse(String(init.body)));
        // The request payload is the observed seam; keep the dialog open after submission.
        status = 400;
        body = { code: 'validation.failed', message: 'test response' };
      }
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <TriageRoute />
    </QueryClientProvider>,
  );
  return requests;
}
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  search = {};
});

beforeAll(() => registerTriageTestHost(() => search, vi.fn()));

describe('분류 request access', () => {
  it.each([
    ['default', undefined, 'request_access', false, 'voc.triage', undefined],
    ['selected System', A, 'request_access', false, 'voc.triage', A],
    ['queue envelope', A, 'approved', true, 'voc.read', B],
  ] as const)(
    'submits the correct request for %s',
    async (_label, managedSystem, state, queueDenied, capability, requestedSystem) => {
      search = managedSystem ? { managedSystem } : {};
      const requests = mount(state, queueDenied);
      const request = await screen.findByRole('button', { name: '권한 요청' }, { timeout: 5000 });
      expect(request).toHaveClass('bg-accent-primary');
      expect(Array.from(request.parentElement?.children ?? [])).toEqual([request]);
      expect(screen.getByText('필요한 권한')).toBeInTheDocument();
      fireEvent.click(request);
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByTestId('permission-request-reason'), {
        target: { value: '분류 업무에 필요합니다.' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: '요청 제출' }));
      await waitFor(() => expect(requests).toHaveLength(1));
      // The posted payload must satisfy the transport contract the route validates.
      const parsed = createPermissionRequestSchema.parse(requests[0]);
      expect(parsed.requested_capability).toBe(capability);
      expect(parsed.requested_managed_system_id).toBe(requestedSystem);
      expect(requests[0]).toEqual({
        requested_capability: capability,
        ...(requestedSystem ? { requested_managed_system_id: requestedSystem } : {}),
        reason: '분류 업무에 필요합니다.',
        return_route_intent: '/vocs?view=triage',
      });
      if (capability === 'voc.read') {
        expect(
          screen.getByText(PERMISSION_BLOCKED_REASONS.vocTriageMissingReadManagedSystem),
        ).toBeInTheDocument();
      } else if (managedSystem) {
        expect(
          screen.getByText('선택한 시스템의 VOC 분류 권한이 없습니다.'),
        ).toBeInTheDocument();
      }
    },
  );

  it('keeps a voc.read denial without a requestable System non-requestable', async () => {
    search = {};
    const requests = mount('approved', true, null);
    const guidance = await screen.findByText(
      PERMISSION_BLOCKED_REASONS.vocTriageMissingReadSelectSystem,
      {},
      { timeout: 5000 },
    );
    expect(guidance.closest('[data-state]')).toBeNull();
    const reason = screen.getByText(PERMISSION_BLOCKED_REASONS.vocTriageMissingRead);
    expect(reason.closest('[data-state]')).toHaveAttribute('data-state', 'blocked_not_requestable');
    expect(screen.queryByRole('button', { name: '권한 요청' })).not.toBeInTheDocument();
    expect(requests).toHaveLength(0);
  });

  it('shows pending in the body without a request trigger', async () => {
    search = { managedSystem: A };
    mount('pending_request');
    expect(await screen.findByRole('status')).toHaveTextContent('보낸 권한 요청을 검토하고 있습니다.');
    const status = screen.getByRole('link', { name: '내 권한 요청 보기' });
    expect(status).toHaveAttribute('href', '/permission-requests');
    expect(status).toHaveClass('bg-surface-raised');
    expect(Array.from(status.parentElement?.children ?? [])).toEqual([status]);
    expect(screen.queryByText(/검토 중/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '권한 요청' })).not.toBeInTheDocument();
  });

  it.each(['pending', 'denied', 'blocked_not_requestable'])(
    'keeps %s without a request trigger',
    async (state) => {
      search = { managedSystem: A };
      mount(state);
      expect(await screen.findByRole('heading', { name: '분류' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '권한 요청' })).not.toBeInTheDocument();
    },
  );
});
