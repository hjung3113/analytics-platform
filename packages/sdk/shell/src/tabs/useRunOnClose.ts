import { useRef } from 'react';

/**
 * Runs what was picked in a menu once the menu is gone and focus is back on its opener: the menu's own way back would take focus from where
 * the action leads, and a question the action raises returns focus to what had it.
 */
export function useRunOnClose() {
  const queued = useRef<(() => void) | null>(null);
  return {
    queue: (action: () => void) => { queued.current = action; },
    /** Call it as the menu opens: a menu that opened again before it was gone forgets the pick. */
    clear: () => { queued.current = null; },
    /** For `onCloseAutoFocus`. Without a pick the menu does as it always does. */
    run: (event: Event, opener: HTMLElement | null | undefined) => {
      const action = queued.current;
      if (!action) return;
      queued.current = null;
      event.preventDefault();
      opener?.focus({ preventScroll: true });
      action();
    },
  };
}
