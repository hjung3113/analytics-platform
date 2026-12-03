export const VF_REVISION_MAX_LENGTH = 200;
export const VF_REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?![\s\S])/;
export const VF_DIGEST_PATTERN = /^[0-9a-f]{64}(?![\s\S])/;
export const VF_SNAPSHOT_MAX_ITEMS = 500;
export const VF_ITEM_DECISION_CHOICES = ['confirm', 'reject', 'close_unverified'] as const;
/** Longest VF human reason, in Unicode code points after trimming (the server's `vfHumanReason` and the screen check this). */
export const VF_REASON_MAX_LENGTH = 1_000;
export const VF_FOLLOWUP_KINDS = ['apply', 'remerge'] as const;
/** Kinds a VF review item can be: the server's snapshot schema and the screen's row type read this one list. */
export const VF_REVIEW_KINDS = ['defect_candidate', 'review_candidate'] as const;
export type VfReviewKind = typeof VF_REVIEW_KINDS[number];
/** Review states a submitted snapshot item can carry; a derived row adds `missing` when the item left the snapshot. */
export const VF_REVIEW_STATES = ['decidable', 'hold'] as const;
export type VfReviewState = typeof VF_REVIEW_STATES[number];
/** Exception chips of the VF review list: the request schema and the screen's chips. */
export const VF_REVIEW_EXCEPTIONS = ['stale', 'hold', 'missing'] as const;
export type VfReviewException = typeof VF_REVIEW_EXCEPTIONS[number];
export const VF_APPLY_STATES = ['unapplied', 'applied', 'changed'] as const;
export type VfApplyState = typeof VF_APPLY_STATES[number];
export const VF_WAITING_REASONS = ['undecided', 'binding_changed'] as const;
export type VfWaitingReason = typeof VF_WAITING_REASONS[number];
/** Field codes the server returns when an item decision conflicts; the screen maps each to its own notice. */
export const VF_DECISION_CONFLICT_CODES = ['decision_id_reused', 'item_not_decidable', 'binding_stale', 'supersedes_mismatch'] as const;
export type VfDecisionConflictCode = typeof VF_DECISION_CONFLICT_CODES[number];
