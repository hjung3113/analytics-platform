// A refused requester learns how it ended and can ask again from the row (#3764 WP-4 «Never dead»). fetch is mocked directly (house style).
// A rejection carries the reviewer's reason; an explicit deny carries none (the operator's record) and offers no retry.

import { configureApiClient } from '../../../../lib/api/client';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { scopeCandidatesBody, scopeMineRowBody } from '../../../../test/fixtures/permission-scope';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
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
    if (path === '/api/features/permission-requests/scope-candidates') return json(scopeCandidatesBody());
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

function mount(props: { initialManagedSystemId?: string; returnTo?: string } = {}) {
  const seam = { canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() } satisfies HostSeam;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><HostSeamProvider value={seam}><PermissionRequestsScreen {...props} /></HostSeamProvider></QueryClientProvider>);
  return { user: userEvent.setup() };
}
const again = () => screen.findByRole('button', { name: /^다시 요청/ });
const againAt = (index: number) => {
  const button = screen.getAllByRole('button', { name: /^다시 요청/ })[index];
  if (!button) throw new Error(`no 다시 요청 button at ${index}`);
  return button;
};

describe('rejected request', () => {
  it('shows the reviewer reason on the newest rows and asks no detail for other rows', async () => {
    listRows = [row(idOf(1), 'pending'), row(idOf(2), 'approved'), row(idOf(3), 'rejected')];
    mount();
    expect(await screen.findByText(`거절 사유: ${REASON}`)).toBeInTheDocument();
    expect(detailUrls).toEqual([`/api/features/permission-requests/${idOf(3)}`]);
    expect(screen.getAllByRole('button', { name: /^다시 요청/ })).toHaveLength(1);
  });

  it('lets a sixth refusal reveal its reason on demand and offers a retry when the read fails', async () => {
    listRows = Array.from({ length: 6 }, (_, i) => row(idOf(10 + i), 'rejected'));
    mount();
    await waitFor(() => expect(screen.getAllByText(`거절 사유: ${REASON}`)).toHaveLength(5));
    expect(detailUrls).toHaveLength(5);
    let calls = 0;
    detailFor = id => (++calls === 1 ? new Response('boom', { status: 500 }) : detailBody(id, decision('rejected', REASON)));
    const { user } = { user: userEvent.setup() };
    await user.click(screen.getByRole('button', { name: /^거절 사유 보기/ }));
    await user.click(await screen.findByRole('button', { name: /^사유 다시 불러오기/ }));
    await waitFor(() => expect(screen.getAllByText(`거절 사유: ${REASON}`)).toHaveLength(6));
  });

  it('«다시 요청» fills the capability and system, keeps what was written, and leaves the focus in the reason', async () => {
    listRows = [row(idOf(3), 'rejected')];
    const { user } = mount();
    await user.click(await again());
    expect(await screen.findByRole('checkbox', { name: 'VOC 조회' })).toBeChecked();
    expect(within(screen.getByTestId('permission-requests')).getByRole('combobox', { name: '시스템' })).toHaveTextContent('Alpha');
    const reason = screen.getByRole('textbox', { name: /사유/ });
    expect(reason).toHaveFocus();
    await user.type(reason, '소속 팀장 확인을 받았습니다');
    await user.click(screen.getByRole('button', { name: /^다시 요청/ }));
    expect(screen.getByRole('textbox', { name: /사유/ })).toHaveValue('소속 팀장 확인을 받았습니다');
    expect(screen.getByRole('textbox', { name: /사유/ })).toHaveFocus();
  });

  it('asks again for the exact scope of the refused row, never the page\'s system or a widened one', async () => {
    listRows = [
      row(idOf(3), 'rejected', { requested_capability: 'survey.export', requested_managed_system_id: null }),
      row(idOf(4), 'rejected', { requested_capability: 'voc.read', requested_managed_system_id: MS_OLD }),
    ];
    const { user } = mount({ initialManagedSystemId: MS_A });
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^다시 요청/ })).toHaveLength(2));
    await user.click(againAt(1));
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: 'VOC 조회', checked: true })).toHaveLength(1));
    expect(within(screen.getByTestId('permission-requests')).getByRole('combobox', { name: '시스템' })).not.toHaveTextContent(/Alpha|전체/);
    await user.type(screen.getByRole('textbox', { name: /사유/ }), '다시 요청합니다');
    await user.click(screen.getByRole('button', { name: '요청 보내기' }));
    expect(await screen.findByText('시스템을 선택하세요.')).toBeInTheDocument();
    await user.click(againAt(0));
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: /설문/, checked: true })).toHaveLength(1));
    expect(within(screen.getByTestId('permission-requests')).getByRole('combobox', { name: '시스템' })).toHaveTextContent('전체');
  });

  it('asks again for a refused Site·공정 target with the same Site and 공정', async () => {
    listRows = [scopeMineRowBody(idOf(5), 'rejected', 'site_room', 'SITE-A', 'RA2')];
    const { user } = mount();
    await user.click(await again());
    expect(screen.getByRole('combobox', { name: '요청 대상' })).toHaveTextContent('Site·공정');
    expect(screen.getByRole('combobox', { name: 'Site' })).toHaveTextContent('SITE-A');
    expect(screen.getByRole('combobox', { name: '공정' })).toHaveTextContent('RA2');
    expect(screen.getByRole('textbox', { name: /사유/ })).toHaveFocus();
  });
});

describe('explicitly denied request', () => {
  it('says it was denied by policy, shows no reason and offers no retry', async () => {
    listRows = [row(idOf(6), 'rejected')];
    detailFor = id => detailBody(id, decision('denied', null));
    mount();
    expect(await screen.findByText(/관리자가 명시적으로 거부했습니다/)).toBeInTheDocument();
    expect(screen.queryByText(/거절 사유/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^다시 요청/ })).toBeNull();
  });
});

describe('requests that are not refused', () => {
  it('offer no «다시 요청»', async () => {
    listRows = [row(idOf(1), 'pending'), row(idOf(2), 'approved')];
    mount();
    await screen.findByText(`approved 사유 ${idOf(2).slice(-4)}`);
    expect(screen.queryByRole('button', { name: /^다시 요청/ })).toBeNull();
  });
});
