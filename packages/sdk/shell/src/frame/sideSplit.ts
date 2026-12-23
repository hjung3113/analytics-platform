import { useState, type RefObject } from 'react';
import { drawnColumns, GRID_GAP, PANE_MIN_WIDTH, useElementWidth } from '../board/layout';

export type WorkingScreen = 'main' | 'side';
/** The frame both screens get while two are shown. The caller adds the border colour, which also says where focus is, so there is no ring. */
export const SPLIT_CARD = 'min-w-0 rounded-lg border bg-surface-canvas outline-none';
/** Space around and between the two cards, px: `p-2` and `gap-2` of `SPLIT_AREA`. */
const GAP = 8;
export const SPLIT_AREA = 'flex gap-2 p-2';
/** One of two cards that stand over each other; the caller sets `--stacked-min-height` (`STACKED_PANE_MIN_HEIGHT`). */
export const STACKED_CARD = 'h-[calc(50%-0.75rem)] min-h-(--stacked-min-height) shrink-0';

/**
 * The two halves of the content area. Where a half would fall under a pane's narrowest width they stack, without a splitter. The share is
 * the person's for as long as two screens are shown; the next split starts at halves again.
 */
export function useSideSplit(area: RefObject<HTMLElement | null>, split: boolean) {
  // The width inside the padding, so only the gap between the two is left to take off.
  const width = useElementWidth(area, split);
  const [share, setShare] = useState(50);
  if (!split && share !== 50) setShare(50);
  const track = width - GAP;
  const stacked = drawnColumns(2, track + GRID_GAP) === 1;
  const least = track > 0 ? Math.min(50, PANE_MIN_WIDTH / track * 100) : 50;
  const drawn = Math.max(least, Math.min(100 - least, share));
  return {
    stacked,
    /** Width of the first card while the two stand side by side. */
    basis: `calc((100% - ${GAP}px) * ${drawn / 100})`,
    splitter: stacked || track <= 0 ? null : {
      value: drawn, kept: [share, 100 - share], bounds: { min: least, max: 100 - least }, extent: track, placement: { left: GAP + track * drawn / 100, top: GAP, width: GAP, height: `calc(100% - ${2 * GAP}px)` },
      onChange: ([first]: number[]) => { setShare(first); },
    },
  };
}
