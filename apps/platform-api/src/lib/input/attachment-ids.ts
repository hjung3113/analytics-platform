import { z } from 'zod';

/**
 * The attachment-id list of an attach action: 1 to `max` distinct ids (case-insensitive), refused with one custom issue
 * whose message is the field code (`required`, `too_many` or `duplicate`). The ids come out lowercase, as the database
 * stores uuids, so an audit detail written from the input names the same ids as the linked rows and events. One rule for
 * every parent that takes uploads (round evidence, issue files, 지식 Item files).
 */
export const attachmentIdList = <T extends z.ZodTypeAny>(element: T, max: number, params?: z.RawCreateParams) =>
  z
    .array(element, params)
    .superRefine((ids, ctx) => {
      const refuse = (message: string) => ctx.addIssue({ code: 'custom', message });
      if (ids.length === 0) refuse('required');
      else if (ids.length > max) refuse('too_many');
      else if (new Set(ids.map((id) => String(id).toLowerCase())).size !== ids.length) refuse('duplicate');
    })
    .transform((ids) => ids.map((id) => String(id).toLowerCase()));
