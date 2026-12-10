import type { TipTapDoc } from '@ap/feature-shared';
import { and, eq } from 'drizzle-orm';

import { itemComments, knowledgeItems } from '../../../db/schema/knowledge.js';
import type { Tx } from '../../../db/tx.js';
import { canSeeItem, lockOwnerAccess, type Viewer } from './access-visibility.js';

export async function lockVisibleItem(tx: Tx, viewer: Viewer, id: string, mode: 'share' | 'update' = 'share'): Promise<{ publicationState: string } | null> {
  if (!(await canSeeItem(tx, viewer, id))) return null;
  const target = and(eq(knowledgeItems.workspaceId, viewer.workspaceId), eq(knowledgeItems.id, id));
  const [owner] = await tx.select({
    ownerModelId: knowledgeItems.ownerModelId,
    ownerSoftwareId: knowledgeItems.ownerSoftwareId,
  }).from(knowledgeItems).where(target);
  if (!owner || !(await lockOwnerAccess(tx, viewer, owner))) return null;

  // Match the owner-to-Item lock order of revise. SHARE waits for archive and access writes
  // and allows multiple comments. A separate ACL statement gets a fresh snapshot after the wait.
  const [item] = await tx.select({ publicationState: knowledgeItems.publicationState })
    .from(knowledgeItems).where(target).for(mode);
  return item && await canSeeItem(tx, viewer, id) ? item : null;
}

export async function ownsComment(tx: Tx, viewer: Viewer, itemId: string, commentId: string): Promise<boolean> {
  const [row] = await tx.select({ id: itemComments.id }).from(itemComments).where(and(
    eq(itemComments.workspaceId, viewer.workspaceId),
    eq(itemComments.itemId, itemId),
    eq(itemComments.authorActorId, viewer.actorId),
    eq(itemComments.id, commentId),
  ));
  return row !== undefined;
}

export async function insertItemComment(
  tx: Tx,
  viewer: Viewer,
  comment: { itemId: string; body: string; bodyRichContent: TipTapDoc; correctsCommentId: string | null },
): Promise<string> {
  const [row] = await tx.insert(itemComments).values({
    ...comment,
    workspaceId: viewer.workspaceId,
    authorActorId: viewer.actorId,
  }).returning({ id: itemComments.id });
  if (!row) throw new Error('Item comment insert returned no id');
  return row.id;
}
