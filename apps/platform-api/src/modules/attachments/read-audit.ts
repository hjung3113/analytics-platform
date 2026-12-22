import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { CORE_AUDIT_EVENTS, createAuditService } from '../core/audit/index.js';
import type { AttachmentParentKind, AttachmentReadInput } from './parent-kinds.js';

// The one writer of the `attachment_read` audit row (ATT-12), used by parent reader hooks and worker lease admission.
// The body-free shape records IDs, the way of reading and any requested row window (ATT-04).

const audit = createAuditService(CORE_AUDIT_EVENTS);

/** Records a read in the caller's admission transaction, or commits it before returning. */
export async function recordAttachmentRead(
  db: Db,
  parentKind: Exclude<AttachmentParentKind, 'voc'>,
  input: AttachmentReadInput,
): Promise<void> {
  if (!input.row.parent_id) throw new HttpError('permission.denied', 'attachment not accessible to caller');
  if (input.tx) return appendAttachmentRead(input.tx, parentKind, input);
  // Commit the audit even if the transfer then fails.
  await db.transaction(own => appendAttachmentRead(own, parentKind, input));
}

export async function appendAttachmentRead(
  tx: Tx,
  parentKind: Exclude<AttachmentParentKind, 'voc'>,
  { actor, attachmentId, row, via, window, signal }: Omit<AttachmentReadInput, 'actor'> & {
    actor: Pick<AttachmentReadInput['actor'], 'actor_id' | 'workspace_id'>;
  },
): Promise<void> {
  if (!row.parent_id) throw new HttpError('permission.denied', 'attachment not accessible to caller');
  signal?.throwIfAborted();
  await audit.record(tx, {
    workspace_id: actor.workspace_id,
    actor_id: actor.actor_id,
    event_type: 'attachment_read',
    subject_type: 'attachment',
    subject_id: attachmentId,
    summary: 'attachment read',
    detail: { attachment_id: attachmentId, parent_kind: parentKind, parent_id: row.parent_id, via, ...(window ? { window } : {}) },
  });
  signal?.throwIfAborted();
}
