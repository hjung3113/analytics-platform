export const ACCESS_MODES = ['internal', 'restricted'] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export const ITEM_TYPE_CODES = ['anomaly', 'needs_check', 'behavior_note', 'guideline'] as const;
export type ItemTypeCode = (typeof ITEM_TYPE_CODES)[number];

export const PUBLICATION_STATES = ['published', 'archived'] as const;
export const VERIFICATION_STATES = ['not_checked', 'observed', 'verified', 'disputed'] as const;
export const PROCESSING_STATES = ['open', 'under_investigation', 'resolved'] as const;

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

export const DRAFT_ORIGINS = ['human', 'ai', 'validator'] as const;
export type DraftOrigin = (typeof DRAFT_ORIGINS)[number];

export const DRAFT_PROPOSAL_TYPES = ['create', 'revise'] as const;
export type DraftProposalType = (typeof DRAFT_PROPOSAL_TYPES)[number];

export const DRAFT_STATUSES = ['draft', 'submitted', 'changes_requested', 'approved', 'rejected', 'withdrawn'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export const DRAFT_REVIEW_DECISIONS = ['approved', 'rejected', 'changes_requested'] as const satisfies readonly DraftStatus[];
export type DraftReviewDecision = (typeof DRAFT_REVIEW_DECISIONS)[number];

export const DRAFT_AUTHOR_AUTHS = ['session', 'token'] as const;
export type DraftAuthorAuth = (typeof DRAFT_AUTHOR_AUTHS)[number];
