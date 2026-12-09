import {
  dataFileExtension, detectTextPreviewDelimiter, isUuid, PREVIEW_DELIMITERS, PREVIEW_ENCODINGS,
  TEXT_PREVIEW_DELIMITER_BY_EXTENSION,
  type FilePreviewRequest, type FilePreviewWindow,
} from '@ap/contracts';
import { MockRequestError } from './query/endpoints';

const SAMPLE_ROWS = 61;
const SAMPLE_SHEETS = [{ name: 'Summary' }, { name: 'Rows' }];
const MAX_ROWS = 500;
const MAX_SHEET = 128;
const MAX_RESUME = 512;

const sampleRows = Array.from({ length: SAMPLE_ROWS }, (_, index) => {
  const row = index + 1;
  const cells = row === 1 ? ['Time', 'Equipment', 'Event', 'Value']
    : [`2026-12-04 09:00:${String(index % 60).padStart(2, '0')}`, 'EQ-A01', 'STEP_OUT', String(row)];
  return { row, cells };
});
const sampleTabLines = sampleRows.map(({ cells }) => cells.join('\t'));
const sampleTextDelimiter = detectTextPreviewDelimiter(sampleTabLines.join('\n'), { complete: true });

export function mockPreviewParamsError(parentId: unknown, params: FilePreviewRequest): string | null {
  const { attachmentId, from, limit, sheet, delimiter, encoding, resume } = params;
  const valid = typeof parentId === 'string' && isUuid(parentId) && typeof attachmentId === 'string' && isUuid(attachmentId)
    && Number.isSafeInteger(from) && from >= 1 && Number.isInteger(limit) && limit >= 1 && limit <= MAX_ROWS
    && (sheet === undefined || (typeof sheet === 'string' && sheet.length <= MAX_SHEET))
    && (delimiter === undefined || PREVIEW_DELIMITERS.includes(delimiter))
    && (encoding === undefined || PREVIEW_ENCODINGS.includes(encoding))
    && (resume === undefined || (typeof resume === 'string' && resume.length <= MAX_RESUME));
  return valid ? null : 'invalid attachment preview params';
}

/** Both mock parents supply only a file that is still active and visible on that parent. */
export function mockFilePreview(request: FilePreviewRequest, file: { fileName: string; sha256: string } | undefined): FilePreviewWindow {
  if (!file) throw new MockRequestError('preview.not_found', 'ok');
  const extension = dataFileExtension(file.fileName);
  if (!extension) throw new MockRequestError('preview.unsupported');
  const { from, limit } = request;
  const end = Math.min(SAMPLE_ROWS + 1, from + limit);
  const rows = sampleRows.slice(from - 1, end - 1).map(({ row, cells }) => ({ row, cells: [...cells] }));
  const base = {
    attachmentId: request.attachmentId.toLowerCase(), sha256: file.sha256, encodingReplaced: false,
    rows, nextFrom: end <= SAMPLE_ROWS ? end : null, truncated: { columns: false, cells: false },
  };
  if (extension === '.xlsx') {
    const sheet = request.sheet ?? SAMPLE_SHEETS[0]!.name;
    if (!SAMPLE_SHEETS.some(candidate => candidate.name === sheet) || request.delimiter !== undefined || request.encoding !== undefined) {
      throw new MockRequestError('preview.unsupported');
    }
    return { ...base, format: 'sheet', sheet, sheets: SAMPLE_SHEETS, encoding: null, delimiter: null };
  }
  if (request.sheet !== undefined) throw new MockRequestError('preview.unsupported');
  const fixedDelimiter = TEXT_PREVIEW_DELIMITER_BY_EXTENSION[extension];
  const delimiter = request.delimiter ?? fixedDelimiter ?? sampleTextDelimiter;
  return {
    ...base, format: 'text', sheet: null, sheets: [], encoding: request.encoding ?? 'utf-8', delimiter,
    rows: rows.map(({ row, cells }) => {
      if (fixedDelimiter) return { row, cells: delimiter === 'none' ? [cells.join(' ')] : cells };
      if (delimiter === 'tab') return { row, cells };
      const source = sampleTabLines[row - 1]!;
      return { row, cells: delimiter === 'none' ? [source] : source.split(',') };
    }),
  };
}
