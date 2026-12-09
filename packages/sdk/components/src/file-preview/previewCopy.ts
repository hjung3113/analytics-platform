import { toClipboardHtml, toTsv } from '../table/tableExport';
import type { FilePreviewWindow } from '@ap/contracts';
import type { FilePreviewRange } from './rowRange';
import { isPreviewRefusal, WINDOW_ROWS, type FilePreviewFetch, type PreviewData, type PreviewRefusal, type PreviewRow } from './usePreviewWindows';

export function readCopyRows(data: PreviewData, { rowFrom, rowTo }: Pick<FilePreviewRange, 'rowFrom' | 'rowTo'>, recordCount?: number) {
  if (recordCount !== undefined && recordCount > WINDOW_ROWS) return 'copyLimit';
  if (rowFrom === 1 && rowTo === 1 && data.pinned) return [data.pinned];
  const selected: PreviewRow[] = [];
  let minimumCount = 0;
  let missing = false;
  for (const page of data.pages) {
    if (page.first > rowTo) break;
    if (page.last < rowFrom) continue;
    const rows = data.cache.get(page.from);
    if (rows) {
      const before = selected.length;
      for (const row of rows) {
        if (row.row >= rowFrom && row.row <= rowTo) selected.push(row);
      }
      minimumCount += selected.length - before;
    } else {
      missing = true;
      // Each excluded row number can account for at most one record, even on a sparse sheet.
      const outside = Math.max(0, rowFrom - page.first) + Math.max(0, page.last - rowTo);
      minimumCount += Math.max(0, page.count - outside);
    }
    if (minimumCount > WINDOW_ROWS) return 'copyLimit';
  }
  return !missing && selected.length > 0 ? selected : 'copyRowsUnavailable';
}

export type CopyHeader = { row: PreviewRow } & Pick<FilePreviewWindow, 'truncated' | 'encodingReplaced'>;

/** A citation can open below the header. Load only the first row through the same authorized preview port. */
export async function fetchCopyHeader(data: PreviewData, fetch: FilePreviewFetch, signal: AbortSignal): Promise<CopyHeader | PreviewRefusal | undefined> {
  const { attachmentId, sha256, sheet, encoding, delimiter } = data.format;
  const options = sheet === null ? { encoding: encoding ?? undefined, delimiter: delimiter ?? undefined } : { sheet };
  try {
    const response = await fetch({ attachmentId, from: 1, limit: 1, ...options }, signal);
    if (isPreviewRefusal(response)) return response;
    if (typeof response === 'string' || response.attachmentId !== attachmentId || response.sha256 !== sha256 ||
        response.sheet !== sheet || response.encoding !== encoding || response.delimiter !== delimiter || response.rows.length !== 1) return undefined;
    const row = response.rows[0];
    if (!row || (sheet === null && row.row !== 1)) return undefined;
    return { row, truncated: response.truncated, encodingReplaced: response.encodingReplaced };
  } catch {
    // The dialog reports an unreadable header and the clipboard is left alone.
    return undefined;
  }
}

export function serializePreviewRows(header: PreviewRow, selected: PreviewRow[]) {
  const cells = selected.filter(({ row }) => row !== header.row).map(row => row.cells);
  return { tsv: toTsv(header.cells, cells), html: toClipboardHtml(header.cells, cells) };
}
