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

/**
 * Width of an element's content box, tracked with a ResizeObserver, a scrollbar of its own counted in: the layout this width picks may be what
 * brings that scrollbar, so it must not decide the next pick. 0 until measured (or where there is no observer).
 * While `active` is false (the board is minimized: `display: none` measures 0) nothing is observed and the last valid width stays;
 * becoming active measures again.
 */
export function useElementWidth(ref: RefObject<HTMLElement | null>, active = true): number {
  return useWidth(ref, active, false).width;
}

/** Null until this showing has been measured. Zero keeps the last usable width, or starts wide. */
export function useShownWidth(ref: RefObject<HTMLElement | null>, active: boolean): number | null {
  const { width, ready } = useWidth(ref, active, true);
  return ready ? width : null;
}

function useWidth(ref: RefObject<HTMLElement | null>, active: boolean, keepZero: boolean) {
  const [width, setWidth] = useState(0);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    let live = true;
    const measure = (next: number) => { if (!keepZero || next > 0) setWidth(next); };
    measure(contentWidth(element));
    if (keepZero) setReady(true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
      const entry = entries.at(-1);
      if (live && entry) measure(entry.contentRect.width + scrollbarWidth(element));
    });
    observer?.observe(element);
    return () => {
      live = false;
      observer?.disconnect();
      if (keepZero) setReady(false);
    };
  }, [ref, active, keepZero]);
  return { width, ready: active && ready };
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
