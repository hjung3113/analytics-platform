import { randomUUID } from 'node:crypto';
import { overlappingDenies } from './deny-overlap.js';
import type { ScopeCatalog } from './scope-catalog.js';
import { grantScope, managedScope, grantScopeFields, inScopeCatalog, type GrantScope } from './site-scope-policy.js';
import { and, asc, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';

import {
  type AuditEventType,
  type CapabilityName,
  type DirectPermissionGrant,
  type DirectPermissionGrantBatch,
  type PermissionGrantBatchResult,
  directPermissionGrantBatchSchema,
  type PermissionDenyAdminItem,
  type PermissionGrantAdminItem,
  type PermissionGrantOptions,
  type PermissionGrantPreflight,
  type PermissionGrantListQuery,
  type RevokePermissionBody,
  type RevokePermissionResult,
  directPermissionGrantSchema,
  isDeclaredCapabilityId,
  permissionGrantOptionsSchema,
} from '@ap/feature-shared';

import type { Db } from '../../db/client.js';
import {
  permissionDenies,
  permissionGrants,
  permissionRequests,
} from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { HttpError, batchItemDetail } from '../../lib/errors.js';
import { findWorkspaceActorDisplay, lockWorkspaceActor } from '../auth/index.js';
import type { AuditService } from '../core/audit/audit-service.js';
import { hashRequestBody } from '../core/idempotency/canonicalize.js';
import type { IdempotencyService } from '../core/idempotency/idempotency-service.js';
import type { NotificationNotifier } from '../notifications/index.js';
import {
  getResolvedWorkspaceSettings,
  getResolvedWorkspaceSettingsForUpdate,
} from '../workspace-settings/index.js';
import { capabilitiesOf, resolveCapabilityScope } from './check-service.js';
import type { ActorContext, CapabilityScope, CheckService } from './check-service.js';
import { writePermissionGrant } from './grant-command.js';
import { permissionGroupOrigin, validateGroupBatch } from './group-service.js';
import { revokePermissionGrant } from './revoke-command.js';
import {
  supportedScopeCandidates,
  validateRequestExpiration,
  validateSupportedScope,
} from './supported-scope-policy.js';

export interface GrantAdminServiceDeps {
  scopeCatalog?: ScopeCatalog | undefined;
  grantSpaces?: ReadonlySet<string> | undefined;
  /** #3252 deploy switch (`PERMISSION_SPACE_GRANTS`): whether new Space grants may be written. Absent = off. */
  spaceGrantWrites?: boolean | undefined;
  db: Db;
  checkService: CheckService;
  auditService: AuditService;
  idempotencyService: IdempotencyService;
  notify: NotificationNotifier;
}

export interface GrantAdminServiceOptions {
  idempotencyKey?: string | undefined;
}

export type GrantAdminService = ReturnType<typeof createGrantAdminService>;

/** Deny wins before coverage. Scope alone cannot tell a deny from a missing grant. */
export function vocReadPrerequisiteState(
  managedSystemId: string | null,
  scope: CapabilityScope,
  denies: readonly { managedSystemId: string | null }[],
): 'held' | 'missing' | 'denied' {
  const denied =
    managedSystemId === null
      ? denies.length > 0
      : denies.some(
          (deny) => deny.managedSystemId === null || deny.managedSystemId === managedSystemId,
        );
  if (denied) return 'denied';
  if (managedSystemId === null) return scope.kind === 'all' ? 'held' : 'missing';
  if (scope.kind === 'all' || scope.managed_system_ids.includes(managedSystemId)) return 'held';
  return 'missing';
}

export function createGrantAdminService(deps: GrantAdminServiceDeps) {
  /** ADR-0157 decision 7: on a declared-prefix row, whether this server still declares the name (the «선언에 없음» mark). */
  const declarationMark = (capability: string) =>
    isDeclaredCapabilityId(capability) ? { in_declarations: capabilitiesOf(deps.checkService).isDeclared(capability) } : {};
  async function assertAdmin(actor: ActorContext, tx?: Tx): Promise<void> {
    const options = tx !== undefined ? { tx } : {};
    const decision = await deps.checkService.checkCapability(
      actor,
      'workspace.admin',
      { workspace_id: actor.workspace_id },
      options,
    );
    if (decision.allow !== true) {
      throw new HttpError('permission.denied', 'workspace.admin required');
    }
  }

  async function preflight(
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
          inArray(permissionRequests.status, ['pending', 'needs_more_info']),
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

  async function grantOptions(
    actor: ActorContext,
    actorId: string,
  ): Promise<PermissionGrantOptions> {
    return deps.db.transaction(
      async (tx) => {
        await assertAdmin(actor, tx);
        const recipient = await findWorkspaceActorDisplay(tx, {
          workspaceId: actor.workspace_id,
          actorId,
        });
        if (!recipient) throw new HttpError('not_found.record', 'recipient not found');
        const settings = await getResolvedWorkspaceSettings(tx, actor.workspace_id);
        // resolveCapabilityScope subtracts denies, so a deny-only gap looks like
        // `missing` unless the active voc.read deny rows are read as well.
        let vocRead: Promise<{
          scope: CapabilityScope;
          denies: { managedSystemId: string | null }[];
        }> | null = null;
        const loadVocRead = () => {
          vocRead ??= Promise.all([
            resolveCapabilityScope(
              tx,
              {
                actor_id: actorId,
                workspace_id: actor.workspace_id,
                role_level: recipient.role_level,
              },
              'voc.read',
            ),
            tx
              .select({ managedSystemId: permissionDenies.managedSystemId })
              .from(permissionDenies)
              .where(
                and(
                  eq(permissionDenies.workspaceId, actor.workspace_id),
                  eq(permissionDenies.actorId, actorId),
                  eq(permissionDenies.capability, 'voc.read'),
                  isNull(permissionDenies.revokedAt),
                ),
              ),
          ]).then(([scope, denies]) => ({ scope, denies }));
          return vocRead;
        };
        const capabilities = capabilitiesOf(deps.checkService);
        const candidates: PermissionGrantOptions['candidates'] = [];
        for (const capability of capabilities.names()) {
          // ADR-0157 decision 6: a declared capability is offered only to a Role Level on its allow-list.
          if (capabilities.isDeclared(capability) && capabilities.excludesRole(capability, recipient.role_level)) continue;
          if (capability === 'scope.read') {
            candidates.push({ capability, managed_system_id: null, scope_kinds: ['site', 'site_room'], governance_required: false, preflight: { state: 'available' } });
            continue;
          }
          const scopes = await supportedScopeCandidates(tx, actor.workspace_id, capability, capabilities);
          for (const scope of scopes) {
            const candidate = {
              capability,
              ...scope,
              governance_required: capability === 'workspace.admin',
              preflight: await preflight(
                tx,
                actor.workspace_id,
                actorId,
                capability,
                scope.managed_system_id,
              ),
            };
            if (capability !== 'voc.triage') {
              candidates.push(candidate);
              continue;
            }
            const read = await loadVocRead();
            candidates.push({
              ...candidate,
              prerequisites: [
                {
                  capability: 'voc.read',
                  managed_system_id: scope.managed_system_id,
                  state: vocReadPrerequisiteState(scope.managed_system_id, read.scope, read.denies),
                },
              ],
            });
          }
        }
        return permissionGrantOptionsSchema.parse({
          recipient,
          self_policy: settings.permission_self_approval,
          self_approval_required:
            actorId === actor.actor_id && settings.permission_self_approval === 'allowed',
          candidates,
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** One direct-grant row inside a transaction the caller opened and locked (recipient lock taken, admin asserted). */
  async function grantRow(
    tx: Tx,
    actor: ActorContext,
    recipient: { role_level: ActorContext['role_level'] },
    input: DirectPermissionGrant & { permission_group_id?: string | undefined },
    capabilities: ReturnType<typeof capabilitiesOf>,
    batchId?: string,
  ): Promise<PermissionGrantAdminItem> {
    const scope = { kind: input.scope_kind ?? 'managed_system', site: input.scope_site ?? null, room: input.scope_room ?? null, space: input.scope_space ?? null };
    // #3252: a Space row breaks the N-1 console's grant list and revoke (ADR-0177), so it is written only once the switch is on.
    // The one path for single and batch grants, checked before anything else so the refusal names the switch.
    if (scope.kind === 'space' && deps.spaceGrantWrites !== true) {
      throw new HttpError('conflict.space_grants_disabled', 'Space grants are turned off on this server (PERMISSION_SPACE_GRANTS=disabled)');
    }
    const managedSystemId = input.managed_system_id ?? null;
    await validateSupportedScope(
      tx,
      actor.workspace_id,
      input.capability,
      managedSystemId,
      null,
      null,
      {
        approval: true,
        scope, scopeCatalog: deps.scopeCatalog, scopePrefix: '', grantSpaces: deps.grantSpaces,
        field: 'managed_system_id',
        recipientRole: recipient.role_level,
        capabilityField: 'capability',
        capabilities,
      },
    );
    const expiresAt = input.expires_at ? new Date(input.expires_at) : null;
    validateRequestExpiration(expiresAt, 'expires_at');
    const state = await preflight(
      tx,
      actor.workspace_id,
      input.actor_id,
      input.capability,
      managedSystemId,
      scope,
    );
    if (state.state === 'request_review')
      throw new HttpError(
        'conflict.permission_request_duplicate',
        'matching open request requires review',
        { request_id: state.request_id, review_route: state.review_route },
      );
    if (state.state === 'deny_lift')
      throw new HttpError(
        'conflict.capability_already_denied',
        'overlapping deny requires explicit lift',
        { deny_ids: state.deny_ids, lift_route: state.lift_route },
      );
    const settings = await getResolvedWorkspaceSettingsForUpdate(tx, actor.workspace_id);
    const self = input.actor_id === actor.actor_id;
    if (self && settings.permission_self_approval === 'forbidden') {
      throw new HttpError('permission.denied', 'self grant forbidden by workspace policy');
    }
    if (self !== (input.self_approval !== undefined)) {
      throw new HttpError(
        'validation.failed',
        'self envelope must accompany only a self grant',
        {
          fields: [{ path: ['self_approval'], code: 'custom' }],
        },
      );
    }
    validateRequestExpiration(expiresAt, 'expires_at');
    const result = await writePermissionGrant(tx, {
      workspaceId: actor.workspace_id,
      actorId: input.actor_id,
      capability: input.capability,
      scope,
      managedSystemId,
      grantedByActorId: actor.actor_id,
      expiresAt,
      reason: input.reason,
      permissionGroupId: input.permission_group_id,
    });
    await deps.auditService.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: 'permission_granted',
      subject_type: 'permission_grant',
      subject_id: result.item.id,
      summary: 'Permission granted',
      detail: {
        grant_id: result.item.id,
        grantee_actor_id: input.actor_id,
        capability: input.capability,
        ...grantScopeFields(scope),
        managed_system_id: managedSystemId,
        reason: input.reason,
        expires_at: result.item.expires_at,
        mode: result.previousGrantId ? 'reissue' : 'create',
        ...(result.previousGrantId ? { previous_grant_id: result.previousGrantId } : {}),
        ...(self ? { self_grant: true, self_approval: input.self_approval } : {}),
        ...(batchId ? { batch_id: batchId } : {}),
      },
    });
    return result.item;
  }

  async function grant(
    actor: ActorContext,
    body: DirectPermissionGrant,
    options: GrantAdminServiceOptions = {},
  ): Promise<{ status: number; body: PermissionGrantAdminItem }> {
    return deps.db.transaction(async (tx) => {
      await assertAdmin(actor, tx);
      const parsed = directPermissionGrantSchema.safeParse(body);
      if (!parsed.success)
        throw new HttpError('validation.failed', 'invalid direct grant', {
          fields: parsed.error.issues.map((issue) => ({ path: issue.path, code: issue.code })),
        });
      const input = parsed.data;
      const capabilities = capabilitiesOf(deps.checkService);
      if (!capabilities.has(input.capability)) {
        throw new HttpError('validation.unknown_capability', 'unknown capability', { capability: input.capability });
      }
      const recipient = await lockWorkspaceActor(tx, {
        workspaceId: actor.workspace_id,
        actorId: input.actor_id,
      });
      if (!recipient) throw new HttpError('not_found.record', 'recipient not found');
      // The early gate used the role loaded before this lock. A self-grant waited on its own
      // Actor row, so decide again with the locked role and this transaction's current grants.
      if (input.actor_id === actor.actor_id) {
        await assertAdmin({ ...actor, role_level: recipient.role_level }, tx);
      }
      const requestHash = hashRequestBody({ action: 'direct_grant', ...input });
      const run = async (): Promise<{ status: number; body: PermissionGrantAdminItem }> => ({
        status: 201,
        body: await grantRow(tx, actor, recipient, input, capabilities),
      });
      if (!options.idempotencyKey) return run();
      return deps.idempotencyService.runIdempotent(
        tx,
        actor.actor_id,
        options.idempotencyKey,
        requestHash,
        run,
      );
    });
  }
  /** #2406: N capability candidates for one recipient in one transaction. Every row passes the same checks and audit as a direct grant; any refusal rolls the whole batch back. */
  async function grantBatch(
    actor: ActorContext,
    body: DirectPermissionGrantBatch,
    options: GrantAdminServiceOptions = {},
  ): Promise<{ status: number; body: PermissionGrantBatchResult }> {
    return deps.db.transaction(async (tx) => {
      await assertAdmin(actor, tx);
      const parsed = directPermissionGrantBatchSchema.safeParse(body);
      if (!parsed.success)
        throw new HttpError('validation.failed', 'invalid direct grant batch', {
          fields: parsed.error.issues.map((issue) => ({ path: issue.path, code: issue.code })),
        });
      const input = parsed.data;
      const capabilities = capabilitiesOf(deps.checkService);
      const seen = new Set<string>();
      input.items.forEach((item, index) => {
        if (!capabilities.has(item.capability)) {
          throw new HttpError('validation.unknown_capability', `row ${index + 1}: unknown capability`, { capability: item.capability, item_index: index });
        }
        const key = JSON.stringify([item.capability, item.managed_system_id ?? null, item.scope_kind ?? 'managed_system', item.scope_site ?? null, item.scope_room ?? null, item.scope_space ?? null]);
        if (seen.has(key)) {
          throw new HttpError('validation.failed', `row ${index + 1}: duplicate candidate`, { fields: [{ path: ['items', index], code: 'duplicate' }], item_index: index });
        }
        seen.add(key);
      });
      const recipient = await lockWorkspaceActor(tx, { workspaceId: actor.workspace_id, actorId: input.actor_id });
      if (!recipient) throw new HttpError('not_found.record', 'recipient not found');
      if (input.actor_id === actor.actor_id) {
        await assertAdmin({ ...actor, role_level: recipient.role_level }, tx);
      }
      const requestHash = hashRequestBody({ action: 'direct_grant_batch', ...input });
      await validateGroupBatch(tx, actor, deps.checkService, { id: input.permission_group_id,
        capabilities: input.items.map((item) => item.capability), purpose: 'grant' });
      const run = async (): Promise<{ status: number; body: PermissionGrantBatchResult }> => {
        const batchId = randomUUID();
        const items: PermissionGrantAdminItem[] = [];
        for (const [index, item] of input.items.entries()) {
          const { items: _items, ...shared } = input;
          try {
            items.push(await grantRow(tx, actor, recipient, { ...shared, ...item }, capabilities, batchId));
          } catch (error) {
            if (error instanceof HttpError) throw new HttpError(error.code, `row ${index + 1}: ${error.message}`, batchItemDetail(error.detail, index));
            throw error;
          }
        }
        return { status: 201, body: { batch_id: batchId, items } };
      };
      if (!options.idempotencyKey) return run();
      return deps.idempotencyService.runIdempotent(tx, actor.actor_id, options.idempotencyKey, requestHash, run);
    });
  }
  async function listGrants(actor: ActorContext, filters: PermissionGrantListQuery = {}): Promise<{ items: PermissionGrantAdminItem[] }> {
    await assertAdmin(actor);
    const now = new Date();
    const rows = await deps.db
      .select({
        id: permissionGrants.id,
        permissionGroupId: permissionGrants.permissionGroupId,
        actorId: permissionGrants.actorId,
        capability: permissionGrants.capability,
        scopeKind: permissionGrants.scopeKind,
        scopeSite: permissionGrants.scopeSite,
        scopeRoom: permissionGrants.scopeRoom,
        scopeSpace: permissionGrants.scopeSpace,
        managedSystemId: permissionGrants.managedSystemId,
        grantedByActorId: permissionGrants.grantedByActorId,
        grantedAt: permissionGrants.grantedAt,
        expiresAt: permissionGrants.expiresAt,
      })
      .from(permissionGrants)
      .where(
        and(
          filters.scope_kind ? eq(permissionGrants.scopeKind, filters.scope_kind) : undefined,
          filters.scope_space ? eq(permissionGrants.scopeSpace, filters.scope_space) : undefined,
          filters.scope_site ? eq(permissionGrants.scopeSite, filters.scope_site) : undefined,
          eq(permissionGrants.workspaceId, actor.workspace_id),
          isNull(permissionGrants.revokedAt),
          isNull(permissionGrants.supersededAt),
          or(isNull(permissionGrants.expiresAt), gt(permissionGrants.expiresAt, now)),
        ),
      )
      .orderBy(desc(permissionGrants.grantedAt));

    return {
      items: await Promise.all(rows.map(async (row) => ({
        permission_group: await permissionGroupOrigin(deps.db, actor.workspace_id, row.permissionGroupId),
        ...grantScopeFields(grantScope(row)),
        ...(row.scopeKind === 'space' ? { in_catalog: row.scopeSpace !== null && deps.grantSpaces?.has(row.scopeSpace) === true } : {}),
        ...(row.scopeKind === 'site' || row.scopeKind === 'site_room' ? { in_catalog: inScopeCatalog(grantScope(row), deps.scopeCatalog) } : {}),
        ...declarationMark(row.capability),
        id: row.id,
        actor_id: row.actorId,
        capability: row.capability,
        managed_system_id: row.managedSystemId,
        granted_by_actor_id: row.grantedByActorId,
        granted_at: row.grantedAt.toISOString(),
        expires_at: row.expiresAt?.toISOString() ?? null,
      }))),
    };
  }

  async function listDenies(actor: ActorContext): Promise<{ items: PermissionDenyAdminItem[] }> {
    await assertAdmin(actor);
    const rows = await deps.db
      .select({
        id: permissionDenies.id,
        actorId: permissionDenies.actorId,
        capability: permissionDenies.capability,
        managedSystemId: permissionDenies.managedSystemId,
        reason: permissionDenies.reason,
        createdByActorId: permissionDenies.createdByActorId,
        createdAt: permissionDenies.createdAt,
      })
      .from(permissionDenies)
      .where(
        and(
          eq(permissionDenies.workspaceId, actor.workspace_id),
          isNull(permissionDenies.revokedAt),
        ),
      )
      .orderBy(desc(permissionDenies.createdAt));

    return {
      items: rows.map((row) => ({
        id: row.id,
        actor_id: row.actorId,
        capability: row.capability,
        managed_system_id: row.managedSystemId,
        reason: row.reason,
        ...declarationMark(row.capability),
        created_by_actor_id: row.createdByActorId,
        created_at: row.createdAt.toISOString(),
      })),
    };
  }

  async function revokeGrant(
    actor: ActorContext,
    grantId: string,
    body: RevokePermissionBody,
    options: GrantAdminServiceOptions = {},
  ): Promise<{ status: number; body: RevokePermissionResult }> {
    return deps.db.transaction(async (tx) => {
      await assertAdmin(actor, tx);
      const reason = requireReason(body.reason);
      const requestHash = hashRequestBody({ grant_id: grantId, reason });
      // Site writes serialize with request/approve/direct grant by recipient before the grant lock.
      const [target] = await tx.select({ actorId: permissionGrants.actorId, kind: permissionGrants.scopeKind })
        .from(permissionGrants).where(and(eq(permissionGrants.id, grantId), eq(permissionGrants.workspaceId, actor.workspace_id)));
      if (target && target.kind !== 'managed_system') {
        await lockWorkspaceActor(tx, { workspaceId: actor.workspace_id, actorId: target.actorId });
      }


      const run = async (): Promise<{ status: number; body: RevokePermissionResult }> => {
        const revoked = await revokePermissionGrant(tx, {
          workspaceId: actor.workspace_id,
          grantId,
          revokedByActorId: actor.actor_id,
          reason,
          audit: deps.auditService,
          notify: deps.notify,
        });
        return { status: 200, body: { id: revoked.id, revoked_at: revoked.revokedAt.toISOString() } };
      };

      if (!options.idempotencyKey) return run();
      return deps.idempotencyService.runIdempotent(
        tx,
        actor.actor_id,
        options.idempotencyKey,
        requestHash,
        run,
      );
    });
  }

  async function revokeDeny(
    actor: ActorContext,
    denyId: string,
    body: RevokePermissionBody,
    options: GrantAdminServiceOptions = {},
  ): Promise<{ status: number; body: RevokePermissionResult }> {
    return deps.db.transaction(async (tx) => {
      await assertAdmin(actor, tx);
      const reason = requireReason(body.reason);
      const requestHash = hashRequestBody({ deny_id: denyId, reason });

      const run = async (): Promise<{ status: number; body: RevokePermissionResult }> => {
        const rows = await tx
          .select()
          .from(permissionDenies)
          .where(
            and(
              eq(permissionDenies.id, denyId),
              eq(permissionDenies.workspaceId, actor.workspace_id),
            ),
          )
          .for('update');
        const deny = rows[0];
        if (!deny) throw new HttpError('not_found.record', 'permission deny not found');
        if (deny.revokedAt !== null) {
          throw new HttpError('conflict.permission_not_active', 'permission deny is not active');
        }
        const isSelfLift = deny.actorId === actor.actor_id;
        if (isSelfLift) {
          const workspaceSettings = await getResolvedWorkspaceSettingsForUpdate(
            tx,
            actor.workspace_id,
          );
          if (workspaceSettings.permission_self_approval === 'forbidden') {
            throw new HttpError(
              'permission.denied',
              'self deny lift forbidden by workspace policy',
            );
          }
        }

        const updated = await tx
          .update(permissionDenies)
          .set({ revokedAt: new Date(), revokedByActorId: actor.actor_id })
          .where(
            and(
              eq(permissionDenies.id, deny.id),
              eq(permissionDenies.workspaceId, actor.workspace_id),
            ),
          )
          .returning({ revokedAt: permissionDenies.revokedAt });
        const revokedAt = updated[0]?.revokedAt;
        if (!revokedAt) {
          throw new HttpError('internal.unexpected', 'permission deny revoke returned no row');
        }

        const eventType: AuditEventType = 'permission_deny_revoked';
        await deps.auditService.record(tx, {
          workspace_id: actor.workspace_id,
          actor_id: actor.actor_id,
          event_type: eventType,
          subject_type: 'permission_deny',
          subject_id: deny.id,
          summary: 'Permission deny lifted',
          detail: {
            deny_id: deny.id,
            capability: deny.capability,
            managed_system_id: deny.managedSystemId,
            denied_actor_id: deny.actorId,
            reason,
            ...(isSelfLift ? { self_lift: true as const } : {}),
          },
        });

        return { status: 200, body: { id: deny.id, revoked_at: revokedAt.toISOString() } };
      };

      if (!options.idempotencyKey) return run();
      return deps.idempotencyService.runIdempotent(
        tx,
        actor.actor_id,
        options.idempotencyKey,
        requestHash,
        run,
      );
    });
  }

  async function resolveNotificationReference(actor: ActorContext, grantId: string) {
    const rows = await deps.db
      .select({
        id: permissionGrants.id,
        actorId: permissionGrants.actorId,
        capability: permissionGrants.capability,
      })
      .from(permissionGrants)
      .where(
        and(eq(permissionGrants.id, grantId), eq(permissionGrants.workspaceId, actor.workspace_id)),
      )
      .limit(1);
    const grant = rows[0];
    if (!grant) return null;

    if (grant.actorId !== actor.actor_id) {
      const decision = await deps.checkService.checkCapability(actor, 'workspace.admin', {
        workspace_id: actor.workspace_id,
      });
      if (decision.allow !== true) return null;
    }

    return { id: grant.id, capability: grant.capability };
  }

  return {
    grantOptions,
    grant,
    grantBatch,
    listGrants,
    listDenies,
    revokeGrant,
    revokeDeny,
    resolveNotificationReference,
  };
}

function requireReason(value: string): string {
  const reason = value.trim();
  if (!reason) {
    throw new HttpError('validation.failed', 'a non-empty revocation reason is required', {
      fields: [{ path: ['reason'], code: 'too_small' }],
    });
  }
  return reason;
}
