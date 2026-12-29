// 지식 Item files (#3808 f): attachments with parent kind `knowledge_item`. The link itself is the Attachments module's
// (`linkAttachments`); this module owns the Item's record of it (`knowledge.item_attachment_event`), the publish-time
// check of an `attachment` evidence pointer (ADR-0109 개정), and the detail's file list and the file name and state its evidence rows show.

import { itemAttachmentEvents } from '../../../db/schema/knowledge.js';
import type { Tx } from '../../../db/tx.js';
import { LinkAttachmentsRejected, deleteParentFile, linkAttachments, listAttachmentsByParent } from '../../attachments/index.js';
import { createAuditService } from '../../core/audit/audit-service.js';
import { type FieldError, MenuActionInvalidError } from '../../menu-dispatch/types.js';
import { LOG_KNOWLEDGE_AUDIT_EVENTS } from '../audit-events.js';
import type { EvidencePointer } from '../domain/item-input.js';
import type { Viewer } from './access-visibility.js';

const audit = createAuditService(LOG_KNOWLEDGE_AUDIT_EVENTS);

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
 * The Item's active files — linked to this Item in the workspace, not archived — by id, with the stored SHA-256: the only
 * files an `attachment` evidence pointer or a comment's row citation (#3808 f) may name. Read through the Attachments barrel.
 */
export async function activeItemFileHashes(tx: Tx, workspaceId: string, itemId: string): Promise<Map<string, string | null>> {
  const files = await listAttachmentsByParent(tx, { workspaceId, parentKind: 'knowledge_item', parentId: itemId });
  return new Map(files.map((file) => [file.id, file.sha256]));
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
  const hashOf = itemId === null ? new Map<string, string | null>() : await activeItemFileHashes(tx, workspaceId, itemId);
  return pointers.flatMap(({ pointer, index }): FieldError[] => {
    const at = [...prefix, 'evidence', String(index)];
    if (!hashOf.has(pointer.sourceRef)) return [{ path: [...at, 'sourceRef'], code: 'attachment_not_on_item' }];
    if (hashOf.get(pointer.sourceRef) !== pointer.contentHash) return [{ path: [...at, 'contentHash'], code: 'hash_mismatch' }];
    return [];
  });
}

export interface EvidenceFile {
  /** `null` once the file is archived (a gone file is not named, as in comment citations) or for a pointer whose file is not a file of the Item (see `item-read.ts`). */
  fileName: string | null;
  /** The file is no longer active (archived after the Revision cited it). */
  deleted: boolean;
}

/** One active file of the Item as `itemDetail` lists it (#3808 f2): `uploadedAt` is when it joined the Item. Never the storage key or the hash. */
export interface ItemFile {
  id: string;
  fileName: string;
  sizeBytes: number;
  uploadedBy: string;
  uploadedAt: string;
}

export interface ItemFiles {
  /** The Item's active files, oldest first (`itemDetail.files`). */
  active: ItemFile[];
  /** Confirmed archives for draft citations, independent of activity pagination. */
  archivedAttachmentIds: string[];
  /** Name and state of every file linked to the Item, archived ones included, keyed by attachment id: what an `attachment` pointer shows. */
  byId: Map<string, EvidenceFile>;
}

/**
 * The Item's files in one read through the Attachments barrel (`includeArchived`): the active ones for the detail's list, and the name
 * and state of each for the evidence rows. Only files linked to this Item in the workspace are read (the caller has judged the Item
 * visible; an archived Item still has its files); a pointer whose file is not among them is the caller's «not on the Item». The
 * uploader of a `knowledge_item` file is always the actor who linked it (`linkAttachments` takes only the caller's own uploads), and
 * its link time is when it joined the Item, the same instant as its `attached` event.
 */
export async function readItemFiles(tx: Tx, workspaceId: string, itemId: string): Promise<ItemFiles> {
  const files = await listAttachmentsByParent(tx, { workspaceId, parentKind: 'knowledge_item', parentId: itemId, includeArchived: true });
  return {
    active: files.filter((file) => !file.archived).map((file) => ({
      id: file.id, fileName: file.name, sizeBytes: file.sizeBytes, uploadedBy: file.uploadedByActorId, uploadedAt: file.linkedAt,
    })),
    archivedAttachmentIds: files.filter((file) => file.archived).map((file) => file.id),
    byId: new Map(files.map((file) => [file.id, { fileName: file.archived ? null : file.name, deleted: file.archived }])),
  };
}

export async function deleteItemFile(tx: Tx, viewer: Viewer, input: { itemId: string; attachmentId: string; reason: string }) {
  return deleteParentFile(tx, {
    attachmentId: input.attachmentId,
    parentKind: 'knowledge_item',
    parentId: input.itemId,
    actorId: viewer.actorId,
    workspaceId: viewer.workspaceId,
    reason: input.reason,
  }, { service: audit, event: 'knowledge.item.file_deleted', summary: 'Knowledge Item file deleted' }, async (fileId) => {
    const [event] = await tx.insert(itemAttachmentEvents).values({
      workspaceId: viewer.workspaceId,
      itemId: input.itemId,
      attachmentId: fileId,
      action: 'deleted',
      reason: input.reason,
      actorId: viewer.actorId,
    }).returning({ id: itemAttachmentEvents.id });
    if (!event) throw new Error('deleteItemFile: the event insert returned no row');
    return event.id;
  });
}
