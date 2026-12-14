import { useState, type ReactNode } from 'react';
import { fieldRows, pairRow } from '../../../../test/field-rows';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createDepartmentRuleSchema, type DepartmentRuleItem } from '@ap/feature-shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { readAdminList } from '../../../../lib/api/admin-read-denial';
import { ApiError } from '../../../../lib/api/types';
import { HostSeamProvider, type HostSeam } from '../../../../lib/host/host-seam';
import { DepartmentRulesScreen } from '../department-rules-screen';
import { WORKSPACE_ADMIN_CHECK_KEY, approveWorkspaceAdmin } from '../../../../test/workspace-admin';
import { testTime } from '../../../../test/test-support/time';

const RULE = '11111111-1111-4111-8111-111111111111';
const GROUP = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const MIXED_GROUP = '88888888-8888-4888-8888-888888888888';
const DECLARED_CAPABILITY = 'ext.sample.read';
const SYSTEM = '44444444-4444-4444-8444-444444444444';
const PATH = '/permissions/department-rules';
const BODY = {
  department: '설비기술팀', permission_group_id: GROUP, scope_kind: 'managed_system',
  managed_system_id: null, scope_site: null, scope_room: null,
};
const ROW: DepartmentRuleItem = {
  ...BODY, scope_kind: 'managed_system', id: RULE, group_name: '설비 조회', includes_managed_system: true,
  managed_system_id: SYSTEM, created_by_actor_id: ACTOR, created_at: '2026-11-27T00:00:00.000Z',
};
const GROUPS = [
  { id: '66666666-6666-4666-8666-666666666666', name: '플랫폼 관리자', kind: 'operator', capabilities: ['workspace.admin'] },
  { id: GROUP, name: '설비 조회', kind: 'operator', capabilities: ['workspace.read'] },
  { id: '99999999-9999-4999-8999-999999999999', name: '배포 민감 그룹', kind: 'operator', capabilities: [DECLARED_CAPABILITY] },
  { id: MIXED_GROUP, name: '공정 분석', kind: 'operator', capabilities: ['workspace.read', 'scope.read'] },
  { id: '55555555-5555-4555-8555-555555555555', name: '설문 관리', kind: 'operator', capabilities: ['survey.manage'] },
  { id: '77777777-7777-4777-8777-777777777777', name: '개인 그룹', kind: 'personal', capabilities: ['workspace.read'] },
].map(group => ({
  ...group, owner: { actor_id: ACTOR, display_name: '운영 담당자' }, description: null, shared_with: [],
  grant_count: 0, can_edit: true, updated_at: ROW.created_at,
}));

const SITES = [{ site: 'S1', label: 'S1', siteGranted: false, rooms: [{ room: 'PHOTO', granted: false }] }];
const DENIED = { code: 'permission.denied', message: 'workspace.admin required' };
/** Switches the fake server mid-test: a later list read answers this status, a create 403. */
const server = { listStatus: 200, denyPost: false, adminAllowed: true };
let client: QueryClient;

function mount(initial: DepartmentRuleItem[] = [], { duplicate = false, sites = SITES, fieldError, holdWrite, creatorRead, groups = GROUPS }: {
  duplicate?: boolean;
  creatorRead?: Promise<void>;
  groups?: typeof GROUPS;
  sites?: typeof SITES;
  fieldError?: { field: string; code: string };
  holdWrite?: Promise<void>;
} = {}) {
  let rows = initial;
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    if (path === '/me/permissions/check') return Response.json({ state: server.adminAllowed ? 'approved' : 'blocked_non_requestable', decision: { allow: server.adminAllowed } });
    if (path === PATH && init?.method === 'POST') {
      if (holdWrite) await holdWrite;
      if (server.denyPost) return Response.json(DENIED, { status: 403 });
      if (fieldError) return Response.json({
        code: 'validation.failed', message: 'The server rewrote this message.',
        detail: { fields: [{ path: [fieldError.field], code: fieldError.code }] },
      }, { status: 422 });
      if (duplicate) return Response.json({
        code: 'validation.failed', message: 'a live department rule already uses this group and scope',
        detail: { fields: [{ path: ['department'], code: 'duplicate' }] },
      }, { status: 422 });
      const submitted = createDepartmentRuleSchema.parse(JSON.parse(String(init.body)));
      const group = GROUPS.find(item => item.id === submitted.permission_group_id);
      const item = {
        ...ROW, ...submitted, group_name: group?.name ?? '',
        managed_system_id: submitted.managed_system_id ?? null,
        scope_site: submitted.scope_site ?? null,
        scope_room: submitted.scope_room ?? null,
      };
      rows = [item];
      return Response.json(item, { status: 201 });
    }
    if (path === `${PATH}/${RULE}` && init?.method === 'DELETE') {
      if (holdWrite) await holdWrite;
      rows = [];
      return new Response(null, { status: 204 });
    }
    if (path === PATH) {
      if (server.listStatus === 403) return Response.json(DENIED, { status: 403 });
      if (server.listStatus === 500) return Response.json({ code: 'internal.error', message: 'boom' }, { status: 500 });
      return Response.json({ items: rows });
    }
    if (path === '/permission-groups') return Response.json({ items: groups });
    if (path === '/me/permissions/declared-capabilities') return Response.json({ items: [
      { id: DECLARED_CAPABILITY, display_name: '배포 민감 조회', sensitive: true, requestable: true },
    ] });
    if (path === '/permission-requests/scope-candidates') return Response.json({ sites });
    if (path === '/actors/resolve') {
      if (creatorRead) await creatorRead;
      return Response.json({ actors: [{ id: ACTOR, display_name: '운영 담당자', email: '' }], teams: [] });
    }
    return Response.json({ code: 'not_found.record' }, { status: 404 });
  });
  vi.stubGlobal('fetch', request);
  function Host({ children }: { children: ReactNode }) {
    const [search, setSearch] = useState<Record<string, string>>({});
    const seam: HostSeam = {
      time: testTime,
      Link: ({ children }) => <span>{children}</span>, canLink: () => false,
      notifyError: vi.fn(), notifySuccess: vi.fn(), useSearch: () => search,
      useNavigate: () => to => setSearch(Object.fromEntries(new URL(to, 'http://localhost').searchParams)),
    };
    return <HostSeamProvider value={seam}>{children}</HostSeamProvider>;
  }
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  approveWorkspaceAdmin(client);
  client.setQueryData(['managed-systems', 'all'], { items: [{ id: SYSTEM, name: '설비 운영', archived_at: null }] });
  render(<QueryClientProvider client={client}><Host>
    <DepartmentRulesScreen renderDetail={parts => <aside aria-label={String(parts.title)}>{parts.body}{parts.footer}</aside>} />
  </Host></QueryClientProvider>);
  return request;
}

async function openCreate() {
  fireEvent.click(screen.getByRole('button', { name: '규칙 생성' }));
  return screen.findByRole('radio', { name: '설비 조회' });
}

async function fillCreate() {
  fireEvent.click(await openCreate());
  fireEvent.change(screen.getByLabelText('부서 이름'), { target: { value: ' 설비기술팀 ' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  server.listStatus = 200;
  server.denyPost = false;
  server.adminAllowed = true;
});

function radioNames() {
  return screen.getAllByRole('radio').map(radio => document.getElementById(radio.getAttribute('aria-labelledby') ?? '')?.textContent);
}

async function pick(label: string, option: string) {
  fireEvent.keyDown(await screen.findByRole('combobox', { name: label }), { key: 'ArrowDown' });
  await userEvent.click(await screen.findByRole('option', { name: option }));
}

it('lists the department, permission group, system scope and creator', async () => {
  mount([ROW]);
  const row = await screen.findByRole('button', { name: /설비기술팀/ });
  expect(row).toBeVisible();
  expect(screen.queryByText(RULE)).not.toBeInTheDocument();
  expect(screen.getByText('설비 조회 · 시스템 설비 운영')).toBeVisible();
  await waitFor(() => expect(row).toHaveTextContent(`운영 담당자 · list:${ROW.created_at}`));
  expect(row.querySelector('time')).toHaveAttribute('datetime', ROW.created_at);
});

it('shows the empty state', async () => {
  mount();
  expect(await screen.findByText('표시할 부서 규칙이 없습니다.')).toBeVisible();
});

it('posts the documented body and refreshes the list', async () => {
  const request = mount();
  await fillCreate();
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByText('설비기술팀')).toBeVisible();
  const post = request.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(String(post?.[0])).toMatch(/\/permissions\/department-rules$/);
  expect(JSON.parse(String(post?.[1]?.body))).toEqual(BODY);
  expect(screen.queryByRole('complementary', { name: '규칙 생성' })).not.toBeInTheDocument();
});

it('posts both scopes for a mixed permission group and renders them in the refreshed row', async () => {
  const request = mount();
  const user = userEvent.setup();
  await openCreate();
  fireEvent.click(screen.getByRole('radio', { name: '공정 분석' }));
  fireEvent.change(screen.getByLabelText('부서 이름'), { target: { value: 'PHOTO공정팀' } });
  await pick('시스템', '설비 운영');
  await pick('Site', 'S1');
  await pick('공정', 'PHOTO');
  await user.click(screen.getByRole('button', { name: '저장' }));

  expect(await screen.findByText('공정 분석 · 시스템 설비 운영 · Site S1 · 공정 PHOTO')).toBeVisible();
  const post = request.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(String(post?.[1]?.body))).toEqual({
    department: 'PHOTO공정팀', permission_group_id: MIXED_GROUP, scope_kind: 'site_room',
    managed_system_id: SYSTEM, scope_site: 'S1', scope_room: 'PHOTO',
  });
});

it('displays a field error for an empty department', async () => {
  const request = mount();
  fireEvent.click(await openCreate());
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(screen.getByLabelText('부서 이름')).toHaveAccessibleDescription('부서 이름을 입력하세요.');
  expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('marks the department and group required before saving and describes the invalid group', async () => {
  const request = mount();
  await openCreate();
  const department = screen.getByRole('textbox', { name: '부서 이름' });
  const group = screen.getByRole('radiogroup', { name: '권한 그룹' });
  expect(department).toHaveAttribute('aria-required', 'true');
  expect(group).toHaveAttribute('aria-required', 'true');
  expect(screen.getAllByText('· 필수')).toHaveLength(2);

  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(group).toHaveAttribute('aria-invalid', 'true');
  expect(group).toHaveAccessibleDescription('권한 그룹을 선택해 주세요.');
  expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('marks Site and 공정 required only for the scope that uses them', async () => {
  mount();
  await openCreate();
  expect(screen.queryByRole('combobox', { name: 'Site' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: '공정 분석' }));
  expect(await screen.findByRole('combobox', { name: 'Site' })).toHaveAttribute('aria-required', 'true');
  expect(screen.getByRole('combobox', { name: '공정' })).toHaveAttribute('aria-required', 'true');
  expect(screen.getAllByText('· 필수')).toHaveLength(4);

  await pick('Site·공정 범위', 'Site 전체');
  expect(screen.getByRole('combobox', { name: 'Site' })).toHaveAttribute('aria-required', 'true');
  expect(screen.queryByRole('combobox', { name: '공정' })).not.toBeInTheDocument();
  expect(screen.getAllByText('· 필수')).toHaveLength(3);
});

it.each([
  ['설문 관리', '민감 권한이 있어 연결할 수 없습니다.'],
  ['배포 민감 그룹', '민감 권한이 있어 연결할 수 없습니다.'],
  ['플랫폼 관리자', '관리자 권한이 있어 연결할 수 없습니다.'],
])('disables %s with its reason and excludes personal groups', async (name, reason) => {
  mount();
  await openCreate();
  const radio = screen.getByRole('radio', { name });
  expect(radio).toBeDisabled();
  expect(radio).toHaveAccessibleDescription(reason);
  fireEvent.click(radio);
  expect(radio).not.toBeChecked();
  expect(screen.queryByRole('radio', { name: '개인 그룹' })).not.toBeInTheDocument();
});

it.each([
  ['department', 'duplicate', '같은 부서, 그룹, 범위의 규칙이 이미 있습니다.'],
  ['permission_group_id', 'forbidden_workspace_admin', '관리자 권한이 있어 연결할 수 없습니다.'],
  ['permission_group_id', 'sensitive_capability', '민감 권한이 있어 연결할 수 없습니다.'],
  ['permission_group_id', 'unknown_capability', '현재 사용할 수 없는 권한이 있어 연결할 수 없습니다.'],
])('uses the %s field code %s when the server message changes', async (field, code, text) => {
  mount([], { fieldError: { field, code } });
  await fillCreate();
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(text);
});

it('shows a duplicate 422 as a form error without closing the drawer', async () => {
  mount([], { duplicate: true });
  await fillCreate();
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('같은 부서, 그룹, 범위의 규칙이 이미 있습니다.');
  expect(screen.getByRole('complementary', { name: '규칙 생성' })).toBeVisible();
});

it('deletes from the selected drawer, refreshes the list and closes', async () => {
  const request = mount([ROW]);
  const row = await screen.findByRole('button', { name: /설비기술팀/ });
  fireEvent.click(row);
  expect(row).toHaveAttribute('data-selected');
  expect(screen.getByRole('complementary', { name: '설비기술팀' })).toBeVisible();
  expect(fieldRows(screen.getByRole('complementary', { name: '설비기술팀' }))).toEqual([
    pairRow('부서 이름'),
    pairRow('권한 그룹'),
    pairRow('범위'),
    pairRow('만든 사람'),
    pairRow('만든 날'),
  ]);
  fireEvent.click(screen.getByRole('button', { name: '규칙 삭제' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${PATH}/${RULE}$`)), expect.objectContaining({ method: 'DELETE' })));
  expect(await screen.findByText('표시할 부서 규칙이 없습니다.')).toBeVisible();
  expect(screen.queryByRole('complementary', { name: '설비기술팀' })).not.toBeInTheDocument();
});

it.each(['POST', 'DELETE'] as const)('keeps the drawer open for a stale %s acknowledgement', async method => {
  let releaseWrite!: () => void;
  const holdWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  const request = mount([ROW], { holdWrite });
  const creating = method === 'POST';
  if (creating) await fillCreate();
  else fireEvent.click(await screen.findByRole('button', { name: /설비기술팀/ }));
  const drawer = creating ? '규칙 생성' : '설비기술팀';
  fireEvent.click(screen.getByRole('button', { name: creating ? '저장' : '규칙 삭제' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(expect.stringContaining(PATH), expect.objectContaining({ method })));

  const adminKey = WORKSPACE_ADMIN_CHECK_KEY;
  const approval = client.getQueryData(adminKey);
  await act(async () => {
    client.setQueryData(adminKey, { state: 'blocked_non_requestable', decision: { allow: false } });
    client.setQueryData(adminKey, approval);
  });
  await waitFor(() => expect(screen.getByRole('complementary', { name: drawer })).toBeVisible());
  await act(async () => releaseWrite());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.getByRole('complementary', { name: drawer })).toBeVisible();
});

it('lists usable groups before restricted ones, under one heading above the search (#2409 capture check)', async () => {
  mount();
  await openCreate();
  // The fixture interleaves restricted and usable groups, so only the partition yields this order.
  expect(radioNames()).toEqual(['설비 조회', '공정 분석', '플랫폼 관리자', '배포 민감 그룹', '설문 관리']);
  expect(screen.queryByText(/^선택:/)).not.toBeInTheDocument();
  const heading = screen.getByRole('heading', { name: '권한 그룹' });
  expect(heading.compareDocumentPosition(screen.getByRole('searchbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('shows only the notice when no Site can be chosen (#2409 capture check)', async () => {
  mount([], { sites: [] });
  await openCreate();
  fireEvent.click(screen.getByRole('radio', { name: '공정 분석' }));
  fireEvent.change(screen.getByLabelText('부서 이름'), { target: { value: 'PHOTO공정팀' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByText('선택할 수 있는 Site가 없습니다')).toBeVisible();
  expect(screen.queryByRole('combobox', { name: 'Site' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: '공정' })).not.toBeInTheDocument();
  expect(screen.queryByText('Site', { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByText('Site를 선택하세요.')).not.toBeInTheDocument();
});

it('shows only the notice when the chosen Site has no 공정', async () => {
  mount([], { sites: [{ site: 'S1', label: 'S1', siteGranted: false, rooms: [] }] });
  await openCreate();
  fireEvent.click(screen.getByRole('radio', { name: '공정 분석' }));
  fireEvent.change(screen.getByLabelText('부서 이름'), { target: { value: 'PHOTO공정팀' } });
  await pick('Site', 'S1');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByText('선택할 수 있는 공정이 없습니다')).toBeVisible();
  expect(screen.queryByRole('combobox', { name: '공정' })).not.toBeInTheDocument();
  expect(screen.queryByText('공정', { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByText('공정을 선택하세요.')).not.toBeInTheDocument();
});

it('labels a Site-only rule with its Site and a mixed workspace-wide rule with both parts', async () => {
  mount([
    { ...ROW, department: 'Site팀', group_name: '공정 조회', scope_kind: 'site', includes_managed_system: false,
      managed_system_id: null, scope_site: 'S1', scope_room: null },
    { ...ROW, id: '12121212-1212-4121-8121-121212121212', group_name: '공정 분석', scope_kind: 'site', includes_managed_system: true,
      managed_system_id: null, scope_site: 'S1', scope_room: null },
  ]);
  expect(await screen.findByText('공정 조회 · Site S1 전체')).toBeVisible();
  expect(screen.getByText('공정 분석 · 시스템 없음 · Site S1 전체')).toBeVisible();
});

function expectRulesHidden() {
  expect(screen.queryByRole('button', { name: /설비기술팀/ })).not.toBeInTheDocument();
  expect(screen.queryByText('설비 조회 · 시스템 설비 운영')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '규칙 삭제' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '규칙 생성' })).not.toBeInTheDocument();
}

async function refreshRules(status: number) {
  server.listStatus = status;
  if (status !== 500) server.adminAllowed = status === 200;
  await act(() => client.refetchQueries({ predicate: q => q.queryKey[0] === 'permission-department-rules' || (status === 200 && q.queryKey[0] === 'permission-check') }));
}

it('keeps a denial in force across a later failed refresh until an authorized read', async () => {
  mount([ROW]);
  fireEvent.click(await screen.findByRole('button', { name: /설비기술팀/ }));
  expect(screen.getByRole('complementary', { name: '설비기술팀' })).toBeVisible();
  await refreshRules(403);
  expect(await screen.findAllByText('부서 규칙을 볼 권한이 없습니다.')).not.toHaveLength(0);
  expectRulesHidden();
  await refreshRules(500);
  expect(await screen.findAllByText('부서 규칙을 볼 권한이 없습니다.')).not.toHaveLength(0);
  expectRulesHidden();
  await refreshRules(200);
  expect(await screen.findByRole('button', { name: /설비기술팀/ })).toBeVisible();
  expect(screen.getByRole('button', { name: '규칙 삭제' })).toBeVisible();
  expect(screen.getByRole('button', { name: '규칙 생성' })).toBeVisible();
});

it('hides the rules when a sibling admin list is denied, until its own authorized read (#3305 Q1)', async () => {
  mount([ROW]);
  fireEvent.click(await screen.findByRole('button', { name: /설비기술팀/ }));
  server.adminAllowed = false;
  const denial = new ApiError(403, { code: 'permission.denied', message: 'workspace.admin required' });
  await act(async () => {
    await readAdminList(client, ['permission-grants', 'admin'], () => Promise.reject(denial)).catch(() => undefined);
  });
  expect(await screen.findAllByText('부서 규칙을 볼 권한이 없습니다.')).not.toHaveLength(0);
  expectRulesHidden();
  await refreshRules(200);
  expect(await screen.findByRole('button', { name: /설비기술팀/ })).toBeVisible();
});

it('closes the add drawer on a denial and leaves it closed after recovery', async () => {
  mount([ROW]);
  await openCreate();
  await refreshRules(403);
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '규칙 생성' })).not.toBeInTheDocument());
  await refreshRules(200);
  expect(await screen.findByRole('button', { name: /설비기술팀/ })).toBeVisible();
  expect(screen.queryByRole('complementary', { name: '규칙 생성' })).not.toBeInTheDocument();
});

it('shows a denied create as form feedback', async () => {
  mount();
  server.denyPost = true;
  await fillCreate();
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('권한이 없습니다.');
  expect(screen.getByRole('complementary', { name: '규칙 생성' })).toBeVisible();
});

it('asks for another system when a refresh archives the chosen one, without posting', async () => {
  const request = mount();
  await openCreate();
  fireEvent.click(screen.getByRole('radio', { name: '설비 조회' }));
  fireEvent.change(screen.getByLabelText('부서 이름'), { target: { value: '설비기술팀' } });
  await pick('시스템', '설비 운영');
  act(() => { client.setQueryData(['managed-systems', 'all'], { items: [{ id: SYSTEM, name: '설비 운영', archived_at: ROW.created_at }] }); });
  await userEvent.click(screen.getByRole('button', { name: '저장' }));
  const system = screen.getByRole('combobox', { name: '시스템' });
  expect(system).toHaveAttribute('aria-invalid', 'true');
  expect(system).toHaveAccessibleDescription('선택한 시스템을 지금은 쓸 수 없습니다. 다른 시스템을 고르세요.');
  expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  await pick('시스템', '없음');
  expect(screen.getByRole('combobox', { name: '시스템' })).toHaveAttribute('aria-invalid', 'false');
  await userEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
});

it('retries only the department rules list after an ordinary list error', async () => {
  server.listStatus = 500;
  const request = mount([ROW]);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  request.mockClear();
  server.listStatus = 200;
  fireEvent.click(retry);
  await screen.findByRole('button', { name: /설비기술팀/ });
  const paths = request.mock.calls.map(([input]) => new URL(String(input), 'http://localhost').pathname);
  expect(paths.filter(path => path.endsWith(PATH))).toHaveLength(1);
  expect(paths.some(path => path.endsWith('/me/permissions/check'))).toBe(false);
});

async function expectSaveBlocked(request: ReturnType<typeof mount>, notice: string) {
  fireEvent.click(screen.getByRole('button', { name: '규칙 생성' }));
  const message = await screen.findByText(notice);
  const save = screen.getByRole('button', { name: '저장' });
  expect(save).toBeDisabled();
  expect(save).toHaveAccessibleDescription(notice);
  expect(message.id).not.toBe('');
  fireEvent.change(screen.getByLabelText('부서 이름'), { target: { value: '설비기술팀' } });
  // A submit event sent straight to the form (not through the disabled button) must still start no write.
  const form = screen.getByLabelText('부서 이름').closest('form');
  expect(form).not.toBeNull();
  if (form) fireEvent.submit(form);
  // The mutation registers synchronously but starts its request later, so read the cache, not fetch.
  expect(client.getMutationCache().getAll()).toEqual([]);
  expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
}

it('blocks saving and says where to make a group when there is no operator group (v0.55 screen check C1)', async () => {
  const request = mount([], { groups: GROUPS.filter(group => group.kind !== 'operator') });
  await expectSaveBlocked(request, '운영자 권한 그룹이 없습니다. 권한 그룹 메뉴에서 운영자 그룹을 먼저 만드세요.');
});

it('blocks saving while every operator group is restricted, still listing them with their reasons', async () => {
  const request = mount([], { groups: GROUPS.filter(group => group.name === '플랫폼 관리자' || group.name === '배포 민감 그룹') });
  await expectSaveBlocked(request, '연결할 수 있는 운영자 권한 그룹이 없습니다. 권한 그룹 메뉴에서 관리자·민감 권한이 없는 운영자 그룹을 만드세요.');
  expect(radioNames()).toEqual(['플랫폼 관리자', '배포 민감 그룹']);
});

it('keeps save enabled once a usable operator group exists', async () => {
  mount();
  await openCreate();
  expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
  expect(screen.queryByText(/권한 그룹 메뉴에서/)).not.toBeInTheDocument();
});

it('blocks saving when the only operator group holds a capability that is no longer declared', async () => {
  const retired = GROUPS.filter(group => group.id === GROUP)
    .map(group => ({ ...group, id: '12121212-1212-4121-8121-121212121212', name: '폐기된 확장', capabilities: ['ext.retired.read'] }));
  const request = mount([], { groups: retired });
  await expectSaveBlocked(request, '연결할 수 있는 운영자 권한 그룹이 없습니다. 권한 그룹 메뉴에서 관리자·민감 권한이 없는 운영자 그룹을 만드세요.');
  expect(screen.getByRole('radio', { name: '폐기된 확장' })).toBeDisabled();
  expect(screen.getByText('현재 사용할 수 없는 권한이 있어 연결할 수 없습니다.')).toBeInTheDocument();
});

it('renders the department rule creator while the existing lookup is pending', async () => {
  mount([ROW], { creatorRead: new Promise(() => {}) });
  fireEvent.click(await screen.findByText(ROW.department));
  expect(await screen.findByText('…', { exact: true })).toBeInTheDocument();
});
