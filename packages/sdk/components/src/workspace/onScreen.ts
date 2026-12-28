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

/** Whether the box of `panel` touches the box of `container` (the viewport when `null`) widened by `margins`, and that of each element between them that clips it. Reads layout. */
function isNearScreen(panel: Element, container: HTMLElement | null, margins: ScreenMargins): boolean {
  const own = panel.getBoundingClientRect();
  const port = container?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  if (own.bottom < port.top - margins.top || own.top > port.bottom + margins.bottom || own.right < port.left || own.left > port.right) return false;
  for (let node = panel.parentElement; node && node !== container; node = node.parentElement) {
    if (node === node.ownerDocument.body || getComputedStyle(node).overflow === 'visible') continue;
    const clip = node.getBoundingClientRect();
    // A box without a size (`display: contents`) clips nothing.
    if (clip.width === 0 || clip.height === 0) continue;
    if (own.bottom < clip.top || own.top > clip.bottom || own.right < clip.left || own.left > clip.right) return false;
  }
  return true;
}

/**
 * Tells `changed` whether `panel` of `dock` lies within `REST_DISTANCE` of the visible area: once after the start and at every crossing. Sideways the row
 * that scrolls clips it without a distance. Follows the scroll container, its size and the page's sticky chrome. Call it only with `IntersectionObserver`.
 *
 * The observer answers after the paint, so a jump of the scroll offset or a new layout could show a resting panel for a frame. While the panel is told
 * away, each scroll, size and attribute that can move it is therefore checked at once, and `beforePaint` asks the caller to draw in that same frame.
 */
export function watchNearScreen(panel: Element, dock: HTMLElement, changed: (near: boolean, beforePaint: boolean) => void): () => void {
  let container: HTMLElement | null | undefined;
  let stopArea: (() => void) | undefined;
  let watched: { top: number; bottom: number; stop: (() => void) | null } | undefined;
  let live = true;
  let away = false;
  const page = dock.closest('[data-platform-page]');
  function watch(top: number, bottom: number) {
    watched?.stop?.();
    const own: NonNullable<typeof watched> = { top, bottom, stop: null };
    watched = own;
    own.stop = watchOnScreen(panel, container ?? null, { top, bottom }, inside => {
      // An observer may still deliver what it had queued before it was replaced.
      if (!live || watched !== own || inside === undefined) return;
      away = !inside;
      changed(inside, false);
    });
  }
  function check() {
    if (!live || !away || !watched || !isNearScreen(panel, container ?? null, watched)) return;
    away = false;
    // A new observer answers again. The old one still has the panel outside, and would say nothing if it left before the next frame.
    watch(watched.top, watched.bottom);
    changed(true, true);
  }
  const scrolled = (event: Event) => { if (away && event.target instanceof Node && event.target.contains(panel)) check(); };
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
  let scroller: HTMLElement | Document | undefined;
  function update() {
    if (!live) return;
    const next = scrollContainerOf(dock);
    if (next !== container) {
      stopArea?.();
      watched?.stop?.();
      watched = undefined;
      container = next;
      stopArea = watchVisibleArea(dock, update);
      // Captured: the row that scrolls sideways lies inside the container, and scroll events do not bubble.
      scroller?.removeEventListener('scroll', scrolled, true);
      scroller = next ?? dock.ownerDocument;
      scroller.addEventListener('scroll', scrolled, { capture: true, passive: true });
      sizes?.disconnect();
      for (let node: HTMLElement | null = dock; node && node !== next; node = node.parentElement) sizes?.observe(node);
    }
    // The chrome covers the page's own scroll container, not one inside the page (a workspace in a panel).
    const chrome = next && page?.contains(next) ? 0 : stickyChromeHeight(page);
    const band = visibleBand(next, chrome);
    const distance = Math.max(0, band.bottom - band.top) * REST_DISTANCE;
    const [top, bottom] = [Math.round(distance - chrome), Math.round(distance)];
    if (watched?.top !== top || watched.bottom !== bottom) watch(top, bottom);
    check();
  }
  // Any attribute of an ancestor can make another element the one that scrolls: a stylesheet may select on it.
  const ancestors = new MutationObserver(() => { if (scrollContainerOf(dock) !== container) update(); else check(); });
  for (let node = dock.parentElement; node; node = node.parentElement) ancestors.observe(node, { attributes: true });
  // The dock places its groups with styles of their own, which change no size.
  const places = new MutationObserver(check);
  for (let node: Element | null = panel; node && node !== dock.parentElement; node = node.parentElement) places.observe(node, { attributes: true });
  update();
  return () => {
    live = false;
    ancestors.disconnect();
    places.disconnect();
    sizes?.disconnect();
    scroller?.removeEventListener('scroll', scrolled, true);
    stopArea?.();
    watched?.stop?.();
  };
}
