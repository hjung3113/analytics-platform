// Person-attached log evidence files of a validation issue (#3807 b, ADR-0182). The link itself is the Attachments
// module's (`linkAttachments`, parent kind `validation_issue`); this module owns the issue's record of it.
import { type SQL, sql } from 'drizzle-orm';
import { validationIssueAttachmentEvents } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { HttpError } from '../../../lib/errors.js';
import { LinkAttachmentsRejected, eraseLinkedAttachment, linkAttachments } from '../../attachments/index.js';
import type { Viewer } from '../../log-knowledge/index.js';
import { reasonNamesFile } from '../domain/file-delete-reason.js';
import { invalid, missing } from './validation-issue-write.js';

/**
 * The file's deletion is recorded (a `deleted` event, #3807 h). Such a file is named nowhere (ATT-04: a name can hold
 * personal data), whatever the snapshot: not on its attachment entries, not on a comment's citation of it.
 */
export const issueFileDeletedSql = (workspaceId: SQL, attachmentId: SQL) => sql`exists (select 1 from log_lifecycle.validation_issue_attachment_event d
  where d.workspace_id = ${workspaceId} and d.attachment_id = ${attachmentId} and d.action = 'deleted')`;

/**
 * Links the caller's unlinked uploads to the issue and writes one `attached` event per file, all on the caller's
 * transaction: the caller has already judged that the issue is visible and that the actor holds the attach right.
 * Any refused id (not the caller's upload, already linked, archived, no hash, unknown) throws `validation.failed`
 * with `attachmentIds.<i>: invalid` and leaves it to the caller's rollback, so nothing links and no event is written.
 */
export async function attachIssueFiles(
  tx: Tx,
  viewer: Viewer,
  input: { issueId: string; attachmentIds: string[] },
): Promise<void> {
  try {
    const linked = await linkAttachments(tx, {
      attachmentIds: input.attachmentIds,
      parent: { kind: 'validation_issue', issueId: input.issueId },
      uploaderActorId: viewer.actorId,
    });
    await tx.insert(validationIssueAttachmentEvents).values(linked.map(row => ({
      workspaceId: viewer.workspaceId,
      issueId: input.issueId,
      attachmentId: row.id,
      action: 'attached',
      reason: null,
      actorId: viewer.actorId,
      createdAt: sql`clock_timestamp()`,
    })));
  } catch (err) {
    if (err instanceof LinkAttachmentsRejected) {
      throw new HttpError('validation.failed', 'attachment refused', {
        fields: [{ path: ['attachmentIds', String(err.index)], code: 'invalid' }],
      });
    }
    throw err;
  }
}

/**
 * The admin delete of one file of the issue (#3807 h), on the caller's transaction, which already holds the issue's
 * project lock (so it serialises with a comment citing the file) and has judged the admin right. Archives the row and
 * requests the erase of its bytes through the Attachments barrel, then writes the `deleted` event with the reason.
 * A file that is not an active file of this issue (unknown, another issue's, unlinked, already deleted) is
 * `not_found.record` and nothing is written; a reason holding the file's name is `reason: contains_file_name`, judged
 * here because only the row knows the name, and the caller's rollback undoes the archive. Returns the event id and the
 * stored (lowercase) attachment id.
 */
export async function deleteIssueFile(
  tx: Tx,
  viewer: Viewer,
  input: { issueId: string; attachmentId: string; reason: string },
): Promise<{ eventId: string; attachmentId: string }> {
  const file = await eraseLinkedAttachment(tx, {
    attachmentId: input.attachmentId,
    parentKind: 'validation_issue',
    parentId: input.issueId,
    actorId: viewer.actorId,
  });
  if (!file) missing();
  if (reasonNamesFile(input.reason, file.name)) invalid('reason', 'contains_file_name');
  const [event] = await tx.insert(validationIssueAttachmentEvents).values({
    workspaceId: viewer.workspaceId,
    issueId: input.issueId,
    attachmentId: file.id,
    action: 'deleted',
    reason: input.reason,
    actorId: viewer.actorId,
    createdAt: sql`clock_timestamp()`,
  }).returning({ id: validationIssueAttachmentEvents.id });
  if (!event) throw new Error('deleteIssueFile: the event insert returned no row');
  return { eventId: event.id, attachmentId: file.id };
}
