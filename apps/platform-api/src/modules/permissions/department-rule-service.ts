import { ROLE_LEVEL_VALUES, type CapabilityName } from '@ap/feature-shared';
import { and, asc, eq, gt, isNull, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import { departmentRules, permissionGrants, permissionGroups } from '../../db/schema/permission.js';
import type { DrizzleTx, Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { isDeadlock, isUniqueViolation } from '../../lib/pg-unique-violation.js';
import { lockWorkspaceActor } from '../auth/index.js';
import type { AuditService } from '../core/audit/audit-service.js';
import type { NotificationNotifier } from '../notifications/index.js';
import { getResolvedWorkspaceSettingsForUpdate } from '../workspace-settings/index.js';
import { capabilitiesOf, type ActorContext, type CheckService } from './check-service.js';
import { departmentRuleCapabilityError } from './department-rule-policy.js';
import { directGrantPreflight } from './direct-grant-preflight.js';
import { writePermissionGrant } from './grant-command.js';
import { permissionGroupMembers } from './group-service.js';
import { revokePermissionGrant } from './revoke-command.js';
import type { ScopeCatalog } from './scope-catalog.js';
import { grantScope, managedScope } from './site-scope-policy.js';
import { validateSupportedScope } from './supported-scope-policy.js';

const departmentName = z.string().trim().min(1).refine((value) => !value.includes('\u0000'));
export const createDepartmentRuleSchema = z.object({
  department: departmentName,
  permission_group_id: z.string().uuid(),
  managed_system_id: z.string().uuid().nullable().optional(),
  scope_kind: z.enum(['managed_system', 'site', 'site_room']).default('managed_system'),
  scope_site: z.string().nullable().optional(),
  scope_room: z.string().nullable().optional(),
}).strict();

type CreateRule = z.infer<typeof createDepartmentRuleSchema>;
type Rule = typeof departmentRules.$inferSelect;
type RuleScope = Pick<Rule, 'includesManagedSystem' | 'managedSystemId' | 'scopeKind' | 'scopeSite' | 'scopeRoom'>;
type Login = { workspaceId: string; actorId: string; department: string };
type Deps = {
  db: Db;
  checkService: CheckService;
  auditService: AuditService;
  notify: NotificationNotifier;
  scopeCatalog?: ScopeCatalog | undefined;
  warn?: (message: string) => void;
};

function item(rule: Rule, groupName: string) {
  return {
    id: rule.id,
    department: rule.department,
    permission_group_id: rule.groupId,
    group_name: groupName,
    includes_managed_system: rule.includesManagedSystem,
    managed_system_id: rule.managedSystemId,
    scope_kind: rule.scopeKind,
    scope_site: rule.scopeSite,
    scope_room: rule.scopeRoom,
    created_by_actor_id: rule.createdByActorId,
    created_at: rule.createdAt.toISOString(),
  };
}

function invalid(field: string, message: string): never {
  throw new HttpError('validation.failed', message, { fields: [{ path: [field], code: 'custom' }] });
}

function groupNotFound(): never {
  throw new HttpError('not_found.record', 'permission group not found');
}

function liveRule(workspaceId: string) {
  return and(eq(departmentRules.workspaceId, workspaceId), isNull(departmentRules.deletedAt));
}

export function createDepartmentRuleService(deps: Deps) {
  const registry = capabilitiesOf(deps.checkService);

  async function assertAdmin(tx: Tx, actor: ActorContext) {
    const decision = await deps.checkService.checkCapability(actor, 'workspace.admin', { workspace_id: actor.workspace_id }, { tx });
    if (!decision.allow) throw new HttpError('permission.denied', 'workspace.admin required');
  }

  function eligibleMembers(members: string[]): CapabilityName[] {
    return members.map((capability) => {
      const message = departmentRuleCapabilityError(capability, registry);
      if (!registry.has(capability) || message !== undefined) {
        invalid('permission_group_id', message ?? 'department rules require registered capabilities');
      }
      return capability;
    });
  }

  async function validateRow(
    tx: Tx, workspaceId: string, rule: RuleScope, capability: CapabilityName, recipientRole: string | undefined,
  ) {
    const siteGrant = capability === 'scope.read';
    if (!siteGrant && !rule.includesManagedSystem) {
      invalid('scope_kind', 'department rule has no Managed System scope');
    }
    const scope = siteGrant ? grantScope(rule) : managedScope;
    const managedSystemId = siteGrant ? null : rule.managedSystemId;
    await validateSupportedScope(tx, workspaceId, capability, managedSystemId, null, null, {
      scope, scopeCatalog: deps.scopeCatalog, scopePrefix: '', field: 'managed_system_id',
      capabilityField: 'permission_group_id', capabilities: registry, recipientRole,
    });
    return { scope, managedSystemId };
  }

  async function list(actor: ActorContext) {
    return deps.db.transaction(async (tx) => {
      await assertAdmin(tx, actor);
      const rows = await tx.select({ rule: departmentRules, groupName: permissionGroups.name })
        .from(departmentRules).innerJoin(permissionGroups, and(
          eq(departmentRules.groupId, permissionGroups.id), eq(departmentRules.workspaceId, permissionGroups.workspaceId),
        ))
        .where(liveRule(actor.workspace_id))
        .orderBy(asc(departmentRules.department), asc(permissionGroups.name), asc(departmentRules.id));
      return { items: rows.map(({ rule, groupName }) => item(rule, groupName)) };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  async function create(actor: ActorContext, input: CreateRule) {
    try {
      return await deps.db.transaction(async (tx) => {
        await assertAdmin(tx, actor);
        const [group] = await tx.select().from(permissionGroups).where(and(
          eq(permissionGroups.id, input.permission_group_id), eq(permissionGroups.workspaceId, actor.workspace_id),
          isNull(permissionGroups.archivedAt),
        )).for('share');
        if (!group) groupNotFound();
        if (group.kind !== 'operator') invalid('permission_group_id', 'department rules require an operator permission group');
        const members = eligibleMembers(await permissionGroupMembers(tx, group.id));
        if (!members.length) invalid('permission_group_id', 'department rules require a group with capabilities');
        const includesSite = members.includes('scope.read');
        const scope: RuleScope = {
          scopeKind: input.scope_kind,
          scopeSite: input.scope_site ?? null,
          scopeRoom: input.scope_room ?? null,
          managedSystemId: input.managed_system_id ?? null,
          includesManagedSystem: members.some((capability) => capability !== 'scope.read'),
        };
        if (includesSite !== (scope.scopeKind !== 'managed_system') ||
          (!includesSite && (scope.scopeSite !== null || scope.scopeRoom !== null))) {
          invalid('scope_kind', 'site and room scope must match the group’s scope.read capability');
        }
        if (!scope.includesManagedSystem && scope.managedSystemId !== null) {
          invalid('managed_system_id', 'this group has no Managed System capabilities');
        }
        for (const capability of members) {
          // A rule has no recipient yet. Validate the scope against an eligible Role Level.
          const role = ROLE_LEVEL_VALUES.find((level) => !registry.excludesRole(capability, level));
          await validateRow(tx, actor.workspace_id, scope, capability, role);
        }
        const [rule] = await tx.insert(departmentRules).values({
          ...scope, workspaceId: actor.workspace_id, department: input.department,
          groupId: group.id, createdByActorId: actor.actor_id,
        }).returning();
        if (!rule) throw new HttpError('internal.unexpected', 'department rule insert returned no row');
        await deps.auditService.record(tx, {
          workspace_id: actor.workspace_id, actor_id: actor.actor_id,
          subject_type: 'permission_department_rule', subject_id: rule.id, event_type: 'permission_department_rule_created',
          summary: 'Department rule created', detail: { rule_id: rule.id, group_id: group.id, department: rule.department },
        });
        return item(rule, group.name);
      });
    } catch (error) {
      if (isUniqueViolation(error, 'department_rules_live_uq')) {
        invalid('department', 'a live department rule already uses this group and scope');
      }
      throw error;
    }
  }

  async function remove(actor: ActorContext, id: string) {
    await deps.db.transaction(async (tx) => {
      await assertAdmin(tx, actor);
      const [rule] = await tx.update(departmentRules).set({ deletedAt: new Date() })
        .where(and(liveRule(actor.workspace_id), eq(departmentRules.id, id))).returning();
      if (!rule) throw new HttpError('not_found.record', 'department rule not found');
      await deps.auditService.record(tx, {
        workspace_id: actor.workspace_id, actor_id: actor.actor_id,
        subject_type: 'permission_department_rule', subject_id: rule.id, event_type: 'permission_department_rule_deleted',
        summary: 'Department rule deleted', detail: { rule_id: rule.id, group_id: rule.groupId, department: rule.department },
      });
    });
  }

  async function applyRule(tx: DrizzleTx, rule: Rule, login: Login, role: string) {
    const capabilities = await permissionGroupMembers(tx, rule.groupId);
    // A declaration removed since creation is unavailable. Other members can still be granted.
    const members = eligibleMembers(capabilities.filter(registry.has));
    if (members.length !== capabilities.length) deps.warn?.('department rule grant row is no longer declared');
    if (rule.createdByActorId === login.actorId) {
      const settings = await getResolvedWorkspaceSettingsForUpdate(tx, login.workspaceId);
      if (settings.permission_self_approval === 'forbidden') return;
    }
    const grantIds: string[] = [];
    for (const capability of members.sort()) {
      try {
        const { scope, managedSystemId } = await validateRow(tx, login.workspaceId, rule, capability, role);
        const state = await directGrantPreflight(tx, login.workspaceId, login.actorId, capability, managedSystemId, scope);
        if (state.state !== 'available') continue;
        const result = await writePermissionGrant(tx, {
          workspaceId: login.workspaceId, actorId: login.actorId, capability, scope,
          managedSystemId, grantedByActorId: rule.createdByActorId,
          expiresAt: null, reason: null, permissionGroupId: rule.groupId, departmentRuleId: rule.id,
        });
        grantIds.push(result.item.id);
      } catch (error) {
        if (error instanceof HttpError && error.code === 'conflict.capability_already_granted') continue;
        if (!(error instanceof HttpError) || error.code !== 'validation.failed') throw error;
        // Role or scope may have changed since creation. Preserve the other valid rows.
        deps.warn?.('department rule grant row failed validation');
      }
    }
    if (!grantIds.length) return;
    await deps.auditService.record(tx, {
      workspace_id: login.workspaceId, actor_id: rule.createdByActorId,
      subject_type: 'permission_department_rule', subject_id: rule.id, event_type: 'rule_grant',
      summary: 'Department rule granted permissions', detail: {
        rule_id: rule.id, group_id: rule.groupId, department: rule.department,
        grantee_actor_id: login.actorId, grant_ids: grantIds,
      },
    });
  }

  async function revokeRuleGrants(tx: DrizzleTx, login: Login, rule: Rule, candidates: string[]) {
    const revokedIds: string[] = [];
    for (const grantId of candidates) {
      try {
        const revoked = await revokePermissionGrant(tx, {
          workspaceId: login.workspaceId, grantId, revokedByActorId: rule.createdByActorId,
          reason: 'Recipient department changed', audit: deps.auditService, notify: deps.notify,
        });
        revokedIds.push(revoked.id);
      } catch (error) {
        // A grant can expire or be manually revoked between selection and the command's row lock.
        if (!(error instanceof HttpError) || error.code !== 'conflict.permission_not_active') throw error;
      }
    }
    if (!revokedIds.length) return;
    await deps.auditService.record(tx, {
      workspace_id: login.workspaceId, actor_id: rule.createdByActorId,
      subject_type: 'permission_department_rule', subject_id: rule.id, event_type: 'rule_revoke',
      summary: 'Department rule permissions revoked', detail: {
        rule_id: rule.id, group_id: rule.groupId, department: rule.department,
        current_department: login.department, grantee_actor_id: login.actorId, grant_ids: revokedIds,
      },
    });
  }

  async function runRuleAtLogin(
    tx: DrizzleTx, operation: (savepoint: DrizzleTx) => Promise<void>, warning: string,
  ) {
    try {
      await tx.transaction(operation);
    } catch (error) {
      // Auth can retry a rule-step deadlock only after rolling back the login transaction.
      if (isDeadlock(error)) throw error;
      // A failed rule otherwise leaves the remaining rules and session eligible to proceed.
      deps.warn?.(warning);
    }
  }

  async function revokeMismatchingRules(tx: DrizzleTx, login: Login) {
    const rows = await tx.select({ rule: departmentRules, grantId: permissionGrants.id })
      .from(permissionGrants)
      .innerJoin(departmentRules, and(
        eq(departmentRules.id, permissionGrants.departmentRuleId),
        eq(departmentRules.workspaceId, permissionGrants.workspaceId),
      ))
      .where(and(
        eq(permissionGrants.workspaceId, login.workspaceId), eq(permissionGrants.actorId, login.actorId),
        ne(departmentRules.department, login.department),
        isNull(permissionGrants.revokedAt), isNull(permissionGrants.supersededAt),
        or(isNull(permissionGrants.expiresAt), gt(permissionGrants.expiresAt, new Date())),
      ))
      .orderBy(asc(departmentRules.id), asc(permissionGrants.id));
    const batches = new Map<string, { rule: Rule; grantIds: string[] }>();
    for (const { rule, grantId } of rows) {
      const batch = batches.get(rule.id);
      if (batch) batch.grantIds.push(grantId);
      else batches.set(rule.id, { rule, grantIds: [grantId] });
    }
    for (const { rule, grantIds } of batches.values()) {
      await runRuleAtLogin(tx, (savepoint) => revokeRuleGrants(savepoint, login, rule, grantIds),
        'department rule revocation skipped during login');
    }
  }

  async function applyAtLogin(tx: DrizzleTx, login: Login) {
    const recipient = await lockWorkspaceActor(tx, login);
    if (recipient?.actor_type !== 'internal_member') return;
    await revokeMismatchingRules(tx, login);
    const rows = await tx.select({ rule: departmentRules }).from(departmentRules)
      .innerJoin(permissionGroups, and(
        eq(departmentRules.groupId, permissionGroups.id), eq(departmentRules.workspaceId, permissionGroups.workspaceId),
        eq(permissionGroups.kind, 'operator'), isNull(permissionGroups.archivedAt),
      ))
      .where(and(liveRule(login.workspaceId), eq(departmentRules.department, login.department)))
      .orderBy(asc(permissionGroups.id), asc(departmentRules.id))
      // Lock both joined tables. Drizzle's OF list emits schema-qualified names, which Postgres rejects.
      .for('share');
    for (const { rule } of rows) {
      // Use locked live rules and group membership. Roll back this rule if its audit or grant fails.
      await runRuleAtLogin(tx, (savepoint) => applyRule(savepoint, rule, login, recipient.role_level),
        'department rule skipped during login');
    }
  }

  return { list, create, remove, applyAtLogin };
}

export type DepartmentRuleService = ReturnType<typeof createDepartmentRuleService>;
