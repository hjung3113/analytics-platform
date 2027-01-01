import type { NotificationDto } from '@ap/feature-shared';
import type { Query, QueryClient, QueryState } from '@tanstack/react-query';

import { permissionCheckQueryOptions } from '../cross-system/usePermissionCheckBridge';
import type { PermissionCheckResponse } from './permission-reads';

export const workspaceAdmin = { capability: 'workspace.admin' };
const adminCheckOptions = permissionCheckQueryOptions(workspaceAdmin);
const adminKey = adminCheckOptions.queryKey;
const adminQueryFilter = { queryKey: adminKey, exact: true };

/** The one rule for «this reader is a workspace admin»: an approved `workspace.admin` check (the console and a blocked place's direct-grant link share it). */
export function workspaceAdminApproved(check: Pick<PermissionCheckResponse, 'state'> | undefined): boolean {
  return check?.state === 'approved';
}

export function isAdminApproved(check: Pick<QueryState<PermissionCheckResponse>, 'status' | 'data'> | undefined) {
  return check?.status === 'success' && workspaceAdminApproved(check.data);
}

export function canReadAdminLists(client: QueryClient): boolean {
  return isAdminApproved(client.getQueryState<PermissionCheckResponse>(adminKey));
}

// The feature client is cleared on a session change. This marker follows that
// lifetime and outlives ordinary garbage collection of the permission check.
const adminSessionKey = ['workspace-admin-session'] as const;
/** `refused`: one more read is owed once a check approves. The read that starts next takes it, so nothing outlives that read. */
type ListRecovery = 'idle' | 'refused';
export type AdminSession = {
  boundary: object;
  lastDecision: 'unchecked' | 'approved' | 'denied';
  lists: Map<Query, ListRecovery>;
  seenNotifications: Set<string>;
};

export function getAdminSession(client: QueryClient) {
  return client.getQueryData<AdminSession>(adminSessionKey);
}

export function ensureAdminSession(client: QueryClient): AdminSession {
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
    if (event.type !== 'updated' || (event.action.type !== 'success' && event.action.type !== 'error')) return;
    if (event.query.queryKey[0] !== adminKey[0] || event.query !== adminSessionQuery(client)) return;

    if (event.action.type === 'error') {
      // A failed check decides nothing: no list read starts again until a check approves.
      if (event.query.state.status === 'error' && session.lastDecision === 'approved') session.lastDecision = 'unchecked';
    } else if (canReadAdminLists(client)) {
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

export function recheckAdmin(client: QueryClient) {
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
