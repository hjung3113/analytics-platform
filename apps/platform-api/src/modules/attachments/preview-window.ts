import type { AttachmentPreview } from '@ap/contract-schemas';

/** Wall-clock budget of one preview read (10 s); past it the answer is `preview.timeout` and the source is destroyed. */
export const PREVIEW_BUDGET_MS = 10_000;
/** Columns a row carries; more are cut (`truncated.columns`). The contract's cap (`attachmentPreviewSchema`). */
export const PREVIEW_MAX_COLUMNS = 200;
/** Characters (UTF-16 units) a cell carries; more are cut (`truncated.cells`). The contract's cap. */
export const PREVIEW_MAX_CELL_CHARS = 2_000;
/**
 * Characters of cells one window carries (after the caps): 500 rows of 200 full cells would be 200 M characters. A window
 * that reaches it ends early with `nextFrom` at the next record, so the reader pages on instead of losing rows.
 */
export const PREVIEW_WINDOW_MAX_CHARS = 2_000_000;

type WindowRows = Pick<AttachmentPreview, 'rows' | 'nextFrom' | 'truncated' | 'encodingReplaced'>;

/** One record of the source with its source row number; `replaced` = a cell held a replacement character. */
interface SourceRecord {
  row: number;
  cells: string[];
  replaced: boolean;
}

/** Cuts a cell to the cap without splitting a surrogate pair. */
function clip(cell: string): string {
  if (cell.length <= PREVIEW_MAX_CELL_CHARS) return cell;
  const end = isHighSurrogate(cell.charCodeAt(PREVIEW_MAX_CELL_CHARS - 1)) ? PREVIEW_MAX_CELL_CHARS - 1 : PREVIEW_MAX_CELL_CHARS;
  return cell.slice(0, end);
}
const HIGH_SURROGATE_FIRST = 0xd800;
const HIGH_SURROGATE_LAST = 0xdbff;
const isHighSurrogate = (code: number) => code >= HIGH_SURROGATE_FIRST && code <= HIGH_SURROGATE_LAST;

export type WindowCollector = ReturnType<typeof windowCollector>;

/**
 * The window, filled record by record in source order and cut to the caps. Complete when the record after it is seen
 * (`nextFrom` = its source row), or by `endBefore`; a reader stops there, which stops the source.
 */
export function windowCollector(window: { from: number; limit: number }) {
  const rows: WindowRows['rows'] = [];
  const truncated = { columns: false, cells: false };
  let encodingReplaced = false;
  let nextFrom: number | null = null;
  let chars = 0;
  return {
    /** The window holds `limit` rows: only where the next record starts is still needed. */
    get full(): boolean {
      return rows.length === window.limit;
    },
    /** Takes the next record of the source; true when the window is complete. */
    accept(record: SourceRecord): boolean {
      if (record.row < window.from) return false;
      const kept = record.cells.slice(0, PREVIEW_MAX_COLUMNS);
      const cells = kept.map(clip);
      const size = cells.reduce((sum, cell) => sum + cell.length, 0);
      if (rows.length === window.limit || (rows.length > 0 && chars + size > PREVIEW_WINDOW_MAX_CHARS)) {
        nextFrom = record.row;
        return true;
      }
      rows.push({ row: record.row, cells });
      chars += size;
      if (record.cells.length > kept.length) truncated.columns = true;
      if (cells.some((cell, i) => cell !== kept[i])) truncated.cells = true;
      if (record.replaced) encodingReplaced = true;
      return false;
    },
    /** The record starting on `row` cannot be read: the window ends before it when it already holds rows (true). */
    endBefore(row: number): boolean {
      if (rows.length === 0) return false;
      nextFrom = row;
      return true;
    },
    result(): WindowRows {
      return { rows, nextFrom, truncated, encodingReplaced };
    },
  };
}
