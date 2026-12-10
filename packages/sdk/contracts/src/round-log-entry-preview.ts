import { isUuid } from './adapter/uuid-shape.js';
import { validLogArchiveEntryName } from './adapter/log-archive.js';

import {
  PREVIEW_MAX_ROWS, PREVIEW_MAX_COLUMNS, PREVIEW_MAX_CELL_CHARS, PREVIEW_WINDOW_MAX_CHARS,
  splitRoundLogFileRef, type RoundLogEntryPreview,
} from './round-log-preview-policy.js';

export function parseRoundLogFileRef(fileRef: string) {
  const ref = splitRoundLogFileRef(fileRef);
  if (!ref) return null;
  const { attachmentId, entryName } = ref;
  if (!isUuid(attachmentId) || !validLogArchiveEntryName(entryName)) return null;
  return { attachmentId: attachmentId.toLowerCase(), entryName };
}

export function validRoundLogPreviewParams(params: Record<string, unknown>): boolean {
  const { roundId, fileRef, line, limit } = params;
  return typeof roundId === 'string' && isUuid(roundId) && typeof fileRef === 'string' &&
    parseRoundLogFileRef(fileRef) !== null && typeof line === 'number' && Number.isSafeInteger(line) && line > 0 &&
    typeof limit === 'number' && Number.isInteger(limit) && limit > 0 && limit <= PREVIEW_MAX_ROWS;
}

/** Draft standard-log formats (#3933 §8). Null means a field or marker still awaits confirmation. */
const LOG_FORMATS = {
  fallback: '1.2',
  versions: {
    '1.2': { detect: { firstLine: null }, delimiters: ['\t', ','], types: null, udd: ['key', 'value'] },
    '2.0': {
      detect: { firstLine: null }, delimiters: ['\t', ','],
      prefix: ['date', 'time', 'type', 'moduleid'],
      types: { FNC: { columns: null }, XFR: { columns: null }, PRC: { columns: null }, LEH: { columns: null }, CFG: { columns: null } },
      udd: ['key', 'value', 'unit'],
    },
  },
} as const;

const MAX_RECORD_CHARS = 4 * 1024 * 1024;
type WindowRows = Pick<RoundLogEntryPreview, 'rows' | 'nextFrom' | 'truncated' | 'encodingReplaced'>;
type ReadWindow = ({ ok: true } & WindowRows) | { ok: false; code: 'preview.too_large' };

function formatFor(firstLine: string) {
  return Object.values(LOG_FORMATS.versions).find(({ detect }) => detect.firstLine === firstLine)
    ?? LOG_FORMATS.versions[LOG_FORMATS.fallback];
}

function cellsOf(line: string, format: ReturnType<typeof formatFor>) {
  const delimiter = format.delimiters.find(candidate => line.includes(candidate));
  const cells: string[] = [];
  let from = 0;
  let clipped = false;
  for (;;) {
    const boundary = delimiter ? line.indexOf(delimiter, from) : -1;
    const end = boundary < 0 ? line.length : boundary;
    let clip = Math.min(end, from + PREVIEW_MAX_CELL_CHARS);
    if (clip !== end) {
      const unit = line.charCodeAt(clip - 1);
      if (unit >= 0xd800 && unit <= 0xdbff) clip--;
      clipped = true;
    }
    // A substring can keep the entire decoded record alive after the window advances.
    const units: number[] = [];
    for (let i = from; i < clip; i++) units.push(line.charCodeAt(i));
    cells.push(String.fromCharCode(...units));
    if (boundary < 0 || cells.length === PREVIEW_MAX_COLUMNS) {
      return { cells, clipped, extraColumns: boundary >= 0 };
    }
    from = boundary + 1;
  }
}

/** Parse physical lines without retaining skipped text or the rest of the entry. The caller owns stream integrity. */
export async function readRoundLogWindow(
  source: AsyncIterable<string>,
  { from, limit, lineCount }: { from: number; limit: number; lineCount: number },
): Promise<ReadWindow> {
  const rows: WindowRows['rows'] = [];
  const truncated = { columns: false, cells: false };
  const readsMarker = Object.values(LOG_FORMATS.versions).some(({ detect }) => detect.firstLine !== null);
  let format = LOG_FORMATS.versions[LOG_FORMATS.fallback] as ReturnType<typeof formatFor>;
  let encodingReplaced = false;
  let nextFrom: number | null = null;
  let totalChars = 0;
  let row = 1;
  let record = '';
  let skipLF = false;
  let oversized = false;
  let firstRecordTooLarge = false;

  function finishRow() {
    if (row === 1) format = formatFor(record);
    if (row >= from) {
      if (oversized) {
        if (!rows.length) firstRecordTooLarge = true;
        else nextFrom = row;
        return;
      }
      const { cells, clipped, extraColumns } = cellsOf(record, format);
      const chars = cells.reduce((sum, cell) => sum + cell.length, 0);
      if (totalChars + chars > PREVIEW_WINDOW_MAX_CHARS) {
        nextFrom = row;
        return;
      }
      rows.push({ row, cells });
      truncated.columns ||= extraColumns;
      truncated.cells ||= clipped;
      encodingReplaced ||= record.includes('\ufffd');
      totalChars += chars;
      if (rows.length === limit && row < lineCount) nextFrom = row + 1;
    }
    row++;
    record = '';
    oversized = false;
  }

  function append(piece: string) {
    if (row < from && !(row === 1 && readsMarker)) return;
    oversized ||= record.length + piece.length > MAX_RECORD_CHARS;
    if (!oversized) record += piece;
  }

  for await (const chunk of source) {
    // Drain the stream even after filling the window so the caller verifies the entire selected entry.
    if (nextFrom !== null || firstRecordTooLarge || row > lineCount) continue;
    const breaks = /[\r\n]/g;
    let at = 0;
    for (const match of chunk.matchAll(breaks)) {
      const offset = match.index;
      if (!(skipLF && offset === at && match[0] === '\n')) {
        append(chunk.slice(at, offset));
        finishRow();
        if (nextFrom !== null || firstRecordTooLarge || row > lineCount) break;
      }
      skipLF = match[0] === '\r';
      at = offset + 1;
    }
    if (at < chunk.length && nextFrom === null && !firstRecordTooLarge && row <= lineCount) {
      append(chunk.slice(at));
      skipLF = false;
    }
  }
  if (nextFrom === null && !firstRecordTooLarge && row <= lineCount) finishRow();
  if (firstRecordTooLarge) return { ok: false, code: 'preview.too_large' };
  return { ok: true, rows, nextFrom, truncated, encodingReplaced };
}
