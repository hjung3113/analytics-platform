// Person-attached log evidence files of a validation issue (#3807 b, ADR-0182). The link itself is the Attachments
// module's (`linkAttachments`, parent kind `validation_issue`); this module owns the issue's record of it.
import { sql } from 'drizzle-orm';
import { validationIssueAttachmentEvents } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { HttpError } from '../../../lib/errors.js';
import { LinkAttachmentsRejected, linkAttachments } from '../../attachments/index.js';
import type { Viewer } from '../../log-knowledge/index.js';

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
