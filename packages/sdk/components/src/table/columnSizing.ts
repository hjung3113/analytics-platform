import type { PlatformColumn } from './PlatformDataTable';
import { columnMinWidth } from './columnPresentation';
import { TABLE_SIZE_STEPS, type TableSize } from './tableSize';

export const DEFAULT_COLUMN_WIDTH = 150;
export const MIN_COLUMN_WIDTH = 60;
export const MAX_COLUMN_WIDTH = 600;
/** The width the engine renders for a declared size: `defaultColumn` min/max apply to every column, `_select` included (40 → 60). */
export const renderedWidth = (size: number) => Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, size));

export function defaultColumnWidth<T>(column: PlatformColumn<T>, tableSize: TableSize) {
  const widthScale = TABLE_SIZE_STEPS[tableSize].widthScale;
  return renderedWidth(Math.max(columnMinWidth(column, tableSize) ?? MIN_COLUMN_WIDTH,
    Math.round((column.size ?? DEFAULT_COLUMN_WIDTH) * widthScale)));
}
