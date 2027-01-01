import { CancelledError, type Query, type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';

import { usePermissionCheckBridge } from '../cross-system/usePermissionCheckBridge';
import { canReadAdminLists, ensureAdminSession, getAdminSession, isAdminApproved, isCurrentAdminData, recheckAdmin, workspaceAdmin, type AdminSession } from './admin-session-query';
import { ApiError } from './types';

export { adminDataBoundary, adminSessionQuery, canReadAdminLists, isCurrentAdminData, refreshAdminForNotifications, workspaceAdminApproved } from './admin-session-query';

export function useWorkspaceAdmin({ enabled = true }: { enabled?: boolean } = {}) {
  const client = useQueryClient();
  const check = usePermissionCheckBridge(workspaceAdmin, { enabled });
  const allowed = isAdminApproved(check);
  return {
    allowed,
    // Keep existing observers enabled during a signal recheck. Re-enabling
    // on every approval would let a persistently forbidden count retry forever.
    listEnabled: allowed || (check.isPending && getAdminSession(client)?.lastDecision === 'approved'),
    pending: check.isPending,
    failed: check.isError,
    error: check.error,
    refetch: check.refetch,
  };
}

export function canAcceptAdminWrite(client: QueryClient, boundary: object | undefined) {
  return isCurrentAdminData(client, boundary) && canReadAdminLists(client);
}

export function isAdminForbidden(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 403;
}

/**
 * The one «admin read denied» rule for list screens: the settled workspace-admin
 * check refused, or the list endpoint itself answered 403. Rows are gated by
 * `admin.allowed` alone, because a 403 read already clears the list's data.
 */
export function adminListDenied(
  admin: Pick<ReturnType<typeof useWorkspaceAdmin>, 'allowed' | 'pending' | 'failed'>,
  listError: unknown,
): boolean {
  return (!admin.pending && !admin.failed && !admin.allowed) || isAdminForbidden(listError);
}

function refuseAdminList(client: QueryClient, session: AdminSession, query: Query | undefined, error: ApiError) {
  if (query) {
    // A persistent endpoint refusal triggers a fresh point check each time,
    // with one automatic list retry before waiting for another read trigger.
    session.lists.set(query, session.lists.get(query) === 'retrying' ? 'idle' : 'refused');
  }
  recheckAdmin(client);
  // A later unmount must not restore the prefetch snapshot of the refused read.
  query?.reset();
  query?.setState({ error, status: 'error' });
}

export function adminWriteDenied(client: QueryClient, queryKey: QueryKey, error: unknown) {
  if (!isAdminForbidden(error)) return;
  const session = ensureAdminSession(client);
  const query = client.getQueryCache().find({ queryKey, exact: true });
  refuseAdminList(client, session, query, error);
}

export async function readAdminList<T>(
  client: QueryClient,
  queryKey: QueryKey,
  read: () => Promise<T>,
  { signal, accept }: { signal?: AbortSignal; accept?: (result: T) => T } = {},
): Promise<T> {
  const session = ensureAdminSession(client);
  const boundary = session.boundary;
  const filter = { queryKey, exact: true };
  const cache = client.getQueryCache();
  const query = cache.find(filter);
  if (query && !session.lists.has(query)) {
    session.lists.set(query, session.lastDecision === 'denied' ? 'refused' : 'idle');
  }
  // The first read after a refusal and a fresh approval is that refusal's one retry, whoever starts it:
  // `retryAdminLists`, or an observer that is enabled again.
  if (query && session.lists.get(query) === 'refused' && canReadAdminLists(client)) session.lists.set(query, 'retrying');

  let result: T;
  try {
    result = await read();
  } catch (error) {
    if (!signal?.aborted && isCurrentAdminData(client, boundary)) {
      if (isAdminForbidden(error)) {
        refuseAdminList(client, session, query, error);
      } else if (query && session.lists.get(query) === 'retrying') {
        session.lists.set(query, 'idle');
      }
    }
    throw error;
  }
  if (signal?.aborted || !isCurrentAdminData(client, boundary) || session.lastDecision === 'denied') {
    throw new CancelledError({ revert: true });
  }
  if (query) session.lists.set(query, 'idle');
  return accept ? accept(result) : result;
}

export function writeAdminList<T>(
  client: QueryClient,
  queryKey: QueryKey,
  update: (current: T | undefined) => T | undefined,
): void {
  if (!canReadAdminLists(client)) return;
  const session = ensureAdminSession(client);
  const filter = { queryKey, exact: true };
  const query = client.getQueryCache().find(filter);
  if (query?.state.status === 'error') {
    // A local update changes the displayed rows without certifying the failed read.
    const data = update(client.getQueryData<T>(queryKey));
    if (data !== undefined) query.setState({ data });
  } else {
    client.setQueryData<T>(queryKey, update);
  }
  const updated = query ?? client.getQueryCache().find(filter);
  if (updated && !session.lists.has(updated)) session.lists.set(updated, 'idle');
}
