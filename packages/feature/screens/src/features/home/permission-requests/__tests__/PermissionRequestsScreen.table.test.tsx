// The requester's own requests as a table on a card (#4694): columns, order, status badge, tab count, row actions and states.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureApiClient } from '../../../../lib/api/client';
import { permissionRequestsMineAllKey } from '../../../../lib/api/permission-requests';
import { HostSeamProvider } from '../../../../lib/host/host-seam';
import { PermissionRequestsScreen } from '../PermissionRequestsScreen';

const SYSTEM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BATCH = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const RETURN_ROUTE = '/operations/sample';
const AT = '2026-10-20T00:00:00.000Z';
const LONG_REASON = '첫 줄입니다.\n'.repeat(12).trim();

let count = 0;
const row = (status: string, reason: string, over: Record<string, unknown> = {}) => ({
  id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(++count).padStart(12, '0')}`,
  requested_capability: 'voc.read', requested_managed_system_id: SYSTEM, reason,
  requested_object_type: null, requested_object_id: null, source_object_type: null, source_object_id: null, source_action_id: null,
  revision: 3, requested_expiration: null, updated_at: AT, return_route_intent: null, status, created_at: AT, ...over,
});
type Row = ReturnType<typeof row>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let rows: Row[] = [];
let mine: () => Response | Promise<Response>;

beforeEach(() => {
  count = 0;
  rows = [];
  mine = () => json({ requests: rows });
  configureApiClient({ basePath: '/api/features' });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://x').pathname.replace('/api/features', '');
    if (path === '/permission-requests/mine') return mine();
    if (path === '/managed-systems')
      return json({ items: [{ id: SYSTEM, workspace_id: 'w', slug: 'alpha', name: 'Alpha', external_key: null, archived_at: null }], total: 1 });
    if (path.endsWith('/cancel') && init?.method === 'POST') return json({ id: rows[0]?.id, status: 'cancelled', revision: 4, updated_at: AT });
    const detail = rows.find(item => path === `/permission-requests/${item.id}`);
    if (detail)
      return json({
        ...detail, requester_actor_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', source_summary: null, editable_scope_candidates: [], allowed_actions: [],
        latest_admin_question: detail.status === 'needs_more_info' ? { note: '어느 공정인가요', created_at: AT } : null,
        latest_admin_decision: detail.status === 'rejected' ? { outcome: 'rejected', reason: '담당 범위가 아닙니다', created_at: AT } : null,
      });
    return json({ items: [] });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  configureApiClient({ basePath: '' });
});

const navigate = vi.fn();
async function mountHistory() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <HostSeamProvider value={{
        canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn(),
        usePermissionRequestReturn: () => route => (route === RETURN_ROUTE ? { navigate } : null),
      }}>
        <PermissionRequestsScreen />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: /^내 권한 요청/ }));
  return user;
}
const rowOf = async (reason: string) => {
  const found = (await screen.findByText(reason, { normalizer: text => text })).closest('tr');
  if (!found) throw new Error(`No table row for ${reason}`);
  return found;
};
/** The value under a column header, so a moved column fails the test. */
const cell = (target: HTMLElement, header: string) => {
  const index = screen.getAllByRole('columnheader').findIndex(item => item.textContent === header);
  const found = within(target).getAllByRole('cell')[index];
  if (!found) throw new Error(`No ${header} cell`);
  return found;
};
const actionsOf = (target: HTMLElement) => {
  const last = within(target).getAllByRole('cell').at(-1);
  if (!last) throw new Error('No actions cell');
  return last;
};
/** A card has no role, so its own shadow marks it. */
const card = (element: HTMLElement) => element.closest('.elevation-panel');

it('names every column and puts each value under its header', async () => {
  rows = [row('pending', '조회가 필요합니다'), row('approved', '전체 조회', { requested_capability: 'finding.read', requested_managed_system_id: null })];
  await mountHistory();
  const pending = await rowOf('조회가 필요합니다');
  expect(screen.getAllByRole('columnheader').map(item => item.textContent)).toEqual(['상태', '요청 권한', '요청 범위', '요청일', '사유', expect.any(String)]);
  expect(screen.getByRole('table', { name: '내 권한 요청' })).toBeInTheDocument();
  expect(cell(pending, '상태')).toHaveTextContent('검토 중');
  expect(cell(pending, '요청 권한')).toHaveTextContent('VOC 조회');
  await waitFor(() => expect(cell(pending, '요청 범위')).toHaveTextContent('Alpha'));
  expect(cell(pending, '요청일').querySelector('time')).toHaveAttribute('datetime', AT);
  expect(cell(await rowOf('전체 조회'), '요청 범위')).toHaveTextContent('전체');
});

it('says that an older request was for one item, not for its whole system', async () => {
  const one = { requested_object_type: 'finding', requested_object_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
  rows = [row('pending', '한 건만 봅니다', one), row('approved', '시스템 없는 한 건', { ...one, requested_managed_system_id: null })];
  await mountHistory();
  const pending = await rowOf('한 건만 봅니다');
  await waitFor(() => expect(cell(pending, '요청 범위')).toHaveTextContent(/^Alpha · 항목 1건$/));
  expect(cell(await rowOf('시스템 없는 한 건'), '요청 범위')).toHaveTextContent(/^항목 1건$/);
});

it('puts requests that wait for an answer first, then open ones, then the rest, each in server order', async () => {
  rows = [
    row('approved', 'a'), row('pending', 'b'), row('needs_more_info', 'c'), row('rejected', 'd'),
    row('pending', 'e'), row('needs_more_info', 'f'), row('expired', 'g'),
  ];
  await mountHistory();
  await rowOf('a');
  const reasons = screen.getAllByRole('row').slice(1).map(item => rows.find(entry => within(item).queryByText(entry.reason))?.reason);
  expect(reasons).toEqual(['c', 'f', 'b', 'e', 'a', 'd', 'g']);
});

it.each([
  ['needs_more_info', '추가 정보 필요', '--text-warning'],
  ['pending', '검토 중', '--status-reporter-reviewing'],
  ['approved', '승인됨', '--text-success'],
  ['rejected', '거절됨', '--text-danger'],
  ['cancelled', '철회', '--text-muted'],
  ['expired', '만료됨', '--text-muted'],
  ['revoked', '취소됨', '--text-muted'],
])('shows %s as the word «%s» with its tone', async (status, word, token) => {
  rows = [row(status, '사유 본문')];
  await mountHistory();
  const badge = cell(await rowOf('사유 본문'), '상태').querySelector('[data-token]');
  expect(badge).toHaveTextContent(word);
  expect(badge).toHaveAttribute('data-token', token);
});

it('counts open requests on the tab, and a screen reader hears the number after the name', async () => {
  rows = [row('pending', 'a'), row('needs_more_info', 'b'), row('approved', 'c')];
  await mountHistory();
  expect(await screen.findByRole('tab', { name: /^내 권한 요청\s*,\s*2$/ })).toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/mine?status=all'))).toHaveLength(1);
});

it('shows no count when nothing is open', async () => {
  rows = [row('approved', 'c')];
  await mountHistory();
  await rowOf('c');
  expect(screen.getByRole('tab', { name: '내 권한 요청' })).toBeInTheDocument();
});

it('keeps the whole reason, the group, the question and the answer field in the reason cell', async () => {
  rows = [row('needs_more_info', LONG_REASON, { batch_id: BATCH, permission_group: { id: BATCH, name: '조회 권한' } })];
  await mountHistory();
  const reason = cell(await rowOf(LONG_REASON), '사유');
  const question = await within(reason).findByText(/관리자 질문: 어느 공정인가요/);
  expect(question.closest('[data-tone]')).toHaveAttribute('data-tone', 'amber');
  expect(within(reason).getByText(/권한 그룹 «조회 권한»/)).toBeInTheDocument();
  const answer = within(reason).getByRole('textbox', { name: '추가 정보' });
  expect(question.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(reason).getByRole('button', { name: '추가 정보 보내기' })).toHaveAttribute('type', 'button');
});

it('keeps the hint with the question of a single request, and the refusal note under a refused reason', async () => {
  rows = [row('needs_more_info', 'a'), row('rejected', 'b')];
  await mountHistory();
  const asked = cell(await rowOf('a'), '사유');
  const hint = within(asked).getByText('철회한 뒤 답을 사유에 적어 다시 요청할 수 있습니다.');
  const question = await within(asked).findByText(/관리자 질문: 어느 공정인가요/);
  expect(hint.closest('[data-tone]')).toBe(question.closest('[data-tone]'));
  expect(await within(cell(await rowOf('b'), '사유')).findByText(/담당 범위가 아닙니다/)).toBeInTheDocument();
});

it('confirms a withdrawal in the row; Escape closes it and gives focus back', async () => {
  rows = [row('pending', 'a')];
  const user = await mountHistory();
  const target = await rowOf('a');
  await user.click(within(target).getByRole('button', { name: /^요청 철회/ }));
  const actions = actionsOf(target);
  expect(within(actions).getByText('요청을 철회할까요?')).toBeInTheDocument();
  expect(within(actions).getByRole('button', { name: '취소' })).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(within(actions).queryByText('요청을 철회할까요?')).not.toBeInTheDocument();
  expect(within(actions).getByRole('button', { name: /^요청 철회/ })).toHaveFocus();
});

it('returns from an approved row and offers no withdrawal there', async () => {
  rows = [row('approved', 'a', { return_route_intent: RETURN_ROUTE })];
  const user = await mountHistory();
  const actions = within(actionsOf(await rowOf('a')));
  await user.click(actions.getByRole('button', { name: '원래 화면으로' }));
  expect(navigate).toHaveBeenCalledOnce();
  expect(actions.queryByRole('button', { name: /철회/ })).not.toBeInTheDocument();
});

it('stands the loading, the empty and the error state in the same card', async () => {
  let answer = (_: Response) => {};
  mine = () => new Promise<Response>(resolve => { answer = resolve; });
  const user = await mountHistory();
  const shared = card(screen.getByRole('status', { name: '요청을 불러오는 중입니다.' }));
  expect(shared).not.toBeNull();
  mine = () => json({ requests: rows });
  answer(json({ code: 'internal.unexpected', message: 'x' }, 500));
  expect(card(await screen.findByText('요청을 불러오지 못했습니다.'))).toBe(shared);
  await user.click(screen.getByRole('button', { name: '다시 확인' }));
  expect(card(await screen.findByText('보낸 권한 요청이 없습니다.'))).toBe(shared);
});

it('stands the table in a card', async () => {
  rows = [row('pending', 'a')];
  await mountHistory();
  await rowOf('a');
  expect(card(screen.getByRole('table'))).not.toBeNull();
});

it('C11: hides the stale open count on the tab when re-reading requests fails', async () => {
  rows = [row('pending', 'a'), row('needs_more_info', 'b')];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <HostSeamProvider value={{
        canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn(),
        usePermissionRequestReturn: () => () => null,
      }}>
        <PermissionRequestsScreen />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  const historyTab = screen.getByRole('tab', { name: /^내 권한 요청/ });
  await waitFor(() => expect(historyTab.textContent).toContain('2'));

  mine = () => json({ code: 'internal.unexpected', message: 'boom' }, 500);
  await qc.refetchQueries({ queryKey: permissionRequestsMineAllKey });

  await waitFor(() => expect(historyTab.textContent).not.toContain('2'));
});
