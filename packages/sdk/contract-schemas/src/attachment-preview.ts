import { z } from 'zod/v4';
import { sha256Schema } from './values.ts';

const attachmentId = z.string().min(1);
const sourceRow = z.number().int().min(1);
const sheetName = z.string().max(128);
const delimiter = z.enum(['comma', 'tab', 'none']);
const requestEncoding = z.enum(['utf-8', 'cp949']);
const maxRows = 500;
const maxColumns = 200;
const maxCellLength = 2_000;
const maxSheets = 64;

export const attachmentPreviewRequestSchema = z.strictObject({
  attachmentId,
  sheet: sheetName.optional(),
  from: sourceRow,
  limit: z.number().int().min(1).max(maxRows),
  encoding: requestEncoding.optional(),
  delimiter: delimiter.optional(),
});

const previewFields = {
  attachmentId,
  sha256: sha256Schema,
  encoding: z.enum([...requestEncoding.options, 'utf-8-bom']).nullable(),
  encodingReplaced: z.boolean(),
  delimiter: delimiter.nullable(),
  sheet: z.string().nullable(),
  rows: z.array(z.strictObject({
    /** One-based source row, counting the header, independent of the requested window. */
    row: sourceRow,
    cells: z.array(z.string().max(maxCellLength)).max(maxColumns),
  })).max(maxRows),
  more: z.boolean(),
  truncated: z.strictObject({ columns: z.boolean(), cells: z.boolean() }),
};
const sheetList = z.array(z.strictObject({ name: sheetName }));

export const attachmentPreviewSchema = z.discriminatedUnion('format', [
  z.strictObject({ ...previewFields, format: z.literal('text'), sheets: sheetList.max(0) }),
  z.strictObject({ ...previewFields, format: z.literal('sheet'), sheets: sheetList.max(maxSheets) }),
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
