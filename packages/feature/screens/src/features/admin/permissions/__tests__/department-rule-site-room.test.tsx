// #4873 — a department rule cannot carry a declared Site·process right. Synthetic names only (ADR-0151).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { permissionScopeCandidatesKey } from '../../../../lib/api/permission-scope-candidates';
import { DepartmentRuleCreate } from '../department-rule-create';

const ACTOR = '33333333-3333-4333-8333-333333333333';
const REASON = '현재 사용할 수 없는 권한이 있어 연결할 수 없습니다.';
const group = (id: string, name: string, capabilities: string[]) => ({
  id, name, kind: 'operator', capabilities, owner: { actor_id: ACTOR, display_name: '담당자' }, description: null,
  shared_with: [], grant_count: 0, can_edit: true, updated_at: '2026-11-27T00:00:00.000Z',
});
let refuse = false;
function mount(grantScope: string) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (init?.method === 'POST' && refuse) return Response.json({
      code: 'validation.failed', message: 'x', detail: { fields: [{ path: ['permission_group_id'], code: 'unsupported_site_room_capability' }] },
    }, { status: 422 });
    if (path === '/permission-groups') return Response.json({ items: [
      group('11111111-1111-4111-8111-111111111111', '조회 그룹', ['scope.read']),
      group('22222222-2222-4222-8222-222222222222', '편집 그룹', ['scope.read', 'ext.sample.edit']),
    ] });
    if (path === '/me/permissions/declared-capabilities') return Response.json({ items: [{ id: 'ext.sample.edit', display_name: '샘플 편집', sensitive: false, requestable: true, grant_scope: grantScope }] });
    if (path === '/permission-requests/scope-candidates') return Response.json({ sites: [{ site: 'S1', label: 'S1', siteGranted: false, rooms: [{ room: 'R1', granted: false }] }] });
    if (path === '/managed-systems') return Response.json({ items: [], total: 0 });
    return new Response('not mocked', { status: 500 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><DepartmentRuleCreate onClose={vi.fn()} renderDetail={parts => <aside>{parts.body}{parts.footer}</aside>} /></QueryClientProvider>);
  return client;
}
afterEach(() => { vi.unstubAllGlobals(); refuse = false; });

it.each([['site_room', true], ['workspace', false]])('restricts a group whose declared right is granted per %s: %s', async (grantScope, restricted) => {
  mount(grantScope);
  const edit = await screen.findByRole('radio', { name: '편집 그룹' });
  expect(await screen.findByRole('radio', { name: '조회 그룹' })).toBeEnabled();
  if (restricted) {
    await waitFor(() => expect(edit).toBeDisabled());
    expect(screen.getByText(REASON)).toBeInTheDocument();
  } else expect(screen.queryByText(REASON)).not.toBeInTheDocument();
});

it('says the same when the server refuses a group that changed meanwhile', async () => {
  refuse = true;
  mount('workspace');
  fireEvent.click(await screen.findByRole('radio', { name: '편집 그룹' }));
  fireEvent.change(screen.getByLabelText('부서 이름'), { target: { value: '샘플팀' } });
  for (const [name, option] of [['Site', 'S1'], ['공정', 'R1']] as const) {
    fireEvent.keyDown(await screen.findByRole('combobox', { name }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
  }
  const submit = screen.getByRole('button', { name: '저장' });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  expect(await screen.findByText(REASON)).toBeInTheDocument();
});

it.each([
  ['another Site replaces the selection', Response.json({ sites: [{ site: 'S2', label: 'S2', siteGranted: false, rooms: [] }] })],
  ['the read fails', new Response('{}', { status: 500 })],
] as const)('keeps the department draft and sends nothing when %s', async (change, response) => {
  const client = mount('workspace');
  fireEvent.click(await screen.findByRole('radio', { name: '조회 그룹' }));
  const department = screen.getByLabelText('부서 이름');
  fireEvent.change(department, { target: { value: '샘플팀' } });
  for (const [name, option] of [['Site', 'S1'], ['공정', 'R1']] as const) {
    fireEvent.keyDown(await screen.findByRole('combobox', { name }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
  }
  const submit = screen.getByRole('button', { name: '저장' });
  expect(submit).toBeEnabled();
  vi.mocked(fetch).mockResolvedValueOnce(response);
  await act(async () => { await client.invalidateQueries({ queryKey: permissionScopeCandidatesKey }); });
  if (change === 'the read fails') {
    const notice = 'Site·공정 후보를 불러오지 못했습니다.';
    expect(await screen.findByRole('alert')).toHaveTextContent(notice);
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription(notice);
  } else {
    const site = await screen.findByRole('combobox', { name: 'Site' });
    expect(site).toHaveTextContent('Site 선택');
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(site).toHaveAccessibleDescription('Site를 선택하세요.');
  }
  await act(async () => { fireEvent.click(submit); });
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  expect(department).toHaveValue('샘플팀');
});
