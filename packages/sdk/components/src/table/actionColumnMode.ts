import { columnGroupGrowthShares } from './columnGroups';
import { ACTION_PIN_MIN_SCROLL } from './tableFit';

export const ACTION_COLUMN_WIDTH = 128;
/** Icon-only action column: two 32px icon buttons and a 4px gap fit with `px-0`. */
const COMPACT_ACTION_WIDTH = 72;
/** A table narrower than this (a detail drawer beside it) takes the compact action column when columns are scrolled off anyway, so the freed 56px shows more data. */
const NARROW_TABLE_WIDTH = 800;
const PIN_EDGE_FADE_WIDTH = 20; // FADE_BASE uses w-5.
export const SCROLL_EDGE_TOLERANCE = 1;

type ActionWidths = {
  viewport: number | null;
  selection: number;
  leftPinned: number;
  data: number;
  center: () => readonly { clipWidth?: number; leafWidths: readonly number[] }[];
};

/** The action column only pins when the scrollport keeps enough space beside the left pins (ADR-0037). */
export function actionColumnMode(widths: ActionWidths) {
  const { viewport, selection, leftPinned, data, center } = widths;
  const fitsFull = viewport === null || viewport === 0 || viewport >= leftPinned + ACTION_COLUMN_WIDTH + ACTION_PIN_MIN_SCROLL;
  let compact = false;
  if (viewport !== null && viewport > 0) {
    if (!fitsFull) compact = viewport >= leftPinned + COMPACT_ACTION_WIDTH + ACTION_PIN_MIN_SCROLL;
    else if (viewport < NARROW_TABLE_WIDTH) compact = data > viewport + ACTION_COLUMN_WIDTH;
    else if (viewport > NARROW_TABLE_WIDTH) {
      const clearEdge = (actionWidth: number) => {
        const pinStart = viewport - actionWidth;
        return data - pinStart > SCROLL_EDGE_TOLERANCE ? pinStart - PIN_EDGE_FADE_WIDTH : pinStart;
      };
      const fullEdge = clearEdge(ACTION_COLUMN_WIDTH);
      if (data > fullEdge) compact = revealsColumn(center(), selection + leftPinned, fullEdge, clearEdge(COMPACT_ACTION_WIDTH));
    }
  }
  return { compact, pinned: fitsFull || compact, width: compact ? COMPACT_ACTION_WIDTH : ACTION_COLUMN_WIDTH };
}

function revealsColumn(units: ReturnType<ActionWidths['center']>, start: number, fullEdge: number, compactEdge: number) {
  let unitStart = start;
  for (const { clipWidth, leafWidths } of units) {
    const unitEnd = unitStart + (clipWidth ?? leafWidths.reduce((sum, width) => sum + width, 0));
    const growth = clipWidth === undefined ? [] : columnGroupGrowthShares(clipWidth, leafWidths);
    let leafEnd = unitStart;
    for (const [index, width] of leafWidths.entries()) {
      leafEnd += width + (growth[index] ?? 0);
      if (leafEnd <= unitEnd && leafEnd > fullEdge && leafEnd <= compactEdge) return true;
    }
    unitStart = unitEnd;
  }
  return false;
}
