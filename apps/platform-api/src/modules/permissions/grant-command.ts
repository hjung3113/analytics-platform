import { grantScope, managedScope, grantScopeFields, type GrantScope } from './site-scope-policy.js';
import {
  type CapabilityName,
  type PermissionGrantAdminItem,
  permissionGrantAdminItemSchema,
} from '@ap/feature-shared/core';
// Caller owns the transaction and recipient → request → policy locks.
// Reissue preserves the predecessor and its provenance.
import { and, eq, isNull } from 'drizzle-orm';
import { permissionGrants } from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import type { CapabilityRegistry } from './capability-registry.js';
import { isGrantEligibleForAuthorization } from './department-rule-policy.js';
import { permissionGroupOrigin } from './group-service.js';

export async function writePermissionGrant(
  tx: Tx,
  input: {
    scope?: GrantScope;
    workspaceId: string;
    actorId: string;
    capability: CapabilityName;
    /** Decides whether a live predecessor blocks this grant or is superseded by it. */
    capabilities: CapabilityRegistry;
    managedSystemId: string | null;
    grantedByActorId: string;
    expiresAt: Date | null;
    reason: string | null;
    permissionGroupId?: string | null | undefined;
    departmentRuleId?: string;
  },
): Promise<{ item: PermissionGrantAdminItem; previousGrantId?: string }> {
  const scope = input.scope ?? managedScope;
  const [predecessor] = await tx
    .select()
    .from(permissionGrants)
    .where(
      and(
        eq(permissionGrants.scopeKind, scope.kind),
        scope.space == null ? isNull(permissionGrants.scopeSpace) : eq(permissionGrants.scopeSpace, scope.space),
        scope.site === null ? isNull(permissionGrants.scopeSite) : eq(permissionGrants.scopeSite, scope.site),
        scope.room === null ? isNull(permissionGrants.scopeRoom) : eq(permissionGrants.scopeRoom, scope.room),
        eq(permissionGrants.workspaceId, input.workspaceId),
        eq(permissionGrants.actorId, input.actorId),
        eq(permissionGrants.capability, input.capability),
        input.managedSystemId === null
          ? isNull(permissionGrants.managedSystemId)
          : eq(permissionGrants.managedSystemId, input.managedSystemId),
        isNull(permissionGrants.objectType),
        isNull(permissionGrants.objectId),
        isNull(permissionGrants.revokedAt),
        isNull(permissionGrants.supersededAt),
      ),
    )
    .for('update');
  if (predecessor) {
    const now = new Date();
    const expired = predecessor.expiresAt !== null && predecessor.expiresAt <= now;
    const eligible = isGrantEligibleForAuthorization(predecessor, input.capability, input.capabilities);
    if (!expired && eligible) {
      throw new HttpError(
        'conflict.capability_already_granted',
        'actor already has an active capability grant',
      );
    }
    await tx
      .update(permissionGrants)
      .set({ supersededAt: now })
      .where(eq(permissionGrants.id, predecessor.id));
  }
  const [grant] = await tx
    .insert(permissionGrants)
    .values({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      capability: input.capability,
      scopeKind: scope.kind,
      scopeSite: scope.site,
      scopeRoom: scope.room,
      scopeSpace: scope.space ?? null,
      managedSystemId: input.managedSystemId,
      grantedByActorId: input.grantedByActorId,
      expiresAt: input.expiresAt,
      sensitiveReason: input.reason,
      permissionGroupId: input.permissionGroupId ?? null,
      departmentRuleId: input.departmentRuleId ?? null,
    })
    .returning();
  if (!grant) throw new HttpError('internal.unexpected', 'permission grant insert returned no row');
  return {
    item: permissionGrantAdminItemSchema.parse({
      ...grantScopeFields(grantScope(grant)),
      id: grant.id,
      // A write response keeps the legacy shape unless the grant came from a group (#2408).
      ...(grant.permissionGroupId
        ? { permission_group: await permissionGroupOrigin(tx, input.workspaceId, grant.permissionGroupId) }
        : {}),
      actor_id: grant.actorId,
      capability: grant.capability,
      managed_system_id: grant.managedSystemId,
      granted_by_actor_id: grant.grantedByActorId,
      granted_at: grant.grantedAt.toISOString(),
      expires_at: grant.expiresAt?.toISOString() ?? null,
    }),
    ...(predecessor ? { previousGrantId: predecessor.id } : {}),
  };
}
