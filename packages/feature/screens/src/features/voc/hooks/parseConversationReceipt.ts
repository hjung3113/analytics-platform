import { vocCommentReceiptSchema, vocPublicUpdateReceiptSchema } from '@ap/feature-shared';
import { z } from 'zod';

import { withRequestedId } from '../../../lib/api/path';
import { vocDetailResultSchema } from '../../../lib/cross-system/vocDetailSchema';

const entrySchemas = {
  public_update: vocPublicUpdateReceiptSchema,
  reporter_reply: vocCommentReceiptSchema,
  internal_comment: vocCommentReceiptSchema,
};
type EntryKey = keyof typeof entrySchemas;

/**
 * Reads the whole answer of a VOC conversation command with the shared response schemas before a success callback may clear the draft or
 * end its request key. The entry and the VOC must both be the ones sent to. The `voc` part follows the rule of the detail read.
 */
export function parseConversationReceipt<K extends EntryKey>(entryKey: K, vocId: string) {
  const parseVoc = withRequestedId(vocDetailResultSchema, vocId);
  const isSentVoc = (id: string) => id.toLowerCase() === vocId.toLowerCase();
  const answerSchema = z.object({
    [entryKey]: entrySchemas[entryKey].and(z.object({ voc_id: z.string().refine(isSentVoc, 'answer is about another VOC') })),
    voc: z.unknown(),
  });
  return (data: unknown) => {
    const { voc, ...entry } = answerSchema.parse(data);
    return { ...entry, voc: parseVoc(voc) } as Record<K, z.infer<(typeof entrySchemas)[K]>> & { voc: ReturnType<typeof parseVoc> };
  };
}
