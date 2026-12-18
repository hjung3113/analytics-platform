import { flushSync } from 'react-dom';

type Fit = {
  fill?: () => void;
  hold?: () => void;
  measure?: () => void;
  finish?: () => void;
};

// Dockview renders retained panels in overlays. Use the nearest panel, not a bubbling event
// or a workspace-wide listener: a nested dock has to commit its own overlays first.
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

/** Called after Dockview's overlay writes, never during ResizeObserver delivery. */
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
