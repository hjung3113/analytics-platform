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
 * A row has the focus while its control has it, or what that control opened (`aria-controls`); a control pressed while nobody has
 * the focus counts too. When the control that had it last has left, at once or after a server answer, and nobody has the focus, the
 * focus moves in that same commit; it stays when the person moved it, or pressed another place or a key meanwhile. A held key
 * removes one row: until it is released its repeats press neither the next row nor `fallback`.
 */
export function useRowFocus(fallback?: RefObject<HTMLElement | null>): (control: HTMLElement | null) => (() => void) | undefined {
  const controls = useRef(new Set<HTMLElement>());
  /** The controls in the order of the rows, while they all stand: as one gets the focus, and after each commit. */
  const drawn = useRef<HTMLElement[]>([]);
  const record = () => { drawn.current = [...controls.current].sort((a, b) => ((a.compareDocumentPosition(b) & FOLLOWING) ? -1 : 1)); };
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const note = (target: EventTarget | null) => {
      const row = target instanceof Node && [...controls.current].find(control => control.contains(target) || openedBy(control)?.contains(target));
      last.current = row || null;
      if (row) record();
    };
    // The presses that no focus home reports: nobody has the focus, and nobody keeps it.
    const onPress = (event: MouseEvent) => { if (isFocusUnclaimed()) note(event.target); };
    const onKey = (event: KeyboardEvent) => { if (isKeyPress(event) && isFocusUnclaimed()) last.current = null; };
    note(document.activeElement);
    const stopListening = listenForFocusClaim(document, note);
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('click', onPress, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      last.current = null;
      stopListening();
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('click', onPress, true);
      document.removeEventListener('keydown', onKey, true);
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
