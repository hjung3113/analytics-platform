import { KNOWLEDGE_ITEM_COMMENT_BODY_MAX, richContentPlainText, type KnowledgeItemCommentResult } from '@ap/feature-shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { actors } from '../../db/schema/core.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { uuid } from '../../lib/input/fields.js';
import { sanitizeRichContentOrThrow } from '../../lib/rich-content/sanitize-or-throw.js';
import { unsafeText } from '../../lib/text-safety.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { MenuActionInvalidError, type FieldError, type MenuActionDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import { LOG_KNOWLEDGE_ITEMS_MENU_ID } from './catalog-menu.js';
import type { LogKnowledgeDeps } from './deps.js';
import { ITEM_ACTIVITY_ID } from './item-endpoints.js';
import { viewerOf } from './repositories/access-visibility.js';
import { insertItemComment, lockItemForComment, ownsComment } from './repositories/item-comment.js';

const fields = z.object({ id: uuid, correctsCommentId: uuid.nullish(), bodyRichContent: z.unknown() });
const invalid = (path: string, code: string) => new MenuActionInvalidError([{ path: [path], code }]);
const audit = createAuditService();

function hasUnsafeText(value: unknown): boolean {
  if (typeof value === 'string') return unsafeText(value);
  return value !== null && typeof value === 'object' && Object.values(value).some(hasUnsafeText);
}

function parseComment(input: Record<string, unknown>) {
  const result = fields.safeParse(input);
  if (!result.success) {
    throw new MenuActionInvalidError(result.error.issues.map(({ path, message }) => ({ path: path.map(String), code: message })));
  }
  const { id, correctsCommentId, bodyRichContent: raw } = result.data;
  if (raw === undefined) throw invalid('bodyRichContent', 'required');

  const bodyRichContent = sanitizeRichContentOrThrow({ surface: 'comment', doc: raw, fieldPath: ['bodyRichContent'] });
  const body = richContentPlainText(bodyRichContent);
  if (hasUnsafeText(bodyRichContent)) throw invalid('bodyRichContent', 'malformed');
  if (body.length === 0) throw invalid('body', 'required');
  if ([...body].length > KNOWLEDGE_ITEM_COMMENT_BODY_MAX) throw invalid('body', 'too_long');
  return { id, body, bodyRichContent, correctsCommentId: correctsCommentId ?? null };
}

function validate(input: Record<string, unknown>): readonly FieldError[] {
  try {
    parseComment(input);
    return [];
  } catch (error) {
    if (error instanceof MenuActionInvalidError) return error.fieldErrors;
    if (error instanceof HttpError && error.detail && 'fields' in error.detail) {
      return error.detail.fields.map(({ path, code }) => ({ path: path.map(String), code }));
    }
    throw error;
  }
}

export function itemCommentAction(deps: Pick<LogKnowledgeDeps, 'checkService'>): MenuActionDeclaration {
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

  return {
    spec: {
      id: 'logKnowledge.itemComment',
      menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID,
      inputKeys: ['id', 'bodyRichContent', 'correctsCommentId'],
      permission: 'platform:view',
      requiresScope: false,
      concurrency: 'none',
      invalidates: [ITEM_ACTIVITY_ID],
    },
    authorize,
    authorizeAtCommit: authorize,
    validate,
    async handle(tx, actor, input) {
      const { id, ...comment } = parseComment(input);
      const viewer = viewerOf(actor);
      const item = await lockItemForComment(tx, viewer, id);
      if (!item) throw invalid('id', 'not_found');
      if (item.publicationState === 'archived') throw invalid('id', 'archived');
      const { correctsCommentId } = comment;
      if (correctsCommentId && !(await ownsComment(tx, viewer, id, correctsCommentId))) {
        throw invalid('correctsCommentId', 'not_found');
      }
      const commentId = await insertItemComment(tx, viewer, { itemId: id, ...comment });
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
  };
}
