import { z } from 'zod';
import { requestedPermissionScopeFields, grantedPermissionScopeFields, permissionScopeFields } from './scope-kinds.js';
import { permissionScopeCandidateSchema } from './submit-more-info.js';
import { ROLE_LEVEL_VALUES } from '../enums/actors.js';
import { PERMISSION_SELF_APPROVAL_VALUES } from '../enums/core.js';
import { OPEN_PERMISSION_REQUEST_STATUS_VALUES, PERMISSION_REQUEST_STATUSES, type PermissionRequestStatus } from '../enums/permissions.js';

export type { PermissionRequestStatus } from '../enums/permissions.js';
export const permissionRequestStatusSchema = z.enum(PERMISSION_REQUEST_STATUSES);
/** Statuses a requester can still act on (withdraw, supplement): the request is not decided yet. */
export const OPEN_PERMISSION_REQUEST_STATUSES: ReadonlySet<PermissionRequestStatus> = new Set(OPEN_PERMISSION_REQUEST_STATUS_VALUES);

const scopeSchema = z.object({ managed_system_id: z.string().uuid().nullable() }).strict();
export const permissionMatchingDenySchema = scopeSchema.extend({ id: z.string().uuid() });
export const permissionRiskIndicatorSchema = z.discriminatedUnion('code', [
  z
    .object({
      code: z.literal('sensitive_capability'),
      evidence: z.object({ capability: z.string().min(1) }).strict(),
    })
    .strict(),
  z
    .object({
      code: z.literal('workspace_scope'),
      evidence: z.object({ managed_system_id: z.null() }).strict(),
    })
    .strict(),
  z
    .object({
      code: z.literal('no_expiration'),
      evidence: z.object({ requested_expiration: z.null() }).strict(),
    })
    .strict(),
  z
    .object({
      code: z.literal('active_deny'),
      evidence: z.object({ denies: z.array(permissionMatchingDenySchema).nonempty() }).strict(),
    })
    .strict(),
]);
export type PermissionRiskIndicator = z.infer<typeof permissionRiskIndicatorSchema>;

// Source owners provide only authorized navigation metadata, never authored text or responses.
export const permissionSourceSummarySchema = z
  .object({
    type: z.enum(['voc', 'task']),
    id: z.string().uuid(),
    display_id: z.string().min(1),
    status: z.string().min(1),
  })
  .strict();
export type PermissionSourceSummary = z.infer<typeof permissionSourceSummarySchema>;

const permissionSelectedRequestSchema = z
  .object({
    id: z.string().uuid(),
    requester_actor_id: z.string().uuid(),
    ...requestedPermissionScopeFields,
    requested_capability: z.string().min(1),
    // ADR-0157 decision 7: present on a declared-prefix request; false when the server's bundle no longer declares it.
    in_declarations: z.boolean().optional(),
    requested_managed_system_id: z.string().uuid().nullable(),
    requested_object_type: z.string().nullable(),
    requested_object_id: z.string().uuid().nullable(),
    reason: z.string(),
    requested_expiration: z.string().datetime().nullable(),
    source_object_type: z.string().nullable(),
    source_object_id: z.string().uuid().nullable(),
    source_action_id: z.string().nullable(),
    return_route_intent: z.string().nullable(),
    source_summary: permissionSourceSummarySchema.nullable(),
    status: permissionRequestStatusSchema,
    revision: z.number().int().positive(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    /** #2408: rows of one batch request share `batch_id`; `permission_group` is the origin group. */
    batch_id: z.string().uuid().nullable().optional(),
    permission_group: z.object({ id: z.string().uuid(), name: z.string() }).strict().nullable().optional(),
  })
  .strict();

export const permissionRequestOwnerDetailSchema = permissionSelectedRequestSchema.extend({
  latest_admin_question: z
    .object({ note: z.string().min(1), created_at: z.string().datetime() })
    .strict()
    .nullable(),
  /** How a refused request ended, for its owner: `rejected` carries the reviewer's reason; `denied` (explicit deny) never carries one. Null unless the request is rejected. */
  latest_admin_decision: z
    .object({ outcome: z.enum(['rejected', 'denied']), reason: z.string().min(1).nullable(), created_at: z.string().datetime() })
    .strict()
    .nullable()
    .optional(),
  editable_scope_candidates: z.array(permissionScopeCandidateSchema),
  allowed_actions: z.array(z.enum(['edit', 'supplement', 'withdraw'])),
});
export type PermissionRequestOwnerDetail = z.infer<typeof permissionRequestOwnerDetailSchema>;

const accessDecisionSchema = z.union([
  z
    .object({
      allow: z.literal(true),
      via: z.enum(['direct_grant', 'role', 'managed_system_scope']),
      grant_id: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      allow: z.literal(false),
      reason: z.enum([
        'workspace_mismatch',
        'explicit_deny',
        'no_grant',
        'grant_expired',
        'grant_revoked',
        'sensitive_reason_missing',
      ]),
      requestable: z
        .array(
          z
            .object({
              workspace_id: z.string().uuid(),
              managed_system_id: z.string().uuid().optional(),
            })
            .strict(),
        )
        .nullable(),
    })
    .strict(),
]);
export const permissionRequestAdminDetailSchema = permissionSelectedRequestSchema.extend({
  requester: z
    .object({
      id: z.string().uuid(),
      display_name: z.string(),
      role_level: z.enum(ROLE_LEVEL_VALUES),
    })
    .strict(),
  effective_access: z
    .object({
      decision: accessDecisionSchema,
      scope: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('all') }).strict(),
        z
          .object({ kind: z.literal('scoped'), managed_system_ids: z.array(z.string().uuid()) })
          .strict(),
      ]),
      expires_at: z.string().datetime().nullable(),
      ...permissionScopeFields,
      ...grantedPermissionScopeFields,
      granted_managed_system_id: z.string().uuid().nullable(),
    })
    .strict(),
  administrative_authority: z
    .object({
      capability: z.literal('workspace.admin'),
      allowed: z.literal(true),
      is_requester: z.boolean(),
      permission_self_approval: z.enum(PERMISSION_SELF_APPROVAL_VALUES),
      self_approval_required: z.boolean(),
    })
    .strict(),
  approval_scope_candidates: z.array(permissionScopeCandidateSchema),
  matching_denies: z.array(permissionMatchingDenySchema),
  risk_indicators: z.array(permissionRiskIndicatorSchema),
  allowed_actions: z.array(z.enum(['approve', 'reject', 'need_more_info', 'deny'])),
});
export type PermissionRequestAdminDetail = z.infer<typeof permissionRequestAdminDetailSchema>;
