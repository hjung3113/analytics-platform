/** The pointer fields of a native click or `contextmenu` event that the shared charts read. */
export type PointerGesture = { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number };

/** ⌘, Ctrl or Shift held on a point click adds the point to the selection instead of replacing it (chart.md §16). */
export const addsToSelection = (event?: PointerGesture) => !!(event?.metaKey || event?.ctrlKey || event?.shiftKey);

/**
 * macOS turns Ctrl + primary-button click into a `contextmenu` event (button 0) and fires no `click`, so a chart
 * reads that event as Ctrl+click. A right click keeps button 2 and still opens the menu.
 */
export const isCtrlPrimaryClick = (event?: PointerGesture) => !!event?.ctrlKey && event.button === 0;
