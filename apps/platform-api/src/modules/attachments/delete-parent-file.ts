import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { reasonNamesFile } from '../../lib/input/file-delete-reason.js';
import { eraseLinkedAttachment, type EraseLinkedAttachmentInput } from './repo.js';

const audit = createAuditService();
const auditByParent = {
  validation_issue: { eventType: 'lifecycle.validation_issue.file_deleted', summary: 'validation issue file deleted' },
  validation_round_log: { eventType: 'lifecycle.round.log_file_deleted', summary: 'received Round log archive deleted' },
  development_project: { eventType: 'lifecycle.project.material_deleted', summary: 'development project material deleted' },
  knowledge_item: { eventType: 'knowledge.item.file_deleted', summary: 'Knowledge Item file deleted' },
} as const;

type DeleteInput = Omit<EraseLinkedAttachmentInput, 'parentKind'> & {
  parentKind: keyof typeof auditByParent;
  reason: string;
};

/**
 * On the authorized parent's transaction and lock, archive the file, request byte erasure, append the parent's
 * history and audit the delete. A reason that names the file aborts the transaction. Each parent writes its own history.
 */
export async function deleteParentFile(
  tx: Tx, input: DeleteInput, writeHistory: (attachmentId: string) => Promise<string>,
): Promise<{ eventId: string; attachmentId: string } | null> {
  const file = await eraseLinkedAttachment(tx, input);
  if (!file) return null;
  if (reasonNamesFile(input.reason, file.name)) {
    throw new HttpError('validation.failed', 'validation record refused', {
      fields: [{ path: ['reason'], code: 'contains_file_name' }],
    });
  }
  const eventId = await writeHistory(file.id);
  const { eventType, summary } = auditByParent[input.parentKind];
  await audit.record(tx, {
    workspace_id: input.workspaceId,
    actor_id: input.actorId,
    event_type: eventType,
    subject_type: input.parentKind === 'validation_round_log' ? 'validation_round' : input.parentKind,
    subject_id: input.parentId,
    summary,
    detail: { attachmentId: file.id, eventId },
  });
  return { eventId, attachmentId: file.id };
}
