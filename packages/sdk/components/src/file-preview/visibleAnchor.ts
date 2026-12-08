/** Marks the preview grid's scroll container (`FilePreviewGrid` sets it), the area a full value's anchor must stay inside. */
export const GRID_SCROLLER_ATTRIBUTE = 'data-preview-grid';

/**
 * Where a full value anchors: the cell itself when the grid shows all of it, otherwise the top edge of its visible part.
 * A cell of many source lines can be taller than the grid; anchoring to the whole cell would place the popover past
 * the dialog on both sides. Body cells are measured below the sticky header row, which covers them.
 */
export function visibleAnchorRect(trigger: HTMLElement): DOMRect {
  const rect = trigger.getBoundingClientRect();
  const grid = trigger.closest<HTMLElement>(`[${GRID_SCROLLER_ATTRIBUTE}]`);
  if (!grid) return rect;
  const view = grid.getBoundingClientRect();
  const gridTop = view.top + grid.clientTop;
  const bottom = gridTop + grid.clientHeight;
  const header = trigger.closest('thead') ? undefined : grid.querySelector('thead');
  const top = header ? Math.max(gridTop, header.getBoundingClientRect().bottom) : gridTop;
  if (rect.top >= top && rect.bottom <= bottom) return rect;
  const left = Math.max(rect.left, view.left + grid.clientLeft);
  const right = Math.min(rect.right, view.left + grid.clientLeft + grid.clientWidth);
  return new DOMRect(left, Math.min(Math.max(rect.top, top), bottom), Math.max(0, right - left), 0);
}

/**
 * A virtual popover anchor at the visible part of `trigger`. Its `contextElement` is the trigger, so Floating UI still
 * watches the cell for resizes, ancestor scrolls and layout shifts and moves an open popover with it.
 */
export function visiblePartAnchor(getTrigger: () => HTMLElement | null) {
  return {
    getBoundingClientRect: () => {
      const trigger = getTrigger();
      return trigger ? visibleAnchorRect(trigger) : new DOMRect();
    },
    get contextElement() {
      return getTrigger() ?? undefined;
    },
  };
}
