import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/**
 * Keep what a press started on until its click has been sent. A browser sends no click when the pressed control is detached or has moved
 * from under the pointer by the time of the release, so a layout that arrives in between would swallow the press (#4611).
 * `held` is the value given by the handlers of the render the press started in, or null when nothing is pressed.
 */
export function usePressHold<T>() {
  const [press, setPress] = useState<{ held: T } | null>(null);
  const stopWaiting = useRef<(() => void) | null>(null);
  useEffect(() => () => stopWaiting.current?.(), []);
  // Listen from the event itself, not from an effect: a release that comes before the next commit must still end the press.
  const begin = useCallback((held: T, release: 'pointerup' | 'keyup') => {
    stopWaiting.current?.();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = () => { stopWaiting.current?.(); setPress(null); };
    // The native click follows the release in the same task, and React would draw between the two events.
    const afterClick = () => { clearTimeout(timer); timer = setTimeout(end, 0); };
    const settling = [release, 'click'];
    const abandoned = ['pointercancel', 'contextmenu'];
    for (const type of settling) window.addEventListener(type, afterClick, true);
    for (const type of abandoned) window.addEventListener(type, end, true);
    // Not capturing: that would also hear a control inside the window lose focus.
    window.addEventListener('blur', end);
    stopWaiting.current = () => {
      stopWaiting.current = null;
      clearTimeout(timer);
      for (const type of settling) window.removeEventListener(type, afterClick, true);
      for (const type of abandoned) window.removeEventListener(type, end, true);
      window.removeEventListener('blur', end);
    };
    // A second press can start before the first has settled: it keeps the same layout and starts its own wait.
    setPress(current => current ?? { held });
  }, []);
  return {
    held: press ? press.held : null,
    pressHandlers: (current: T) => ({
      onPointerDownCapture: (event: PointerEvent) => { if (event.button === 0) begin(current, 'pointerup'); },
      onKeyDownCapture: (event: KeyboardEvent) => { if (event.key === ' ' && !event.repeat) begin(current, 'keyup'); },
    }),
  };
}
