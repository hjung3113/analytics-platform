import { visibleBand } from '../visibleArea';

/** px the watched area reaches past the scrollport at each end; negative stops short of it. */
export type ScreenMargins = { top: number; bottom: number };

/** The second threshold tells a target that only touches the edge from one with a sliver inside: both are `isIntersecting`. */
const THRESHOLDS = [0, 0.00001];

/**
 * Calls `changed` whenever `target` may have entered or left the area of `container` (the document when `null`) widened by `margins`, and once
 * after the start. The caller reads the geometry it needs. `null` without `IntersectionObserver`.
 */
export function watchOnScreen(target: Element, container: HTMLElement | null, margins: ScreenMargins, changed: () => void): (() => void) | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  const observer = new IntersectionObserver(changed, {
    root: container ?? target.ownerDocument, rootMargin: `${margins.top}px 0px ${margins.bottom}px 0px`, threshold: THRESHOLDS,
  });
  observer.observe(target);
  return () => { observer.disconnect(); };
}

/** px: more than any page is long, so a target below the visible area still counts as not passed. */
const FAR_BELOW = 10_000_000;

/**
 * Calls `changed` whenever the bottom of `target` may have crossed the line `inset` px under the top of `container`, and once after the start
 * (`isAboveScreen` answers which side it is on). Browsers cut an observer's margin to whole px, so a fractional line is watched from the whole px on
 * both sides of it, and scrolling is followed only while the bottom lies between those two.
 */
export function watchLine(target: Element, container: HTMLElement | null, inset: number, changed: () => void): () => void {
  const [upper, lower] = [Math.floor(inset), Math.ceil(inset)];
  const scroller = container ?? target.ownerDocument;
  let following = false;
  const follow = (next: boolean) => {
    if (next === following) return;
    following = next;
    if (next) scroller.addEventListener('scroll', report, { passive: true });
    else scroller.removeEventListener('scroll', report);
  };
  function report() {
    const { bottom } = target.getBoundingClientRect();
    const { top } = visibleBand(container, 0);
    follow(bottom > top + upper && bottom < top + lower);
    changed();
  }
  const stops = [...new Set([upper, lower])].map(line => watchOnScreen(target, container, { top: -line, bottom: FAR_BELOW }, report));
  return () => { stops.forEach(stop => stop?.()); follow(false); };
}

/** Whether all of `target` is at or above the line `inset` px under the top of `container`. Reads layout. */
export function isAboveScreen(target: Element, container: HTMLElement | null, inset: number): boolean {
  const { height, bottom } = target.getBoundingClientRect();
  return height > 0 && bottom <= visibleBand(container, inset).top;
}
