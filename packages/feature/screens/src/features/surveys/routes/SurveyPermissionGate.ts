import { type UseQueryResult, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { useMeBridge } from '../../../lib/api/me';
import { fetchCapabilityScopeViaClient } from '../../../lib/api/permission-reads';
import { usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import { useReadOutcome } from '../../../lib/query/useReadOutcome';
import type { RereadFailure } from '../../../components/RereadFailedNotice';
import { rereadFailure } from '../../voc/components/detail/RereadFailedNotice';

/**
 * Capability decisions are authoritative; /me is only a fail-closed readiness gate. `shown` is the read of what the screen shows
 * behind the gate: its failure is told and retried together with those of the gate.
 */
export function useSurveyManageGate(managedSystemId?: string, shown?: UseQueryResult<unknown>) {
  const gate = useSurveyCapabilityGate('survey.manage', managedSystemId, shown);
  return {
    canManage: gate.approved,
    permissionState: gate.permissionState,
    gateState: gate.gateState,
    failure: gate.failure,
  };
}

/**
 * Creation entry follows the survey.manage capability SCOPE (FO ADR-0033): Admin
 * (`all`) or a scoped grant with at least one Managed System. Shares the
 * dialog's `['permission-scope', 'survey.manage']` key so all entry points
 * share one query. Participation requires the scope to be settled.
 */
export function useSurveyManageAnySystemGate() {
  const scope = useQuery({
    queryKey: ['permission-scope', 'survey.manage'],
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient('survey.manage', { signal }),
    retry: false,
  });
  const scopedIds =
    scope.data?.scope.kind === 'scoped' ? scope.data.scope.managed_system_ids : undefined;
  const canManage = scope.data?.scope.kind === 'all' || (scopedIds?.length ?? 0) > 0;
  return {
    canManage,
    canManageFromSettledScope: canManage && scope.status === 'success' && scope.fetchStatus === 'idle',
  };
}

/** Survey Result content stays fail-closed until /me and survey.read agree. */
export function useSurveyReadGate(managedSystemId?: string, shown?: UseQueryResult<unknown>) {
  const gate = useSurveyCapabilityGate('survey.read', managedSystemId, shown);
  return { canRead: gate.approved, gateState: gate.gateState, failure: gate.failure, actorId: gate.actorId };
}

/**
 * Every screen shares the session read, so a refusal of it keeps the identity in the cache and only closes this gate. While the gate is
 * mounted, the refusal holds until a newer answer arrives: TanStack Query keeps the former `data` and its `dataUpdatedAt` through any
 * failure, so while that time is the same, a later passing failure must not open the screen on the refused answer. Time 0 means that no
 * answer had come before the refusal.
 */
function useSessionRefused(me: Pick<UseQueryResult<unknown>, 'error' | 'dataUpdatedAt'>): boolean {
  const [refusedAnswer, setRefusedAnswer] = useState<number | null>(null);
  const refusedNow = withdrawsRecord(me.error);
  if (refusedNow && refusedAnswer !== me.dataUpdatedAt) setRefusedAnswer(me.dataUpdatedAt);
  return refusedNow || refusedAnswer === me.dataUpdatedAt;
}

/**
 * An answer holds until another one or a refusal replaces it: a re-read that fails in passing, or with a 401, leaves the screen and any
 * unsaved input in it open and only sets `failure` (#4791). The answers live in the query cache alone, the check under the Managed System
 * it is about, and the host clears that cache with the session, so another Managed System or reader starts from no answer.
 * `error` means that nobody answered yet, which says nothing about the permission; `absent` is a refusal or a decision against it.
 * `error` holds while the failed reads run again, so the retry button stays where it is (#4801).
 */
function useSurveyCapabilityGate(
  capability: 'survey.manage' | 'survey.read',
  managedSystemId?: string,
  shown?: UseQueryResult<unknown>,
) {
  const me = useMeBridge();
  const sessionRefused = useSessionRefused(me);
  const permission = usePermissionCheckBridge({
    capability,
    ...(managedSystemId ? { managedSystemId } : {}),
  });
  const permissionState = permission.data?.state;
  const outcomes = [
    { read: me, outcome: useReadOutcome(me, '') },
    { read: permission, outcome: useReadOutcome(permission, managedSystemId ?? '') },
  ];
  const failed = outcomes.filter(({ outcome }) => outcome === 'failed').map(({ read }) => read);
  let gateState: 'loading' | 'error' | 'absent' | undefined;
  if (sessionRefused) gateState = 'absent';
  else if (outcomes.some(({ read, outcome }) => (read.isLoading || read.isPending) && outcome !== 'failed')) gateState = 'loading';
  else if (outcomes.some(({ outcome }) => outcome === 'refused')) gateState = 'absent';
  else if (permissionState !== undefined && permissionState !== 'approved') gateState = 'absent';
  else if (failed.length > 0) gateState = 'error';
  const approved = gateState === undefined && permissionState === 'approved';
  let failure: RereadFailure | undefined;
  if (approved) failure = rereadFailure(me, permission, ...(shown ? [shown] : [])) ?? undefined;
  else if (gateState === 'error') {
    const reads = shown?.isError ? [...failed, shown] : failed;
    failure = {
      // Over both reads, so the count never falls when one of them answers.
      count: me.errorUpdateCount + permission.errorUpdateCount,
      retrying: reads.some((read) => read.isFetching),
      onRetry: () => {
        for (const read of reads) void read.refetch();
      },
    };
  }
  return {
    approved,
    actorId: sessionRefused ? undefined : me.data?.actor.id,
    permissionState,
    gateState,
    /** The reads that failed in passing, over an open screen or before the first answer. */
    failure,
  };
}
