import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * The latest callback under one identity (#3641): a memoized value or a memoized chart that holds it keeps calling the current
 * function, so a parent that re-renders on an unrelated address change neither redraws the chart nor leaves an old writer behind.
 * The ref moves in a layout effect, before any passive effect of the same commit can call it.
 */
export function useStableCallback<A extends unknown[], R>(callback: (...args: A) => R): (...args: A) => R {
  const latest = useRef(callback);
  useLayoutEffect(() => { latest.current = callback; }, [callback]);
  return useCallback((...args: A) => latest.current(...args), []);
}
