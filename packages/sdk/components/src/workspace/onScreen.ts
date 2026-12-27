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

/** Whether all of `target` is at or above the line `inset` px under the top of `container`. Reads layout. */
export function isAboveScreen(target: Element, container: HTMLElement | null, inset: number): boolean {
  const { height, bottom } = target.getBoundingClientRect();
  return height > 0 && bottom <= visibleBand(container, inset).top;
}
