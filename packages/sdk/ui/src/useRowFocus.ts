import { useCallback, useRef, type RefObject } from 'react';
import { isFocusUnclaimed } from './focusHome';

const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

const canTakeFocus = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && !element.matches(':disabled') && !element.closest('[inert], [hidden]');

/**
 * The focus after a row is removed: the same control of the next row, else of the previous row, else `fallback` (the add button,
 * the empty state). Put the returned ref on the control of every row that removes it. When the control that had the focus last in
 * this list leaves, at once or after a server answer, and nobody has the focus, the focus moves; a focus the person moved stays.
 */
export function useRowFocus(fallback?: RefObject<HTMLElement | null>): (control: HTMLElement | null) => (() => void) | undefined {
  const controls = useRef(new Set<HTMLElement>());
  const last = useRef<HTMLElement | null>(null);
  return useCallback(control => {
    if (!control) return undefined;
    const doc = control.ownerDocument;
    const listed = controls.current;
    // Every focus of the document tells whether the person is still at this row; the row's own control is the target when it is.
    const onFocusIn = (event: FocusEvent) => {
      if (event.target === control) last.current = control;
      else if (last.current === control && !isFocusUnclaimed(doc)) last.current = null;
    };
    listed.add(control);
    doc.addEventListener('focusin', onFocusIn, true);
    if (doc.activeElement === control) last.current = control;
    return () => {
      listed.delete(control);
      doc.removeEventListener('focusin', onFocusIn, true);
      if (last.current !== control) return;
      last.current = null;
      // The control is still in its place here, so the order of the rows is the one the person saw.
      const after = (other: HTMLElement) => (control.compareDocumentPosition(other) & FOLLOWING) !== 0;
      const ordered = [...listed].sort((a, b) => ((a.compareDocumentPosition(b) & FOLLOWING) ? -1 : 1));
      const near = [...ordered.filter(after), ...ordered.filter(other => !after(other)).reverse()];
      // The other rows of this commit are gone by then.
      queueMicrotask(() => {
        if (control.isConnected || !isFocusUnclaimed(doc)) return;
        const target = [...near, fallback?.current].find(canTakeFocus);
        target?.focus();
      });
    };
  }, [fallback]);
}
