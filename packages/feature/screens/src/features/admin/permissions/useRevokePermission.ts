import {
  type QueryClient,
  type UseMutationResult,
  queryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';

import { isAdminReadDenied, readAdminList, writeAdminList } from '../../../lib/api/admin-read-denial';
import { errorMapper } from '../../../lib/api/errorMapper';
import { fetchPermissionGrants, revokePermission } from '../../../lib/api/permission-admin';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import type { ApiError } from '../../../lib/api/types';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { useHostNotice } from '../../../lib/host/host-seam';
import type { PermissionDenyAdminItem, PermissionGrantAdminItem, RevokePermissionResult } from '@ap/feature-shared';

export const permissionGrantsListKey = ['permission-grants', 'admin'] as const;
export const permissionDeniesListKey = ['permission-denies', 'admin'] as const;

/** The one grants list read every screen shares, so a denial recorded by any of them applies to all (#3323). */
export function permissionGrantsListQuery(client: QueryClient) {
  return queryOptions({
    queryKey: permissionGrantsListKey,
    queryFn: ({ signal }) =>
      readAdminList<PermissionGrantAdminItem[]>(client, permissionGrantsListKey, [], () =>
        fetchPermissionGrants(signal),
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
      if (args.kind === 'grants') onGrantRevoked?.(args.id);
      else if (!isAdminReadDenied(queryClient)) {
        await queryClient.cancelQueries({ queryKey: permissionDeniesListKey, exact: true });
        writeAdminList<PermissionDenyAdminItem[]>(queryClient, permissionDeniesListKey, current =>
          current?.filter(deny => deny.id !== args.id),
        );
      }
      notify({
        tone: 'success',
        message:
          args.kind === 'grants'
            ? ADMIN_PERMISSIONS_COPY.revokeSuccess
            : ADMIN_PERMISSIONS_COPY.liftSuccess,
      });
      const refresh = Promise.all([
        queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }),
        queryClient.invalidateQueries({ queryKey: permissionDeniesListKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
      ]);
      if (args.kind === 'grants') await refresh;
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
