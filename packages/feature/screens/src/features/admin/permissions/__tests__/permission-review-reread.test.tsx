import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { permissionRequestAdminDetailKey } from '../../../../lib/api/permission-requests';
import { ApiError } from '../../../../lib/api/types';
import { HostSeamProvider } from '../../../../lib/host/host-seam';
import { adminDetailFixture } from '../../../../test/permission-details';
import { PermissionRequestBatchDetail } from '../permission-request-batch-detail';
import { SelectedPermissionRequestDetail } from '../selected-permission-request-detail';

const fetchDetail = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/permission-admin', async (original) => ({
  ...await original<typeof import('../../../../lib/api/permission-admin')>(),
  fetchPermissionRequestAdminDetail: fetchDetail,
}));

const batchId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const rows = ['workspace.read', 'finding.read'].map((capability, index) => ({
  id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
  requester_actor_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  requested_capability: capability,
  requested_managed_system_id: null,
  status: 'pending' as const,
  revision: 1,
  requested_expiration: null,
  reason: '업무 조회',
  created_at: '2026-11-17T00:00:00.000Z',
  batch_id: batchId,
}));
const [first, second] = rows;
if (!first || !second) throw new Error('Expected two review members');

it.each([
  { kind: 'single', lang: 'ko', reject: '거절', approve: '승인', retryLabel: '다시 시도' },
  { kind: 'batch', lang: 'ko', reject: '거절', approve: '승인', retryLabel: '다시 시도' },
  { kind: 'batch', lang: 'en', reject: 'Reject', approve: 'Approve', retryLabel: 'Try again' },
] as const)('keeps the $kind review draft ($lang) during a failed read, then withdraws a refused answer', async ({ kind, lang, reject, approve, retryLabel }) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  retireRefusedAnswers(client);
  const target = kind === 'single' ? first : second;
  let status = 200;
  fetchDetail.mockImplementation(async (id: string) => {
    if (id === target.id && status !== 200) {
      throw new ApiError(status, { code: status === 403 ? 'permission.denied' : 'internal.unexpected', message: 'read failed' });
    }
    const row = rows.find(row => row.id === id);
    if (!row) throw new Error('Unexpected review member');
    return adminDetailFixture(row);
  });
  const props = { actorNames: {}, managedSystemNames: {}, onClose: vi.fn() };
  render(<QueryClientProvider client={client}>
    <HostSeamProvider value={{ lang, canLink: () => false, Link: ({ children }) => children, notifyError: vi.fn(), notifySuccess: vi.fn(), notify: () => 'notice', dismiss: vi.fn() }}>
      {kind === 'single' ? <SelectedPermissionRequestDetail id={first.id} {...props} /> : <PermissionRequestBatchDetail membershipConfirmed id={batchId} rows={rows} {...props} />}
    </HostSeamProvider>
  </QueryClientProvider>);

  fireEvent.click(await screen.findByRole('radio', { name: reject }));
  const draft = screen.getByRole('textbox');
  fireEvent.change(draft, { target: { value: '검토 사유 초안' } });
  const submit = screen.getByTestId('permission-decision-submit');
  expect(submit).toBeEnabled();

  const reread = () => client.invalidateQueries({ queryKey: permissionRequestAdminDetailKey(target.id) });
  status = 503;
  await act(reread);
  const retry = await screen.findByRole('button', { name: retryLabel });
  expect(screen.getByText('업무 조회')).toBeVisible();
  expect(draft).toBeInTheDocument();
  expect(draft).toHaveValue('검토 사유 초안');
  expect(submit).toBeDisabled();
  expect(screen.getByRole('radio', { name: approve })).toBeDisabled();

  status = 200;
  fireEvent.click(retry);
  await waitFor(() => expect(submit).toBeEnabled());
  expect(draft).toHaveValue('검토 사유 초안');

  status = 403;
  await act(reread);
  await waitFor(() => expect(draft).not.toBeInTheDocument());
  expect(screen.queryByText('업무 조회')).not.toBeInTheDocument();
  expect(client.getQueryData(permissionRequestAdminDetailKey(target.id))).toBeUndefined();
});
