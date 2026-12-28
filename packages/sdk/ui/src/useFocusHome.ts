import { useCallback, useEffect, useRef, type FocusEvent } from 'react';
import { blurFocusHome, leaveFocusHome, registerFocusHome } from './focusHome';

/**
 * Makes an element that stays on screen the home of keyboard focus for everything inside it: when the focused control goes away
 * and nothing else takes the focus, the innermost home that can take it holds it at once, and until a person acts that focus still
 * counts as nobody's (`isFocusUnclaimed`). The controls need no ref and no word of their own.
 *
 * When one named neighbour must take the focus of one control instead, `@ap/components` has an internal hook for it, and the home takes
 * over if that neighbour is gone too.
 *
 * Spread the result last, so a prop of yours that it would replace is a type error.
 *
 * React reports focus through portals, so an open option list counts as inside. The innermost home that can take focus wins.
 */
export function useFocusHome<T extends HTMLElement>() {
  const home = useRef<T>(null);
  useEffect(() => {
    const node = home.current;
    return () => { leaveFocusHome(node); };
  }, []);

  const onFocus = useCallback((event: FocusEvent<T>) => {
    registerFocusHome(event.currentTarget, event.target, event.nativeEvent);
  }, []);
  const onBlur = useCallback((event: FocusEvent<T>) => {
    blurFocusHome(event.target, event.relatedTarget);
  }, []);

  return { ref: home, tabIndex: -1, onFocus, onBlur } as const;
}
