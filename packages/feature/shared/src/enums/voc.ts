export const VOC_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type VocSeverity = (typeof VOC_SEVERITIES)[number];

export const VOC_CLUSTER_CONFIDENCES = ['low', 'medium', 'high'] as const;

export const VOC_TRIAGE_STATES = [
  'untriaged',
  'triaged',
  'needs_more_information',
  'dismissed_not_actionable',
] as const;
export type VocTriageState = (typeof VOC_TRIAGE_STATES)[number];

export const REPORTER_FACING_STATUSES = [
  'received',
  'reviewing',
  'assigned',
  'progress',
  'prep',
  'resolved',
  'reopened',
  'closed',
] as const;
export type ReporterFacingStatus = (typeof REPORTER_FACING_STATUSES)[number];

export const SOURCE_CONTEXTS = [
  'direct_use',
  'proxy_report',
  'operational_discovery',
  'stakeholder_request',
] as const;
export type VocSourceContext = (typeof SOURCE_CONTEXTS)[number];

export const VOC_CLUSTER_STATUSES = ['draft', 'confirmed'] as const;
export const VOC_CONVERSATION_KINDS = ['public_update', 'reporter_reply', 'internal_comment'] as const;
export const ATTACHMENT_PARENT_KINDS = [
  'voc',
  'validation_round',
  'validation_round_log',
  'validation_issue',
  'knowledge_item',
  'development_project',
] as const;
export const ATTACHMENT_INTAKE_PROFILES = ['default', 'data-file', 'log-archive'] as const;

export const VOC_RECOMMENDATION_STATES = ['dismissed', 'confirmed'] as const;
export type VocRecommendationState = (typeof VOC_RECOMMENDATION_STATES)[number];

export const VOC_CLUSTER_SUGGESTION_STATES = ['pending', 'discarded', 'confirmed'] as const;
export type VocClusterSuggestionState = (typeof VOC_CLUSTER_SUGGESTION_STATES)[number];

export const VOC_SIMILARITY_PREVIEW_OUTCOMES = [
  'reserved',
  'succeeded',
  'failed',
  'timed_out',
  'outcome_unknown',
] as const;
export type VocSimilarityPreviewOutcome = (typeof VOC_SIMILARITY_PREVIEW_OUTCOMES)[number];

export const VOC_SIMILARITY_PREVIEW_PERIODS = ['minute', 'day'] as const;
export type VocSimilarityPreviewPeriod = (typeof VOC_SIMILARITY_PREVIEW_PERIODS)[number];
