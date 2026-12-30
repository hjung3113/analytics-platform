import { createContext } from 'react';
import type { Place } from '@ap/kernel/host';
import { drawnColumns, GRID_GAP, PANE_MIN_WIDTH } from '../board/layout';

/** The first screen among the panes of a tab. Every other pane goes by its side id, which is never empty. */
export const MAIN_PANE = '';
/** The element of a pane, which keeps its place in the page whatever the arrangement is. */
export const paneElementId = (pane: string) => (pane === MAIN_PANE ? 'platform-main' : `platform-side-${pane}`);
/**
 * Says that the focus is lost among the screens of the shown tab, and which panes would be right for it, best first. It names no other: `usePanes` alone gives the
 * focus, once the arrangement is final. Nothing outside the shell's own frame takes it.
 */
export type LoseFocus = (...prefer: Place[]) => void;
export const LoseFocusContext = createContext<LoseFocus>(() => {});

/** Reveal the card in its shared scrollport without changing any inner or ancestor offset. */
export function revealPane(area: HTMLElement, pane: HTMLElement, focused: Element = pane, axis: 'horizontal' | 'vertical' = 'horizontal') {
  const vertical = axis === 'vertical';
  const [near, far, size, room, border, extent, scroll] = vertical
    ? ['top', 'bottom', 'height', 'clientHeight', 'clientTop', 'scrollHeight', 'scrollTop'] as const
    : ['left', 'right', 'width', 'clientWidth', 'clientLeft', 'scrollWidth', 'scrollLeft'] as const;
  if (area[extent] <= area[room] || pane.hidden) return;
  const card = pane.getBoundingClientRect();
  if (card[size] === 0) return;
  const target = card[size] > area[room] && focused !== pane ? focused.getBoundingClientRect() : card;
  if (target[size] === 0) return;
  const start = area.getBoundingClientRect()[near] + area[border];
  const end = start + area[room];
  if (target[size] > area[room]) {
    if (target[far] <= start) area[scroll] += Math.floor(target[far] - end);
    else if (target[near] >= end) area[scroll] += Math.ceil(target[near] - start);
  } else if (target[near] <= start - 1) area[scroll] += Math.floor(target[near] - start);
  else if (target[far] >= end + 1) area[scroll] += Math.ceil(target[far] - end);
}
/**
 * The frame of every screen while a tab shows more than one. `data-working` alone turns on the accent, so a caller adds no colour. The accent's
 * second pixel is a ring outside the border and moves nothing inside. A card is no Tab stop: it gets focus only when a screen opens or closes, and
 * the accent is always on it then, so there is no second outline. Forced colours drop the ring and one colour both borders: there the outline marks it.
 */
export const SPLIT_CARD = 'min-w-0 rounded-lg border border-border-pane bg-surface-canvas outline-none data-[working=true]:border-accent-primary data-[working=true]:ring-1 data-[working=true]:ring-accent-primary data-[working=true]:forced-active-outline has-[[data-workspace-query-row]+[data-page-head-corner]]:[&_[data-pane-close]]:top-1';
/** Space around and between the two cards, px: `p-2` and `gap-2` of `SPLIT_AREA`. */
export const GAP = 8;
export const SPLIT_AREA = 'flex gap-2 bg-surface-pane-floor p-2';
/** The handle between two screens. It is a control, so it needs 3:1 on the floor, which `border-pane` and the default colour do not reach. */
export const SPLIT_GRIP = 'bg-border-control';
/** One of two cards that stand over each other; the caller sets `--stacked-min-height` (`STACKED_PANE_MIN_HEIGHT`). */
export const STACKED_CARD = 'h-[calc(50%-0.75rem)] min-h-(--stacked-min-height) shrink-0';

/**
 * The two halves of the content area. Where a half would fall under a pane's narrowest width they stack, without a splitter. `share` is the
 * width of the first one in percent, which the shown tab keeps (`useMenuTabs`). `pair` names the tab and both places so the splitter ends
 * a drag on a change of set and reports to the pair it began in. Without `onShare` nothing can keep a width, so there is no splitter.
 */
export function sideSplit(
  width: number,
  pair: { owner: string; tab: string; ids: readonly [string, string] } | null,
  share: number,
  onShare: ((owner: string, tab: string, pair: readonly [string, string], share: number, final: boolean) => void) | null,
  preview = share,
) {
  const track = width - 3 * GAP;
  const stacked = track > 0 && drawnColumns(2, track + GRID_GAP) === 1;
  const least = track > 0 ? Math.min(50, PANE_MIN_WIDTH / track * 100) : 0;
  const drawn = Math.max(least, Math.min(100 - least, preview));
  return {
    stacked,
    /** Width of the first card while the two stand side by side. */
    basis: `calc((100% - ${GAP}px) * ${drawn / 100})`,
    splitter: stacked || track <= 0 || !pair || !onShare ? null : {
      target: JSON.stringify([pair.owner, pair.tab, ...pair.ids]),
      value: drawn, kept: [share, 100 - share], bounds: { min: least, max: 100 - least }, extent: track, placement: { left: GAP + track * drawn / 100, top: GAP, width: GAP, height: `calc(100% - ${2 * GAP}px)` },
      onChange: ([first]: number[], final: boolean) => { onShare(pair.owner, pair.tab, pair.ids, first, final); },
    },
  };
}
