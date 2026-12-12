import type { CapabilityName, PermissionGrantPreflight } from '@ap/feature-shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { OPEN_PERMISSION_REQUEST_STATUS_VALUES } from '@ap/feature-shared/enums';
import { permissionRequests } from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { overlappingDenies } from './deny-overlap.js';
import { managedScope, type GrantScope } from './site-scope-policy.js';

export async function directGrantPreflight(
  tx: Tx,
  workspaceId: string,
  actorId: string,
  capability: CapabilityName,
  managedSystemId: string | null,
  scope: GrantScope = managedScope,
): Promise<PermissionGrantPreflight> {
  const [request] = scope.kind === 'space' ? [] : await tx
    .select({ id: permissionRequests.id })
    .from(permissionRequests)
    .where(
      and(
        eq(permissionRequests.requestedScopeKind, scope.kind),
        scope.site === null ? isNull(permissionRequests.requestedScopeSite) : eq(permissionRequests.requestedScopeSite, scope.site),
        scope.room === null ? isNull(permissionRequests.requestedScopeRoom) : eq(permissionRequests.requestedScopeRoom, scope.room),
        eq(permissionRequests.workspaceId, workspaceId),
        eq(permissionRequests.requesterActorId, actorId),
        eq(permissionRequests.requestedCapability, capability),
        managedSystemId === null
          ? isNull(permissionRequests.requestedManagedSystemId)
          : eq(permissionRequests.requestedManagedSystemId, managedSystemId),
        isNull(permissionRequests.requestedObjectType),
        isNull(permissionRequests.requestedObjectId),
        inArray(permissionRequests.status, [...OPEN_PERMISSION_REQUEST_STATUS_VALUES]),
      ),
    )
    .orderBy(asc(permissionRequests.createdAt), asc(permissionRequests.id))
    .limit(1);
  if (request)
    return {
      state: 'request_review',
      request_id: request.id,
      review_route: `/admin/permissions/requests?selected=${request.id}`,
    };
  if (scope.kind === 'site' || scope.kind === 'site_room') return { state: 'available' };
  const denies = await overlappingDenies(tx, workspaceId, actorId, capability, managedSystemId);
  if (denies.length > 0)
    return {
      state: 'deny_lift',
      deny_ids: denies.map((deny) => deny.id),
      lift_route: `/admin/permissions/grants?tab=denies&selected=${denies[0]?.id}`,
    };
  return { state: 'available' };
}
