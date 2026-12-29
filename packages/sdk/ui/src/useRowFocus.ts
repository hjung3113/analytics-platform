import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { isFocusUnclaimed } from './focusHome';

const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

const canTakeFocus = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && !element.matches(':disabled') && !element.closest('[inert], [hidden]');

/**
 * The focus after a row is removed: the same control of the next row, else of the previous row, else `fallback` (the add button,
 * the empty state). Call it in the component that draws the rows, and put the returned ref on the control of every row that removes
 * it. When the control that had the focus last in this list has left, at once or after a server answer, and nobody has the focus,
 * the focus moves in that same commit; a focus the person moved stays.
 */
export function useRowFocus(fallback?: RefObject<HTMLElement | null>): (control: HTMLElement | null) => (() => void) | undefined {
  const controls = useRef(new Set<HTMLElement>());
  /** The controls in the order of the rows, while they all stand: as one gets the focus, and after each commit. */
  const drawn = useRef<HTMLElement[]>([]);
  const record = () => { drawn.current = [...controls.current].sort((a, b) => ((a.compareDocumentPosition(b) & FOLLOWING) ? -1 : 1)); };
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const note = (target: EventTarget | null) => {
      if (target instanceof HTMLElement && controls.current.has(target)) { last.current = target; record(); }
      else if (!isFocusUnclaimed()) last.current = null;
    };
    const onFocusIn = (event: FocusEvent) => { note(event.target); };
    note(document.activeElement);
    document.addEventListener('focusin', onFocusIn, true);
    return () => { document.removeEventListener('focusin', onFocusIn, true); };
  }, []);
  useLayoutEffect(() => {
    const left = last.current;
    if (left && !left.isConnected) {
      last.current = null;
      const at = drawn.current.indexOf(left);
      const near = [...drawn.current.slice(at + 1), ...drawn.current.slice(0, at).reverse(), fallback?.current];
      if (isFocusUnclaimed()) near.find(canTakeFocus)?.focus();
    }
    record();
  });
  return useCallback(control => {
    if (!control) return undefined;
    controls.current.add(control);
    return () => { controls.current.delete(control); };
  }, []);
}
