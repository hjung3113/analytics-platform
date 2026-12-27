import { scrollContainerOf, stickyChromeHeight, visibleBand, watchVisibleArea } from '../visibleArea';

/** px the watched area reaches past the scrollport at each end; negative stops short of it. */
export type ScreenMargins = { top: number; bottom: number };

/** The second threshold tells a target that only touches the edge from one with a sliver inside: both are `isIntersecting`. */
const THRESHOLDS = [0, 0.00001];

/**
 * Calls `changed` whenever `target` may have entered or left the area of `container` (the document when `null`) widened by `margins`, and once
 * after the start, with whether it is inside (touching counts) as the browser saw it. `null` without `IntersectionObserver`.
 */
export function watchOnScreen(target: Element, container: HTMLElement | null, margins: ScreenMargins, changed: (inside?: boolean) => void): (() => void) | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  const observer = new IntersectionObserver((entries: IntersectionObserverEntry[] = []) => { changed(entries.at(-1)?.isIntersecting); }, {
    root: container ?? target.ownerDocument, rootMargin: `${margins.top}px 0px ${margins.bottom}px 0px`, threshold: THRESHOLDS,
  });
  observer.observe(target);
  return () => { observer.disconnect(); };
}

/** Whether all of `target` is at or above the line `inset` px under the top of `container`. Reads layout. */
export function isAboveScreen(target: Element, container: HTMLElement | null, inset: number): boolean {
  const { height, bottom } = target.getBoundingClientRect();
  return height > 0 && bottom <= visibleBand(container, inset).top;
}

/** A panel rests once it is further from the visible area than this part of the visible height. */
const REST_DISTANCE = 0.25;

/**
 * Tells `changed` whether `panel` of `dock` lies within `REST_DISTANCE` of the visible area: once after the start and at every crossing. Sideways the row
 * that scrolls clips it without a distance. Follows the scroll container, its size and the page's sticky chrome. Call it only with `IntersectionObserver`.
 */
export function watchNearScreen(panel: Element, dock: HTMLElement, changed: (near: boolean) => void): () => void {
  let container: HTMLElement | null | undefined;
  let stopArea: (() => void) | undefined;
  let watched: { top: number; bottom: number; stop: (() => void) | null } | undefined;
  let live = true;
  const page = dock.closest('[data-platform-page]');
  function update() {
    if (!live) return;
    const next = scrollContainerOf(dock);
    if (next !== container) {
      stopArea?.();
      watched?.stop?.();
      watched = undefined;
      container = next;
      stopArea = watchVisibleArea(dock, update);
    }
    // The chrome covers the page's own scroll container, not one inside the page (a workspace in a panel).
    const chrome = next && page?.contains(next) ? 0 : stickyChromeHeight(page);
    const band = visibleBand(next, chrome);
    const distance = Math.max(0, band.bottom - band.top) * REST_DISTANCE;
    const [top, bottom] = [Math.round(distance - chrome), Math.round(distance)];
    if (watched?.top === top && watched.bottom === bottom) return;
    watched?.stop?.();
    const own: NonNullable<typeof watched> = { top, bottom, stop: null };
    watched = own;
    own.stop = watchOnScreen(panel, next, { top, bottom }, inside => {
      // An observer may still deliver what it had queued before it was replaced.
      if (live && watched === own && inside !== undefined) changed(inside);
    });
  }
  // A class or style of an ancestor can make another element the one that scrolls.
  const ancestors = new MutationObserver(() => { if (scrollContainerOf(dock) !== container) update(); });
  for (let node = dock.parentElement; node; node = node.parentElement) ancestors.observe(node, { attributes: true, attributeFilter: ['class', 'style'] });
  update();
  return () => { live = false; ancestors.disconnect(); stopArea?.(); watched?.stop?.(); };
}
