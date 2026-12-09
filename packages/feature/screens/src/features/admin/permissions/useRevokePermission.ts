import {
  CancelledError,
  type QueryClient,
  type UseMutationResult,
  queryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';

import { adminDataBoundary, adminWriteDenied, canAcceptAdminWrite, canReadAdminLists, isCurrentAdminData, readAdminList } from '../../../lib/api/admin-read-denial';
import type { ApiError } from '../../../lib/api/types';
import { errorMapper } from '../../../lib/api/errorMapper';
import { fetchPermissionGrants, revokePermission } from '../../../lib/api/permission-admin';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { useHostNotice } from '../../../lib/host/host-seam';
import type { PermissionGrantAdminItem, RevokePermissionResult } from '@ap/feature-shared';
import { permissionCheckRootKey } from '../../../lib/cross-system/usePermissionCheckBridge';

export const permissionGrantsListKey = ['permission-grants', 'admin'] as const;
export const permissionDeniesListKey = ['permission-denies', 'admin'] as const;

/**
 * Grants a write returned that a lagging list read may not include yet. They live in the query cache, so a session
 * reset clears them. The shared list read
 * merges them into its next accepted result once, whichever screen starts that read.
 */
const returnedGrantsKey = ['permission-grants-returned'] as const;

type ReturnedGrants = { boundary: object; items: PermissionGrantAdminItem[] };

function returnedGrantsOf(client: QueryClient): PermissionGrantAdminItem[] {
  const carry = client.getQueryData<ReturnedGrants>(returnedGrantsKey);
  if (!carry || !isCurrentAdminData(client, carry.boundary)) return [];
  return carry.items;
}

/** Keeps a grant a write returned until the next accepted list read has run once. Dropped while reads are denied. */
export function carryReturnedGrant(client: QueryClient, item: PermissionGrantAdminItem): void {
  if (!canReadAdminLists(client)) return;
  client.setQueryDefaults(returnedGrantsKey, { gcTime: Infinity, structuralSharing: false });
  client.setQueryData<ReturnedGrants>(returnedGrantsKey, {
    boundary: adminDataBoundary(client),
    items: [...returnedGrantsOf(client).filter((grant) => grant.id !== item.id), item],
  });
}

/** Forgets a returned grant, for example once it is revoked. */
export function dropReturnedGrant(client: QueryClient, id: string): void {
  const carry = returnedGrantsOf(client);
  if (carry.some((grant) => grant.id === id)) {
    client.setQueryData<ReturnedGrants>(returnedGrantsKey, current => current && { ...current, items: carry.filter((grant) => grant.id !== id) });
  }
}

/** The grants list read shared across admin surfaces. */
export function permissionGrantsListQuery(client: QueryClient) {
  return queryOptions({
    queryKey: permissionGrantsListKey,
    queryFn: ({ signal }) =>
      readAdminList<PermissionGrantAdminItem[]>(
        client,
        permissionGrantsListKey,
        () => fetchPermissionGrants(signal),
        { signal, accept: (items) => {
          const carry = returnedGrantsOf(client);
          const missing = carry.filter(
            (item) =>
              !items.some((current) => current.id === item.id) &&
              (item.expires_at === null || Date.parse(item.expires_at) > Date.now()),
          );
          client.removeQueries({ queryKey: returnedGrantsKey, exact: true });
          return [...missing, ...items];
        } },
      ),
    retry: false,
  });
}

export interface RevokePermissionArgs {
  kind: 'grants' | 'denies';
  id: string;
  reason: string;
  idempotencyKey: string;
  beforeSend?(): void;
  signal?: AbortSignal;
}

export class RevokeSendRefused extends CancelledError {
  constructor(readonly refusal: string | { kind: 'unavailable' }) {
    super();
  }
}

export function useRevokePermission(
  onGrantRevoked?: (id: string) => void,
  { feedback = 'toast' }: { feedback?: 'toast' | 'inline' } = {},
): UseMutationResult<RevokePermissionResult, ApiError, RevokePermissionArgs, object> {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();

  return useMutation({
    mutationFn: ({ kind, id, reason, idempotencyKey, beforeSend, signal }: RevokePermissionArgs) =>
      revokePermission(kind, id, reason, idempotencyKey, { ...(signal && { signal }), ...(beforeSend && { beforeSend }) }),
    onMutate: () => adminDataBoundary(queryClient),
    onSuccess: async (_result, args, boundary) => {
      if (!canAcceptAdminWrite(queryClient, boundary)) return;
      if (args.kind === 'grants') {
        // Every revoking screen drops the returned copy, so the next list read cannot bring the grant back.
        dropReturnedGrant(queryClient, args.id);
        onGrantRevoked?.(args.id);
      }
      if (feedback === 'toast') notify({
        tone: 'success',
        message:
          args.kind === 'grants'
            ? ADMIN_PERMISSIONS_COPY.revokeSuccess
            : ADMIN_PERMISSIONS_COPY.liftSuccess,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }),
        queryClient.invalidateQueries({ queryKey: permissionDeniesListKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
        queryClient.invalidateQueries({ queryKey: permissionCheckRootKey }),
      ]);
    },
    onError: async (error: ApiError, args, boundary) => {
      if (error instanceof CancelledError || args.signal?.aborted) return;
      if (!isCurrentAdminData(queryClient, boundary)) return;
      adminWriteDenied(queryClient, args.kind === 'grants' ? permissionGrantsListKey : permissionDeniesListKey, error);
      if (feedback === 'toast') notify({ tone: 'error', message: errorMapper(error.envelope).message });
      if (error.code === 'conflict.permission_not_active' || error.code === 'not_found.record') {
        if (args.kind === 'grants') {
          dropReturnedGrant(queryClient, args.id);
          onGrantRevoked?.(args.id);
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }),
          queryClient.invalidateQueries({ queryKey: permissionDeniesListKey }),
          queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
        ]);
      }
    },
  });
}
