import { type QueryClient, type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

import { adminDataBoundary, adminWriteDenied, canAcceptAdminWrite, isCurrentAdminData } from '../../../lib/api/admin-read-denial';
import { refreshSaveRead } from '../../../lib/query/useSaveFrame';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { createDirectPermissionGrant, createDirectPermissionGrantBatch } from '../../../lib/api/permission-admin';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import { permissionScopeCandidatesKey } from '../../../lib/api/permission-scope-candidates';
import { permissionRequestsMineKey } from '../../../lib/api/permission-requests';
import type { ApiError } from '../../../lib/api/types';
import { PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { useHostLang, useHostNotice } from '../../../lib/host/host-seam';
import type { DirectPermissionGrant, DirectPermissionGrantBatch, PermissionGrantAdminItem } from '@ap/feature-shared';

import { permissionRequestsReviewKey } from './useDecidePermissionRequest.js';
import { permissionDeniesListKey, permissionGrantsListKey } from './useRevokePermission.js';
import { permissionCheckRootKey } from '../../../lib/cross-system/usePermissionCheckBridge';

function invalidateGrantQueries(queryClient: QueryClient) {
  refreshSaveRead(queryClient, permissionGrantsListKey);
  return Promise.all([
    permissionDeniesListKey, permissionRequestsMineKey, permissionRequestsReviewKey,
    permissionCheckRootKey, ['managed-system-scope'], permissionScopeKey, permissionScopeCandidatesKey, ['permission-grant-options'],
  ].map(queryKey => queryClient.invalidateQueries({ queryKey })));
}

export interface DirectPermissionGrantArgs {
  body: DirectPermissionGrant;
  idempotencyKey: string;
}

export function useDirectPermissionGrantBatch(trackSavedGrant?: (id: string) => void) {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();
  const copy = PERMISSION_GRANTS_COPY[useHostLang()].directGrant;
  return useMutation({
    // A write that waited for the connection would go out after the review behind it changed.
    networkMode: 'always',
    mutationFn: ({ body, idempotencyKey }: { body: DirectPermissionGrantBatch; idempotencyKey: string }) =>
      createDirectPermissionGrantBatch(body, idempotencyKey),
    retry: false,
    onMutate: () => adminDataBoundary(queryClient),
    onSuccess: (result, _args, boundary) => {
      // A late answer after a session reset or a denial must not affect the selection in that later state.
      if (!canAcceptAdminWrite(queryClient, boundary)) return;
      for (const { id } of result.items) trackSavedGrant?.(id);
      notify({ tone: 'success', message: copy.batchSuccess(result.items.length) });
      void invalidateGrantQueries(queryClient);
    },
    onError: (error, _args, boundary) => {
      if (isCurrentAdminData(queryClient, boundary)) adminWriteDenied(queryClient, permissionGrantsListKey, error);
    },
  });
}

export function useDirectPermissionGrant(
  trackSavedGrant?: (id: string) => void,
): UseMutationResult<PermissionGrantAdminItem, ApiError, DirectPermissionGrantArgs> {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();
  const lang = useHostLang();
  const copy = PERMISSION_GRANTS_COPY[lang].directGrant;

  return useMutation({
    // A write that waited for the connection would go out after the review behind it changed.
    networkMode: 'always',
    mutationFn: ({ body, idempotencyKey }) => createDirectPermissionGrant(body, idempotencyKey),
    retry: false,
    onMutate: () => adminDataBoundary(queryClient),
    onSuccess: (item, _args, boundary) => {
      if (!canAcceptAdminWrite(queryClient, boundary)) return;
      trackSavedGrant?.(item.id);
      notify({ tone: 'success', message: copy.success });
      void invalidateGrantQueries(queryClient);
    },
    onError: (error, _args, boundary) => {
      if (!isCurrentAdminData(queryClient, boundary)) return;
      adminWriteDenied(queryClient, permissionGrantsListKey, error);
      notify({ tone: 'error', message: mapUnknownError(error, { lang }).message });
    },
  });
}
