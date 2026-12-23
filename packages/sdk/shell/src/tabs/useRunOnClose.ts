import { useRef } from 'react';
import { useForPerson } from './forPerson';

/**
 * Runs what was picked in a menu once the menu is gone and focus is back on its opener: the menu's own way back would take focus from where
 * the action leads, and a question the action raises returns focus to what had it.
 */
export function useRunOnClose() {
  const forPerson = useForPerson();
  const queued = useRef<((opener: HTMLElement | null | undefined) => boolean) | null>(null);
  return {
    queue: (action: () => void) => { queued.current = forPerson(opener => { opener?.focus({ preventScroll: true }); action(); }); },
    /** Call it as the menu opens: a menu that opened again before it was gone forgets the pick. */
    clear: () => { queued.current = null; },
    /** For `onCloseAutoFocus`. Without a pick, or with one of the person before, the menu does as it always does. */
    run: (event: Event, opener: HTMLElement | null | undefined) => {
      const action = queued.current;
      queued.current = null;
      if (action?.(opener)) event.preventDefault();
    },
  };
}
