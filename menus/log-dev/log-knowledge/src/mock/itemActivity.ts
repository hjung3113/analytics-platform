import type { RowReference, RowReferenceRead } from '@ap/contracts';
import { normalizeCommentDocument, randomUuidV4, type FieldError } from '@ap/contracts';
import {
  compareFields, defineMockAction, defineMockEndpoint, keysetPage, MockActionInvalid, MockRequestError, signedCursor,
} from '@ap/mock-server';
import {
  isUuid, itemActivityEndpoint, itemAttachFiles, itemComment, ITEM_ACTIVITY_CATEGORIES, ITEM_FILES_PER_ATTACH, ITEM_ACTIVITY_KINDS_BY_CATEGORY,
  ITEM_ACTIVITY_LIMITS, type AssessmentDimension, type ItemActivityEntry, type ItemActivityParams,
  type ItemAttachFilesInput, type ItemCommentInput,
} from '../endpoints';
import { allItems, itemById, type ItemRec } from './items';
import { rowReferenceFileErrors, rowReferenceShapeErrors } from './row-references';

const CURSOR_TTL = 30 * 60 * 1000;
const ranks = { comment: 0, assessment: 1, revision: 2, attachment: 3 } as const;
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

/** The Item's active files (id → stored hash): the only files a comment may cite. The mock never archives a file. */
const activeFiles = (item: ItemRec) => new Map(item.attachments.map((file) => [file.attachmentId, file.sha256]));
/** As the server: a cited file that is no longer one of the Item's active files reads `deleted` and is not named. */
function citationRead(item: ItemRec, ref: RowReference): RowReferenceRead {
  const file = item.attachments.find((entry) => entry.attachmentId === ref.attachmentId);
  return { ...ref, fileName: file?.fileName ?? null, deleted: file === undefined };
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
      ...item.comments.map((comment) => ({ ...comment, references: comment.references.map((ref) => citationRead(item, ref)) })),
      ...item.attachments.map((file) => ({
        kind: 'attachment' as const,
        id: `attachment:${file.attachmentId}`,
        at: file.at,
        actorId: file.actorId,
        attachmentId: file.attachmentId,
        fileName: file.fileName,
        sizeBytes: file.sizeBytes,
        action: 'attached' as const,
      })),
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
function validateComment(input: ItemCommentInput): FieldError[] {
  const errors: FieldError[] = [];
  if (typeof input.id !== 'string') errors.push(field('id', 'required'));
  else if (!isUuid(input.id)) errors.push(field('id', 'malformed'));
  if (input.correctsCommentId != null) {
    if (typeof input.correctsCommentId !== 'string') errors.push(field('correctsCommentId', 'required'));
    else if (!isUuid(input.correctsCommentId)) errors.push(field('correctsCommentId', 'malformed'));
  }
  // The server parses id, correctsCommentId and references in one pass, before the document.
  errors.push(...rowReferenceShapeErrors(input.references));
  if (errors.length) return errors;
  const document = normalizeCommentDocument(input.bodyRichContent);
  return document.ok ? [] : [field(document.field, document.code)];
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
    // #3808 f: each citation names an active file of this Item with its stored hash; stored in the order given.
    const references = (input.references ?? []).map((ref) => ({ ...ref, attachmentId: ref.attachmentId.toLowerCase() }));
    const fileErrors = rowReferenceFileErrors(references, activeFiles(item));
    if (fileErrors.length) throw new MockActionInvalid(fileErrors);
    const commentId = randomUuidV4();
    const document = normalizeCommentDocument(input.bodyRichContent);
    if (!document.ok) throw new MockActionInvalid([field(document.field, document.code)]);
    const { body, bodyRichContent } = document;
    item.comments.push({
      id: `comment:${commentId}`, kind: 'comment', at: new Date().toISOString(), actorId: actor,
      body, bodyRichContent, correctsCommentId, references,
    });
    return { data: { commentId }, version: null };
  },
});

function validateAttach(input: ItemAttachFilesInput): FieldError[] {
  const errors: FieldError[] = [];
  if (typeof input.id !== 'string') errors.push(field('id', 'required'));
  else if (!isUuid(input.id)) errors.push(field('id', 'malformed'));
  const ids = input.attachmentIds;
  if (!Array.isArray(ids) || ids.length === 0) errors.push(field('attachmentIds', 'required'));
  else if (ids.length > ITEM_FILES_PER_ATTACH) errors.push(field('attachmentIds', 'too_many'));
  else {
    // The upload port's ids are opaque (the mock store's are not uuids): a non-empty string, compared as given.
    ids.forEach((id, i) => { if (typeof id !== 'string' || id === '') errors.push({ path: ['attachmentIds', String(i)], code: 'malformed' }); });
    if (!errors.length && new Set(ids).size !== ids.length) errors.push(field('attachmentIds', 'duplicate'));
  }
  return errors;
}

/** The server's link rules the mock can see: the caller's own data-file upload (it carries `sha256`), not linked to any Item yet. */
export const itemAttachFilesMock = defineMockAction(itemAttachFiles, {
  validate: validateAttach,
  handle: ({ input, actor, readUpload }) => {
    const item = itemById(input.id);
    if (!item) throw new MockActionInvalid([field('id', 'not_found')]);
    if (item.publicationState === 'archived') throw new MockActionInvalid([field('id', 'archived')]);
    const linked = new Set(allItems().flatMap((other) => other.attachments.map((entry) => entry.attachmentId)));
    const files = input.attachmentIds.map((id) => readUpload?.(id) ?? null);
    const refused = files.flatMap((file, i) => (!file?.sha256 || linked.has(file.id) ? [{ path: ['attachmentIds', String(i)], code: 'invalid' }] : []));
    if (refused.length) throw new MockActionInvalid(refused);
    const at = new Date().toISOString();
    for (const file of files) {
      item.attachments.push({ attachmentId: file!.id, fileName: file!.name, sizeBytes: file!.size, sha256: file!.sha256!, actorId: actor, at });
    }
    return { data: { id: item.id, count: files.length }, version: null };
  },
});
