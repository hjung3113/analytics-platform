import { toClipboardHtml, toTsv } from '../table/tableExport';
import type { FilePreviewRange } from './rowRange';
import { WINDOW_ROWS, type FilePreviewFetch, type PreviewData, type PreviewRow } from './usePreviewWindows';

export function readCopyRows(data: PreviewData, { rowFrom, rowTo }: Pick<FilePreviewRange, 'rowFrom' | 'rowTo'>) {
  const selected: PreviewRow[] = [];
  for (const page of data.pages) {
    if (page.first > rowTo) break;
    if (page.last < rowFrom) continue;
    const rows = data.cache.get(page.from);
    if (!rows) {
      if (rowFrom === 1 && rowTo === 1 && data.pinned) return [data.pinned];
      return 'copyRowsUnavailable';
    }
    for (const row of rows) {
      if (row.row >= rowFrom && row.row <= rowTo) selected.push(row);
    }
    if (selected.length > WINDOW_ROWS) return 'copyLimit';
  }
  return selected.length > 0 ? selected : 'copyRowsUnavailable';
}

/** A citation can open below the header. Load only the first row through the same authorized preview port. */
export async function fetchCopyHeader(data: PreviewData, fetch: FilePreviewFetch, signal: AbortSignal): Promise<PreviewRow | undefined> {
  const { attachmentId, sha256, sheet, encoding, delimiter } = data.format;
  const options = sheet === null ? { encoding: encoding ?? undefined, delimiter: delimiter ?? undefined } : { sheet };
  try {
    const response = await fetch({ attachmentId, from: 1, limit: 1, ...options }, signal);
    if (typeof response === 'string' || response.attachmentId !== attachmentId || response.sha256 !== sha256 ||
        response.sheet !== sheet || response.encoding !== encoding || response.delimiter !== delimiter || response.rows.length !== 1) return undefined;
    const row = response.rows[0];
    if (sheet === null && row?.row !== 1) return undefined;
    return row;
  } catch {
    // The dialog reports an unreadable header and the clipboard is left alone.
    return undefined;
  }
}

export function serializePreviewRows(header: PreviewRow, selected: PreviewRow[]) {
  const cells = selected.filter(({ row }) => row !== header.row).map(row => row.cells);
  return { tsv: toTsv(header.cells, cells), html: toClipboardHtml(header.cells, cells) };
}
