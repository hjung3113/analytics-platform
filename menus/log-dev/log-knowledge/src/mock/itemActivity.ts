import { randomUuidV4, type FieldError } from '@ap/contracts';
import {
  compareFields, defineMockAction, defineMockEndpoint, keysetPage, MockActionInvalid, MockRequestError, signedCursor,
} from '@ap/mock-server';
import {
  isUuid, itemActivityEndpoint, itemComment, ITEM_ACTIVITY_CATEGORIES, ITEM_ACTIVITY_KINDS_BY_CATEGORY,
  ITEM_ACTIVITY_LIMITS, ITEM_COMMENT_BODY_MAX, type AssessmentDimension, type ItemActivityEntry, type ItemActivityParams,
  type ItemCommentDoc, type ItemCommentInput,
} from '../endpoints';
import { itemById } from './items';

const CURSOR_TTL = 30 * 60 * 1000;
const ranks = { comment: 0, assessment: 1, revision: 2 } as const;
const cursors = signedCursor('knowledge-item-activity');
type Key = { at: number; rank: number; id: string };
type Cursor = { binding: string; snapshot: number; after: Key; expires: number };

function isCursor(value: unknown): value is Cursor {
  if (!value || typeof value !== 'object') return false;
  const cursor = value as Partial<Cursor>;
  return typeof cursor.binding === 'string' && Number.isFinite(cursor.snapshot) && Number.isFinite(cursor.expires) &&
    Number.isFinite(cursor.after?.at) && Number.isInteger(cursor.after?.rank) && typeof cursor.after?.id === 'string';
}

const keyOf = (entry: ItemActivityEntry): Key => ({ at: Date.parse(entry.at), rank: ranks[entry.kind], id: entry.id });
const newestFirst = compareFields<Key>([
  { get: (key) => key.at, direction: -1 },
  { get: (key) => key.rank, direction: -1 },
  { get: (key) => key.id, direction: -1 },
]);

function invalidParams({ itemId, categories, cursor, limit = ITEM_ACTIVITY_LIMITS.pageDefault }: ItemActivityParams): string | null {
  const valid = typeof itemId === 'string' && isUuid(itemId) &&
    Number.isInteger(limit) && limit >= 1 && limit <= ITEM_ACTIVITY_LIMITS.pageMax &&
    (cursor === undefined || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= ITEM_ACTIVITY_LIMITS.cursorMax)) &&
    (categories === undefined || (Array.isArray(categories) && categories.length > 0 &&
      new Set(categories).size === categories.length && categories.every((category) => ITEM_ACTIVITY_CATEGORIES.includes(category))));
  return valid ? null : 'invalid Item activity params';
}

export const itemActivityMock = defineMockEndpoint(itemActivityEndpoint, {
  mart: false,
  validate: ({ params }) => invalidParams(params),
  handle: ({ params, actor }) => {
    const { itemId, cursor, categories, limit = ITEM_ACTIVITY_LIMITS.pageDefault } = params;
    const binding = JSON.stringify([actor, itemId.toLowerCase(), limit, categories ? [...categories].sort() : null]);
    const prior = cursor ? cursors.decode(cursor, isCursor) : null;
    if (cursor && (!prior || prior.binding !== binding || prior.expires < Date.now())) throw new MockRequestError('cursor_invalid');
    const item = itemById(itemId);
    if (!item) return null;
    const kinds = (categories ?? ITEM_ACTIVITY_CATEGORIES).flatMap((category) => ITEM_ACTIVITY_KINDS_BY_CATEGORY[category]);
    const entries: ItemActivityEntry[] = [
      ...item.comments,
      ...item.assessments.map((assessment) => ({
        kind: 'assessment' as const,
        id: `assessment:${assessment.id}`,
        at: assessment.observedAt,
        actorId: assessment.actorId,
        axis: assessment.dimension as AssessmentDimension,
        from: assessment.priorState,
        to: assessment.newState,
        rationale: assessment.rationale,
      })),
      ...item.revisions.map((revision) => ({
        kind: 'revision' as const,
        id: `revision:${revision.revisionNo}`,
        at: revision.publishedAt,
        actorId: revision.publishedBy,
        revisionNo: revision.revisionNo,
      })),
    ];
    const snapshot = prior?.snapshot ?? Date.now();
    const { page, next } = keysetPage(entries.filter(({ kind, at }) => kinds.includes(kind) && Date.parse(at) <= snapshot), {
      limit, key: keyOf, compare: newestFirst, after: prior?.after ?? null,
    });
    const expires = prior?.expires ?? snapshot + CURSOR_TTL;
    return {
      rows: page.reverse(),
      ...(next ? { olderCursor: cursors.encode({ binding, snapshot, after: next, expires }) } : {}),
    };
  },
});

const field = (name: string, code: string): FieldError => ({ path: [name], code });
const proseNodes: ReadonlySet<unknown> = new Set(['doc', 'paragraph', 'text', 'codeBlock', 'bulletList', 'orderedList', 'listItem']);
const proseMarks: ReadonlySet<unknown> = new Set(['bold', 'italic', 'code', 'link']);
const COMMENT_DOC_DEPTH_MAX = 32;
const unsafe = /[\u0000\uD800-\uDFFF]/u;

function validNode(value: unknown, depth = 0): boolean {
  if (depth > COMMENT_DOC_DEPTH_MAX || !value || typeof value !== 'object') return false;
  const { type, text, content, marks } = value as Record<string, unknown>;
  return proseNodes.has(type) && (type === 'text' ? typeof text === 'string' && !unsafe.test(text) : text === undefined) &&
    (content === undefined || (Array.isArray(content) && content.every((node) => validNode(node, depth + 1)))) &&
    (marks === undefined || (Array.isArray(marks) && marks.every((mark) => mark && typeof mark === 'object' && proseMarks.has((mark as Record<string, unknown>).type))));
}

function validDoc(value: unknown): value is ItemCommentDoc {
  return Boolean(value && typeof value === 'object' && 'type' in value && value.type === 'doc' && validNode(value));
}

// The mock layer can only import contracts and mock-server. Mirror the comment surface's
// plain-text projection here, with the HTTP and mock tests pinning the same behavior.
function plainText(doc: ItemCommentDoc): string {
  const lines: string[] = [];
  let line = '';
  function visit(value: unknown, blockDepth: number): void {
    const node = value as { type: string; text?: string; content?: unknown[] };
    const block = node.type === 'paragraph' || node.type === 'listItem' || node.type === 'codeBlock';
    if (block && blockDepth === 0 && line !== '') {
      lines.push(line);
      line = '';
    }
    const start = lines.length;
    if (node.type === 'text') line += node.text ?? '';
    else for (const child of node.content ?? []) visit(child, blockDepth + Number(block));
    if (block && (line !== '' || (blockDepth === 0 && lines.length === start))) {
      lines.push(line);
      line = '';
    }
  }
  visit(doc, 0);
  lines.push(line);
  return lines.join('\n').trim();
}

function validateComment(input: ItemCommentInput): FieldError[] {
  const errors: FieldError[] = [];
  if (typeof input.id !== 'string') errors.push(field('id', 'required'));
  else if (!isUuid(input.id)) errors.push(field('id', 'malformed'));
  if (input.correctsCommentId != null) {
    if (typeof input.correctsCommentId !== 'string') errors.push(field('correctsCommentId', 'required'));
    else if (!isUuid(input.correctsCommentId)) errors.push(field('correctsCommentId', 'malformed'));
  }
  if (errors.length) return errors;
  if (input.bodyRichContent === undefined) return [field('bodyRichContent', 'required')];
  if (!validDoc(input.bodyRichContent)) return [field('bodyRichContent', 'disallowed_node')];
  const body = plainText(input.bodyRichContent);
  if (!body) return [field('body', 'required')];
  return [...body].length > ITEM_COMMENT_BODY_MAX ? [field('body', 'too_long')] : [];
}

export const itemCommentMock = defineMockAction(itemComment, {
  validate: validateComment,
  handle: ({ input, actor }) => {
    const item = itemById(input.id);
    if (!item) throw new MockActionInvalid([field('id', 'not_found')]);
    if (item.publicationState === 'archived') throw new MockActionInvalid([field('id', 'archived')]);
    const correctsCommentId = input.correctsCommentId?.toLowerCase() ?? null;
    if (correctsCommentId && !item.comments.some((comment) => comment.id === `comment:${correctsCommentId}` && comment.actorId === actor)) {
      throw new MockActionInvalid([field('correctsCommentId', 'not_found')]);
    }
    const commentId = randomUuidV4();
    const bodyRichContent = structuredClone(input.bodyRichContent);
    item.comments.push({
      id: `comment:${commentId}`, kind: 'comment', at: new Date().toISOString(), actorId: actor,
      body: plainText(bodyRichContent), bodyRichContent, correctsCommentId,
    });
    return { data: { commentId }, version: null };
  },
});
