import { replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { normalizeCommentDocument } from '@ap/contract-schemas/rich-content';
import type { KnowledgeItemCommentResult } from '@ap/feature-shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { actors } from '../../db/schema/core.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { commentSecretField } from '../../lib/rich-content/comment-secret.js';
import { uuid } from '../../lib/input/fields.js';
import { rowReferenceIssueCode, rowReferenceList } from '../../lib/input/row-references.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { markTypedHandler, MenuActionInvalidError, type FieldError, type MenuActionDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import { LOG_KNOWLEDGE_AUDIT_EVENTS } from './audit-events.js';
import { LOG_KNOWLEDGE_ITEMS_MENU_ID } from './catalog-menu.js';
import type { LogKnowledgeDeps } from './deps.js';
import { ITEM_ACTIVITY_ID } from './item-endpoints.js';
import { viewerOf } from './repositories/access-visibility.js';
import { insertItemComment, lockVisibleItem, ownsComment } from './repositories/item-comment.js';
import { insertItemCommentReferences, itemCitationErrors } from './repositories/item-comment-references.js';

// #3808 f: `references` cite row ranges of the Item's own files beside the body (the validation issue comment's rule);
// absent stores none. A correction carries its own citations.
const fields = z.object({ id: uuid, correctsCommentId: uuid.nullish(), bodyRichContent: z.unknown(), references: rowReferenceList.optional() });
const invalid = (path: string, code: string) => new MenuActionInvalidError([{ path: [path], code }]);
const audit = createAuditService(LOG_KNOWLEDGE_AUDIT_EVENTS);

function parseComment(input: Record<string, unknown>) {
  const result = fields.safeParse(input);
  if (!result.success) {
    throw new MenuActionInvalidError(result.error.issues.map((issue) => ({
      path: issue.path.map(String),
      // The field kit carries its codes in the message; a citation's type or format error is `malformed`.
      code: issue.path[0] === 'references' ? rowReferenceIssueCode(issue) : issue.message,
    })));
  }
  const { id, correctsCommentId, bodyRichContent: raw, references = [] } = result.data;
  const document = normalizeCommentDocument(raw);
  if (!document.ok) throw invalid(document.field, document.code);
  // The same secret rule as a validation issue comment on the `comment` surface (LKN-05).
  const secretField = commentSecretField(raw, document);
  if (secretField) throw invalid(secretField, 'secret_detected');
  return { id, body: document.body, bodyRichContent: document.bodyRichContent, correctsCommentId: correctsCommentId ?? null, references };
}

function validate(input: Record<string, unknown>): readonly FieldError[] {
  try {
    parseComment(input);
    return [];
  } catch (error) {
    if (error instanceof MenuActionInvalidError) return error.fieldErrors;
    throw error;
  }
}

export function itemCommentAction(deps: Pick<LogKnowledgeDeps, 'checkService'>) {
  const authorize: MenuActionDeclaration['authorize'] = async (actor, tx) => {
    if (currentAuthContext().kind !== 'session') return false;
    if (!(await holdsPlatformPermission(deps.checkService, actor, 'platform:view', { tx }))) return false;
    const [member] = await tx.select({ id: actors.id }).from(actors).where(and(
      eq(actors.workspaceId, actor.workspace_id),
      eq(actors.id, actor.actor_id),
      eq(actors.actorType, 'internal_member'),
    ));
    return member !== undefined;
  };

  return markTypedHandler({
    receiptPaths: { metadata: { commentId: 'Append-only comment visible through its checked Item.' } },
    replayTargets: (input) => replayTargetsOf(['knowledge.item', input.id]),
    spec: {
      id: 'logKnowledge.itemComment' as const,
      menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID,
      inputKeys: ['id', 'bodyRichContent', 'correctsCommentId', 'references'],
      permission: 'platform:view',
      requiresScope: false,
      concurrency: 'none',
      invalidates: [ITEM_ACTIVITY_ID],
    },
    authorize,
    validate,
    async handle(tx, actor, input) {
      const { id, references, ...comment } = parseComment(input);
      const viewer = viewerOf(actor);
      const item = await lockVisibleItem(tx, viewer, id);
      if (!item) throw invalid('id', 'not_found');
      if (item.publicationState === 'archived') throw invalid('id', 'archived');
      const { correctsCommentId } = comment;
      if (correctsCommentId && !(await ownsComment(tx, viewer, id, correctsCommentId))) {
        throw invalid('correctsCommentId', 'not_found');
      }
      const citationErrors = await itemCitationErrors(tx, viewer, id, references);
      if (citationErrors.length > 0) throw new MenuActionInvalidError(citationErrors);
      const commentId = await insertItemComment(tx, viewer, { itemId: id, ...comment });
      await insertItemCommentReferences(tx, viewer, { id: commentId, itemId: id }, references);
      await audit.record(tx, {
        workspace_id: viewer.workspaceId,
        actor_id: viewer.actorId,
        event_type: 'knowledge.item.commented',
        subject_type: 'knowledge_item',
        subject_id: id,
        summary: 'Comment added',
        detail: { commentId, correctsCommentId: correctsCommentId?.toLowerCase() ?? null },
      });
      return { data: { commentId } satisfies KnowledgeItemCommentResult, version: null };
    },
  } satisfies MenuActionDeclaration);
}
