import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react';
import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { isFocusUnclaimed } from '@ap/ui';

import { isRequestablePermissionState } from '../api/permission-request-progress';
import type { PermissionCheckResponse } from '../api/permission-reads';
import { ApiError, isPermissionDenied } from '../api/types';
import { noteListDenial } from '../query/read-retention';
import { permissionCheckStatus } from './permission-check-status';
import { focusListDenialCard, useDenialFocusReturn } from './useDenialFocusReturn';
import { permissionCheckQueryKey, usePermissionCheckBridge } from './usePermissionCheckBridge';

export { focusListDenialCard } from './useDenialFocusReturn';

type ListDenialRequest = { capability: string; managedSystemId: string; pending?: boolean };
type ScopedListBlock = { state: 'blocked'; roleRequired: boolean; request: ListDenialRequest | null };
type ScopedListRecheck = { lastBlocked?: ScopedListBlock | undefined; heldBlock?: undefined }
  | { heldBlock: ScopedListBlock | undefined; lastBlocked?: undefined };
const systemIdSchema = z.string().uuid();

export type ScopedEmptyListPermission =
  | { state: 'unchecked' | 'allowed' }
  | ({ state: 'checking' } & ScopedListRecheck)
  | ({ state: 'error'; retry: () => void } & ScopedListRecheck)
  | ScopedListBlock;

export function listSystemId(managedSystemId: string | undefined) {
  return managedSystemId === 'all' ? undefined : managedSystemId;
}

export function concreteListSystemId(value: unknown): string | undefined {
  return systemIdSchema.safeParse(value).data;
}

export function isListForbidden(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 403;
}

export function listForbiddenHint(error: unknown) {
  if (!isPermissionDenied(error) || error.detail?.reason === 'role_required') return undefined;
  return error.envelope.requestable_permission;
}

export function listForbiddenRequest(hint: ReturnType<typeof listForbiddenHint>, checkedSystemId?: string): ListDenialRequest | undefined {
  if (!hint) return undefined;
  const managedSystemId = concreteListSystemId(hint.managed_system_id ?? checkedSystemId);
  if (managedSystemId === undefined) return undefined;
  return { capability: hint.permission, managedSystemId };
}

/** An empty scoped result can mean the server filtered out every row the actor cannot read. */
export function useScopedEmptyListPermission({
  capability,
  managedSystemId,
  emptyLists,
  recheckPolicy = 'retain-request',
}: {
  capability: string;
  managedSystemId: string | undefined;
  /** The keys of the reads that answered with no rows; the decision explains those, and only those. */
  emptyLists: readonly (QueryKey | false)[];
  recheckPolicy?: 'hold-request' | 'retain-request';
}): ScopedEmptyListPermission {
  const systemId = concreteListSystemId(managedSystemId);
  const named = emptyLists.filter((key) => key !== false);
  const empty = named.length > 0;
  const enabled = empty && systemId !== undefined;
  const check = usePermissionCheckBridge({
    capability,
    ...(systemId === undefined ? {} : { managedSystemId: systemId }),
  }, {
    enabled,
    refetchOnWindowFocus: ({ state }) =>
      state.status === 'success' && state.fetchStatus !== 'fetching' && state.data?.decision.allow === false
        ? 'always'
        : true,
  });
  const client = useQueryClient();
  const refused = enabled && check.isSuccess && !check.data.decision.allow;
  const noteDenial = useEffectEvent(() => {
    if (systemId !== undefined) noteListDenial(client, permissionCheckQueryKey({ capability, managedSystemId: systemId }), named);
  });
  useLayoutEffect(() => {
    if (refused) noteDenial();
  }, [capability, refused, systemId]);
  if (!empty || systemId === undefined) return { state: 'unchecked' };
  const block: ScopedListBlock | undefined = check.data?.decision.allow === false
    ? { state: 'blocked', ...classifyPermissionBlock(check.data, capability, systemId) }
    : undefined;
  const status = permissionCheckStatus(check);
  // Retain the denial card while a fresh result determines its available actions.
  const holdsRequest = recheckPolicy === 'hold-request';
  const recheck = holdsRequest ? { heldBlock: block && { ...block, request: null } } : { lastBlocked: block };
  // An earlier approval does not vouch for «empty» while it is asked again; only a shown denial may stay.
  if (status === 'pending' && (!check.isSuccess || !block || holdsRequest)) return { state: 'checking', ...recheck };
  if (status === 'error') return { state: 'error', retry: () => void check.refetch(), ...recheck };
  return block ?? { state: 'allowed' };
}

function classifyPermissionBlock(data: PermissionCheckResponse, capability: string, systemId: string) {
  const { state } = data;
  const roleRequired = data.decision.reason === 'role_required';
  const pending = state === 'pending_request';
  const request = !roleRequired && (pending || isRequestablePermissionState(state))
    ? { capability, managedSystemId: systemId, pending }
    : null;
  return { roleRequired, request };
}

type Drawer = {
  selectedId: string | null;
  /** A separately read selection can outlive the older answers behind a scoped empty-list denial. */
  preserveSelection?: boolean;
  /** Omit when the host's DetailDrawer closes itself via isInList. */
  close?: () => void;
  /** A later explicit selection may start an independently authorized detail read. */
  closeOn?: 'denial';
};

type ListIdentity = { keptSystemId: string | undefined; query: string | undefined };

/** Surface a confirmed list denial and return focus once its drawer has closed. */
export function useListDenial({
  error,
  forbidden = 'any-403',
  scopedPermission,
  managedSystemId,
  drawer,
  identity,
  onDenied,
}: {
  error: unknown;
  /** Preserve consumers that distinguish permission envelopes from other 403 errors. */
  forbidden?: 'any-403' | 'permission';
  scopedPermission?: ScopedEmptyListPermission;
  managedSystemId: string | undefined;
  drawer?: Drawer;
  /** A list-query identity, when changing the query must invalidate pending focus or rerun cleanup. */
  identity?: string | undefined;
  onDenied?: () => void;
}) {
  const keptSystemId = listSystemId(managedSystemId);
  const isForbidden = forbidden === 'permission' ? isPermissionDenied : isListForbidden;
  const permissionError = isForbidden(error) ? error : null;
  const scopedRecheck = scopedPermission?.state === 'checking' || scopedPermission?.state === 'error'
    ? scopedPermission : undefined;
  const lastScopedBlock = scopedPermission?.state === 'blocked' ? scopedPermission : scopedRecheck?.heldBlock;
  const scopedBlock = error instanceof ApiError && error.status === 401 ? null : lastScopedBlock;
  const roleRequired = permissionError
    ? permissionError.detail?.reason === 'role_required'
    : scopedBlock?.roleRequired === true;
  let kind: 'none' | 'forbidden' | 'scoped-empty' | 'role-required' = 'none';
  if (roleRequired) kind = 'role-required';
  else if (permissionError) kind = 'forbidden';
  else if (scopedBlock) kind = 'scoped-empty';
  const denied = kind !== 'none';

  const requestable = listForbiddenHint(permissionError);
  let request: ListDenialRequest | null | undefined;
  if (permissionError) request = listForbiddenRequest(requestable);
  else if (scopedBlock) {
    request = roleRequired || scopedRecheck ? null : scopedBlock.request;
  }

  const deniedRef = useRef<HTMLDivElement>(null);
  const activeDenial = useRef<ListIdentity | null>(null);
  const pending = useRef<{ selectedId: string; list: ListIdentity } | null>(null);
  const selectedId = drawer?.selectedId ?? null;
  const closeOn = drawer?.closeOn;
  const preserveSelection = drawer?.preserveSelection === true && permissionError === null;
  const closeDrawer = useEffectEvent(() => drawer?.close?.());
  const handleDenial = useEffectEvent(() => onDenied?.());

  useEffect(() => {
    if (!denied) {
      activeDenial.current = null;
      pending.current = null;
      return;
    }
    const active = activeDenial.current;
    const newDenial = active === null || active.keptSystemId !== keptSystemId || active.query !== identity;
    const list = newDenial ? { keptSystemId, query: identity } : active;
    if (newDenial) {
      activeDenial.current = list;
      handleDenial();
    }
    if (selectedId === null || preserveSelection) return;
    if (closeOn === 'denial' && !newDenial) return;
    const previous = pending.current;
    if (previous?.selectedId === selectedId && previous.list === list) return;
    pending.current = { selectedId, list };
    closeDrawer();
  }, [closeOn, denied, identity, keptSystemId, preserveSelection, selectedId]);

  useDenialFocusReturn(denied, deniedRef);

  // The host can apply the selection's URL change in a later commit.
  useLayoutEffect(() => {
    const previous = pending.current;
    if (selectedId !== null || previous === null) return;
    pending.current = null;
    if (!denied || previous.list.keptSystemId !== keptSystemId || previous.list.query !== identity) return;
    if (isFocusUnclaimed()) focusListDenialCard(deniedRef.current);
  }, [denied, identity, keptSystemId, selectedId]);

  const { capability, managedSystemId: requestSystemId, pending: requestPending } = request ?? {};
  const absentRequest = request === null ? null : undefined;
  const recheck = !permissionError && scopedBlock ? scopedRecheck : undefined;
  const cardProps = useMemo(() => ({
    request: capability === undefined || requestSystemId === undefined ? absentRequest
      : { capability, managedSystemId: requestSystemId, ...(requestPending === undefined ? {} : { pending: requestPending }) },
    roleRequired, deniedRef, managedSystemId: keptSystemId,
    recheck,
  }), [absentRequest, capability, requestSystemId, requestPending, roleRequired, keptSystemId, recheck]);
  return {
    kind, denied, roleRequired, permissionError, request, requestable, keptSystemId, deniedRef,
    cardProps,
    isInList: denied ? false as const : undefined,
  };
}
