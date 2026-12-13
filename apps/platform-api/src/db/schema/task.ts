import {
  MILESTONE_STATUSES,
  TASK_COMMENT_KINDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskCommentKind,
  type TaskStatus,
} from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { checkValues, stateLiteral } from './check-values.js';
import { actors, analyticsAreas, managedSystems, teams, workspaces } from './core.js';
import { taskRequests } from './task-request.js';

export const taskSchema = pgSchema('task');

export const milestones = taskSchema.table(
  'milestones',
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
    why: text('why').notNull(),
    // FO ADR-0050: closed set planning | in_progress | blocked | released.
    status: text('status', { enum: MILESTONE_STATUSES }).notNull().default('planning'),
    ownerActorId: uuid('owner_actor_id')
      .notNull()
      .references(() => actors.id),
    analyticsAreaId: uuid('analytics_area_id').references(() => analyticsAreas.id),
    startDate: date('start_date').notNull(),
    targetDate: date('target_date').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    workspaceDisplayUq: uniqueIndex('milestones_workspace_display_id_uq').on(
      t.workspaceId,
      t.displayId,
    ),
    workspaceStatusIdx: index('milestones_workspace_status_idx').on(t.workspaceId, t.status),
    workspaceManagedSystemIdx: index('milestones_workspace_managed_system_idx').on(
      t.workspaceId,
      t.primaryManagedSystemId,
    ),
    statusCheck: check(
      'milestones_status_check',
      sql`${t.status} in ${checkValues(MILESTONE_STATUSES)}`,
    ),
  }),
);

export const tasks = taskSchema.table(
  'tasks',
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
    status: text('status', { enum: TASK_STATUSES }).notNull().default('backlog'),
    priority: text('priority', { enum: TASK_PRIORITIES }).notNull().default('medium'),
    assigneeActorId: uuid('assignee_actor_id').references(() => actors.id),
    assigneeTeamId: uuid('assignee_team_id').references(() => teams.id),
    dueDate: date('due_date'),
    milestoneId: uuid('milestone_id').references(() => milestones.id, {
      onDelete: 'restrict',
    }),
    analyticsAreaId: uuid('analytics_area_id').references(() => analyticsAreas.id),
    sourceTaskRequestId: uuid('source_task_request_id').references(() => taskRequests.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => actors.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    responsibilityXorCheck: check(
      'tasks_responsibility_xor_check',
      sql`${t.assigneeActorId} IS NULL OR ${t.assigneeTeamId} IS NULL`,
    ),
    recoveryReleasedIdx: index('tasks_recovery_released_idx')
      .on(t.workspaceId, t.primaryManagedSystemId, t.id)
      .where(sql`${t.status} = ${stateLiteral<TaskStatus>('released')}`),
    workspaceDisplayUq: uniqueIndex('tasks_workspace_display_id_uq').on(t.workspaceId, t.displayId),
    workspaceStatusIdx: index('tasks_workspace_status_idx').on(t.workspaceId, t.status),
    workspaceManagedSystemIdx: index('tasks_workspace_managed_system_idx').on(
      t.workspaceId,
      t.primaryManagedSystemId,
    ),
    workspaceAssigneeIdx: index('tasks_workspace_assignee_idx').on(
      t.workspaceId,
      t.assigneeActorId,
    ),
    // 0084 (#1266 b5a): keyset list order (updated_at DESC, id DESC).
    workspaceUpdatedIdx: index('tasks_workspace_updated_idx').on(
      t.workspaceId,
      t.updatedAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    // 0049 (#514 A2): partial index mirroring tasks_milestone_id_idx.
    milestoneIdIdx: index('tasks_milestone_id_idx')
      .on(t.milestoneId)
      .where(sql`${t.milestoneId} is not null`),
    statusCheck: check(
      'tasks_status_check',
      sql`${t.status} in ${checkValues(TASK_STATUSES)}`,
    ),
    priorityCheck: check(
      'tasks_priority_check',
      sql`${t.priority} in ${checkValues(TASK_PRIORITIES)}`,
    ),
  }),
);

export const taskComments = taskSchema.table(
  'task_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id),
    kind: text('kind', { enum: TASK_COMMENT_KINDS }).notNull().default('note'),
    fromStatus: text('from_status', { enum: TASK_STATUSES }),
    toStatus: text('to_status', { enum: TASK_STATUSES }),
    bodyRichContent: jsonb('body_rich_content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    taskCreatedIdx: index('task_comments_task_created_idx').on(
      t.taskId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    kindCheck: check('task_comments_kind_check', sql`${t.kind} in ${checkValues(TASK_COMMENT_KINDS)}`),
    statusPairCheck: check(
      'task_comments_status_pair_check',
      sql`(
        (${t.kind} = ${stateLiteral<TaskCommentKind>('note')} and ${t.fromStatus} is null and ${t.toStatus} is null)
        or (
          ${t.kind} = ${stateLiteral<TaskCommentKind>('status_change')}
          and ${t.fromStatus} in ${checkValues(TASK_STATUSES)}
          and ${t.toStatus} in ${checkValues(TASK_STATUSES)}
        )
      )`,
    ),
  }),
);
