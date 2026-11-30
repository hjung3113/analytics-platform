import {
  type QueryClient,
  type UseMutationResult,
  queryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';

import { isAdminReadDenied, readAdminList, registerAdminCache } from '../../../lib/api/admin-read-denial';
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
 * Grants a write returned that a lagging list read may not include yet. They live in the query cache, so a session
 * reset clears them, and are registered with the admin read denial, so a denial clears them too. The shared list read
 * merges them into its next accepted result once, whichever screen starts that read.
 */
const returnedGrantsKey = ['permission-grants-returned'] as const;

function returnedGrantsOf(client: QueryClient): PermissionGrantAdminItem[] {
  return client.getQueryData<PermissionGrantAdminItem[]>(returnedGrantsKey) ?? [];
}

/** Keeps a grant a write returned until the next accepted list read has run once. Dropped while reads are denied. */
export function carryReturnedGrant(client: QueryClient, item: PermissionGrantAdminItem): void {
  if (isAdminReadDenied(client)) return;
  registerAdminCache(client, returnedGrantsKey, []);
  client.setQueryDefaults(returnedGrantsKey, { gcTime: Infinity, staleTime: Infinity });
  client.setQueryData(returnedGrantsKey, [...returnedGrantsOf(client).filter((grant) => grant.id !== item.id), item]);
}

/** Forgets a returned grant, for example once it is revoked. */
export function dropReturnedGrant(client: QueryClient, id: string): void {
  const carry = returnedGrantsOf(client);
  if (carry.some((grant) => grant.id === id)) {
    client.setQueryData(returnedGrantsKey, carry.filter((grant) => grant.id !== id));
  }
}

/** The one grants list read every screen shares, so a denial recorded by any of them applies to all (#3323). */
export function permissionGrantsListQuery(client: QueryClient) {
  return queryOptions({
    queryKey: permissionGrantsListKey,
    queryFn: ({ signal }) =>
      readAdminList<PermissionGrantAdminItem[]>(
        client,
        permissionGrantsListKey,
        [],
        () => fetchPermissionGrants(signal),
        { signal, accept: (items) => {
          const missing = returnedGrantsOf(client).filter(
            (item) =>
              !items.some((current) => current.id === item.id) &&
              (item.expires_at === null || Date.parse(item.expires_at) > Date.now()),
          );
          // Only an existing carry is emptied: `carryReturnedGrant` creates the entry with its lifetime defaults.
          if (returnedGrantsOf(client).length > 0) client.setQueryData(returnedGrantsKey, []);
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
      if (args.kind === 'grants') {
        // Every revoking screen drops the returned copy, so the next list read cannot bring the grant back.
        dropReturnedGrant(queryClient, args.id);
        onGrantRevoked?.(args.id);
      }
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
