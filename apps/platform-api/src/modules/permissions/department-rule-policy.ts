import { and, eq, isNull } from 'drizzle-orm';
import { departmentRules } from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import type { CapabilityRegistry } from './capability-registry.js';

export function departmentRuleCapability(capability: string, registry: CapabilityRegistry) {
  if (capability === 'workspace.admin') {
    return { error: { code: 'forbidden_workspace_admin', message: 'department rules cannot grant workspace.admin' } };
  }
  if (!registry.has(capability)) {
    return { error: { code: 'unknown_capability', message: 'department rules require registered capabilities' } };
  }
  if (registry.meta(capability).sensitive) {
    return { error: { code: 'sensitive_capability', message: 'department rules cannot grant sensitive capabilities' } };
  }
  if (capability !== 'scope.read' && registry.meta(capability).grantScope === 'site_room') {
    return { error: { code: 'unsupported_site_room_capability', message: 'department rules do not support site_room capabilities other than scope.read' } };
  }
  return { capability };
}

/** Rule-origin rows stay on record and must still satisfy the current capability policy to authorize. */
export function isGrantEligibleForAuthorization(
  row: { departmentRuleId: string | null },
  capability: string,
  registry: CapabilityRegistry,
): boolean {
  return row.departmentRuleId === null || departmentRuleCapability(capability, registry).error === undefined;
}

/** The caller holds the same group lock used by rule creation. */
export async function assertLinkedGroupChange(
  tx: Tx, input: { workspaceId: string; groupId: string; action: 'archive' | 'update'; capabilities?: string[] | undefined },
  registry: CapabilityRegistry,
) {
  const messages = input.capabilities?.map((capability) => departmentRuleCapability(capability, registry).error?.message);
  const forbiddenIndex = messages?.findIndex((message) => message !== undefined) ?? -1;
  if (input.action === 'update' && forbiddenIndex < 0) return;
  const [link] = await tx.select({ id: departmentRules.id }).from(departmentRules).where(and(
    eq(departmentRules.workspaceId, input.workspaceId), eq(departmentRules.groupId, input.groupId),
    isNull(departmentRules.deletedAt),
  )).limit(1);
  if (!link) return;
  if (input.action === 'archive') {
    throw new HttpError('validation.failed', 'delete the live department rules before archiving this group');
  }
  throw new HttpError('validation.failed', messages?.[forbiddenIndex] ?? 'capability is unavailable to department rules', {
    fields: [{ path: ['capabilities', forbiddenIndex], code: 'custom' }],
  });
}
