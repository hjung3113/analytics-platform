/**
 * Narrow tab strips keep the title handle on the selected tab only (#4044, owner 2026-12-13). The answer comes from the row as it is with every handle
 * drawn (`data-dock-grips-measuring`), never from the current answer, so one strip width always gives one result and a slow sash drag flips it once.
 */
export function watchGripFit(group: HTMLElement, resizeEnd: string): () => void {
  const strip = group.querySelector<HTMLElement>(':scope > .dv-tabs-and-actions-container');
  const scrollable = strip?.querySelector<HTMLElement>(':scope > .dv-scrollable');
  const tabs = scrollable?.querySelector<HTMLElement>(':scope > .dv-tabs-container');
  if (!strip || !scrollable || !tabs) return () => {};
  const root = strip.closest('[data-dock-layout]');
  const measure = () => {
    // A sash drag answers once, when it ends.
    if (root?.hasAttribute('data-dock-resizing')) return;
    if (tabs.querySelectorAll('[data-dock-grip-icon]').length < 2) { strip.removeAttribute('data-dock-grips-compact'); return; }
    strip.setAttribute('data-dock-grips-measuring', '');
    const compact = tabs.scrollWidth > tabs.clientWidth;
    strip.removeAttribute('data-dock-grips-measuring');
    strip.toggleAttribute('data-dock-grips-compact', compact);
  };
  measure();
  // The strip grows while the hidden handles keep the row its old width; the row shrinks when the actions beside it grow.
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
  resize?.observe(strip);
  resize?.observe(scrollable);
  const changes = new MutationObserver(measure);
  changes.observe(tabs, { subtree: true, childList: true, characterData: true, attributeFilter: ['aria-selected'] });
  root?.addEventListener(resizeEnd, measure);
  return () => {
    resize?.disconnect();
    changes.disconnect();
    root?.removeEventListener(resizeEnd, measure);
    strip.removeAttribute('data-dock-grips-compact');
  };
}
