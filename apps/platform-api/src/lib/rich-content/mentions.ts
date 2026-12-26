import { HttpError } from '../errors.js';
import { isUuid } from '../input/fields.js';

interface RichContentNode {
  type?: unknown;
  attrs?: unknown;
  content?: unknown;
}

export interface MentionValidationErrors {
  invalidActorId: () => Error;
  bodyRequestMismatch: () => Error;
}

export const commentMentionErrors: MentionValidationErrors = {
  invalidActorId: () =>
    new HttpError('validation.failed', 'mention node attrs.actor_id must be a valid UUID', {
      fields: [{ path: ['body_rich_content'], code: 'invalid_mention_actor_id' }],
    }),
  bodyRequestMismatch: () =>
    new HttpError(
      'validation.failed',
      'mentions[] must exactly match the set of actor_ids referenced by mention nodes in body_rich_content',
      { fields: [{ path: ['mentions'], code: 'invalid' }] },
    ),
};

export function findRichContentNodes(doc: unknown, type: string): RichContentNode[] {
  const results: RichContentNode[] = [];
  const stack: unknown[] = [doc];
  while (stack.length > 0) {
    const value = stack.pop();
    if (value === null || typeof value !== 'object') continue;

    const node = value as RichContentNode;
    if (node.type === type) results.push(node);
    if (Array.isArray(node.content)) {
      for (const child of node.content) stack.push(child);
    }
  }
  return results;
}

export function validateRichContentMentions(
  body: unknown,
  mentions: readonly string[] | undefined,
  errors: MentionValidationErrors,
): string[] {
  const bodyMentionIds: string[] = [];
  for (const node of findRichContentNodes(body, 'mention')) {
    const attrs = node.attrs;
    const actorId =
      attrs !== null && typeof attrs === 'object' && !Array.isArray(attrs)
        ? (attrs as Record<string, unknown>).actor_id
        : undefined;
    if (!isUuid(actorId)) {
      throw errors.invalidActorId();
    }
    bodyMentionIds.push(actorId);
  }

  const requestMentionIds = [...new Set(mentions ?? [])];
  const bodyIds = new Set(bodyMentionIds);
  const requestIds = new Set(requestMentionIds);
  if (
    bodyIds.size !== requestIds.size ||
    [...bodyIds].some((actorId) => !requestIds.has(actorId))
  ) {
    throw errors.bodyRequestMismatch();
  }

  return requestMentionIds;
}
