import * as React from 'react';

/**
 * When the element of `ref` leaves the document while it holds the focus, or holds the focused element, the focus goes to `returnFocus`, or to
 * the nearest frame around it that can take it (`[tabindex="-1"]`). Without a scroll: the person stays where they are reading.
 */
export function useFocusHandOver(
  ref: React.RefObject<HTMLElement | null>,
  returnFocus?: React.RefObject<HTMLElement | null>,
): void {
  React.useLayoutEffect(() => {
    const element = ref.current;
    // Runs before the element leaves the document, so it still has the focus and its ancestors here.
    return () => {
      if (element === null || !element.contains(document.activeElement)) return;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the frame as it is when the element leaves, not as it was when it came
      const target = returnFocus ? returnFocus.current : element.parentElement?.closest<HTMLElement>('[tabindex="-1"]');
      target?.focus({ preventScroll: true });
    };
  }, [ref, returnFocus]);
}
