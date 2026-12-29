import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';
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

const inOrder = (controls: ReadonlySet<HTMLElement>) => [...controls].sort((a, b) => ((a.compareDocumentPosition(b) & FOLLOWING) ? -1 : 1));

/** What the control has open, such as the dialog that asks before it removes the row. It may stand longer than the control's row. */
const openedBy = (control: HTMLElement) => document.getElementById(control.getAttribute('aria-controls') ?? '');

/** The rows of one list, and the one the person is on. */
function createRows() {
  const controls = new Set<HTMLElement>();
  /** The controls in the order of the rows, while they all stand: as the person comes to one, and after each commit. */
  let drawn: HTMLElement[] = [];
  /** The rows that left before what they opened, each with the controls that stood above it. */
  const left = new Map<HTMLElement, HTMLElement[]>();
  let current: HTMLElement | null = null;

  /** The row of `target`: of the controls and the regions they opened that hold it, the innermost one's. */
  const rowOf = (target: EventTarget | null) => {
    let row: HTMLElement | null = null, holds: Element | null = null;
    for (const control of target instanceof Node ? [...controls, ...left.keys()] : []) {
      for (const part of [control, openedBy(control)]) {
        if (part?.contains(target as Node) && (!holds || holds.contains(part))) { row = control; holds = part; }
      }
    }
    return row;
  };
  const onPress = () => { stand(null); };
  const onKey = (event: KeyboardEvent) => { if (isKeyPress(event)) stand(null); };
  /** The person is now on this row, or on none. Only a person on a row is watched for the next press or key. */
  function stand(row: HTMLElement | null) {
    if (row && !current) {
      document.addEventListener('pointerdown', onPress, true);
      document.addEventListener('keydown', onKey, true);
    } else if (!row && current) {
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('keydown', onKey, true);
    }
    current = row;
    if (row) drawn = inOrder(controls);
  }

  return {
    controls,
    watch() {
      const onClick = (event: MouseEvent) => { stand(rowOf(event.target)); };
      // The control that submits can be the row's own, in a form around the rows; a form that a row opened can be submitted by code.
      const onSubmit = (event: SubmitEvent) => { stand(rowOf(event.submitter) ?? rowOf(event.target)); };
      stand(rowOf(document.activeElement));
      // A press or key that claims a focus kept for nobody is no arrival.
      const stopListening = listenForFocusClaim(document, (target, held) => { stand(held ? null : rowOf(target)); });
      document.addEventListener('click', onClick, true);
      document.addEventListener('submit', onSubmit, true);
      return () => {
        stand(null);
        left.clear();
        stopListening();
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('submit', onSubmit, true);
      };
    },
    settle(fallback: HTMLElement | null | undefined) {
      const before = drawn;
      drawn = inOrder(controls);
      before.forEach((control, at) => { if (!control.isConnected) left.set(control, before.slice(0, at)); });
      const row = current;
      if (row?.isConnected) {
        if (before.some(control => !control.isConnected)) {
          ignoreHeldPress();
          // Rows told apart by their place keep the pressed button, which now belongs to the next row.
          if (isFocusUnclaimed() && canTakeFocus(row)) row.focus();
        }
      } else if (row && !openedBy(row)?.contains(document.activeElement)) {
        stand(null);
        ignoreHeldPress();
        // The place the row left is right after the nearest row above it that still stands, so a row that moves up into a folded list
        // is the next one too.
        const above = left.get(row)?.filter(control => drawn.includes(control)).at(-1);
        const at = above ? drawn.indexOf(above) + 1 : 0;
        const near = [...drawn.slice(at), ...drawn.slice(0, at).reverse(), fallback];
        if (isFocusUnclaimed()) near.find(canTakeFocus)?.focus();
      }
      for (const control of left.keys()) if (control !== current && !openedBy(control)) left.delete(control);
    },
  };
}

/**
 * The focus after a row is removed: the same control of the next row, else of the previous row, else `fallback` (the add button,
 * the empty state). Call it in the component that draws the rows, and put the returned ref on the control of every row that removes
 * it.
 *
 * The person is on a row from the moment the focus arrives on its control, or on what that control opened (`aria-controls`), or a
 * click or submit happens there, until one of these happens elsewhere or a new press or key begins. When the control of that row has
 * left, and what it opened no longer has the focus, at once or after a server answer, and nobody has the focus, the focus moves in
 * that same commit. A held key removes one row: until it is released its repeats press neither the next row nor `fallback`.
 */
export function useRowFocus(fallback?: RefObject<HTMLElement | null>): (control: HTMLElement | null) => (() => void) | undefined {
  const [rows] = useState(createRows);
  useLayoutEffect(() => rows.watch(), [rows]);
  useLayoutEffect(() => { rows.settle(fallback?.current); });
  return useCallback(control => {
    if (!control) return undefined;
    rows.controls.add(control);
    return () => { rows.controls.delete(control); };
  }, [rows]);
}
