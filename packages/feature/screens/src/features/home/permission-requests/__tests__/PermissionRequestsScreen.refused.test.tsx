// A refused requester learns how it ended (#3764 WP-4 «Never dead»). fetch is mocked directly (house style).
// A rejection carries the reviewer's reason; an explicit deny carries none (the operator's record) and says so.

import { configureApiClient } from '../../../../lib/api/client';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionRequestsScreen } from '../PermissionRequestsScreen';

const MS_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MS_OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
const idOf = (n: number) => `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb${String(n).padStart(4, '0')}`;
const REASON = '업무 범위 밖이라 거절합니다';

const ms = (id: string, name: string, archived = false) => ({
  id, workspace_id: 'ws-1', slug: name.toLowerCase(), name, external_key: null, default_owner_actor_id: null,
  default_owner_team_id: null, default_reviewer_actor_id: null, default_reviewer_team_id: null,
  archived_at: archived ? '2026-01-01T00:00:00Z' : null, archived_by_actor_id: null,
  created_at: '2026-05-20T00:00:00Z', updated_at: '2026-05-20T00:00:00Z',
});
const row = (id: string, status: string, over: Record<string, unknown> = {}) => ({
  id, requested_capability: 'voc.read', requested_managed_system_id: MS_A, reason: `${status} 사유 ${id.slice(-4)}`, requested_object_type: null,
  requested_object_id: null, source_object_type: null, source_object_id: null, source_action_id: null, revision: 3,
  requested_expiration: null, updated_at: '2026-10-20T00:00:00.000Z', return_route_intent: null, status,
  created_at: '2026-10-20T00:00:00.000Z', ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let listRows: Array<Record<string, unknown>> = [];
let detailFor: (id: string) => Response = () => new Response('not mocked', { status: 500 });
let detailUrls: string[] = [];
const originalFetch = globalThis.fetch;

const decision = (outcome: 'rejected' | 'denied', reason: string | null) => ({ outcome, reason, created_at: '2026-10-21T00:00:00.000Z' });
const detailBody = (id: string, latest: unknown) => json({
  ...(listRows.find(r => r.id === id) ?? row(id, 'rejected')), requester_actor_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', source_summary: null,
  latest_admin_question: null, latest_admin_decision: latest, editable_scope_candidates: [], allowed_actions: [],
});

beforeEach(() => {
  listRows = [];
  detailUrls = [];
  detailFor = id => detailBody(id, decision('rejected', REASON));
  configureApiClient({ basePath: '/api/features' });
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://x').pathname;
    const method = init?.method ?? 'GET';
    if (path === '/api/features/me/permissions/declared-capabilities') return json({ items: [] });
    if (path === '/api/features/managed-systems') return json({ items: [ms(MS_A, 'Alpha'), ms(MS_OLD, 'Gamma', true)], total: 2 });
    if (path === '/api/features/permission-requests/mine') return json({ requests: listRows });
    const detailId = /^\/api\/features\/permission-requests\/([^/]+)$/.exec(path)?.[1];
    if (detailId !== undefined && method === 'GET') { detailUrls.push(path); return detailFor(detailId); }
    return new Response('not mocked', { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  configureApiClient({ basePath: '' });
});

async function mountHistory() {
  const seam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() } satisfies HostSeam;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><HostSeamProvider value={seam}><PermissionRequestsScreen /></HostSeamProvider></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: '내 권한 요청' }));
  return { user };
}

describe('rejected request', () => {
  it('shows the reviewer reason on the newest rows and asks no detail for other rows', async () => {
    listRows = [row(idOf(1), 'pending'), row(idOf(2), 'approved'), row(idOf(3), 'rejected')];
    await mountHistory();
    expect(await screen.findByText(`거절 사유: ${REASON}`)).toBeInTheDocument();
    expect(detailUrls).toEqual([`/api/features/permission-requests/${idOf(3)}`]);
  });

  it('lets a sixth refusal reveal its reason on demand and offers a retry when the read fails', async () => {
    listRows = Array.from({ length: 6 }, (_, i) => row(idOf(10 + i), 'rejected'));
    const { user } = await mountHistory();
    await waitFor(() => expect(screen.getAllByText(`거절 사유: ${REASON}`)).toHaveLength(5));
    expect(detailUrls).toHaveLength(5);
    let calls = 0;
    detailFor = id => (++calls === 1 ? new Response('boom', { status: 500 }) : detailBody(id, decision('rejected', REASON)));
    await user.click(screen.getByRole('button', { name: /^거절 사유 보기/ }));
    await user.click(await screen.findByRole('button', { name: /^사유 다시 불러오기/ }));
    await waitFor(() => expect(screen.getAllByText(`거절 사유: ${REASON}`)).toHaveLength(6));
  });
});

describe('explicitly denied request', () => {
  it('says it was denied by policy and shows no reason', async () => {
    listRows = [row(idOf(6), 'rejected')];
    detailFor = id => detailBody(id, decision('denied', null));
    await mountHistory();
    expect(await screen.findByText(/관리자가 명시적으로 거부했습니다/)).toBeInTheDocument();
    expect(screen.queryByText(/거절 사유/)).toBeNull();
  });
});

describe('requests that are not refused', () => {
  it('read no refusal detail', async () => {
    listRows = [row(idOf(1), 'pending'), row(idOf(2), 'approved')];
    await mountHistory();
    await screen.findByText(`approved 사유 ${idOf(2).slice(-4)}`);
    expect(detailUrls).toEqual([]);
  });
});
