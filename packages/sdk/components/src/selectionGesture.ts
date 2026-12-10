import { useMemo, useRef } from 'react';

/** The fields of a native click, key or `contextmenu` event that analysis selection reads (charts and table cells). */
export type PointerGesture = { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number; buttons?: number };

/** ⌘, Ctrl or Shift held on a click adds the value to the analysis selection instead of replacing it (chart.md §16, components.md). */
export const addsToSelection = (event?: PointerGesture) => !!(event?.metaKey || event?.ctrlKey || event?.shiftKey);

/**
 * A `contextmenu` that macOS made from Ctrl + primary-button click: button 0 (Chromium, Safari) or button 2 with only
 * the primary button pressed (Firefox release). A right click presses the secondary button (`buttons` 2) and still
 * opens the menu.
 */
export const isCtrlPrimaryClick = (event?: PointerGesture) => !!event?.ctrlKey && (event.button === 0 || event.buttons === 1);

/**
 * Reads each macOS Ctrl+primary press once. Chromium and Firefox send only the `contextmenu`; Safari follows it with a
 * `click` of the same press, which `tail` reports so the selection does not change twice (a set would add, then remove).
 * That `click` carries the modifiers held at release, so it is matched by press, not by Ctrl. Each press starts with
 * `down` (the chart's `mousedown` on a mark, a cell's `mousedown`), so a later press's click is never a tail.
 */
export function useCtrlPrimaryPress() {
  const readFromMenu = useRef(false);
  return useMemo(() => ({
    down: () => { readFromMenu.current = false; },
    /** True when this `contextmenu` is a Ctrl+primary press, read as that press's click. */
    menu: (event?: PointerGesture) => (readFromMenu.current = isCtrlPrimaryClick(event)),
    /** True, once, for the `click` that ends a press already read from its `contextmenu`. */
    tail: () => {
      const tail = readFromMenu.current;
      readFromMenu.current = false;
      return tail;
    },
  }), []);
}
