import type { RowReference, RowReferenceRead } from './row-reference.js';
import type { TipTapDoc } from './vocs/create-request.js';

export interface KnowledgeItemCommentInput {
  id: string;
  bodyRichContent: TipTapDoc;
  correctsCommentId?: string | null;
  /** Row ranges of the Item's own active data files the comment cites (#3808 f); absent stores none. */
  references?: RowReference[];
}

export interface KnowledgeItemCommentResult {
  commentId: string;
}

/** #3808 f: uploads linked to an Item in one `itemAttachFiles` call (no menu copy yet). */
export const KNOWLEDGE_ITEM_FILES_PER_ATTACH = 10;

export interface KnowledgeItemAttachFilesInput {
  id: string;
  attachmentIds: string[];
}

export interface KnowledgeItemAttachFilesResult {
  id: string;
  count: number;
}


interface ActivityEntry {
  id: string;
  at: string;
  actorId: string;
}

export type KnowledgeItemActivityEntry = ActivityEntry & (
  | { kind: 'comment'; body: string; bodyRichContent: TipTapDoc; correctsCommentId: string | null; references: RowReferenceRead[] }
  | { kind: 'assessment'; axis: 'verification' | 'processing'; from: string; to: string; rationale: string }
  | { kind: 'revision'; revisionNo: number }
  | { kind: 'attachment'; attachmentId: string; fileName: string | null; sizeBytes: number; action: 'attached' | 'deleted'; reason?: string | null; deleted?: true }
);

export const KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES = ['comment', 'history', 'attachment'] as const;
export type KnowledgeItemActivityCategory = (typeof KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES)[number];

export const KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY:
  Readonly<Record<KnowledgeItemActivityCategory, readonly KnowledgeItemActivityEntry['kind'][]>> = {
    comment: ['comment'],
    history: ['assessment', 'revision'],
    attachment: ['attachment'],
  };

export const KNOWLEDGE_ITEM_ACTIVITY_LIMITS = { pageDefault: 50, pageMax: 100, cursorMax: 4096 } as const;

export interface KnowledgeItemActivityParams {
  itemId: string;
  categories?: KnowledgeItemActivityCategory[];
  cursor?: string;
  limit?: number;
}

export interface KnowledgeItemActivityPage {
  rows: KnowledgeItemActivityEntry[];
  olderCursor?: string;
}

export type KnowledgeItemActivityResponse = KnowledgeItemActivityPage | null;
