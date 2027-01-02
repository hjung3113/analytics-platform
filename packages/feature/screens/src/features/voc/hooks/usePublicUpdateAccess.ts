import { notifyManager, type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import type { RereadFailure } from '../../../components/RereadFailedNotice';
import type { MeResponse } from '../../../lib/api/me';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import { permissionCheckQueryKey, permissionCheckRootKey, usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { useReadOutcome } from '../../../lib/query/useReadOutcome';
import { canUsePublicComposer } from './useComposerVisibility';

/** `unknown`: no answer, or the last read failed. It neither arms a write nor ends a draft. */
export type WriteAccess = 'allowed' | 'lost' | 'unknown';

export interface PublishAccess {
  state: WriteAccess;
  /** The read that owns the answer, when it failed: the reason Publish is off and the way to ask again. Null while a first read only waits. */
  failure: RereadFailure | null;
}

export const readFailure = (read: { isFetching: boolean; errorUpdateCount: number; refetch: () => unknown }): RereadFailure => ({
  count: read.errorUpdateCount,
  retrying: read.isFetching,
  onRetry: () => void read.refetch(),
});

/** A refused publish asks the permission checks and the scope again. Every reader keeps its answer meanwhile; only Publish waits for the new one. */
export function recheckPublishAccess(queryClient: QueryClient): void {
  // An invalidation leaves a first read running: its approval may be older than the refusal.
  void queryClient.cancelQueries({ queryKey: permissionCheckRootKey });
  void queryClient.invalidateQueries({ queryKey: permissionCheckRootKey });
  void queryClient.invalidateQueries({ queryKey: permissionScopeKey });
}

/** Whether the cached answer waits to be replaced. Only a successful read clears it; the query result does not carry it. */
function useInvalidated(queryKey: QueryKey): boolean {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(notifyManager.batchCalls(onChange)),
    [queryClient],
  );
  const read = () => queryClient.getQueryState(queryKey)?.isInvalidated === true;
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Whether this actor may publish an answer on a VOC of `managedSystemId`, the VOC's own System and never the one in the address: the answer
 * of one read, its `voc.triage` point check. The close rule, the Publish button, its handler and its reason all read it.
 * An invalidated answer does not count until the check has answered again.
 * `sessionFailure`: the failed read behind a missing `confirmedMe`.
 */
export function usePublicUpdateAccess({ managedSystemId, me, confirmedMe = me, sessionFailure = null }: {
  managedSystemId: string | undefined;
  me: MeResponse | null | undefined;
  confirmedMe?: MeResponse | null | undefined;
  sessionFailure?: RereadFailure | null | undefined;
}): PublishAccess {
  const question = { capability: 'voc.triage', ...(managedSystemId !== undefined ? { managedSystemId } : {}) };
  const check = usePermissionCheckBridge(question, { enabled: managedSystemId !== undefined });
  const outcome = useReadOutcome(check, managedSystemId ?? '');
  const invalidated = useInvalidated(permissionCheckQueryKey(question));

  if (me !== undefined && !canUsePublicComposer(me)) return { state: 'lost', failure: null };
  if (managedSystemId === undefined || outcome === 'waiting') return { state: 'unknown', failure: null };
  if (outcome === 'refused') return { state: 'lost', failure: null };
  // An answer whose re-read failed is still in the cache, but no longer allows or excludes.
  if (check.data === undefined || check.isError) return { state: 'unknown', failure: readFailure(check) };
  if (invalidated) return { state: 'unknown', failure: null };
  if (check.data.state !== 'approved') return { state: 'lost', failure: null };
  return canUsePublicComposer(confirmedMe) ? { state: 'allowed', failure: null } : { state: 'unknown', failure: sessionFailure };
}
