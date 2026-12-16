import { ATTACHMENT_PREVIEW_DELIMITERS } from '@ap/contract-schemas';
import {
  ATTEMPT_OUTCOMES, DEVELOPMENT_EVENT_KINDS, DIAGNOSTIC_ITEM_ORIGINS, EVIDENCE_REF_ORIGIN_KINDS,
  EVIDENCE_REF_STATUSES, GATE_DECISIONS, GATE_TARGET_STAGES, OPEN_PROJECT_STAGES, PROJECT_KINDS,
  PROJECT_STAGES, REQUEST_CANCELLED_FROM_STATES, REQUEST_STATES, ROUND_STATUSES, RULE_RESULTS, VALIDATION_ISSUE_FIELDS, VALIDATION_ISSUE_STATES, VERDICTS,
  VF_ITEM_DECISION_CHOICES, VF_REVIEW_KINDS, VF_REVIEW_STATES,
} from '@ap/feature-shared/enums';
import type { OpinionEvidence, VfDecisionClass } from '@ap/feature-shared';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { EvidenceRef } from '../../modules/log-lifecycle/domain/result-payload.js';
import type { GateException } from '../../modules/log-lifecycle/domain/gate-input.js';
import type { VfFollowupCreateInput, VfFollowupKind, VfFollowupReceipt, VfFrozenDecision } from '../../modules/log-lifecycle/domain/vf-followup.js';
import type { VfDecisionReceipt } from '../../modules/log-lifecycle/domain/vf-item-decision.js';
import type { VfArtifactRef, VfReviewItem, VfStoredRecommendation } from '../../modules/log-lifecycle/domain/vf-review-snapshot.js';
import { checkValues } from './check-values.js';
import { actors, workspaces } from './core.js';
import { rowReferenceChecks } from './row-reference-checks.js';
import { vocAttachments } from './voc.js';

// Log lifecycle (#1444 node c, design docs/design/features/log-lifecycle/README.md §3, ADR-0117): the development
// project of one model, its append-only history and its validation rounds. `model_id` / `software_id` are plain uuids
// into `knowledge.*` (no cross-schema FK, module boundary): the write path checks them through the log-knowledge read
// port. Every lifecycle->lifecycle reference is a composite same-workspace FK (ON DELETE RESTRICT); actor columns are
// plain FKs to core.actors (core.actors has no (workspace_id, id) key), so the write path checks the owner's workspace.
export const logLifecycleSchema = pgSchema('log_lifecycle');

const REASON_MAX = 2000;
const NOTE_MAX = 2000;

export const developmentProjects = logLifecycleSchema.table(
  'development_project',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    modelId: uuid('model_id').notNull(),
    softwareId: uuid('software_id'),
    kind: text('kind', { enum: PROJECT_KINDS }).notNull(),
    stage: text('stage', { enum: PROJECT_STAGES }).notNull().default('registered'),
    ownerActorId: uuid('owner_actor_id')
      .notNull()
      .references(() => actors.id),
    /** Date only (wall-clock, no time zone). */
    targetDate: date('target_date', { mode: 'string' }),
    rowVersion: integer('row_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => actors.id),
  },
  (t) => ({
    workspaceIdUq: unique('development_project_workspace_id_id_uq').on(t.workspaceId, t.id),
    // One open project per model (design §3): completed and cancelled are the closed stages.
    openModelUq: uniqueIndex('development_project_open_model_uq')
      .on(t.workspaceId, t.modelId)
      .where(sql`${t.stage} not in ('completed','cancelled')`),
    modelIdx: index('development_project_model_idx').on(t.workspaceId, t.modelId),
    stageIdx: index('development_project_stage_idx').on(t.workspaceId, t.stage),
    kindCheck: check('development_project_kind_check', sql`${t.kind} in ${checkValues(PROJECT_KINDS)}`),
    stageCheck: check('development_project_stage_check', sql`${t.stage} in ${checkValues(PROJECT_STAGES)}`),
    versionCheck: check('development_project_row_version_check', sql`${t.rowVersion} >= 1`),
  }),
);

/** The reason survives object erasure with the attachment tombstone. */
export const projectMaterialDeletions = logLifecycleSchema.table('project_material_deletion', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  attachmentId: uuid('attachment_id').notNull().references(() => vocAttachments.id),
  actorId: uuid('actor_id').notNull().references(() => actors.id),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => ({
  project: foreignKey({
    name: 'project_material_deletion_project_fk',
    columns: [t.workspaceId, t.projectId],
    foreignColumns: [developmentProjects.workspaceId, developmentProjects.id],
  }).onDelete('restrict'),
  attachment: unique('project_material_deletion_attachment_uq').on(t.attachmentId),
  reason: check('project_material_deletion_reason_check', sql`char_length(${t.reason}) between 1 and 500`),
}));

/** Append-only history of a project: the runtime role holds INSERT and never UPDATE or DELETE (guarded by the migration). */
export const developmentEvents = logLifecycleSchema.table(
  'development_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    /** 1..n per project without gaps, allocated under the project row lock. */
    seq: integer('seq').notNull(),
    kind: text('kind', { enum: DEVELOPMENT_EVENT_KINDS }).notNull(),
    before: jsonb('before').notNull().default(sql`'{}'::jsonb`),
    after: jsonb('after').notNull().default(sql`'{}'::jsonb`),
    reason: text('reason'),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectFk: foreignKey({
      name: 'development_event_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [developmentProjects.workspaceId, developmentProjects.id],
    }).onDelete('restrict'),
    seqUq: unique('development_event_project_seq_uq').on(t.workspaceId, t.projectId, t.seq),
    seqCheck: check('development_event_seq_check', sql`${t.seq} >= 1`),
    kindCheck: check('development_event_kind_check', sql`${t.kind} in ${checkValues(DEVELOPMENT_EVENT_KINDS)}`),
    beforeCheck: check('development_event_before_check', sql`jsonb_typeof(${t.before}) = 'object'`),
    afterCheck: check('development_event_after_check', sql`jsonb_typeof(${t.after}) = 'object'`),
    reasonCheck: check(
      'development_event_reason_check',
      sql`coalesce(char_length(${t.reason}), 0) <= ${sql.raw(String(REASON_MAX))}`,
    ),
  }),
);

export const validationRounds = logLifecycleSchema.table(
  'validation_round',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    /** Immutable creation owner; null model means unresolved legacy ownership (admin-only). */
    ownerModelId: uuid('owner_model_id'),
    ownerSoftwareId: uuid('owner_software_id'),
    /** 1..n per project without gaps, allocated under the project row lock. */
    seq: integer('seq').notNull(),
    /** The project's stage when the round opened. */
    stage: text('stage', { enum: OPEN_PROJECT_STAGES }).notNull(),
    status: text('status', { enum: ROUND_STATUSES }).notNull().default('open'),
    /** `{ files: [{ fileRef, order, sha256 }], sourceOwner }`; immutable from insert (guard trigger). */
    sampleSet: jsonb('sample_set').notNull(),
    sampleManifestDigest: text('sample_manifest_digest').notNull(),
    /** `{ revisionId, changeSetDigest }` or null (no published revision); immutable from insert. */
    specPin: jsonb('spec_pin'),
    note: text('note'),
    rowVersion: integer('row_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => actors.id),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => actors.id),
  },
  (t) => ({
    ownershipUq: unique('validation_round_ownership_uq').on(t.workspaceId, t.projectId, t.id),
    workspaceIdUq: unique('validation_round_workspace_id_id_uq').on(t.workspaceId, t.id),
    projectFk: foreignKey({
      name: 'validation_round_project_fk',
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [developmentProjects.workspaceId, developmentProjects.id],
    }).onDelete('restrict'),
    seqUq: unique('validation_round_project_seq_uq').on(t.workspaceId, t.projectId, t.seq),
    // At most one open round per project.
    openProjectUq: uniqueIndex('validation_round_open_project_uq')
      .on(t.workspaceId, t.projectId)
      .where(sql`${t.status} = 'open'`),
    projectIdx: index('validation_round_project_idx').on(t.workspaceId, t.projectId, t.seq),
    seqCheck: check('validation_round_seq_check', sql`${t.seq} >= 1`),
    stageCheck: check('validation_round_stage_check', sql`${t.stage} in ${checkValues(OPEN_PROJECT_STAGES)}`),
    statusCheck: check('validation_round_status_check', sql`${t.status} in ${checkValues(ROUND_STATUSES)}`),
    sampleSetCheck: check('validation_round_sample_set_check', sql`jsonb_typeof(${t.sampleSet}) = 'object'`),
    digestCheck: check('validation_round_digest_check', sql`${t.sampleManifestDigest} ~ '^[0-9a-f]{64}$'`),
    specPinCheck: check(
      'validation_round_spec_pin_check',
      sql`${t.specPin} is null or jsonb_typeof(${t.specPin}) = 'object'`,
    ),
    noteCheck: check(
      'validation_round_note_check',
      sql`coalesce(char_length(${t.note}), 0) <= ${sql.raw(String(NOTE_MAX))}`,
    ),
    versionCheck: check('validation_round_row_version_check', sql`${t.rowVersion} >= 1`),
    closedCheck: check(
      'validation_round_closed_check',
      sql`(${t.status} = 'closed') = (${t.closedAt} is not null and ${t.closedBy} is not null)`,
    ),
  }),
);

export const roundLogFiles = logLifecycleSchema.table('round_log_file', {
  workspaceId: uuid('workspace_id').notNull(),
  roundId: uuid('round_id').notNull(),
  attachmentId: uuid('attachment_id').notNull().references(() => vocAttachments.id),
  order: integer('entry_order').notNull(),
  entryName: text('entry_name').notNull(),
  contentSha256: text('content_sha256').notNull(),
  lineCount: integer('line_count').notNull(),
  byteCount: integer('inflated_bytes').notNull(),
}, (t) => ({
  roundFk: foreignKey({
    name: 'round_log_file_round_fk',
    columns: [t.workspaceId, t.roundId],
    foreignColumns: [validationRounds.workspaceId, validationRounds.id],
  }).onDelete('restrict'),
  entry: primaryKey({ name: 'round_log_file_pkey', columns: [t.workspaceId, t.roundId, t.order] }),
  attachmentLookup: index('round_log_file_attachment_idx').on(t.attachmentId),
  bounds: check('round_log_file_bounds_check',
    sql`${t.order} between 1 and 1000 and char_length(${t.entryName}) between 1 and 987
      and ${t.contentSha256} ~ '^[0-9a-f]{64}$' and ${t.byteCount} between 0 and 134217728
      and ${t.lineCount} between 0 and ${t.byteCount}`),
}));

/** Archive deletion preserves every entry and its evidence identity. */
export const roundLogFileDeletions = logLifecycleSchema.table('round_log_file_deletion', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull(),
  roundId: uuid('round_id').notNull(),
  attachmentId: uuid('attachment_id').notNull().references(() => vocAttachments.id),
  actorId: uuid('actor_id').notNull().references(() => actors.id),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => ({
  round: foreignKey({
    name: 'round_log_file_deletion_round_fk',
    columns: [t.workspaceId, t.roundId],
    foreignColumns: [validationRounds.workspaceId, validationRounds.id],
  }).onDelete('restrict'),
  attachment: unique('round_log_file_deletion_attachment_uq').on(t.attachmentId),
  reason: check('round_log_file_deletion_reason_check', sql`char_length(${t.reason}) between 1 and 500`),
}));

// Validation request queue (#1445 node d, design §3, ADR-0117). A request belongs to one round (round_id required); the
// round's sample_set is immutable from insert (round_guard), so a request always reads the samples it was made for.
// The runtime role holds INSERT + a column-limited UPDATE on request and attempt, INSERT only on rule results and
// excerpts (no UPDATE, no DELETE anywhere).

export const executionRequests = logLifecycleSchema.table(
  'execution_request',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** The request subject (ADR-0117 amendment, #1479): exactly one of `roundId` and `suiteRunItemId` is set. */
    roundId: uuid('round_id'),
    /** A suite run item of log-datasets: a plain uuid, no cross-schema FK (module boundary); one request per item. */
    suiteRunItemId: uuid('suite_run_item_id'),
    /** The suite run the item belongs to (same lifetime as the item): the unit of the per-user run cap and of the excerpt retention clock. */
    suiteRunId: uuid('suite_run_id'),
    /** A suite subject's sample list, resolved and pinned when the request is registered (the claim response reads it from here; lifecycle never reads log-datasets). */
    subjectSampleSet: jsonb('subject_sample_set'),
    subjectSampleManifestDigest: text('subject_sample_manifest_digest'),
    /** 0..2, a higher number is claimed first. */
    priority: integer('priority').notNull(),
    immediate: boolean('immediate').notNull().default(false),
    state: text('state', { enum: REQUEST_STATES }).notNull().default('queued'),
    /** sha256 of the canonical {roundId, sampleManifestDigest, engineProfileRef}. */
    requestDigest: text('request_digest').notNull(),
    engineProfileRef: text('engine_profile_ref'),
    requestedByActorId: uuid('requested_by_actor_id')
      .notNull()
      .references(() => actors.id),
    idempotencyKey: text('idempotency_key').notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    notBefore: timestamp('not_before', { withTimezone: true }),
    claimedByActorId: uuid('claimed_by_actor_id').references(() => actors.id),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    cancelledFrom: text('cancelled_from', { enum: REQUEST_CANCELLED_FROM_STATES }),
    rowVersion: integer('row_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => ({
    ownershipUq: unique('execution_request_ownership_uq').on(t.workspaceId, t.roundId, t.id),
    workspaceIdUq: unique('execution_request_workspace_id_id_uq').on(t.workspaceId, t.id),
    roundFk: foreignKey({
      name: 'execution_request_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [validationRounds.workspaceId, validationRounds.id],
    }).onDelete('restrict'),
    idempotencyUq: unique('execution_request_idempotency_uq').on(t.workspaceId, t.requestedByActorId, t.idempotencyKey),
    claimIdx: index('execution_request_claim_idx').on(t.workspaceId, t.state, t.priority, t.createdAt),
    roundIdx: index('execution_request_round_idx').on(t.workspaceId, t.roundId),
    suiteItemUq: uniqueIndex('execution_request_suite_item_uq')
      .on(t.workspaceId, t.suiteRunItemId)
      .where(sql`${t.suiteRunItemId} is not null`),
    suiteRunIdx: index('execution_request_suite_run_idx')
      .on(t.workspaceId, t.suiteRunId, t.state)
      .where(sql`${t.suiteRunId} is not null`),
    // The subject is a Round XOR a suite run item; a suite subject carries its run and its pinned sample list, a Round one carries neither.
    subjectCheck: check(
      'execution_request_subject_check',
      sql`(${t.roundId} is not null) <> (${t.suiteRunItemId} is not null) and (${t.suiteRunItemId} is not null) = (${t.suiteRunId} is not null) and (${t.suiteRunItemId} is not null) = (${t.subjectSampleSet} is not null) and (${t.suiteRunItemId} is not null) = (${t.subjectSampleManifestDigest} is not null)`,
    ),
    subjectDigestCheck: check(
      'execution_request_subject_digest_check',
      sql`${t.subjectSampleManifestDigest} is null or ${t.subjectSampleManifestDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    stateCheck: check('execution_request_state_check', sql`${t.state} in ${checkValues(REQUEST_STATES)}`),
    cancelledFromCheck: check(
      'execution_request_cancelled_from_check',
      sql`${t.cancelledFrom} is null or (${t.state} = 'cancelled' and ${t.cancelledFrom} in ${checkValues(REQUEST_CANCELLED_FROM_STATES, ', ')})`,
    ),
    priorityCheck: check('execution_request_priority_check', sql`${t.priority} between 0 and 2`),
    attemptsCheck: check(
      'execution_request_attempts_check',
      sql`${t.maxAttempts} between 1 and 10 and ${t.attemptCount} between 0 and ${t.maxAttempts}`,
    ),
    digestCheck: check('execution_request_digest_check', sql`${t.requestDigest} ~ '^[0-9a-f]{64}$'`),
    profileCheck: check(
      'execution_request_profile_check',
      sql`coalesce(char_length(${t.engineProfileRef}), 0) <= 200 and coalesce(char_length(${t.cancelReason}), 0) <= ${sql.raw(String(REASON_MAX))}`,
    ),
    versionCheck: check('execution_request_row_version_check', sql`${t.rowVersion} >= 1`),
    // A claimed request carries its lease; every other state carries none.
    leaseCheck: check(
      'execution_request_lease_check',
      sql`(${t.state} = 'claimed') = (${t.claimedByActorId} is not null and ${t.leaseExpiresAt} is not null)`,
    ),
  }),
);

export const executionAttempts = logLifecycleSchema.table(
  'execution_attempt',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    requestId: uuid('request_id').notNull(),
    attemptNo: integer('attempt_no').notNull(),
    workerActorId: uuid('worker_actor_id')
      .notNull()
      .references(() => actors.id),
    /** The API token the claim came in with (core.api_tokens, plain uuid: no cross-schema FK). */
    tokenId: uuid('token_id'),
    workerKind: text('worker_kind'),
    workerName: text('worker_name'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    outcome: text('outcome', { enum: ATTEMPT_OUTCOMES }).notNull().default('running'),
    executorVersion: text('executor_version'),
    executorDigest: text('executor_digest'),
    ruleSetRevision: text('rule_set_revision'),
    inputManifestDigest: text('input_manifest_digest').notNull(),
    resultDigest: text('result_digest'),
    verdict: text('verdict', { enum: VERDICTS }),
    /** The worker's own summary, kept for reference; the verdict never reads it. */
    workerSummary: jsonb('worker_summary'),
  },
  (t) => ({
    ownershipUq: unique('execution_attempt_ownership_uq').on(t.workspaceId, t.requestId, t.id),
    workspaceIdUq: unique('execution_attempt_workspace_id_id_uq').on(t.workspaceId, t.id),
    requestFk: foreignKey({
      name: 'execution_attempt_request_fk',
      columns: [t.workspaceId, t.requestId],
      foreignColumns: [executionRequests.workspaceId, executionRequests.id],
    }).onDelete('restrict'),
    attemptNoUq: unique('execution_attempt_request_no_uq').on(t.requestId, t.attemptNo),
    outcomeCheck: check('execution_attempt_outcome_check', sql`${t.outcome} in ${checkValues(ATTEMPT_OUTCOMES)}`),
    verdictCheck: check('execution_attempt_verdict_check', sql`${t.verdict} is null or ${t.verdict} in ${checkValues(VERDICTS)}`),
    noCheck: check('execution_attempt_no_check', sql`${t.attemptNo} >= 1`),
    digestCheck: check(
      'execution_attempt_digest_check',
      sql`${t.inputManifestDigest} ~ '^[0-9a-f]{64}$' and (${t.resultDigest} is null or ${t.resultDigest} ~ '^[0-9a-f]{64}$')`,
    ),
    summaryCheck: check(
      'execution_attempt_summary_check',
      sql`${t.workerSummary} is null or jsonb_typeof(${t.workerSummary}) = 'object'`,
    ),
    // Verdict and result digest exist exactly when the attempt succeeded.
    resultCheck: check(
      'execution_attempt_result_check',
      sql`(${t.outcome} = 'succeeded') = (${t.verdict} is not null and ${t.resultDigest} is not null)`,
    ),
    requestIdx: index('execution_attempt_request_idx').on(t.workspaceId, t.requestId, t.attemptNo),
  }),
);

export const ruleResults = logLifecycleSchema.table(
  'rule_result',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    attemptId: uuid('attempt_id').notNull(),
    ruleId: text('rule_id').notNull(),
    result: text('result', { enum: RULE_RESULTS }).notNull(),
    required: boolean('required').notNull(),
    expected: text('expected'),
    observed: text('observed'),
    /** `[{ fileRef, line, fileSha256, hasExcerpt }]`, at most 20; the excerpt bodies live in rule_result_excerpt. */
    evidence: jsonb('evidence').$type<EvidenceRef[]>().notNull().default(sql`'[]'::jsonb`),
  },
  (t) => ({
    ownershipUq: unique('rule_result_ownership_uq').on(t.workspaceId, t.attemptId, t.id),
    workspaceIdUq: unique('rule_result_workspace_id_id_uq').on(t.workspaceId, t.id),
    attemptFk: foreignKey({
      name: 'rule_result_attempt_fk',
      columns: [t.workspaceId, t.attemptId],
      foreignColumns: [executionAttempts.workspaceId, executionAttempts.id],
    }).onDelete('restrict'),
    ruleUq: unique('rule_result_attempt_rule_uq').on(t.attemptId, t.ruleId),
    resultCheck: check('rule_result_result_check', sql`${t.result} in ${checkValues(RULE_RESULTS)}`),
    textCheck: check(
      'rule_result_text_check',
      sql`char_length(${t.ruleId}) between 1 and 200 and coalesce(char_length(${t.expected}), 0) <= 500 and coalesce(char_length(${t.observed}), 0) <= 500`,
    ),
    evidenceCheck: check(
      'rule_result_evidence_check',
      sql`jsonb_typeof(${t.evidence}) = 'array' and jsonb_array_length(${t.evidence}) <= 20`,
    ),
  }),
);

/**
 * Normalized evidence locations of a rule result (#1470, log-explorer D4): one row per distinct `(file_ref, line, file_sha256)` of the
 * result's `evidence` array, written in the same transaction as the result. Location only, never log text. Insert-only for the runtime role.
 */
export const ruleResultEvidence = logLifecycleSchema.table(
  'rule_result_evidence',
  {
    ruleResultId: uuid('rule_result_id').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    fileRef: text('file_ref').notNull(),
    line: bigint('line', { mode: 'number' }).notNull(),
    fileSha256: text('file_sha256').notNull(),
  },
  (t) => ({
    pk: primaryKey({ name: 'rule_result_evidence_pk', columns: [t.ruleResultId, t.fileRef, t.line, t.fileSha256] }),
    ruleResultFk: foreignKey({
      name: 'rule_result_evidence_rule_result_fk',
      columns: [t.workspaceId, t.ruleResultId],
      foreignColumns: [ruleResults.workspaceId, ruleResults.id],
    }).onDelete('restrict'),
    reverseIdx: index('rule_result_evidence_reverse_idx').on(t.workspaceId, t.fileRef, t.line, t.fileSha256),
    lineCheck: check('rule_result_evidence_line_check', sql`${t.line} >= 1`),
    shaCheck: check('rule_result_evidence_sha_check', sql`${t.fileSha256} ~ '^[0-9a-f]{64}$'`),
    refCheck: check('rule_result_evidence_ref_check', sql`char_length(${t.fileRef}) between 1 and 1024`),
  }),
);

/** The log excerpt bodies, apart from rule_result: never in a list response, audit row, notification or export. */
export const ruleResultExcerpts = logLifecycleSchema.table(
  'rule_result_excerpt',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    ruleResultId: uuid('rule_result_id').notNull(),
    evidenceIndex: integer('evidence_index').notNull(),
    excerpt: text('excerpt').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    /** Why the body was erased: `retention` (the purge job) or the administrator's reason. Set with `deleted_at`, never text of the log. */
    deletedReason: text('deleted_reason'),
  },
  (t) => ({
    ruleResultFk: foreignKey({
      name: 'rule_result_excerpt_rule_result_fk',
      columns: [t.workspaceId, t.ruleResultId],
      foreignColumns: [ruleResults.workspaceId, ruleResults.id],
    }).onDelete('restrict'),
    indexUq: unique('rule_result_excerpt_index_uq').on(t.ruleResultId, t.evidenceIndex),
    indexCheck: check('rule_result_excerpt_index_check', sql`${t.evidenceIndex} between 0 and 19`),
    // A live row holds 1..2000 characters; an erased row (deleted_at set) holds an empty body (ADR-0117 decision 7).
    lengthCheck: check(
      'rule_result_excerpt_length_check',
      sql`(${t.deletedAt} is null and char_length(${t.excerpt}) between 1 and 2000) or (${t.deletedAt} is not null and ${t.excerpt} = '')`,
    ),
    reasonCheck: check(
      'rule_result_excerpt_reason_check',
      sql`coalesce(char_length(${t.deletedReason}), 0) <= 2000 and (${t.deletedReason} is null or ${t.deletedAt} is not null)`,
    ),
  }),
);

/** Workspace queue settings (one row per workspace; a missing row resolves to the documented defaults). */
export const queueSettings = logLifecycleSchema.table(
  'queue_settings',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => workspaces.id),
    runWindow: jsonb('run_window').notNull(),
    leaseSeconds: integer('lease_seconds').notNull().default(300),
    immediateLimit: integer('immediate_limit').notNull().default(5),
    excerptRetentionDays: integer('excerpt_retention_days').notNull().default(90),
    /** The in-house opinion scale (#1778, ADR-0117 amendment 2): `{ grades: [{ key, label }], marks: [{ key, label }] }`, array order = display order. */
    opinionScale: jsonb('opinion_scale').notNull().default(sql`'{"grades":[],"marks":[]}'::jsonb`),
    engineProfiles: text('engine_profiles').array().notNull().default(sql`'{}'::text[]`),
    defaultEngineProfile: text('default_engine_profile'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => actors.id),
  },
  (t) => ({
    windowCheck: check('queue_settings_run_window_check', sql`jsonb_typeof(${t.runWindow}) = 'object'`),
    leaseCheck: check('queue_settings_lease_check', sql`${t.leaseSeconds} between 30 and 3600`),
    limitCheck: check('queue_settings_immediate_limit_check', sql`${t.immediateLimit} between 0 and 50`),
    retentionCheck: check('queue_settings_retention_check', sql`${t.excerptRetentionDays} between 1 and 3650`),
    engineProfilesCheck: check(
      'queue_settings_engine_profiles_check',
      sql`log_lifecycle.valid_engine_profiles(${t.engineProfiles}) and (${t.defaultEngineProfile} is null or ${t.defaultEngineProfile} collate "C" = any(${t.engineProfiles}))`,
    ),
    opinionScaleCheck: check(
      'queue_settings_opinion_scale_check',
      sql`jsonb_typeof(${t.opinionScale}) = 'object' and jsonb_typeof(${t.opinionScale} -> 'grades') = 'array' and jsonb_typeof(${t.opinionScale} -> 'marks') = 'array' and jsonb_array_length(${t.opinionScale} -> 'grades') <= 12 and jsonb_array_length(${t.opinionScale} -> 'marks') <= 12`,
    ),
  }),
);

/**
 * Opinions on the items of a succeeded attempt (#1778, ADR-0117 amendment 2): append-only, on their own axis. Not one-to-one with a
 * rule result (`rule_result_id` is set only when the same attempt has a rule result with `rule_id = item_key`). Nothing that computes
 * a verdict, a Gate decision or a regression comparison reads this table. Notes are untrusted text, capped per row and per attempt.
 */
export const attemptOpinions = logLifecycleSchema.table(
  'attempt_opinion',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    attemptId: uuid('attempt_id').notNull(),
    itemKey: text('item_key').notNull(),
    ruleResultId: uuid('rule_result_id'),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    /** The API token the write came in with (core.api_tokens, plain uuid: no cross-schema FK). */
    tokenId: uuid('token_id'),
    submissionId: text('submission_id').notNull(),
    grade: text('grade').notNull(),
    mark: text('mark'),
    note: text('note'),
    /** `[{ fileRef, line, fileSha256 }]`, at most 20; locations only. */
    evidence: jsonb('evidence').notNull().default(sql`'[]'::jsonb`),
    inputRevision: text('input_revision'),
    producer: text('producer'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    attemptFk: foreignKey({
      name: 'attempt_opinion_attempt_fk',
      columns: [t.workspaceId, t.attemptId],
      foreignColumns: [executionAttempts.workspaceId, executionAttempts.id],
    }).onDelete('restrict'),
    ruleResultFk: foreignKey({
      name: 'attempt_opinion_rule_result_fk',
      columns: [t.workspaceId, t.ruleResultId],
      foreignColumns: [ruleResults.workspaceId, ruleResults.id],
    }).onDelete('restrict'),
    submissionUq: unique('attempt_opinion_submission_uq').on(t.attemptId, t.actorId, t.submissionId, t.itemKey),
    itemIdx: index('attempt_opinion_item_idx').on(t.workspaceId, t.attemptId, t.itemKey, t.createdAt.desc(), t.id.desc()),
    ruleResultIdx: index('attempt_opinion_rule_result_idx').on(t.ruleResultId).where(sql`${t.ruleResultId} is not null`),
    gradeCheck: check('attempt_opinion_grade_check', sql`${t.grade} ~ '^[a-z0-9_-]{1,32}$' and (${t.mark} is null or ${t.mark} ~ '^[a-z0-9_-]{1,32}$')`),
    textCheck: check(
      'attempt_opinion_text_check',
      sql`char_length(${t.itemKey}) between 1 and 200 and char_length(${t.submissionId}) between 1 and 200 and coalesce(char_length(${t.note}), 0) <= 1000 and coalesce(char_length(${t.inputRevision}), 0) <= 200 and coalesce(char_length(${t.producer}), 0) <= 200`,
    ),
    evidenceCheck: check('attempt_opinion_evidence_check', sql`jsonb_typeof(${t.evidence}) = 'array' and jsonb_array_length(${t.evidence}) <= 20`),
  }),
);

/** Who may read the excerpt bodies of a source (`sample_set.sourceOwner`): the right `lifecycle.excerpt.read`, per source owner. */
export const excerptReaders = logLifecycleSchema.table(
  'excerpt_reader',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    sourceOwner: text('source_owner').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    grantedBy: uuid('granted_by')
      .notNull()
      .references(() => actors.id),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set when the access is withdrawn; a later grant clears it. The row is never deleted. */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => ({
    pk: unique('excerpt_reader_uq').on(t.workspaceId, t.sourceOwner, t.actorId),
    ownerCheck: check('excerpt_reader_owner_check', sql`char_length(${t.sourceOwner}) between 1 and 200`),
  }),
);

// Gate decision (#1446 node e, design §3): the human business approval of a stage, append-only (a DB trigger refuses
// UPDATE and DELETE for every role). `basis` freezes the evidence the decider saw; `self_approved` is stored, not derived
// later (requester of the latest 검증 실행 요청 of the Round = decider; the Round's opener when it has no request).
export const gateDecisions = logLifecycleSchema.table(
  'gate_decision',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    roundId: uuid('round_id').notNull(),
    /** The project's stage when the decision was taken. */
    fromStage: text('from_stage', { enum: OPEN_PROJECT_STAGES }).notNull(),
    targetStage: text('target_stage', { enum: GATE_TARGET_STAGES }).notNull(),
    decision: text('decision', { enum: GATE_DECISIONS }).notNull(),
    basis: jsonb('basis').notNull(),
    reason: text('reason').notNull(),
    /** `{ riskAcceptedBy, scope, until? }`, only when decision = 'exception'. */
    exception: jsonb('exception').$type<GateException>(),
    selfApproved: boolean('self_approved').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    roundFk: foreignKey({
      name: 'gate_decision_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [validationRounds.workspaceId, validationRounds.id],
    }).onDelete('restrict'),
    roundIdx: index('gate_decision_round_idx').on(t.workspaceId, t.roundId, t.at),
    decisionCheck: check('gate_decision_decision_check', sql`${t.decision} in ${checkValues(GATE_DECISIONS)}`),
    stageCheck: check(
      'gate_decision_stage_check',
      sql`${t.targetStage} in ${checkValues(GATE_TARGET_STAGES)} and ${t.fromStage} in ${checkValues(OPEN_PROJECT_STAGES)}`,
    ),
    basisCheck: check('gate_decision_basis_check', sql`jsonb_typeof(${t.basis}) = 'object'`),
    reasonCheck: check(
      'gate_decision_reason_check',
      sql`char_length(${t.reason}) between 1 and ${sql.raw(String(REASON_MAX))}`,
    ),
    exceptionCheck: check(
      'gate_decision_exception_check',
      sql`(${t.decision} = 'exception') = (${t.exception} is not null) and (${t.exception} is null or jsonb_typeof(${t.exception}) = 'object')`,
    ),
  }),
);

// Evidence locations handed to a round (#1474 X-h, lead decision 2026-11-08): a body-free pointer `(file_ref, line,
// file_sha256)` with the status the round judged on receipt. Append-only (trigger + no UPDATE/DELETE grant); `seq` is
// 1..n per round without gaps, allocated under the round row lock. The same triple is stored once per round.
export const roundEvidenceRefs = logLifecycleSchema.table(
  'round_evidence_ref',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    roundId: uuid('round_id').notNull(),
    seq: integer('seq').notNull(),
    fileRef: text('file_ref').notNull(),
    line: bigint('line', { mode: 'number' }).notNull(),
    fileSha256: text('file_sha256').notNull(),
    note: text('note'),
    status: text('status', { enum: EVIDENCE_REF_STATUSES }).notNull(),
    originKind: text('origin_kind', { enum: EVIDENCE_REF_ORIGIN_KINDS }).notNull(),
    originId: uuid('origin_id').notNull(),
    handedOffBy: uuid('handed_off_by')
      .notNull()
      .references(() => actors.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    roundFk: foreignKey({
      name: 'round_evidence_ref_round_fk',
      columns: [t.workspaceId, t.roundId],
      foreignColumns: [validationRounds.workspaceId, validationRounds.id],
    }).onDelete('restrict'),
    seqUq: unique('round_evidence_ref_round_seq_uq').on(t.workspaceId, t.roundId, t.seq),
    tripleUq: unique('round_evidence_ref_round_triple_uq').on(t.workspaceId, t.roundId, t.fileRef, t.line, t.fileSha256),
    seqCheck: check('round_evidence_ref_seq_check', sql`${t.seq} between 1 and 1000`),
    fileRefCheck: check('round_evidence_ref_file_ref_check', sql`char_length(${t.fileRef}) between 1 and 1024`),
    lineCheck: check('round_evidence_ref_line_check', sql`${t.line} >= 1`),
    shaCheck: check('round_evidence_ref_sha_check', sql`${t.fileSha256} ~ '^[0-9a-f]{64}$'`),
    noteCheck: check('round_evidence_ref_note_check', sql`coalesce(char_length(${t.note}), 0) <= 500`),
    statusCheck: check('round_evidence_ref_status_check', sql`${t.status} in ${checkValues(EVIDENCE_REF_STATUSES)}`),
    originCheck: check('round_evidence_ref_origin_check', sql`${t.originKind} in ${checkValues(EVIDENCE_REF_ORIGIN_KINDS)}`),
  }),
);

// Human observations and discussion (#1808 N1): immutable originals, append-only corrections. No status axis.
export const validationIssues = logLifecycleSchema.table('validation_issue', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    firstRoundId: uuid('first_round_id').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    expected: text('expected'),
    actual: text('actual'),
    repro: text('repro'),
    reporterActorId: uuid('reporter_actor_id').notNull().references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    workspaceIdUq: unique('validation_issue_workspace_id_id_uq').on(t.workspaceId, t.id),
    ownershipUq: unique('validation_issue_ownership_uq').on(t.workspaceId, t.projectId, t.id),
    validation_issue_project_fk: foreignKey({ name: 'validation_issue_project_fk', columns: [t.workspaceId, t.projectId], foreignColumns: [developmentProjects.workspaceId, developmentProjects.id] }).onDelete('restrict'),
    validation_issue_first_round_fk: foreignKey({ name: 'validation_issue_first_round_fk', columns: [t.workspaceId, t.projectId, t.firstRoundId], foreignColumns: [validationRounds.workspaceId, validationRounds.projectId, validationRounds.id] }).onDelete('restrict'),
    projectIdx: index('validation_issue_project_idx').on(t.workspaceId, t.projectId, t.createdAt, t.id),
    titleCheck: check('validation_issue_title_check', sql`char_length(${t.title}) between 1 and 200`),
    bodyCheck: check('validation_issue_body_check', sql`char_length(${t.body}) between 1 and 8000 and coalesce(char_length(${t.expected}), 0) <= 8000 and coalesce(char_length(${t.actual}), 0) <= 8000 and coalesce(char_length(${t.repro}), 0) <= 8000`),
  }));

/** Per-workspace allocator of `validation_issue_number.display_no` (`VI-<n>`), written by the AFTER INSERT trigger on `validation_issue`. */
export const validationIssueCounters = logLifecycleSchema.table('validation_issue_counter', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id),
  lastIssueNo: integer('last_issue_no').notNull(),
});

/** Append-only display numbers (`VI-<n>`) for human validation issues (#3763a); keeps `validation_issue` untouched on backfill (ADR-0177). */
export const validationIssueNumbers = logLifecycleSchema.table('validation_issue_number', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  issueId: uuid('issue_id').primaryKey(),
  displayNo: integer('display_no').notNull(),
}, (t) => ({
  workspaceDisplayNoUq: unique('validation_issue_number_workspace_display_no_uq').on(t.workspaceId, t.displayNo),
  validation_issue_number_issue_fk: foreignKey({ name: 'validation_issue_number_issue_fk', columns: [t.workspaceId, t.issueId], foreignColumns: [validationIssues.workspaceId, validationIssues.id] }).onDelete('restrict'),
  displayNoCheck: check('validation_issue_number_display_no_check', sql`${t.displayNo} > 0`),
}));

export const validationIssueOccurrences = logLifecycleSchema.table('validation_issue_occurrence', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    issueId: uuid('issue_id').notNull(),
    roundId: uuid('round_id').notNull(),
    // Internal ownership witnesses: nullable only when there is no attempt.
    requestId: uuid('request_id'),
    attemptId: uuid('attempt_id'),
    ruleResultId: uuid('rule_result_id'),
    linkerActorId: uuid('linker_actor_id').notNull().references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    workspaceIdUq: unique('validation_issue_occurrence_workspace_id_id_uq').on(t.workspaceId, t.id),
    // #1808 H3: lets a state transition cite an occurrence of the same issue through a composite FK.
    issueOwnershipUq: unique('validation_issue_occurrence_issue_ownership_uq').on(t.workspaceId, t.issueId, t.id),
    locationUq: unique('validation_issue_occurrence_location_uq').on(t.issueId, t.roundId, t.attemptId, t.ruleResultId).nullsNotDistinct(),
    validation_issue_occurrence_issue_fk: foreignKey({ name: 'validation_issue_occurrence_issue_fk', columns: [t.workspaceId, t.projectId, t.issueId], foreignColumns: [validationIssues.workspaceId, validationIssues.projectId, validationIssues.id] }).onDelete('restrict'),
    validation_issue_occurrence_round_fk: foreignKey({ name: 'validation_issue_occurrence_round_fk', columns: [t.workspaceId, t.projectId, t.roundId], foreignColumns: [validationRounds.workspaceId, validationRounds.projectId, validationRounds.id] }).onDelete('restrict'),
    validation_issue_occurrence_request_fk: foreignKey({ name: 'validation_issue_occurrence_request_fk', columns: [t.workspaceId, t.roundId, t.requestId], foreignColumns: [executionRequests.workspaceId, executionRequests.roundId, executionRequests.id] }).onDelete('restrict'),
    validation_issue_occurrence_attempt_fk: foreignKey({ name: 'validation_issue_occurrence_attempt_fk', columns: [t.workspaceId, t.requestId, t.attemptId], foreignColumns: [executionAttempts.workspaceId, executionAttempts.requestId, executionAttempts.id] }).onDelete('restrict'),
    validation_issue_occurrence_result_fk: foreignKey({ name: 'validation_issue_occurrence_result_fk', columns: [t.workspaceId, t.attemptId, t.ruleResultId], foreignColumns: [ruleResults.workspaceId, ruleResults.attemptId, ruleResults.id] }).onDelete('restrict'),
    ownershipCheck: check('validation_issue_occurrence_ownership_check', sql`(${t.attemptId} is null) = (${t.requestId} is null) and (${t.ruleResultId} is null or ${t.attemptId} is not null)`),
    issueIdx: index('validation_issue_occurrence_issue_idx').on(t.workspaceId, t.issueId, t.createdAt, t.id),
    roundIdx: index('validation_issue_occurrence_round_idx').on(t.workspaceId, t.roundId, t.issueId),
  }));

export const validationIssueEvidenceRefs = logLifecycleSchema.table('validation_issue_evidence_ref', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    occurrenceId: uuid('occurrence_id').notNull(),
    fileRef: text('file_ref').notNull(),
    line: bigint('line', { mode: 'number' }).notNull(),
    fileSha256: text('file_sha256').notNull(),
    linkerActorId: uuid('linker_actor_id').notNull().references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    tripleUq: unique('validation_issue_evidence_ref_triple_uq').on(t.occurrenceId, t.fileRef, t.line, t.fileSha256),
    validation_issue_evidence_ref_occurrence_fk: foreignKey({ name: 'validation_issue_evidence_ref_occurrence_fk', columns: [t.workspaceId, t.occurrenceId], foreignColumns: [validationIssueOccurrences.workspaceId, validationIssueOccurrences.id] }).onDelete('restrict'),
    refCheck: check('validation_issue_evidence_ref_ref_check', sql`char_length(${t.fileRef}) between 1 and 1024`),
    lineCheck: check('validation_issue_evidence_ref_line_check', sql`${t.line} between 1 and 9007199254740991`),
    hashCheck: check('validation_issue_evidence_ref_hash_check', sql`${t.fileSha256} ~ '^[0-9a-f]{64}$'`),
  }));

export const validationIssueComments = logLifecycleSchema.table('validation_issue_comment', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    issueId: uuid('issue_id').notNull(),
    authorActorId: uuid('author_actor_id').notNull().references(() => actors.id),
    body: text('body').notNull(),
    bodyRichContent: jsonb('body_rich_content'),
    correctsCommentId: uuid('corrects_comment_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    targetUq: unique('validation_issue_comment_target_uq').on(t.workspaceId, t.issueId, t.id),
    validation_issue_comment_target_fk: foreignKey({ name: 'validation_issue_comment_target_fk', columns: [t.workspaceId, t.issueId], foreignColumns: [validationIssues.workspaceId, validationIssues.id] }).onDelete('restrict'),
    validation_issue_comment_correction_fk: foreignKey({ name: 'validation_issue_comment_correction_fk', columns: [t.workspaceId, t.issueId, t.correctsCommentId], foreignColumns: [t.workspaceId, t.issueId, t.id] }).onDelete('restrict'),
    bodyCheck: check('validation_issue_comment_body_check', sql`char_length(${t.body}) between 1 and 4000`),
    selfCheck: check('validation_issue_comment_self_check', sql`${t.correctsCommentId} is null or ${t.correctsCommentId} <> ${t.id}`),
    pageIdx: index('validation_issue_comment_page_idx').on(t.workspaceId, t.issueId, t.createdAt, t.id),
  }));

export const roundComments = logLifecycleSchema.table('round_comment', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    roundId: uuid('round_id').notNull(),
    authorActorId: uuid('author_actor_id').notNull().references(() => actors.id),
    body: text('body').notNull(),
    correctsCommentId: uuid('corrects_comment_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    targetUq: unique('round_comment_target_uq').on(t.workspaceId, t.roundId, t.id),
    round_comment_target_fk: foreignKey({ name: 'round_comment_target_fk', columns: [t.workspaceId, t.roundId], foreignColumns: [validationRounds.workspaceId, validationRounds.id] }).onDelete('restrict'),
    round_comment_correction_fk: foreignKey({ name: 'round_comment_correction_fk', columns: [t.workspaceId, t.roundId, t.correctsCommentId], foreignColumns: [t.workspaceId, t.roundId, t.id] }).onDelete('restrict'),
    bodyCheck: check('round_comment_body_check', sql`char_length(${t.body}) between 1 and 4000`),
    selfCheck: check('round_comment_self_check', sql`${t.correctsCommentId} is null or ${t.correctsCommentId} <> ${t.id}`),
    pageIdx: index('round_comment_page_idx').on(t.workspaceId, t.roundId, t.createdAt, t.id),
  }));

export const validationIssueEvents = logLifecycleSchema.table('validation_issue_event', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    issueId: uuid('issue_id').notNull(),
    kind: text('kind').notNull(),
    field: text('field', { enum: VALIDATION_ISSUE_FIELDS }).notNull(),
    body: text('body').notNull(),
    correctsEventId: uuid('corrects_event_id'),
    actorId: uuid('actor_id').notNull().references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    targetUq: unique('validation_issue_event_target_uq').on(t.workspaceId, t.issueId, t.field, t.id),
    validation_issue_event_issue_fk: foreignKey({ name: 'validation_issue_event_issue_fk', columns: [t.workspaceId, t.issueId], foreignColumns: [validationIssues.workspaceId, validationIssues.id] }).onDelete('restrict'),
    validation_issue_event_correction_fk: foreignKey({ name: 'validation_issue_event_correction_fk', columns: [t.workspaceId, t.issueId, t.field, t.correctsEventId], foreignColumns: [t.workspaceId, t.issueId, t.field, t.id] }).onDelete('restrict'),
    kindCheck: check('validation_issue_event_kind_check', sql`${t.kind} = 'field_corrected'`),
    fieldCheck: check('validation_issue_event_field_check', sql`${t.field} in ${checkValues(VALIDATION_ISSUE_FIELDS)}`),
    bodyCheck: check('validation_issue_event_body_check', sql`char_length(${t.body}) <= 8000 and (${t.field} <> 'title' or char_length(${t.body}) between 1 and 200) and (${t.field} <> 'body' or char_length(${t.body}) >= 1)`),
    selfCheck: check('validation_issue_event_self_check', sql`${t.correctsEventId} is null or ${t.correctsEventId} <> ${t.id}`),
    pageIdx: index('validation_issue_event_page_idx').on(t.workspaceId, t.issueId, t.createdAt, t.id),
  }));

const ISSUE_ATTACHMENT_ACTIONS = ['attached', 'deleted'] as const;

// #3807 b (ADR-0182): the attach / delete record of a person-attached log evidence file of an issue. One `attached`
// and at most one `deleted` event per file; a delete carries a reason (node h), an attach never does. Append-only.
export const validationIssueAttachmentEvents = logLifecycleSchema.table('validation_issue_attachment_event', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    issueId: uuid('issue_id').notNull(),
    attachmentId: uuid('attachment_id').notNull().references(() => vocAttachments.id),
    action: text('action', { enum: ISSUE_ATTACHMENT_ACTIONS }).notNull(),
    reason: text('reason'),
    actorId: uuid('actor_id').notNull().references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    actionUq: unique('validation_issue_attachment_event_action_uq').on(t.attachmentId, t.action),
    validation_issue_attachment_event_issue_fk: foreignKey({ name: 'validation_issue_attachment_event_issue_fk', columns: [t.workspaceId, t.issueId], foreignColumns: [validationIssues.workspaceId, validationIssues.id] }).onDelete('restrict'),
    actionCheck: check('validation_issue_attachment_event_action_check', sql`${t.action} in ${checkValues(ISSUE_ATTACHMENT_ACTIONS)}`),
    reasonCheck: check('validation_issue_attachment_event_reason_check', sql`(${t.action} = 'deleted') = (${t.reason} is not null) and (${t.reason} is null or char_length(${t.reason}) between 1 and 500)`),
    pageIdx: index('validation_issue_attachment_event_page_idx').on(t.workspaceId, t.issueId, t.createdAt, t.id),
  }));

// #3807 d: a comment's citations of row ranges in its issue's data files, written with the comment in one transaction
// and append-only like it. `ordinal` keeps the order given (1-based). The service judges that each file is an active
// file of the comment's issue with the stored hash; the table keeps the shape (bounds, exactly one of sheet / delimiter).
export const validationIssueCommentReferences = logLifecycleSchema.table('validation_issue_comment_reference', {
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    issueId: uuid('issue_id').notNull(),
    commentId: uuid('comment_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    attachmentId: uuid('attachment_id').notNull().references(() => vocAttachments.id),
    sha256: text('sha256').notNull(),
    sheet: text('sheet'),
    rowFrom: integer('row_from').notNull(),
    rowTo: integer('row_to').notNull(),
    delimiter: text('delimiter', { enum: ATTACHMENT_PREVIEW_DELIMITERS }),
  }, (t) => ({
    pk: primaryKey({ name: 'validation_issue_comment_reference_pk', columns: [t.commentId, t.ordinal] }),
    validation_issue_comment_reference_comment_fk: foreignKey({ name: 'validation_issue_comment_reference_comment_fk', columns: [t.workspaceId, t.issueId, t.commentId], foreignColumns: [validationIssueComments.workspaceId, validationIssueComments.issueId, validationIssueComments.id] }).onDelete('restrict'),
    ...rowReferenceChecks('validation_issue_comment_reference', t),
    // The FK to voc_attachments is checked on every attachment row delete (the unlinked-upload purge); index its column.
    attachmentIdx: index('validation_issue_comment_reference_attachment_idx').on(t.attachmentId),
  }));

// #1808 H3: append-only state transitions of a human validation issue. No status column on `validation_issue`: the
// current state is the last transition's `to_state`, or `reported` when there is none. `(issue_id, seq)` is the
// concurrency judge. The legality table and the chain/`fix_verified` checks live in the guard trigger of migration 0130.
export const validationIssueTransitions = logLifecycleSchema.table('validation_issue_transition', {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    issueId: uuid('issue_id').notNull(),
    seq: integer('seq').notNull(),
    fromState: text('from_state', { enum: VALIDATION_ISSUE_STATES }).notNull(),
    toState: text('to_state', { enum: VALIDATION_ISSUE_STATES }).notNull(),
    duplicateOfIssueId: uuid('duplicate_of_issue_id'),
    reason: text('reason'),
    assigneeActorId: uuid('assignee_actor_id').references(() => actors.id),
    basisCommentId: uuid('basis_comment_id'),
    occurrenceId: uuid('occurrence_id'),
    actorId: uuid('actor_id').notNull().references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => ({
    seqUq: unique('validation_issue_transition_seq_uq').on(t.issueId, t.seq),
    validation_issue_transition_issue_fk: foreignKey({ name: 'validation_issue_transition_issue_fk', columns: [t.workspaceId, t.projectId, t.issueId], foreignColumns: [validationIssues.workspaceId, validationIssues.projectId, validationIssues.id] }).onDelete('restrict'),
    validation_issue_transition_duplicate_fk: foreignKey({ name: 'validation_issue_transition_duplicate_fk', columns: [t.workspaceId, t.projectId, t.duplicateOfIssueId], foreignColumns: [validationIssues.workspaceId, validationIssues.projectId, validationIssues.id] }).onDelete('restrict'),
    validation_issue_transition_basis_fk: foreignKey({ name: 'validation_issue_transition_basis_fk', columns: [t.workspaceId, t.issueId, t.basisCommentId], foreignColumns: [validationIssueComments.workspaceId, validationIssueComments.issueId, validationIssueComments.id] }).onDelete('restrict'),
    validation_issue_transition_occurrence_fk: foreignKey({ name: 'validation_issue_transition_occurrence_fk', columns: [t.workspaceId, t.issueId, t.occurrenceId], foreignColumns: [validationIssueOccurrences.workspaceId, validationIssueOccurrences.issueId, validationIssueOccurrences.id] }).onDelete('restrict'),
    stateCheck: check('validation_issue_transition_state_check', sql`${t.fromState} in ${checkValues(VALIDATION_ISSUE_STATES)} and ${t.toState} in ${checkValues(VALIDATION_ISSUE_STATES)} and ${t.fromState} <> ${t.toState}`),
    seqCheck: check('validation_issue_transition_seq_check', sql`${t.seq} >= 1 and (${t.seq} <> 1 or ${t.fromState} = 'reported')`),
    reasonCheck: check('validation_issue_transition_reason_check', sql`(${t.reason} is null or char_length(${t.reason}) between 1 and 4000) and (${t.reason} is not null or (${t.seq} = 1 and ${t.toState} <> 'dismissed'))`),
    assigneeCheck: check('validation_issue_transition_assignee_check', sql`${t.assigneeActorId} is not null or (${t.toState} = 'dismissed' and ${t.fromState} = 'reported')`),
    basisCheck: check('validation_issue_transition_basis_check', sql`${t.basisCommentId} is not null or not (${t.toState} in ('on_hold', 'waived') or (${t.toState} = 'by_design' and ${t.fromState} = 'vendor_inquiry'))`),
    occurrenceCheck: check('validation_issue_transition_occurrence_check', sql`(${t.occurrenceId} is not null) = (${t.toState} = 'fix_verified')`),
    duplicateCheck: check('validation_issue_transition_duplicate_check', sql`${t.duplicateOfIssueId} is null or (${t.toState} = 'dismissed' and ${t.duplicateOfIssueId} <> ${t.issueId})`),
  }));

/** Versioned Source-derived diagnostics; insert-only except body erasure through erase_excerpts. */
export const attemptDiagnostics = logLifecycleSchema.table('attempt_diagnostic', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  attemptId: uuid('attempt_id').notNull(),
  producer: text('producer').notNull(),
  producerVersion: text('producer_version').notNull(),
  schemaVersion: integer('schema_version').$type<1>().notNull(),
  digest: text('digest').notNull(),
  byteCount: integer('byte_count').notNull(),
  itemCount: integer('item_count').notNull(),
  actorId: uuid('actor_id').notNull().references(() => actors.id),
  tokenId: uuid('token_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  workspaceUq: unique('attempt_diagnostic_workspace_uq').on(t.workspaceId, t.attemptId, t.id),
  producerUq: unique('attempt_diagnostic_producer_uq').on(t.attemptId, t.producer),
  attemptFk: foreignKey({ name: 'attempt_diagnostic_attempt_fk', columns: [t.workspaceId, t.attemptId], foreignColumns: [executionAttempts.workspaceId, executionAttempts.id] }).onDelete('restrict'),
  shapeCheck: check('attempt_diagnostic_shape_check', sql`${t.schemaVersion} = 1 and ${t.producer} ~ '^[a-z0-9][a-z0-9._-]{0,63}$' and ${t.producerVersion} ~ '^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$' and ${t.digest} ~ '^[0-9a-f]{64}$' and ${t.byteCount} between 1 and 524288 and ${t.itemCount} between 1 and 500`),
}));

export const attemptDiagnosticItems = logLifecycleSchema.table('attempt_diagnostic_item', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  attemptId: uuid('attempt_id').notNull(),
  diagnosticId: uuid('diagnostic_id').notNull(),
  itemKey: text('item_key').notNull(),
  ordinal: integer('ordinal').notNull(),
  origin: text('origin', { enum: DIAGNOSTIC_ITEM_ORIGINS }).notNull(),
  ruleResultId: uuid('rule_result_id'),
  evidence: jsonb('evidence').$type<OpinionEvidence[]>().notNull(),
  title: text('title'),
  explanation: text('explanation'),
  tables: jsonb('tables').notNull(),
  erasedAt: timestamp('erased_at', { withTimezone: true }),
  erasedCause: text('erased_cause', { enum: ['retention', 'admin'] }),
}, (t) => ({
  keyUq: unique('attempt_diagnostic_item_key_uq').on(t.diagnosticId, t.itemKey),
  ordinalUq: unique('attempt_diagnostic_item_ordinal_uq').on(t.diagnosticId, t.ordinal),
  documentFk: foreignKey({ name: 'attempt_diagnostic_item_document_fk', columns: [t.workspaceId, t.attemptId, t.diagnosticId], foreignColumns: [attemptDiagnostics.workspaceId, attemptDiagnostics.attemptId, attemptDiagnostics.id] }).onDelete('restrict'),
  resultFk: foreignKey({ name: 'attempt_diagnostic_item_result_fk', columns: [t.workspaceId, t.attemptId, t.ruleResultId], foreignColumns: [ruleResults.workspaceId, ruleResults.attemptId, ruleResults.id] }).onDelete('restrict'),
  liveIdx: index('attempt_diagnostic_item_live_idx').on(t.workspaceId, t.attemptId).where(sql`${t.erasedAt} is null`),
  shapeCheck: check('attempt_diagnostic_item_shape_check', sql`${t.itemKey} ~ '^[A-Za-z0-9._:-]{1,200}$' and ${t.ordinal} between 0 and 499 and ${t.origin} in ${checkValues(DIAGNOSTIC_ITEM_ORIGINS)} and (${t.origin} <> 'rule' or ${t.ruleResultId} is not null) and jsonb_typeof(${t.evidence}) = 'array' and jsonb_array_length(${t.evidence}) <= 20 and jsonb_typeof(${t.tables}) = 'array' and jsonb_array_length(${t.tables}) <= 4 and coalesce(char_length(${t.explanation}),0) <= 4000 and ((${t.erasedAt} is null and ${t.erasedCause} is null and ${t.title} is not null and char_length(${t.title}) between 1 and 200) or (${t.erasedAt} is not null and ${t.erasedCause} is not null and ${t.erasedCause} in ('retention','admin') and ${t.title} is null and ${t.explanation} is null))`),
}));

export const vfFollowupOpenPredicate = sql`state in ('queued', 'claimed')`;

/** A follow-up keeps its current lease and single terminal receipt on the request row. */
export const vfFollowupRequests = logLifecycleSchema.table('vf_followup_request', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull(),
  requestId: uuid('request_id').notNull(),
  creationCommandId: uuid('creation_command_id').notNull(),
  requestedByActorId: uuid('requested_by_actor_id').notNull().references(() => actors.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  creationInput: jsonb('creation_input').$type<VfFollowupCreateInput>().notNull(),
  kind: text('kind').$type<VfFollowupKind>().notNull(),
  verdictRevision: text('verdict_revision').notNull(),
  decisionSetDigest: text('decision_set_digest'),
  frozenDecisions: jsonb('frozen_decisions').$type<VfFrozenDecision[]>(),
  // Migration 0149's trigger governs the initial state and legal transitions.
  state: text('state', { enum: ['queued', 'claimed', 'succeeded', 'failed', 'expired', 'cancelled'] }).notNull().default('queued'),
  attemptNo: integer('attempt_no').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  workerActorId: uuid('worker_actor_id').references(() => actors.id),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledByActorId: uuid('cancelled_by_actor_id').references(() => actors.id),
  cancelReason: text('cancel_reason'),
  resultDigest: text('result_digest'),
  resultResponse: jsonb('result_response').$type<VfFollowupReceipt>(),
  resultOutcome: text('result_outcome').$type<'succeeded' | 'failed' | 'unchanged'>(),
  unchanged: boolean('unchanged').notNull().default(false),
  late: boolean('late').notNull().default(false),
  exportDigest: text('export_digest'),
  reportRef: jsonb('report_ref').$type<VfArtifactRef>(),
  failureCode: text('failure_code'),
}, (t) => ({
  requestFk: foreignKey({
    name: 'vf_followup_request_original_fk',
    columns: [t.workspaceId, t.requestId], foreignColumns: [executionRequests.workspaceId, executionRequests.id],
  }).onDelete('restrict'),
  targetUq: unique('vf_followup_request_target_uq').on(t.workspaceId, t.requestId, t.id),
  commandUq: unique('vf_followup_request_command_uq').on(t.workspaceId, t.creationCommandId),
  openUq: uniqueIndex('vf_followup_request_open_uq').on(t.workspaceId, t.requestId).where(vfFollowupOpenPredicate),
  historyIdx: index('vf_followup_request_history_idx').on(t.workspaceId, t.requestId, t.createdAt.desc(), t.id.desc()),
  latestApplyIdx: index('vf_followup_request_latest_apply_idx').on(t.workspaceId, t.requestId, t.createdAt.desc(), t.id.desc())
    .where(sql`kind = 'apply' and state = 'succeeded'`),
  pinCheck: check('vf_followup_request_pin_check', sql`
    (${t.kind} = 'apply' and ${t.decisionSetDigest} is not null and ${t.decisionSetDigest} ~ '^[0-9a-f]{64}$'
      and ${t.frozenDecisions} is not null and jsonb_typeof(${t.frozenDecisions}) = 'array' and ${t.frozenDecisions} <> '[]'::jsonb)
    or (${t.kind} = 'remerge' and ${t.decisionSetDigest} is null and ${t.frozenDecisions} is null)`),
  leaseCheck: check('vf_followup_request_lease_check', sql`
    ${t.maxAttempts} = 3 and ${t.attemptNo} between 0 and ${t.maxAttempts}
    and (${t.attemptNo} = 0) = (${t.workerActorId} is null)
    and (${t.state} = 'claimed') = (${t.leaseExpiresAt} is not null)
    and (${t.state} in ('queued', 'cancelled') or ${t.attemptNo} > 0)`),
  cancelCheck: check('vf_followup_request_cancel_check', sql`
    (${t.state} = 'cancelled') = (${t.cancelledAt} is not null)
    and (${t.state} = 'cancelled') = (${t.cancelledByActorId} is not null)
    and (${t.state} = 'cancelled') = (${t.cancelReason} is not null)`),
  resultCheck: check('vf_followup_request_result_check', sql`
    (${t.state} in ('succeeded', 'failed')) = (${t.resultDigest} is not null)
    and (${t.state} in ('succeeded', 'failed')) = (${t.resultResponse} is not null)
    and (${t.state} in ('succeeded', 'failed')) = (${t.resultOutcome} is not null)
    and (${t.resultOutcome} is null or ${t.resultOutcome} = ${t.state}
      or (${t.resultOutcome} = 'unchanged' and ${t.kind} = 'remerge' and ${t.state} = 'succeeded'))
    and ${t.unchanged} = (${t.resultOutcome} is not distinct from 'unchanged')
    and (not ${t.late} or ${t.resultDigest} is not null)
    and (${t.state} = 'failed') = (${t.failureCode} is not null)
    and (${t.state} = 'succeeded' and ${t.kind} = 'apply') = (${t.exportDigest} is not null)
    and (${t.state} = 'succeeded' and ${t.kind} = 'apply') = (${t.reportRef} is not null)
    and (${t.resultDigest} is null or ${t.resultDigest} ~ '^[0-9a-f]{64}$')
    and (${t.exportDigest} is null or ${t.exportDigest} ~ '^[0-9a-f]{64}$')`),
}));

/** One immutable publication in the original request's linear VF review history. */
export const vfReviewSnapshots = logLifecycleSchema.table('vf_review_snapshot', {
  workspaceId: uuid('workspace_id').notNull(),
  requestId: uuid('request_id').notNull(),
  verdictRevision: text('verdict_revision').notNull(),
  attemptId: uuid('attempt_id').notNull(),
  predecessorVerdictRevision: text('predecessor_verdict_revision'),
  followupId: uuid('followup_id'),
  snapshotDigest: text('snapshot_digest').notNull(),
  payloadDigest: text('payload_digest').notNull(),
  itemCount: integer('item_count').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  pk: primaryKey({ name: 'vf_review_snapshot_pk', columns: [t.workspaceId, t.requestId, t.verdictRevision] }),
  attemptFk: foreignKey({
    name: 'vf_review_snapshot_attempt_fk',
    columns: [t.workspaceId, t.requestId, t.attemptId],
    foreignColumns: [executionAttempts.workspaceId, executionAttempts.requestId, executionAttempts.id],
  }).onDelete('restrict'),
  predecessorFk: foreignKey({
    name: 'vf_review_snapshot_predecessor_fk',
    columns: [t.workspaceId, t.requestId, t.predecessorVerdictRevision],
    foreignColumns: [t.workspaceId, t.requestId, t.verdictRevision],
  }).onDelete('restrict'),
  followupFk: foreignKey({
    name: 'vf_review_snapshot_followup_fk',
    columns: [t.workspaceId, t.requestId, t.followupId],
    foreignColumns: [vfFollowupRequests.workspaceId, vfFollowupRequests.requestId, vfFollowupRequests.id],
  }).onDelete('restrict'),
  rootUq: uniqueIndex('vf_review_snapshot_root_uq').on(t.workspaceId, t.requestId).where(sql`${t.predecessorVerdictRevision} is null`),
  successorUq: unique('vf_review_snapshot_successor_uq').on(t.workspaceId, t.requestId, t.predecessorVerdictRevision),
  predecessorCheck: check('vf_review_snapshot_predecessor_check', sql`
    (${t.predecessorVerdictRevision} is null) = (${t.followupId} is null)
    and ${t.predecessorVerdictRevision} is distinct from ${t.verdictRevision}`),
  digestsCheck: check('vf_review_snapshot_digests_check', sql`${t.snapshotDigest} ~ '^[0-9a-f]{64}$' and ${t.payloadDigest} ~ '^[0-9a-f]{64}$'`),
  itemCountCheck: check('vf_review_snapshot_count_check', sql`${t.itemCount} between 0 and 500`),
}));

export const vfReviewItems = logLifecycleSchema.table('vf_review_item', {
  workspaceId: uuid('workspace_id').notNull(),
  requestId: uuid('request_id').notNull(),
  verdictRevision: text('verdict_revision').notNull(),
  itemId: text('item_id').notNull(),
  title: text('title'),
  ordinal: integer('ordinal').notNull(),
  itemKind: text('item_kind').$type<VfReviewItem['itemKind']>().notNull(),
  reviewKind: text('review_kind', { enum: VF_REVIEW_KINDS }).notNull(),
  recommendation: jsonb('recommendation').$type<VfStoredRecommendation>(),
  stableKey: text('stable_key'),
  logRefs: jsonb('log_refs').$type<NonNullable<VfReviewItem['logRefs']>>(),
  reviewState: text('review_state', { enum: VF_REVIEW_STATES }).notNull(),
  holdReasonCode: text('hold_reason_code'),
  candidateReasonCode: text('candidate_reason_code'),
  checkIds: text('check_ids').array().notNull(),
  memberCount: bigint('member_count', { mode: 'number' }).notNull(),
  claimDigest: text('claim_digest').notNull(),
  membershipDigest: text('membership_digest').notNull(),
  evidenceDigest: text('evidence_digest').notNull(),
  ruleDigest: text('rule_digest').notNull(),
  contentRef: jsonb('content_ref').$type<VfArtifactRef>().notNull(),
  membersRef: jsonb('members_ref').$type<VfArtifactRef>().notNull(),
  evidenceRefs: jsonb('evidence_refs').$type<VfArtifactRef[]>().notNull(),
  ruleResultIds: uuid('rule_result_ids').array(),
  waitingSince: timestamp('waiting_since', { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ name: 'vf_review_item_pk', columns: [t.workspaceId, t.requestId, t.verdictRevision, t.itemId] }),
  snapshotFk: foreignKey({
    name: 'vf_review_item_snapshot_fk',
    columns: [t.workspaceId, t.requestId, t.verdictRevision],
    foreignColumns: [vfReviewSnapshots.workspaceId, vfReviewSnapshots.requestId, vfReviewSnapshots.verdictRevision],
  }).onDelete('restrict'),
  ordinalUq: unique('vf_review_item_ordinal_uq').on(t.workspaceId, t.requestId, t.verdictRevision, t.ordinal),
  stableKeyUq: uniqueIndex('vf_review_item_stable_key_uq').on(
    t.workspaceId, t.requestId, t.verdictRevision, t.stableKey,
  ).where(sql`${t.stableKey} is not null`),
  // SQL-only covering index `vf_review_item_waiting_idx` (with INCLUDE columns, unsupported by drizzle-orm 0.38) lives in 0150.
  boundsCheck: check('vf_review_item_bounds_check', sql`
    ${t.ordinal} between 0 and 499
    and cardinality(${t.checkIds}) between 1 and 100
    and jsonb_array_length(${t.evidenceRefs}) between 1 and 20
    and coalesce(cardinality(${t.ruleResultIds}), 0) <= 20`),
  kindsCheck: check('vf_review_item_kinds_check', sql`
    ((${t.itemKind} = 'single' and ${t.memberCount} = 1)
      or (${t.itemKind} = 'group' and ${t.memberCount} between 2 and 9007199254740991))
    and ${t.reviewKind} in ${checkValues(VF_REVIEW_KINDS, ', ')}
    and ${t.reviewState} in ${checkValues(VF_REVIEW_STATES, ', ')}
    and (${t.reviewState} = 'hold') = (${t.holdReasonCode} is not null)`),
  digestsCheck: check('vf_review_item_digests_check', sql`
    ${t.claimDigest} ~ '^[0-9a-f]{64}$' and ${t.membershipDigest} ~ '^[0-9a-f]{64}$'
    and ${t.evidenceDigest} ~ '^[0-9a-f]{64}$' and ${t.ruleDigest} ~ '^[0-9a-f]{64}$'`),
}));

export const vfItemDecisions = logLifecycleSchema.table('vf_item_decision', {
  workspaceId: uuid('workspace_id').notNull(),
  decisionId: uuid('decision_id').notNull(),
  requestId: uuid('request_id').notNull(),
  itemId: text('item_id').notNull(),
  verdictRevision: text('verdict_revision').notNull(),
  snapshotDigest: text('snapshot_digest').notNull(),
  claimDigest: text('claim_digest').notNull(),
  membershipDigest: text('membership_digest').notNull(),
  evidenceDigest: text('evidence_digest').notNull(),
  ruleDigest: text('rule_digest').notNull(),
  actorId: uuid('actor_id').notNull().references(() => actors.id),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
  choice: text('choice', { enum: VF_ITEM_DECISION_CHOICES }).notNull(),
  classification: text('classification').$type<VfDecisionClass>(),
  reason: text('reason').notNull(),
  previousDecisionId: uuid('previous_decision_id'),
  decisionVersion: bigint('decision_version', { mode: 'number' }).notNull(),
  decisionDigest: text('decision_digest').notNull(),
  receipt: jsonb('receipt').$type<VfDecisionReceipt>().notNull(),
}, (t) => ({
  pk: primaryKey({ name: 'vf_item_decision_pk', columns: [t.workspaceId, t.decisionId] }),
  versionUnique: unique('vf_item_decision_version_uq').on(t.workspaceId, t.requestId, t.itemId, t.decisionVersion),
  pointerTarget: unique('vf_item_decision_pointer_uq').on(t.workspaceId, t.requestId, t.itemId, t.decisionVersion, t.decisionId),
  itemFk: foreignKey({
    name: 'vf_item_decision_item_fk',
    columns: [t.workspaceId, t.requestId, t.verdictRevision, t.itemId],
    foreignColumns: [vfReviewItems.workspaceId, vfReviewItems.requestId, vfReviewItems.verdictRevision, vfReviewItems.itemId],
  }).onDelete('restrict'),
  previousFk: foreignKey({
    name: 'vf_item_decision_previous_fk',
    columns: [t.workspaceId, t.previousDecisionId],
    foreignColumns: [t.workspaceId, t.decisionId],
  }),
  bodyCheck: check('vf_item_decision_body_check', sql`
    ${t.choice} in ${checkValues(VF_ITEM_DECISION_CHOICES, ', ')} and char_length(${t.reason}) between 1 and 1000
    and ${t.decisionVersion} between 1 and 9007199254740991
    and (${t.previousDecisionId} is null) = (${t.decisionVersion} = 1)`),
  classCheck: check('vf_item_decision_class_check', sql`
    ${t.classification} is null or case ${t.classification}
      when 'defect' then ${t.choice} = 'confirm'
      when 'practice' then ${t.choice} = 'reject'
      when 'false_positive' then ${t.choice} = 'reject'
      when 'close_unverified' then ${t.choice} = 'close_unverified'
      else false end`),
  digestCheck: check('vf_item_decision_digests_check', sql`
    ${t.snapshotDigest} ~ '^[0-9a-f]{64}$' and ${t.claimDigest} ~ '^[0-9a-f]{64}$'
    and ${t.membershipDigest} ~ '^[0-9a-f]{64}$' and ${t.evidenceDigest} ~ '^[0-9a-f]{64}$'
    and ${t.ruleDigest} ~ '^[0-9a-f]{64}$' and ${t.decisionDigest} ~ '^[0-9a-f]{64}$'`),
}));

export const vfItemDecisionCurrent = logLifecycleSchema.table('vf_item_decision_current', {
  workspaceId: uuid('workspace_id').notNull(),
  requestId: uuid('request_id').notNull(),
  itemId: text('item_id').notNull(),
  decisionId: uuid('decision_id').notNull(),
  decisionVersion: bigint('decision_version', { mode: 'number' }).notNull(),
}, (t) => ({
  pk: primaryKey({ name: 'vf_item_decision_current_pk', columns: [t.workspaceId, t.requestId, t.itemId] }),
  decisionFk: foreignKey({
    name: 'vf_item_decision_current_decision_fk',
    columns: [t.workspaceId, t.requestId, t.itemId, t.decisionVersion, t.decisionId],
    foreignColumns: [
      vfItemDecisions.workspaceId, vfItemDecisions.requestId, vfItemDecisions.itemId,
      vfItemDecisions.decisionVersion, vfItemDecisions.decisionId,
    ],
  }).onDelete('restrict'),
}));

// #3809 d: the 사람 등록 항목 (validation issue) that carries the discussion of one VF item. One link per item of a request,
// stable across verdict revisions because `item_id` is stable within a request; insert-only (no unlink, no relink).
// `item_id` takes the worker identifier grammar of `vfItemIdField` (vf_review_item has no SQL check of its own).
export const vfItemIssueLinks = logLifecycleSchema.table('vf_item_issue_link', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  requestId: uuid('request_id').notNull(),
  itemId: text('item_id').notNull(),
  issueId: uuid('issue_id').notNull(),
  linkerActorId: uuid('linker_actor_id').notNull().references(() => actors.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ name: 'vf_item_issue_link_pk', columns: [t.workspaceId, t.requestId, t.itemId] }),
  requestFk: foreignKey({
    name: 'vf_item_issue_link_request_fk',
    columns: [t.workspaceId, t.requestId],
    foreignColumns: [executionRequests.workspaceId, executionRequests.id],
  }).onDelete('restrict'),
  issueFk: foreignKey({
    name: 'vf_item_issue_link_issue_fk',
    columns: [t.workspaceId, t.issueId],
    foreignColumns: [validationIssues.workspaceId, validationIssues.id],
  }).onDelete('restrict'),
  itemIdCheck: check('vf_item_issue_link_item_id_check', sql`char_length(${t.itemId}) between 1 and 200 and ${t.itemId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'`),
}));
