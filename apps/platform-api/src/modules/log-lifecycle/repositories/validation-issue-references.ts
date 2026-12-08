// Row citations of a validation issue comment (#3807 d): the write-time file judgment, the insert and the read payload.
// The input shape is `domain/validation-issue-references.ts`; the comment insert and the audit stay in the service.
import type { RowReference } from '@ap/feature-shared';
import { type SQL, sql } from 'drizzle-orm';
import { validationIssueCommentReferences } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { HttpError } from '../../../lib/errors.js';
import type { Viewer } from '../../log-knowledge/index.js';
import { issueFileDeletedSql } from './validation-issue-attachments.js';

/**
 * Refuses, with one field error per bad citation and before anything is written, a citation whose file is not an
 * active file of this issue (no `attached` event on it, a recorded deletion, archived) — `attachmentId: not_found`,
 * the same answer for another issue's file, an unlinked upload or an unknown id — or whose hash is not the stored one
 * (`sha256: mismatch`). Runs under the issue's project lock, which a file deletion of the issue also takes.
 */
export async function assertCitableFiles(tx: Tx, viewer: Viewer, issueId: string, refs: readonly RowReference[]): Promise<void> {
  if (refs.length === 0) return;
  const ids = [...new Set(refs.map(ref => ref.attachmentId))];
  const { rows } = await tx.execute<{ id: string; sha256: string }>(sql`select a.id, a.sha256 from voc.voc_attachments a
    where a.id = any(${sql.param(ids)}::uuid[]) and a.archived_at is null
    and exists (select 1 from log_lifecycle.validation_issue_attachment_event e where e.workspace_id = ${viewer.workspaceId}::uuid
      and e.issue_id = ${issueId}::uuid and e.attachment_id = a.id and e.action = 'attached')
    and not ${issueFileDeletedSql(sql`${viewer.workspaceId}::uuid`, sql`a.id`)}`);
  const stored = new Map(rows.map(row => [row.id, row.sha256]));
  const fields = refs.flatMap((ref, i) => {
    const sha256 = stored.get(ref.attachmentId);
    if (sha256 === undefined) return [{ path: ['references', String(i), 'attachmentId'], code: 'not_found' }];
    return sha256 === ref.sha256 ? [] : [{ path: ['references', String(i), 'sha256'], code: 'mismatch' }];
  });
  if (fields.length) throw new HttpError('validation.failed', 'row reference refused', { fields });
}

/** Stores the citations of a just-inserted comment in the given order (`ordinal` 1..n), on the comment's transaction. */
export async function insertCommentReferences(tx: Tx, viewer: Viewer, comment: { id: string; issueId: string }, refs: readonly RowReference[]): Promise<void> {
  if (refs.length === 0) return;
  await tx.insert(validationIssueCommentReferences).values(refs.map((ref, i) => ({
    workspaceId: viewer.workspaceId,
    issueId: comment.issueId,
    commentId: comment.id,
    ordinal: i + 1,
    attachmentId: ref.attachmentId,
    sha256: ref.sha256,
    sheet: ref.sheet,
    rowFrom: ref.rowFrom,
    rowTo: ref.rowTo,
    delimiter: ref.delimiter,
  })));
}

/**
 * The `references` of a comment row aliased `comment`, in ordinal order, each with `fileName` and `deleted`: a file
 * whose deletion is recorded reads `deleted: true` and is not named, by the same rule as its attachment entries.
 */
export const commentReferencesSql = (comment: SQL) => sql`coalesce((select jsonb_agg(jsonb_build_object(
    'attachmentId', r.attachment_id, 'sha256', r.sha256, 'sheet', r.sheet, 'rowFrom', r.row_from, 'rowTo', r.row_to,
    'delimiter', r.delimiter, 'fileName', case when f.deleted then null else a.name end, 'deleted', f.deleted) order by r.ordinal)
  from log_lifecycle.validation_issue_comment_reference r
  join voc.voc_attachments a on a.id = r.attachment_id
  cross join lateral (select ${issueFileDeletedSql(sql`r.workspace_id`, sql`r.attachment_id`)} as deleted) f
  where r.workspace_id = ${comment}.workspace_id and r.comment_id = ${comment}.id), '[]'::jsonb)`;
