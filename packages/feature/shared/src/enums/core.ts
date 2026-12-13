// The API checks this tuple against the SDK wire contract.
export const API_TOKEN_KINDS = ['personal', 'service'] as const;

export const PERMISSION_SELF_APPROVAL_VALUES = ['allowed', 'forbidden'] as const;
export type PermissionSelfApproval = (typeof PERMISSION_SELF_APPROVAL_VALUES)[number];

export const VOC_CREATE_MODES = ['open', 'restricted'] as const;
export type VocCreateMode = (typeof VOC_CREATE_MODES)[number];

export const CORE_SAVED_VIEW_SURFACES = ['voc', 'tasks', 'task_requests', 'findings'] as const;
export type SavedViewSurface = (typeof CORE_SAVED_VIEW_SURFACES)[number];

export const ENTITY_LINK_VISIBILITIES = [
  'internal_only',
  'summary_visible',
  'visible_to_reporter',
  'admin_only',
] as const;
export type EntityLinkVisibility = (typeof ENTITY_LINK_VISIBILITIES)[number];

export const ENTITY_LINK_STATUSES = ['active', 'stale', 'detached', 'revoked'] as const;
export type EntityLinkStatus = (typeof ENTITY_LINK_STATUSES)[number];

export const RESPONSIBILITY_DEFAULT_WORKFLOWS = ['voc', 'finding', 'task_request', 'task'] as const;
export type ResponsibilityDefaultWorkflow = (typeof RESPONSIBILITY_DEFAULT_WORKFLOWS)[number];

export const RESPONSIBILITY_DEFAULT_ROLES = ['owner', 'reviewer'] as const;
export type ResponsibilityDefaultRole = (typeof RESPONSIBILITY_DEFAULT_ROLES)[number];

export const RESPONSIBILITY_DEFAULT_RULES = [
  'managed_system_owner',
  'managed_system_reviewer',
  'analytics_area_owner',
] as const;
export type ResponsibilityDefaultRule = (typeof RESPONSIBILITY_DEFAULT_RULES)[number];

export const RESPONSIBILITY_DEFAULT_FAILURE_CATEGORIES = [
  'missing',
  'invalid_pair',
  'foreign_workspace',
  'archived_team',
  'ineligible_actor',
] as const;
export type ResponsibilityDefaultFailureCategory = (typeof RESPONSIBILITY_DEFAULT_FAILURE_CATEGORIES)[number];
