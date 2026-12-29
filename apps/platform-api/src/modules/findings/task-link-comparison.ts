import type { EntityLinkStatus } from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { stateLiteral } from '../../db/schema/check-values.js';

/** How a Finding's `linked_task_id` stands against its active `requested_task` links to Tasks. */
export const FINDING_TASK_LINK_CLASSES = [
  'no_field_no_link',
  'no_field_active_link',
  'field_no_active_link',
  'field_not_linked_other_active',
  'field_is_only_link',
  'field_is_one_of_several',
] as const;
export type FindingTaskLinkClass = (typeof FINDING_TASK_LINK_CLASSES)[number];

export interface FindingTaskLinkCounts {
  findings: number;
  with_past_links: number;
  field_is_oldest_link: number;
  field_is_newest_link: number;
  /** Two active links share a creation time, so only their ids order them. */
  with_same_time_links: number;
}

export interface FindingTaskLinkComparison {
  classes: Record<FindingTaskLinkClass, FindingTaskLinkCounts>;
  links: Partial<Record<EntityLinkStatus, number>>;
}

/**
 * Read-only and counts only: is the linked Task of each Finding decided by its active links alone?
 * Null when the workspace is not in this database, so that zeros always mean a compared workspace.
 */
export async function compareFindingTaskLinks(
  db: Db,
  workspaceId: string,
): Promise<FindingTaskLinkComparison | null> {
  const active = stateLiteral<EntityLinkStatus>('active');
  const taskLinks = sql`SELECT source_id, target_id, status, created_at, id
      FROM core.entity_links_app
     WHERE workspace_id = ${workspaceId}::uuid AND source_type = 'finding'
       AND target_type = 'task' AND relation_type = 'requested_task'`;
  return db.transaction(
    async (tx) => {
      const workspace = await tx.execute(
        sql`SELECT 1 FROM core.workspaces WHERE id = ${workspaceId}::uuid`,
      );
      if (workspace.rows.length === 0) return null;
      const classes = await tx.execute<
        { class: FindingTaskLinkClass } & FindingTaskLinkCounts & Record<string, unknown>
      >(sql`
        WITH links AS (
          SELECT source_id AS finding_id,
                 array_agg(target_id ORDER BY created_at, id) FILTER (WHERE status = ${active}) AS active_tasks,
                 count(*) FILTER (WHERE status <> ${active}) AS past_links,
                 count(*) FILTER (WHERE status = ${active})
                   > count(DISTINCT created_at) FILTER (WHERE status = ${active}) AS same_time
            FROM (${taskLinks}) l
           GROUP BY source_id
        ), judged AS (
          SELECT CASE
                   WHEN f.linked_task_id IS NULL AND l.active_tasks IS NULL THEN 'no_field_no_link'
                   WHEN f.linked_task_id IS NULL THEN 'no_field_active_link'
                   WHEN l.active_tasks IS NULL THEN 'field_no_active_link'
                   WHEN f.linked_task_id <> ALL (l.active_tasks) THEN 'field_not_linked_other_active'
                   WHEN cardinality(l.active_tasks) = 1 THEN 'field_is_only_link'
                   ELSE 'field_is_one_of_several'
                 END AS class,
                 coalesce(l.past_links, 0) > 0 AS has_past,
                 f.linked_task_id = l.active_tasks[1] AS is_oldest,
                 f.linked_task_id = l.active_tasks[cardinality(l.active_tasks)] AS is_newest,
                 coalesce(l.same_time, false) AS same_time
            FROM finding.findings f
            LEFT JOIN links l ON l.finding_id = f.id
           WHERE f.workspace_id = ${workspaceId}::uuid
        )
        SELECT class,
               count(*)::int AS findings,
               count(*) FILTER (WHERE has_past)::int AS with_past_links,
               count(*) FILTER (WHERE is_oldest)::int AS field_is_oldest_link,
               count(*) FILTER (WHERE is_newest)::int AS field_is_newest_link,
               count(*) FILTER (WHERE same_time)::int AS with_same_time_links
          FROM judged GROUP BY class`);
      const links = await tx.execute<{ status: EntityLinkStatus; links: number }>(
        sql`SELECT status, count(*)::int AS links FROM (${taskLinks}) l GROUP BY status ORDER BY status`,
      );
      const counted = new Map(classes.rows.map(({ class: name, ...counts }) => [name, counts]));
      const none: FindingTaskLinkCounts = {
        findings: 0,
        with_past_links: 0,
        field_is_oldest_link: 0,
        field_is_newest_link: 0,
        with_same_time_links: 0,
      };
      return {
        classes: Object.fromEntries(
          FINDING_TASK_LINK_CLASSES.map((name) => [name, counted.get(name) ?? none]),
        ) as FindingTaskLinkComparison['classes'],
        links: Object.fromEntries(links.rows.map((row) => [row.status, row.links])),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
