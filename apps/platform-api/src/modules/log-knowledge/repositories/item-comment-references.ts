// Row citations of a 지식 Item comment (#3808 f, the 지식 Item side of #3807 d): the write-time file judgment, the insert
// and the read payload. The input shape is `lib/input/row-references.ts`; the comment insert and the audit stay in
// `item-comment-actions.ts`.
import type { RowReference } from '@ap/contract-schemas/row-reference';
import { type SQL, sql } from 'drizzle-orm';

import { itemCommentReferences } from '../../../db/schema/knowledge.js';
import type { Tx } from '../../../db/tx.js';
import type { ParsedRowReference } from '../../../lib/input/row-references.js';
import { attachmentArchivedSql } from '../../attachments/index.js';
import type { FieldError } from '../../menu-dispatch/types.js';
import type { Viewer } from './access-visibility.js';
import { activeItemFileHashes } from './item-attachments.js';

/**
 * One field error per citation whose file is not an active file of this Item (`attachmentId: not_found`, the same answer
 * for another Item's file, an unlinked upload, an archived file or an unknown id) or whose hash is not the stored one
 * (`sha256: mismatch`). The caller runs it under the Item's share lock (LKN-04) and refuses before anything is written.
 */
export async function itemCitationErrors(tx: Tx, viewer: Viewer, itemId: string, refs: readonly RowReference[]): Promise<FieldError[]> {
  if (refs.length === 0) return [];
  const stored = await activeItemFileHashes(tx, viewer.workspaceId, itemId);
  return refs.flatMap((ref, i): FieldError[] => {
    if (!stored.has(ref.attachmentId)) return [{ path: ['references', String(i), 'attachmentId'], code: 'not_found' }];
    return stored.get(ref.attachmentId) === ref.sha256 ? [] : [{ path: ['references', String(i), 'sha256'], code: 'mismatch' }];
  });
}

/** Stores the citations of a just-inserted comment in the given order (`ordinal` 1..n), on the comment's transaction. */
export async function insertItemCommentReferences(
  tx: Tx,
  viewer: Viewer,
  comment: { id: string; itemId: string },
  refs: readonly ParsedRowReference[],
): Promise<void> {
  if (refs.length === 0) return;
  await tx.insert(itemCommentReferences).values(refs.map((ref, i) => ({
    workspaceId: viewer.workspaceId,
    itemId: comment.itemId,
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
 * The `references` of a comment row aliased `comment`, in ordinal order, each with `fileName` and `deleted`: a cited file
 * that is no longer active (archived) reads `deleted: true` and is not named, as an Item's evidence row of it reads.
 */
export const itemCommentReferencesSql = (comment: SQL) => sql`coalesce((select jsonb_agg(jsonb_build_object(
    'attachmentId', r.attachment_id, 'sha256', r.sha256, 'sheet', r.sheet, 'rowFrom', r.row_from, 'rowTo', r.row_to,
    'delimiter', r.delimiter, 'fileName', case when f.deleted then null else a.name end, 'deleted', f.deleted) order by r.ordinal)
  from knowledge.item_comment_reference r
  join voc.voc_attachments a on a.id = r.attachment_id
  cross join lateral (select ${attachmentArchivedSql(sql`a`)} as deleted) f
  where r.workspace_id = ${comment}.workspace_id and r.comment_id = ${comment}.id), '[]'::jsonb)`;
