import { useRef, type DOMAttributes, type FocusEvent, type FocusEventHandler } from 'react';
import { forgetNameTagNavigationKey } from './components/nameTagFocus';
import { blurFocusHome, finishPopupFocusReturn, registerFocusHome } from './focusHome';

/** Registers a focus home and observes close autofocus when the primitive exposes it. */
export function composePopupFocus<T extends HTMLElement>(
  { onFocus, onBlur }: Pick<DOMAttributes<T>, 'onFocus' | 'onBlur'>,
  { afterFocus, onCloseAutoFocus }: {
    afterFocus?: FocusEventHandler<T>;
    onCloseAutoFocus?: (event: Event) => void;
  } = {},
) {
  const returns = onCloseAutoFocus !== undefined;
  return {
    onFocus(event: FocusEvent<T>) {
      onFocus?.(event);
      registerFocusHome(event.currentTarget, event.target, event.nativeEvent, returns);
      afterFocus?.(event);
    },
    onBlur(event: FocusEvent<T>) {
      onBlur?.(event);
      blurFocusHome(event.target, event.relatedTarget);
    },
    ...(onCloseAutoFocus && {
      onCloseAutoFocus(event: Event) {
        // A close returns focus even when a navigation key caused it.
        const target = event.target;
        if (target && 'nodeType' in target && target.nodeType === 1) {
          forgetNameTagNavigationKey((target as Element).ownerDocument);
        }
        try { onCloseAutoFocus(event); }
        finally { finishPopupFocusReturn(event.target); }
      },
    }),
  };
}

const { onFocus, onBlur } = composePopupFocus({});

/**
 * Makes an element that stays on screen the home of keyboard focus for everything inside it: when the focused control can no longer take focus
 * and nothing else takes the focus, the innermost home that can take it holds it at once, and until a person acts that focus still
 * counts as nobody's (`isFocusUnclaimed`). A disabled control can take its focus back on enabling while the hold stands.
 *
 * When one named neighbour must take the focus of one control instead, `@ap/components` has an internal hook for it, and the home takes
 * over if that neighbour is gone too.
 *
 * Spread the result last, so a prop of yours that it would replace is a type error.
 *
 * React reports focus through portals, so an open option list counts as inside. The innermost home that can take focus wins.
 * A home serves only controls in its own document.
 */
export function useFocusHome<T extends HTMLElement>() {
  const home = useRef<T>(null);

  return {
    ref: home,
    tabIndex: -1,
    onFocus: onFocus as (event: FocusEvent<T>) => void,
    onBlur: onBlur as (event: FocusEvent<T>) => void,
  } as const;
}
