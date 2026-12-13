export const SHARE_SCOPES = ['private', 'workspace'] as const;
export type ShareScope = (typeof SHARE_SCOPES)[number];

export const DATASET_STATUSES = ['active', 'archived'] as const;
export type DatasetStatus = (typeof DATASET_STATUSES)[number];

export const CANDIDATE_ORIGINS = ['manual', 'round_evidence'] as const;
export type CandidateOrigin = (typeof CANDIDATE_ORIGINS)[number];

export const CANDIDATE_STATUSES = ['draft', 'approved', 'rejected'] as const;
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];

export const BASELINE_STATUSES = ['draft', 'approved', 'superseded'] as const;
export type BaselineStatus = (typeof BASELINE_STATUSES)[number];

export const BASELINE_EVENT_KINDS = ['created', 'updated', 'approved', 'superseded'] as const;
export type BaselineEventKind = (typeof BASELINE_EVENT_KINDS)[number];

export const REVIEW_LABELS = ['false_positive', 'false_negative', 'accepted_change', 'needs_review'] as const;
export type ReviewLabel = (typeof REVIEW_LABELS)[number];
