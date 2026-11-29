import { z } from 'zod';
import { permissionScopeKindSchema } from './scope-kinds.js';

// Wire contract: docs/architecture/platform-api/api/permissions.md §Department rules.
const departmentName = z.string().trim().min(1).refine(value => !value.includes('\u0000'));
const nullableScopes = {
  managed_system_id: z.string().uuid().nullable(),
  scope_site: z.string().nullable(),
  scope_room: z.string().nullable(),
};
export const createDepartmentRuleSchema = z.object({
  department: departmentName,
  permission_group_id: z.string().uuid(),
  // Key order sets the order of validation messages in a 422; keep the API's original order.
  managed_system_id: nullableScopes.managed_system_id.optional(),
  scope_kind: permissionScopeKindSchema.default('managed_system'),
  scope_site: nullableScopes.scope_site.optional(),
  scope_room: nullableScopes.scope_room.optional(),
}).strict();
export type CreateDepartmentRule = z.input<typeof createDepartmentRuleSchema>;

export const departmentRuleItemSchema = z.object({
  id: z.string().uuid(),
  department: departmentName,
  permission_group_id: z.string().uuid(),
  group_name: z.string(),
  includes_managed_system: z.boolean(),
  scope_kind: permissionScopeKindSchema,
  ...nullableScopes,
  created_by_actor_id: z.string().uuid(),
  created_at: z.string().datetime(),
}).strict();
export type DepartmentRuleItem = z.infer<typeof departmentRuleItemSchema>;

export const departmentRulesResponseSchema = z.object({ items: z.array(departmentRuleItemSchema) }).strict();
export const deleteDepartmentRuleResponseSchema = z.undefined();
