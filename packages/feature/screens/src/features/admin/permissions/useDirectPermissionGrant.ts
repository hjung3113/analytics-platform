import { type QueryClient, type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

import { adminSessionQuery, adminWriteDenied, canReadAdminLists } from '../../../lib/api/admin-read-denial';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { createDirectPermissionGrant, createDirectPermissionGrantBatch } from '../../../lib/api/permission-admin';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import { permissionRequestsMineKey } from '../../../lib/api/permission-requests';
import type { ApiError } from '../../../lib/api/types';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { useHostNotice } from '../../../lib/host/host-seam';
import type { DirectPermissionGrant, DirectPermissionGrantBatch, PermissionGrantAdminItem } from '@ap/feature-shared';

import { permissionRequestsReviewKey } from './useDecidePermissionRequest.js';
import { permissionDeniesListKey, permissionGrantsListKey } from './useRevokePermission.js';

function invalidateGrantQueries(queryClient: QueryClient) {
  return Promise.all([
    permissionGrantsListKey, permissionDeniesListKey, permissionRequestsMineKey, permissionRequestsReviewKey,
    ['permission-check'], ['managed-system-scope'], permissionScopeKey, ['permission-grant-options'],
  ].map(queryKey => queryClient.invalidateQueries({ queryKey })));
}

export interface DirectPermissionGrantArgs {
  body: DirectPermissionGrant;
  idempotencyKey: string;
}

export function useDirectPermissionGrantBatch(cacheReturnedGrant: (item: PermissionGrantAdminItem) => void) {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }: { body: DirectPermissionGrantBatch; idempotencyKey: string }) =>
      createDirectPermissionGrantBatch(body, idempotencyKey),
    retry: false,
    onMutate: () => adminSessionQuery(queryClient),
    onSuccess: (result, _args, session) => {
      // A late answer after a session reset or a denial must not add rows to the lists of that later state.
      if (session !== adminSessionQuery(queryClient)) return;
      if (canReadAdminLists(queryClient)) result.items.forEach(cacheReturnedGrant);
      notify({ tone: 'success', message: ADMIN_PERMISSIONS_COPY.directGrant.batchSuccess(result.items.length) });
      void invalidateGrantQueries(queryClient);
    },
    onError: (error, _args, session) => {
      if (session === adminSessionQuery(queryClient)) adminWriteDenied(queryClient, permissionGrantsListKey, error);
    },
  });
}

export function useDirectPermissionGrant(
  cacheReturnedGrant: (item: PermissionGrantAdminItem) => void,
): UseMutationResult<PermissionGrantAdminItem, ApiError, DirectPermissionGrantArgs> {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();

  return useMutation({
    mutationFn: ({ body, idempotencyKey }) => createDirectPermissionGrant(body, idempotencyKey),
    retry: false,
    onMutate: () => adminSessionQuery(queryClient),
    onSuccess: (item, _args, session) => {
      if (session !== adminSessionQuery(queryClient)) return;
      if (canReadAdminLists(queryClient)) cacheReturnedGrant(item);
      notify({ tone: 'success', message: ADMIN_PERMISSIONS_COPY.directGrant.success });
      void invalidateGrantQueries(queryClient);
    },
    onError: (error, _args, session) => {
      if (session !== adminSessionQuery(queryClient)) return;
      adminWriteDenied(queryClient, permissionGrantsListKey, error);
      notify({ tone: 'error', message: mapUnknownError(error).message });
    },
  });
}
