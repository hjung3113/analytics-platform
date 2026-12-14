import { personStates, testPersonUuid } from '../../../test/person-states';
import { CAPABILITY_LABELS } from '../../../lib/copy/capabilities';
import { TOKEN_SCOPE_CAPABILITIES, TOKEN_ONLY_SCOPES, isTokenOnlyCapability } from '@ap/feature-shared';
import { useState, type ReactNode } from 'react';
import { configureApiClient } from '../../../lib/api/client';
import { readAdminList } from '../../../lib/api/admin-read-denial';
import { fetchPermissionDenies } from '../../../lib/api/permission-admin';
import { HostSeamProvider } from '../../../lib/host/host-seam';
import { testTime } from '../../../test/test-support/time';
import type { ApiTokenItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiTokensScreen, type ApiTokenTableParts, type ApiTokenDrawerParts } from '../ApiTokensScreen';
import { permissionDeniesListKey, permissionGrantsListKey } from '../../admin/permissions/useRevokePermission';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SECRET = `ap_12345678_${'s'.repeat(43)}`;
const row = (over: Partial<ApiTokenItem> = {}): ApiTokenItem => ({
  id: ID, kind: 'personal', name: '분석 스크립트', prefix: '12345678', scopes: ['workspace.read'],
  expiresAt: null, lastUsedAt: '2026-11-01T01:00:00Z', lastUsedIp: '10.0.0.1', revokedAt: null,
  createdAt: '2026-10-01T00:00:00Z', createdBy: ACTOR, actorId: ACTOR, unusedWarning: false, ...over,
});
let rows: ApiTokenItem[];
let resolvedOwners: unknown[];
let nextCursor: string | null;
let issueError: unknown;
let issueErrorStatus: number;
let revokeFailure: { status: number; body: unknown } | undefined;
let client: QueryClient;
let adminAllowed: boolean;
let calls: { path: string; method: string; body: unknown }[];
const notices = vi.fn();
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
function Table(parts: ApiTokenTableParts) {
  return <><p>{parts.summary}</p><table aria-label="토큰 목록"><thead><tr>{parts.columns.map(c => <th key={c.id}>{c.header}</th>)}<th>동작</th></tr></thead><tbody>{parts.rows.map(r => <tr key={r.id}>{parts.columns.map(c => <td key={c.id}>{c.cell(r)}</td>)}<td>{parts.rowAction(r)}</td></tr>)}</tbody></table>{parts.pagination}</>;
}
function Drawer(parts: ApiTokenDrawerParts) {
  return <section role="dialog" aria-label={String(parts.title)}><h2>{parts.title}</h2><button type="button" onClick={parts.requestClose}>상세 닫기</button>{parts.body}{parts.footer}</section>;
}
function TestHost({ children }: { children: ReactNode }) {
  const [search, setSearch] = useState<Record<string, string>>({});
  return <HostSeamProvider value={{ time: testTime, canLink: () => false, Link: ({ children }) => <span>{children}</span>, notifyError: notices, notifySuccess: notices, useSearch: () => search, useNavigate: () => to => setSearch(Object.fromEntries(new URL(to, 'http://x').searchParams)) }}>{children}</HostSeamProvider>;
}
function mount(service = false, canManageService = true) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><TestHost>
    <ApiTokensScreen service={service} canManageService={canManageService} renderTable={Table} renderDrawer={Drawer} />
  </TestHost></QueryClientProvider>);
}
async function openIssue() {
  const user = userEvent.setup();
  await screen.findByRole('table');
  await user.click(screen.getByRole('button', { name: '토큰 발급' }));
  await user.type(screen.getByLabelText('토큰 이름'), '새 토큰');
  return user;
}
beforeEach(() => {
  configureApiClient({ basePath: '/api/features' });
  adminAllowed = true;
  resolvedOwners = [];
  rows = [row()]; nextCursor = null; issueError = undefined; issueErrorStatus = 422; revokeFailure = undefined; calls = []; notices.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, body });
    if (path.includes('/me/permissions/check')) return json({ state: adminAllowed ? 'approved' : 'blocked_non_requestable', decision: { allow: adminAllowed } });
    if (path.includes('/actors/resolve')) return json({ actors: resolvedOwners, teams: [] });
    if (path.includes('/actors?')) return json({ actors: [{ id: ACTOR, display_name: '검증 워커', email: 'system@example.test', role_level: 'user', actor_type: 'system' }] });
    if (method === 'POST' && path.endsWith('/revoke') && revokeFailure) return json(revokeFailure.body, revokeFailure.status);
    if (method === 'POST' && path.endsWith('/revoke')) { rows = rows.map(r => row({ ...r, revokedAt: '2026-11-07T00:00:00Z' })); return json({ item: rows[0] }); }
    if (method === 'POST') {
      if (issueError) return json(issueError, issueErrorStatus);
      rows = [row({ name: '새 토큰' }), ...rows.filter(r => r.id !== ID)];
      return json({ token: SECRET, item: rows[0] }, 201);
    }
    return json({ items: rows, nextCursor });
  }));
});
afterEach(() => { cleanup(); client?.clear(); configureApiClient({ basePath: '' }); vi.unstubAllGlobals(); });

describe('API token management', () => {
  it('displays an existing three-scope write token with Korean labels', async () => {
    rows = [row({ scopes: ['knowledge.catalog.manage', 'knowledge.catalog.import', 'improvement.manage'] })];
    mount();
    expect(await screen.findByText('카탈로그 관리 · 카탈로그 가져오기 · 개선 아이템 관리')).toBeVisible();
  });
  it.each([false, true])('renders every scope for the right token kind (service=%s)', async service => {
    mount(service); await openIssue();
    for (const id of TOKEN_SCOPE_CAPABILITIES) {
      const control = screen.queryByRole('checkbox', { name: CAPABILITY_LABELS[id] });
      if (!service && isTokenOnlyCapability(id)) expect(control).toBeNull();
      else expect(control).toBeEnabled();
    }
    for (const id of TOKEN_ONLY_SCOPES) {
      expect(screen.queryByRole('checkbox', { name: id === 'validation.worker' ? '검증 작업자' : id })).toBe(service ? screen.getByRole('checkbox', { name: '검증 작업자' }) : null);
    }
    // #2405: session-only rows start folded behind a toggle that names the reason.
    expect(screen.queryByRole('checkbox', { name: '관리자 권한' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^로그인 세션에서만 쓰는 권한이라 토큰으로 못 받음 \d+개$/ }));
    expect(screen.getByRole('checkbox', { name: '관리자 권한' })).toBeDisabled();
    const submit = within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' });
    expect(submit.closest('form')).toBeNull();
    expect(document.getElementById(submit.getAttribute('form') ?? '')).toBe(screen.getByLabelText('토큰 이름').closest('form'));
  });
  it('refuses an empty selection with the per-permission message and sends no request (#1842 review C3)', async () => {
    mount(); const user = await openIssue();
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: '모두 해제' }));
    const posts = calls.filter(call => call.method === 'POST').length;
    await user.click(dialog.getByRole('button', { name: '토큰 발급' }));
    expect(await screen.findByText('권한을 하나 이상 선택하세요.')).toBeVisible();
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(posts);
  });
  it('renders unused, revoked, no-expiry, expired and unmapped scopes without actions on revoked rows', async () => {
    rows = [row({ unusedWarning: true }), row({ id: ACTOR, name: '폐기한 토큰', revokedAt: '2026-11-01T00:00:00Z', scopes: ['workspace.read', 'voc.read'] }), row({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: '만료 토큰', expiresAt: '2020-01-01T00:00:00Z' })];
    mount();
    expect(await screen.findByText('30일 이상 미사용')).toBeVisible();
    expect(screen.getAllByText('무기한')).toHaveLength(2);
    expect(screen.getByText('폐기됨')).toBeVisible();
    expect(screen.getByText('만료됨')).toBeVisible();
    expect(screen.getByText('조회 · VOC 조회')).toBeVisible();
    expect(within(screen.getByText('폐기한 토큰').closest('tr') as HTMLElement).queryByRole('button')).toBeNull();
    expect(screen.getAllByText('10.0.0.1')).toHaveLength(3);
  });
  it('unions selected bundles; keeps the one-time value out of caches, URLs, storage and notices; confirms close', async () => {
    mount(); const user = await openIssue();
    expect(screen.queryByRole('checkbox', { name: /검증 작업자/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: '기록' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    expect(await screen.findByDisplayValue(SECRET)).toBeVisible();
    const post = calls.find(c => c.method === 'POST');
    expect(post?.body).toMatchObject({ name: '새 토큰', scopes: ['workspace.read', 'knowledge.catalog.manage', 'knowledge.catalog.import', 'improvement.manage', 'knowledge.draft.create'] });
    const expiresAt = (post?.body as { expiresAt: string }).expiresAt;
    expect(Math.abs(new Date(expiresAt).getTime() - Date.now() - 90 * 86400000)).toBeLessThan(5000);
    expect(screen.getByRole('button', { name: '토큰 발급' })).toBeDisabled();
    expect(JSON.stringify(client.getQueryCache().getAll().map(q => q.state.data))).not.toContain(SECRET);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(location.href + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain(SECRET);
    expect(JSON.stringify(notices.mock.calls)).not.toContain(SECRET);
    await user.click(screen.getByRole('button', { name: '상세 닫기' }));
    await user.click(screen.getByRole('button', { name: '계속 보기' }));
    expect(screen.getByDisplayValue(SECRET)).toBeVisible();
    await user.click(screen.getByRole('button', { name: '상세 닫기' }));
    await user.click(screen.getByRole('button', { name: '토큰 값 닫기' }));
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    await user.click(screen.getByRole('button', { name: '토큰 발급' }));
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
  });
  it.each(['30', '90', 'custom', 'never'])('sends the %s expiry and warns only for no expiry', async mode => {
    mount(); const user = await openIssue();
    const label = { '30': '30일', '90': '90일', custom: '날짜 지정', never: '무기한' }[mode] as string;
    await user.click(screen.getByRole('radio', { name: label }));
    if (mode === 'custom') await user.type(screen.getByLabelText('만료 날짜'), '2099-12-31');
    expect(screen.queryByText(/무기한 토큰은 폐기할 때까지/)).toBe(mode === 'never' ? screen.getByText(/무기한 토큰은 폐기할 때까지/) : null);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    await screen.findByDisplayValue(SECRET);
    const expiry = (calls.find(c => c.method === 'POST')?.body as { expiresAt: string | null }).expiresAt;
    if (mode === 'never') expect(expiry).toBeNull();
    else if (mode === 'custom') expect(expiry).toBe('2099-12-31T23:59:59+09:00');
    else expect(Math.abs(new Date(expiry as string).getTime() - Date.now() - Number(mode) * 86400000)).toBeLessThan(5000);
  });
  it('shows server detail.fields and the catalog error on the issue form', async () => {
    issueError = { code: 'validation.failed', message: 'invalid', detail: { fields: [{ path: 'name', code: 'too_big', message: '이름이 너무 깁니다' }] } };
    mount(); const user = await openIssue();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    expect(await screen.findByText('이름이 너무 깁니다')).toBeVisible();
    expect(screen.getByText('입력값이 올바르지 않습니다.')).toBeVisible();
    expect(screen.getByLabelText('토큰 이름')).toHaveValue('새 토큰');
  });
  it.each([
    ['in_the_past', 'expiresAt', '오늘 이후의 만료 날짜를 선택하세요.'],
    ['session_only', 'scopes.0', '로그인 세션으로만 쓸 수 있는 권한이라 토큰에 담을 수 없습니다.'],
    ['brand_new_code', 'name', '입력값을 확인하세요.'],
    ['brand_new_code', 'somethingElse', '입력값을 확인하세요.'],
  ])('maps server field code %s at %s to copy, never the raw code or path', async (code, path, message) => {
    issueError = { code: 'validation.failed', message: 'invalid', detail: { fields: [{ path: path.split('.').map(p => (/^\d+$/.test(p) ? Number(p) : p)), code }] } };
    mount(); const user = await openIssue();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain(code === 'brand_new_code' ? code : `${path}:`);
  });
  it('copies only on explicit action and handles an unavailable clipboard', async () => {
    mount(); const user = await openIssue();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    await screen.findByDisplayValue(SECRET);
    // `copyText` uses the async clipboard only in a secure context (plain-HTTP deploys fall back to the copy event).
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(write).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '복사' }));
    expect(write).toHaveBeenCalledWith(SECRET);
    expect(await screen.findByText('복사했습니다')).toBeVisible();
    write.mockRestore();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    await user.click(screen.getByRole('button', { name: '복사' }));
    expect(await screen.findByText('복사하지 못했습니다. 토큰 값을 직접 복사해 주세요.')).toBeVisible();
  });
  it.each([
    [401, 'permission.session_required', '이 동작은 로그인 세션으로만 할 수 있습니다.'],
    [403, 'permission.denied', '권한이 없습니다.'],
  ])('maps issuance denial %s through the error catalog', async (status, code, message) => {
    issueError = { code, message: 'denied' }; issueErrorStatus = status;
    mount(); const user = await openIssue();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
  });
  it('shows last use in list notation in the table and summary notation in the revoke prompt, without a KST label', async () => {
    mount(); const table = await screen.findByRole('table'); const user = userEvent.setup();
    expect(within(table).getByText('list:2026-11-01T01:00:00Z')).toBeVisible();
    expect(within(table).queryByText(/KST/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /분석 스크립트 폐기/ }));
    const prompt = await screen.findByRole('alertdialog');
    expect(within(prompt).getByText('summary:2026-11-01T01:00:00Z')).toBeVisible();
    expect(within(prompt).queryByText(/KST/)).toBeNull();
  });
  it('asks before revoke, then refreshes the list', async () => {
    mount(); await screen.findByRole('table'); const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /분석 스크립트 폐기/ }));
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: '토큰 폐기' }));
    expect(await screen.findByText('폐기됨')).toBeVisible();
    expect(calls.some(c => c.path.endsWith(`/${ID}/revoke`))).toBe(true);
  });
  it.each([
    [404, 'not_found.record'],
    [409, 'conflict.permission_not_active'],
  ])('re-reads the list when revoke fails with %s (already revoked)', async (status, code) => {
    mount(); await screen.findByRole('table'); const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /분석 스크립트 폐기/ }));
    revokeFailure = { status, body: { code, message: 'x' } };
    rows = [row({ revokedAt: '2026-11-07T00:00:00Z' })];
    const listReads = () => calls.filter(c => c.method === 'GET' && !c.path.includes('/actors?')).length;
    const before = listReads();
    await user.click(screen.getByRole('button', { name: '토큰 폐기' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    await waitFor(() => expect(listReads()).toBeGreaterThan(before));
  });
  it('loads system actors, issues for the selected actor, filters no-expiry and traverses keyset pages', async () => {
    nextCursor = 'opaque-next'; mount(true); const user = await openIssue();
    await user.click(screen.getByRole('radio', { name: '검증 워커' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    await screen.findByDisplayValue(SECRET);
    expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({ actorId: ACTOR });
    await user.click(screen.getByRole('button', { name: '상세 닫기' }));
    await user.click(screen.getByRole('button', { name: '토큰 값 닫기' }));
    await user.click(screen.getByRole('checkbox', { name: '무기한 토큰' }));
    await waitFor(() => expect(calls.some(c => c.path.includes('noExpiry=true'))).toBe(true));
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(calls.some(c => c.path.includes('cursor=opaque-next'))).toBe(true));
    expect(screen.getByRole('button', { name: '이전' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '이전' }));
    expect(screen.getByRole('button', { name: '이전' })).toBeDisabled();
    expect(calls.some(c => c.path.includes('actorType=system'))).toBe(true);
  });
  it('shows the service display gate without fetching for a non-admin', () => {
    mount(true, false);
    expect(screen.getByText('관리자만 서비스 토큰을 관리할 수 있습니다.')).toBeVisible();
    expect(calls).toHaveLength(0);
  });
  it('requires safe-storage acknowledgement before completing the secret drawer (B6)', async () => {
    mount(); const user = await openIssue();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    await screen.findByDisplayValue(SECRET);
    const done = screen.getByRole('button', { name: '완료 · 토큰 값 닫기' });
    expect(done).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: '안전한 곳에 보관했습니다' }));
    expect(done).toBeEnabled();
    await user.click(done);
    await user.click(screen.getByRole('button', { name: '토큰 값 닫기' }));
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
  });
  it('resolves human and system row owners; unresolved identities never expose raw ids (B9)', async () => {
    const system = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const missing = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    rows = [row(), row({ id: system, kind: 'service', actorId: system }), row({ id: missing, actorId: missing })];
    const original = fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/actors/resolve?')) return Promise.resolve(json({ actors: [{ id: ACTOR, display_name: '홍길동', email: 'human@example.test' }, { id: system, display_name: '서비스 워커', email: 'system@example.test' }], teams: [] }));
      return original(input, init);
    }));
    mount(true);
    expect(await screen.findByText('홍길동')).toBeVisible();
    expect(screen.getByText('서비스 워커')).toBeVisible();
    expect(screen.queryByText(missing)).toBeNull();
    expect(within(screen.getAllByRole('row')[3] as HTMLElement).getByText('이름 확인 불가')).toHaveClass('text-text-muted');
    const request = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes('/actors/resolve?'));
    expect(new URL(String(request?.[0]), 'http://x').searchParams.get('actor_ids')?.split(',').sort()).toEqual([ACTOR, system, missing].sort());
  });
  it('offers the token-only 검증 작업자 bundle on the service screen and issues its scope', async () => {
    mount(true); const user = await openIssue();
    await user.click(screen.getByRole('radio', { name: '검증 워커' }));
    await user.click(screen.getByRole('checkbox', { name: /^검증 작업자/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '토큰 발급' }));
    await screen.findByDisplayValue(SECRET);
    expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({ scopes: ['workspace.read', 'validation.worker'], actorId: ACTOR });
  });

  // #1806: grant state and token-scope state are shown separately per system
  // Actor; neither alone is ever presented as usable.
  it.each([
    { withGrant: true, withScope: false },
    { withGrant: false, withScope: true },
  ])(
    'shows grant and token-scope state separately (grant %s, scope %s)',
    async ({ withGrant, withScope }) => {
      const system = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      rows = [row({ id: system, kind: 'service', actorId: ACTOR, scopes: withScope ? ['workspace.read', 'validation.catalog.report'] : ['workspace.read'] })];
      const original = fetch;
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/permissions/grants'))
          return Promise.resolve(json({
            items: withGrant
              ? [{ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', actor_id: ACTOR, capability: 'validation.catalog.report', managed_system_id: null, granted_by_actor_id: ACTOR, granted_at: '2026-11-01T00:00:00Z', expires_at: null }]
              : [],
          }));
        return original(input, init);
      }));
      mount(true);
      const panel = await screen.findByTestId('service-token-actor-status');
      expect(await within(panel).findByText('검증 워커')).toBeVisible();
      expect(within(panel).getByText(/규칙 카탈로그 보고\(토큰 전용\)/)).toBeVisible();
      expect(within(panel).getByText(withGrant ? /권한 grant: 보유/ : /권한 grant: 없음/)).toBeVisible();
      expect(within(panel).getByText(withScope ? /토큰 scope: 포함/ : /토큰 scope: 없음/)).toBeVisible();
      expect(within(panel).queryByText('사용 가능')).toBeNull();
      // C3: the row badge reports credential validity only, so neither the
      // grant-only nor the scope-only screen claims a usable capability.
      expect(within(screen.getByRole('table')).getByText('토큰 유효')).toBeVisible();
      expect(screen.queryByText('사용 가능')).toBeNull();
      expect(within(panel).getByText(/grant와 토큰 scope이 모두 있어야/)).toBeVisible();
    },
  );
  // C1: a pending or failed token query is an unconfirmed scope state, never
  // an empty scope; the grant column stays independent of the token query.
  const systemActorGrant = {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    actor_id: ACTOR,
    capability: 'validation.catalog.report',
    managed_system_id: null,
    granted_by_actor_id: ACTOR,
    granted_at: '2026-11-01T00:00:00Z',
    expires_at: null,
  };
  function stubWithTokenState(tokenResponse: (input: RequestInfo | URL) => Promise<Response>) {
    const original = fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/permissions/grants')) return Promise.resolve(json({ items: [systemActorGrant] }));
      if (String(input).includes('/api-tokens')) return tokenResponse(input);
      return original(input, init);
    }));
  }
  it('announces a failed Actor grant refresh in the same status region present during success', async () => {
    const original = fetch;
    let grantStatus = 200;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes('/permissions/grants')) return original(input, init);
      return Promise.resolve(grantStatus === 200
        ? json({ items: [systemActorGrant] })
        : json({ code: 'permission.denied', message: 'denied' }, grantStatus));
    }));
    mount(true);
    const panel = within(await screen.findByTestId('service-token-actor-status'));
    expect(await panel.findByText(/권한 grant: 보유/)).toBeVisible();
    const status = panel.queryByRole('status');

    grantStatus = 403;
    await act(() => client.refetchQueries({ queryKey: permissionGrantsListKey }));

    const message = await panel.findByText('권한 목록을 볼 권한이 없습니다.');
    expect(status).toContainElement(message);
    expect(panel.getByRole('status')).toBe(status);
    expect(panel.queryByText(/권한 grant: 보유/)).not.toBeInTheDocument();
  });
  it('announces another admin list’s denial while the Actor grants read is pending', async () => {
    const original = fetch;
    let finishGrants!: (response: Response) => void;
    const pendingGrants = new Promise<Response>(resolve => { finishGrants = resolve; });
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/permissions/grants')) return pendingGrants;
      if (String(input).includes('/permissions/denies')) return Promise.resolve(json({ code: 'permission.denied', message: 'denied' }, 403));
      return original(input, init);
    }));
    mount(true);
    const panel = within(await screen.findByTestId('service-token-actor-status'));
    const status = panel.getByRole('status');
    expect(client.getQueryState(permissionGrantsListKey)?.fetchStatus).toBe('fetching');
    adminAllowed = false;
    try {
      await act(async () => {
        await expect(readAdminList(client, permissionDeniesListKey, fetchPermissionDenies)).rejects.toMatchObject({ code: 'permission.denied' });
      });
      await waitFor(() => expect(status).toHaveTextContent('권한 목록을 볼 권한이 없습니다.'));
      expect(panel.getByRole('status')).toBe(status);
      expect(panel.queryByTestId(`service-token-actor-status-${ACTOR}`)).not.toBeInTheDocument();
      expect(panel.queryByText(/권한 grant: 없음/)).not.toBeInTheDocument();
      // The pending sibling read is still in flight while the source hides its rows.
      expect(client.getQueryState(permissionGrantsListKey)?.status).toBe('pending');
    } finally {
      await act(async () => finishGrants(json({ items: [systemActorGrant] })));
    }
  });
  it('keeps token scope unconfirmed while the token query is pending and confirms only the result', async () => {
    rows = [row({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', kind: 'service', actorId: ACTOR, scopes: ['workspace.read'] })];
    let releaseTokens: (() => void) | undefined;
    const tokensWaiter = new Promise<void>((resolve) => { releaseTokens = resolve; });
    stubWithTokenState(() => tokensWaiter.then(() => json({ items: rows, nextCursor: null })));
    mount(true);
    const panel = await screen.findByTestId('service-token-actor-status');
    expect(await within(panel).findByText(/권한 grant: 보유/)).toBeVisible();
    expect(within(panel).getByText(/토큰 scope: 확인 중/)).toBeVisible();
    expect(within(panel).queryByText(/토큰 scope: 없음/)).toBeNull();
    expect(within(panel).queryByText(/토큰 scope: 포함/)).toBeNull();
    releaseTokens?.();
    expect(await within(panel).findByText(/토큰 scope: 없음/)).toBeVisible();
  });
  it('reports a failed token scope check instead of confirming 없음 on a 500 response', async () => {
    rows = [row({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', kind: 'service', actorId: ACTOR, scopes: ['workspace.read'] })];
    stubWithTokenState(() => Promise.resolve(json({ code: 'internal.unexpected', message: 'token list failed' }, 500)));
    mount(true);
    const panel = await screen.findByTestId('service-token-actor-status');
    expect(await within(panel).findByText(/권한 grant: 보유/)).toBeVisible();
    expect(within(panel).getByText(/토큰 scope: 확인 실패/)).toBeVisible();
    expect(within(panel).queryByText(/토큰 scope: 없음/)).toBeNull();
  });
  // #2013: the scope state reads every service token of the workspace, not the
  // page or filter the list currently shows.
  describe('token scope state is independent of the list page and filters (#2013)', () => {
    const SCOPED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const filler = (n: number) => row({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, kind: 'service', name: `채움 ${n}`, actorId: ACTOR, scopes: ['workspace.read'], expiresAt: '2099-01-01T00:00:00Z' });
    let server: ApiTokenItem[];
    let pageCap: boolean;
    let failDrain: boolean;
    const tokenReads = () => calls.filter(c => c.method === 'GET' && c.path.includes('/api-tokens'));
    beforeEach(() => {
      server = []; pageCap = false; failDrain = false;
      const original = fetch;
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://x');
        if (url.pathname.endsWith('/permissions/grants')) return Promise.resolve(json({ items: [systemActorGrant] }));
        if ((init?.method ?? 'GET') === 'GET' && url.pathname.endsWith('/api-tokens/service')) {
          calls.push({ path: String(input), method: 'GET', body: undefined });
          const limit = Number(url.searchParams.get('limit'));
          if (failDrain && limit > 25) return Promise.resolve(json({ code: 'internal.unexpected', message: 'x' }, 500));
          const kind = url.searchParams.get('kind');
          const matching = server.filter(t => (!kind || t.kind === kind) && (url.searchParams.get('noExpiry') !== 'true' || t.expiresAt === null));
          const start = Number(url.searchParams.get('cursor') ?? 0);
          const items = matching.slice(start, start + limit);
          const next = pageCap || start + limit < matching.length ? String(start + limit) : null;
          return Promise.resolve(json({ items, nextCursor: next }));
        }
        if ((init?.method ?? 'GET') === 'POST' && url.pathname.endsWith('/revoke')) {
          server = server.map(t => (url.pathname.includes(t.id) ? { ...t, revokedAt: '2026-11-07T00:00:00Z' } : t));
          return Promise.resolve(json({ item: server.find(t => url.pathname.includes(t.id)) }));
        }
        return original(input, init);
      }));
    });
    const scopeText = async (text: RegExp) => {
      const panel = await screen.findByTestId('service-token-actor-status');
      return within(panel).findByText(text);
    };
    it('stays 포함 while the list is on page 2', async () => {
      server = [row({ id: SCOPED, kind: 'service', name: '보고 토큰', actorId: ACTOR, scopes: ['workspace.read', 'validation.catalog.report'], expiresAt: '2099-01-01T00:00:00Z' }), ...Array.from({ length: 30 }, (_, i) => filler(i + 1))];
      mount(true);
      expect(await scopeText(/토큰 scope: 포함/)).toBeVisible();
      await userEvent.setup().click(await screen.findByRole('button', { name: '다음' }));
      await waitFor(() => expect(screen.getByText(/2페이지/)).toBeVisible());
      expect(screen.queryByText('보고 토큰')).toBeNull();
      expect(await scopeText(/토큰 scope: 포함/)).toBeVisible();
      expect(screen.queryByText(/토큰 scope: 없음/)).toBeNull();
    });
    it('stays 포함 when the no-expiry filter hides the scoped token', async () => {
      server = [row({ id: SCOPED, kind: 'service', name: '보고 토큰', actorId: ACTOR, scopes: ['workspace.read', 'validation.catalog.report'], expiresAt: '2099-01-01T00:00:00Z' }), { ...filler(1), expiresAt: null }];
      mount(true);
      expect(await scopeText(/토큰 scope: 포함/)).toBeVisible();
      await userEvent.setup().click(screen.getByRole('checkbox', { name: '무기한 토큰' }));
      await waitFor(() => expect(screen.queryByText('보고 토큰')).toBeNull());
      expect(await scopeText(/토큰 scope: 포함/)).toBeVisible();
    });
    it('finds the scoped token beyond the first 25 rows', async () => {
      server = [...Array.from({ length: 30 }, (_, i) => filler(i + 1)), row({ id: SCOPED, kind: 'service', name: '보고 토큰', actorId: ACTOR, scopes: ['workspace.read', 'validation.catalog.report'], expiresAt: '2099-01-01T00:00:00Z' })];
      mount(true);
      expect(await scopeText(/토큰 scope: 포함/)).toBeVisible();
      expect(screen.queryByText('보고 토큰')).toBeNull();
    });
    it('reports 확인 실패, never 없음, when the status read fails while the list succeeds', async () => {
      server = [filler(1)]; failDrain = true;
      mount(true);
      expect(await scopeText(/토큰 scope: 확인 실패/)).toBeVisible();
      expect(screen.queryByText(/토큰 scope: 없음/)).toBeNull();
      expect(await screen.findByText('채움 1')).toBeVisible();
    });
    it('reports 확인 실패, never 없음, when the page cap is reached before the last page', async () => {
      server = [filler(1)]; pageCap = true;
      mount(true);
      expect(await scopeText(/토큰 scope: 확인 실패/)).toBeVisible();
      expect(screen.queryByText(/토큰 scope: 없음/)).toBeNull();
    });
    it('re-reads the status after a revoke', async () => {
      server = [row({ id: SCOPED, kind: 'service', name: '보고 토큰', actorId: ACTOR, scopes: ['workspace.read', 'validation.catalog.report'], expiresAt: '2099-01-01T00:00:00Z' })];
      mount(true);
      expect(await scopeText(/토큰 scope: 포함/)).toBeVisible();
      const before = tokenReads().length;
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /보고 토큰 폐기/ }));
      await user.click(screen.getByRole('button', { name: '토큰 폐기' }));
      expect(await scopeText(/토큰 scope: 없음/)).toBeVisible();
      expect(tokenReads().length).toBeGreaterThan(before);
    });
  });
  it('offers first issuance without an orphan pager on the empty first page (B10)', async () => {
    rows = []; mount();
    expect(await screen.findByText('아직 발급한 토큰이 없습니다')).toBeVisible();
    expect(screen.queryByRole('button', { name: '이전' })).toBeNull();
    expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: '첫 토큰 발급' }));
    expect(screen.getByLabelText('토큰 이름')).toBeVisible();
  });

});

it.each(['name', 'login', 'blank', 'uuid', 'failed'] as const)('renders a service token’s human owner in the %s state', async state => {
  const { displayName, email, label } = personStates[state];
  rows = [row({ actorId: testPersonUuid })];
  resolvedOwners = displayName === undefined ? [] : [{ id: testPersonUuid, display_name: displayName, email }];
  mount(true);
  expect(await screen.findByText(label, { exact: true })).toBeInTheDocument();
});
