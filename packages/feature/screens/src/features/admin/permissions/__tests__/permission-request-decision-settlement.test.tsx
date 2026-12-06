import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { configureApiClient } from '../../../../lib/api/client';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { adminDetailFixture } from '../../../../test/permission-details';
import { PermissionRequestDecisionForm } from '../permission-request-decision-form';

afterEach(() => {
  vi.unstubAllGlobals();
  configureApiClient({ basePath: '' });
});

it('releases the still-mounted decision form after a failed submission crosses a loss and reapproval', async () => {
  const request = adminDetailFixture({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    requester_actor_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    requested_capability: 'workspace.read',
    requested_managed_system_id: null,
    status: 'pending',
    revision: 1,
    requested_expiration: null,
    reason: '업무 조회',
    created_at: '2026-11-17T00:00:00.000Z',
  });
  let releaseFailure!: (response: Response) => void;
  const failure = new Promise<Response>(resolve => { releaseFailure = resolve; });
  const failedResponse = () => Response.json({ code: 'internal.unexpected', message: 'offline' }, { status: 500 });
  const decide = vi.fn(async () => failedResponse()).mockImplementationOnce(() => failure);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith(`/permissions/requests/${request.id}/reject`) && init?.method === 'POST') {
      return decide();
    }
    return failedResponse();
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const adminKey = permissionCheckQueryKey({ capability: 'workspace.admin' });
  const approved = { state: 'approved', decision: { allow: true } };
  client.setQueryData(adminKey, approved);
  const reviewed = vi.fn();
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <PermissionRequestDecisionForm request={request} onReviewCompleted={reviewed} />
    </QueryClientProvider>,
  );
  try {
    fireEvent.click(screen.getByRole('radio', { name: '거절' }));
    fireEvent.change(screen.getByLabelText(/^사유/), { target: { value: '요청 범위 검토' } });
    const submit = screen.getByTestId('permission-decision-submit');
    fireEvent.click(submit);
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();

    await act(async () => {
      client.setQueryData(adminKey, { state: 'blocked_non_requestable', decision: { allow: false } });
      client.setQueryData(adminKey, approved);
      releaseFailure(failedResponse());
    });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(screen.getByTestId('permission-decision-submit')).toBe(submit);
    expect(reviewed).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(2));
  } finally {
    releaseFailure(failedResponse());
    unmount();
    client.clear();
  }
});
