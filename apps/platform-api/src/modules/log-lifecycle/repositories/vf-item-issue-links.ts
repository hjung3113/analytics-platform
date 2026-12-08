// #3809 d: the 사람 등록 항목 (validation issue) that carries the discussion of one VF item. Insert-only; a link is shown
// only to a viewer who can see the linked issue (`issueVisibleSql`, the rule of every issue read) and its request.
import { sql } from 'drizzle-orm';

import type { Tx } from '../../../db/tx.js';
import type { Viewer } from '../../log-knowledge/index.js';
import { requestVisibleSql } from './access-visibility.js';
import { issueVisibleSql } from './validation-issue-read.js';
import { currentVfReviewSnapshot, vfReviewItemsById } from './vf-review-snapshots.js';

export interface VfItemKey { requestId: string; itemId: string }

const keyOf = ({ requestId, itemId }: VfItemKey) => `${requestId}\n${itemId}`;
const visibleIssue = (viewer: Viewer) => sql`exists (select 1 from log_lifecycle.validation_issue link_i
  where link_i.workspace_id = l.workspace_id and link_i.id = l.issue_id and ${issueVisibleSql(viewer, sql`link_i`)})`;

/** Serialises every link write of one item, taken before any row lock; the primary key stays the final judge. */
export async function lockVfItemIssueLink(tx: Tx, workspaceId: string, key: VfItemKey): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`vf_item_issue_link\n${workspaceId}\n${key.requestId}`}), hashtext(${key.itemId}))`);
}

/** The item's link whatever its visibility: `null` when there is none, `issueId: null` when the viewer cannot see the issue. */
export async function readVfItemIssueLink(tx: Tx, viewer: Viewer, key: VfItemKey): Promise<{ issueId: string | null } | null> {
  const { rows } = await tx.execute<{ issue_id: string; visible: boolean }>(sql`select l.issue_id,
      (${visibleIssue(viewer)} and ${requestVisibleSql(viewer, sql`l.request_id`)}) as visible
    from log_lifecycle.vf_item_issue_link l
    where l.workspace_id = ${viewer.workspaceId}::uuid and l.request_id = ${key.requestId}::uuid and l.item_id = ${key.itemId}`);
  const row = rows[0];
  return row ? { issueId: row.visible === true ? row.issue_id : null } : null;
}

/** Visible links of many items in one statement, keyed by `requestId` and `itemId`; an item without one is absent. */
export async function visibleVfItemIssueLinks(tx: Tx, viewer: Viewer, keys: readonly VfItemKey[]): Promise<(key: VfItemKey) => string | null> {
  const found = new Map<string, string>();
  if (keys.length > 0) {
    const { rows } = await tx.execute<{ request_id: string; item_id: string; issue_id: string }>(sql`select l.request_id, l.item_id, l.issue_id
      from log_lifecycle.vf_item_issue_link l
      join unnest(${sql.param(keys.map(k => k.requestId))}::uuid[], ${sql.param(keys.map(k => k.itemId))}::text[]) as k(request_id, item_id)
        on l.request_id = k.request_id and l.item_id = k.item_id
      where l.workspace_id = ${viewer.workspaceId}::uuid and ${visibleIssue(viewer)} and ${requestVisibleSql(viewer, sql`l.request_id`)}`);
    for (const row of rows) found.set(keyOf({ requestId: row.request_id, itemId: row.item_id }), row.issue_id);
  }
  return key => found.get(keyOf(key)) ?? null;
}

/** Inserts the link; `false` when the item already has one (a lost race the caller answers as the existing link). */
export async function insertVfItemIssueLink(tx: Tx, viewer: Viewer, link: VfItemKey & { issueId: string }): Promise<boolean> {
  const { rows } = await tx.execute(sql`insert into log_lifecycle.vf_item_issue_link (workspace_id, request_id, item_id, issue_id, linker_actor_id)
    values (${viewer.workspaceId}::uuid, ${link.requestId}::uuid, ${link.itemId}, ${link.issueId}::uuid, ${viewer.actorId}::uuid)
    on conflict on constraint vf_item_issue_link_pk do nothing returning 1 as added`);
  return rows.length > 0;
}

/** The request's Round and project when the request and the item in its current snapshot are visible; otherwise `null`. */
export async function vfItemIssueTarget(tx: Tx, viewer: Viewer, key: VfItemKey): Promise<{ projectId: string; roundId: string } | null> {
  const snapshot = await currentVfReviewSnapshot(tx, viewer, key.requestId);
  const [item] = snapshot ? await vfReviewItemsById(tx, viewer, { requestId: key.requestId, verdictRevision: snapshot.verdictRevision, itemIds: [key.itemId] }) : [];
  if (!item) return null;
  const { rows } = await tx.execute<{ project_id: string; round_id: string }>(sql`select r.project_id, r.id as round_id
    from log_lifecycle.execution_request q
    join log_lifecycle.validation_round r on r.workspace_id = q.workspace_id and r.id = q.round_id
    where q.workspace_id = ${viewer.workspaceId}::uuid and q.id = ${key.requestId}::uuid and ${requestVisibleSql(viewer, sql`q.id`)}`);
  const row = rows[0];
  return row ? { projectId: row.project_id, roundId: row.round_id } : null;
}
