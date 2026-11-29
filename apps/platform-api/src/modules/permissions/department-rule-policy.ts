import { and, eq, isNull } from 'drizzle-orm';
import { departmentRules } from '../../db/schema/permission.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import type { CapabilityRegistry } from './capability-registry.js';

export function departmentRuleCapabilityError(capability: string, registry: CapabilityRegistry): string | undefined {
  if (capability === 'workspace.admin') return 'department rules cannot grant workspace.admin';
  if (!registry.has(capability)) return 'department rules require registered capabilities';
  if (registry.meta(capability).sensitive) return 'department rules cannot grant sensitive capabilities';
  return undefined;
}

/** Rule-origin rows stay on record and must still satisfy the current capability policy to authorize. */
export function isGrantEligibleForAuthorization(
  row: { departmentRuleId: string | null },
  capability: string,
  registry: CapabilityRegistry,
): boolean {
  return row.departmentRuleId === null || departmentRuleCapabilityError(capability, registry) === undefined;
}

/** The caller holds the same group lock used by rule creation. */
export async function assertLinkedGroupChange(
  tx: Tx, input: { workspaceId: string; groupId: string; action: 'archive' | 'update'; capabilities?: string[] | undefined },
  registry: CapabilityRegistry,
) {
  const messages = input.capabilities?.map((capability) => departmentRuleCapabilityError(capability, registry));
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
