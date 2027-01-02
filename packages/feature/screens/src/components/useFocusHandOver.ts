import * as React from 'react';

/**
 * When the element of `ref` leaves the document while it holds the focus, or holds the focused element, the focus goes to `target`, or to the
 * nearest frame around it that can take it (`[tabindex="-1"]`, or a tab panel in the tab order). Without a scroll: the person stays where they are reading.
 * React runs the outer of two nested owners first, so the owner of the whole part that leaves decides.
 */
export function useFocusHandOver(ref: React.RefObject<HTMLElement | null>, target?: () => HTMLElement | null | undefined): void {
  const latestTarget = React.useRef(target);
  React.useLayoutEffect(() => {
    latestTarget.current = target;
  });
  React.useLayoutEffect(() => {
    const element = ref.current;
    // Runs before the element leaves the document, so it still has the focus and its ancestors here.
    return () => {
      if (element === null || !element.contains(document.activeElement)) return;
      const next = latestTarget.current ? latestTarget.current() : element.parentElement?.closest<HTMLElement>('[tabindex="-1"], [role="tabpanel"][tabindex]');
      next?.focus({ preventScroll: true });
    };
  }, [ref]);
}
