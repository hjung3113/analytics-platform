// #3809 d: the 사람 등록 항목 (validation issue) that carries the discussion of one VF item. Insert-only; a link's issue id is
// shown only to a viewer who can see the linked issue (`issueVisibleSql`, the rule of every issue read) and its request.
// #3809 e: reads also report the link state (`none` | `visible` | `hidden`), so a hidden link is told apart from none.
import { sql } from 'drizzle-orm';

import type { Tx } from '../../../db/tx.js';
import type { Viewer } from '../../log-knowledge/index.js';
import { vfIssueLinkState, type VfIssueLink } from '../domain/vf-issue-link.js';
import { projectVisibleSql, requestVisibleSql } from './access-visibility.js';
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

export interface VfItemIssueLinkRead { issueLink: VfIssueLink; validationIssueId: string | null }
const UNLINKED: VfItemIssueLinkRead = { issueLink: 'none', validationIssueId: null };

/**
 * The link state of many items in one statement, keyed by `requestId` and `itemId`: the issue id only when the viewer may
 * see it, `hidden` with a null id when not, `none` for an item without a link (or a key not asked for).
 */
export async function vfItemIssueLinkStates(tx: Tx, viewer: Viewer, keys: readonly VfItemKey[]): Promise<(key: VfItemKey) => VfItemIssueLinkRead> {
  const found = new Map<string, VfItemIssueLinkRead>();
  if (keys.length > 0) {
    const { rows } = await tx.execute<{ request_id: string; item_id: string; issue_id: string; visible: boolean }>(sql`select l.request_id, l.item_id, l.issue_id,
        (${visibleIssue(viewer)} and ${requestVisibleSql(viewer, sql`l.request_id`)}) as visible
      from log_lifecycle.vf_item_issue_link l
      join unnest(${sql.param(keys.map(k => k.requestId))}::uuid[], ${sql.param(keys.map(k => k.itemId))}::text[]) as k(request_id, item_id)
        on l.request_id = k.request_id and l.item_id = k.item_id
      where l.workspace_id = ${viewer.workspaceId}::uuid`);
    for (const row of rows) {
      const visible = row.visible === true;
      found.set(keyOf({ requestId: row.request_id, itemId: row.item_id }), { issueLink: vfIssueLinkState(true, visible), validationIssueId: visible ? row.issue_id : null });
    }
  }
  return key => found.get(keyOf(key)) ?? UNLINKED;
}

/** Inserts the link; `false` when the item already has one (a lost race the caller answers as the existing link). */
export async function insertVfItemIssueLink(tx: Tx, viewer: Viewer, link: VfItemKey & { issueId: string }): Promise<boolean> {
  const { rows } = await tx.execute(sql`insert into log_lifecycle.vf_item_issue_link (workspace_id, request_id, item_id, issue_id, linker_actor_id)
    values (${viewer.workspaceId}::uuid, ${link.requestId}::uuid, ${link.itemId}, ${link.issueId}::uuid, ${viewer.actorId}::uuid)
    on conflict on constraint vf_item_issue_link_pk do nothing returning 1 as added`);
  return rows.length > 0;
}

/**
 * The request's Round and project when the request and the item in its current snapshot are visible; otherwise `null`.
 * `projectVisible` (#3809 e): the visible Round already names its project, so whether the viewer may see that project is
 * told to the caller, which refuses a write on a hidden project as `forbidden` rather than missing.
 */
export async function vfItemIssueTarget(tx: Tx, viewer: Viewer, key: VfItemKey): Promise<{ projectId: string; roundId: string; projectVisible: boolean } | null> {
  const snapshot = await currentVfReviewSnapshot(tx, viewer, key.requestId);
  const [item] = snapshot ? await vfReviewItemsById(tx, viewer, { requestId: key.requestId, verdictRevision: snapshot.verdictRevision, itemIds: [key.itemId] }) : [];
  if (!item) return null;
  return vfItemIssueRequestTarget(tx, viewer, key.requestId);
}

const visibleIssueRequest = (viewer: Viewer, requestId: string) => sql`
    from log_lifecycle.execution_request q
    join log_lifecycle.validation_round r on r.workspace_id = q.workspace_id and r.id = q.round_id
    where q.workspace_id = ${viewer.workspaceId}::uuid and q.id = ${requestId}::uuid and ${requestVisibleSql(viewer, sql`q.id`)}`;

/** The visible request and Round, independent of the current snapshot. */
export async function vfItemIssueRequestTarget(tx: Tx, viewer: Viewer, requestId: string) {
  const { rows } = await tx.execute<{ project_id: string; round_id: string; project_visible: boolean }>(sql`select r.project_id, r.id as round_id,
      ${projectVisibleSql(viewer, sql`r.project_id`)} as project_visible ${visibleIssueRequest(viewer, requestId)}`);
  const row = rows[0];
  return row ? { projectId: row.project_id, roundId: row.round_id, projectVisible: row.project_visible === true } : null;
}

/** Judge both ends on one snapshot after taking the first lock of the issue write path. */
export async function vfItemIssueReplayVisibility(tx: Tx, viewer: Viewer, requestId: string, issueIds: readonly string[]) {
  if (!await lockVfItemIssueProject(tx, viewer, requestId)) return 'missing';
  // The current project SW, request Round owner and issue Round owner can differ. A single read judges them
  // together after the wait, without holding one owner's ACL row while queuing behind another.
  const { rows } = await tx.execute<{ project_visible: boolean; issues_visible: boolean }>(sql`select
    ${projectVisibleSql(viewer, sql`r.project_id`)} as project_visible,
    not exists (select 1 from unnest(${sql.param(issueIds)}::uuid[]) as target(id) where not exists (
      select 1 from log_lifecycle.validation_issue i
      where i.workspace_id = q.workspace_id and i.project_id = r.project_id and i.id = target.id
        and ${issueVisibleSql(viewer, sql`i`)}
    )) as issues_visible
    ${visibleIssueRequest(viewer, requestId)}`);
  const row = rows[0];
  if (!row) return 'missing';
  if (!row.project_visible) return 'forbidden';
  return row.issues_visible ? 'visible' : 'missing';
}

/** Locks the parent named by the visible Round before the separate project-visibility judgment. */
export async function lockVfItemIssueProject(tx: Tx, viewer: Viewer, requestId: string): Promise<boolean> {
  const project = await tx.execute(sql`select p.id from log_lifecycle.development_project p
    where p.workspace_id = ${viewer.workspaceId}::uuid and exists (
      select 1 ${visibleIssueRequest(viewer, requestId)} and r.project_id = p.id)
    for update`);
  return project.rows.length > 0;
}
