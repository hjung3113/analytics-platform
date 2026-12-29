import { QueryClientContext, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useContext, useState, useSyncExternalStore } from 'react';

import {
  getApiSessionVersion,
  isApiSessionActive,
  subscribeApiSession,
} from '../../../lib/api/client';
import type { MeResponse } from '../../../lib/api/me';
import type { PermissionSelfApproval } from '../settings/use-workspace-settings.js';

export const WORKSPACE_SETTINGS_QUERY_KEY = ['workspace-settings'] as const;

export type ReadStatus = 'pending' | 'success' | 'error';
export type ReadFetchStatus = 'idle' | 'fetching' | 'paused';

export interface ReadSnapshot<T> {
  status: ReadStatus;
  fetchStatus: ReadFetchStatus;
  isInvalidated: boolean;
  data: T | undefined;
  /** Whether an earlier read attempt errored before this state. */
  previousReadError?: boolean;
}

/**
 * A value is KNOWN only when its last finished read succeeded, no fetch is
 * active or paused, nothing invalidated it since, and data is present.
 * Everything else is unknown.
 */
export function confirmedReadValue<T>(read: ReadSnapshot<T>): T | undefined {
  if (
    read.status === 'success' &&
    read.fetchStatus === 'idle' &&
    !read.isInvalidated &&
    read.data !== undefined
  ) {
    return read.data;
  }
  return undefined;
}

export interface QueryLike<TData> {
  data: TData | undefined;
  status?: ReadStatus;
  fetchStatus?: ReadFetchStatus;
  isPending?: boolean;
  isError?: boolean;
  isFetching?: boolean;
  isStale?: boolean;
  errorUpdateCount?: number;
}

export function readSnapshotFromQuery<TData, TValue>(
  query: QueryLike<TData>,
  select: (data: TData) => TValue | undefined,
  queryClient: QueryClient | undefined,
  queryKey: QueryKey,
): ReadSnapshot<TValue> {
  // Reading isStale subscribes tracked observers to invalidateQueries(..., { refetchType: 'none' }).
  void query.isStale;
  const state = queryClient?.getQueryState(queryKey);
  const data = query.data !== undefined ? select(query.data) : undefined;
  const status: ReadStatus =
    query.status ?? (query.isError ? 'error' : query.data !== undefined ? 'success' : 'pending');
  const fetchStatus: ReadFetchStatus =
    query.fetchStatus ?? (query.isFetching ? 'fetching' : 'idle');
  return {
    status,
    fetchStatus,
    isInvalidated: state?.isInvalidated ?? false,
    data,
    previousReadError: (query.errorUpdateCount ?? state?.errorUpdateCount ?? 0) > 0,
  };
}

export function useOptionalQueryClient(): QueryClient | undefined {
  return useContext(QueryClientContext);
}

export interface MeQueryLike {
  data: Pick<MeResponse, 'actor'> | undefined;
  status?: ReadStatus;
  fetchStatus?: ReadFetchStatus;
  isPending?: boolean;
  isError?: boolean;
  isFetching?: boolean;
  dataUpdateCount?: number;
}

/**
 * Keeps the signed-in Actor ID confirmed for the active session across
 * transient background /me refresh failures, and drops it at once when the
 * session changes or the cached identity is cleared.
 */
export function useConfirmedSessionActor(me: MeQueryLike): {
  signedInActorId: string | undefined;
  identityPending: boolean;
} {
  const sessionVersion = useSyncExternalStore(
    subscribeApiSession,
    getApiSessionVersion,
    getApiSessionVersion,
  );
  const active = isApiSessionActive();
  const rawActorId = me.data?.actor.id;
  const dataUpdateCount = me.dataUpdateCount ?? 0;
  const status: ReadStatus =
    me.status ?? (me.isError ? 'error' : rawActorId !== undefined ? 'success' : 'pending');
  const fetchStatus: ReadFetchStatus =
    me.fetchStatus ?? (me.isFetching ? 'fetching' : 'idle');

  const [confirmed, setConfirmed] = useState<{
    sessionVersion: number;
    actorId: string | undefined;
    baselineUpdateCount: number;
  }>(() => ({
    sessionVersion,
    actorId: active ? rawActorId : undefined,
    baselineUpdateCount: dataUpdateCount,
  }));

  let next = confirmed;
  if (confirmed.sessionVersion !== sessionVersion) {
    next = {
      sessionVersion,
      actorId: undefined,
      baselineUpdateCount: dataUpdateCount,
    };
    setConfirmed(next);
  } else if (!active || rawActorId === undefined) {
    if (confirmed.actorId !== undefined) {
      next = {
        sessionVersion,
        actorId: undefined,
        baselineUpdateCount: dataUpdateCount,
      };
      setConfirmed(next);
    }
  } else if (
    status === 'success' &&
    (confirmed.actorId !== rawActorId || dataUpdateCount !== confirmed.baselineUpdateCount) &&
    (confirmed.actorId !== undefined ||
      dataUpdateCount !== confirmed.baselineUpdateCount ||
      me.dataUpdateCount === undefined)
  ) {
    next = {
      sessionVersion,
      actorId: rawActorId,
      baselineUpdateCount: dataUpdateCount,
    };
    setConfirmed(next);
  }

  const signedInActorId = active && rawActorId !== undefined ? next.actorId : undefined;
  const identityPending = fetchStatus === 'fetching' || status === 'pending';
  return { signedInActorId, identityPending };
}

export type SelfTargetedActionTarget =
  | { kind: 'known'; isSelf: boolean }
  | {
      kind: 'compare';
      targetActorId: string;
      signedInActorId: string | undefined;
      identityPending: boolean;
    };

export interface SelfTargetedPolicyInput {
  /** Policy carried by a selected record, when present. */
  recordPolicy?: PermissionSelfApproval | undefined;
  /** Read state of the current workspace or server policy snapshot. */
  currentPolicy: ReadSnapshot<PermissionSelfApproval>;
}

export type SelfTargetedUnknownCause =
  | 'identity_pending'
  | 'identity_failed'
  | 'policy_pending'
  | 'policy_failed';

export type SelfTargetedActionDecision =
  | { verdict: 'allowed'; isSelf: boolean }
  | { verdict: 'blocked'; isSelf: true }
  | {
      verdict: 'unknown';
      isSelf: boolean | null;
      cause: SelfTargetedUnknownCause;
      retry: 'identity' | 'policy' | null;
    };

/**
 * Single decision rule for permission actions that may target the signed-in person
 * (self-approval, lifting a deny on oneself, or self-grant).
 *
 * - Actions targeting another person are allowed without waiting on self-approval policy.
 * - A forbidding selected record stays forbidding regardless of the shared policy read state.
 * - Otherwise, a self-targeted action follows the current policy only when its read is confirmed;
 *   every unconfirmed read state is unknown.
 */
export function judgeSelfTargetedPermissionAction(
  target: SelfTargetedActionTarget,
  policy: SelfTargetedPolicyInput,
): SelfTargetedActionDecision {
  let isSelf: boolean;
  if (target.kind === 'known') {
    isSelf = target.isSelf;
  } else {
    if (target.signedInActorId === undefined) {
      return {
        verdict: 'unknown',
        isSelf: null,
        cause: target.identityPending ? 'identity_pending' : 'identity_failed',
        retry: target.identityPending ? null : 'identity',
      };
    }
    isSelf = target.targetActorId === target.signedInActorId;
  }

  if (!isSelf) {
    return { verdict: 'allowed', isSelf: false };
  }

  if (policy.recordPolicy === 'forbidden') {
    return { verdict: 'blocked', isSelf: true };
  }

  const confirmedPolicy = confirmedReadValue(policy.currentPolicy);
  if (confirmedPolicy === 'forbidden') {
    return { verdict: 'blocked', isSelf: true };
  }
  if (confirmedPolicy === 'allowed') {
    return { verdict: 'allowed', isSelf: true };
  }

  const pending =
    policy.currentPolicy.fetchStatus === 'fetching' ||
    policy.currentPolicy.status === 'pending';
  return {
    verdict: 'unknown',
    isSelf: true,
    cause: pending ? 'policy_pending' : 'policy_failed',
    retry: pending ? null : 'policy',
  };
}
