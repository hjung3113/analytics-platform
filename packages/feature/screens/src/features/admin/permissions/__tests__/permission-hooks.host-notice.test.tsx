import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const permissionApi = vi.hoisted(() => ({
  createDirectPermissionGrant: vi.fn(),
  revokePermission: vi.fn(),
  fetchPermissionGrants: vi.fn(),
}));

vi.mock('../../../../lib/api/permission-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-admin')>()),
  ...permissionApi,
}));

import { writeAdminList } from '../../../../lib/api/admin-read-denial';
import { errorMapper, mapUnknownError } from '../../../../lib/api/errorMapper';
import { ApiError } from '../../../../lib/api/types';
import { ADMIN_PERMISSIONS_COPY } from '../../../../lib/copy/admin-permissions';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import type { DirectPermissionGrant, PermissionGrantAdminItem } from '@ap/feature-shared';
import { useDirectPermissionGrant } from '../useDirectPermissionGrant';
import { carryReturnedGrant, permissionGrantsListQuery, useRevokePermission } from '../useRevokePermission';
import { WORKSPACE_ADMIN_CHECK_KEY, approveWorkspaceAdmin } from '../../../../test/workspace-admin';

const grantResult = { id: 'grant-1' } as PermissionGrantAdminItem;
const grantBody = {
  actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  capability: 'voc.read',
  managed_system_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  reason: 'approved for operations',
} as DirectPermissionGrant;
const failure = new ApiError(409, {
  code: 'conflict.permission_not_active',
  message: 'permission is not active',
});
const notify = vi.fn(() => 'notice-1');
const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  notify,
  dismiss: () => {},
};

function approvedClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  approveWorkspaceAdmin(client);
  return client;
}

function wrapper({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider
      client={approvedClient()}
    >
      <HostSeamProvider value={seam}>{children}</HostSeamProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  notify.mockReset().mockReturnValue('notice-1');
  permissionApi.createDirectPermissionGrant.mockReset();
  permissionApi.revokePermission.mockReset();
});

describe('permission hooks notify through HostSeam', () => {
  it('notifies on direct grant success and error', async () => {
    const cacheReturnedGrant = vi.fn();
    const { result, rerender } = renderHook(() => useDirectPermissionGrant(cacheReturnedGrant), {
      wrapper,
    });
    permissionApi.createDirectPermissionGrant.mockResolvedValueOnce(grantResult);

    await act(async () => {
      await result.current.mutateAsync({ body: grantBody, idempotencyKey: 'grant-key' });
    });
    expect(notify).toHaveBeenLastCalledWith({
      tone: 'success',
      message: ADMIN_PERMISSIONS_COPY.directGrant.success,
    });
    expect(cacheReturnedGrant).toHaveBeenCalledWith(grantResult);

    notify.mockClear();
    permissionApi.createDirectPermissionGrant.mockRejectedValueOnce(failure);
    rerender();
    await act(async () => {
      await expect(
        result.current.mutateAsync({ body: grantBody, idempotencyKey: 'grant-key' }),
      ).rejects.toBe(failure);
    });
    expect(notify).toHaveBeenCalledWith({
      tone: 'error',
      message: mapUnknownError(failure).message,
    });
  });

  it('notifies on permission revoke success and error', async () => {
    const { result, rerender } = renderHook(() => useRevokePermission(), { wrapper });
    permissionApi.revokePermission.mockResolvedValueOnce({});

    await act(async () => {
      await result.current.mutateAsync({
        kind: 'grants',
        id: 'grant-1',
        reason: 'no longer needed',
        idempotencyKey: 'revoke-key',
      });
    });
    expect(notify).toHaveBeenLastCalledWith({
      tone: 'success',
      message: ADMIN_PERMISSIONS_COPY.revokeSuccess,
    });

    notify.mockClear();
    permissionApi.revokePermission.mockRejectedValueOnce(failure);
    rerender();
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          kind: 'grants',
          id: 'grant-1',
          reason: 'no longer needed',
          idempotencyKey: 'revoke-key',
        }),
      ).rejects.toBe(failure);
    });
    expect(notify).toHaveBeenCalledWith({
      tone: 'error',
      message: errorMapper(failure.envelope).message,
    });
  });
});

describe('returned grant carry (#3305 R1)', () => {
  const returned = { id: 'grant-1', expires_at: null } as PermissionGrantAdminItem;
  function withClient(client: QueryClient) {
    return function Wrapper({ children }: PropsWithChildren) {
      return (
        <QueryClientProvider client={client}>
          <HostSeamProvider value={seam}>{children}</HostSeamProvider>
        </QueryClientProvider>
      );
    };
  }

  it('a local grant update preserves the list read failure', async () => {
    const client = approvedClient();
    const query = permissionGrantsListQuery(client);
    permissionApi.fetchPermissionGrants.mockResolvedValueOnce([returned]);
    await client.fetchQuery(query);
    const failedRead = new ApiError(503, { code: 'internal.unexpected', message: 'read failed' });
    permissionApi.fetchPermissionGrants.mockRejectedValueOnce(failedRead);
    await expect(client.fetchQuery(query)).rejects.toBe(failedRead);

    const next = { ...returned, id: 'grant-2' };
    writeAdminList<PermissionGrantAdminItem[]>(client, query.queryKey, current => [...(current ?? []), next]);
    expect(client.getQueryState(query.queryKey)).toMatchObject({
      status: 'error',
      error: failedRead,
      data: [returned, next],
    });
  });

  it('a revoke drops the carried copy even when the screen callback only updates its list (C5)', async () => {
    const client = approvedClient();
    carryReturnedGrant(client, returned);
    const { result } = renderHook(() => useRevokePermission(() => undefined), { wrapper: withClient(client) });
    permissionApi.revokePermission.mockResolvedValueOnce({ id: 'grant-1' });
    await act(async () => {
      await result.current.mutateAsync({ kind: 'grants', id: 'grant-1', reason: 'done', idempotencyKey: 'k' });
    });
    const query = permissionGrantsListQuery(client);
    permissionApi.fetchPermissionGrants.mockResolvedValueOnce([]);
    await expect(client.fetchQuery(query)).resolves.toEqual([]);
  });

  it('a direct grant answered after a session reset does not carry its row into the next session (C2)', async () => {
    const client = approvedClient();
    const cacheReturnedGrant = vi.fn();
    const { result } = renderHook(() => useDirectPermissionGrant(cacheReturnedGrant), { wrapper: withClient(client) });
    let answer!: (item: PermissionGrantAdminItem) => void;
    permissionApi.createDirectPermissionGrant.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.mutateAsync({ body: grantBody, idempotencyKey: 'grant-key' }); });
    await vi.waitFor(() => expect(permissionApi.createDirectPermissionGrant).toHaveBeenCalled());
    client.clear();
    await act(async () => { answer(returned); await pending; });
    expect(cacheReturnedGrant).not.toHaveBeenCalled();
  });

  it('ignores a grant acknowledgement released after a confirmed loss and reapproval', async () => {
    const client = approvedClient();
    const adminKey = WORKSPACE_ADMIN_CHECK_KEY;
    const approval = client.getQueryData(adminKey);
    const cacheReturnedGrant = vi.fn();
    const { result } = renderHook(() => useDirectPermissionGrant(cacheReturnedGrant), { wrapper: withClient(client) });
    let answer!: (item: PermissionGrantAdminItem) => void;
    permissionApi.createDirectPermissionGrant.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.mutateAsync({ body: grantBody, idempotencyKey: 'grant-key' }); });
    await vi.waitFor(() => expect(permissionApi.createDirectPermissionGrant).toHaveBeenCalled());
    client.setQueryData(adminKey, { state: 'blocked_non_requestable', decision: { allow: false } });
    client.setQueryData(adminKey, approval);
    await act(async () => { answer(returned); await pending; });
    expect(cacheReturnedGrant).not.toHaveBeenCalled();
  });

  it('drops a carried grant after confirmed loss even if the next approval is identical', async () => {
    const client = approvedClient();
    const adminKey = WORKSPACE_ADMIN_CHECK_KEY;
    const approval = client.getQueryData(adminKey);
    carryReturnedGrant(client, returned);
    client.getQueryCache().find({ queryKey: adminKey })?.setOptions({ structuralSharing: false });
    client.setQueryData(adminKey, { state: 'blocked_non_requestable', decision: { allow: false } });
    client.setQueryData(adminKey, approval);
    permissionApi.fetchPermissionGrants.mockResolvedValueOnce([]);
    await expect(client.fetchQuery(permissionGrantsListQuery(client))).resolves.toEqual([]);
  });

  it('keeps a returned grant past the default cache lifetime of an earlier list read (C7, R2)', async () => {
    vi.useFakeTimers();
    try {
      const client = approvedClient();
      permissionApi.fetchPermissionGrants.mockResolvedValue([]);
      await client.fetchQuery(permissionGrantsListQuery(client));
      client.removeQueries({ queryKey: ['permission-grants', 'admin'] });
      vi.advanceTimersByTime(5 * 60 * 1000 - 1000);
      carryReturnedGrant(client, returned);
      vi.advanceTimersByTime(2000);
      const adminKey = WORKSPACE_ADMIN_CHECK_KEY;
      expect(client.getQueryState(adminKey)).toBeUndefined();
      await client.fetchQuery({ queryKey: adminKey, queryFn: async () => ({ state: 'approved', decision: { allow: true } }) });
      await expect(client.fetchQuery(permissionGrantsListQuery(client))).resolves.toEqual([{ ...returned, awaitingListRead: true }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
