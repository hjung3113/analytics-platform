import type { NotificationDto } from '@ap/feature-shared';
import { CancelledError, type Query, type QueryClient, type QueryKey, type QueryState, useQueryClient } from '@tanstack/react-query';

import { permissionCheckQueryOptions, usePermissionCheckBridge } from '../cross-system/usePermissionCheckBridge';
import type { PermissionCheckResponse } from './permission-reads';
import { ApiError } from './types';

const workspaceAdmin = { capability: 'workspace.admin' };
const adminCheckOptions = permissionCheckQueryOptions(workspaceAdmin);
const adminKey = adminCheckOptions.queryKey;
const adminQueryFilter = { queryKey: adminKey, exact: true };

/** The one rule for «this reader is a workspace admin»: an approved `workspace.admin` check (the console and a blocked place's direct-grant link share it). */
export function workspaceAdminApproved(check: Pick<PermissionCheckResponse, 'state'> | undefined): boolean {
  return check?.state === 'approved';
}

function isAdminApproved(check: Pick<QueryState<PermissionCheckResponse>, 'status' | 'data'> | undefined) {
  return check?.status === 'success' && workspaceAdminApproved(check.data);
}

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
    refetch: check.refetch,
  };
}

export function canReadAdminLists(client: QueryClient): boolean {
  return isAdminApproved(client.getQueryState<PermissionCheckResponse>(adminKey));
}

// The feature client is cleared on a session change. This marker follows that
// lifetime and outlives ordinary garbage collection of the permission check.
const adminSessionKey = ['workspace-admin-session'] as const;
type ListRecovery = 'idle' | 'refused' | 'retrying';
type AdminSession = {
  boundary: object;
  lastDecision: 'unchecked' | 'approved' | 'denied';
  lists: Map<Query, ListRecovery>;
  seenNotifications: Set<string>;
};

function getAdminSession(client: QueryClient) {
  return client.getQueryData<AdminSession>(adminSessionKey);
}

function ensureAdminSession(client: QueryClient): AdminSession {
  const existing = getAdminSession(client);
  if (existing) return existing;

  const cache = client.getQueryCache();
  const session: AdminSession = {
    boundary: {},
    lastDecision: 'unchecked',
    lists: new Map(),
    seenNotifications: new Set(),
  };
  client.setQueryDefaults(adminSessionKey, { gcTime: Infinity, structuralSharing: false });
  client.setQueryData(adminSessionKey, session);
  const marker = cache.find({ queryKey: adminSessionKey, exact: true });
  const stop = cache.subscribe(event => {
    if (event.type === 'removed') {
      session.lists.delete(event.query);
      if (event.query === marker) stop();
      return;
    }
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    if (event.query.queryKey[0] !== adminKey[0] || event.query !== adminSessionQuery(client)) return;

    if (canReadAdminLists(client)) {
      session.lastDecision = 'approved';
      retryAdminLists(client, session);
    } else if (session.lastDecision !== 'denied') {
      session.lastDecision = 'denied';
      session.boundary = {};
      for (const query of session.lists.keys()) {
        if (query.getObserversCount() === 0) {
          cache.remove(query);
          continue;
        }
        session.lists.set(query, 'refused');
        // Reset the mounted observer's result without restoring its previous data.
        query.reset();
      }
    }
  });
  if (adminSessionQuery(client)?.state.status === 'success') {
    session.lastDecision = canReadAdminLists(client) ? 'approved' : 'denied';
  }
  return session;
}

function retryAdminLists(client: QueryClient, session: AdminSession) {
  const boundary = session.boundary;
  for (const [query, recovery] of session.lists) {
    if (recovery !== 'refused') continue;
    // Let the list settle before retrying. A count observer can also fetch
    // when re-enabled after confirmed denial.
    const retry = () => {
      if (session.boundary !== boundary || session.lists.get(query) !== 'refused') return;
      if (!canReadAdminLists(client) || !query.isActive()) return;
      session.lists.set(query, 'retrying');
      void client.refetchQueries({ predicate: candidate => candidate === query }, { cancelRefetch: false });
    };
    void Promise.resolve(query.promise).then(retry, retry);
  }
}

/** Identifies the feature session and the lifetime of its protected list data. */
export function adminDataBoundary(client: QueryClient): object {
  return ensureAdminSession(client).boundary;
}

export function isCurrentAdminData(client: QueryClient, boundary: object | undefined) {
  return boundary !== undefined && getAdminSession(client)?.boundary === boundary;
}

export function adminSessionQuery(client: QueryClient) {
  return client.getQueryCache().find(adminQueryFilter);
}

export function canAcceptAdminWrite(client: QueryClient, boundary: object | undefined) {
  return isCurrentAdminData(client, boundary) && canReadAdminLists(client);
}

function recheckAdmin(client: QueryClient) {
  // A reset clears cached approval synchronously and cancels any check that
  // started before this signal, including a check already running on invalidate.
  const check = adminSessionQuery(client);
  check?.reset();
  const fresh = typeof check?.options.queryFn === 'function'
    ? check.fetch()
    : client.fetchQuery(adminCheckOptions);
  // The shared check exposes fetch failures to its observers.
  void fresh.catch(() => undefined);
}

// Inbox and Home can return the same notification repeatedly.
export function refreshAdminForNotifications(client: QueryClient, items: NotificationDto[]) {
  let session = getAdminSession(client);
  let changed = false;
  for (const item of items) {
    const changesPermission = item.event_type === 'permission_grant.revoked' ||
      (item.event_type === 'permission_request.decided' && item.detail.status === 'approved');
    if (!changesPermission) continue;
    session ??= ensureAdminSession(client);
    if (session.seenNotifications.has(item.id)) continue;
    session.seenNotifications.add(item.id);
    changed = true;
  }
  if (!changed) return;
  recheckAdmin(client);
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
