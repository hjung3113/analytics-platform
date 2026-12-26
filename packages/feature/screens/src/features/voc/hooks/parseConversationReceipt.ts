import { reporterFacingStatusEnumSchema } from '@ap/feature-shared';
import { z } from 'zod';

/**
 * Reads the answer of a VOC conversation command before a success callback may clear the draft or end its request key. It checks what those
 * callbacks use: the entry, that entry and VOC are the ones sent to, and the statuses a Public Update settles on. Everything else passes
 * through, for a full detail and for a summary.
 */
export function parseConversationReceipt<T>(
  entryKey: 'public_update' | 'reporter_reply' | 'internal_comment',
  vocId: string,
): (data: unknown) => T {
  const sameVoc = z.string().refine((id) => id.toLowerCase() === vocId.toLowerCase(), 'answer is about another VOC');
  const entry = z.object({ id: z.string().min(1), voc_id: sameVoc }).passthrough();
  const receipt = z
    .object({
      [entryKey]: entryKey === 'public_update' ? entry.extend({ reporter_facing_status_after: reporterFacingStatusEnumSchema }) : entry,
      voc: z.object({ id: sameVoc, reporter_facing_status: reporterFacingStatusEnumSchema }).passthrough(),
    })
    .passthrough();
  return (data) => receipt.parse(data) as T;
}
