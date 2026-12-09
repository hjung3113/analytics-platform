// Client-based permission APIs used by the admin features. Kept separate from permissions.ts, whose standalone
// scope/check fetchers retain their legacy transport behavior.

import {
  type ApprovePermissionRequest,
  type DirectPermissionGrant,
  type DirectPermissionGrantBatch,
  directPermissionGrantBatchSchema,
  permissionGrantBatchResultSchema,
  type PermissionDecisionResult,
  type PermissionGrantOptions,
  directPermissionGrantSchema,
  listPermissionDeniesResponseSchema,
  listPermissionGrantsResponseSchema,
  permissionDecisionResultSchema,
  permissionGrantAdminItemSchema,
  permissionGrantOptionsSchema,
  permissionRequestAdminDetailSchema,
  revokePermissionBodySchema,
  revokePermissionResultSchema,
} from '@ap/feature-shared';

import { apiRequest } from './client';
import { apiPath, segment } from './path';
import { permissionRequestAdminDetailKey } from './permission-requests';

export { permissionRequestAdminDetailKey };

export async function fetchPermissionGrants(signal?: AbortSignal) {
  const response = await apiRequest(
    'GET',
    '/permissions/grants',
    listPermissionGrantsResponseSchema,
    signal ? { signal } : {},
  );
  return response.data.items;
}

export async function fetchPermissionDenies(signal?: AbortSignal) {
  const response = await apiRequest(
    'GET',
    '/permissions/denies',
    listPermissionDeniesResponseSchema,
    signal ? { signal } : {},
  );
  return response.data.items;
}

export async function revokePermission(
  kind: 'grants' | 'denies',
  id: string,
  reason: string,
  idempotencyKey: string,
  { signal, beforeSend }: { signal?: AbortSignal; beforeSend?(): void } = {},
) {
  const body = revokePermissionBodySchema.parse({ reason });
  const path = apiPath`/permissions/${segment(kind)}/${id}/revoke`;
  beforeSend?.();
  const response = await apiRequest(
    'POST',
    path,
    revokePermissionResultSchema,
    { body, idempotencyKey, ...(signal ? { signal } : {}) },
  );
  return response.data;
}

export const permissionGrantOptionsKey = (actorId: string) =>
  ['permission-grant-options', actorId] as const;

export async function fetchPermissionGrantOptions(
  actorId: string,
  signal?: AbortSignal,
): Promise<PermissionGrantOptions> {
  const params = new URLSearchParams({ actor_id: actorId });
  const response = await apiRequest(
    'GET',
    `/permissions/grant-options?${params.toString()}`,
    permissionGrantOptionsSchema,
    signal ? { signal } : {},
  );
  return response.data;
}

export async function createDirectPermissionGrant(
  body: DirectPermissionGrant,
  idempotencyKey: string,
) {
  const parsedBody = directPermissionGrantSchema.parse(body);
  const response = await apiRequest('POST', '/permissions/grants', permissionGrantAdminItemSchema, {
    body: parsedBody,
    idempotencyKey,
  });
  return response.data;
}

export type PermissionRequestDecisionAction = 'approve' | 'reject' | 'need-more-info' | 'deny';

export async function createDirectPermissionGrantBatch(body: DirectPermissionGrantBatch, idempotencyKey: string) {
  return (await apiRequest('POST', '/permissions/grants/batch', permissionGrantBatchResultSchema, {
    body: directPermissionGrantBatchSchema.parse(body), idempotencyKey,
  })).data;
}

export async function decidePermissionRequest(
  id: string,
  action: PermissionRequestDecisionAction,
  reason: string,
  idempotencyKey: string,
  expectedRevision: number,
  selfApproval?: ApprovePermissionRequest['self_approval'],
  expiration?: ApprovePermissionRequest['expiration'],
  grantedManagedSystemId?: ApprovePermissionRequest['granted_managed_system_id'],
  /** A Site request narrowed to one 공정 of the same site (ADR-0154); omitted keeps the requested target. */
  grantedScope?: { site: string; room: string },
): Promise<PermissionDecisionResult> {
  const body =
    action === 'need-more-info'
      ? { expected_revision: expectedRevision, ...(reason ? { note: reason } : {}) }
      : {
          expected_revision: expectedRevision,
          ...(reason ? { reason } : {}),
          ...(action === 'approve' && grantedManagedSystemId !== undefined
            ? { granted_managed_system_id: grantedManagedSystemId }
            : {}),
          ...(action === 'approve' && grantedScope !== undefined
            ? {
                granted_scope_kind: 'site_room' as const,
                granted_scope_site: grantedScope.site,
                granted_scope_room: grantedScope.room,
              }
            : {}),
          ...(action === 'approve' && expiration !== undefined ? { expiration } : {}),
          ...(action === 'approve' && selfApproval !== undefined
            ? { self_approval: selfApproval }
            : {}),
        };
  const response = await apiRequest(
    'POST',
    apiPath`/permissions/requests/${id}/${segment(action)}`,
    permissionDecisionResultSchema,
    { body, idempotencyKey },
  );
  return response.data;
}

export async function fetchPermissionRequestAdminDetail(id: string, signal?: AbortSignal) {
  return (
    await apiRequest(
      'GET',
      apiPath`/permissions/requests/${id}`,
      permissionRequestAdminDetailSchema,
      signal ? { signal } : {},
    )
  ).data;
}
