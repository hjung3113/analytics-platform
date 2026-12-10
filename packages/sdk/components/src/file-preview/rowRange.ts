import { PREVIEW_DELIMITERS, type RowReference } from '@ap/contracts';

type SourceRows = Pick<RowReference, 'rowFrom' | 'rowTo'>;

/** Inclusive source row bounds, with optional stored interpretation (both settings null uses the server defaults). */
export type FilePreviewRange = Pick<RowReference, 'sheet' | 'rowFrom' | 'rowTo' | 'delimiter'>;
export type FilePreviewInitialRange = FilePreviewRange;
export type RowPosition = { row: number; index: number };
export type RowSelection = { anchor: Pick<RowPosition, 'row'>; end: Pick<RowPosition, 'row'> };
export type RowPickOptions = { extend: boolean; from?: RowPosition; modifier?: boolean };

export function isPreviewDelimiter(value: unknown): value is (typeof PREVIEW_DELIMITERS)[number] {
  return PREVIEW_DELIMITERS.some(delimiter => delimiter === value);
}

export function selectedBounds(selection: RowSelection): SourceRows {
  const { anchor, end } = selection;
  return { rowFrom: Math.min(anchor.row, end.row), rowTo: Math.max(anchor.row, end.row) };
}

export function readInitialRange(range: FilePreviewInitialRange | undefined): FilePreviewRange | null {
  if (!range) return null;
  const { rowFrom, rowTo, sheet, delimiter } = range;
  if (!Number.isSafeInteger(rowFrom) || !Number.isSafeInteger(rowTo) || rowFrom < 1 || rowTo < rowFrom) return null;
  if (sheet && delimiter === null) return range;
  if (sheet === null && (delimiter === null || isPreviewDelimiter(delimiter))) return range;
  return null;
}
