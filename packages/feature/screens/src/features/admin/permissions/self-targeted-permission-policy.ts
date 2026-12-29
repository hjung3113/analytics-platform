import type { PermissionSelfApproval } from '../settings/use-workspace-settings.js';

export type SelfTargetedActionTarget =
  | { kind: 'known'; isSelf: boolean }
  | {
      kind: 'compare';
      targetActorId: string;
      signedInActorId: string | undefined;
      identityPending: boolean;
      identityFailed: boolean;
    };

export interface SelfTargetedPolicyInput {
  /** Policy carried by a selected record, when present. */
  recordPolicy?: PermissionSelfApproval | undefined;
  /** Current workspace or server policy snapshot; undefined when pending, reset, or unavailable. */
  currentPolicy: PermissionSelfApproval | undefined;
  /** True while the current policy read is pending or fetching. */
  policyPending: boolean;
  /** True when the current policy read has failed and is not actively fetching. */
  policyFailed: boolean;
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
 * - Actions targeting the signed-in person are allowed only when the current policy is
 *   known to allow them and no selected record already forbids them.
 * - Unknown signed-in identity or unknown policy blocks the action until resolved.
 */
export function judgeSelfTargetedPermissionAction(
  target: SelfTargetedActionTarget,
  policy: SelfTargetedPolicyInput,
): SelfTargetedActionDecision {
  let isSelf: boolean;
  if (target.kind === 'known') {
    isSelf = target.isSelf;
  } else {
    if (target.identityFailed || target.signedInActorId === undefined) {
      const pending = target.identityPending && !target.identityFailed;
      return {
        verdict: 'unknown',
        isSelf: null,
        cause: pending ? 'identity_pending' : 'identity_failed',
        retry: pending ? null : 'identity',
      };
    }
    isSelf = target.targetActorId === target.signedInActorId;
  }

  if (!isSelf) {
    return { verdict: 'allowed', isSelf: false };
  }

  if (policy.recordPolicy === 'forbidden' || policy.currentPolicy === 'forbidden') {
    return { verdict: 'blocked', isSelf: true };
  }

  if (!policy.policyFailed && policy.currentPolicy === 'allowed') {
    return { verdict: 'allowed', isSelf: true };
  }

  const pending = policy.policyPending && !policy.policyFailed;
  return {
    verdict: 'unknown',
    isSelf: true,
    cause: pending ? 'policy_pending' : 'policy_failed',
    retry: pending ? null : 'policy',
  };
}
