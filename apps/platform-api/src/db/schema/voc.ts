// Drizzle schema for the `voc` namespace — Slice 3 #12 (Task 3).
// 1:1 mirror of migration 0010_slice3_voc_foundation.sql (vocs portion).
//
// Spec sources:
//   apps/platform-api/docs/04-database-and-migrations.md §voc tables
//   packages/feature/screens/docs/specs/voc.md §VOC data model
//   FO ADR-0011 (rich content as jsonb), FO ADR-0015 (timestamps/uuid conventions),
//   FO ADR-0017 (audit detail), FO ADR-0019 (role grants pattern)
//
// cluster_id is reserved per spec — no FK defined here (cluster service out of
// scope for Slice 3).
//
// Tasks 4–7 will append additional table exports to this file.

import type { LogArchiveEntry } from '@ap/contract-schemas/log-archive-inspector';
import type { VocScreenContext } from '@ap/feature-shared';
import {
  ATTACHMENT_INTAKE_PROFILES,
  ATTACHMENT_PARENT_KINDS,
  REPORTER_FACING_STATUSES,
  SOURCE_CONTEXTS,
  VOC_CLUSTER_SUGGESTION_STATES,
  VOC_CONVERSATION_KINDS,
  VOC_RECOMMENDATION_STATES,
  VOC_SEVERITIES,
  VOC_SIMILARITY_PREVIEW_OUTCOMES,
  VOC_SIMILARITY_PREVIEW_PERIODS,
  VOC_TRIAGE_STATES,
} from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { checkValue, checkValues } from './check-values.js';
import { actors, analyticsAreas, entityLinks, managedSystems, teams, workspaces } from './core.js';
import { tasks } from './task.js';
import { vocClusters } from './voc-cluster.js';

export const vocSchema = pgSchema('voc');

// pgvector is not a built-in Drizzle Postgres column type. Keep its database
// representation narrow here; provider adapters own vector construction later.
const vector = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'vector';
  },
});

// ─────────────────────────────────────────────────────────────────────────
// voc.vocs — canonical VOC record.
// display_id assigned at INSERT via next_voc_display_id(workspace_id).
// severity / analytics_area_id / owner columns nullable until triage.
// ─────────────────────────────────────────────────────────────────────────
export const vocs = vocSchema.table(
  'vocs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    displayId: text('display_id').notNull(),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    analyticsAreaId: uuid('analytics_area_id').references(() => analyticsAreas.id),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => actors.id),
    title: text('title').notNull(),
    descriptionRichContent: jsonb('description_rich_content').notNull(),
    severity: text('severity', { enum: VOC_SEVERITIES }),
    reporterFacingStatus: text('reporter_facing_status', { enum: REPORTER_FACING_STATUSES }).notNull().default('received'),
    triageState: text('triage_state', { enum: VOC_TRIAGE_STATES }).notNull().default('untriaged'),
    triageStateReviewPostponedAt: timestamp('triage_state_review_postponed_at', {
      withTimezone: true,
    }),
    ownerUserId: uuid('owner_user_id').references(() => actors.id),
    ownerTeamId: uuid('owner_team_id').references(() => teams.id),
    sourceContext: text('source_context', { enum: SOURCE_CONTEXTS }).notNull(),
    // Client error correlation id the reporter attached (#606); a lookup key only.
    traceId: text('trace_id'),
    // Screen context captured when filing (#4694); write-once at create, NULL on legacy/absent rows.
    screenContext: jsonb('screen_context').$type<VocScreenContext | null>(),
    // cluster_id reserved per spec; no FK (cluster service out of scope).
    clusterId: uuid('cluster_id'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedByActorId: uuid('archived_by_actor_id').references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    recoveryUnassignedIdx: index('vocs_recovery_unassigned_idx')
      .on(t.workspaceId, t.primaryManagedSystemId, t.id)
      .where(
        sql`${t.archivedAt} IS NULL AND ${t.ownerUserId} IS NULL AND ${t.ownerTeamId} IS NULL`,
      ),
    recoveryHighIdx: index('vocs_recovery_high_idx')
      .on(t.workspaceId, t.primaryManagedSystemId, t.id)
      .where(sql`${t.archivedAt} IS NULL AND ${t.severity} IN ('high', 'critical')`),
    workspaceDisplayUq: uniqueIndex('vocs_workspace_display_id_uq').on(t.workspaceId, t.displayId),
    inboxIdx: index('vocs_inbox_idx').on(
      t.workspaceId,
      t.primaryManagedSystemId,
      t.createdAt.desc(),
    ),
    myVocsIdx: index('vocs_my_vocs_idx').on(t.workspaceId, t.reporterId, t.createdAt.desc()),
    triageQueueIdx: index('vocs_triage_queue_idx')
      .on(t.workspaceId, t.triageState)
      .where(sql`${t.triageState} = 'untriaged'`),
    traceIdIdx: index('vocs_trace_id_idx').on(t.workspaceId, t.traceId),
    activeIdx: index('vocs_active_idx').on(t.workspaceId).where(sql`${t.archivedAt} IS NULL`),
    severityEnum: check(
      'vocs_severity_enum',
      sql`${t.severity} IS NULL OR ${t.severity} IN ${checkValues(VOC_SEVERITIES)}`,
    ),
    reporterFacingStatusEnum: check(
      'vocs_reporter_facing_status_enum',
      sql`${t.reporterFacingStatus} IN ${checkValues(REPORTER_FACING_STATUSES)}`,
    ),
    triageStateEnum: check(
      'vocs_triage_state_enum',
      sql`${t.triageState} IN ${checkValues(VOC_TRIAGE_STATES)}`,
    ),
    sourceContextEnum: check(
      'vocs_source_context_enum',
      sql`${t.sourceContext} IN ${checkValues(SOURCE_CONTEXTS)}`,
    ),
    ownerXor: check('vocs_owner_xor', sql`${t.ownerUserId} IS NULL OR ${t.ownerTeamId} IS NULL`),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_embeddings — versioned pgvector rows (FO ADR-0034 D1/D2).
// The vector is intentionally dimensionless: a model swap writes a new active
// version, and storage must retain the prior model's dimensions during re-embed.
// ─────────────────────────────────────────────────────────────────────────
export const vocEmbeddings = vocSchema.table(
  'voc_embeddings',
  {
    vocId: uuid('voc_id')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    embeddingVersion: integer('embedding_version').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    embedding: vector('embedding').notNull(),
    sourceHash: text('source_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    vocVersionPk: primaryKey({
      name: 'voc_embeddings_voc_version_pk',
      columns: [t.vocId, t.embeddingVersion],
    }),
    workspaceVersionIdx: index('voc_embeddings_workspace_version_idx').on(
      t.workspaceId,
      t.embeddingVersion,
    ),
    workspaceWatermarkIdx: index('voc_embeddings_workspace_watermark_idx').on(
      t.workspaceId,
      t.embeddingVersion,
      t.updatedAt,
      t.vocId,
    ),
    dimensionsPositive: check('voc_embeddings_dimensions_positive', sql`${t.dimensions} > 0`),
    versionPositive: check('voc_embeddings_version_positive', sql`${t.embeddingVersion} > 0`),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_recommendation_decisions — the durable half of FO ADR-0034 D3.
// Mirrors migration 0044. `suggested` has no row by design: D6 computes
// recommendations on read, so only the two terminal states persist.
// `cluster_id` deliberately carries no `.references()` here — the target lives
// in the `voc_cluster` namespace, and voc-cluster.ts already imports this file
// for its member FK, so a Drizzle-level reference would close an import cycle.
// The foreign key itself is declared in the migration, which is what the
// database enforces.
// ─────────────────────────────────────────────────────────────────────────
export const vocRecommendationDecisions = vocSchema.table(
  'voc_recommendation_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    sourceVocId: uuid('source_voc_id')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    candidateVocId: uuid('candidate_voc_id')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    embeddingVersion: integer('embedding_version').notNull(),
    state: text('state', { enum: VOC_RECOMMENDATION_STATES }).notNull(),
    scopeKey: text('scope_key').notNull(),
    clusterId: uuid('cluster_id'),
    decidedBy: uuid('decided_by')
      .notNull()
      .references(() => actors.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pairScopeVersionUq: uniqueIndex('voc_recommendation_decisions_pair_scope_version_uq').on(
      t.sourceVocId,
      t.candidateVocId,
      t.embeddingVersion,
      t.scopeKey,
    ),
    sourceVersionIdx: index('voc_recommendation_decisions_source_version_idx').on(
      t.sourceVocId,
      t.embeddingVersion,
    ),
    stateEnum: check(
      'voc_recommendation_decisions_state_check',
      sql`${t.state} IN ${checkValues(VOC_RECOMMENDATION_STATES)}`,
    ),
    versionPositive: check(
      'voc_recommendation_decisions_version_positive',
      sql`${t.embeddingVersion} > 0`,
    ),
    distinctPair: check(
      'voc_recommendation_decisions_distinct_pair',
      sql`${t.sourceVocId} <> ${t.candidateVocId}`,
    ),
    clusterMatchesState: check(
      'voc_recommendation_decisions_cluster_matches_state',
      sql`(${t.state} = 'confirmed') = (${t.clusterId} IS NOT NULL)`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_cluster_autogen_shadow_candidates — non-domain measurement output
// for Issue #512. This records scored pairs only; it is not a cluster, member,
// recommendation decision, or audit event.
// ─────────────────────────────────────────────────────────────────────────
export const vocClusterAutogenShadowCandidates = vocSchema.table(
  'voc_cluster_autogen_shadow_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    vocIdLow: uuid('voc_id_low')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    vocIdHigh: uuid('voc_id_high')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    embeddingVersion: integer('embedding_version').notNull(),
    score: doublePrecision('score').notNull(),
    wouldForm: boolean('would_form').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastRunId: text('last_run_id').notNull(),
    seenCount: integer('seen_count').notNull().default(1),
  },
  (t) => ({
    pairVersionUq: uniqueIndex('voc_cluster_autogen_shadow_candidates_pair_version_uq').on(
      t.workspaceId,
      t.vocIdLow,
      t.vocIdHigh,
      t.embeddingVersion,
    ),
    sortedPair: check(
      'voc_cluster_autogen_shadow_candidates_sorted_pair',
      sql`${t.vocIdLow} < ${t.vocIdHigh}`,
    ),
    embeddingVersionPositive: check(
      'voc_cluster_autogen_shadow_candidates_version_positive',
      sql`${t.embeddingVersion} > 0`,
    ),
    seenCountPositive: check(
      'voc_cluster_autogen_shadow_candidates_seen_count_positive',
      sql`${t.seenCount} > 0`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_public_updates — append-only public status update records.
// platform_app gets SELECT + INSERT only (no UPDATE/DELETE) per FO ADR-0019.
// ─────────────────────────────────────────────────────────────────────────
export const vocPublicUpdates = vocSchema.table(
  'voc_public_updates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vocId: uuid('voc_id')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    // nullable: skip-path rows carry NULL body (migration 0012).
    bodyRichContent: jsonb('body_rich_content'),
    reporterFacingStatusBefore: text('reporter_facing_status_before', { enum: REPORTER_FACING_STATUSES }).notNull(),
    reporterFacingStatusAfter: text('reporter_facing_status_after', { enum: REPORTER_FACING_STATUSES }).notNull(),
    skipPublicUpdate: boolean('skip_public_update').notNull().default(false),
    skipReason: text('skip_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    vocCreatedIdx: index('voc_public_updates_voc_created_idx').on(t.vocId, t.createdAt),
    statusBeforeEnum: check(
      'voc_public_updates_status_before_enum',
      sql`${t.reporterFacingStatusBefore} IN ${checkValues(REPORTER_FACING_STATUSES)}`,
    ),
    statusAfterEnum: check(
      'voc_public_updates_status_after_enum',
      sql`${t.reporterFacingStatusAfter} IN ${checkValues(REPORTER_FACING_STATUSES)}`,
    ),
    // Migration 0012 + 0013: full skip-row invariants.
    // skip=true  ⇒ body NULL, skip_reason ≥ 8 trimmed, status_before <> status_after
    // skip=false ⇒ body NOT NULL, skip_reason IS NULL
    skipInvariants: check(
      'voc_public_updates_skip_invariants',
      sql`(${t.skipPublicUpdate} = true AND ${t.bodyRichContent} IS NULL AND ${t.skipReason} IS NOT NULL AND length(trim(${t.skipReason})) >= 8 AND ${t.reporterFacingStatusBefore} <> ${t.reporterFacingStatusAfter}) OR (${t.skipPublicUpdate} = false AND ${t.bodyRichContent} IS NOT NULL AND ${t.skipReason} IS NULL)`,
    ),
  }),
);

const PUBLIC_UPDATE_REVIEW_CANDIDATE_STATUSES = ['pending', 'dismissed', 'actioned'] as const;

export const publicUpdateReviewCandidates = vocSchema.table(
  'public_update_review_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    vocId: uuid('voc_id')
      .notNull()
      .references(() => vocs.id),
    sourceTaskId: uuid('source_task_id')
      .notNull()
      .references(() => tasks.id),
    sourceEntityLinkId: uuid('source_entity_link_id')
      .notNull()
      .references(() => entityLinks.id),
    releaseEventId: uuid('release_event_id').notNull(),
    correlationId: uuid('correlation_id').notNull(),
    triggeredByActorId: uuid('triggered_by_actor_id')
      .notNull()
      .references(() => actors.id),
    status: text('status', { enum: PUBLIC_UPDATE_REVIEW_CANDIDATE_STATUSES }).notNull().default('pending'),
    resolvedByActorId: uuid('resolved_by_actor_id').references(() => actors.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    dismissalReason: text('dismissal_reason'),
    actionedPublicUpdateId: uuid('actioned_public_update_id').references(() => vocPublicUpdates.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    releaseVocUq: uniqueIndex('public_update_review_candidates_release_voc_uq').on(
      t.workspaceId,
      t.releaseEventId,
      t.vocId,
    ),
    pendingTaskVocUq: uniqueIndex('public_update_review_candidates_pending_task_voc_uq')
      .on(t.workspaceId, t.sourceTaskId, t.vocId)
      .where(sql`${t.status} = 'pending'`),
    pendingQueueIdx: index('public_update_review_candidates_pending_queue_idx').on(
      t.workspaceId,
      t.status,
      t.createdAt,
    ),
    statusCheck: check(
      'public_update_review_candidates_status_check',
      sql`${t.status} IN ${checkValues(PUBLIC_UPDATE_REVIEW_CANDIDATE_STATUSES, ', ')}`,
    ),
    resolutionCheck: check(
      'public_update_review_candidates_resolution_check',
      sql`(${t.status} = 'pending' AND ${t.resolvedByActorId} IS NULL AND ${t.resolvedAt} IS NULL AND ${t.dismissalReason} IS NULL AND ${t.actionedPublicUpdateId} IS NULL) OR (${t.status} = 'dismissed' AND ${t.resolvedByActorId} IS NOT NULL AND ${t.resolvedAt} IS NOT NULL AND ${t.dismissalReason} IS NOT NULL AND length(trim(${t.dismissalReason})) > 0 AND ${t.actionedPublicUpdateId} IS NULL) OR (${t.status} = 'actioned' AND ${t.resolvedByActorId} IS NOT NULL AND ${t.resolvedAt} IS NOT NULL AND ${t.dismissalReason} IS NULL AND ${t.actionedPublicUpdateId} IS NOT NULL)`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_reporter_replies — append-only replies from the reporter.
// actor_id must equal vocs.reporter_id — enforced by DB trigger.
// platform_app gets SELECT + INSERT only per FO ADR-0019.
// ─────────────────────────────────────────────────────────────────────────
export const vocReporterReplies = vocSchema.table(
  'voc_reporter_replies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vocId: uuid('voc_id')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    bodyRichContent: jsonb('body_rich_content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    vocCreatedIdx: index('voc_reporter_replies_voc_created_idx').on(t.vocId, t.createdAt),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_internal_comments — append-only internal staff comments.
// Any authenticated actor in the workspace may insert.
// platform_app gets SELECT + INSERT only per FO ADR-0019.
// ─────────────────────────────────────────────────────────────────────────
export const vocInternalComments = vocSchema.table(
  'voc_internal_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vocId: uuid('voc_id')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    bodyRichContent: jsonb('body_rich_content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    vocCreatedIdx: index('voc_internal_comments_voc_created_idx').on(t.vocId, t.createdAt),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_attachments — schema stub; storage upload endpoint deferred.
// Polymorphic reference: exactly one of voc_id / comment_id must be set
// (XOR CHECK). comment_kind discriminates which conversation table holds
// the comment_id; no SQL-level FK on comment_id (spans three tables).
// A BEFORE INSERT trigger (IM-04) asserts comment_id resolves in the named
// table. Archive-over-delete: archived_at / archived_by_actor_id added per
// IM-03 / AGENTS.md; platform_app DELETE revoked.
// ─────────────────────────────────────────────────────────────────────────
export const vocAttachments = vocSchema.table(
  'voc_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vocId: uuid('voc_id').references(() => vocs.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id'),
    commentKind: text('comment_kind', { enum: VOC_CONVERSATION_KINDS }),
    name: text('name').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    mimeType: text('mime_type').notNull(),
    sha256: text('sha256'),
    // Migration 0012 (#22 / C2): renamed from storage_uri; opaque object
    // key shaped `{workspace_id}/{uuidv7}/{sanitized_filename}` per D-03.
    storageKey: text('storage_key').notNull().unique('voc_attachments_storage_key_unique'),
    uploadedByActorId: uuid('uploaded_by_actor_id')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // IM-03: archive-over-delete columns (migration 0011).
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedByActorId: uuid('archived_by_actor_id').references(() => actors.id),
    // Migration 0012 (#22 / C2): populated by C3 link step; purge job (C4)
    // reclaims rows where linked_at IS NULL AND created_at < now() - 24h.
    linkedAt: timestamp('linked_at', { withTimezone: true }),
    // VOC links use voc_id or comment_id. Validation round, issue and 지식 Item links use parent_id without an FK.
    // Their parent belongs to another module, which owns authorization. Unlinked uploads leave all IDs NULL.
    parentKind: text('parent_kind', { enum: ATTACHMENT_PARENT_KINDS }),
    parentId: uuid('parent_id'),
    // Migration 0158 (#3807): the upload profile whose intake stored the row. Only a `data-file` row passed that
    // profile's type and content judgment, so only it may become validation issue or 지식 Item evidence; never inferred from `sha256`.
    intakeProfile: text('intake_profile', { enum: ATTACHMENT_INTAKE_PROFILES }).notNull().default('default'),
    archiveEntries: jsonb('archive_entries').$type<LogArchiveEntry[]>(),
    archiveEntryCount: integer('archive_entry_count'),
    archiveInflatedBytes: bigint('archive_inflated_bytes', { mode: 'number' }),
    // #3807 h: an admin-deleted file. `eraseLinkedAttachment` sets the request with `archived_at` on the deleting module's
    // transaction; the purge job deletes the object and sets `bytes_erased_at`. The row stays: the deletion tombstone
    // and comment citations point at it.
    eraseRequestedAt: timestamp('erase_requested_at', { withTimezone: true }),
    bytesErasedAt: timestamp('bytes_erased_at', { withTimezone: true }),
  },
  (t) => ({
    // #3807 h: the purge job's erase pass reads only rows still waiting for their bytes to go (few, and a fixed condition).
    eraseIdx: index('voc_attachments_erase_idx')
      .on(t.id)
      .where(sql`${t.eraseRequestedAt} IS NOT NULL AND ${t.bytesErasedAt} IS NULL`),
    vocIdx: index('voc_attachments_voc_idx').on(t.vocId).where(sql`${t.vocId} IS NOT NULL`),
    commentIdx: index('voc_attachments_comment_idx')
      .on(t.commentId, t.commentKind)
      .where(sql`${t.commentId} IS NOT NULL`),
    // IM-03: active-only partial index for attachment queries (migration 0011).
    activeIdx: index('voc_attachments_active_idx')
      .on(t.vocId)
      .where(sql`${t.archivedAt} IS NULL AND ${t.vocId} IS NOT NULL`),
    // Migration 0012 (#22 / C2): the original 0010 XOR ("exactly one of
    // voc_id / comment_id") was relaxed to "not both" so that C3 can
    // INSERT attachments BEFORE they are linked to a parent. The "exactly
    // one" invariant is now enforced at the service layer (link step).
    subjectNotBoth: check(
      'voc_attachments_subject_not_both',
      sql`not (${t.vocId} is not null and ${t.commentId} is not null)`,
    ),
    commentKindPair: check(
      'voc_attachments_comment_kind_pair',
      sql`(${t.commentId} is null and ${t.commentKind} is null)
        or (${t.commentId} is not null and ${t.commentKind} in ${checkValues(VOC_CONVERSATION_KINDS)})`,
    ),
    eraseCheck: check(
      'voc_attachments_erase_check',
      sql`(${t.eraseRequestedAt} is null or ${t.archivedAt} is not null)
        and (${t.bytesErasedAt} is null or ${t.eraseRequestedAt} is not null)`,
    ),
    parentKindCheck: check(
      'voc_attachments_parent_kind_check',
      (() => {
        const roundKinds = ATTACHMENT_PARENT_KINDS.filter(
          (kind) => kind === 'validation_round' || kind === 'validation_round_log',
        );
        const otherKinds = ATTACHMENT_PARENT_KINDS.filter(
          (kind) => kind !== 'voc' && kind !== 'validation_round' && kind !== 'validation_round_log',
        );
        const otherParents = otherKinds.map(
          (kind) => sql`(${t.parentKind} = ${sql.raw(checkValue(kind))} and ${t.parentId} is not null
            and ${t.vocId} is null and ${t.commentId} is null)`,
        );
        return sql`((${t.parentKind} is null and ${t.parentId} is null)
        or (${t.parentKind} = 'voc' and ${t.parentId} is null)
        or (${t.parentKind} in ${checkValues(roundKinds)} and ${t.parentId} is not null
            and ${t.vocId} is null and ${t.commentId} is null)
        or ${sql.join(otherParents, sql.raw('\n        or '))}) is true`;
      })(),
    ),
    sha256Check: check('voc_attachments_sha256_check', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    intakeProfileCheck: check('voc_attachments_intake_profile_check', sql`${t.intakeProfile} in ${checkValues(ATTACHMENT_INTAKE_PROFILES)}`),
    dataFileHashCheck: check(
      'voc_attachments_data_file_sha256_check',
      sql`${t.intakeProfile} <> 'data-file' or ${t.sha256} is not null`,
    ),
    roundLogProfileCheck: check(
      'voc_attachments_round_log_profile_check',
      sql`${t.parentKind} is distinct from 'validation_round_log' or (${t.intakeProfile} = 'log-archive' and ${t.archiveEntries} is not null)`,
    ),
    archiveEntriesCheck: check(
      'voc_attachments_archive_entries_check',
      sql`(${t.archiveEntries} is null and ${t.archiveEntryCount} is null and ${t.archiveInflatedBytes} is null) or
        (${t.intakeProfile} = 'log-archive' and ${t.archiveEntryCount} is not null and ${t.archiveInflatedBytes} is not null and
          ${t.archiveEntryCount} between 1 and 100 and
          ${t.archiveInflatedBytes} between 0 and 2147483648 and
          case when jsonb_typeof(${t.archiveEntries}) = 'array' then jsonb_array_length(${t.archiveEntries}) = ${t.archiveEntryCount} else false end)`,
    ),
    logArchiveHashCheck: check(
      'voc_attachments_log_archive_sha256_check',
      sql`${t.intakeProfile} <> 'log-archive' or ${t.sha256} is not null`,
    ),
    parentIdx: index('voc_attachments_parent_idx')
      .on(t.parentKind, t.parentId)
      .where(sql`${t.parentId} IS NOT NULL`),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// voc.voc_permission_decisions_seed_fixture — seed-only fixture table.
// NOT a production permission cache. Holds deterministic envelopes for
// two specific VOC fixtures so FE snapshot tests (S3-008) can pin stable
// decision_ids and evaluated_at without re-running the live permission
// service. Production resolves envelopes per request.
// ─────────────────────────────────────────────────────────────────────────
export const vocPermissionDecisionsSeedFixture = vocSchema.table(
  'voc_permission_decisions_seed_fixture',
  {
    vocId: uuid('voc_id')
      .primaryKey()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    envelope: jsonb('envelope').notNull(),
  },
);

// ─────────────────────────────────────────────────────────────────────────
// voc.reporter_facing_status_transitions — seed table for the status
// transition matrix per packages/feature/screens/docs/specs/voc.md §4.5.
// nextReporterStates(currentStatus, tx) reads this table; service code
// MUST NOT hard-code transitions.
// platform_app gets SELECT only (data is seeded at migration time).
// ─────────────────────────────────────────────────────────────────────────
export const reporterFacingStatusTransitions = vocSchema.table(
  'reporter_facing_status_transitions',
  {
    fromStatus: text('from_status', { enum: REPORTER_FACING_STATUSES }).notNull(),
    toStatus: text('to_status', { enum: REPORTER_FACING_STATUSES }).notNull(),
    allowed: boolean('allowed').notNull(),
    forbiddenReason: text('forbidden_reason'),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.fromStatus, t.toStatus] }),
    rfstFromEnum: check(
      'rfst_from_enum',
      sql`${t.fromStatus} IN ${checkValues(REPORTER_FACING_STATUSES)}`,
    ),
    rfstToEnum: check(
      'rfst_to_enum',
      sql`${t.toStatus} IN ${checkValues(REPORTER_FACING_STATUSES)}`,
    ),
    rfstAllowedNoReason: check(
      'rfst_allowed_no_reason',
      sql`${t.allowed} = false OR ${t.forbiddenReason} IS NULL`,
    ),
    rfstDisallowedHasReason: check(
      'rfst_disallowed_has_reason',
      sql`${t.allowed} = true OR (${t.forbiddenReason} IS NOT NULL AND length(trim(${t.forbiddenReason})) > 0)`,
    ),
  }),
);

// FO ADR-0068 item 1: inert, durable sorted pairs outside domain Cluster tables.
// Cross-reference scope and immutable terminal history are guarded in migration SQL.
export const vocClusterSuggestions = vocSchema.table(
  'voc_cluster_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    vocAId: uuid('voc_a_id')
      .notNull()
      .references(() => vocs.id),
    vocBId: uuid('voc_b_id')
      .notNull()
      .references(() => vocs.id),
    state: text('state', { enum: VOC_CLUSTER_SUGGESTION_STATES }).notNull().default('pending'),
    revision: integer('revision').notNull().default(1),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    embeddingVersion: integer('embedding_version').notNull(),
    sourceHashA: text('source_hash_a').notNull(),
    sourceHashB: text('source_hash_b').notNull(),
    embeddingWatermarkA: timestamp('embedding_watermark_a', { withTimezone: true }).notNull(),
    embeddingWatermarkB: timestamp('embedding_watermark_b', { withTimezone: true }).notNull(),
    score: doublePrecision('score').notNull(),
    cut: doublePrecision('cut').notNull(),
    runCorrelationId: uuid('run_correlation_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    refreshedAt: timestamp('refreshed_at', { withTimezone: true }).notNull().defaultNow(),
    discardedByActorId: uuid('discarded_by_actor_id').references(() => actors.id),
    discardedAt: timestamp('discarded_at', { withTimezone: true }),
    confirmedByActorId: uuid('confirmed_by_actor_id').references(() => actors.id),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    // Lazy typed FK permits the Cluster/member schema's existing VOC import.
    vocClusterId: uuid('voc_cluster_id').references((): AnyPgColumn => vocClusters.id),
  },
  (t) => ({
    pairUq: uniqueIndex('voc_cluster_suggestions_pair_uq').on(
      t.workspaceId,
      t.primaryManagedSystemId,
      t.vocAId,
      t.vocBId,
    ),
    pendingIdx: index('voc_cluster_suggestions_pending_idx')
      .on(t.workspaceId, t.primaryManagedSystemId, t.createdAt)
      .where(sql`${t.state} = 'pending'`),
    sortedPair: check('voc_cluster_suggestions_sorted_pair', sql`${t.vocAId} < ${t.vocBId}`),
    revisionPositive: check('voc_cluster_suggestions_revision_positive', sql`${t.revision} > 0`),
    metadataCheck: check(
      'voc_cluster_suggestions_metadata_check',
      sql`length(trim(${t.provider})) > 0 AND length(trim(${t.model})) > 0 AND ${t.dimensions} > 0 AND ${t.embeddingVersion} > 0 AND length(trim(${t.sourceHashA})) > 0 AND length(trim(${t.sourceHashB})) > 0 AND ${t.score} BETWEEN 0 AND 1 AND ${t.cut} BETWEEN 0 AND 1`,
    ),
    lifecycleCheck: check(
      'voc_cluster_suggestions_lifecycle_check',
      (() => {
        const lifecycleChecks = {
          pending: sql`${t.discardedByActorId} IS NULL AND ${t.discardedAt} IS NULL AND ${t.confirmedByActorId} IS NULL AND ${t.confirmedAt} IS NULL AND ${t.vocClusterId} IS NULL`,
          discarded: sql`${t.discardedByActorId} IS NOT NULL AND ${t.discardedAt} IS NOT NULL AND ${t.confirmedByActorId} IS NULL AND ${t.confirmedAt} IS NULL AND ${t.vocClusterId} IS NULL`,
          confirmed: sql`${t.discardedByActorId} IS NULL AND ${t.discardedAt} IS NULL AND ${t.confirmedByActorId} IS NOT NULL AND ${t.confirmedAt} IS NOT NULL AND ${t.vocClusterId} IS NOT NULL`,
        };
        const branches = VOC_CLUSTER_SUGGESTION_STATES.map(
          (state) => sql`(${t.state} = ${sql.raw(checkValue(state))} AND ${lifecycleChecks[state]})`,
        );
        return sql`
      ${sql.join(branches, sql.raw('\n      OR '))}
    `;
      })(),
    ),
  }),
);

export const vocClusterSuggestionCounters = vocSchema.table(
  'voc_cluster_suggestion_counters',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => workspaces.id),
    eligiblePendingCount: integer('eligible_pending_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    nonnegative: check(
      'voc_cluster_suggestion_counters_nonnegative',
      sql`${t.eligiblePendingCount} >= 0`,
    ),
  }),
);

export const vocClusterSuggestionAdmissions = vocSchema.table(
  'voc_cluster_suggestion_admissions',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    newAdmissions: integer('new_admissions').notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workspaceId, t.primaryManagedSystemId, t.windowStart] }),
    nonnegative: check(
      'voc_cluster_suggestion_admissions_nonnegative',
      sql`${t.newAdmissions} >= 0`,
    ),
    utcHour: check(
      'voc_cluster_suggestion_admissions_utc_hour',
      sql`${t.windowStart} AT TIME ZONE 'UTC' = date_trunc('hour', ${t.windowStart} AT TIME ZONE 'UTC')`,
    ),
  }),
);

export const vocClusterSuggestionCursors = vocSchema.table(
  'voc_cluster_suggestion_cursors',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    embeddingVersion: integer('embedding_version').notNull(),
    embeddingWatermark: timestamp('embedding_watermark', { withTimezone: true }).notNull(),
    lastVocId: uuid('last_voc_id').notNull(),
    reconciliationAfterVocId: uuid('reconciliation_after_voc_id'),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workspaceId, t.primaryManagedSystemId] }),
    versionPositive: check(
      'voc_cluster_suggestion_cursors_version_positive',
      sql`${t.embeddingVersion} > 0`,
    ),
  }),
);

// FO ADR-0068 paid draft preview: operational state only, never draft prose or response bodies.
export const vocSimilarityPreviewRequests = vocSchema.table(
  'voc_similarity_preview_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    idempotencyKey: uuid('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    embeddingVersion: integer('embedding_version').notNull(),
    outcome: text('outcome', { enum: VOC_SIMILARITY_PREVIEW_OUTCOMES }).notNull().default('reserved'),
    reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    vector: vector('vector'),
    vectorExpiresAt: timestamp('vector_expires_at', { withTimezone: true }),
  },
  (t) => ({
    key: uniqueIndex('voc_similarity_preview_requests_key_uq').on(
      t.workspaceId,
      t.actorId,
      t.idempotencyKey,
    ),
    expiry: index('voc_similarity_preview_requests_expiry_idx').on(t.expiresAt),
    outcome: check(
      'voc_similarity_preview_requests_outcome_ck',
      sql`${t.outcome} IN ${checkValues(VOC_SIMILARITY_PREVIEW_OUTCOMES)}`,
    ),
    dimensions: check(
      'voc_similarity_preview_requests_dimensions_ck',
      sql`${t.dimensions} > 0 AND ${t.embeddingVersion} > 0`,
    ),
    ttl: check(
      'voc_similarity_preview_requests_ttl_ck',
      sql`${t.expiresAt} <= ${t.reservedAt} + interval '24 hours' AND (${t.vectorExpiresAt} IS NULL OR ${t.vectorExpiresAt} <= ${t.reservedAt} + interval '10 minutes')`,
    ),
  }),
);
export const vocSimilarityPreviewBudgets = vocSchema.table(
  'voc_similarity_preview_budgets',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    scope: text('scope').notNull(),
    actorId: uuid('actor_id').references(() => actors.id),
    scopeKey: text('scope_key').notNull(),
    period: text('period', { enum: VOC_SIMILARITY_PREVIEW_PERIODS }).notNull(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    usedAttempts: integer('used_attempts').notNull(),
  },
  (t) => ({
    key: primaryKey({
      columns: [t.workspaceId, t.scopeKey, t.period, t.windowStart],
      name: 'voc_similarity_preview_budgets_pk',
    }),
    scope: check(
      'voc_similarity_preview_budgets_scope_ck',
      sql`(${t.scope}='workspace' AND ${t.actorId} IS NULL AND ${t.scopeKey}='workspace') OR (${t.scope}='actor' AND ${t.actorId} IS NOT NULL AND ${t.scopeKey}=${t.actorId}::text)`,
    ),
    period: check('voc_similarity_preview_budgets_period_ck', sql`${t.period} IN ${checkValues(VOC_SIMILARITY_PREVIEW_PERIODS)}`),
    attempts: check('voc_similarity_preview_budgets_attempts_ck', sql`${t.usedAttempts} >= 0`),
  }),
);

// #1226: single current-state row; prior decisions remain in the append-only audit log.
export const vocNoFollowUpDecisions = vocSchema.table(
  'no_follow_up_decisions',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    vocId: uuid('voc_id')
      .notNull()
      .references(() => vocs.id, { onDelete: 'cascade' }),
    decision: text('decision').notNull(),
    reason: text('reason').notNull(),
    decidedByActorId: uuid('decided_by_actor_id')
      .notNull()
      .references(() => actors.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.vocId] }),
    check('voc_no_follow_up_decision_check', sql`${t.decision} = 'no_follow_up'`),
    check('voc_no_follow_up_reason_check', sql`length(btrim(${t.reason})) BETWEEN 1 AND 2000`),
  ],
);
