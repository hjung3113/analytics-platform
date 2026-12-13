import { prefersReducedMotion, subscribeMotion } from './motionPreference.js';

const SCROLL_END_FALLBACK_MS = 2000;
const pending = new WeakMap<HTMLElement, () => void>();

/** Scroll with the shared preference and settle the current destination if Reduce is chosen mid-scroll. */
export function motionScroll(element: HTMLElement, method: 'scrollTo' | 'scrollBy', position: Omit<ScrollToOptions, 'behavior'>) {
  pending.get(element)?.();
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
