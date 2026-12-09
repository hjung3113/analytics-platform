// A refused requester reads the reviewer's reason and can ask again from the row (#3764 WP-4 «Never dead»). fetch is mocked directly (house style).

import { configureApiClient } from '../../../../lib/api/client';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionRequestsScreen } from '../PermissionRequestsScreen';

const MS_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_REJECTED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5';
const ID_PENDING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const ID_APPROVED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const REASON = '업무 범위 밖이라 거절합니다';

const ms = {
  id: MS_A, workspace_id: 'ws-1', slug: 'alpha', name: 'Alpha', external_key: null, default_owner_actor_id: null,
  default_owner_team_id: null, default_reviewer_actor_id: null, default_reviewer_team_id: null, archived_at: null,
  archived_by_actor_id: null, created_at: '2026-05-20T00:00:00Z', updated_at: '2026-05-20T00:00:00Z',
};
const row = (id: string, status: string, over: Record<string, unknown> = {}) => ({
  id, requested_capability: 'voc.read', requested_managed_system_id: MS_A, reason: `${status} 사유`, requested_object_type: null,
  requested_object_id: null, source_object_type: null, source_object_id: null, source_action_id: null, revision: 3,
  requested_expiration: null, updated_at: '2026-10-20T00:00:00.000Z', return_route_intent: null, status,
  created_at: '2026-10-20T00:00:00.000Z', ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let listRows: unknown[] = [];
let detailUrls: string[] = [];
const originalFetch = globalThis.fetch;

beforeEach(() => {
  listRows = [];
  detailUrls = [];
  configureApiClient({ basePath: '/api/features' });
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://x').pathname;
    const method = init?.method ?? 'GET';
    if (path === '/api/features/me/permissions/declared-capabilities') return json({ items: [] });
    if (path === '/api/features/managed-systems') return json({ items: [ms], total: 1 });
    if (path === '/api/features/permission-requests/mine') return json({ requests: listRows });
    const detailId = /^\/api\/features\/permission-requests\/([^/]+)$/.exec(path)?.[1];
    if (detailId !== undefined && method === 'GET') {
      detailUrls.push(path);
      return json({
        ...row(detailId, 'rejected'), requester_actor_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', source_summary: null,
        latest_admin_question: null, latest_admin_decision: { reason: REASON, created_at: '2026-10-21T00:00:00.000Z' },
        editable_scope_candidates: [], allowed_actions: [],
      });
    }
    return new Response('not mocked', { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  configureApiClient({ basePath: '' });
});

function mount() {
  const seam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() } satisfies HostSeam;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><HostSeamProvider value={seam}><PermissionRequestsScreen /></HostSeamProvider></QueryClientProvider>);
  return { user: userEvent.setup() };
}

describe('refused request', () => {
  it('shows the reviewer reason on a rejected row and asks no detail for other rows', async () => {
    listRows = [row(ID_PENDING, 'pending'), row(ID_APPROVED, 'approved'), row(ID_REJECTED, 'rejected')];
    mount();
    expect(await screen.findByText(`거절 사유: ${REASON}`)).toBeInTheDocument();
    expect(detailUrls).toEqual([`/api/features/permission-requests/${ID_REJECTED}`]);
  });

  it('«다시 요청» fills the new request with the refused capability and system and leaves the reason to write', async () => {
    listRows = [row(ID_REJECTED, 'rejected')];
    const { user } = mount();
    await user.click(await screen.findByRole('button', { name: /^다시 요청/ }));
    expect(await screen.findByRole('checkbox', { name: 'VOC 조회' })).toBeChecked();
    expect(within(screen.getByTestId('permission-requests')).getByRole('combobox', { name: '시스템' })).toHaveTextContent('Alpha');
    const reason = screen.getByRole('textbox', { name: /사유/ });
    expect(reason).toHaveValue('');
    expect(reason).toHaveFocus();
  });

  it('shows the reason but offers no «다시 요청» for a refused Site request (the new request form here asks for a capability)', async () => {
    listRows = [row(ID_REJECTED, 'rejected', { requested_scope_kind: 'site', requested_scope_site: 'SITE-A', requested_scope_room: null, requested_managed_system_id: null, requested_capability: 'scope.read' })];
    mount();
    expect(await screen.findByText(`거절 사유: ${REASON}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^다시 요청/ })).toBeNull();
  });

  it('offers no «다시 요청» on rows that are not refused', async () => {
    listRows = [row(ID_PENDING, 'pending'), row(ID_APPROVED, 'approved')];
    mount();
    await screen.findByText('approved 사유');
    expect(screen.queryByRole('button', { name: /^다시 요청/ })).toBeNull();
  });
});
