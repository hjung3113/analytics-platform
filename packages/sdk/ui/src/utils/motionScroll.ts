import { prefersReducedMotion, subscribeMotion } from './motionPreference.js';

const SCROLL_END_FALLBACK_MS = 2000;
const pending = new WeakMap<Element, () => void>();

/** Retire any pending motion for this element, then run its direct scroll write synchronously. */
export function motionScroll(element: Element, write: () => void): void;
/** Scroll with the shared preference and settle the current destination if Reduce is chosen mid-scroll. */
export function motionScroll(element: HTMLElement, method: 'scrollTo' | 'scrollBy', position: Omit<ScrollToOptions, 'behavior'>): void;
export function motionScroll(
  element: Element,
  method: 'scrollTo' | 'scrollBy' | (() => void),
  position: Omit<ScrollToOptions, 'behavior'> = {},
): void {
  pending.get(element)?.();
  if (typeof method === 'function') {
    method();
    return;
  }
  if (prefersReducedMotion()) {
    element[method]({ ...position, behavior: 'auto' });
    return;
  }
  const relative = method === 'scrollBy';
  const left = position.left === undefined ? undefined : position.left + (relative ? element.scrollLeft : 0);
  const top = position.top === undefined ? undefined : position.top + (relative ? element.scrollTop : 0);
  const unsubscribe = subscribeMotion(() => {
    if (!prefersReducedMotion()) return;
    cleanup();
    element.scrollTo({ ...(left === undefined ? {} : { left }), ...(top === undefined ? {} : { top }), behavior: 'auto' });
  });
  const timeout = setTimeout(cleanup, SCROLL_END_FALLBACK_MS);
  function cleanup() {
    unsubscribe();
    clearTimeout(timeout);
    element.removeEventListener('scrollend', cleanup);
    pending.delete(element);
  }
  pending.set(element, cleanup);
  element.addEventListener('scrollend', cleanup);
  element[method]({ ...position, behavior: 'smooth' });
}
