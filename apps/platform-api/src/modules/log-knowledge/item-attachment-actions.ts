// `logKnowledge.itemAttachFiles` (#3808 f): attach the caller's data-file uploads to a 지식 Item. Right: the Item write
// right (`knowledge.item.publish`, the gate of the other Item writes); the Item must be visible to the actor and not
// archived. Concurrency `none`, like a comment (LKN-04): the Item's version, updated timestamp and search outbox are not
// touched, so an attach never conflicts with an open revise or assess form. One transaction: link (Attachments barrel),
// one `attached` event per file, one `knowledge.item.files_attached` audit row with ids only.

import { fileDeleteReason, KNOWLEDGE_ITEM_FILES_PER_ATTACH, type KnowledgeItemAttachFilesResult } from '@ap/feature-shared';
import { z } from 'zod';

import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { attachmentIdList } from '../../lib/input/attachment-ids.js';
import { REQUIRED, uuid } from '../../lib/input/fields.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { type FieldError, type MenuActionDeclaration, markTypedHandler, MenuActionForbiddenError, MenuActionInvalidError } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import { LOG_KNOWLEDGE_AUDIT_EVENTS } from './audit-events.js';
import { LOG_KNOWLEDGE_ITEMS_MENU_ID } from './catalog-menu.js';
import { ITEM_MENU_PERMISSION, type ItemActionDeps, authorizeItemPublish } from './item-actions.js';
import { ITEM_ACTIVITY_ID } from './item-endpoints.js';
import { viewerOf } from './repositories/access-visibility.js';
import { attachItemFiles, deleteItemFile } from './repositories/item-attachments.js';
import { lockVisibleItem } from './repositories/item-comment.js';

const fields = z.object({
  id: uuid.transform((id) => id.toLowerCase()),
  attachmentIds: attachmentIdList(uuid, KNOWLEDGE_ITEM_FILES_PER_ATTACH, REQUIRED),
});
const invalid = (path: string, code: string) => new MenuActionInvalidError([{ path: [path], code }]);
const audit = createAuditService(LOG_KNOWLEDGE_AUDIT_EVENTS);

function parse(input: Record<string, unknown>): { ok: true; value: z.infer<typeof fields> } | { ok: false; errors: FieldError[] } {
  const result = fields.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, errors: result.error.issues.map(({ path, message }) => ({ path: path.map(String), code: message })) };
}

export function itemAttachFilesAction(deps: ItemActionDeps) {
  return markTypedHandler({
    receiptPaths: { targets: ['id'] },
    replayTargets: (input, receipt) => replayTargetsOf(['knowledge.item', input.id], ['knowledge.item', replayField(receipt, 'id')]),
    spec: {
      id: 'logKnowledge.itemAttachFiles' as const,
      menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID,
      inputKeys: ['id', 'attachmentIds'],
      permission: ITEM_MENU_PERMISSION,
      requiresScope: false,
      concurrency: 'none',
      invalidates: [ITEM_ACTIVITY_ID, 'logKnowledge.itemDetail'],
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
      const item = await lockVisibleItem(tx, viewer, itemId);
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
  } satisfies MenuActionDeclaration);
}

const deleteFields = z.object({ id: z.string().uuid(), attachmentId: z.string().uuid(), reason: fileDeleteReason }).strict();

export function itemDeleteFileAction(deps: ItemActionDeps) {
  const authorize: MenuActionDeclaration['authorize'] = async (actor, tx) =>
    currentAuthContext().kind === 'session' && holdsPlatformPermission(deps.checkService, actor, 'console:access', { tx });

  return markTypedHandler({
    receiptPaths: { targets: ['itemId'], metadata: { id: 'Append-only deletion event of the checked Item.' } },
    replayTargets: (input, receipt) => replayTargetsOf(['knowledge.item', input.id], ['knowledge.item', replayField(receipt, 'itemId')]),
    spec: {
      id: 'logKnowledge.itemDeleteFile' as const,
      menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID,
      inputKeys: ['id', 'attachmentId', 'reason'],
      permission: 'console:access',
      requiresScope: false,
      concurrency: 'none',
      invalidates: [ITEM_ACTIVITY_ID, 'logKnowledge.itemDetail'],
    },
    authorize,
    validate(input) {
      const parsed = deleteFields.safeParse(input);
      return parsed.success ? [] : parsed.error.issues.map(e => ({ path: e.path.map(String), code: e.code === 'custom' ? e.message : 'malformed' }));
    },
    async handle(tx, actor, input) {
      const { id: itemId, attachmentId, reason } = deleteFields.parse(input);
      const viewer = viewerOf(actor);
      const item = await lockVisibleItem(tx, viewer, itemId, 'update');
      if (!item) throw invalid('id', 'not_found');
      if (!await authorize(actor, tx, input)) throw new MenuActionForbiddenError();
      if (item.publicationState === 'archived') throw invalid('id', 'archived');
      try {
        const deleted = await deleteItemFile(tx, viewer, { itemId, attachmentId, reason });
        if (!deleted) throw invalid('attachmentId', 'not_found');
        return { data: { id: deleted.eventId, itemId: itemId.toLowerCase() }, version: null };
      } catch (error) {
        if (error instanceof HttpError && error.code === 'validation.failed' && error.detail && 'fields' in error.detail) {
          throw new MenuActionInvalidError(error.detail.fields.map(f => ({ path: f.path.map(String), code: f.code })));
        }
        throw error;
      }
    },
  } satisfies MenuActionDeclaration);
}
