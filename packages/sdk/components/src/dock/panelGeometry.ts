import { flushSync } from 'react-dom';

export const RESIZE_END = 'dock-resize-end';

type Fit = {
  fill?: () => void;
  hold?: () => void;
  measure?: () => void;
  finish?: () => void;
};

// A retained panel owns its geometry listeners. Nested docks report for their
// own panels, independently of the workspace containing them.
const fits = new WeakMap<Element, Set<Fit>>();
const deferredReveals = new WeakSet<Element>();

export function deferDockPanelReveal(panel: Element, waiting: boolean) {
  if (waiting) deferredReveals.add(panel);
  else deferredReveals.delete(panel);
}

export function dockPanelRevealDeferred(node: HTMLElement | null) {
  const panel = node?.closest('[data-dock-panel]');
  return !!panel && deferredReveals.has(panel);
}

export function observeDockPanelGeometry(node: HTMLElement, fit: Fit) {
  const panel = node.closest('[data-dock-panel]');
  if (!panel) return;
  let listeners = fits.get(panel);
  if (!listeners) fits.set(panel, listeners = new Set());
  listeners.add(fit);
  return () => { listeners.delete(fit); };
}

/** Called once the retained panel has its final size, outside ResizeObserver delivery. */
export function commitDockPanelGeometry(panels: readonly Element[]) {
  const listeners = panels.flatMap(panel => [...(fits.get(panel) ?? [])].map(fit => ({ panel, fit })));
  const run = (phase: keyof Fit) => {
    for (const { panel, fit } of listeners) if (fits.get(panel)?.has(fit)) fit[phase]?.();
  };
  run('hold');
  try {
    // Fill height can affect scrollbar width. Commit it before reading the plot, then
    // commit the width-derived option before releasing the chart's existing draw.
    if (listeners.some(({ fit }) => fit.fill)) flushSync(() => run('fill'));
    if (listeners.some(({ fit }) => fit.measure)) flushSync(() => run('measure'));
  } finally {
    run('finish');
  }
}
