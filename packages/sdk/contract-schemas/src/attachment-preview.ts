import { z } from 'zod/v4';
import { sha256Schema } from './values.ts';

const attachmentId = z.string().min(1);
const sourceRow = z.number().int().min(1);
const sheetName = z.string().max(128);
const delimiter = z.enum(['comma', 'tab', 'none']);
/** One set for request and answer, so a detected encoding can be sent back as it came. */
const encoding = z.enum(['utf-8', 'cp949', 'utf-8-bom']);
const maxRows = 500;
const maxColumns = 200;
const maxCellLength = 2_000;
const maxSheets = 64;

export const attachmentPreviewRequestSchema = z.strictObject({
  attachmentId,
  sheet: sheetName.optional(),
  from: sourceRow,
  limit: z.number().int().min(1).max(maxRows),
  encoding: encoding.optional(),
  delimiter: delimiter.optional(),
});

/** Fields both formats share; `nextFrom` is the `from` of the next window, null when no rows remain. */
const previewFields = {
  attachmentId,
  sha256: sha256Schema,
  encodingReplaced: z.boolean(),
  rows: z.array(z.strictObject({
    /** First physical line of the record, one-based from the source and counting the header, independent of the requested window. */
    row: sourceRow,
    cells: z.array(z.string().max(maxCellLength)).max(maxColumns),
  })).max(maxRows),
  nextFrom: sourceRow.nullable(),
  truncated: z.strictObject({ columns: z.boolean(), cells: z.boolean() }),
};
const sheetList = z.array(z.strictObject({ name: sheetName }));

export const attachmentPreviewSchema = z.discriminatedUnion('format', [
  // A text file is always decoded with some encoding and split by some delimiter (`none` included); a sheet has neither.
  z.strictObject({ ...previewFields, format: z.literal('text'), encoding, delimiter, sheet: z.null(), sheets: sheetList.max(0) }),
  z.strictObject({ ...previewFields, format: z.literal('sheet'), encoding: z.null(), delimiter: z.null(), sheet: sheetName, sheets: sheetList.max(maxSheets) }),
]);

export const ATTACHMENT_PREVIEW_ERROR_CODES = [
  'preview.too_large',
  'preview.timeout',
  'preview.unsupported',
  'preview.not_found',
] as const;

export type AttachmentPreviewRequest = z.infer<typeof attachmentPreviewRequestSchema>;
export type AttachmentPreview = z.infer<typeof attachmentPreviewSchema>;
export type AttachmentPreviewErrorCode = (typeof ATTACHMENT_PREVIEW_ERROR_CODES)[number];
