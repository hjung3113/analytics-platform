import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * Narrowest a pane may get before the grid stacks (docs/16 §4): measured on the grid container, not the viewport, so the 788px main
 * column at 1280 + a 440px detail slot keeps a 2×2 in two columns. Kept after measuring the three board menus at that width (#498, docs/16 §4).
 */
export const PANE_MIN_WIDTH = 340;
/** The grid gap in px (`gap-3` = 12px); `drawnColumns` needs the number. */
export const GRID_GAP = 12;

const pixels = (...edges: string[]) => edges.reduce((sum, edge) => sum + (parseFloat(edge) || 0), 0);
/** The first read, before the observer answers. */
const contentWidth = (element: HTMLElement): number => {
  const style = getComputedStyle(element);
  return element.getBoundingClientRect().width - pixels(style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth);
};
/** What a space-taking scrollbar of the element itself takes from `contentRect`; 0 for an overlay one. */
const scrollbarWidth = (element: HTMLElement): number => {
  const style = getComputedStyle(element);
  return Math.max(0, element.offsetWidth - element.clientWidth - pixels(style.borderLeftWidth, style.borderRightWidth));
};

export function observeBox(element: HTMLElement, measure: (entry?: ResizeObserverEntry) => void, box?: ResizeObserverBoxOptions) {
  measure();
  let live = true;
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
    const entry = entries.at(-1);
    if (live && entry) measure(entry);
  });
  observer?.observe(element, box ? { box } : undefined);
  return () => { live = false; observer?.disconnect(); };
}

/**
 * Observable content width including its own scrollbar, so a projection cannot change its breakpoint by bringing a scrollbar.
 * Null before the first read. A zero read keeps the previous width, and an inactive element is measured again when it is shown.
 */
export function useElementWidth(ref: RefObject<HTMLElement | null>, active = true): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    return observeBox(element, entry => {
      const measured = entry ? entry.contentRect.width + scrollbarWidth(element) : contentWidth(element);
      setWidth(previous => measured > 0 ? measured : previous ?? 0);
    });
  }, [ref, active]);
  return width;
}

/** Columns actually drawn: the layout's own, or one when each pane would fall under `PANE_MIN_WIDTH`. The stored layout never changes. */
export function drawnColumns(columns: number, width: number): number {
  if (columns <= 1 || width <= 0) return columns;
  return (width - GRID_GAP * (columns - 1)) / columns < PANE_MIN_WIDTH ? 1 : columns;
}

/** 40px head plus the pane's two outer borders; expanded bodies keep 120px. */
export const PANE_HEADER_HEIGHT = 42;
export const PANE_BODY_MIN_HEIGHT = 120;
export const STACKED_PANE_MIN_HEIGHT = 400;
export type SplitBounds = { min: number; max: number };
