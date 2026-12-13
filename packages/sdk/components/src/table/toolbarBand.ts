import { useEffect, useRef, useState, type RefObject } from 'react';

const STATUS_GAP = 8;
/** The filter block's flex-basis on the result line (`basis-80` = 20rem); it shares the row with count and trust until the row wraps. */
const FILTER_BASIS = 320;
/** #2310: with a lead (title, search) in the band the filter line reserves the pinned buttons' room; more chips wrap inside the band. */
const FILTER_BASIS_LEAD = 160;
/** #2310: the one-band fit reserves fixed room for the result count (「1,234건 · 12/62 페이지」 is about 115px; a longer count wraps inside the band) and
 * the trust indicator (icon or warning label + badges) instead of measuring them, so loading and paging never
 * switch the band and remount an open filter editor. */
const COUNT_RESERVE = 120;
const TRUST_RESERVE = 160;
const DESCRIPTION_BUTTON_WIDTH = 24;
type MeasuredWidth = number | null;
type BandWidths = {
  toolbar: MeasuredWidth;
  controls: MeasuredWidth;
  pageControls: MeasuredWidth;
  lead: MeasuredWidth;
};
type BandFlags = {
  canMerge: boolean;
  alwaysMerge: boolean;
  hasLead: boolean;
  hasPageControls: boolean;
  hasSubtitle: boolean;
  hasFilters: boolean;
};

function measureSlot(width: MeasuredWidth, { present }: { present: boolean }): MeasuredWidth {
  if (!present) return 0;
  return width === null ? null : width + STATUS_GAP;
}

export function toolbarBand(widths: BandWidths, flags: BandFlags) {
  const description = flags.hasSubtitle && flags.alwaysMerge ? DESCRIPTION_BUTTON_WIDTH + STATUS_GAP : 0;
  const pageControls = measureSlot(widths.pageControls, { present: flags.hasPageControls });
  const lead = measureSlot(widths.lead, { present: flags.hasLead });
  const beforeFilters = pageControls === null || lead === null ? null : pageControls + lead;
  const mergedWidth = widths.toolbar === null || widths.controls === null || beforeFilters === null
    ? null : widths.toolbar - widths.controls - STATUS_GAP - beforeFilters;
  const filterBasis = flags.hasLead ? FILTER_BASIS_LEAD : FILTER_BASIS;
  const mergedShared = mergedWidth === null ? null : mergedWidth - filterBasis - STATUS_GAP;
  // Keep the merge threshold independent of the current count or trust content.
  const fitWidth = flags.hasFilters ? mergedShared : mergedWidth;
  const fitsOneBand = fitWidth === null || fitWidth >= COUNT_RESERVE + description + STATUS_GAP + TRUST_RESERVE;
  const measuredMerge = flags.alwaysMerge || (flags.canMerge && fitsOneBand);
  const leftBasis = beforeFilters !== null && beforeFilters > 0 ? (flags.hasFilters ? filterBasis : -STATUS_GAP) + beforeFilters : null;
  return { measuredMerge, leftBasis };
}

export function useToolbarBand(section: RefObject<HTMLElement | null>, widths: BandWidths, flags: BandFlags) {
  const band = toolbarBand(widths, flags);
  // Moving the band remounts filter and result overlays. Hold its last committed placement while one is open.
  const anchoredOpen = useAnchoredOverlayOpen(section, flags.canMerge && !flags.alwaysMerge);
  const heldBand = useRef<boolean | null>(null);
  const mergeToolbar = anchoredOpen && heldBand.current !== null ? heldBand.current : band.measuredMerge;
  useEffect(() => { heldBand.current = mergeToolbar; });
  const leftBasis = mergeToolbar ? band.leftBasis : null;
  return { mergeToolbar, leftBasis };
}

const ANCHORED_OVERLAY = '[data-table-toolbar] [aria-expanded="true"], [data-table-status-line] [aria-expanded="true"]';

/** #2310: whether a popover or menu anchored in the toolbar or result line is open (its trigger has `aria-expanded="true"`). */
function useAnchoredOverlayOpen(section: RefObject<HTMLElement | null>, enabled: boolean) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const root = section.current;
    if (!enabled || !root) { setOpen(false); return; }
    const read = () => setOpen(root.querySelector(ANCHORED_OVERLAY) !== null);
    const observer = new MutationObserver(read);
    observer.observe(root, { subtree: true, attributes: true, attributeFilter: ['aria-expanded'] });
    read();
    return () => observer.disconnect();
  }, [section, enabled]);
  return open;
}
