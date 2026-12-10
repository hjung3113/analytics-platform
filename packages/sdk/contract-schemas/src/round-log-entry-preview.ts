import { z } from 'zod/v4';
// eslint-disable-next-line ap/no-relative-package-escape -- Emit the canonical archive pattern with the private runtime schemas.
import { LOG_ARCHIVE_ENTRY_NAME_PATTERN } from '../../contracts/src/adapter/log-archive.ts';
// eslint-disable-next-line ap/no-relative-package-escape -- Emit the canonical UUID pattern with the private runtime schemas.
import { UUID_SHAPE_SOURCE } from '../../contracts/src/adapter/uuid-shape.ts';
import { previewWindowFields } from './attachment-preview.ts';
import { PREVIEW_MAX_ROWS, ROUND_LOG_FILE_REF_MAX } from './round-log-preview-policy.ts';
import { sha256Schema } from './values.ts';

const id = z.guid();
// Replace the entry name's start anchor with the attachment UUID and separator. JSON Schema emits
// the pattern without flags, so UUID_SHAPE_SOURCE includes both cases.
const fileRefPattern = new RegExp(`^${UUID_SHAPE_SOURCE}#${LOG_ARCHIVE_ENTRY_NAME_PATTERN.source.slice(1)}`);
const fileRef = z.string()
  .refine(value => [...value].length <= ROUND_LOG_FILE_REF_MAX)
  .regex(fileRefPattern)
  .meta({ maxLength: ROUND_LOG_FILE_REF_MAX });
export const roundLogEntryPreviewRequestSchema = z.strictObject({
  roundId: id,
  fileRef,
  line: z.number().int().positive(),
  limit: z.number().int().positive().max(PREVIEW_MAX_ROWS),
});

export const roundLogEntryPreviewSchema = z.strictObject({
  fileRef,
  sha256: sha256Schema,
  lineCount: z.number().int().positive(),
  ...previewWindowFields,
});
