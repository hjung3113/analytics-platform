import {
  type QueryClient,
  type UseMutationResult,
  queryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';

import { isAdminReadDenied, readAdminList } from '../../../lib/api/admin-read-denial';
import { errorMapper } from '../../../lib/api/errorMapper';
import { fetchPermissionGrants, revokePermission } from '../../../lib/api/permission-admin';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import type { ApiError } from '../../../lib/api/types';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { useHostNotice } from '../../../lib/host/host-seam';
import type { PermissionGrantAdminItem, RevokePermissionResult } from '@ap/feature-shared';

export const permissionGrantsListKey = ['permission-grants', 'admin'] as const;
export const permissionDeniesListKey = ['permission-denies', 'admin'] as const;

/**
 * Grants a screen received from a write but a lagging list read may not include yet, per query client. The shared
 * list read merges them once, so every screen that reads the list keeps them, whichever screen starts the read.
 */
const returnedGrants = new WeakMap<QueryClient, Map<string, PermissionGrantAdminItem>>();

function returnedGrantsOf(client: QueryClient): Map<string, PermissionGrantAdminItem> {
  let carry = returnedGrants.get(client);
  if (!carry) {
    carry = new Map();
    returnedGrants.set(client, carry);
  }
  return carry;
}

/** Keeps a grant a write returned until the next authorized list read has run once. */
export function carryReturnedGrant(client: QueryClient, item: PermissionGrantAdminItem): void {
  returnedGrantsOf(client).set(item.id, item);
}

/** Forgets a returned grant (revoked), or all of them (a denial: none may reappear after recovery). */
export function dropReturnedGrants(client: QueryClient, id?: string): void {
  if (id === undefined) returnedGrantsOf(client).clear();
  else returnedGrantsOf(client).delete(id);
}

/** The one grants list read every screen shares, so a denial recorded by any of them applies to all (#3323). */
export function permissionGrantsListQuery(client: QueryClient) {
  return queryOptions({
    queryKey: permissionGrantsListKey,
    queryFn: async ({ signal }) => {
      const carry = returnedGrantsOf(client);
      let items: PermissionGrantAdminItem[];
      try {
        items = await readAdminList<PermissionGrantAdminItem[]>(client, permissionGrantsListKey, [], () =>
          fetchPermissionGrants(signal),
        );
      } catch (error) {
        if (isAdminReadDenied(client)) carry.clear();
        throw error;
      }
      const missing = [...carry.values()].filter(
        (item) =>
          !items.some((current) => current.id === item.id) &&
          (item.expires_at === null || Date.parse(item.expires_at) > Date.now()),
      );
      carry.clear();
      return [...missing, ...items];
    },
    retry: false,
  });
}

export interface RevokePermissionArgs {
  kind: 'grants' | 'denies';
  id: string;
  reason: string;
  idempotencyKey: string;
}

export function useRevokePermission(
  onGrantRevoked?: (id: string) => void,
): UseMutationResult<RevokePermissionResult, ApiError, RevokePermissionArgs> {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();

  return useMutation({
    mutationFn: ({ kind, id, reason, idempotencyKey }: RevokePermissionArgs) =>
      revokePermission(kind, id, reason, idempotencyKey),
    onSuccess: async (_result, args) => {
      if (args.kind === 'grants') onGrantRevoked?.(args.id);
      notify({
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
      ]);
    },
    onError: async (error: ApiError, args) => {
      notify({ tone: 'error', message: errorMapper(error.envelope).message });
      if (error.code === 'conflict.permission_not_active' || error.code === 'not_found.record') {
        if (args.kind === 'grants') onGrantRevoked?.(args.id);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }),
          queryClient.invalidateQueries({ queryKey: permissionDeniesListKey }),
          queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
        ]);
      }
    },
  });
}
