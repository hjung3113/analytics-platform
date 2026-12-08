import { useMemo, useRef } from 'react';

/** The pointer fields of a native click or `contextmenu` event that the shared charts read. */
export type PointerGesture = { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number; buttons?: number };

/** ⌘, Ctrl or Shift held on a point click adds the point to the selection instead of replacing it (chart.md §16). */
export const addsToSelection = (event?: PointerGesture) => !!(event?.metaKey || event?.ctrlKey || event?.shiftKey);

/**
 * A `contextmenu` that macOS made from Ctrl + primary-button click: button 0 (Chromium, Safari) or button 2 with only
 * the primary button pressed (Firefox release). A right click presses the secondary button (`buttons` 2) and still
 * opens the menu.
 */
export const isCtrlPrimaryClick = (event?: PointerGesture) => !!event?.ctrlKey && (event.button === 0 || event.buttons === 1);

/**
 * Reads each macOS Ctrl+primary press once. Chromium and Firefox send only the `contextmenu`; Safari follows it with a
 * Ctrl `click` of the same press, which `tail` reports so the chart does not select twice (a set selection would add,
 * then remove). Each press starts with `down` (the chart's `mousedown` on a mark), so a later click is never a tail.
 */
export function useCtrlPrimaryPress() {
  const readFromMenu = useRef(false);
  return useMemo(() => ({
    down: () => { readFromMenu.current = false; },
    /** True when this `contextmenu` is a Ctrl+primary press that the chart reads as that press's click. */
    menu: (event?: PointerGesture) => (readFromMenu.current = isCtrlPrimaryClick(event)),
    /** True when this `click` ends a press already read from its `contextmenu`. */
    tail: (event?: PointerGesture) => readFromMenu.current && !!event?.ctrlKey,
  }), []);
}
