import {
  CancelledError,
  type QueryClient,
  type UseMutationResult,
  queryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';

import { adminDataBoundary, adminWriteDenied, canAcceptAdminWrite, canReadAdminLists, isCurrentAdminData, readAdminList } from '../../../lib/api/admin-read-denial';
import { refreshSaveRead } from '../../../lib/query/useSaveFrame';
import { ApiError, isRateLimited, rateLimitWaitSeconds } from '../../../lib/api/types';
import { errorMapper, mapUnknownError } from '../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { fetchPermissionGrants, revokePermission } from '../../../lib/api/permission-admin';
import { permissionScopeKey } from '../../../lib/api/permission-reads';
import { permissionScopeCandidatesKey } from '../../../lib/api/permission-scope-candidates';
import { BATCH_WRITE_UNCONFIRMED_COPY, PERMISSION_BATCH_REVOKE_COPY } from '../../../lib/copy/admin-permissions';
import { PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { useHostLang, useHostNotice } from '../../../lib/host/host-seam';
import type { PermissionGrantAdminItem, RevokePermissionResult } from '@ap/feature-shared';
import { permissionCheckRootKey } from '../../../lib/cross-system/usePermissionCheckBridge';

export const permissionGrantsListKey = ['permission-grants', 'admin'] as const;
export const permissionDeniesListKey = ['permission-denies', 'admin'] as const;

/** The grants list read shared across admin surfaces. */
export function permissionGrantsListQuery(client: QueryClient) {
  return queryOptions({
    queryKey: permissionGrantsListKey,
    queryFn: ({ signal }) =>
      readAdminList<PermissionGrantAdminItem[]>(
        client,
        permissionGrantsListKey,
        () => fetchPermissionGrants(signal),
        { signal },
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

class RevokeSendRefused extends CancelledError {
  constructor(readonly refusal: string) {
    super();
  }
}

export function useRevokePermission(
  onGrantRevoked?: (id: string) => void,
  { feedback = 'toast', waitsForConnection = false }: {
    feedback?: 'toast' | 'inline';
    /** Only for a caller whose `beforeSend` checks again: the write can go out after its screen has changed or closed. */
    waitsForConnection?: boolean;
  } = {},
): UseMutationResult<RevokePermissionResult, ApiError, RevokePermissionArgs, object> {
  const queryClient = useQueryClient();
  const { notify } = useHostNotice();
  const lang = useHostLang();
  const copy = PERMISSION_GRANTS_COPY[lang];

  return useMutation({
    networkMode: waitsForConnection ? 'online' : 'always',
    mutationFn: ({ kind, id, reason, idempotencyKey, beforeSend, signal }: RevokePermissionArgs) =>
      revokePermission(kind, id, reason, idempotencyKey, { ...(signal && { signal }), ...(beforeSend && { beforeSend }) }),
    onMutate: () => adminDataBoundary(queryClient),
    onSuccess: (_result, args, boundary) => {
      if (!canAcceptAdminWrite(queryClient, boundary)) return;
      if (args.kind === 'grants') {
        onGrantRevoked?.(args.id);
      }
      if (feedback === 'toast') notify({
        tone: 'success',
        message:
          args.kind === 'grants'
            ? copy.revokeSuccess
            : copy.liftSuccess,
      });
      if (waitsForConnection) {
        // The next batch item may need this read to decide whether it still exists.
        void queryClient.invalidateQueries({ queryKey: permissionGrantsListKey });
      } else {
        refreshSaveRead(queryClient, permissionGrantsListKey);
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: permissionDeniesListKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeCandidatesKey }),
        queryClient.invalidateQueries({ queryKey: permissionCheckRootKey }),
      ]);
    },
    onError: (error: ApiError, args, boundary) => {
      if (error instanceof CancelledError || args.signal?.aborted) return;
      if (!isCurrentAdminData(queryClient, boundary)) return;
      adminWriteDenied(queryClient, args.kind === 'grants' ? permissionGrantsListKey : permissionDeniesListKey, error);
      if (feedback === 'toast') notify({ tone: 'error', message: errorMapper(error.envelope, { lang }).message });
      if (error.code === 'conflict.permission_not_active' || error.code === 'not_found.record') {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }),
          queryClient.invalidateQueries({ queryKey: permissionDeniesListKey }),
          queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
          queryClient.invalidateQueries({ queryKey: permissionScopeCandidatesKey }),
        ]);
      }
    },
  });
}

type BatchRevokeRequest = {
  id: string;
  reason: string | undefined;
  idempotencyKey: string;
  boundary: object;
};

export function useBatchRevokePermission(onGrantRevoked: (id: string) => void, reasonMaxLength: number) {
  const client = useQueryClient();
  const revoke = useRevokePermission(onGrantRevoked, { feedback: 'inline', waitsForConnection: true });
  const lang = useHostLang();
  const copy = PERMISSION_BATCH_REVOKE_COPY[lang];

  function canSend(id: string): string | null {
    if (!canReadAdminLists(client)) return copy.denied;
    const list = client.getQueryState<PermissionGrantAdminItem[]>(permissionGrantsListKey);
    if (list?.status !== 'success') return PERMISSION_GRANTS_COPY[lang].confirmList;
    const active = list.data?.find(grant => grant.id === id);
    if (!active) return 'gone';
    if (active.expires_at !== null && Date.parse(active.expires_at) <= Date.now()) return copy.inactive;
    return null;
  }

  function prepare(id: string, reason: string | undefined): BatchRevokeRequest {
    return { id, reason, idempotencyKey: mintIdempotencyKey(), boundary: adminDataBoundary(client) };
  }

  async function send(request: BatchRevokeRequest, { signal, confirmingUnknown }: { signal: AbortSignal; confirmingUnknown: boolean }) {
    const { id, reason, idempotencyKey, boundary } = request;
    const canWrite = () => !signal.aborted && canAcceptAdminWrite(client, boundary);
    const blocked = (message: string) => confirmingUnknown
      ? { kind: 'unknown', message } as const
      : { kind: 'refused', message } as const;
    if (!reason || reason.length > reasonMaxLength) return blocked(copy.reasonInvalid);
    if (!canWrite()) return blocked(copy.denied);
    const list = client.getQueryState(permissionGrantsListKey);
    if (!confirmingUnknown && list?.isInvalidated) {
      // Join the preceding write's refresh before deciding the next write.
      // A failed read leaves the record visible but closes the send gate.
      await client.fetchQuery(permissionGrantsListQuery(client)).catch(() => undefined);
      if (!canWrite()) return blocked(copy.denied);
    }
    const refusal = confirmingUnknown ? null : canSend(id);
    if (refusal !== null) return refusal === 'gone' ? { kind: 'gone' } as const : blocked(refusal);
    let sent = false;
    try {
      await revoke.mutateAsync({
        kind: 'grants', id, reason, idempotencyKey, signal,
        beforeSend: () => {
          // A paused mutation can resume after its grant or admin approval has changed.
          if (!canWrite()) throw new RevokeSendRefused(copy.denied);
          const refusal = confirmingUnknown ? null : canSend(id);
          if (refusal !== null) throw new RevokeSendRefused(refusal);
          sent = true;
        },
      });
      return { kind: 'done' } as const;
    } catch (error) {
      if (error instanceof RevokeSendRefused) {
        return error.refusal === 'gone' ? { kind: 'gone' } as const : blocked(error.refusal);
      }
      const message = mapUnknownError(error, { lang }).message;
      if (!sent) return blocked(message);
      if (isRateLimited(error)) {
        if (!canWrite()) return blocked(copy.denied);
        return { kind: 'retry-after', seconds: rateLimitWaitSeconds(error), message } as const;
      }
      // A disconnected response, invalid success body or gateway failure can follow a committed revoke.
      if (!canWrite() || !(error instanceof ApiError) || error.status < 400 || error.status >= 500) {
        return { kind: 'unknown', message: BATCH_WRITE_UNCONFIRMED_COPY[lang] } as const;
      }
      return { kind: 'refused', message } as const;
    }
  }

  return { canSend, prepare, send };
}
