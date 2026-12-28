// Geometry and scroll-anchoring helpers shared by EntryList for old-to-new conversations.

export interface VerticalBand {
  top: number;
  bottom: number;
}

export interface ScrollAnchor {
  id: string;
  element: Element;
  top: number;
}

const STICKY_NOTICE_SELECTOR = '[data-voc-reread-notice]';
// Minimum visible slice (px) for a focused entry's focus ring and text to stay recognisable (WCAG 2.4.11).
const MIN_USABLE_VISIBLE_PX = 24;

export function scrollerOf(element: Element): Element | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) {
      return parent;
    }
  }
  return element.ownerDocument.scrollingElement;
}

// Use CSS-pixel geometry without rounding. The document scrolls against the viewport origin.
export function topInScrollView(element: Element, scroller: Element | null): number {
  const top = element.getBoundingClientRect().top;
  return scroller && scroller !== element.ownerDocument.scrollingElement
    ? top - scroller.getBoundingClientRect().top
    : top;
}

function stickyOffsetOf(target: HTMLElement, scroller: Element): number {
  const page = target.closest('[data-platform-page]');
  // A scroll pane inside `[data-platform-page]` sits below the page head, so the page's offset does not cover it.
  if (page && !scroller.contains(page)) return 0;
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const raw = getComputedStyle(node).getPropertyValue('--page-sticky-offset').trim();
    if (raw) {
      const parsed = Number.parseFloat(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    if (node === scroller) break;
  }
  return 0;
}

/**
 * The vertical band of `scroller` that is visible for `target`, excluding the page's sticky offset
 * and any sticky re-read notice overlapping the visible top.
 */
export function visibleBandOf(target: Element, scroller: Element): VerticalBand | null {
  const isDocScroller = scroller === target.ownerDocument.scrollingElement;
  const scrollerHeight = isDocScroller
    ? target.ownerDocument.defaultView?.innerHeight || scroller.clientHeight
    : scroller.clientHeight;
  if (scrollerHeight <= 0) return null;
  const clientTop = !isDocScroller && scroller instanceof HTMLElement ? scroller.clientTop : 0;
  const scrollerTop = isDocScroller ? 0 : scroller.getBoundingClientRect().top + clientTop;
  const viewBottom = scrollerTop + scrollerHeight;
  let viewTop = scrollerTop + (target instanceof HTMLElement ? stickyOffsetOf(target, scroller) : 0);
  for (const notice of scroller.querySelectorAll(STICKY_NOTICE_SELECTOR)) {
    if (notice.contains(target)) continue;
    const noticeRect = notice.getBoundingClientRect();
    const noticeTop = noticeRect.top;
    const noticeBottom = noticeRect.bottom ?? noticeTop + (noticeRect.height ?? 0);
    if (noticeTop <= viewTop + 1 && noticeBottom > viewTop) viewTop = noticeBottom;
  }
  if (viewBottom <= viewTop) return null;
  return { top: viewTop, bottom: viewBottom };
}

// Same `nearest` semantics as `@ap/components` `visibleArea.ts` (`nearestRevealDelta`): least movement to show `rect`
// within `band`, aligning a taller-than-band entry at the nearer edge.
function nearestRevealDelta(rect: VerticalBand, band: VerticalBand): number {
  if (band.top >= band.bottom) return 0;
  const above = rect.top - band.top;
  const below = rect.bottom - band.bottom;
  if (above < 0 && below < 0) return Math.max(above, below);
  if (below > 0 && above > 0) return Math.min(above, below);
  return 0;
}

function elementBounds(element: Element): VerticalBand & { height: number } {
  const rect = element.getBoundingClientRect();
  const top = rect.top;
  const bottom = rect.bottom ?? top + (rect.height ?? 0);
  return { top, bottom, height: bottom - top };
}

/**
 * Least vertical scroll delta to show a usable part of `target` inside `scroller`'s visible band,
 * or 0 if it is already visible or the band is empty.
 */
export function revealDeltaIfHidden(target: HTMLElement, scroller: Element): number {
  const band = visibleBandOf(target, scroller);
  if (!band) return 0;
  const viewHeight = band.bottom - band.top;
  const { top, bottom, height } = elementBounds(target);
  if (height <= 0) {
    if (bottom > band.top && top < band.bottom) return 0;
  } else {
    const visible = Math.min(bottom, band.bottom) - Math.max(top, band.top);
    if (visible >= Math.min(MIN_USABLE_VISIBLE_PX, height, viewHeight)) return 0;
  }
  return nearestRevealDelta({ top, bottom }, band);
}

/**
 * Captures scroll-anchor candidates for an old-to-new list before a DOM update:
 * - All entries overlapping the visible band (topmost first), so if the topmost visible entry is removed
 *   the nearest surviving visible one can take over.
 * - If no entry is visible and the whole list sits above the visible band (e.g. the user is at the reply
 *   field below), the last entry is held so inserts above do not shift the reply field.
 * - If the whole list sits below the visible band, returns an empty array (no scroll adjustment).
 */
export function captureScrollAnchors(
  list: HTMLElement,
  entryIds: readonly string[],
  scroller: Element,
): ScrollAnchor[] {
  const count = Math.min(list.children.length, entryIds.length);
  if (count === 0) return [];
  const band = visibleBandOf(list, scroller);
  if (!band) return [];

  const visible: ScrollAnchor[] = [];
  for (let i = 0; i < count; i += 1) {
    const element = list.children[i];
    const id = entryIds[i];
    if (!element || id === undefined) continue;
    const { top, bottom, height } = elementBounds(element);
    const isVisible =
      height > 0 ? bottom > band.top && top < band.bottom : top >= band.top && top < band.bottom;
    if (isVisible) visible.push({ id, element, top });
  }
  if (visible.length > 0) return visible;

  const lastElement = list.children[count - 1];
  const lastId = entryIds[count - 1];
  if (lastElement && lastId !== undefined) {
    const { top, bottom, height } = elementBounds(lastElement);
    const wholeListAbove = height > 0 ? bottom <= band.top : top < band.top;
    if (wholeListAbove) return [{ id: lastId, element: lastElement, top }];
  }

  return [];
}
