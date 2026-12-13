// Drizzle schema for the `core` namespace.
// Spec sources:
// - GLOSSARY.md: Workspace, Actor, Role Level vocabulary.
// - apps/platform-api/docs/02-domain-module-boundaries.md: Core owns Workspace,
//   Actor, Role Level, Audit Log.
// - apps/platform-api/docs/04-database-and-migrations.md: workspace_id present on
//   all domain tables, prefer text/varchar over native enums.
// - FO ADR-0006: core.sessions shape (opaque text PK, references actors/workspaces).
// - FO ADR-0008: core.audit_log shape, append-only via role grants.
// - FO ADR-0015: timestamp/uuid conventions, idempotency_keys composite PK.
//
// No application code reads these tables yet (Slice 1 foundation only).

import { apiTokenKindSchema } from '@ap/contract-schemas';
import {
  ACTOR_TYPE_VALUES,
  CORE_SAVED_VIEW_SURFACES,
  DISPLAY_COUNTER_ENTITY_TYPES,
  ENTITY_LINK_STATUSES,
  ENTITY_LINK_VISIBILITIES,
  PERMISSION_SELF_APPROVAL_VALUES,
  RESPONSIBILITY_DEFAULT_FAILURE_CATEGORIES,
  RESPONSIBILITY_DEFAULT_ROLES,
  RESPONSIBILITY_DEFAULT_RULES,
  RESPONSIBILITY_DEFAULT_WORKFLOWS,
  ROLE_LEVEL_VALUES,
  VOC_CREATE_MODES,
  type EntityLinkStatus,
} from '@ap/feature-shared/enums';
import type { CoverageThresholds } from '@ap/feature-shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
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

import { checkValues, stateLiteral } from './check-values.js';

export const coreSchema = pgSchema('core');

type ApiTokenKind = (typeof apiTokenKindSchema.options)[number];
// Zod 4 exposes enum options as an array. Drizzle and Zod 3 require a nonempty tuple.
export const API_TOKEN_KINDS = apiTokenKindSchema.options as [ApiTokenKind, ...ApiTokenKind[]];

export const displayCounters = coreSchema.table(
  'display_counters',
  {
    workspaceId: uuid('workspace_id').notNull(),
    // The CHECK is managed by SQL migrations, outside the Drizzle snapshots.
    entityType: text('entity_type', { enum: DISPLAY_COUNTER_ENTITY_TYPES }).notNull(),
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(1000),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workspaceId, t.entityType] }),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.workspaces — outermost tenant boundary per GLOSSARY.md.
// MVP seeds exactly one row (FO ADR-0006: WORKSPACE_ID env var).
// ─────────────────────────────────────────────────────────────────────────
export const workspaces = coreSchema.table('workspaces', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────
// core.workspace_settings — workspace-scoped policy singleton (Slice 9 #195).
// Missing rows resolve to the schema defaults so rollout does not require a
// backfill. The service owns the insert-and-lock upsert protocol.
// ─────────────────────────────────────────────────────────────────────────
export const workspaceSettings = coreSchema.table(
  'workspace_settings',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => workspaces.id),
    vocClusterSuggestionsEnabled: boolean('voc_cluster_suggestions_enabled')
      .notNull()
      .default(false),
    permissionSelfApproval: text('permission_self_approval', { enum: PERMISSION_SELF_APPROVAL_VALUES }).notNull().default('allowed'),
    surveyAnonymityThreshold: integer('survey_anonymity_threshold').notNull().default(5),
    coverageThresholds: jsonb('coverage_thresholds')
      .$type<Partial<CoverageThresholds>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    permissionSelfApprovalCheck: check(
      'workspace_settings_permission_self_approval_check',
      sql`${t.permissionSelfApproval} in ${checkValues(PERMISSION_SELF_APPROVAL_VALUES)}`,
    ),
    surveyAnonymityThresholdCheck: check(
      'workspace_settings_survey_anonymity_threshold_check',
      sql`${t.surveyAnonymityThreshold} between 5 and 50`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.actors — AD-authenticated internal person bound to a Workspace.
// role_level + actor_type are application-level enums per
// apps/platform-api/docs/04-database-and-migrations.md (text with CHECK).
// ─────────────────────────────────────────────────────────────────────────
export const actors = coreSchema.table(
  'actors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    // external_id: provider sub claim (FO ADR-0006); for seed actors we use a
    // stable handle like 'mock-admin-1' / 'system'.
    externalId: text('external_id').notNull(),
    department: text('department'),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    roleLevel: text('role_level', { enum: ROLE_LEVEL_VALUES }).notNull(),
    actorType: text('actor_type', { enum: ACTOR_TYPE_VALUES }).notNull().default('internal_member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    workspaceIdx: index('actors_workspace_idx').on(t.workspaceId),
    workspaceExternalIdUq: uniqueIndex('actors_workspace_external_id_uq').on(
      t.workspaceId,
      t.externalId,
    ),
    workspaceEmailUq: uniqueIndex('actors_workspace_email_uq').on(t.workspaceId, t.email),
    roleLevelCheck: check(
      'actors_role_level_check',
      sql`${t.roleLevel} in ${checkValues(ROLE_LEVEL_VALUES)}`,
    ),
    actorTypeCheck: check(
      'actors_actor_type_check',
      sql`${t.actorType} in ${checkValues(ACTOR_TYPE_VALUES)}`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.saved_views — actor-private, persisted list filters (#143).
// The saved payload is deliberately JSON because each `surface` has its own
// list-query schema. The saved-views module validates that payload against the
// matching schema on both write and read; this schema only records ownership
// and relational invariants.
// ─────────────────────────────────────────────────────────────────────────
export const savedViews = coreSchema.table(
  'saved_views',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    surface: text('surface', { enum: CORE_SAVED_VIEW_SURFACES }).notNull(),
    name: text('name').notNull(),
    filterPayload: jsonb('filter_payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    workspaceActorSurfaceIdx: index('saved_views_workspace_actor_surface_idx').on(
      t.workspaceId,
      t.actorId,
      t.surface,
    ),
    // Mirrors the named UNIQUE constraint in migration 0045.
    workspaceActorSurfaceNameUq: unique('saved_views_workspace_actor_surface_name_uq').on(
      t.workspaceId,
      t.actorId,
      t.surface,
      t.name,
    ),
    surfaceCheck: check(
      'saved_views_surface_check',
      sql`${t.surface} IN ${checkValues(CORE_SAVED_VIEW_SURFACES, ', ')}`,
    ),
    nameNotBlank: check('saved_views_name_not_blank', sql`length(btrim(${t.name})) > 0`),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.sessions — SHA-256 cookie digest as text PK; the raw cookie is never persisted.
// Cookie name 'platform_session' carries the raw credential; its digest is the row id.
// ─────────────────────────────────────────────────────────────────────────
export const sessions = coreSchema.table(
  'sessions',
  {
    id: text('id').primaryKey(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdUserAgentSummary: text('created_user_agent_summary'),
    createdIpSummary: text('created_ip_summary'),
    // #620: per-session CSRF token for the platform port; NULL on pre-0073 rows,
    // filled by the first GET /api/v1/platform/bootstrap.
    csrfToken: text('csrf_token'),
  },
  (t) => ({
    workspaceIdx: index('sessions_workspace_idx').on(t.workspaceId),
    workspaceActorIdx: index('sessions_workspace_actor_idx').on(t.workspaceId, t.actorId),
    // No index on expires_at / revoked_at: the purge is a cross-workspace maintenance query, and
    // FO ADR-0015 requires every workspace-scoped index to start with workspace_id (#1266 b5a).
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.api_tokens — ADR-0116 (#1442). Opaque Bearer tokens `ap_<prefix>_<secret>`; only the SHA-256 of the
// whole value is stored (`secret_hash`), never the value. `expires_at` is nullable on purpose (3a: the issuer
// may choose no expiry). Personal tokens act as `actor_id` (= the issuer); service tokens act as a
// `actor_type='system'` actor of the same workspace. `scopes` are capability names (intersected with the
// actor's current permissions on every call).
// ─────────────────────────────────────────────────────────────────────────
export const apiTokens = coreSchema.table(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    kind: text('kind', { enum: API_TOKEN_KINDS }).notNull(),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    secretHash: text('secret_hash').notNull(),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    lastUsedIp: text('last_used_ip'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => actors.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    secretHashUq: uniqueIndex('api_tokens_secret_hash_uq').on(t.secretHash),
    workspaceActorIdx: index('api_tokens_workspace_actor_idx').on(t.workspaceId, t.actorId),
    workspaceCreatedIdx: index('api_tokens_workspace_created_idx').on(t.workspaceId, t.createdAt.desc()),
    kindCheck: check('api_tokens_kind_check', sql`${t.kind} in ${checkValues(API_TOKEN_KINDS)}`),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.audit_log — FO ADR-0008 exact shape, append-only via DB role grants.
// Index conventions per FO ADR-0015:55-61.
// ─────────────────────────────────────────────────────────────────────────
export const auditLog = coreSchema.table(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // F-003: FO ADR-0015:55-61 mandates referential integrity on every
    // workspace_id / actor_id. Without the FK an orphaned audit row is
    // unreviewable.
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    eventType: text('event_type').notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    summary: text('summary').notNull(),
    detail: jsonb('detail').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // FO ADR-0015: every (workspace_id, ...) path starts with workspace_id.
    workspaceCreatedAtIdx: index('audit_log_workspace_created_at_idx').on(
      t.workspaceId,
      t.createdAt.desc(),
    ),
    workspaceSubjectCreatedAtIdx: index('audit_log_workspace_subject_created_at_idx').on(
      t.workspaceId,
      t.subjectType,
      t.subjectId,
      t.createdAt.desc(),
    ),
    workspaceActorCreatedAtIdx: index('audit_log_workspace_actor_created_at_idx').on(
      t.workspaceId,
      t.actorId,
      t.createdAt.desc(),
    ),
    workspaceEventCreatedAtIdx: index('audit_log_workspace_event_created_at_idx').on(
      t.workspaceId,
      t.eventType,
      t.createdAt.desc(),
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.notifications — FO ADR-0014 per-Actor inbox rows. The application may
// update only read/archive/delivery state; the summary and identity fields
// stay frozen at insertion by column-scoped grants.
// ─────────────────────────────────────────────────────────────────────────
export const notifications = coreSchema.table(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    eventType: text('event_type').notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    summary: text('summary').notNull(),
    detail: jsonb('detail').notNull().default(sql`'{}'::jsonb`),
    correlationId: uuid('correlation_id').notNull(),
    emailSentAt: timestamp('email_sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp('read_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => ({
    idempotencyKeyUq: unique('notifications_idempotency_key_uq').on(
      t.workspaceId,
      t.actorId,
      t.eventType,
      t.subjectId,
      t.correlationId,
    ),
    workspaceActorReadCreatedIdx: index('notifications_workspace_actor_read_created_idx').on(
      t.workspaceId,
      t.actorId,
      t.readAt,
      t.createdAt.desc(),
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.idempotency_keys — FO ADR-0015:80-87. Composite PK (actor_id, key).
// 24-hour TTL purge runs as a pg-boss job (Slice 1 S1.5, not here).
// ─────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────
// core.rate_limits — FO ADR-0015:9-14. Backing store for @fastify/rate-limit.
// One row per (key, route_group); counter holds requests in the current
// window, expires_at is the window boundary. Rows are upserted atomically
// per request; an expired row is reset on the next hit.
//
// Not workspace-scoped: rate-limit keys are anon-IP or per-Actor (Actor
// IDs are globally unique within the MVP single-tenant deployment).
// ─────────────────────────────────────────────────────────────────────────
export const rateLimits = coreSchema.table(
  'rate_limits',
  {
    key: text('key').notNull(),
    routeGroup: text('route_group').notNull(),
    counter: integer('counter').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.key, t.routeGroup] }),
    expiresAtIdx: index('rate_limits_expires_at_idx').on(t.expiresAt),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.teams — FO ADR-0018 placeholder. Slice 2 ships schema + FK target only.
// No CRUD endpoints, no admin UI, no seed rows. Future product slice that
// first needs operator-managed teams adds the management surface without a
// second schema migration.
// ─────────────────────────────────────────────────────────────────────────
export const teams = coreSchema.table(
  'teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedByActorId: uuid('archived_by_actor_id').references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    workspaceIdx: index('teams_workspace_idx').on(t.workspaceId),
    workspaceNameActiveUq: uniqueIndex('teams_workspace_name_active_uq')
      .on(t.workspaceId, t.name)
      .where(sql`${t.archivedAt} is null`),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.managed_systems — FO ADR-0017. UUID PK + workspace-scoped immutable
// slug + mutable name + optional external_key (metadata only). Archive
// via timestamp + actor; slug reusable after archive via partial unique.
// default_owner XOR-or-both-null CHECK per FO ADR-0018: at most one of
// (default_owner_actor_id, default_owner_team_id) is non-null.
// ─────────────────────────────────────────────────────────────────────────
export const managedSystems = coreSchema.table(
  'managed_systems',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    externalKey: text('external_key'),
    defaultOwnerActorId: uuid('default_owner_actor_id').references(() => actors.id),
    defaultOwnerTeamId: uuid('default_owner_team_id').references(() => teams.id),
    defaultReviewerActorId: uuid('default_reviewer_actor_id').references(() => actors.id),
    defaultReviewerTeamId: uuid('default_reviewer_team_id').references(() => teams.id),
    defaultSurveyOperatorActorId: uuid('default_survey_operator_actor_id').references(
      () => actors.id,
    ),
    // #1358 (ADR-0113): who may file a VOC here. `open` = anyone not denied, `restricted` = Admin and `voc.create` holders.
    vocCreateMode: text('voc_create_mode', { enum: VOC_CREATE_MODES }).notNull().default('open'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedByActorId: uuid('archived_by_actor_id').references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    vocCreateModeCheck: check(
      'managed_systems_voc_create_mode_check',
      sql`${t.vocCreateMode} in ${checkValues(VOC_CREATE_MODES)}`,
    ),
    workspaceIdx: index('managed_systems_workspace_idx').on(t.workspaceId),
    workspaceSlugActiveUq: uniqueIndex('managed_systems_workspace_slug_active_uq')
      .on(t.workspaceId, t.slug)
      .where(sql`${t.archivedAt} is null`),
    // #1289 node i: `platform` and `space:*` are registry-owned sync keys (the startup sync writes them); every other
    // key stays free metadata. One active row per key per workspace.
    registryKeyActiveUq: uniqueIndex('managed_systems_registry_key_active_uq')
      .on(t.workspaceId, t.externalKey)
      .where(
        sql`${t.archivedAt} is null and (${t.externalKey} = 'platform' or ${t.externalKey} like 'space:%')`,
      ),
    defaultOwnerXorCheck: check(
      'managed_systems_default_owner_xor_check',
      sql`${t.defaultOwnerActorId} is null or ${t.defaultOwnerTeamId} is null`,
    ),

    defaultReviewerXorCheck: check(
      'managed_systems_default_reviewer_xor_check',
      sql`${t.defaultReviewerActorId} IS NULL OR ${t.defaultReviewerTeamId} IS NULL`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.analytics_areas — FO ADR-0017. Flat under exactly one Managed System;
// no parent_analytics_area_id per Slice 2 grill Q2. Two MSs may carry the
// same AA slug. Partial unique on (workspace_id, managed_system_id, slug)
// where archived_at IS NULL so slugs are reclaimable after archive.
// ─────────────────────────────────────────────────────────────────────────
export const analyticsAreas = coreSchema.table(
  'analytics_areas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    managedSystemId: uuid('managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    ownerTeamId: uuid('owner_team_id').references(() => teams.id),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedByActorId: uuid('archived_by_actor_id').references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    workspaceIdx: index('analytics_areas_workspace_idx').on(t.workspaceId),
    workspaceManagedSystemIdx: index('analytics_areas_workspace_managed_system_idx').on(
      t.workspaceId,
      t.managedSystemId,
    ),
    workspaceMsSlugActiveUq: uniqueIndex('analytics_areas_workspace_ms_slug_active_uq')
      .on(t.workspaceId, t.managedSystemId, t.slug)
      .where(sql`${t.archivedAt} is null`),
  }),
);

// ─────────────────────────────────────────────────────────────────────────
// core.entity_links — Slice 4.1 tracer. Canonical polymorphic relationship
// table; registered tuples are enforced by entity_links_tuple_check.
// ─────────────────────────────────────────────────────────────────────────
export const entityLinks = coreSchema.table(
  'entity_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    relationType: text('relation_type').notNull(),
    visibility: text('visibility', { enum: ENTITY_LINK_VISIBILITIES }).notNull().default('internal_only'),
    status: text('status', { enum: ENTITY_LINK_STATUSES }).notNull().default('active'),
    // ADR-0123: NULL only for the registered no-Managed-System tuples (entity_links_managed_system_check).
    managedSystemId: uuid('managed_system_id').references(() => managedSystems.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    detachedBy: uuid('detached_by').references(() => actors.id),
    detachReason: text('detach_reason'),
    detachedAt: timestamp('detached_at', { withTimezone: true }),
  },
  (t) => ({
    tupleCheck: check(
      'entity_links_tuple_check',
      sql`(${t.sourceType}, ${t.targetType}, ${t.relationType}) in (('voc','voc','related_to'), ('voc','finding','created_finding'), ('voc','finding','evidence_of'), ('voc_cluster','finding','created_finding'), ('voc_cluster','finding','evidence_of'), ('finding','task_request','requested_task'), ('task_request','task','converted_to'), ('finding','task','requested_task'), ('voc','task','evidence_of'), ('voc','task_request','requested_task'), ('voc_cluster','task_request','requested_task'), ('survey_response','finding','generated_finding'), ('survey_response','finding','evidence_of'), ('manual_validation_attachment','validation_round','evidence_of'), ('survey','task','measures_outcome_of'))`,
    ),
    // ADR-0123: a registered no-Managed-System tuple carries NULL, every other tuple requires a Managed System.
    managedSystemCheck: check(
      'entity_links_managed_system_check',
      sql`((${t.sourceType}, ${t.targetType}, ${t.relationType}) in (('manual_validation_attachment','validation_round','evidence_of'))) = (${t.managedSystemId} is null)`,
    ),
    visibilityCheck: check(
      'entity_links_visibility_check',
      sql`${t.visibility} in ${checkValues(ENTITY_LINK_VISIBILITIES)}`,
    ),
    statusCheck: check(
      'entity_links_status_check',
      sql`${t.status} in ${checkValues(ENTITY_LINK_STATUSES)}`,
    ),
    notSelfCheck: check(
      'entity_links_not_self_check',
      sql`not (${t.sourceType} = ${t.targetType} and ${t.sourceId} = ${t.targetId})`,
    ),
    activeUniqueIdx: uniqueIndex('entity_links_active_unique_idx')
      .on(t.workspaceId, t.sourceType, t.sourceId, t.targetType, t.targetId, t.relationType)
      .where(sql`${t.status} = ${stateLiteral<EntityLinkStatus>('active')}`),
    activeSourceIdx: index('entity_links_active_source_idx')
      .on(t.workspaceId, t.sourceType, t.sourceId)
      .where(sql`${t.status} = ${stateLiteral<EntityLinkStatus>('active')}`),
    activeTargetIdx: index('entity_links_active_target_idx')
      .on(t.workspaceId, t.targetType, t.targetId)
      .where(sql`${t.status} = ${stateLiteral<EntityLinkStatus>('active')}`),
    workspaceMsStatusIdx: index('entity_links_workspace_ms_status_idx').on(
      t.workspaceId,
      t.managedSystemId,
      t.status,
    ),
    workspaceRelationIdx: index('entity_links_workspace_relation_idx').on(
      t.workspaceId,
      t.relationType,
    ),
  }),
);

// FO ADR-0064: keep the table mapping canonical for FKs/operator history.
// Application SQL uses this separately owned, simple updatable projection.
export const entityLinksApp = coreSchema
  .view('entity_links_app')
  .with({ securityBarrier: true, checkOption: 'cascaded' })
  .as((qb) =>
    qb
      .select({
        id: entityLinks.id,
        workspaceId: entityLinks.workspaceId,
        sourceType: entityLinks.sourceType,
        sourceId: entityLinks.sourceId,
        targetType: entityLinks.targetType,
        targetId: entityLinks.targetId,
        relationType: entityLinks.relationType,
        visibility: entityLinks.visibility,
        status: entityLinks.status,
        managedSystemId: entityLinks.managedSystemId,
        createdBy: entityLinks.createdBy,
        createdAt: entityLinks.createdAt,
        updatedAt: entityLinks.updatedAt,
        detachedBy: entityLinks.detachedBy,
        detachReason: entityLinks.detachReason,
        detachedAt: entityLinks.detachedAt,
      })
      .from(entityLinks)
      .where(sql`${entityLinks.sourceType} <> 'survey_response'
    AND ${entityLinks.targetType} <> 'survey_response'`),
  );

export const idempotencyKeys = coreSchema.table(
  'idempotency_keys',
  {
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    key: uuid('key').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status').notNull(),
    responseBody: jsonb('response_body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.actorId, t.key] }),
    createdAtIdx: index('idempotency_keys_created_at_idx').on(t.createdAt),
  }),
);

// Safe, transaction-owned diagnostic inputs; never candidate or private source IDs.
export const responsibilityDefaultFailures = coreSchema.table(
  'responsibility_default_failures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    managedSystemId: uuid('managed_system_id')
      .notNull()
      .references(() => managedSystems.id),
    workflow: text('workflow', { enum: RESPONSIBILITY_DEFAULT_WORKFLOWS }).notNull(),
    responsibility: text('responsibility', { enum: RESPONSIBILITY_DEFAULT_ROLES }).notNull(),
    rule: text('rule', { enum: RESPONSIBILITY_DEFAULT_RULES }).notNull(),
    category: text('category', { enum: RESPONSIBILITY_DEFAULT_FAILURE_CATEGORIES }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    workspaceSystemCreatedIdx: index(
      'responsibility_default_failures_workspace_system_created_idx',
    ).on(t.workspaceId, t.managedSystemId, t.createdAt),
    workflowCheck: check(
      'responsibility_default_failures_workflow_check',
      sql`${t.workflow} IN ${checkValues(RESPONSIBILITY_DEFAULT_WORKFLOWS)}`,
    ),
    responsibilityCheck: check(
      'responsibility_default_failures_responsibility_check',
      sql`${t.responsibility} IN ${checkValues(RESPONSIBILITY_DEFAULT_ROLES)}`,
    ),
    ruleCheck: check(
      'responsibility_default_failures_rule_check',
      sql`${t.rule} IN ${checkValues(RESPONSIBILITY_DEFAULT_RULES)}`,
    ),
    categoryCheck: check(
      'responsibility_default_failures_category_check',
      sql`${t.category} IN ${checkValues(RESPONSIBILITY_DEFAULT_FAILURE_CATEGORIES)}`,
    ),
  }),
);
