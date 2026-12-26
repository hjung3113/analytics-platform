import { z } from 'zod';

import { conversationEntrySchema } from './conversation.js';
import { tipTapDocSchema } from './create-request.js';
import { reporterFacingStatusEnumSchema } from './list-item.js';

// The entry a conversation command answers with. It is not a timeline entry: it names its VOC and carries no kind, visibility or
// attachments, which the timeline of the answer's `voc` holds.

export const vocPublicUpdateReceiptSchema = z.object({
  id: z.string().uuid(),
  voc_id: z.string().uuid(),
  body_rich_content: tipTapDocSchema.nullable(),
  reporter_facing_status_before: reporterFacingStatusEnumSchema,
  reporter_facing_status_after: reporterFacingStatusEnumSchema,
  skip_public_update: z.boolean(),
  skip_reason: z.string().nullable(),
  created_at: z.string().datetime(),
});

/** Reporter replies and internal comments answer with the same fields. */
export const vocCommentReceiptSchema = conversationEntrySchema
  .pick({ id: true, actor_id: true, created_at: true })
  .extend({ voc_id: z.string().uuid(), body_rich_content: tipTapDocSchema });
