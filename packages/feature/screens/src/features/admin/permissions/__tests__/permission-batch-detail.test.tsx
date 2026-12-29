import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { adminDetailFixture } from '../../../../test/permission-details';
import { PermissionRequestBatchDetail } from '../permission-request-batch-detail';

const state = vi.hoisted(() => ({
  details: [] as import('@ap/feature-shared').PermissionRequestAdminDetail[],
  failIds: new Set<string>(),
}));
vi.mock('../../../../lib/api/permission-admin', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-admin')>()),
  fetchPermissionRequestAdminDetail: async (id: string) => {
    if (state.failIds.has(id)) throw new Error('temporary failure');
    return state.details.find(item => item.id === id);
  },
}));
vi.mock('../permission-request-detail', () => ({ PermissionRequestDetail: ({ request }: { request: { allowed_actions: string[] } }) => <output>{request.allowed_actions.join(',')}</output> }));

it('keeps approval available when a held member cannot be approved', async () => {
  state.failIds.clear();
  const rows = ['workspace.read', 'finding.read'].map((capability, index) => ({ id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`, requester_actor_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', requested_capability: capability, requested_managed_system_id: null, status: 'pending' as const, revision: 1, requested_expiration: null, reason: '업무 조회', created_at: '2026-11-17T00:00:00.000Z' }));
  state.details = rows.map((row, index) => adminDetailFixture(row, false, 'allowed', index === 0 ? { allowed_actions: ['reject', 'need_more_info'], effective_access: { decision: { allow: true, via: 'role' }, scope: { kind: 'all' }, expires_at: null, granted_managed_system_id: null } } : {}));
  render(<QueryClientProvider client={new QueryClient()}><PermissionRequestBatchDetail rows={rows} id="dddddddd-dddd-4ddd-8ddd-dddddddddddd" managedSystemNames={{}} onClose={vi.fn()} /></QueryClientProvider>);
  expect(await screen.findByText(/reject,need_more_info,approve/)).toBeInTheDocument();
});

it('closes the batch decision form when one row fails a reread alongside a successful sibling', async () => {
  state.failIds.clear();
  const rows = ['workspace.read', 'finding.read'].map((capability, index) => ({ id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`, requester_actor_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', requested_capability: capability, requested_managed_system_id: null, status: 'pending' as const, revision: 1, requested_expiration: null, reason: '업무 조회', created_at: '2026-11-17T00:00:00.000Z' }));
  state.details = rows.map(row => adminDetailFixture(row, false, 'allowed', {}));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PermissionRequestBatchDetail rows={rows} id="dddddddd-dddd-4ddd-8ddd-dddddddddddd" managedSystemNames={{}} onClose={vi.fn()} /></QueryClientProvider>);
  expect(await screen.findByText(/approve/)).toBeInTheDocument();

  state.failIds.add(rows[1]?.id ?? '');
  await act(async () => {
    await client.invalidateQueries();
  });
  await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.queryByText(/approve/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /다시 확인/ })).toBeInTheDocument();
});
