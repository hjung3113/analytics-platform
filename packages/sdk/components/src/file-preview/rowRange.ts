import { isPreviewDelimiter, type FilePreviewWindow } from './usePreviewWindows';

type SourceRows = { rowFrom: number; rowTo: number };
type PreviewDelimiter = NonNullable<FilePreviewWindow['delimiter']>;

/**
 * The interpretation and inclusive source row bounds to store in a reference. Same fields and meaning as `RowReference`
 * in `packages/feature/shared/src/row-reference.ts` (the stored citation); the SDK cannot import a feature package.
 */
export type FilePreviewRange = SourceRows & (
  | { sheet: string; delimiter: null }
  | { sheet: null; delimiter: PreviewDelimiter }
);

/** A range read from storage. The preview only sends a recognized delimiter. */
export type FilePreviewInitialRange = SourceRows & { sheet: string | null; delimiter: string | null };
export type RowSelection = { anchor: number; end: number };

export function selectedBounds(selection: RowSelection): SourceRows {
  return { rowFrom: Math.min(selection.anchor, selection.end), rowTo: Math.max(selection.anchor, selection.end) };
}

export function readInitialRange(range: FilePreviewInitialRange | undefined): FilePreviewRange | null {
  if (!range) return null;
  const { rowFrom, rowTo, sheet, delimiter } = range;
  if (!Number.isSafeInteger(rowFrom) || !Number.isSafeInteger(rowTo) || rowFrom < 1 || rowTo < rowFrom) return null;
  if (sheet !== null && delimiter === null) return { rowFrom, rowTo, sheet, delimiter };
  if (sheet === null && isPreviewDelimiter(delimiter)) return { rowFrom, rowTo, sheet, delimiter };
  return null;
}
