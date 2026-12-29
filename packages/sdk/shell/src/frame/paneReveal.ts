/** What the start code and the lazy dock both measure of a focused control. A leaf, so neither imports the other for it. */
export type LayoutReveal = { target: Element | null; offset: number };

export function paneAround(area: HTMLElement, element: Element) {
  const card = element.closest<HTMLElement>('#platform-main, [data-side-screen]');
  if (card?.parentElement === area) return card;
  const dock = element.closest('[data-pane-dock]');
  if (dock?.parentElement === area) return element.closest<HTMLElement>('[data-dock-separator], [data-dock-group]');
  return null;
}

export function horizontallyVisible(area: HTMLElement, element: Element, width = area.clientWidth) {
  const start = area.getBoundingClientRect().left + area.clientLeft;
  const end = start + width;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || width <= 0) return false;
  return rect.width > width ? rect.right > start && rect.left < end : rect.left > start - 1 && rect.right < end + 1;
}

export const clampOffset = (area: HTMLElement, offset: number) => Math.min(offset, Math.max(0, area.scrollWidth - area.clientWidth));

export function checkRevealScroll(area: HTMLElement, pending: LayoutReveal) {
  if (pending.target && area.scrollLeft !== clampOffset(area, pending.offset)) pending.target = null;
}
