import { createContext, useLayoutEffect, useState, type RefObject } from 'react';
import { drawnColumns, GRID_GAP, PANE_MIN_WIDTH, useElementWidth } from '../board/layout';

/** The first screen among the panes of a tab. Every other pane goes by its side id, which is never empty. */
export const MAIN_PANE = '';
/** The element of a pane, which keeps its place in the page whatever the arrangement is. */
export const paneElementId = (pane: string) => (pane === MAIN_PANE ? 'platform-main' : `platform-side-${pane}`);
/**
 * Says that the focus is lost among the screens of the shown tab, and which panes would be right for it, best first. It names no other: `usePanes` alone gives the
 * focus, once the arrangement is final. Nothing outside the shell's own frame takes it.
 */
export type LoseFocus = (...prefer: string[]) => void;
export const LoseFocusContext = createContext<LoseFocus>(() => {});
/**
 * The frame of every screen while a tab shows more than one. `data-working` alone turns on the accent, so a caller adds no colour. The accent's
 * second pixel is a ring outside the border and moves nothing inside. A card is no Tab stop: it gets focus only when a screen opens or closes, and
 * the accent is always on it then, so there is no second outline. Forced colours drop the ring and one colour both borders: there the outline marks it.
 */
export const SPLIT_CARD = 'min-w-0 rounded-lg border border-border-pane bg-surface-canvas outline-none data-[working=true]:border-accent-primary data-[working=true]:ring-1 data-[working=true]:ring-accent-primary data-[working=true]:forced-active-outline';
/** Space around and between the two cards, px: `p-2` and `gap-2` of `SPLIT_AREA`. */
export const GAP = 8;
export const SPLIT_AREA = 'flex gap-2 bg-surface-pane-floor p-2';
/** The handle between two screens. It is a control, so it needs 3:1 on the floor, which `border-pane` and the default colour do not reach. */
export const SPLIT_GRIP = 'bg-border-control';
/** One of two cards that stand over each other; the caller sets `--stacked-min-height` (`STACKED_PANE_MIN_HEIGHT`). */
export const STACKED_CARD = 'h-[calc(50%-0.75rem)] min-h-(--stacked-min-height) shrink-0';

/**
 * The two halves of the content area. Where a half would fall under a pane's narrowest width they stack, without a splitter. `share` is the
 * width of the first one in percent, which the shown tab keeps (`useMenuTabs`). `pair` names the tab and side being resized so the splitter
 * ends a drag if either changes and reports each share to the pair it was made in. Without `onShare` nothing can keep a width, so there is no splitter.
 */
export function useSideSplit(
  area: RefObject<HTMLElement | null>,
  pair: { tab: string; side: string } | null,
  share: number,
  onShare: ((tab: string, side: string, share: number) => void) | null,
) {
  const active = pair !== null;
  const measuredWidth = useElementWidth(area, active);
  const [measured, setMeasured] = useState(false);
  if (!active && measured) setMeasured(false);
  useLayoutEffect(() => { if (active) setMeasured(true); }, [active]);
  // The width inside the padding, so only the gap between the two is left to take off.
  const width = measured ? measuredWidth : 0;
  const track = width - GAP;
  const stacked = track > 0 && drawnColumns(2, track + GRID_GAP) === 1;
  const least = track > 0 ? Math.min(50, PANE_MIN_WIDTH / track * 100) : 0;
  const drawn = Math.max(least, Math.min(100 - least, share));
  return {
    stacked,
    /** Width of the first card while the two stand side by side. */
    basis: `calc((100% - ${GAP}px) * ${drawn / 100})`,
    splitter: stacked || track <= 0 || !pair || !onShare ? null : {
      target: JSON.stringify([pair.tab, pair.side]),
      value: drawn, kept: [share, 100 - share], bounds: { min: least, max: 100 - least }, extent: track, placement: { left: GAP + track * drawn / 100, top: GAP, width: GAP, height: `calc(100% - ${2 * GAP}px)` },
      onChange: ([first]: number[]) => { onShare(pair.tab, pair.side, first); },
    },
  };
}
