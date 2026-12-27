import { overlappingDenies } from './deny-overlap.js';
import type { ScopeCatalog } from './scope-catalog.js';
import { requestScope, requestedScopeFields, grantedScopeFields, scopeFields, findCoveringSiteGrant, validateSiteScope } from './site-scope-policy.js';
import {
  CAPABILITY_LABELS,
  type CapabilityName,
  type PermissionRequestAdminDetail,
  type PermissionRequestOwnerDetail,
  type PermissionRiskIndicator,
  type RoleLevel,
  isCapability,
  isDeclaredCapabilityId,
  permissionRequestAdminDetailSchema,
  permissionRequestOwnerDetailSchema,
  roleLevelMayHold,
} from '@ap/feature-shared/core';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  permissionGrants,
  permissionRequests,
} from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { findWorkspaceActorDisplay } from '../auth/index.js';
import { latestPermissionRequestDecision, latestPermissionRequestQuestion } from '../core/audit/index.js';
import { getResolvedWorkspaceSettings } from '../workspace-settings/index.js';
import { type ActorContext, type CheckService, applyAdminModuleBypass, capabilitiesOf } from './check-service.js';
import { isSupportedScope, supportedScopeCandidates } from './supported-scope-policy.js';
import { permissionGroupOrigin } from './group-service.js';
import type { PermissionSourceSummaryRegistry } from './source-summary-provider.js';

type RequestRow = typeof permissionRequests.$inferSelect;
export type SelectedReadService = ReturnType<typeof createSelectedReadService>;

function createAdminTargetLabelHelper(deps: { db: Db; checkService: CheckService }) {
  const { db, checkService } = deps;

  async function findSelected(tx: Tx, actor: ActorContext, id: string, { owner }: { owner: boolean }) {
    const [row] = await tx
      .select()
      .from(permissionRequests)
      .where(
        and(
          eq(permissionRequests.id, id),
          eq(permissionRequests.workspaceId, actor.workspace_id),
          ...(owner ? [eq(permissionRequests.requesterActorId, actor.actor_id)] : []),
        ),
      )
      .limit(1);
    return row;
  }

  const capabilities = capabilitiesOf(checkService);

  async function reviewAuthority(tx: Tx, actor: ActorContext) {
    return checkService.checkCapability(actor, 'workspace.admin', { workspace_id: actor.workspace_id }, { tx });
  }

  async function adminTargetLabel(actor: ActorContext, id: string): Promise<string | undefined> {
    return db.transaction(
      async (tx) => {
        const authority = await reviewAuthority(tx, actor);
        if (!authority.allow) return undefined;
        const row = await findSelected(tx, actor, id, { owner: false });
        if (!row) return undefined;
        const capability = row.requestedCapability;
        if (isCapability(capability)) return CAPABILITY_LABELS[capability];
        const name = capabilities.declared(capability)?.displayName;
        return name && name !== capability ? name : undefined;
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  return { adminTargetLabel, capabilities, findSelected, reviewAuthority };
}

/** Narrow audit-label factory with no source-summary provider dependency. */
export function createPermissionAdminTargetLabelReader(deps: { db: Db; checkService: CheckService }) {
  const { adminTargetLabel } = createAdminTargetLabelHelper(deps);
  return { adminTargetLabel };
}

export function createSelectedReadService(deps: {
  db: Db;
  checkService: CheckService;
  scopeCatalog?: ScopeCatalog | undefined;
  sourceSummaryProviders: PermissionSourceSummaryRegistry;
}) {
  const { db, checkService, sourceSummaryProviders } = deps;
  const { adminTargetLabel, capabilities, findSelected, reviewAuthority } =
    createAdminTargetLabelHelper(deps);

  async function selected(tx: Tx, actor: ActorContext, id: string, options: { owner: boolean }) {
    const row = await findSelected(tx, actor, id, options);
    if (!row) throw new HttpError('not_found.record', 'permission request not found');
    return row;
  }
  /** ADR-0157 decision 7: a request for a declared-prefix name this server no longer declares (only withdraw/reject remain). */
  const isOrphan = (row: RequestRow) =>
    isDeclaredCapabilityId(row.requestedCapability) && !capabilities.has(row.requestedCapability);

  function capability(row: RequestRow) {
    if (!capabilities.has(row.requestedCapability)) {
      // Historical unsupported data is a calculation failure, never a successful zero signal.
      throw new Error('cannot calculate selected request context for unknown capability');
    }
    return row.requestedCapability;
  }

  async function common(tx: Tx, actor: ActorContext, row: RequestRow) {
    const sourceProvider =
      row.sourceObjectId === null || row.sourceObjectType === null
        ? undefined
        : sourceSummaryProviders.get(row.sourceObjectType);
    const source_summary =
      sourceProvider && row.sourceObjectId !== null
        ? await sourceProvider.readSummary({ tx, checkService, actor }, row.sourceObjectId)
        : null;
    // Unregistered source identities remain opaque. No raw candidate reads.
    return {
      id: row.id,
      batch_id: row.batchId,
      permission_group: await permissionGroupOrigin(tx, actor.workspace_id, row.permissionGroupId),
      requester_actor_id: row.requesterActorId,
      ...requestedScopeFields(requestScope(row)),
      requested_capability: row.requestedCapability,
      ...(isDeclaredCapabilityId(row.requestedCapability) ? { in_declarations: !isOrphan(row) } : {}),
      requested_managed_system_id: row.requestedManagedSystemId,
      requested_object_type: row.requestedObjectType,
      requested_object_id: row.requestedObjectId,
      reason: row.reason,
      requested_expiration: row.requestedExpiration?.toISOString() ?? null,
      source_object_type: row.sourceObjectType,
      source_object_id: row.sourceObjectId,
      source_action_id: row.sourceActionId,
      return_route_intent: row.returnRouteIntent,
      source_summary,
      status: row.status,
      revision: row.revision,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  function isValidSiteRequest(cap: CapabilityName, row: RequestRow): boolean {
    try {
      validateSiteScope(
        cap,
        requestScope(row),
        row.requestedManagedSystemId,
        row.requestedObjectType,
        row.requestedObjectId,
        deps.scopeCatalog,
        'requested_',
        capabilities,
      );
      return true;
    } catch {
      return false;
    }
  }

  /** The Role Level condition of a write: `validateSupportedScope` refuses the same people. */
  const roleMayHold = (cap: CapabilityName, role: RoleLevel) =>
    !capabilities.excludesRole(cap, role) && (!isCapability(cap) || roleLevelMayHold(cap, role));

  async function ownerDetail(
    actor: ActorContext,
    id: string,
  ): Promise<PermissionRequestOwnerDetail> {
    return db.transaction(
      async (tx) => {
        const row = await selected(tx, actor, id, { owner: true });
        const latest_admin_question = await latestPermissionRequestQuestion(
          tx,
          actor.workspace_id,
          row.id,
        );
        // Only a rejected request carries a decision to explain; any other status shows none, whatever older events exist.
        const latest_admin_decision = row.status === 'rejected'
          ? await latestPermissionRequestDecision(tx, actor.workspace_id, row.id)
          : null;
        const open = row.status === 'pending' || row.status === 'needs_more_info';
        if (isOrphan(row)) {
          return permissionRequestOwnerDetailSchema.parse({
            ...(await common(tx, actor, row)),
            latest_admin_question,
            latest_admin_decision,
            editable_scope_candidates: [],
            allowed_actions: open ? ['withdraw'] : [],
          });
        }
        const cap = capability(row);
        const isSiteRoomRequest = row.requestedScopeKind !== 'managed_system';
        const isSiteRoomCap = capabilities.meta(cap).grantScope === 'site_room';
        const unitMatches = isSiteRoomRequest === isSiteRoomCap;
        // An edit keeps the Site or room, and the server checks it again with the current Role Level, so a target that left the
        // catalog or a lowered Role Level leaves only the withdrawal.
        const requester = isSiteRoomRequest && unitMatches
          ? await findWorkspaceActorDisplay(tx, { workspaceId: actor.workspace_id, actorId: actor.actor_id })
          : null;
        const editable = unitMatches && (!isSiteRoomRequest
          || (requester !== null && roleMayHold(cap, requester.role_level) && isValidSiteRequest(cap, row)));
        const editable_scope_candidates = !editable
          ? []
          : isSiteRoomRequest
            ? [{ managed_system_id: null, ...scopeFields(requestScope(row)) }]
            : await supportedScopeCandidates(
                tx,
                actor.workspace_id,
                cap,
                capabilities,
              );
        return permissionRequestOwnerDetailSchema.parse({
          ...(await common(tx, actor, row)),
          latest_admin_question,
          latest_admin_decision,
          editable_scope_candidates,
          allowed_actions: !editable
            ? (open ? ['withdraw'] : [])
            : row.status === 'pending'
              ? ['edit', 'withdraw']
              : row.status === 'needs_more_info'
                ? ['supplement', 'withdraw']
                : [],
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async function adminDetail(
    actor: ActorContext,
    id: string,
  ): Promise<PermissionRequestAdminDetail> {
    return db.transaction(
      async (tx) => {
        // Authorize before reading either request identity or requester context.
        const authority = await reviewAuthority(tx, actor);
        if (!authority.allow) throw new HttpError('permission.denied', 'workspace.admin required');
        const row = await selected(tx, actor, id, { owner: false });
        const requester = await findWorkspaceActorDisplay(tx, {
          workspaceId: actor.workspace_id,
          actorId: row.requesterActorId,
        });
        if (!requester) throw new Error('selected requester context unavailable');
        if (isOrphan(row)) {
          // Nothing is judged for a name outside the registry: no access, no approval, only the reject cleanup.
          const policy = await getResolvedWorkspaceSettings(tx, actor.workspace_id);
          const is_requester = actor.actor_id === requester.id;
          const open = row.status === 'pending' || row.status === 'needs_more_info';
          return permissionRequestAdminDetailSchema.parse({
            ...(await common(tx, actor, row)),
            requester,
            effective_access: {
              decision: { allow: false, reason: 'no_grant', requestable: null },
              scope: { kind: 'scoped', managed_system_ids: [] },
              expires_at: null,
              granted_managed_system_id: null,
            },
            administrative_authority: {
              capability: 'workspace.admin',
              allowed: true,
              is_requester,
              permission_self_approval: policy.permission_self_approval,
              self_approval_required: is_requester && policy.permission_self_approval === 'allowed',
            },
            approval_scope_candidates: [],
            matching_denies: [],
            risk_indicators: [],
            allowed_actions: open ? ['reject'] : [],
          });
        }
        const cap = capability(row);
        const recipient: ActorContext = {
          actor_id: requester.id,
          workspace_id: actor.workspace_id,
          role_level: requester.role_level,
        };
        if (row.requestedScopeKind !== 'managed_system') {
          const target = requestScope(row);
          const validTarget = isValidSiteRequest(cap, row);
          const matching_denies = cap === 'scope.read'
            ? []
            : await overlappingDenies(tx, actor.workspace_id, requester.id, cap, null);
          const roleAllowed = roleMayHold(cap, requester.role_level);
          // The same conditions `grantedRooms` judges with: unit and catalog, current Role Level, explicit deny, active grant.
          const covering = validTarget && roleAllowed && matching_denies.length === 0
            ? await findCoveringSiteGrant(tx, actor.workspace_id, requester.id, target, capabilities, cap)
            : undefined;
          const decision = matching_denies.length > 0
            ? ({ allow: false, reason: 'explicit_deny', requestable: null } as const)
            : covering
              ? ({ allow: true, via: 'direct_grant', grant_id: covering.id } as const)
              : ({ allow: false, reason: 'no_grant', requestable: null } as const);
          const risk_indicators: PermissionRiskIndicator[] = [];
          if (capabilities.meta(cap).sensitive)
            risk_indicators.push({ code: 'sensitive_capability', evidence: { capability: cap } });
          if (row.requestedExpiration === null)
            risk_indicators.push({ code: 'no_expiration', evidence: { requested_expiration: null } });
          const [firstDeny, ...otherDenies] = matching_denies;
          if (firstDeny)
            risk_indicators.push({
              code: 'active_deny',
              evidence: { denies: [firstDeny, ...otherDenies] },
            });
          const policy = await getResolvedWorkspaceSettings(tx, actor.workspace_id);
          const is_requester = actor.actor_id === requester.id;
          const open = row.status === 'pending' || row.status === 'needs_more_info';
          const canApprove = validTarget && roleAllowed && matching_denies.length === 0
            && !(is_requester && policy.permission_self_approval === 'forbidden');
          return permissionRequestAdminDetailSchema.parse({
            ...(await common(tx, actor, row)), requester,
            effective_access: {
              decision,
              scope: { kind: 'scoped', managed_system_ids: [] },
              ...scopeFields(target),
              expires_at: covering?.expiresAt?.toISOString() ?? null, granted_managed_system_id: null,
              ...(covering ? grantedScopeFields({ kind: covering.scopeKind, site: covering.scopeSite, room: covering.scopeRoom }) : {}),
            },
            administrative_authority: { capability: 'workspace.admin', allowed: true, is_requester,
              permission_self_approval: policy.permission_self_approval, self_approval_required: is_requester && policy.permission_self_approval === 'allowed' },
            approval_scope_candidates: validTarget ? [{ managed_system_id: null, ...scopeFields(target) }] : [],
            matching_denies, risk_indicators,
            allowed_actions: open ? [...(canApprove ? ['approve'] : []), 'reject', 'need_more_info'] : [],
          });
        }
        const decision = applyAdminModuleBypass(
          requester.role_level,
          cap,
          await checkService.checkCapability(
            recipient,
            cap,
            {
              workspace_id: actor.workspace_id,
              ...(row.requestedManagedSystemId === null
                ? {}
                : { managed_system_id: row.requestedManagedSystemId }),
            },
            { tx },
          ),
          capabilities,
        );
        const scope = await checkService.capabilityScope(
          recipient,
          cap,
          {
            workspace_id: actor.workspace_id,
          },
          { tx },
        );
        const [grant] =
          decision.allow && decision.grant_id !== undefined
            ? await tx
                .select({
                  expiresAt: permissionGrants.expiresAt,
                  managedSystemId: permissionGrants.managedSystemId,
                })
                .from(permissionGrants)
                .where(
                  and(
                    eq(permissionGrants.id, decision.grant_id),
                    eq(permissionGrants.scopeKind, 'managed_system'),
                    eq(permissionGrants.workspaceId, actor.workspace_id),
                    eq(permissionGrants.actorId, requester.id),
                  ),
                )
                .limit(1)
            : [];
        // Overlap is deliberately separate from checkCapability's existing scope semantics.
        const matching_denies = await overlappingDenies(tx, actor.workspace_id, requester.id, cap, row.requestedManagedSystemId);
        const risk_indicators: PermissionRiskIndicator[] = [];
        if (capabilities.meta(cap).sensitive)
          risk_indicators.push({ code: 'sensitive_capability', evidence: { capability: cap } });
        if (row.requestedManagedSystemId === null)
          risk_indicators.push({ code: 'workspace_scope', evidence: { managed_system_id: null } });
        if (row.requestedExpiration === null)
          risk_indicators.push({ code: 'no_expiration', evidence: { requested_expiration: null } });
        const [firstDeny, ...otherDenies] = matching_denies;
        if (firstDeny)
          risk_indicators.push({
            code: 'active_deny',
            evidence: { denies: [firstDeny, ...otherDenies] },
          });
        const candidates = await supportedScopeCandidates(tx, actor.workspace_id, cap, capabilities);
        const approval_scope_candidates = isSupportedScope(
          candidates,
          row.requestedManagedSystemId,
          row.requestedObjectType,
          row.requestedObjectId,
        )
          ? candidates.filter(
              (candidate) =>
                row.requestedManagedSystemId === null ||
                candidate.managed_system_id === row.requestedManagedSystemId,
            )
          : [];
        const policy = await getResolvedWorkspaceSettings(tx, actor.workspace_id);
        const is_requester = actor.actor_id === requester.id;
        const open = row.status === 'pending' || row.status === 'needs_more_info';
        const canApprove =
          approval_scope_candidates.length > 0 && matching_denies.length === 0 &&
          !(is_requester && policy.permission_self_approval === 'forbidden');
        const canDeny = capabilities.meta(cap).grantScope !== 'site_room';
        return permissionRequestAdminDetailSchema.parse({
          ...(await common(tx, actor, row)),
          requester,
          effective_access: {
            decision,
            scope,
            expires_at: grant?.expiresAt?.toISOString() ?? null,
            granted_managed_system_id: grant?.managedSystemId ?? null,
          },
          administrative_authority: {
            capability: 'workspace.admin',
            allowed: true,
            is_requester,
            permission_self_approval: policy.permission_self_approval,
            self_approval_required: is_requester && policy.permission_self_approval === 'allowed',
          },
          approval_scope_candidates,
          matching_denies,
          risk_indicators,
          allowed_actions: open
            ? [...(canApprove ? ['approve'] : []), 'reject', 'need_more_info', ...(canDeny ? ['deny'] : [])]
            : [],
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  return { ownerDetail, adminDetail, adminTargetLabel };
}
