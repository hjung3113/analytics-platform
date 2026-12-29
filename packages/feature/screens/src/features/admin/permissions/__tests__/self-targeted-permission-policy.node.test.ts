import { describe, expect, it } from 'vitest';

import {
  judgeSelfTargetedPermissionAction,
  type ReadSnapshot,
} from '../self-targeted-permission-policy';
import type { PermissionSelfApproval } from '../../settings/use-workspace-settings';

function read(
  overrides: Partial<ReadSnapshot<PermissionSelfApproval>> = {},
): ReadSnapshot<PermissionSelfApproval> {
  return {
    status: 'success',
    fetchStatus: 'idle',
    isInvalidated: false,
    data: undefined,
    previousReadError: false,
    ...overrides,
  };
}

describe('judgeSelfTargetedPermissionAction', () => {
  it('allows actions targeting another person even when policy is pending, failed, or forbidden', () => {
    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: false },
        {
          recordPolicy: 'forbidden',
          currentPolicy: read({ status: 'pending', fetchStatus: 'fetching', data: undefined }),
        },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: false });

    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'other',
          signedInActorId: 'admin',
          identityPending: false,
        },
        {
          currentPolicy: read({ status: 'error', fetchStatus: 'idle', data: undefined }),
        },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: false });
  });

  it('returns unknown when signed-in identity is absent (pending or failed)', () => {
    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'admin',
          signedInActorId: undefined,
          identityPending: true,
        },
        { currentPolicy: read({ data: 'allowed' }) },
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
        },
        { currentPolicy: read({ data: 'allowed' }) },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: null,
      cause: 'identity_failed',
      retry: 'identity',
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
        },
        { currentPolicy: read({ data: 'allowed' }) },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: true });
  });

  const STATUSES = ['pending', 'success', 'error'] as const;
  const FETCH_STATUSES = ['idle', 'fetching', 'paused'] as const;
  const INVALIDATED_VALUES = [false, true] as const;
  const DATA_VALUES = [undefined, 'allowed', 'forbidden'] as const;
  const PREVIOUS_ERROR_VALUES = [false, true] as const;

  // Only these combinations are known: last finished read succeeded, idle, not invalidated, data present.
  const KNOWN_COMBINATIONS = new Set([
    'success|idle|false|allowed|false',
    'success|idle|false|allowed|true',
    'success|idle|false|forbidden|false',
    'success|idle|false|forbidden|true',
  ]);

  const ALL_READ_STATES = STATUSES.flatMap((status) =>
    FETCH_STATUSES.flatMap((fetchStatus) =>
      INVALIDATED_VALUES.flatMap((isInvalidated) =>
        DATA_VALUES.flatMap((data) =>
          PREVIOUS_ERROR_VALUES.map((previousReadError) => ({
            label: `${status}|${fetchStatus}|${isInvalidated}|${String(data)}|${previousReadError}`,
            status,
            fetchStatus,
            isInvalidated,
            data,
            previousReadError,
          })),
        ),
      ),
    ),
  );

  it.each(ALL_READ_STATES)(
    'treats read state $label as known only when explicitly named, and keeps a forbidding selected request forbidding',
    ({ label, status, fetchStatus, isInvalidated, data, previousReadError }) => {
      const currentPolicy: ReadSnapshot<PermissionSelfApproval> = {
        status,
        fetchStatus,
        isInvalidated,
        data,
        previousReadError,
      };
      const decision = judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { currentPolicy },
      );

      if (KNOWN_COMBINATIONS.has(label)) {
        expect(decision).toEqual(
          data === 'allowed'
            ? { verdict: 'allowed', isSelf: true }
            : { verdict: 'blocked', isSelf: true },
        );
      } else {
        const pending = fetchStatus === 'fetching' || status === 'pending';
        expect(decision).toEqual({
          verdict: 'unknown',
          isSelf: true,
          cause: pending ? 'policy_pending' : 'policy_failed',
          retry: pending ? null : 'policy',
        });
      }

      expect(
        judgeSelfTargetedPermissionAction(
          { kind: 'known', isSelf: true },
          { recordPolicy: 'forbidden', currentPolicy },
        ),
      ).toEqual({ verdict: 'blocked', isSelf: true });
    },
  );
});
