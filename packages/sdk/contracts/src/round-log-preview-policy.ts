/** Shared wire and reader limits for an attachment preview. */
export const ROUND_LOG_FILE_REF_MAX = 1024; // Unicode code points, as in JSON Schema maxLength.
export const PREVIEW_MAX_ROWS = 500;
export const PREVIEW_MAX_COLUMNS = 200;
export const PREVIEW_MAX_CELL_CHARS = 2_000;
export const PREVIEW_WINDOW_MAX_CHARS = 2_000_000;

export const ROUND_LOG_ENTRY_PREVIEW_ID = 'logLifecycle.roundLogEntryPreview';
export const ROUND_LOG_ENTRY_PREVIEW_PARAMS = { roundId: true, fileRef: true, line: true, limit: true } as const;
export const ROUND_LOG_ENTRY_PREVIEW_INVALID = 'invalid round log entry preview params';
export const ROUND_LOG_PREVIEW_REFUSALS = {
  'preview.not_found': 'ok',
  'preview.line_out_of_range': 'error',
  'preview.unsupported': 'error',
  'preview.too_large': 'too_large',
  'preview.timeout': 'timeout',
} as const;

export type RoundLogPreviewRefusal = keyof typeof ROUND_LOG_PREVIEW_REFUSALS;
export type RoundLogEntryPreviewRequest = { roundId: string; fileRef: string; line: number; limit: number };
export type RoundLogEntryPreview = {
  fileRef: string;
  sha256: string;
  lineCount: number;
  rows: { row: number; cells: string[] }[];
  nextFrom: number | null;
  truncated: { columns: boolean; cells: boolean };
  encodingReplaced: boolean;
};

export function splitRoundLogFileRef(fileRef: string) {
  if ([...fileRef].length > ROUND_LOG_FILE_REF_MAX) return null;
  const separator = fileRef.indexOf('#');
  if (separator < 0) return null;
  return { attachmentId: fileRef.slice(0, separator), entryName: fileRef.slice(separator + 1) };
}
