import type { Db } from '../../db/client.js';
import { HttpError } from '../../lib/errors.js';
import { createAuditService } from '../core/audit/audit-service.js';
import type { AttachmentParentKind, AttachmentReadInput } from './parent-kinds.js';

// The one writer of the `attachment_read` audit row (ATT-12): a parent reader's `recordRead` hook calls it, so every kind
// that audits its reads writes the same body-free shape (ids, the way of reading and a preview's requested row window; never the file name, a sheet name or a cell, ATT-04).

const audit = createAuditService();

/** Records one read of a linked attachment in its own transaction, committed before any byte is served. */
export async function recordAttachmentRead(
  db: Db,
  parentKind: Exclude<AttachmentParentKind, 'voc'>,
  { actor, attachmentId, row, via, window, signal }: AttachmentReadInput,
): Promise<void> {
  if (!row.parent_id) throw new HttpError('permission.denied', 'attachment not accessible to caller');
  // Its own transaction: a read is recorded even if the transfer then fails.
  await db.transaction(async (own) => {
    signal?.throwIfAborted();
    await audit.record(own, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: 'attachment_read',
      subject_type: 'attachment',
      subject_id: attachmentId,
      summary: 'attachment read',
      detail: { attachment_id: attachmentId, parent_kind: parentKind, parent_id: row.parent_id, via, ...(window ? { window } : {}) },
    });
    signal?.throwIfAborted();
  });
}
