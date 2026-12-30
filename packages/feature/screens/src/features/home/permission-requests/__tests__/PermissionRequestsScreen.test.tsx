// F1–F5, X1–X6 — the platform 권한 요청 page. fetch is mocked directly (house style), with the bridge's `/api/features` base path.

import { configureApiClient } from '../../../../lib/api/client';
import { GENERIC_ERROR_MESSAGE } from '../../../../lib/api/errorMapper';
import { ME_QUERY_KEY } from '../../../../lib/api/me';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionRequestsScreen } from '../PermissionRequestsScreen';

const MS_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MS_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
const MS_ARCHIVED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
const ID_PENDING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const ID_APPROVED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const ID_CANCELLED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';
const ID_MORE_INFO = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4';

const ms = (id: string, name: string, archived = false) => ({
  id,
  workspace_id: 'ws-1',
  slug: name.toLowerCase(),
  name,
  external_key: null,
  default_owner_actor_id: null,
  default_owner_team_id: null,
  default_reviewer_actor_id: null,
  default_reviewer_team_id: null,
  archived_at: archived ? '2026-01-01T00:00:00Z' : null,
  archived_by_actor_id: null,
  created_at: '2026-05-20T00:00:00Z',
  updated_at: '2026-05-20T00:00:00Z',
});

const row = (id: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  requested_capability: 'voc.read',
  requested_managed_system_id: MS_A,
  reason: `${status} 사유`,
  requested_object_type: null,
  requested_object_id: null,
  source_object_type: null,
  source_object_id: null,
  source_action_id: null,
  revision: 3,
  requested_expiration: null,
  updated_at: '2026-10-20T00:00:00.000Z',
  return_route_intent: null,
  status,
  created_at: '2026-10-20T00:00:00.000Z',
  ...over,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[] = [];
let listRows: unknown[] = [];
let postResponse: () => Response = () =>
  json({ id: ID_PENDING, status: 'pending', created_at: '2026-10-24T00:00:00.000Z' }, 201);
let cancelResponse: () => Response = () =>
  json({
    id: ID_PENDING,
    status: 'cancelled',
    revision: 4,
    updated_at: '2026-10-24T00:00:00.000Z',
  });
let batchResponse: () => Response;
let declaredItems: Array<{ id: string; display_name: string; sensitive: boolean; requestable: boolean }> = [];

function installFetch() {
  calls = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const path = new URL(url, 'http://x').pathname;
    if (path === '/api/features/me/permissions/declared-capabilities') return json({ items: declaredItems });
    if (path === '/api/features/managed-systems')
      return json({
        items: [ms(MS_A, 'Alpha'), ms(MS_B, 'Beta'), ms(MS_ARCHIVED, 'Gamma', true)],
        total: 3,
      });
    if (path === '/api/features/permission-requests/mine') return json({ requests: listRows });
    if (path === '/api/features/permission-requests' && method === 'POST') return postResponse();
    if (path === '/api/features/permission-requests/batch' && method === 'POST') return batchResponse();
    if (path.endsWith('/cancel') && method === 'POST') return cancelResponse();
    const detailId = /^\/api\/features\/permission-requests\/([^/]+)$/.exec(path)?.[1];
    if (detailId !== undefined && method === 'GET')
      return json({
        ...row(detailId, 'needs_more_info'),
        requester_actor_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        source_summary: null,
        latest_admin_question: {
          note: '어떤 설문인지 알려 주세요',
          created_at: '2026-10-21T00:00:00.000Z',
        },
        editable_scope_candidates: [],
        allowed_actions: ['withdraw'],
      });
    return new Response('not mocked', { status: 500 });
  }) as typeof fetch;
}

function mount(role?: 'user' | 'developer') {
  const seam = {
    canLink: () => false,
    Link: () => null,
    notifyError: vi.fn(),
    notifySuccess: vi.fn(),
  } satisfies HostSeam;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (role) {
    client.setQueryData(ME_QUERY_KEY, {
      actor: { id: 'actor-1', external_id: 'actor-1', email: '', display_name: 'Requester', role_level: role },
      workspace_id: 'ws-1',
    });
  }
  render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <PermissionRequestsScreen />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return { seam, user: userEvent.setup() };
}

async function choose(user: ReturnType<typeof userEvent.setup>, name: string, option: string) {
  if (name === '기능') { await user.click(await screen.findByRole('checkbox', { name: option })); return; }
  screen.getByRole('combobox', { name }).focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: option }));
}

const posts = () =>
  calls.filter((c) => c.method === 'POST' && c.url === '/api/features/permission-requests');
const mineCalls = () =>
  calls.filter((c) => c.url.startsWith('/api/features/permission-requests/mine'));
const submitButton = () => screen.getByRole('button', { name: '요청 보내기' });
const reasonBox = () => screen.getByRole('textbox', { name: /사유/ });

async function mountHistory() {
  const view = mount();
  await view.user.click(screen.getByRole('tab', { name: '내 권한 요청' }));
  return view;
}

const originalFetch = globalThis.fetch;
beforeEach(() => {
  declaredItems = [];
  batchResponse = () => json({ batch_id: MS_A, items: [
    { id: ID_PENDING, status: 'pending', created_at: '2026-10-24T00:00:00.000Z' },
    { id: ID_APPROVED, status: 'pending', created_at: '2026-10-24T00:00:00.000Z' },
  ] }, 201);
  configureApiClient({ basePath: '/api/features' });
  listRows = [];
  postResponse = () =>
    json({ id: ID_PENDING, status: 'pending', created_at: '2026-10-24T00:00:00.000Z' }, 201);
  cancelResponse = () =>
    json({
      id: ID_PENDING,
      status: 'cancelled',
      revision: 4,
      updated_at: '2026-10-24T00:00:00.000Z',
    });
  installFetch();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  configureApiClient({ basePath: '' });
});

describe('새 권한 요청', () => {
  it.each(['user', 'developer'] as const)('shows the Finding role requirement for a %s session only', async (role) => {
    const { user } = mount(role);
    const note = /Developer 이상 역할 필요 — 이 권한만으로는 Finding 목록·상세가 열리지 않습니다$/;
    const read = await screen.findByRole('checkbox', { name: /^Finding 조회/ });
    const manage = screen.getByRole('checkbox', { name: /^Finding 관리/ });
    expect(read).toBeEnabled();
    expect(manage).toBeEnabled();
    for (const checkbox of [read, manage]) {
      if (role === 'user') {
        expect(checkbox).toHaveAccessibleDescription(note);
      } else {
        expect(checkbox).not.toHaveAccessibleDescription(note);
      }
    }
    expect(submitButton()).not.toHaveAccessibleDescription(note);

    await user.click(read);
    expect(read).toBeChecked();
    if (role === 'user') {
      expect(submitButton()).toHaveAccessibleDescription(note);
    } else {
      expect(submitButton()).not.toHaveAccessibleDescription(note);
    }
  });

  it('blocks 51 requests visibly, including declared capabilities, then permits 50', async () => {
    declaredItems = Array.from({ length: 51 }, (_, index) => ({ id: `ext.example.cap${index}`, display_name: `Declared ${index}`, sensitive: false, requestable: true }));
    const { user } = mount();
    await user.click(await screen.findByRole('checkbox', { name: '추가 권한 모두 선택' }));
    await user.type(reasonBox(), 'Many requests');
    expect(screen.getByRole('alert')).toHaveTextContent('한 번에 50개까지');
    expect(submitButton()).not.toBeDisabled();
    expect(submitButton()).toHaveAttribute('aria-disabled', 'true');
    expect(submitButton()).toHaveAccessibleDescription(/한 번에 50개까지/);
    await user.click(submitButton());
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(0);
    expect(screen.queryByRole('combobox', { name: '시스템' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Declared 0 / }));
    expect(submitButton()).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('requires a shared system when a required capability joins an optional and a declared capability', async () => {
    declaredItems = [{ id: 'ext.example.read', display_name: 'External read', sensitive: false, requestable: true }];
    const { user } = mount();
    await choose(user, '기능', '설문 데이터 내보내기');
    await user.click(await screen.findByRole('checkbox', { name: /External read/ }));
    await choose(user, '기능', 'VOC 조회');
    await user.type(reasonBox(), 'Mixed scope');
    await user.click(submitButton());
    expect(screen.getByRole('alert')).toHaveTextContent('시스템을 선택하세요.');
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
    await choose(user, '시스템', 'Beta');
    await user.click(submitButton());
    await waitFor(() => expect(calls.find(c => c.url === '/api/features/permission-requests/batch')).toBeDefined());
    expect(calls.find(c => c.url === '/api/features/permission-requests/batch')?.body).toEqual({ items: [
      { requested_capability: 'survey.export', requested_managed_system_id: MS_B },
      { requested_capability: 'ext.example.read' },
      { requested_capability: 'voc.read', requested_managed_system_id: MS_B },
    ], reason: 'Mixed scope' });
  });
  it('sends multiple capabilities with one shared system only to capabilities that take it', async () => {
    const { user, seam } = mount();
    await user.click(await screen.findByRole('checkbox', { name: 'VOC 조회' }));
    await user.click(screen.getByRole('checkbox', { name: '전체 읽기' }));
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), '두 권한이 필요합니다');
    await user.click(submitButton());
    await waitFor(() => expect(calls.find(c => c.url === '/api/features/permission-requests/batch')).toBeDefined());
    expect(calls.find(c => c.url === '/api/features/permission-requests/batch')?.body).toEqual({
      items: [{ requested_capability: 'voc.read', requested_managed_system_id: MS_A }, { requested_capability: 'workspace.read' }],
      reason: '두 권한이 필요합니다',
    });
    await waitFor(() => expect(seam.notifySuccess).toHaveBeenCalledWith('권한 요청을 보냈습니다'));
    expect(reasonBox()).toHaveValue('');
  });
  it('marks the rejected request row and preserves both selected capabilities and the reason', async () => {
    batchResponse = () => json({ code: 'conflict.permission_request_duplicate', message: 'duplicate', detail: { item_index: 1 } }, 409);
    const { user } = mount();
    await choose(user, '기능', '전체 읽기');
    await choose(user, '기능', 'VOC 조회');
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), 'Keep draft');
    await user.click(submitButton());
    expect(await screen.findByText('거절됨')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/^VOC 조회:/);
    expect(screen.getByRole('checkbox', { name: /VOC 조회/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '전체 읽기' })).toBeChecked();
    expect(reasonBox()).toHaveValue('Keep draft');
    await user.click(screen.getByRole('checkbox', { name: /VOC 조회/ }));
    await user.click(submitButton());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({ requested_capability: 'workspace.read', reason: 'Keep draft' });
  });

  it('F1 posts the capability, 시스템 and reason with an Idempotency-Key, then resets and refetches', async () => {
    const { seam, user } = mount();
    await waitFor(() => expect(mineCalls()).toHaveLength(1));
    expect(mineCalls()[0]?.url).toBe('/api/features/permission-requests/mine?status=all');
    expect(submitButton()).toBeEnabled();

    await choose(user, '기능', 'VOC 조회');
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), '  장애 분석에 필요합니다  ');
    await user.click(submitButton());

    await waitFor(() => expect(seam.notifySuccess).toHaveBeenCalledWith('권한 요청을 보냈습니다'));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]?.body).toEqual({
      requested_capability: 'voc.read',
      requested_managed_system_id: MS_A,
      reason: '장애 분석에 필요합니다',
    });
    expect(posts()[0]?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(reasonBox()).toHaveValue('');
    expect(screen.queryByRole('combobox', { name: '시스템' })).not.toBeInTheDocument();
    await waitFor(() => expect(mineCalls()).toHaveLength(2));
  });

  it('F2 offers workspace.admin nowhere and only active 시스템', async () => {
    const { user } = mount();
    screen.getByRole('checkbox', { name: 'VOC 조회' }).focus();
    expect(await screen.findByRole('checkbox', { name: 'VOC 조회' })).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: '관리자 권한' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'VOC 조회' }));
    expect(calls.find((call) => call.url.includes('/managed-systems'))?.url).toContain('limit=500');

    screen.getByRole('combobox', { name: '시스템' }).focus();
    await user.keyboard('{Enter}');
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual(['Alpha', 'Beta']);
  });

  it('offers no capability the server refuses on an ordinary request (#3837 review C1)', async () => {
    mount();
    expect(await screen.findByRole('checkbox', { name: 'VOC 조회' })).toBeInTheDocument();
    for (const name of ['관리자 권한', '저장된 뷰 공식 승인']) {
      expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    }
  });

  it.each([
    { role: 'user', absent: ['개선 아이템 관리', '지식 접근 규칙 관리'], present: 'VOC 조회' },
    { role: 'developer', absent: ['지식 접근 규칙 관리'], present: '개선 아이템 관리' },
  ] as const)('offers a $role session no capability its Role Level can never hold (#3837 review)', async ({ role, absent, present }) => {
    mount(role);
    expect(await screen.findByRole('checkbox', { name: present })).toBeInTheDocument();
    for (const name of absent) {
      expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    }
  });

  it.each([
    {
      label: 'workspace.read has no 시스템 field',
      capability: '전체 읽기',
      system: null,
      expectedBody: { requested_capability: 'workspace.read', reason: '사유' },
    },
    {
      label: 'knowledge.catalog.manage has no 시스템 field',
      capability: '카탈로그 관리',
      system: null,
      expectedBody: { requested_capability: 'knowledge.catalog.manage', reason: '사유' },
    },
    // #3837: the person-registered item rights are workspace-wide on the server; a 시스템 made the request fail.
    ...([
      ['lifecycle.issue.contribute', '사람 등록 항목 작성·댓글'],
      ['lifecycle.issue.link', '사람 등록 항목 근거 연결'],
      ['lifecycle.issue.triage', '사람 등록 항목 처리'],
    ] as const).map(([capability, label]) => ({
      label: `${capability} has no 시스템 field`,
      capability: label,
      system: null,
      expectedBody: { requested_capability: capability, reason: '사유' },
    })),
    {
      label: 'survey.export workspace-wide omits the 시스템',
      capability: '설문 데이터 내보내기',
      system: '전체',
      expectedBody: { requested_capability: 'survey.export', reason: '사유' },
    },
    {
      label: 'survey.export may name one 시스템',
      capability: '설문 데이터 내보내기',
      system: 'Beta',
      expectedBody: {
        requested_capability: 'survey.export',
        requested_managed_system_id: MS_B,
        reason: '사유',
      },
    },
  ])('F2 $label', async ({ capability, system, expectedBody }) => {
    const { user } = mount();
    await choose(user, '기능', capability);
    if (system === null) {
      expect(screen.queryByRole('combobox', { name: '시스템' })).not.toBeInTheDocument();
    } else {
      if (system !== '전체') await choose(user, '시스템', system);
      expect(screen.getByRole('combobox', { name: '시스템' })).toBeInTheDocument();
    }
    await user.type(reasonBox(), '사유');
    await user.click(submitButton());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual(expectedBody);
  });

  it('F2 blocks a capability that needs a 시스템 until one is chosen', async () => {
    const { user } = mount();
    await choose(user, '기능', 'VOC 분류');
    await user.type(reasonBox(), '사유');
    await user.click(submitButton());
    expect(posts()).toHaveLength(0);
    await choose(user, '시스템', 'Alpha');
    await user.click(submitButton());
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it.each([
    { session: 'still current', current: true },
    { session: 'over', current: false },
  ])('F3 a 401 while the session is $session shows its message only when the user stays (#4342)', async ({ current }) => {
    configureApiClient({ basePath: '/api/features', isSessionCurrent: () => current });
    postResponse = () => json({ code: 'auth.session_invalid', message: 'x' }, 401);
    const { user } = mount();
    await choose(user, '기능', 'VOC 조회');
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), '사유');
    await user.click(submitButton());
    await waitFor(() => expect(posts()).toHaveLength(1));
    await waitFor(() => expect(submitButton()).toBeEnabled());
    expect(screen.queryAllByRole('alert').map(alert => alert.textContent)).toEqual(current ? [GENERIC_ERROR_MESSAGE] : []);
    expect(reasonBox()).toHaveValue('사유');
  });

  it.each([
    {
      code: 'conflict.capability_already_granted',
      status: 409,
      toast: '이미 권한이 부여되어 있습니다.',
      field: null,
    },
    {
      code: 'conflict.permission_request_duplicate',
      status: 409,
      toast: '동일한 권한 요청이 이미 진행 중입니다.',
      field: null,
    },
    {
      code: 'validation.sensitive_reason_required',
      status: 422,
      toast: null,
      field: '민감한 작업입니다. 사유를 입력해 주세요.',
    },
  ])('F3 $code shows its mapped message and no success', async ({ code, status, toast, field }) => {
    postResponse = () => json({ code, message: 'x' }, status);
    const { seam, user } = mount();
    await choose(user, '기능', 'VOC 조회');
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), '사유');
    await user.click(submitButton());

    await waitFor(() => expect(posts()).toHaveLength(1));
    if (toast !== null) {
      expect(await screen.findByText(toast, { selector: '[role=alert]' })).toBeVisible();
      expect(screen.getAllByText(toast, { selector: '[role=alert]' })).toHaveLength(1);
      expect(seam.notifyError).not.toHaveBeenCalled();
    } else {
      expect(await screen.findByText(field as string)).toBeInTheDocument();
      expect(seam.notifyError).not.toHaveBeenCalled();
    }
    expect(seam.notifySuccess).not.toHaveBeenCalled();
    expect(reasonBox()).toHaveValue('사유');
  });
});

describe('내 권한 요청', () => {
  it('opens on the request tab and uses the selected tab to label the visible panel', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    const { user } = mount();
    const tabs = within(screen.getByRole('tablist', { name: '권한 요청' }));
    const request = tabs.getByRole('tab', { name: '새 권한 요청', selected: true });
    expect(screen.getByRole('tabpanel', { name: '새 권한 요청' }).id).toBe(request.getAttribute('aria-controls'));
    expect(screen.queryByRole('heading', { name: '새 권한 요청' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^요청 철회/ })).not.toBeInTheDocument();

    request.focus();
    await user.keyboard('{ArrowRight}');
    const history = tabs.getByRole('tab', { name: /^내 권한 요청/, selected: true });
    expect(history).toHaveFocus();
    const panel = screen.getByRole('tabpanel', { name: /^내 권한 요청/ });
    expect(panel.id).toBe(history.getAttribute('aria-controls'));
    expect(await within(panel).findByRole('button', { name: /^요청 철회/ })).toBeVisible();
    expect(screen.queryByRole('heading', { name: '내 권한 요청' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '요청 보내기' })).not.toBeInTheDocument();
  });

  it('preserves the selected capability, system, and unsent reason across a tab switch', async () => {
    const { user } = mount();
    await choose(user, '기능', 'VOC 조회');
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), 'Unsaved request');
    await user.click(screen.getByRole('tab', { name: '내 권한 요청' }));
    await user.click(screen.getByRole('tab', { name: '새 권한 요청' }));
    expect(reasonBox()).toHaveValue('Unsaved request');
    expect(screen.getByRole('checkbox', { name: 'VOC 조회' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: '시스템' })).toHaveTextContent('Alpha');
    expect(posts()).toHaveLength(0);
  });

  it('F4 labels each row and offers 요청 철회 on open rows only', async () => {
    listRows = [
      row(ID_PENDING, 'pending'),
      row(ID_APPROVED, 'approved', {
        requested_capability: 'finding.read',
        requested_managed_system_id: null,
      }),
      row(ID_CANCELLED, 'cancelled', { requested_managed_system_id: MS_ARCHIVED }),
      row(ID_MORE_INFO, 'needs_more_info', {
        requested_managed_system_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      }),
    ];
    await mountHistory();
    await screen.findByRole('table');
    const items = screen.getAllByRole('row').slice(1);
    expect(items).toHaveLength(4);
    const [moreInfo, pending, approved, cancelled] = items as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(within(pending).getByText('검토 중')).toBeInTheDocument();
    expect(within(pending).getByText(/Alpha/)).toBeInTheDocument();
    expect(within(approved).getByText('승인됨')).toBeInTheDocument();
    expect(within(approved).getByRole('cell', { name: '전체' })).toBeInTheDocument();
    expect(within(cancelled).getByText('철회')).toBeInTheDocument();
    expect(within(cancelled).getByText(/Gamma/)).toBeInTheDocument();
    expect(within(moreInfo).getByText(/알 수 없는 시스템/)).toBeInTheDocument();
    expect(
      within(moreInfo).getByText('철회한 뒤 답을 사유에 적어 다시 요청할 수 있습니다.'),
    ).toBeInTheDocument();
    expect(within(pending).getByRole('button', { name: /^요청 철회/ })).toBeInTheDocument();
    expect(within(moreInfo).getByRole('button', { name: /^요청 철회/ })).toBeInTheDocument();
    expect(within(approved).queryByRole('button', { name: /^요청 철회/ })).not.toBeInTheDocument();
    expect(within(cancelled).queryByRole('button', { name: /^요청 철회/ })).not.toBeInTheDocument();
  });

  it('F4 withdraws after an inline confirm with the row revision, then refetches', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    const { seam, user } = await mountHistory();
    await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
    expect(screen.getByText('요청을 철회할까요?')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.endsWith('/cancel'))).toHaveLength(0);
    const before = mineCalls().length;

    await user.click(screen.getByRole('button', { name: '철회' }));
    await waitFor(() => expect(seam.notifySuccess).toHaveBeenCalledWith('요청이 철회되었습니다.'));
    const cancels = calls.filter((c) => c.url.endsWith('/cancel'));
    expect(cancels).toHaveLength(1);
    expect(cancels[0]?.url).toBe(`/api/features/permission-requests/${ID_PENDING}/cancel`);
    expect(cancels[0]?.body).toEqual({ expected_revision: 3 });
    await waitFor(() => expect(mineCalls().length).toBeGreaterThan(before));
  });

  it('F4 keeps the row when the confirm is dismissed', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    const { user } = await mountHistory();
    await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.getByRole('button', { name: /^요청 철회/ })).toBeInTheDocument();
    expect(calls.filter((c) => c.url.endsWith('/cancel'))).toHaveLength(0);
  });

  it('F4 a stale revision tells the user and refetches', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    cancelResponse = () => json({ code: 'conflict.stale_write', message: 'x' }, 409);
    const { seam, user } = await mountHistory();
    await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
    const before = mineCalls().length;
    await user.click(screen.getByRole('button', { name: '철회' }));
    await waitFor(() =>
      expect(seam.notifyError).toHaveBeenCalledWith('요청이 바뀌었습니다. 목록을 새로 고쳤습니다.'),
    );
    expect(seam.notifySuccess).not.toHaveBeenCalled();
    await waitFor(() => expect(mineCalls().length).toBeGreaterThan(before));
  });

  it.each([
    { session: 'still current', current: true },
    { session: 'over', current: false },
  ])('F4 a withdraw 401 while the session is $session tells the user only when they stay (#4342)', async ({ current }) => {
    configureApiClient({ basePath: '/api/features', isSessionCurrent: () => current });
    listRows = [row(ID_PENDING, 'pending')];
    cancelResponse = () => json({ code: 'auth.session_invalid', message: 'x' }, 401);
    const { seam, user } = await mountHistory();
    await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
    await user.click(screen.getByRole('button', { name: '철회' }));
    await waitFor(() => expect(screen.queryByText('요청을 철회할까요?')).not.toBeInTheDocument());
    expect(vi.mocked(seam.notifyError).mock.calls).toEqual(current ? [[GENERIC_ERROR_MESSAGE]] : []);
  });

  it('F4 shows the empty state', async () => {
    await mountHistory();
    expect(await screen.findByText('보낸 권한 요청이 없습니다.')).toBeInTheDocument();
  });

  it('F4 shows a retryable error state', async () => {
    const base = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/mine')
        ? json({ code: 'internal.unexpected', message: 'x' }, 500)
        : base(input, init),
    ) as typeof fetch;
    await mountHistory();
    expect(await screen.findByText('요청을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 확인' })).toBeInTheDocument();
  });
});

it('tells the user that business-system access is the platform admin’s', () => {
  mount();
  expect(
    screen.getByText(
      '업무 시스템 접근 권한은 플랫폼 관리자가 줍니다. 여기서는 VOC·Task 등의 기능 권한과 Site·공정 범위를 요청할 수 있습니다.',
    ),
  ).toBeInTheDocument();
});

const focused = () => document.activeElement;
const withdrawButton = () => screen.getByRole('button', { name: /^요청 철회/ });

describe('포커스·필수 입력·관리자 질문 (UX 검토)', () => {
  it.each([
    {
      how: '취소',
      act: (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: '취소' })),
    },
    { how: 'Esc', act: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}') },
  ])(
    'X1 opening the confirm focuses 취소; $how closes it and focuses 요청 철회',
    async ({ act }) => {
      listRows = [row(ID_PENDING, 'pending')];
      const { user } = await mountHistory();
      await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
      expect(focused()).toBe(screen.getByRole('button', { name: '취소' }));
      await act(user);
      expect(screen.queryByText('요청을 철회할까요?')).not.toBeInTheDocument();
      expect(focused()).toBe(withdrawButton());
    },
  );

  it('X2 a successful withdraw focuses the row', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    const { seam, user } = await mountHistory();
    const item = (await screen.findByText('pending 사유')).closest('tr');
    await user.click(withdrawButton());
    listRows = [row(ID_PENDING, 'cancelled')];
    await user.click(screen.getByRole('button', { name: '철회' }));
    await waitFor(() => expect(seam.notifySuccess).toHaveBeenCalled());
    await waitFor(() => expect(focused()).toBe(item));
  });

  it('X2 a successful withdraw focuses the named history panel when the refetched list lacks the row', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    const { user } = await mountHistory();
    await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
    listRows = [];
    await user.click(screen.getByRole('button', { name: '철회' }));
    const panel = await screen.findByRole('tabpanel', { name: '내 권한 요청' });
    await waitFor(() => expect(focused()).toBe(panel));
  });

  it('holds the withdrawal confirmation until the reread can place focus', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    let finishRead!: (response: Response) => void;
    const fetchRequests = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(input).includes('/permission-requests/mine') && calls.some(call => call.url.endsWith('/cancel'))) {
        return new Promise(resolve => { finishRead = resolve; });
      }
      return fetchRequests(input, init);
    };
    const { user } = await mountHistory();
    await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
    await user.click(screen.getByRole('button', { name: '철회' }));
    await waitFor(() => expect(finishRead).toBeDefined());
    try {
      expect(screen.getByRole('button', { name: '철회' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: /^요청 철회/ })).not.toBeInTheDocument();
    } finally {
      await act(async () => finishRead(json({ requests: [] })));
    }
    const panel = screen.getByRole('tabpanel', { name: '내 권한 요청' });
    await waitFor(() => expect(panel).toHaveFocus());
  });

  it('X2 a 409 focuses 요청 철회 again', async () => {
    listRows = [row(ID_PENDING, 'pending')];
    cancelResponse = () => json({ code: 'conflict.stale_write', message: 'x' }, 409);
    const { seam, user } = await mountHistory();
    await user.click(await screen.findByRole('button', { name: /^요청 철회/ }));
    await user.click(screen.getByRole('button', { name: '철회' }));
    await waitFor(() => expect(seam.notifyError).toHaveBeenCalled());
    await waitFor(() => expect(focused()).toBe(withdrawButton()));
  });

  it.each(['click', 'shortcut'])('X3 a successful submit by %s focuses the 기능 trigger', async method => {
    const { seam, user } = mount();
    expect(screen.getByRole('combobox', { name: '요청 대상' })).toHaveFocus();
    await choose(user, '기능', 'VOC 조회');
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), '사유');
    if (method === 'shortcut') await user.keyboard('{Control>}{Enter}{/Control}');
    else await user.click(submitButton());
    expect(posts()).toHaveLength(1);
    await waitFor(() => expect(seam.notifySuccess).toHaveBeenCalled());
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText('기능')));
  });

  it.each([
    {
      label: 'no capability',
      fill: async () => {},
      alert: '기능을 선택하세요.',
      control: () => screen.getByLabelText('기능'),
    },
    {
      label: '시스템 required and empty',
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await choose(user, '기능', 'VOC 분류');
        await user.type(reasonBox(), '사유');
      },
      alert: '시스템을 선택하세요.',
      control: () => screen.getByRole('combobox', { name: '시스템' }),
    },
    {
      label: 'empty reason',
      fill: async (user: ReturnType<typeof userEvent.setup>) => {
        await choose(user, '기능', 'VOC 분류');
        await choose(user, '시스템', 'Alpha');
      },
      alert: '사유는 필수입니다.',
      control: () => reasonBox(),
    },
  ])(
    'X4 submit with $label shows the alert, marks the control, focuses it and posts nothing',
    async ({ fill, alert, control }) => {
      const { user } = mount();
      await fill(user);
      await user.click(submitButton());
      expect(await screen.findByText(alert, { selector: '[role=alert]' })).toHaveAttribute('role', 'alert');
      expect(control()).toHaveAttribute('aria-invalid', 'true');
      expect(control()).toHaveAccessibleDescription(alert);
      expect(focused()).toBe(control());
      expect(posts()).toHaveLength(0);
    },
  );

  it('X4 marks 시스템 required and clears an error when its field changes', async () => {
    const { user } = mount();
    await choose(user, '기능', 'VOC 분류');
    expect(screen.getByText('시스템 · 필수')).toBeInTheDocument();
    await user.click(submitButton());
    expect(await screen.findByText('시스템을 선택하세요.', { selector: '[role=alert]' })).toBeInTheDocument();
    await choose(user, '시스템', 'Alpha');
    expect(screen.queryByText('시스템을 선택하세요.')).not.toBeInTheDocument();
  });

  it('X5 a needs_more_info row shows the admin question; a pending row requests no detail', async () => {
    listRows = [row(ID_PENDING, 'pending'), row(ID_MORE_INFO, 'needs_more_info')];
    await mountHistory();
    expect(await screen.findByText('관리자 질문: 어떤 설문인지 알려 주세요')).toBeInTheDocument();
    const detailUrls = calls
      .filter((c) => /\/permission-requests\/[^/?]+$/.test(c.url) && c.method === 'GET')
      .map((c) => c.url);
    expect(detailUrls).toEqual([`/api/features/permission-requests/${ID_MORE_INFO}`]);
  });

  it('X6 two open rows have distinct 요청 철회 names', async () => {
    listRows = [
      row(ID_PENDING, 'pending'),
      row(ID_MORE_INFO, 'needs_more_info', {
        requested_capability: 'finding.read',
        requested_managed_system_id: null,
      }),
    ];
    await mountHistory();
    const buttons = await screen.findAllByRole('button', { name: /^요청 철회/ });
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^요청 철회: .+ · 전체$/),
      '요청 철회: VOC 조회 · Alpha',
    ]);
  });
});

describe('기능 요청 요약', () => {
  it('keeps a large chip selection in a bounded scroll region with submit outside it', async () => {
    declaredItems = Array.from({ length: 12 }, (_, index) => ({
      id: `ext.example.cap${index}`, display_name: `Declared ${index}`, sensitive: false, requestable: true,
    }));
    mount();
    fireEvent.click(await screen.findByRole('checkbox', { name: '추가 권한 모두 선택' }));

    const chips = screen.getByRole('group', { name: '선택 12개' });
    expect(chips).toHaveClass('max-h-60', 'overflow-y-auto');
    expect(within(chips).getAllByRole('button', { name: /선택 해제$/ })).toHaveLength(12);
    expect(chips).not.toContainElement(submitButton());
  });

  it.each([
    { choices: ['VOC 조회', 'VOC 분류', 'VOC 등록'], removed: 'VOC 분류', next: 'VOC 등록', key: '{Enter}' },
    { choices: ['VOC 조회', 'VOC 분류'], removed: 'VOC 분류', next: 'VOC 조회', key: ' ' },
    { choices: ['VOC 조회'], removed: 'VOC 조회', next: null, key: '{Enter}' },
  ])('hands off summary focus when keyboard removal of $removed leaves $choices', async ({ choices, removed, next, key }) => {
    const { user } = mount();
    for (const name of choices) fireEvent.click(screen.getByRole('checkbox', { name }));
    const chip = (name: string) => screen.getByRole('button', { name: `${name} 선택 해제` });
    const removedChip = chip(removed);
    removedChip.focus();

    await user.keyboard(key);

    expect(removedChip).not.toBeInTheDocument();
    expect(next === null ? reasonBox() : chip(next)).toHaveFocus();
  });

  it('wraps a long declared capability name and ID inside the comfortable row', async () => {
    const id = `ext.example.${'x'.repeat(52)}`;
    const name = '권'.repeat(80);
    declaredItems = [{ id, display_name: name, sensitive: false, requestable: true }];
    mount();

    const choice = await screen.findByRole('checkbox', { name: `${name} (${id})` });
    const label = document.getElementById(choice.getAttribute('aria-labelledby') ?? '');
    expect(label).toHaveClass('min-w-0', 'wrap-anywhere');
    expect(choice).not.toHaveAttribute('aria-describedby');
  });

  it('keeps the capability label and error in the short focus target above the list', async () => {
    const { user } = mount();
    await user.click(submitButton());

    const target = screen.getByLabelText('기능');
    const list = screen.getByRole('group', { name: '요청할 기능 선택 목록' });
    expect(target).not.toContainElement(list);
    expect(within(target).getByText('기능', { exact: true })).toBeVisible();
    expect(target).toContainElement(screen.getByText('기능을 선택하세요.', { selector: '[role=alert]' }));
    expect(target.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(target).toHaveClass('scroll-mt-[var(--page-sticky-offset,0px)]');
  });

  it('lists chosen capabilities in the summary and removes a choice with the keyboard', async () => {
    const { user } = mount();
    const choice = await screen.findByRole('checkbox', { name: 'VOC 조회' });
    await user.click(choice);
    const summary = screen.getByRole('tabpanel', { name: '새 권한 요청' })
      .querySelector<HTMLElement>('[data-form-layout-summary]');
    if (!summary) throw new Error('Missing capability summary');
    const remove = within(summary).getByRole('button', { name: 'VOC 조회 선택 해제' });
    remove.focus();
    expect(remove).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(choice).not.toBeChecked();
    expect(within(summary).queryByRole('button', { name: 'VOC 조회 선택 해제' })).not.toBeInTheDocument();
  });

  it('submits the same capability payload from the summary column', async () => {
    const { user } = mount();
    await choose(user, '기능', 'VOC 조회');
    await choose(user, '시스템', 'Alpha');
    await user.type(reasonBox(), '  VOC 조회가 필요합니다  ');
    const summary = screen.getByRole('tabpanel', { name: '새 권한 요청' })
      .querySelector<HTMLElement>('[data-form-layout-summary]');
    if (!summary) throw new Error('Missing capability summary');
    await user.click(within(summary).getByRole('button', { name: '요청 보내기' }));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({
      requested_capability: 'voc.read',
      requested_managed_system_id: MS_A,
      reason: 'VOC 조회가 필요합니다',
    });
  });

  it('focuses the named capability control when the summary is submitted empty', async () => {
    const { user } = mount();
    const capability = screen.getByLabelText('기능');
    await user.click(submitButton());

    expect(capability).toHaveFocus();
    expect(capability).toHaveAccessibleDescription('기능을 선택하세요.');
    expect(posts()).toHaveLength(0);
  });
});
