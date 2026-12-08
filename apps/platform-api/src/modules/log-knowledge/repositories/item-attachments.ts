// 지식 Item files (#3808 f): attachments with parent kind `knowledge_item`. The link itself is the Attachments module's
// (`linkAttachments`); this module owns the Item's record of it (`knowledge.item_attachment_event`), the publish-time
// check of an `attachment` evidence pointer (ADR-0109 개정) and the file name and state the evidence read shows.

import { itemAttachmentEvents } from '../../../db/schema/knowledge.js';
import type { Tx } from '../../../db/tx.js';
import { LinkAttachmentsRejected, linkAttachments, listAttachmentsByParent } from '../../attachments/index.js';
import { type FieldError, MenuActionInvalidError } from '../../menu-dispatch/types.js';
import type { EvidencePointer } from '../domain/item-input.js';
import type { Viewer } from './access-visibility.js';

/**
 * Links the caller's unlinked data-file uploads to the Item and writes one `attached` event per file, on the caller's
 * transaction: the caller has already judged that the Item is visible, not archived, and that the actor holds the
 * attach right. Any refused id (not the caller's upload, already linked, archived, not a data-file upload, unknown)
 * throws `attachmentIds.<i>: invalid` and leaves it to the caller's rollback, so nothing links and no event is written.
 */
export async function attachItemFiles(tx: Tx, viewer: Viewer, input: { itemId: string; attachmentIds: string[] }): Promise<void> {
  try {
    const linked = await linkAttachments(tx, {
      attachmentIds: input.attachmentIds,
      parent: { kind: 'knowledge_item', itemId: input.itemId },
      uploaderActorId: viewer.actorId,
    });
    await tx.insert(itemAttachmentEvents).values(linked.map((row) => ({
      workspaceId: viewer.workspaceId,
      itemId: input.itemId,
      attachmentId: row.id,
      action: 'attached',
      actorId: viewer.actorId,
    })));
  } catch (error) {
    if (error instanceof LinkAttachmentsRejected) {
      throw new MenuActionInvalidError([{ path: ['attachmentIds', String(error.index)], code: 'invalid' }]);
    }
    throw error;
  }
}

/**
 * The publish-time check of every `attachment` pointer (create, revise, draft approval): it must name an active file
 * linked to this Item (`itemId`; `null` for an Item not yet created, so a new Item cannot carry one) whose stored SHA-256
 * equals `contentHash`. A miss is a field error on that entry: `sourceRef` `attachment_not_on_item` or `contentHash`
 * `hash_mismatch`. The pointer's value rules (owner, id, hash shape, row span) ran in the input parse.
 */
export async function attachmentEvidenceErrors(
  tx: Tx,
  workspaceId: string,
  itemId: string | null,
  evidence: readonly EvidencePointer[],
  prefix: readonly string[] = [],
): Promise<FieldError[]> {
  const pointers = evidence.flatMap((pointer, index) => (pointer.sourceKind === 'attachment' ? [{ pointer, index }] : []));
  if (pointers.length === 0) return [];
  const files = itemId === null
    ? []
    : await listAttachmentsByParent(tx, { workspaceId, parentKind: 'knowledge_item', parentId: itemId });
  const hashOf = new Map(files.map((file) => [file.id, file.sha256]));
  return pointers.flatMap(({ pointer, index }): FieldError[] => {
    const at = [...prefix, 'evidence', String(index)];
    if (!hashOf.has(pointer.sourceRef)) return [{ path: [...at, 'sourceRef'], code: 'attachment_not_on_item' }];
    if (hashOf.get(pointer.sourceRef) !== pointer.contentHash) return [{ path: [...at, 'contentHash'], code: 'hash_mismatch' }];
    return [];
  });
}

export interface EvidenceFile {
  /** `null` only for a pointer whose file is not a file of the Item (see `item-read.ts`). */
  fileName: string | null;
  /** The file is no longer active (archived after the Revision cited it). */
  deleted: boolean;
}

/**
 * The name and state of the Item's files that `attachment` pointers name, keyed by attachment id. Only files linked to
 * this Item in the workspace are read, archived ones included (the caller has judged the Item visible); a pointer whose
 * file is not among them is shown as deleted. Read through the Attachments barrel, never the storage key or the hash.
 */
export async function evidenceFiles(
  tx: Tx,
  workspaceId: string,
  itemId: string,
  attachmentIds: readonly string[],
): Promise<Map<string, EvidenceFile>> {
  if (attachmentIds.length === 0) return new Map();
  const cited = new Set(attachmentIds);
  const files = await listAttachmentsByParent(tx, { workspaceId, parentKind: 'knowledge_item', parentId: itemId, includeArchived: true });
  return new Map(files.filter((file) => cited.has(file.id)).map((file) => [file.id, { fileName: file.name, deleted: file.archived }]));
}
