import { describe, expect, it } from 'vitest';

import { judgeSelfTargetedPermissionAction } from '../self-targeted-permission-policy';

describe('judgeSelfTargetedPermissionAction', () => {
  it('allows actions targeting another person even when policy is pending, failed, or forbidden', () => {
    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: false },
        { recordPolicy: 'forbidden', currentPolicy: undefined, policyPending: true, policyFailed: false },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: false });

    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'other',
          signedInActorId: 'admin',
          identityPending: false,
          identityFailed: false,
        },
        { currentPolicy: undefined, policyPending: false, policyFailed: true },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: false });
  });

  it('returns unknown when signed-in identity is pending or failed', () => {
    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'admin',
          signedInActorId: undefined,
          identityPending: true,
          identityFailed: false,
        },
        { currentPolicy: 'allowed', policyPending: false, policyFailed: false },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: null,
      cause: 'identity_pending',
      retry: null,
    });

    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'other',
          signedInActorId: undefined,
          identityPending: false,
          identityFailed: true,
        },
        { currentPolicy: 'allowed', policyPending: false, policyFailed: false },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: null,
      cause: 'identity_failed',
      retry: 'identity',
    });
  });

  it('blocks self-targeted actions when either the selected record or current policy forbids them', () => {
    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { recordPolicy: 'forbidden', currentPolicy: undefined, policyPending: true, policyFailed: false },
      ),
    ).toEqual({ verdict: 'blocked', isSelf: true });

    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { recordPolicy: 'forbidden', currentPolicy: 'allowed', policyPending: false, policyFailed: false },
      ),
    ).toEqual({ verdict: 'blocked', isSelf: true });

    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { recordPolicy: 'allowed', currentPolicy: 'forbidden', policyPending: false, policyFailed: false },
      ),
    ).toEqual({ verdict: 'blocked', isSelf: true });
  });

  it('returns unknown for self-targeted actions when current policy is pending, discarded, or failed', () => {
    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { recordPolicy: 'allowed', currentPolicy: undefined, policyPending: true, policyFailed: false },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: true,
      cause: 'policy_pending',
      retry: null,
    });

    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { recordPolicy: 'allowed', currentPolicy: undefined, policyPending: false, policyFailed: true },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: true,
      cause: 'policy_failed',
      retry: 'policy',
    });

    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { recordPolicy: 'allowed', currentPolicy: 'allowed', policyPending: false, policyFailed: true },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: true,
      cause: 'policy_failed',
      retry: 'policy',
    });
  });

  it('allows self-targeted actions only when identity and current policy are known to allow them', () => {
    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'admin',
          signedInActorId: 'admin',
          identityPending: false,
          identityFailed: false,
        },
        { currentPolicy: 'allowed', policyPending: false, policyFailed: false },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: true });
  });
});
