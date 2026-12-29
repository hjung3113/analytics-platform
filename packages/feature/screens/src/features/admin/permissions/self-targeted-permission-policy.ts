import type { MeResponse } from '../../../lib/api/me';
import type { ConfirmedQueryValue } from '../../../lib/query/useConfirmedQueryValue';
import type { PermissionSelfApproval } from '../settings/use-workspace-settings.js';

export const WORKSPACE_SETTINGS_QUERY_KEY = ['workspace-settings'] as const;

export type ReadStatus = 'pending' | 'success' | 'error';
export type ReadFetchStatus = 'idle' | 'fetching' | 'paused';

export interface MeQueryLike {
  data: Pick<MeResponse, 'actor'> | undefined;
  status?: ReadStatus;
  fetchStatus?: ReadFetchStatus;
  isPending?: boolean;
  isError?: boolean;
  isFetching?: boolean;
}

/**
 * Keeps the signed-in Actor ID confirmed for the active session across
 * transient background `/me` refresh failures (TanStack Query preserves `data`
 * on background errors), while the feature bridge clears the query cache and
 * remounts the screen root on session change or retirement.
 */
export function useConfirmedSessionActor(me: MeQueryLike): {
  signedInActorId: string | undefined;
  identityPending: boolean;
} {
  const signedInActorId = me.data?.actor.id;
  const status: ReadStatus =
    me.status ?? (me.isError ? 'error' : signedInActorId !== undefined ? 'success' : 'pending');
  const fetchStatus: ReadFetchStatus =
    me.fetchStatus ?? (me.isFetching ? 'fetching' : 'idle');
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
  /** Confirmed workspace or grant-options policy value from `useConfirmedQueryValue`. */
  currentPolicy: ConfirmedQueryValue<PermissionSelfApproval>;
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
 * - Otherwise, a self-targeted action follows the current policy only when its read is confirmed
 *   by {@link useConfirmedQueryValue}; every unconfirmed read state is unknown.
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

  if (policy.currentPolicy.state === 'known') {
    return policy.currentPolicy.value === 'allowed'
      ? { verdict: 'allowed', isSelf: true }
      : { verdict: 'blocked', isSelf: true };
  }

  return {
    verdict: 'unknown',
    isSelf: true,
    cause: policy.currentPolicy.pending ? 'policy_pending' : 'policy_failed',
    retry: policy.currentPolicy.pending ? null : 'policy',
  };
}
