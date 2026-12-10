import { z } from 'zod/v4';
import { PREVIEW_MAX_CELL_CHARS, PREVIEW_MAX_COLUMNS, PREVIEW_MAX_ROWS } from './round-log-preview-policy.ts';
import { sha256Schema } from './values.ts';

/** The longest sheet name a preview names or takes; a row citation of a sheet (#3807 d) takes the same bound. */
export const ATTACHMENT_PREVIEW_SHEET_NAME_MAX = 128;
/** How a text file is split into cells; a row citation of a text file (#3807 d) names the delimiter its preview used. */
export const ATTACHMENT_PREVIEW_DELIMITERS = ['comma', 'tab', 'none'] as const;

const attachmentId = z.string().min(1);
const sourceRow = z.number().int().min(1);
const sheetName = z.string().max(ATTACHMENT_PREVIEW_SHEET_NAME_MAX);
const delimiter = z.enum(ATTACHMENT_PREVIEW_DELIMITERS);
/** One set for request and answer, so a detected encoding can be sent back as it came. */
const encoding = z.enum(['utf-8', 'cp949', 'utf-8-bom']);
const maxSheets = 64;
const resume = z.string().max(512);

export const attachmentPreviewRequestSchema = z.strictObject({
  attachmentId,
  sheet: sheetName.optional(),
  from: sourceRow,
  limit: z.number().int().min(1).max(PREVIEW_MAX_ROWS),
  encoding: encoding.optional(),
  delimiter: delimiter.optional(),
  resume: resume.optional(),
});

/** Fields both formats share; `nextFrom` is the `from` of the next window, null when no rows remain. */
export const previewWindowFields = {
  encodingReplaced: z.boolean(),
  rows: z.array(z.strictObject({
    /** First physical line of the record, one-based from the source and counting the header, independent of the requested window. */
    row: sourceRow,
    cells: z.array(z.string().max(PREVIEW_MAX_CELL_CHARS)).max(PREVIEW_MAX_COLUMNS),
  })).max(PREVIEW_MAX_ROWS),
  nextFrom: sourceRow.nullable(),
  truncated: z.strictObject({ columns: z.boolean(), cells: z.boolean() }),
};
const previewFields = { attachmentId, sha256: sha256Schema, ...previewWindowFields };
const sheetList = z.array(z.strictObject({ name: sheetName }));

export const attachmentPreviewSchema = z.discriminatedUnion('format', [
  // A text file is always decoded with some encoding and split by some delimiter (`none` included); a sheet has neither.
  z.strictObject({ ...previewFields, format: z.literal('text'), encoding, delimiter, sheet: z.null(), sheets: sheetList.max(0), resume: resume.min(1).nullable().optional() }),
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
