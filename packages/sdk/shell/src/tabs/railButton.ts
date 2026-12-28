/** Looks shared by `LayoutMenu` and the button that stands for it until that code is there. Apart from both, so that the start-up chunk takes only these words. */
export const FOCUS_RING = 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring';
export const RAIL_BUTTON = `grid size-8 shrink-0 place-items-center rounded-md text-text-muted hover:bg-surface-row-hover ${FOCUS_RING}`;
