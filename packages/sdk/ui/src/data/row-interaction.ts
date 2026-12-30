import type * as React from 'react';

const INTERACTIVE_CHILD_SELECTOR =
  'a[href], button, input, select, textarea, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="checkbox"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="radio"], [role="switch"], [role="tab"], [tabindex]:not([tabindex="-1"])';

export interface RowPressOptions {
  /** Ignore clicks with Ctrl, Shift, Meta or Alt and clicks ending a text selection that crosses the row. */
  plainClickOnly?: boolean;
}

/** Whether a click belongs to the row itself rather than a portal, a nested control, an already-handled event, or (when requested) a modifier click or text selection. */
export function isRowPress(
  event: React.MouseEvent<HTMLElement>,
  options?: RowPressOptions,
): boolean {
  const { target, currentTarget: row } = event;
  if (event.defaultPrevented || !(target instanceof Element) || !row.contains(target)) return false;
  const interactive = target.closest(INTERACTIVE_CHILD_SELECTOR);
  if (interactive !== null && interactive !== row && row.contains(interactive)) return false;
  if (options?.plainClickOnly) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    const selection = row.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(row)) {
      return false;
    }
  }
  return true;
}
