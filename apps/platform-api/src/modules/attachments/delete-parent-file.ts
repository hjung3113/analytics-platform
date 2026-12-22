import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import type { AuditService } from '../core/audit/audit-service.js';
import { reasonNamesFile } from '../../lib/input/file-delete-reason.js';
import type { AttachmentParentKind } from './parent-kinds.js';
import { eraseLinkedAttachment, type EraseLinkedAttachmentInput } from './repo.js';

type DeleteInput = Omit<EraseLinkedAttachmentInput, 'parentKind'> & {
  parentKind: Exclude<AttachmentParentKind, 'voc' | 'validation_round'>;
  reason: string;
};

/** The delete event the parent's product records, through its own audit service. */
interface DeleteAudit<E extends string> {
  service: AuditService<E>;
  event: E;
  summary: string;
}

/**
 * On the authorized parent's transaction and lock, archive the file, request byte erasure, append the parent's
 * history and audit the delete. A reason that names the file aborts the transaction. Each parent writes its own history.
 */
export async function deleteParentFile<E extends string>(
  tx: Tx, input: DeleteInput, audit: DeleteAudit<E>, writeHistory: (attachmentId: string) => Promise<string>,
): Promise<{ eventId: string; attachmentId: string } | null> {
  const file = await eraseLinkedAttachment(tx, input);
  if (!file) return null;
  if (reasonNamesFile(input.reason, file.name)) {
    throw new HttpError('validation.failed', 'validation record refused', {
      fields: [{ path: ['reason'], code: 'contains_file_name' }],
    });
  }
  const eventId = await writeHistory(file.id);
  await audit.service.record(tx, {
    workspace_id: input.workspaceId,
    actor_id: input.actorId,
    event_type: audit.event,
    subject_type: input.parentKind === 'validation_round_log' ? 'validation_round' : input.parentKind,
    subject_id: input.parentId,
    summary: audit.summary,
    detail: { attachmentId: file.id, eventId },
  });
  return { eventId, attachmentId: file.id };
}
