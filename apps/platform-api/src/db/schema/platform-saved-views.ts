import { savedViewSchema, viewVisibilitySchema } from '@ap/contract-schemas';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { checkValues, stateLiteral } from './check-values.js';
import { actors, workspaces } from './core.js';
import { platformSchema } from './platform.js';

const [customGroup, conditionSet, menuView] = savedViewSchema.options;
const SAVED_VIEW_KINDS = [conditionSet.shape.kind.value, menuView.shape.kind.value, customGroup.shape.kind.value] as const;
type SavedViewApproval = (typeof menuView.shape.approval.options)[number];
// Zod 4 exposes the closed enum's options as an array. Drizzle needs a nonempty tuple.
const SAVED_VIEW_APPROVALS = menuView.shape.approval.options as [SavedViewApproval, ...SavedViewApproval[]];
const [privateView, peopleView, groupsView, officialView] = viewVisibilitySchema.options;
const SAVED_VIEW_VISIBILITIES = [privateView.shape.kind.value, peopleView.shape.kind.value, groupsView.shape.kind.value, officialView.shape.kind.value] as const;

type SavedViewKind = (typeof SAVED_VIEW_KINDS)[number];

// Platform saved views (#1105, ADR-0099). Object ACL only: nothing here grants menu or Scope access. Every
// row carries `workspace_id` and every query filters on it. The `content` column holds the approved/current
// body (context, page, chartOptions, layout, panels, menuSchemaVersion, optional tables); `pending` holds an official copy's
// proposed change (name + body + approval state) apart from it, so readers keep the approved copy.
export const platformSavedViews = platformSchema.table(
  'saved_views',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => actors.id),
    kind: text('kind', { enum: SAVED_VIEW_KINDS }).notNull(),
    // null for a condition set or custom group
    menuId: text('menu_id'),
    myMenu: boolean('my_menu').notNull().default(false),
    name: text('name').notNull(),
    content: jsonb('content').notNull(),
    version: integer('version').notNull().default(1),
    // epoch ms: the port's `updatedAt`
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
    visibilityKind: text('visibility_kind', { enum: SAVED_VIEW_VISIBILITIES }).notNull().default('private'),
    approval: text('approval', { enum: SAVED_VIEW_APPROVALS }).notNull().default('none'),
    approvalNote: text('approval_note'),
    pending: jsonb('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    listIdx: index('saved_views_list_idx').on(t.workspaceId, t.menuId),
    ownerIdx: index('saved_views_owner_idx').on(t.workspaceId, t.ownerId),
    kindCheck: check('saved_views_kind_check', sql`${t.kind} in ${checkValues(SAVED_VIEW_KINDS, ', ')}`),
    menuCheck: check(
      'saved_views_menu_check',
      sql`(${t.kind} = ${stateLiteral<SavedViewKind>('menu-view')}) = (${t.menuId} is not null)`,
    ),
    visibilityCheck: check(
      'saved_views_visibility_check',
      sql`${t.visibilityKind} in ${checkValues(SAVED_VIEW_VISIBILITIES, ', ')}`,
    ),
    approvalCheck: check(
      'saved_views_approval_check',
      sql`${t.approval} in ${checkValues(SAVED_VIEW_APPROVALS, ', ')}`,
    ),
  }),
);

export const savedViewPeople = platformSchema.table(
  'saved_view_people',
  {
    viewId: uuid('view_id')
      .notNull()
      .references(() => platformSavedViews.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
  },
  (t) => ({ pk: primaryKey({ columns: [t.viewId, t.actorId] }) }),
);

export const savedViewGroups = platformSchema.table(
  'saved_view_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ workspaceIdx: index('saved_view_groups_workspace_idx').on(t.workspaceId) }),
);

// A person may be a member, a manager, or both; a row with neither is deleted.
export const savedViewGroupMembers = platformSchema.table(
  'saved_view_group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => savedViewGroups.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    isMember: boolean('is_member').notNull().default(true),
    isManager: boolean('is_manager').notNull().default(false),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.groupId, t.actorId] }),
    actorIdx: index('saved_view_group_members_actor_idx').on(t.actorId),
    anyCheck: check('saved_view_group_members_any_check', sql`${t.isMember} or ${t.isManager}`),
  }),
);

export const savedViewGroupShares = platformSchema.table(
  'saved_view_group_shares',
  {
    viewId: uuid('view_id')
      .notNull()
      .references(() => platformSavedViews.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id')
      .notNull()
      .references(() => savedViewGroups.id, { onDelete: 'cascade' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.viewId, t.groupId] }) }),
);

// One personal default per actor and menu. `menu_key` is '' for condition sets (a menu id is never empty).
export const savedViewDefaults = platformSchema.table(
  'saved_view_defaults',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    menuKey: text('menu_key').notNull(),
    viewId: uuid('view_id')
      .notNull()
      .references(() => platformSavedViews.id, { onDelete: 'cascade' }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.actorId, t.menuKey] }) }),
);

// Tombstones retain the stored columns without references to live rows.
export const savedViewDeletions = platformSchema.table('saved_view_deletions', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  ownerId: uuid('owner_id').notNull(),
  kind: text('kind', { enum: SAVED_VIEW_KINDS }).notNull(),
  menuId: text('menu_id'),
  myMenu: boolean('my_menu').notNull().default(false),
  name: text('name').notNull(),
  content: jsonb('content').notNull(),
  version: integer('version').notNull().default(1),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  visibilityKind: text('visibility_kind', { enum: SAVED_VIEW_VISIBILITIES }).notNull().default('private'),
  approval: text('approval', { enum: SAVED_VIEW_APPROVALS }).notNull().default('none'),
  approvalNote: text('approval_note'),
  pending: jsonb('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull(),
  deletedBy: uuid('deleted_by').notNull(),
});

export const savedViewDeletionPeople = platformSchema.table(
  'saved_view_deletion_people',
  {
    viewId: uuid('view_id').notNull(),
    actorId: uuid('actor_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewId, t.actorId] })],
);

export const savedViewDeletionGroupShares = platformSchema.table(
  'saved_view_deletion_group_shares',
  {
    viewId: uuid('view_id').notNull(),
    groupId: uuid('group_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.viewId, t.groupId] })],
);

export const savedViewDeletionDefaults = platformSchema.table(
  'saved_view_deletion_defaults',
  {
    viewId: uuid('view_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    menuKey: text('menu_key').notNull(),
  },
  // Different deleted views can retain the same default slot.
  (t) => [primaryKey({ name: 'saved_view_deletion_defaults_pkey', columns: [t.viewId, t.workspaceId, t.actorId, t.menuKey] })],
);

// Import mapping and tombstones. `view_id` has no foreign key: after the view is removed the row stays, so a
// retry of the same import answers with the committed id and never re-creates the view.
export const savedViewImports = platformSchema.table(
  'saved_view_imports',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    importToken: text('import_token').notNull(),
    legacyKey: text('legacy_key').notNull(),
    contentHash: text('content_hash').notNull(),
    viewId: uuid('view_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workspaceId, t.actorId, t.importToken, t.legacyKey] }),
    viewUq: uniqueIndex('saved_view_imports_view_uq').on(t.viewId),
  }),
);
