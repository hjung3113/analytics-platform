import { act, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { readAdminList } from '../../../../lib/api/admin-read-denial';
import { ApiError } from '../../../../lib/api/types';
import { PERMISSION_REVIEW_TEXT } from '../../../../lib/copy/admin-permissions';
import { adminDetailFixture } from '../../../../test/permission-details';
import { permissionRequestsReviewKey } from '../useDecidePermissionRequest';
import { PermissionRequestsScreen } from '../permission-requests-screen';

const state = vi.hoisted(() => ({
  rows: [] as import('@ap/feature-shared').PermissionRequestAdminDetail[],
  failure: null as Error | null,
  hang: false,
  adminAllowed: true,
  focus: '',
}));
vi.mock('../../../../lib/host/useHostSearchWriter', () => ({ useHostSearchWriter: () => { const [search, write] = useState({ selected: state.focus, tab: 'all' }); return { search, write }; } }));
vi.mock('../../../../lib/api/permission-reads', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-reads')>()),
  fetchPermissionCheckViaClient: async () => ({ state: state.adminAllowed ? 'approved' : 'blocked_non_requestable', decision: { allow: state.adminAllowed } }),
  fetchPermissionRequestsAllViaClient: async () => {
    if (state.hang) return new Promise<never>(() => {});
    if (state.failure) throw state.failure;
    return { requests: state.rows };
  },
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({ useWorkspaceActors: () => ({ actors: [] }) }));
vi.mock('../../../../lib/cross-system/useManagedSystemNames', () => ({ managedSystemsCatalogQuery: () => ({ queryKey: ['test-systems'], queryFn: async () => ({ items: [] }) }) }));
vi.mock('../permission-request-batch-detail', () => ({ PermissionRequestBatchDetail: ({ id }: { id: string }) => <output data-testid="batch-detail" data-batch={id} /> }));
vi.mock('@ap/ui', async importOriginal => ({ ...(await importOriginal<typeof import('@ap/ui')>()), ListShell: ({ notice, list, tabs, detailPanel }: { notice?: ReactNode; list: ReactNode; tabs: ReactNode; detailPanel: ReactNode }) => <main>{tabs}<section data-testid="review-list">{notice}{list}</section>{detailPanel}</main> }));
afterEach(() => { state.failure = null; state.hang = false; state.adminAllowed = true; vi.clearAllMocks(); });

const batchId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const row = adminDetailFixture({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0', requester_actor_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', requested_capability: 'workspace.read', requested_managed_system_id: null, status: 'pending', revision: 1, requested_expiration: null, reason: '업무 조회', created_at: '2026-11-17T00:00:00.000Z', batch_id: batchId, permission_group: { id: batchId, name: '업무 조회' } });

it('a 403 refresh hides the review list and the selected detail until an authorized read succeeds (#3323)', async () => {
  state.rows = [row];
  state.focus = row.id;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PermissionRequestsScreen autoSelect={false} /></QueryClientProvider>);
  expect(await screen.findByTestId('batch-detail')).toHaveAttribute('data-batch', batchId);
  const list = screen.getByTestId('review-list');
  expect(within(list).getByText(/권한 그룹 «업무 조회»/)).toBeInTheDocument();

  state.adminAllowed = false;
  state.failure = new ApiError(403, { code: 'permission.denied', message: 'denied' });
  await act(() => client.refetchQueries({ queryKey: permissionRequestsReviewKey }));

  await waitFor(() => expect(within(list).queryByText(/권한 그룹 «업무 조회»/)).not.toBeInTheDocument());
  expect(screen.queryByTestId('batch-detail')).not.toBeInTheDocument();
  expect(within(list).getByText(PERMISSION_REVIEW_TEXT.denied.ko)).toBeInTheDocument();

  state.failure = new Error('review list unavailable');
  await act(() => client.refetchQueries({ queryKey: permissionRequestsReviewKey }));

  expect(within(list).getByText(PERMISSION_REVIEW_TEXT.denied.ko)).toBeInTheDocument();
  expect(within(list).queryByText(/권한 그룹 «업무 조회»/)).not.toBeInTheDocument();
  expect(screen.queryByTestId('batch-detail')).not.toBeInTheDocument();

  state.adminAllowed = true;
  state.failure = null;
  await act(() => client.refetchQueries({ predicate: q => ['permission-check', 'permission-requests'].includes(String(q.queryKey[0])) }));

  expect(await screen.findByTestId('batch-detail')).toHaveAttribute('data-batch', batchId);
  expect(within(list).queryByText(PERMISSION_REVIEW_TEXT.denied.ko)).not.toBeInTheDocument();
});

it('shows no status counts while another admin list read is denied (#3323)', async () => {
  state.rows = [row];
  state.focus = '';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(permissionRequestsReviewKey, { requests: [row], count: 1 });
  state.adminAllowed = false;
  await expect(
    readAdminList(client, ['permission-grants', 'admin'], () => Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' }))),
  ).rejects.toBeInstanceOf(ApiError);
  state.hang = true;
  render(<QueryClientProvider client={client}><PermissionRequestsScreen autoSelect={false} /></QueryClientProvider>);

  expect(await screen.findByText(PERMISSION_REVIEW_TEXT.denied.ko)).toBeInTheDocument();
  for (const tab of screen.getAllByRole('tab')) expect(tab.textContent).not.toMatch(/\d/);
});

it('uses the danger label token for the review list denial', async () => {
  state.focus = '';
  state.failure = new ApiError(403, { code: 'permission.denied', message: 'denied' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PermissionRequestsScreen autoSelect={false} /></QueryClientProvider>);

  expect(await screen.findByText(PERMISSION_REVIEW_TEXT.denied.ko)).toHaveClass('text-text-danger-label');
});
