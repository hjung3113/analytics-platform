import type { NotificationDto } from '@ap/feature-shared';
import { type Query, type QueryClient, type QueryKey, type QueryState, type Updater } from '@tanstack/react-query';

import { permissionCheckQueryKey, usePermissionCheckBridge } from '../cross-system/usePermissionCheckBridge';
import type { PermissionCheckResponse } from './permission-reads';
import { ApiError } from './types';

const workspaceAdmin = { capability: 'workspace.admin' };
const adminKey = permissionCheckQueryKey(workspaceAdmin);
const adminQueryFilter = { queryKey: adminKey, exact: true };

function isAdminApproved(check: Pick<QueryState<PermissionCheckResponse>, 'status' | 'data'> | undefined) {
  return check?.status === 'success' && check.data?.state === 'approved';
}

export function useWorkspaceAdmin({ enabled = true }: { enabled?: boolean } = {}) {
  const check = usePermissionCheckBridge(workspaceAdmin, { enabled });
  return {
    allowed: isAdminApproved(check),
    pending: check.isPending,
    failed: check.isError,
    refetch: check.refetch,
  };
}

export function canReadAdminLists(client: QueryClient): boolean {
  return isAdminApproved(client.getQueryState<PermissionCheckResponse>(adminKey));
}

// The query itself belongs to the current session. Clearing the cache replaces it.
export function adminSessionQuery(client: QueryClient) {
  return client.getQueryCache().find(adminQueryFilter);
}

function recheckAdmin(client: QueryClient) {
  const current = adminSessionQuery(client)?.state;
  // Reuse an in-flight recheck prompted by a 403. An earlier background check cannot answer for this 403.
  if (current?.isInvalidated && current.fetchStatus === 'fetching') return;
  void client.cancelQueries(adminQueryFilter);
  void client.invalidateQueries(adminQueryFilter);
}

// Inbox reads can return the same notification repeatedly. Deduplicate within the source query's session.
const seenPermissionNotifications = new WeakMap<Query, Set<string>>();
export function refreshAdminForNotifications(client: QueryClient, items: NotificationDto[]) {
  const session = adminSessionQuery(client);
  if (!session) return;
  const seen = seenPermissionNotifications.get(session) ?? new Set<string>();
  let changed = false;
  for (const item of items) {
    const changesPermission = item.event_type === 'permission_grant.revoked' ||
      (item.event_type === 'permission_request.decided' && item.detail.status === 'approved');
    if (!changesPermission || seen.has(item.id)) continue;
    seen.add(item.id);
    changed = true;
  }
  if (!changed) return;
  seenPermissionNotifications.set(session, seen);
  recheckAdmin(client);
}

export function isAdminForbidden(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 403;
}

export function adminWriteDenied(client: QueryClient, queryKey: QueryKey, error: unknown) {
  if (!isAdminForbidden(error)) return;
  void client.cancelQueries({ queryKey, exact: true }, { revert: false });
  client.getQueryCache().find({ queryKey, exact: true })?.setState({
    data: undefined, error, status: 'error',
  });
  recheckAdmin(client);
}

export async function readAdminList<T>(
  client: QueryClient,
  queryKey: QueryKey,
  empty: T,
  read: () => Promise<T>,
  { signal, accept }: { signal?: AbortSignal; accept?: (result: T) => T } = {},
): Promise<T> {
  try {
    const result = await read();
    return signal?.aborted || !accept ? result : accept(result);
  } catch (error) {
    if (isAdminForbidden(error) && !signal?.aborted) {
      client.setQueryData(queryKey, empty);
      recheckAdmin(client);
    }
    throw error;
  }
}

export function writeAdminList<T>(client: QueryClient, queryKey: QueryKey, updater: Updater<T | undefined, T | undefined>): void {
  if (canReadAdminLists(client)) client.setQueryData<T>(queryKey, updater);
}
