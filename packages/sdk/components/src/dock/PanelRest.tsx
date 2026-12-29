import { useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { isFocusUnclaimed } from '@ap/ui';
import { watchNearScreen } from '../workspace/onScreen';
import { PanelRestContext } from '../workspace/panelContext';
import { wakeBeforePaint } from './wakeBeforePaint';

export type PanelRestHandle = {
  /** React's focus and blur events of the panel, which also come out of menus it opened elsewhere in the document. */
  focused: (target: EventTarget) => void;
  blurred: () => void;
};

const canRest = () => typeof IntersectionObserver !== 'undefined';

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
  const [place, setPlace] = useState(geometry);
  const [printing, setPrinting] = useState(false);
  const watching = read && shown;
  // What the observer said before the panel was put away says nothing about where it comes back.
  if (!watching && away) setAway(false);
  // Nor about another place in the dock: a maximized or floating panel is in view in the commit that puts it there.
  if (place !== geometry) {
    setPlace(geometry);
    setAway(false);
  }

  // Focus is followed only while something reads and can rest.
  const follows = useCallback(() => readers.current > 0 && canRest(), []);
  const lastFocus = useRef<EventTarget | null>(null);
  const inside = useRef(false);
  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const setInside = useCallback((next: boolean) => {
    if (!next) lastFocus.current = null;
    if (inside.current === next) return;
    inside.current = next;
    setFocusInside(next);
  }, []);
  const checkFocus = useCallback(() => {
    if (!follows()) return;
    const element = host.current;
    const active = element?.ownerDocument.activeElement;
    setInside(!!element && !!active && !isFocusUnclaimed(element.ownerDocument) && (element.contains(active) || active === lastFocus.current));
  }, [host, follows, setInside]);
  useImperativeHandle(ref, () => ({
    focused: target => {
      if (!follows()) return;
      lastFocus.current = target;
      checkFocus();
    },
    // Focus has reached its next place only after the event.
    blurred: () => {
      if (!follows()) return;
      clearTimeout(settling.current);
      settling.current = setTimeout(checkFocus, 0);
    },
  }), [follows, checkFocus]);

  useEffect(() => {
    const element = host.current;
    if (!watching || !element || !canRest()) return;
    // Moving the panel in the document takes its focus without an event.
    checkFocus();
    return watchNearScreen(element, element.closest<HTMLElement>('[data-dock-layout]') ?? element, (near, beforePaint) => {
      const tell = () => {
        setAway(!near);
        // A focused element that was removed leaves no event, and the reader may not have drawn since.
        checkFocus();
      };
      if (beforePaint) wakeBeforePaint(tell);
      else tell();
    });
  }, [watching, host, geometry, checkFocus]);

  // Paper shows what is off the screen. The browser lays the page out for it right after `beforeprint`.
  useEffect(() => {
    if (!watching || !canRest()) return;
    const before = () => { wakeBeforePaint(() => { setPrinting(true); }); };
    const after = () => { setPrinting(false); };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
      setPrinting(false);
    };
  }, [watching]);

  const joinParent = parent?.join;
  const join = useCallback(() => {
    const leaveParent = joinParent?.();
    readers.current += 1;
    setRead(true);
    if (readers.current === 1) checkFocus();
    return () => {
      leaveParent?.();
      readers.current -= 1;
      if (readers.current > 0) return;
      setRead(false);
      clearTimeout(settling.current);
      setInside(false);
    };
  }, [joinParent, checkFocus, setInside]);
  const recheckParent = parent?.recheckFocus;
  const recheckFocus = useCallback(() => {
    recheckParent?.();
    if (inside.current) checkFocus();
  }, [recheckParent, checkFocus]);
  const resting = canRest() && (parent?.resting === true || !shown || (away && !focusInside && !printing));
  const state = useMemo(() => ({ resting, join, recheckFocus }), [resting, join, recheckFocus]);
  return <PanelRestContext.Provider value={state}>{children}</PanelRestContext.Provider>;
}
