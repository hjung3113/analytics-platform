import type { TipTapDoc } from './vocs/create-request.js';

export interface KnowledgeItemCommentInput {
  id: string;
  bodyRichContent: TipTapDoc;
  correctsCommentId?: string | null;
}

export interface KnowledgeItemCommentResult {
  commentId: string;
}

export const KNOWLEDGE_ITEM_COMMENT_BODY_MAX = 4000;

interface ActivityEntry {
  id: string;
  at: string;
  actorId: string;
}

export type KnowledgeItemActivityEntry = ActivityEntry & (
  | { kind: 'comment'; body: string; bodyRichContent: TipTapDoc; correctsCommentId: string | null }
  | { kind: 'assessment'; axis: 'verification' | 'processing'; from: string; to: string; rationale: string }
  | { kind: 'revision'; revisionNo: number }
);

export const KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES = ['comment', 'history', 'attachment'] as const;
export type KnowledgeItemActivityCategory = (typeof KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES)[number];

export const KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY:
  Readonly<Record<KnowledgeItemActivityCategory, readonly KnowledgeItemActivityEntry['kind'][]>> = {
    comment: ['comment'],
    history: ['assessment', 'revision'],
    attachment: [],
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
