import {
  EVIDENCE_HIGHLIGHT_IMPORTANCES,
  EVIDENCE_HIGHLIGHT_SENTIMENTS,
  EVIDENCE_HIGHLIGHT_SOURCE_TYPES,
  FINDING_COMMENT_KINDS,
  FINDING_CONFIDENCES,
  FINDING_SEVERITIES,
  FINDING_SOURCE_TYPES,
  FINDING_STATUSES,
  type EvidenceHighlightSourceType,
  type FindingCommentKind,
  type FindingSourceType,
  type FindingStatus,
} from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { checkValues, stateLiteral } from './check-values.js';
import { actors, analyticsAreas, managedSystems, teams, workspaces } from './core.js';
import { surveyResponseExcerptApprovals } from './survey.js';
import { milestones } from './task.js';

export const findingSchema = pgSchema('finding');

export const findings = findingSchema.table(
  'findings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    displayId: text('display_id').notNull(),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    title: text('title').notNull(),
    ownerActorId: uuid('owner_actor_id').references(() => actors.id),
    ownerTeamId: uuid('owner_team_id').references(() => teams.id),
    summary: text('summary').notNull(),
    sourceType: text('source_type', { enum: FINDING_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id'),
    evidenceCount: integer('evidence_count').notNull().default(0),
    severity: text('severity', { enum: FINDING_SEVERITIES }).notNull(),
    confidence: text('confidence', { enum: FINDING_CONFIDENCES }),
    status: text('status', { enum: FINDING_STATUSES }).notNull().default('draft'),
    analyticsAreaId: uuid('analytics_area_id').references(() => analyticsAreas.id),
    linkedTaskId: uuid('linked_task_id'),
    linkedMilestoneId: uuid('linked_milestone_id').references(() => milestones.id, {
      onDelete: 'restrict',
    }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    recoveryActiveIdx: index('findings_recovery_active_idx')
      .on(t.workspaceId, t.primaryManagedSystemId, t.id)
      .where(sql`${t.status} = ${stateLiteral<FindingStatus>('active')} AND ${t.linkedTaskId} IS NULL`),
    workspaceIdUq: unique('findings_workspace_id_uq').on(t.workspaceId, t.id),
    responsibilityXorCheck: check(
      'findings_responsibility_xor_check',
      sql`${t.ownerActorId} IS NULL OR ${t.ownerTeamId} IS NULL`,
    ),
    workspaceDisplayUq: uniqueIndex('findings_workspace_display_id_uq').on(
      t.workspaceId,
      t.displayId,
    ),
    workspaceManagedSystemIdx: index('findings_workspace_managed_system_idx').on(
      t.workspaceId,
      t.primaryManagedSystemId,
    ),
    sourceTypeCheck: check(
      'findings_source_type_check',
      sql`${t.sourceType} in ${checkValues(FINDING_SOURCE_TYPES)}`,
    ),
    sourceIdRequiredCheck: check(
      'findings_source_id_required_check',
      sql`(${t.sourceType} = ${stateLiteral<FindingSourceType>('survey_response')} and ${t.sourceId} is null) or (${t.sourceType} = ${stateLiteral<FindingSourceType>('manual')}) or (${t.sourceType} in ${checkValues(['voc', 'voc_cluster', 'survey'] satisfies FindingSourceType[])} and ${t.sourceId} is not null)`,
    ),
    evidenceCountCheck: check('findings_evidence_count_check', sql`${t.evidenceCount} >= 0`),
    severityCheck: check(
      'findings_severity_check',
      sql`${t.severity} in ${checkValues(FINDING_SEVERITIES)}`,
    ),
    confidenceCheck: check(
      'findings_confidence_check',
      sql`${t.confidence} is null or ${t.confidence} in ${checkValues(FINDING_CONFIDENCES)}`,
    ),
    statusCheck: check(
      'findings_status_check',
      sql`${t.status} in ${checkValues(FINDING_STATUSES)}`,
    ),
  }),
);

export const findingComments = findingSchema.table(
  'finding_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    findingId: uuid('finding_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    kind: text('kind', { enum: FINDING_COMMENT_KINDS }).notNull().default('note'),
    fromStatus: text('from_status', { enum: FINDING_STATUSES }),
    toStatus: text('to_status', { enum: FINDING_STATUSES }),
    bodyRichContent: jsonb('body_rich_content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    findingCreatedIdx: index('finding_comments_finding_created_idx').on(
      t.findingId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    kindCheck: check('finding_comments_kind_check', sql`${t.kind} in ${checkValues(FINDING_COMMENT_KINDS)}`),
    statusPairCheck: check(
      'finding_comments_status_pair_check',
      sql`(
        (${t.kind} = ${stateLiteral<FindingCommentKind>('note')} and ${t.fromStatus} is null and ${t.toStatus} is null)
        or (
          ${t.kind} = ${stateLiteral<FindingCommentKind>('status_change')}
          and ${t.fromStatus} in ${checkValues(FINDING_STATUSES)}
          and ${t.toStatus} in ${checkValues(FINDING_STATUSES)}
        )
      )`,
    ),
  }),
);

export const evidenceHighlights = findingSchema.table(
  'evidence_highlights',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    findingId: uuid('finding_id')
      .notNull()
      .references(() => findings.id),
    primaryManagedSystemId: uuid('primary_managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    sourceType: text('source_type', { enum: EVIDENCE_HIGHLIGHT_SOURCE_TYPES }).notNull(),
    sourceId: uuid('source_id'),
    approvedExcerptId: uuid('approved_excerpt_id').references(
      () => surveyResponseExcerptApprovals.id,
    ),
    quoteOrSummary: text('quote_or_summary'),
    analyticsAreaId: uuid('analytics_area_id').references(() => analyticsAreas.id),
    sentiment: text('sentiment', { enum: EVIDENCE_HIGHLIGHT_SENTIMENTS }),
    importance: text('importance', { enum: EVIDENCE_HIGHLIGHT_IMPORTANCES }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    workspaceIdUq: unique('evidence_highlights_workspace_id_uq').on(t.workspaceId, t.id),
    workspaceFindingIdx: index('evidence_highlights_workspace_finding_idx').on(
      t.workspaceId,
      t.findingId,
    ),
    sourceTypeCheck: check(
      'evidence_highlights_source_type_check',
      sql`${t.sourceType} in ${checkValues(EVIDENCE_HIGHLIGHT_SOURCE_TYPES)}`,
    ),
    sourceIdRequiredCheck: check(
      'evidence_highlights_source_id_required_check',
      sql`(${t.sourceType} = ${stateLiteral<EvidenceHighlightSourceType>('survey_response')} and ${t.sourceId} is null and ${t.approvedExcerptId} is null and ${t.quoteOrSummary} is null) or (${t.sourceType} = ${stateLiteral<EvidenceHighlightSourceType>('note')} and ${t.sourceId} is null and ${t.approvedExcerptId} is null and ${t.quoteOrSummary} is not null) or (${t.sourceType} = ${stateLiteral<EvidenceHighlightSourceType>('voc')} and ${t.sourceId} is not null and ${t.approvedExcerptId} is null and ${t.quoteOrSummary} is not null)`,
    ),
    sentimentCheck: check(
      'evidence_highlights_sentiment_check',
      sql`${t.sentiment} is null or ${t.sentiment} in ${checkValues(EVIDENCE_HIGHLIGHT_SENTIMENTS)}`,
    ),
    importanceCheck: check(
      'evidence_highlights_importance_check',
      sql`${t.importance} is null or ${t.importance} in ${checkValues(EVIDENCE_HIGHLIGHT_IMPORTANCES)}`,
    ),
  }),
);
