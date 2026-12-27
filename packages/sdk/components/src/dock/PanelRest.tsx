import { useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { watchNearScreen } from '../workspace/onScreen';
import { PanelRestContext } from '../workspace/panelContext';

export type PanelRestHandle = {
  /** React's focus and blur events of the panel, which also come out of menus it opened elsewhere in the document. */
  focused: (target: EventTarget) => void;
  blurred: () => void;
};

/** Tells the panel's content whether the panel rests (`useRestingValue`). Its own state renders only the readers: `children` keep their identity. */
export function PanelRest({ ref, host, shown, geometry, children }: {
  ref: Ref<PanelRestHandle>; host: RefObject<HTMLElement | null>; shown: boolean;
  /** Changes when the panel moves to another place in the dock. */
  geometry: string; children: ReactNode;
}) {
  const parent = useContext(PanelRestContext);
  const readers = useRef(0);
  const [read, setRead] = useState(false);
  const [away, setAway] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const watching = read && shown;
  // What the observer said before the panel was put away says nothing about where it comes back.
  if (!watching && away) setAway(false);

  const lastFocus = useRef<EventTarget | null>(null);
  const checkFocus = useCallback(() => {
    const element = host.current;
    const active = element?.ownerDocument.activeElement;
    setFocusInside(!!active && active !== element.ownerDocument.body && (element.contains(active) || active === lastFocus.current));
  }, [host]);
  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(settling.current); }, []);
  useImperativeHandle(ref, () => ({
    focused: target => { lastFocus.current = target; checkFocus(); },
    // Focus has reached its next place only after the event.
    blurred: () => { clearTimeout(settling.current); settling.current = setTimeout(checkFocus, 0); },
  }), [checkFocus]);

  useEffect(() => {
    const element = host.current;
    if (!watching || !element || typeof IntersectionObserver === 'undefined') return;
    checkFocus();
    return watchNearScreen(element, element.closest<HTMLElement>('[data-dock-layout]') ?? element, near => {
      setAway(!near);
      // A focused element that was removed leaves no event.
      checkFocus();
    });
  }, [watching, host, geometry, checkFocus]);

  const joinParent = parent?.join;
  const join = useCallback(() => {
    const leaveParent = joinParent?.();
    readers.current += 1;
    setRead(true);
    return () => {
      leaveParent?.();
      readers.current -= 1;
      setRead(readers.current > 0);
    };
  }, [joinParent]);
  const resting = typeof IntersectionObserver !== 'undefined' && (parent?.resting === true || !shown || (away && !focusInside));
  const state = useMemo(() => ({ resting, join }), [resting, join]);
  return <PanelRestContext.Provider value={state}>{children}</PanelRestContext.Provider>;
}
