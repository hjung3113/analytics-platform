import { z } from 'zod';

import { VOC_CONVERSATION_KINDS } from '../enums/voc.js';

import { LinkedAttachmentSchema } from './attachment.js';

export const conversationKindSchema = z.enum(VOC_CONVERSATION_KINDS);
export type ConversationKind = z.infer<typeof conversationKindSchema>;

// Conversation entries are a polymorphic union; public_update entries carry
// additional status-transition fields. Using optional fields (vs discriminated
// union) keeps the wire shape flat and avoids a nested `data` envelope.
export const conversationEntrySchema = z.object({
  id: z.string().uuid(),
  kind: conversationKindSchema,
  actor_id: z.string().uuid(),
  // TipTap doc — opaque at the wire boundary; backend validates structure.
  body_rich_content: z.unknown(),
  created_at: z.string().datetime(),
  visibility: z.enum(['public', 'reporter', 'internal']),
  // Fields present only when kind === 'public_update'.
  reporter_facing_status_before: z.string().optional(),
  reporter_facing_status_after: z.string().optional(),
  skip_public_update: z.boolean().optional(),
  skip_reason: z.string().nullable().optional(),
  // PLAN-22 §Bug-1 (2026-05-22): per-comment linked attachments. Same shape
  // as VocDetailEnvelope.attachments[]. Always present — [] when none.
  // For `kind === 'public_update'` entries with `skip_public_update: true`
  // there is no body, so attachments[] will be [].
  attachments: z.array(LinkedAttachmentSchema),
});
export type ConversationEntry = z.infer<typeof conversationEntrySchema>;

// GET /vocs/:id/conversation response: one page of entries plus the cursor of
// the next page. `page.cursor` is present only while `page.has_more` is true.
export const conversationPageSchema = z.object({
  items: z.array(conversationEntrySchema),
  page: z.object({
    cursor: z.string().optional(),
    has_more: z.boolean(),
  }),
});
export type ConversationPage = z.infer<typeof conversationPageSchema>;
