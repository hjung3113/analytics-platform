import type { QueryClient } from '@tanstack/react-query';

import type { RereadFailure } from '../../../components/RereadFailedNotice';
import type { MeResponse } from '../../../lib/api/me';
import { ME_QUERY_KEY } from '../../../lib/api/me-query';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import type { ApiError } from '../../../lib/api/types';
import { permissionCheckQueryOptions, permissionCheckRootKey, usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { settleRefused } from '../../../lib/query/refused-read';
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

/**
 * A refused publish of `actorId` is the newest answer to the check of that System: it takes the place of the cached one, a check that runs
 * already may not answer any more, and the same check is asked again.
 */
export function recordPublishRefusal(queryClient: QueryClient, actorId: string | undefined, managedSystemId: string, refusal: ApiError): void {
  // Somebody else has signed in since the send: it says nothing about them.
  if (queryClient.getQueryData<MeResponse>(ME_QUERY_KEY)?.actor.id !== actorId) return;
  const { queryKey } = permissionCheckQueryOptions({ capability: 'voc.triage', managedSystemId });
  const check = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (check) settleRefused(check, refusal);
  void queryClient.invalidateQueries({ queryKey: permissionCheckRootKey });
  void queryClient.invalidateQueries({ queryKey: permissionScopeKey });
}

/**
 * Whether this actor may publish an answer on a VOC of `managedSystemId`, the VOC's own System and never the one in the address: the answer
 * of one read, its `voc.triage` point check. The close rule, the Publish button, its handler and its reason all read it.
 * `opening`: which draft asks. A refusal from before it opened is not its outcome.
 * `sessionFailure`: the failed read behind a missing `confirmedMe`.
 */
export function usePublicUpdateAccess({ managedSystemId, opening = 0, me, confirmedMe = me, sessionFailure = null }: {
  managedSystemId: string | undefined;
  opening?: number;
  me: MeResponse | null | undefined;
  confirmedMe?: MeResponse | null | undefined;
  sessionFailure?: RereadFailure | null | undefined;
}): PublishAccess {
  const check = usePermissionCheckBridge(
    { capability: 'voc.triage', ...(managedSystemId !== undefined ? { managedSystemId } : {}) },
    { enabled: managedSystemId !== undefined },
  );
  const outcome = useReadOutcome(check, `${opening}:${managedSystemId ?? ''}`);

  if (me !== undefined && !canUsePublicComposer(me)) return { state: 'lost', failure: null };
  if (managedSystemId === undefined || outcome === 'waiting') return { state: 'unknown', failure: null };
  if (outcome === 'refused') return { state: 'lost', failure: null };
  // An answer whose re-read failed is still in the cache, but no longer allows or excludes.
  if (check.data === undefined || check.isError) return { state: 'unknown', failure: readFailure(check) };
  if (check.data.state !== 'approved') return { state: 'lost', failure: null };
  return canUsePublicComposer(confirmedMe) ? { state: 'allowed', failure: null } : { state: 'unknown', failure: sessionFailure };
}
