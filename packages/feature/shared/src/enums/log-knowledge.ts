export const ACCESS_MODES = ['internal', 'restricted'] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export const ACCESS_TARGET_KINDS = ['model', 'software', 'item'] as const;
export type AccessTargetKind = (typeof ACCESS_TARGET_KINDS)[number];

export const ACCESS_EFFECTS = ['allow', 'deny'] as const;
export type AccessEffect = (typeof ACCESS_EFFECTS)[number];

export const CATALOG_TARGET_KINDS = ['vendor', 'process', 'model', 'software'] as const;
export type CatalogTargetKind = (typeof CATALOG_TARGET_KINDS)[number];

export const EXTERNAL_IDENTITY_MAPPING_STATES = ['proposed', 'accepted', 'rejected'] as const;

export const IMPORT_FILE_TYPES = ['csv', 'xlsx'] as const;
export const IMPORT_JOB_STATUSES = [
  'uploaded', 'mapped', 'validated', 'review_required', 'applying', 'completed', 'partial_failure', 'failed', 'cancelled',
] as const;
export const IMPORT_PLAN_STATES = ['pending', 'new', 'unchanged', 'update', 'conflict', 'error'] as const;
export const IMPORT_APPLY_STATUSES = ['applied', 'unchanged', 'skipped', 'excluded', 'unresolved', 'conflict', 'failed'] as const;
export const IMPORT_RESOLUTIONS = ['skip', 'map', 'create'] as const;
// Migration 0087 accepts abort; the resolution action has never offered it.
export const STORED_IMPORT_RESOLUTIONS = [...IMPORT_RESOLUTIONS, 'abort'] as const;
