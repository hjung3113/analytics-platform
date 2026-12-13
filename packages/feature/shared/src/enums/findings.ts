export const FINDING_STATUSES = ['draft', 'active', 'not_actionable', 'converted', 'archived'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const FINDING_COMMENT_KINDS = ['note', 'status_change'] as const;
export type FindingCommentKind = (typeof FINDING_COMMENT_KINDS)[number];

export const FINDING_SOURCE_TYPES = ['voc', 'voc_cluster', 'survey', 'survey_response', 'manual'] as const;
export type FindingSourceType = (typeof FINDING_SOURCE_TYPES)[number];

export const FINDING_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_CONFIDENCES = ['low', 'medium', 'high'] as const;
export type FindingConfidence = (typeof FINDING_CONFIDENCES)[number];

export const EVIDENCE_HIGHLIGHT_SOURCE_TYPES = ['voc', 'survey_response', 'note'] as const;
export type EvidenceHighlightSourceType = (typeof EVIDENCE_HIGHLIGHT_SOURCE_TYPES)[number];

export const EVIDENCE_HIGHLIGHT_SENTIMENTS = ['negative', 'neutral', 'positive'] as const;
export type EvidenceHighlightSentiment = (typeof EVIDENCE_HIGHLIGHT_SENTIMENTS)[number];

export const EVIDENCE_HIGHLIGHT_IMPORTANCES = ['low', 'medium', 'high'] as const;
export type EvidenceHighlightImportance = (typeof EVIDENCE_HIGHLIGHT_IMPORTANCES)[number];
