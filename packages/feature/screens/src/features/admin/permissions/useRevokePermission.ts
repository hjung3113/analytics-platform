import {
  CancelledError,
  type QueryClient,
  type UseMutationResult,
  queryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';

import { adminDataBoundary, adminWriteDenied, canAcceptAdminWrite, canReadAdminLists, isCurrentAdminData, readAdminList } from '../../../lib/api/admin-read-denial';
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
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { permissionCheckRootKey } from '../../../lib/cross-system/usePermissionCheckBridge';

export const permissionGrantsListKey = ['permission-grants', 'admin'] as const;
export const permissionDeniesListKey = ['permission-denies', 'admin'] as const;

/**
 * Grants a write returned that a lagging list read may not include yet. They live in the query cache, so a session
 * reset clears them. The shared list read
 * merges them into its next accepted result once, whichever screen starts that read.
 */
const returnedGrantsKey = ['permission-grants-returned'] as const;

export type GrantListItem = PermissionGrantAdminItem & { awaitingListRead?: true };

/** The carry is displayable until the list catches up. The server list alone confirms a grant. */
export function awaitingGrantListRead(item: PermissionGrantAdminItem): GrantListItem {
  return { ...item, awaitingListRead: true };
}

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
      readAdminList<GrantListItem[]>(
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
          return [...missing.map(awaitingGrantListRead), ...items];
        } },
      ),
    behavior: withdrawOnRefusal<GrantListItem[]>(),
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
            ? copy.revokeSuccess
            : copy.liftSuccess,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: permissionGrantsListKey }),
        queryClient.invalidateQueries({ queryKey: permissionDeniesListKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeCandidatesKey }),
        queryClient.invalidateQueries({ queryKey: permissionCheckRootKey }),
      ]);
    },
    onError: async (error: ApiError, args, boundary) => {
      if (error instanceof CancelledError || args.signal?.aborted) return;
      if (!isCurrentAdminData(queryClient, boundary)) return;
      adminWriteDenied(queryClient, args.kind === 'grants' ? permissionGrantsListKey : permissionDeniesListKey, error);
      if (feedback === 'toast') notify({ tone: 'error', message: errorMapper(error.envelope, { lang }).message });
      if (error.code === 'conflict.permission_not_active' || error.code === 'not_found.record') {
        if (args.kind === 'grants') {
          dropReturnedGrant(queryClient, args.id);
          onGrantRevoked?.(args.id);
        }
        await Promise.all([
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
    const list = client.getQueryState<GrantListItem[]>(permissionGrantsListKey);
    if (list?.status !== 'success') return PERMISSION_GRANTS_COPY[lang].confirmList;
    const active = list.data?.find(grant => grant.id === id);
    if (!active) return 'gone';
    if (active.awaitingListRead) return PERMISSION_GRANTS_COPY[lang].confirmList;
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
