import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { isFocusUnclaimed } from './focusHome';

const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

const canTakeFocus = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && !element.matches(':disabled') && !element.closest('[inert], [hidden]');

const presses = (event: KeyboardEvent) => event.key === 'Enter' || event.key === ' ';

/** Whether `target` is in what the control has open, which may stand longer than the control's row. */
const asks = (control: HTMLElement, target: EventTarget | null) => target instanceof Node && !!openedBy(control)?.contains(target);

/** The repeats of a key that is held press nothing until it is pressed anew. */
const ignoreRepeats = (event: KeyboardEvent) => {
  if (!presses(event)) return;
  if (event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); }
  else window.removeEventListener('keydown', ignoreRepeats, true);
};
const ignoreHeldPress = () => { window.addEventListener('keydown', ignoreRepeats, true); };

const inOrder = (controls: ReadonlySet<HTMLElement>) => [...controls].sort((a, b) => ((a.compareDocumentPosition(b) & FOLLOWING) ? -1 : 1));

/** What the control has open, such as the dialog that asks before it removes the row. */
const openedBy = (control: HTMLElement) => document.getElementById(control.getAttribute('aria-controls') ?? '');

/**
 * The focus after a row is removed: the same control of the next row, else of the previous row, else `fallback` (the add button,
 * the empty state). Call it in the component that draws the rows, and put the returned ref on the control of every row that removes
 * it.
 *
 * A row has the focus while its control has it, or what that control opened (`aria-controls`); a control pressed while nobody has
 * the focus counts too. When the control that had it last has left, at once or after a server answer, and nobody has the focus, the
 * focus moves in that same commit; a focus the person moved stays. A held key removes one row: until it is released its repeats
 * press neither the next row nor `fallback`.
 */
export function useRowFocus(fallback?: RefObject<HTMLElement | null>): (control: HTMLElement | null) => (() => void) | undefined {
  const controls = useRef(new Set<HTMLElement>());
  /** The controls in the order of the rows, while they all stand: as one gets the focus, and after each commit. */
  const drawn = useRef<HTMLElement[]>([]);
  const record = () => { drawn.current = inOrder(controls.current); };
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const note = (target: EventTarget | null) => {
      const row = target instanceof Node && [...controls.current].find(control => control.contains(target) || openedBy(control)?.contains(target));
      if (row) { last.current = row; record(); }
      else if (last.current && asks(last.current, target)) return;
      else if (!isFocusUnclaimed()) last.current = null;
    };
    const onFocusIn = (event: FocusEvent) => { note(event.target); };
    const onClick = (event: MouseEvent) => { if (isFocusUnclaimed()) note(event.target); };
    note(document.activeElement);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('click', onClick, true);
    return () => {
      last.current = null;
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('click', onClick, true);
    };
  }, []);
  useLayoutEffect(() => {
    const left = last.current;
    const gone = !!left && drawn.current.some(control => !control.isConnected);
    if (gone) ignoreHeldPress();
    // The row left before the dialog it opened: its place counts until that dialog closes.
    if (left && !left.isConnected && asks(left, document.activeElement)) return;
    // Rows told apart by their place keep the pressed button, which now belongs to the next row.
    if (gone && left.isConnected && isFocusUnclaimed() && canTakeFocus(left)) left.focus();
    if (left && !left.isConnected) {
      last.current = null;
      // The place the row left is right after the nearest row above it that still stands, so a row that moves up into a folded list
      // is the next one too.
      const now = inOrder(controls.current);
      const above = drawn.current.slice(0, drawn.current.indexOf(left)).filter(control => now.includes(control)).at(-1);
      const at = above ? now.indexOf(above) + 1 : 0;
      const near = [...now.slice(at), ...now.slice(0, at).reverse(), fallback?.current];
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
