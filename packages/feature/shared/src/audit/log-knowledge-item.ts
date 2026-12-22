// Log knowledge item audit detail schemas (#1197 w, ADR-0109). Non-sensitive and body-free: the item number and
// title, plus what the event changed (revision number, assessment dimension and states, derivation source).
// Comments carry only the comment and correction target IDs; a file attach only the attachment IDs (#3808 f).
// Registered into AUDIT_EVENT_DETAIL_SCHEMAS by audit-events.ts.

import { z } from 'zod';

import { attachmentDeletedDetail } from '../core/audit/attachments.js';

import { KNOWLEDGE_ITEM_FILES_PER_ATTACH } from '../knowledge-item-activity.js';

export const LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_TYPES = [
  'knowledge.item.created',
  'knowledge.item.revised',
  'knowledge.item.assessed',
  'knowledge.item.commented',
  'knowledge.item.files_attached',
  'knowledge.item.file_deleted',
  'knowledge.item.derived',
  'knowledge.item.archived',
  'knowledge.item.restored',
] as const;

export const LOG_KNOWLEDGE_ITEM_SUBJECT_TYPES = ['knowledge_item'] as const;

export const logKnowledgeItemDetailSchema = z
  .object({
    itemNo: z.number().int().min(1),
    title: z.string(),
    revisionNo: z.number().int().min(1).optional(),
    dimension: z.enum(['verification', 'processing']).optional(),
    priorState: z.string().optional(),
    newState: z.string().optional(),
    sourceItemId: z.string().uuid().optional(),
    sourceRevisionNo: z.number().int().min(1).optional(),
  })
  .strict();
export type LogKnowledgeItemDetail = z.infer<typeof logKnowledgeItemDetailSchema>;

const logKnowledgeItemCommentDetailSchema = z.object({
  commentId: z.string().uuid(),
  correctsCommentId: z.string().uuid().nullable(),
}).strict();

const logKnowledgeItemFilesAttachedDetailSchema = z.object({
  attachmentIds: z.array(z.string().uuid()).min(1).max(KNOWLEDGE_ITEM_FILES_PER_ATTACH),
}).strict();

export const LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS = {
  'knowledge.item.created': logKnowledgeItemDetailSchema,
  'knowledge.item.revised': logKnowledgeItemDetailSchema,
  'knowledge.item.assessed': logKnowledgeItemDetailSchema,
  'knowledge.item.commented': logKnowledgeItemCommentDetailSchema,
  'knowledge.item.files_attached': logKnowledgeItemFilesAttachedDetailSchema,
  'knowledge.item.file_deleted': attachmentDeletedDetail,
  'knowledge.item.derived': logKnowledgeItemDetailSchema,
  'knowledge.item.archived': logKnowledgeItemDetailSchema,
  'knowledge.item.restored': logKnowledgeItemDetailSchema,
} as const satisfies Record<(typeof LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_TYPES)[number], z.ZodTypeAny>;
