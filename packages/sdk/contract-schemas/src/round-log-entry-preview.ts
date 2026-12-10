import { z } from 'zod/v4';
import { splitRoundLogFileRef, PREVIEW_MAX_ROWS, ROUND_LOG_FILE_REF_MAX } from './round-log-preview-policy.ts';
import { previewWindowFields } from './attachment-preview.ts';
import { logArchiveEntrySchema } from './service-ports.ts';
import { sha256Schema } from './values.ts';

const id = z.guid();
const fileRef = z.string().max(ROUND_LOG_FILE_REF_MAX).refine(value => {
  const ref = splitRoundLogFileRef(value);
  return ref !== null && id.safeParse(ref.attachmentId).success && logArchiveEntrySchema.shape.name.safeParse(ref.entryName).success;
});
export const roundLogEntryPreviewRequestSchema = z.strictObject({
  roundId: id,
  fileRef: fileRef,
  line: z.number().int().positive(),
  limit: z.number().int().positive().max(PREVIEW_MAX_ROWS),
});

export const roundLogEntryPreviewSchema = z.strictObject({
  fileRef,
  sha256: sha256Schema,
  lineCount: z.number().int().positive(),
  ...previewWindowFields,
});
