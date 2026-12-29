/** Fit the strip from wide to tight. Always start with every handle drawn so a width has the same answer in either direction. */
export function watchGripFit(group: HTMLElement, resizeEnd: string): () => void {
  const strip = group.querySelector<HTMLElement>(':scope > .dv-tabs-and-actions-container');
  const scrollable = strip?.querySelector<HTMLElement>(':scope > .dv-scrollable');
  const tabs = scrollable?.querySelector<HTMLElement>(':scope > .dv-tabs-container');
  if (!strip || !scrollable || !tabs) return () => {};
  const root = strip.closest('[data-dock-layout]');
  const chartTitleBasis = '--dock-chart-title-basis';
  const measure = () => {
    // A sash drag answers once, when it ends.
    if (root?.hasAttribute('data-dock-resizing')) return;
    if (!tabs.querySelector('[data-dock-grip-icon]')) {
      strip.removeAttribute('data-dock-grip-fit');
      strip.style.removeProperty(chartTitleBasis);
      return;
    }
    strip.setAttribute('data-dock-grips-measuring', 'wide');
    let fit: 'no-grips' | 'tight' | undefined;
    const wideWidth = tabs.scrollWidth;
    if (wideWidth > tabs.clientWidth) {
      if (strip.querySelector('[data-dock-chart-head] [data-chart-toolbar-start]')) {
        // Keep the settings head's flex split so the space from the dots goes back to the title.
        const basis = `${wideWidth}px`;
        if (strip.style.getPropertyValue(chartTitleBasis) !== basis) strip.style.setProperty(chartTitleBasis, basis);
      }
      strip.setAttribute('data-dock-grips-measuring', 'no-grips');
      fit = tabs.scrollWidth <= tabs.clientWidth ? 'no-grips' : 'tight';
    }
    if (fit === undefined) strip.removeAttribute('data-dock-grip-fit');
    else if (strip.getAttribute('data-dock-grip-fit') !== fit) strip.setAttribute('data-dock-grip-fit', fit);
    strip.removeAttribute('data-dock-grips-measuring');
  };
  let frame: number | undefined;
  const schedule = () => {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => { frame = undefined; measure(); });
  };
  // The strip grows while the hidden handles keep the row its old width; the row shrinks when the actions beside it grow.
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
  resize?.observe(strip);
  resize?.observe(scrollable);
  const changes = new MutationObserver(schedule);
  changes.observe(tabs, { subtree: true, childList: true, characterData: true, attributeFilter: ['aria-selected'] });
  root?.addEventListener(resizeEnd, schedule);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    resize?.disconnect();
    changes.disconnect();
    root?.removeEventListener(resizeEnd, schedule);
    strip.removeAttribute('data-dock-grip-fit');
    strip.style.removeProperty(chartTitleBasis);
  };
}
