import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { isFocusUnclaimed, isKeyPress, listenForFocusClaim } from './focusHome';

const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

const canTakeFocus = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && !element.matches(':disabled') && !element.closest('[inert], [hidden]');

const presses = (event: KeyboardEvent) => event.key === 'Enter' || event.key === ' ';

/** The repeats of a key that is held press nothing until it is pressed anew. */
const ignoreRepeats = (event: KeyboardEvent) => {
  if (!presses(event)) return;
  if (event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); }
  else window.removeEventListener('keydown', ignoreRepeats, true);
};
const ignoreHeldPress = () => { window.addEventListener('keydown', ignoreRepeats, true); };

/** What the control has open, such as the dialog that asks before it removes the row. */
const openedBy = (control: HTMLElement) => document.getElementById(control.getAttribute('aria-controls') ?? '');

/**
 * The focus after a row is removed: the same control of the next row, else of the previous row, else `fallback` (the add button,
 * the empty state). Call it in the component that draws the rows, and put the returned ref on the control of every row that removes
 * it.
 *
 * The person is on a row from the moment the focus arrives on its control, or on what that control opened (`aria-controls`), or a
 * click or submit happens there, until one of these happens elsewhere or a new press or key begins. When the control of that row has left, at once or after
 * a server answer, and nobody has the focus, the focus moves in that same commit. A held key removes one row: until it is released
 * its repeats press neither the next row nor `fallback`.
 */
export function useRowFocus(fallback?: RefObject<HTMLElement | null>): (control: HTMLElement | null) => (() => void) | undefined {
  const controls = useRef(new Set<HTMLElement>());
  /** The controls in the order of the rows, while they all stand: as one gets the focus, and after each commit. */
  const drawn = useRef<HTMLElement[]>([]);
  const record = () => { drawn.current = [...controls.current].sort((a, b) => ((a.compareDocumentPosition(b) & FOLLOWING) ? -1 : 1)); };
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    /** The row of `target`: of the controls and the regions they opened that hold it, the innermost one's. */
    const rowOf = (target: EventTarget | null) => {
      let row: HTMLElement | null = null, holds: Element | null = null;
      for (const control of target instanceof Node ? controls.current : []) {
        for (const part of [control, openedBy(control)]) {
          if (part?.contains(target as Node) && (!holds || holds.contains(part))) { row = control; holds = part; }
        }
      }
      return row;
    };
    /** The person is now on this row, or on none. */
    const stand = (row: HTMLElement | null) => {
      last.current = row;
      if (row) record();
    };
    const onPress = () => { stand(null); };
    const onKey = (event: KeyboardEvent) => { if (isKeyPress(event)) stand(null); };
    const onClick = (event: MouseEvent) => { stand(rowOf(event.target)); };
    // The control that submits can be the row's own, in a form around the rows; a form that a row opened can be submitted by code.
    const onSubmit = (event: SubmitEvent) => { stand(rowOf(event.submitter) ?? rowOf(event.target)); };
    stand(rowOf(document.activeElement));
    // A press or key that claims a focus kept for nobody is no arrival.
    const stopListening = listenForFocusClaim(document, (target, held) => { stand(held ? null : rowOf(target)); });
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('submit', onSubmit, true);
    return () => {
      last.current = null;
      stopListening();
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('submit', onSubmit, true);
    };
  }, []);
  useLayoutEffect(() => {
    const left = last.current;
    if (left && drawn.current.some(control => !control.isConnected)) ignoreHeldPress();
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
