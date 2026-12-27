import type { RefObject } from 'react';
import { drawnColumns, GRID_GAP, PANE_MIN_WIDTH, useElementWidth } from '../board/layout';

/** The first screen among the panes of a tab. Every other pane goes by its side id, which is never empty. */
export const MAIN_PANE = '';
/** The element of a pane, which keeps its place in the page whatever the arrangement is. */
export const paneElementId = (pane: string) => (pane === MAIN_PANE ? 'platform-main' : `platform-side-${pane}`);
/**
 * The frame of every screen while a tab shows more than one. `data-working` alone turns on the accent, so a caller adds no colour. The accent's
 * second pixel is a ring outside the border and moves nothing inside. A card is no Tab stop: it gets focus only when a screen opens or closes, and
 * the accent is always on it then, so there is no second outline. Forced colours drop the ring and one colour both borders: there the outline marks it.
 */
export const SPLIT_CARD = 'min-w-0 rounded-lg border border-border-pane bg-surface-canvas outline-none data-[working=true]:border-accent-primary data-[working=true]:ring-1 data-[working=true]:ring-accent-primary data-[working=true]:forced-active-outline';
/** Space around and between the two cards, px: `p-2` and `gap-2` of `SPLIT_AREA`. */
export const GAP = 8;
export const SPLIT_AREA = 'flex gap-2 bg-surface-pane-floor p-2';
/**
 * A card over the place that the dock gives its pane (`TabDock` sets the variables). While a tab is dragged the pointer goes through to the dock. The
 * close button stands on the line of the maximize button, which a head of one line has higher than a title line. */
export const PLACED_CARD = 'absolute left-(--pane-left) top-(--pane-top) z-1 isolate h-(--pane-height) w-(--pane-width) group-has-data-dock-dragging/panes:pointer-events-none has-[[data-workspace-query-row]+[data-page-head-corner]]:[&>button]:top-1';
/** Alone in its group the card covers the tab too, but for its handle at the top left corner, and the head makes room for that. */
export const LONE_CARD = '[clip-path:polygon(evenodd,-6px_-6px,calc(100%+6px)_-6px,calc(100%+6px)_calc(100%+6px),-6px_calc(100%+6px),-6px_-6px,9px_9px,27px_9px,27px_33px,9px_33px,9px_9px,-6px_-6px)] [&_[data-workspace-query-row]_[data-platform-page-title]]:ml-4 [&_header:has([data-platform-page-title])]:pl-8';
/** Under the tabs of a group, whose frame has the border and the working mark. */
export const GROUPED_CARD = 'rounded-t-none border-0 data-[working=true]:ring-0';
/** The handle between two screens. It is a control, so it needs 3:1 on the floor, which `border-pane` and the default colour do not reach. */
export const SPLIT_GRIP = 'bg-border-control';
/** One of two cards that stand over each other; the caller sets `--stacked-min-height` (`STACKED_PANE_MIN_HEIGHT`). */
export const STACKED_CARD = 'h-[calc(50%-0.75rem)] min-h-(--stacked-min-height) shrink-0';

/**
 * The two halves of the content area. Where a half would fall under a pane's narrowest width they stack, without a splitter. `share` is the
 * width of the first one in percent, which the shown tab keeps (`useMenuTabs`).
 */
export function useSideSplit(area: RefObject<HTMLElement | null>, split: boolean, share: number, onShare: (share: number) => void) {
  // The width inside the padding, so only the gap between the two is left to take off.
  const width = useElementWidth(area, split);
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
      onChange: ([first]: number[]) => { onShare(first); },
    },
  };
}
