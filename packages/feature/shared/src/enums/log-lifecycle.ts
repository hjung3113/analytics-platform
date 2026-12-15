export const PROJECT_KINDS = ['new', 'redevelopment'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const OPEN_PROJECT_STAGES = ['registered', 'kickoff', 'alpha', 'beta'] as const;
export type OpenProjectStage = (typeof OPEN_PROJECT_STAGES)[number];

export const PROJECT_STAGES = [...OPEN_PROJECT_STAGES, 'completed', 'cancelled'] as const;
export type ProjectStage = (typeof PROJECT_STAGES)[number];

export const DEVELOPMENT_EVENT_KINDS = [
  'created',
  'stage_changed',
  'owner_changed',
  'target_changed',
  'cancelled',
  'reopened',
  'gate_decided',
  'round_logs_opened',
  'round_log_file_deleted',
  'result_sent',
] as const;
export type DevelopmentEventKind = (typeof DEVELOPMENT_EVENT_KINDS)[number];

export const ROUND_STATUSES = ['open', 'closed'] as const;
export type RoundStatus = (typeof ROUND_STATUSES)[number];

export const REQUEST_STATES = ['queued', 'claimed', 'succeeded', 'failed', 'cancelled', 'expired'] as const;

export const ATTEMPT_OUTCOMES = ['running', 'succeeded', 'failed', 'lease_expired'] as const;

export const VERDICTS = ['pass', 'fail', 'incomplete'] as const;

export const RULE_RESULTS = ['PASS', 'FAIL', 'WARN', 'NOT_CHECKED', 'SKIPPED', 'NOT_APPLICABLE', 'ERROR'] as const;

export const REQUEST_CANCELLED_FROM_STATES = ['queued', 'claimed'] as const;

export const DIAGNOSTIC_ITEM_ORIGINS = ['rule', 'analysis'] as const;
