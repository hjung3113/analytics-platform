import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  useConfirmedQueryValue,
  type ConfirmedQueryValue,
} from '../../../../lib/query/useConfirmedQueryValue';
import type { PermissionSelfApproval } from '../../settings/use-workspace-settings';
import {
  judgeSelfTargetedPermissionAction,
  WORKSPACE_SETTINGS_QUERY_KEY,
  type ReadFetchStatus,
  type ReadStatus,
} from '../self-targeted-permission-policy';

type PolicyPayload = { permission_self_approval: PermissionSelfApproval | undefined };

function createWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function readConfirmedPolicyFromCache(state: {
  status: ReadStatus;
  fetchStatus: ReadFetchStatus;
  isInvalidated: boolean;
  data: PermissionSelfApproval | undefined;
  error: Error | null;
}): ConfirmedQueryValue<PermissionSelfApproval> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const query = client.getQueryCache().build<PolicyPayload>(client, {
    queryKey: WORKSPACE_SETTINGS_QUERY_KEY,
  });
  query.setState({
    status: state.status,
    fetchStatus: state.fetchStatus,
    isInvalidated: state.isInvalidated,
    data: state.data !== undefined ? { permission_self_approval: state.data } : undefined,
    dataUpdatedAt: state.data !== undefined ? Date.now() : 0,
    error: state.error,
    errorUpdatedAt: state.error !== null ? Date.now() : 0,
  });
  const { result } = renderHook(
    () =>
      useConfirmedQueryValue<PolicyPayload, PermissionSelfApproval>(
        WORKSPACE_SETTINGS_QUERY_KEY,
        (payload) => payload.permission_self_approval,
      ),
    { wrapper: createWrapper(client) },
  );
  return result.current;
}

afterEach(() => {
  cleanup();
});

describe('judgeSelfTargetedPermissionAction and useConfirmedQueryValue', () => {
  it('rejects hand-built policy states at compile time', () => {
    const typecheckOnly = (
      knownPolicy: Extract<ConfirmedQueryValue<PermissionSelfApproval>, { state: 'known' }>,
      unknownPolicy: Extract<ConfirmedQueryValue<PermissionSelfApproval>, { state: 'unknown' }>,
    ) => {
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        {
          // @ts-expect-error -- hand-built known state lacks the unexported class brand
          currentPolicy: { state: 'known', value: 'allowed' },
        },
      );
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        {
          // @ts-expect-error -- hand-built unknown state lacks the unexported class brand
          currentPolicy: { state: 'unknown', pending: false },
        },
      );
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        {
          // @ts-expect-error -- hand-built ReadSnapshot object is rejected at compile time
          currentPolicy: { status: 'success', fetchStatus: 'idle', isInvalidated: false, data: 'allowed' },
        },
      );
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        {
          // @ts-expect-error -- spreading an unknown result drops the unexported class's protected brand
          currentPolicy: { ...unknownPolicy, state: 'known', value: 'allowed' },
        },
      );
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        {
          // @ts-expect-error -- spreading a known result with a new value drops the unexported class's protected brand
          currentPolicy: { ...knownPolicy, value: 'allowed' },
        },
      );
    };
    expect(typeof typecheckOnly).toBe('function');
  });

  it('reacts immediately to invalidateQueries with refetchType none (C20)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<PolicyPayload>(WORKSPACE_SETTINGS_QUERY_KEY, {
      permission_self_approval: 'allowed',
    });

    const { result } = renderHook(
      () =>
        useConfirmedQueryValue<PolicyPayload, PermissionSelfApproval>(
          WORKSPACE_SETTINGS_QUERY_KEY,
          (payload) => payload.permission_self_approval,
        ),
      { wrapper: createWrapper(client) },
    );

    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { currentPolicy: result.current },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: true });

    await act(async () => {
      await client.invalidateQueries({
        queryKey: WORKSPACE_SETTINGS_QUERY_KEY,
        refetchType: 'none',
      });
    });

    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: true },
        { currentPolicy: result.current },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: true,
      cause: 'policy_failed',
      retry: 'policy',
    });
  });

  it('allows actions targeting another person even when policy is pending, failed, or forbidden', () => {
    const pendingPolicy = readConfirmedPolicyFromCache({
      status: 'pending',
      fetchStatus: 'fetching',
      isInvalidated: false,
      data: undefined,
      error: null,
    });
    expect(
      judgeSelfTargetedPermissionAction(
        { kind: 'known', isSelf: false },
        { recordPolicy: 'forbidden', currentPolicy: pendingPolicy },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: false });

    const failedPolicy = readConfirmedPolicyFromCache({
      status: 'error',
      fetchStatus: 'idle',
      isInvalidated: false,
      data: undefined,
      error: new Error('boom'),
    });
    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'other',
          signedInActorId: 'admin',
          identityPending: false,
        },
        { currentPolicy: failedPolicy },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: false });
  });

  it('returns unknown when signed-in identity is absent (pending or failed)', () => {
    const allowedPolicy = readConfirmedPolicyFromCache({
      status: 'success',
      fetchStatus: 'idle',
      isInvalidated: false,
      data: 'allowed',
      error: null,
    });
    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'admin',
          signedInActorId: undefined,
          identityPending: true,
        },
        { currentPolicy: allowedPolicy },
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
        { currentPolicy: allowedPolicy },
      ),
    ).toEqual({
      verdict: 'unknown',
      isSelf: null,
      cause: 'identity_failed',
      retry: 'identity',
    });
  });

  it('allows self-targeted actions only when identity and current policy are known to allow them', () => {
    const allowedPolicy = readConfirmedPolicyFromCache({
      status: 'success',
      fetchStatus: 'idle',
      isInvalidated: false,
      data: 'allowed',
      error: null,
    });
    expect(
      judgeSelfTargetedPermissionAction(
        {
          kind: 'compare',
          targetActorId: 'admin',
          signedInActorId: 'admin',
          identityPending: false,
        },
        { currentPolicy: allowedPolicy },
      ),
    ).toEqual({ verdict: 'allowed', isSelf: true });
  });

  const STATUSES = ['pending', 'success', 'error'] as const;
  const FETCH_STATUSES = ['idle', 'fetching', 'paused'] as const;
  const INVALIDATED_VALUES = [false, true] as const;
  const DATA_VALUES = [undefined, 'allowed', 'forbidden'] as const;
  const ERROR_VALUES = [false, true] as const;

  // Only these combinations are known: last finished read succeeded, idle, not invalidated, no error, data present.
  const KNOWN_COMBINATIONS = new Set([
    'success|idle|false|allowed|false',
    'success|idle|false|forbidden|false',
  ]);

  const ALL_READ_STATES = STATUSES.flatMap((status) =>
    FETCH_STATUSES.flatMap((fetchStatus) =>
      INVALIDATED_VALUES.flatMap((isInvalidated) =>
        DATA_VALUES.flatMap((data) =>
          ERROR_VALUES.map((hasError) => ({
            label: `${status}|${fetchStatus}|${isInvalidated}|${String(data)}|${hasError}`,
            status,
            fetchStatus,
            isInvalidated,
            data,
            hasError,
          })),
        ),
      ),
    ),
  );

  it.each(ALL_READ_STATES)(
    'treats cache state $label as known only when explicitly named, and keeps a forbidding selected request forbidding',
    ({ label, status, fetchStatus, isInvalidated, data, hasError }) => {
      const currentPolicy = readConfirmedPolicyFromCache({
        status,
        fetchStatus,
        isInvalidated,
        data,
        error: hasError ? new Error('boom') : null,
      });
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
