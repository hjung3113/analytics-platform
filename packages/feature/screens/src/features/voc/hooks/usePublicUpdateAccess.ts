import { matchQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import type { RereadFailure } from '../../../components/RereadFailedNotice';
import type { MeResponse } from '../../../lib/api/me';
import { fetchPermissionCheckViaClient, permissionScopeKey } from '../../../lib/api/permission-reads';
import { permissionCheckQueryOptions, permissionCheckRootKey, usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { nextReadOrder } from '../../../lib/query/read-retention';
import { type OutcomeRead, type ReadOutcome, useReadOutcome } from '../../../lib/query/useReadOutcome';
import { canUsePublicComposer } from './useComposerVisibility';

/** `unknown`: no answer, or the last read failed. It neither arms a write nor ends a draft. */
export type WriteAccess = 'allowed' | 'lost' | 'unknown';

export interface PublishAccess {
  state: WriteAccess;
  /** The read that owns the answer, when it failed: the reason Publish is off and the way to ask again. Null while a first read only waits. */
  failure: RereadFailure | null;
}

type AccessRead = OutcomeRead & { isFetching: boolean; errorUpdateCount: number; refetch: () => unknown };

export const readFailure = (read: AccessRead): RereadFailure => ({
  count: read.errorUpdateCount,
  retrying: read.isFetching,
  onRetry: () => void read.refetch(),
});

/**
 * What a permission read says. A refusal of the question itself is a loss. An answer whose re-read failed is still in the
 * cache, but no longer allows or excludes.
 */
export function readAccess<T>(outcome: ReadOutcome, read: AccessRead & { data: T | undefined }, allows: (answer: T) => boolean): PublishAccess {
  if (outcome === 'refused') return { state: 'lost', failure: null };
  if (outcome === 'waiting') return { state: 'unknown', failure: null };
  if (read.data === undefined || read.isError) return { state: 'unknown', failure: readFailure(read) };
  return { state: allows(read.data) ? 'allowed' : 'lost', failure: null };
}

// ── The server's own refusal of a publish ────────────────────────────────────
// It is newer than every answer in the cache, so it counts as a loss until a check that started after it answers. It is kept in the query
// cache, per actor and System, for every surface that publishes there; its number names that later check.

const REFUSAL_ROOT = 'publish-refusal';
const refusalKey = (actorId: string | undefined, managedSystemId: string | undefined) =>
  [REFUSAL_ROOT, actorId ?? null, managedSystemId ?? null] as const;
const refusalIdentity = (refusal: number) => [REFUSAL_ROOT, refusal] as const;

export function recordPublishRefusal(queryClient: QueryClient, actorId: string | undefined, managedSystemId: string): void {
  void queryClient.invalidateQueries({ queryKey: permissionCheckRootKey });
  void queryClient.invalidateQueries({ queryKey: permissionScopeKey });
  const refusal = nextReadOrder();
  // No query observes it, so nothing else would keep it for as long as the session.
  queryClient.setQueryDefaults([REFUSAL_ROOT], { gcTime: Infinity });
  queryClient.setQueryData<number | null>(refusalKey(actorId, managedSystemId), refusal);
  const check = permissionCheckQueryOptions({ capability: 'voc.triage', managedSystemId });
  void queryClient.prefetchQuery({
    ...check,
    queryKey: [...check.queryKey, ...refusalIdentity(refusal)],
    // Without the signal: the check goes on when the refused surface closes, and the next one finds its answer.
    queryFn: () => fetchPermissionCheckViaClient('voc.triage', { managedSystemId }),
  });
}

/** The server has just accepted a `voc.triage` write of this actor in this System: that answers an earlier refusal. */
export function endPublishRefusal(queryClient: QueryClient, actorId: string, managedSystemId: string): void {
  queryClient.setQueryData<number | null>(refusalKey(actorId, managedSystemId), (refusal) => (refusal === undefined ? undefined : null));
}

function usePublishRefusal(actorId: string | undefined, managedSystemId: string | undefined): number | null {
  const queryClient = useQueryClient();
  const subscribe = useCallback((onChange: () => void) => queryClient.getQueryCache().subscribe((event) => {
    if ((event.type === 'updated' || event.type === 'removed')
      && matchQuery({ queryKey: refusalKey(actorId, managedSystemId), exact: true }, event.query)) onChange();
  }), [actorId, managedSystemId, queryClient]);
  const read = () => queryClient.getQueryData<number | null>(refusalKey(actorId, managedSystemId)) ?? null;
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Whether this actor may publish an answer on a VOC of `managedSystemId`, the VOC's own System and never the one in the address. The close
 * rule, the Publish button, its handler and its reason read this one answer.
 * `scopeAccess`: an answer about every System that the screen already holds (`useTriageGate`). With it the point check is not asked.
 * `sessionFailure`: the failed read behind a missing `confirmedMe`.
 */
export function usePublicUpdateAccess({ managedSystemId, me, confirmedMe = me, sessionFailure = null, scopeAccess }: {
  managedSystemId: string | undefined;
  me: MeResponse | null | undefined;
  confirmedMe?: MeResponse | null | undefined;
  sessionFailure?: RereadFailure | null | undefined;
  scopeAccess?: PublishAccess | undefined;
}): PublishAccess {
  const question = { capability: 'voc.triage', ...(managedSystemId !== undefined ? { managedSystemId } : {}) };
  const approved = (answer: { state: string }) => answer.state === 'approved';
  const target = managedSystemId ?? '';

  const refusal = usePublishRefusal(me?.actor.id, managedSystemId);
  const recheck = usePermissionCheckBridge(question, {
    enabled: managedSystemId !== undefined && refusal !== null,
    denialIdentity: refusalIdentity(refusal ?? 0),
  });
  const rechecked = readAccess(useReadOutcome(recheck, `${target}:${refusal ?? ''}`), recheck, approved);

  const check = usePermissionCheckBridge(question, { enabled: managedSystemId !== undefined && scopeAccess === undefined });
  const checked = readAccess(useReadOutcome(check, target), check, approved);

  if (me !== undefined && !canUsePublicComposer(me)) return { state: 'lost', failure: null };
  if (managedSystemId === undefined) return { state: 'unknown', failure: null };
  if (refusal !== null && recheck.data === undefined) return { state: 'lost', failure: rechecked.failure };
  if (refusal !== null && rechecked.state !== 'allowed') return rechecked;
  const access = scopeAccess ?? checked;
  return access.state === 'allowed' && !canUsePublicComposer(confirmedMe) ? { state: 'unknown', failure: sessionFailure } : access;
}
