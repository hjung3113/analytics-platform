import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { type MeResponse, useMeBridge } from '../../../lib/api/me';
import { type CapabilityScope, fetchCapabilityScopeViaClient } from '../../../lib/api/permission-reads';
import { usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { withdrawOnRefusal, withdrawsRecord } from '../../../lib/query/refused-read';

/** `answered` holds through a failed or running re-read: the answer is in the cache until a refusal takes it out. */
type ReadOutcome = 'waiting' | 'answered' | 'refused' | 'failed';

interface GateRead {
  data: unknown;
  isError: boolean;
  isFetching: boolean;
  error: unknown;
  errorUpdateCount: number;
  refetch: () => unknown;
}

/**
 * What a read last said about `target`. TanStack Query forgets the error of a query without data as soon as it reads again, so the last
 * failure is kept here: `waiting` is only the time before the first outcome, and a re-read never returns to it.
 */
function useReadOutcome(read: GateRead, target: string): ReadOutcome {
  const [last, setLast] = useState<{ target: string; failure: 'refused' | 'failed' | null }>({ target, failure: null });
  let failure = last.target === target ? last.failure : null;
  if (read.data !== undefined) failure = null;
  else if (read.isError) failure = withdrawsRecord(read.error) ? 'refused' : 'failed';
  // Failed before this screen was mounted, and read again on mount.
  else if (failure === null && read.errorUpdateCount > 0) failure = 'failed';
  if (last.target !== target || last.failure !== failure) setLast({ target, failure });
  if (read.data !== undefined) return 'answered';
  return failure ?? 'waiting';
}

const admits = (scope: CapabilityScope | undefined): boolean =>
  scope?.kind === 'all' || (scope?.kind === 'scoped' && scope.managed_system_ids.length > 0);

export interface TriageGateFailure {
  /** Which question has no answer: who is signed in, or whether they may triage. */
  about: 'session' | 'permission';
  retrying: boolean;
  retry: () => void;
}

/**
 * The reads that decide what the triage screen draws. Only these gate it:
 *  - `/me`: the workbench needs the session once;
 *  - the `voc.triage` point check, for the selected Managed System or the whole workspace;
 *  - the `voc.triage` scope, only without a selected Managed System and when the point check does not allow the whole workspace.
 * Everything else (queue, counts, areas, `voc.read` scope, details) feeds the workbench and reports its own failure in place; only a
 * permission denial of the queue replaces the workbench, in `TriageScreen`.
 *
 * Children of the workbench subscribe to the same queries, and a child that mounts on a query without data reads it again. So the
 * workbench is drawn only with an answer in hand, and an answer or a failure never goes back to `loading`: otherwise the read of the child
 * would unmount the child, without end (#4782).
 */
export function useTriageGate(managedSystemId: string | undefined) {
  const me = useMeBridge();
  const check = usePermissionCheckBridge({
    capability: 'voc.triage',
    ...(managedSystemId !== undefined ? { managedSystemId } : {}),
  });
  const session = useReadOutcome(me, '');
  const checked = useReadOutcome(check, managedSystemId ?? '');
  const checkAllows = check.data?.state === 'approved';
  const needsScope = managedSystemId === undefined && checked !== 'waiting' && !checkAllows;
  const scope = useQuery({
    queryKey: ['permission-scope', 'voc.triage'],
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient('voc.triage', { signal }),
    enabled: needsScope,
    retry: false,
    behavior: withdrawOnRefusal<{ scope: CapabilityScope }>(),
  });
  const scoped = useReadOutcome(scope, '');

  const allowed = checkAllows || (needsScope && admits(scope.data?.scope));
  // Without a selected Managed System the scope has the last word; the point check then only tells what can be requested.
  const verdict = needsScope ? scoped : checked;

  let state: 'loading' | 'blocked' | 'failed' | 'open';
  if (session === 'waiting' || verdict === 'waiting') state = 'loading';
  else if (!allowed && verdict !== 'failed') state = 'blocked';
  else if (verdict === 'failed' || session !== 'answered') state = 'failed';
  else state = 'open';

  const unanswered: GateRead[] = [];
  if (session !== 'answered') unanswered.push(me);
  if (verdict === 'failed') {
    if (checked === 'failed') unanswered.push(check);
    if (needsScope) unanswered.push(scope);
  }
  const failure: TriageGateFailure = {
    about: verdict === 'failed' ? 'permission' : 'session',
    retrying: unanswered.some((read) => read.isFetching),
    retry: () => {
      for (const read of unanswered) void read.refetch();
    },
  };
  return { state, allowed, failure, check, me: me.data as MeResponse | undefined };
}
