// `logKnowledge.itemAttachFiles` (#3808 f): attach the caller's data-file uploads to a 지식 Item. Right: the Item write
// right (`knowledge.item.publish`, the gate of the other Item writes); the Item must be visible to the actor and not
// archived. Concurrency `none`, like a comment (LKN-04): the Item's version, updated timestamp and search outbox are not
// touched, so an attach never conflicts with an open revise or assess form. One transaction: link (Attachments barrel),
// one `attached` event per file, one `knowledge.item.files_attached` audit row with ids only.

import { KNOWLEDGE_ITEM_FILES_PER_ATTACH, type KnowledgeItemAttachFilesResult } from '@ap/feature-shared';
import { z } from 'zod';

import { attachmentIdList } from '../../lib/input/attachment-ids.js';
import { REQUIRED, uuid } from '../../lib/input/fields.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { type FieldError, type MenuActionDeclaration, MenuActionInvalidError } from '../menu-dispatch/types.js';
import { LOG_KNOWLEDGE_ITEMS_MENU_ID } from './catalog-menu.js';
import { ITEM_MENU_PERMISSION, type ItemActionDeps, authorizeItemPublish } from './item-actions.js';
import { ITEM_ACTIVITY_ID } from './item-endpoints.js';
import { viewerOf } from './repositories/access-visibility.js';
import { attachItemFiles } from './repositories/item-attachments.js';
import { lockItemForComment } from './repositories/item-comment.js';

const fields = z.object({
  id: uuid.transform((id) => id.toLowerCase()),
  attachmentIds: attachmentIdList(uuid, KNOWLEDGE_ITEM_FILES_PER_ATTACH, REQUIRED),
});
const invalid = (path: string, code: string) => new MenuActionInvalidError([{ path: [path], code }]);
const audit = createAuditService();

function parse(input: Record<string, unknown>): { ok: true; value: z.infer<typeof fields> } | { ok: false; errors: FieldError[] } {
  const result = fields.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, errors: result.error.issues.map(({ path, message }) => ({ path: path.map(String), code: message })) };
}

export function itemAttachFilesAction(deps: ItemActionDeps): MenuActionDeclaration {
  return {
    spec: {
      id: 'logKnowledge.itemAttachFiles',
      menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID,
      inputKeys: ['id', 'attachmentIds'],
      permission: ITEM_MENU_PERMISSION,
      requiresScope: false,
      concurrency: 'none',
      invalidates: [ITEM_ACTIVITY_ID],
    },
    authorize: authorizeItemPublish(deps),
    validate: (input) => {
      const parsed = parse(input);
      return parsed.ok ? [] : parsed.errors;
    },
    async handle(tx, actor, input) {
      const parsed = parse(input);
      if (!parsed.ok) throw new Error('action itemAttachFiles: validate passed but parse failed');
      const { id: itemId, attachmentIds } = parsed.value;
      const viewer = viewerOf(actor);
      // The comment's lock (LKN-04): owner chain and Item for share, visibility re-judged after the wait.
      const item = await lockItemForComment(tx, viewer, itemId);
      if (!item) throw invalid('id', 'not_found');
      if (item.publicationState === 'archived') throw invalid('id', 'archived');
      await attachItemFiles(tx, viewer, { itemId, attachmentIds });
      await audit.record(tx, {
        workspace_id: viewer.workspaceId,
        actor_id: viewer.actorId,
        event_type: 'knowledge.item.files_attached',
        subject_type: 'knowledge_item',
        subject_id: itemId,
        summary: 'Files attached',
        detail: { attachmentIds },
      });
      return { data: { id: itemId, count: attachmentIds.length } satisfies KnowledgeItemAttachFilesResult, version: null };
    },
  };
}
