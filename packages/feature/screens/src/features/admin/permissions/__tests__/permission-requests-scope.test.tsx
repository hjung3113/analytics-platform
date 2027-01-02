// #1844 node 1844f2 — Site·공정 requests in the existing review console (ObjectRow list + detail drawer).
// Synthetic site/room names only (ADR-0151).

import { declaredCapabilitiesKey } from '../../../../lib/api/declared-capabilities';
import type { AdminPermissionRequestRow } from '../../../../lib/api/permission-reads';
import { permissionScopeCandidatesKey } from '../../../../lib/api/permission-scope-candidates';
import { permissionRequestAdminDetailKey } from '../../../../lib/api/permission-admin';
import {
  scopeAdminCoveredDetailBody,
  scopeAdminDetailBody,
  scopeAdminRowBody,
  scopeCandidatesBody,
} from '../../../../test/fixtures/permission-scope';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ useConsole: vi.fn(), mutate: vi.fn() }));

vi.mock('@ap/ui', async () => {
  const actual = await vi.importActual<typeof import('@ap/ui')>('@ap/ui');
  return { ...actual, ListShell: ({ notice, list }: { notice?: ReactNode; list: ReactNode }) => <main>{notice}{list}</main> };
});
vi.mock('../use-permission-requests-console.js', () => ({
  usePermissionRequestsConsole: mocks.useConsole,
}));
vi.mock('../useDecidePermissionRequest.js', () => ({
  useDecidePermissionRequest: () => ({
    mutate: mocks.mutate,
    isPending: false,
    isSuccess: false,
    error: null,
    reset: vi.fn(),
  }),
}));
vi.mock('../../settings/use-workspace-settings.js', () => ({
  useWorkspaceSettings: () => ({ data: undefined }),
}));
vi.mock('../../../../lib/api/me', () => ({
  useMeBridge: () => ({ data: { actor: { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' } } }),
}));

import { PermissionRequestDetail } from '../permission-request-detail.js';
import { PermissionRequestBatchDetail } from '../permission-request-batch-detail';
import { PermissionRequestsScreen } from '../permission-requests-screen.js';

const SITE_ROW = scopeAdminRowBody('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', 'site', 'SITE-A');
const ROOM_ROW = scopeAdminRowBody('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2', 'site_room', 'SITE-B', 'RB4');

const originalFetch = globalThis.fetch;
beforeEach(() => {
  mocks.mutate.mockReset();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    if (path === '/permission-requests/scope-candidates')
      return new Response(JSON.stringify(scopeCandidatesBody()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    return new Response('not mocked', { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function withClient(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('review console — Site·공정 requests', () => {
  it('rows show the site/room target instead of a Managed System', () => {
    const rows = [SITE_ROW, ROOM_ROW] as AdminPermissionRequestRow[];
    mocks.useConsole.mockReturnValue({
      allRequests: rows,
      visibleRequests: rows,
      activeTab: 'pending',
      selected: null,
      selectedId: null,
      actorNames: {},
      managedSystemNames: {},
      admin: { allowed: true, pending: false, failed: false },
      listQuery: { isPending: false, isError: false, isSuccess: true, error: null },
      handleTabChange: vi.fn(),
      handleSelect: vi.fn(),
      handleClose: vi.fn(),
    });
    render(<PermissionRequestsScreen />);

    expect(screen.getByText('Site SITE-A 전체')).toBeInTheDocument();
    expect(screen.getByText('Site SITE-B · 공정 RB4')).toBeInTheDocument();
    expect(screen.queryByText('전체', { exact: true })).not.toBeInTheDocument();
  });

  it('the drawer shows the target, offers no explicit deny, and narrows a Site to a 공정 of the same site', async () => {
    const user = userEvent.setup();
    withClient(
      <PermissionRequestDetail request={scopeAdminDetailBody(SITE_ROW)} onClose={() => undefined} />,
    );

    expect(screen.getByText('Site SITE-A 전체')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '명시적 거부' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: '승인' }));
    const scope = screen.getByRole('combobox', { name: '승인 범위' });
    expect(scope).toHaveTextContent('Site SITE-A 전체');
    scope.focus();
    await user.keyboard('{Enter}');
    // Same site only (SITE-B/SITE-C rooms are never offered); granted rooms stay grantable to another actor.
    expect(
      (await screen.findAllByRole('option', { name: /SITE-A · 공정/ })).map((o) => o.textContent),
    ).toEqual(['Site SITE-A · 공정 RA1', 'Site SITE-A · 공정 RA2', 'Site SITE-A · 공정 RA3']);
    expect(screen.getAllByRole('option')).toHaveLength(4);
    await user.click(screen.getByRole('option', { name: 'Site SITE-A · 공정 RA2' }));
    await user.click(screen.getByTestId('permission-decision-submit'));

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.mutate.mock.calls[0]?.[0]).toMatchObject({
      action: 'approve',
      grantedScope: { site: 'SITE-A', room: 'RA2' },
    });
    expect(mocks.mutate.mock.calls[0]?.[0]).not.toHaveProperty('grantedManagedSystemId');
  });

  it('a 공정 request approves as requested with no narrowing control', async () => {
    const user = userEvent.setup();
    withClient(
      <PermissionRequestDetail request={scopeAdminDetailBody(ROOM_ROW)} onClose={() => undefined} />,
    );

    expect(screen.getByText('Site SITE-B · 공정 RB4')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: '승인' }));
    expect(screen.queryByRole('combobox', { name: '승인 범위' })).not.toBeInTheDocument();
    await user.click(screen.getByTestId('permission-decision-submit'));

    const args = mocks.mutate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args.action).toBe('approve');
    expect(args).not.toHaveProperty('grantedScope');
    expect(args).not.toHaveProperty('grantedManagedSystemId');
  });

  it.each([
    ['a covering Site grant', { kind: 'site' as const, site: 'SITE-B', room: null }, 'Site SITE-B 전체'],
    ['a covering 공정 grant', { kind: 'site_room' as const, site: 'SITE-B', room: 'RB4' }, 'Site SITE-B · 공정 RB4'],
  ])('the risk review names %s by its Site·공정 target, never «전체»', (_label, held, expected) => {
    withClient(
      <PermissionRequestDetail
        request={scopeAdminCoveredDetailBody(ROOM_ROW, {
          ...held,
          grantId: '99999999-9999-4999-8999-999999999999',
        })}
        onClose={() => undefined}
      />,
    );
    const review = screen.getByTestId('permission-request-risk-review');
    expect(review).toHaveTextContent(`직접 부여 · 현재 직접 부여 범위: ${expected}`);
    expect(review).not.toHaveTextContent('현재 직접 부여 범위: 전체');
  });

  it('never offers deny for scope.read even if the server lists it', () => {
    const detail = { ...scopeAdminDetailBody(ROOM_ROW), allowed_actions: ['approve', 'reject', 'deny'] as const };
    withClient(
      <PermissionRequestDetail
        request={{ ...detail, allowed_actions: [...detail.allowed_actions] }}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByRole('radio', { name: '거절' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '명시적 거부' })).not.toBeInTheDocument();
  });
});

const APPROVAL_REASON = '검토를 마쳤습니다.';
const APPROVAL_SCOPE_FAILURE = 'Site·공정 후보를 불러오지 못했습니다.';
const PICK_DECISION = '결정을 선택하세요';

function withoutSite(detail: ReturnType<typeof scopeAdminDetailBody>) {
  return {
    ...detail,
    approval_scope_candidates: [],
    allowed_actions: detail.allowed_actions.filter(action => action !== 'approve'),
  };
}

async function openSiteApproval(narrow: boolean) {
  const detail = scopeAdminDetailBody(SITE_ROW);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (request: typeof detail) => (
    <QueryClientProvider client={client}>
      <PermissionRequestDetail request={request} onClose={() => undefined} />
    </QueryClientProvider>
  );
  const view = render(wrap(detail));
  const user = userEvent.setup();
  await user.click(screen.getByRole('radio', { name: '승인' }));
  const scope = screen.getByRole('combobox', { name: '승인 범위' });
  const reason = screen.getByRole('textbox', { name: /사유/ });
  fireEvent.change(reason, { target: { value: APPROVAL_REASON } });
  if (narrow) {
    scope.focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('option', { name: 'Site SITE-A · 공정 RA2' }));
  }
  const submit = screen.getByTestId('permission-decision-submit');
  expect(submit).toBeEnabled();
  return {
    client, submit, scope, reason, user,
    dropSite: () => view.rerender(wrap(withoutSite(detail))),
    restoreSite: () => view.rerender(wrap(detail)),
    dropCandidates: () => view.rerender(wrap({ ...detail, approval_scope_candidates: [] })),
  };
}

it.each([
  ['failed read', APPROVAL_SCOPE_FAILURE, 'Site SITE-A · 공정 RA2'],
  ['room removed', '공정을 선택하세요.', '공정 선택'],
] as const)('holds a narrowed approval after %s', async (change, notice, choice) => {
  const { client, submit, scope, reason, user } = await openSiteApproval(true);
  const sites = scopeCandidatesBody().sites.map(site => ({ ...site, rooms: site.rooms.filter(room => room.room !== 'RA2') }));
  vi.mocked(fetch).mockResolvedValueOnce(change === 'failed read'
    ? new Response('{}', { status: 500 })
    : Response.json({ sites }));
  await act(async () => { await client.invalidateQueries({ queryKey: permissionScopeCandidatesKey }); });
  await waitFor(() => expect(scope).toHaveTextContent(choice));
  if (change === 'failed read') expect(await screen.findByRole('alert')).toHaveTextContent(notice);
  await user.click(submit);
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(submit).toBeDisabled();
  expect(submit).toHaveAccessibleDescription(notice);
  expect(screen.getByText(notice, { selector: 'span' })).toBeVisible();
  expect(reason).toHaveValue(APPROVAL_REASON);
  if (change === 'failed read') {
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(scope).toHaveTextContent(choice);
  }
});

it('holds a narrowed approval after Site removed from the detail', async () => {
  const { submit, scope, reason, user, dropSite } = await openSiteApproval(true);
  scope.focus();
  dropSite();
  // Run the review's write sequence if the old scope picker survives.
  if (scope.isConnected) {
    await user.keyboard('{Enter}');
    const wholeSite = screen.queryByRole('option', { name: 'Site SITE-A 전체' });
    if (wholeSite) await user.click(wholeSite);
    else await user.keyboard('{Escape}');
  } else {
    await waitFor(() => expect(screen.getByTestId('permission-decision-section')).toHaveFocus());
  }
  await user.click(submit);
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(screen.queryByRole('radio', { name: '승인' })).not.toBeInTheDocument();
  expect(scope).not.toBeInTheDocument();
  expect(screen.queryByTestId('permission-approval-expiration')).not.toBeInTheDocument();
  expect(submit).toBeDisabled();
  expect(submit).toHaveAccessibleName(PICK_DECISION);
  expect(reason).toHaveValue(APPROVAL_REASON);

  for (const name of ['거절', '추가 정보 요청']) {
    await user.click(screen.getByRole('radio', { name }));
    await user.clear(reason);
    await user.click(submit);
  }
  expect(mocks.mutate).not.toHaveBeenCalled();
});

it('asks for the decision again when a withdrawn approval is offered again', async () => {
  const { reason, submit, user, dropSite, restoreSite } = await openSiteApproval(true);
  reason.focus();
  dropSite();
  expect(reason).toHaveFocus();
  restoreSite();
  const approve = screen.getByRole('radio', { name: '승인' });
  expect(approve).not.toBeChecked();
  await user.click(submit);
  expect(submit).toBeDisabled();
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(reason).toHaveValue(APPROVAL_REASON);

  await user.click(approve);
  expect(screen.getByRole('combobox', { name: '승인 범위' })).toHaveTextContent('Site SITE-A · 공정 RA2');
  await user.click(submit);
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    action: 'approve',
    reason: APPROVAL_REASON,
    grantedScope: { site: 'SITE-A', room: 'RA2' },
  }));
});

it.each([false, true])('blocks Site approval with no detail candidate (narrowed: %s)', async narrow => {
  const { submit, scope, user, dropCandidates } = await openSiteApproval(narrow);
  dropCandidates();
  if (scope.isConnected) {
    scope.focus();
    await user.keyboard('{Enter}');
    const wholeSite = screen.queryByRole('option', { name: 'Site SITE-A 전체' });
    if (wholeSite) await user.click(wholeSite);
    else await user.keyboard('{Escape}');
    expect(wholeSite === null).toBe(true);
  }
  await user.click(submit);
  expect(submit).toBeDisabled();
  expect(mocks.mutate).not.toHaveBeenCalled();
});

it('only submits the batch approval while current rows offer it and sends the current approvable IDs', async () => {
  const batch = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const rows = [SITE_ROW, ROOM_ROW].map(row => ({ ...row, batch_id: batch }));
  const items = rows.map(scopeAdminDetailBody);
  const [first, second] = items;
  if (!first || !second) throw new Error('Expected two batch details');
  vi.mocked(fetch).mockImplementation(async input => {
    const item = items.find(detail => String(input).endsWith(detail.id));
    return item ? Response.json(item) : new Response('not mocked', { status: 500 });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PermissionRequestBatchDetail membershipConfirmed rows={rows} id={batch} managedSystemNames={{}} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: '승인' }));
  const submit = screen.getByTestId('permission-decision-submit');
  const reason = screen.getByRole('textbox', { name: /사유/ });
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  act(() => {
    for (const item of items) client.setQueryData(permissionRequestAdminDetailKey(item.id), withoutSite(item));
  });
  await waitFor(() => expect(screen.queryByRole('radio', { name: '승인' })).not.toBeInTheDocument());
  await user.click(submit);
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  expect(submit).toBeDisabled();
  expect(submit).toHaveAccessibleName(PICK_DECISION);
  act(() => { client.setQueryData(permissionRequestAdminDetailKey(second.id), second); });
  const offered = await screen.findByRole('radio', { name: '승인' });
  expect(offered).not.toBeChecked();
  await user.click(offered);
  expect(screen.getAllByRole('checkbox').filter(box => box.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  fireEvent.change(reason, { target: { value: APPROVAL_REASON } });
  await user.click(submit);
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    action: 'approve',
    reason: APPROVAL_REASON,
    batch: expect.objectContaining({ approveIds: [second.id] }),
  }));
});

it('asks before closing when only the checked rows of a batch were edited and the approval is withdrawn', async () => {
  const batch = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const rows = [SITE_ROW, ROOM_ROW].map(row => ({ ...row, batch_id: batch }));
  const items = rows.map(scopeAdminDetailBody);
  vi.mocked(fetch).mockImplementation(async input => {
    const item = items.find(detail => String(input).endsWith(detail.id));
    return item ? Response.json(item) : new Response('not mocked', { status: 500 });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <PermissionRequestBatchDetail membershipConfirmed rows={rows} id={batch} managedSystemNames={{}} onClose={onClose} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: '승인' }));
  const [firstRow] = screen.getAllByRole('checkbox');
  if (!firstRow) throw new Error('Expected two batch rows');
  await user.click(firstRow);
  act(() => {
    for (const item of items) client.setQueryData(permissionRequestAdminDetailKey(item.id), withoutSite(item));
  });
  await waitFor(() => expect(screen.queryByRole('radio', { name: '승인' })).not.toBeInTheDocument());
  await user.click(screen.getByRole('button', { name: '패널 닫기' }));
  expect(onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '계속 작성' }));
  act(() => {
    for (const item of items) client.setQueryData(permissionRequestAdminDetailKey(item.id), item);
  });
  await user.click(await screen.findByRole('radio', { name: '승인' }));
  expect(screen.getAllByRole('checkbox').map(box => box.getAttribute('aria-checked'))).toEqual(['false', 'true']);
});

it('approves the whole requested Site when the narrowing-options read fails', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 500 }));
  const { submit, scope, reason, user } = await openSiteApproval(false);
  expect(await screen.findByText(APPROVAL_SCOPE_FAILURE)).toBeVisible();
  expect(scope).toHaveTextContent('Site SITE-A 전체');
  expect(submit).toBeEnabled();
  expect(reason).toHaveValue(APPROVAL_REASON);
  await user.click(submit);
  expect(mocks.mutate).toHaveBeenCalledTimes(1);
  expect(mocks.mutate.mock.calls[0]?.[0]).toMatchObject({ action: 'approve', reason: APPROVAL_REASON });
  expect(mocks.mutate.mock.calls[0]?.[0]).not.toHaveProperty('grantedScope');
});

describe('review console — requests for a capability the bundle no longer declares (ADR-0157 decision 7)', () => {
  const declaredRow = (id: string, inDeclarations: boolean) => ({
    ...scopeAdminRowBody(id, 'site', 'SITE-A'),
    requested_capability: 'ext.widget.annotate',
    requested_scope_kind: undefined,
    requested_scope_site: undefined,
    requested_scope_room: undefined,
    in_declarations: inDeclarations,
  });

  it('the queue row of an undeclared request carries «선언에 없음»; a declared one does not', () => {
    const orphan = declaredRow('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3', false);
    const current = declaredRow('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4', true);
    const rows = [orphan, current] as unknown as AdminPermissionRequestRow[];
    mocks.useConsole.mockReturnValue({
      allRequests: rows,
      visibleRequests: rows,
      activeTab: 'pending',
      selected: null,
      selectedId: null,
      actorNames: {},
      managedSystemNames: {},
      admin: { allowed: true, pending: false, failed: false },
      listQuery: { isPending: false, isError: false, isSuccess: true, error: null },
      handleTabChange: vi.fn(),
      handleSelect: vi.fn(),
      handleClose: vi.fn(),
    });
    render(<PermissionRequestsScreen />);

    expect(screen.getAllByText('선언에 없음')).toHaveLength(1);
  });

  it('distinguishes permissions with the same name in the review list', () => {
    const capabilities = ['ext.sample.edit', 'ext.sample.note'];
    const rows = capabilities.map((capability, index) => ({
      ...declaredRow(`eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee${index}`, true),
      requested_capability: capability,
    }));
    mocks.useConsole.mockReturnValue({
      allRequests: rows,
      visibleRequests: rows,
      activeTab: 'pending',
      selected: null,
      selectedId: null,
      actorNames: {},
      managedSystemNames: {},
      admin: { allowed: true, pending: false, failed: false },
      listQuery: { isPending: false, isError: false, isSuccess: true, error: null },
      handleTabChange: vi.fn(),
      handleSelect: vi.fn(),
      handleClose: vi.fn(),
    });
    const client = new QueryClient();
    client.setQueryData(declaredCapabilitiesKey, capabilities.map(id => ({ id, display_name: '샘플 기준 수정' })));
    render(<QueryClientProvider client={client}><PermissionRequestsScreen /></QueryClientProvider>);

    for (const id of capabilities) {
      const label = `샘플 기준 수정 (${id})`;
      expect(screen.getByText(label)).toHaveAttribute('title', label);
    }
  });

  it('the drawer of an undeclared request shows «선언에 없음» beside the id and offers only rejection', () => {
    const detail = scopeAdminDetailBody(scopeAdminRowBody('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3', 'site', 'SITE-A'));
    const { requested_scope_kind: _k, requested_scope_site: _s, requested_scope_room: _r, ...rest } = detail;
    withClient(
      <PermissionRequestDetail
        request={{
          ...rest,
          requested_capability: 'ext.widget.annotate',
          in_declarations: false,
          effective_access: {
            decision: { allow: false, reason: 'no_grant', requestable: null },
            scope: { kind: 'scoped', managed_system_ids: [] },
            expires_at: null,
            granted_managed_system_id: null,
          },
          approval_scope_candidates: [],
          risk_indicators: [],
          allowed_actions: ['reject'],
        }}
        onClose={() => undefined}
      />,
    );

    expect(screen.getByText('선언에 없음')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '거절' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '승인' })).not.toBeInTheDocument();
  });
});
