import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isFocusUnclaimed } from '@ap/ui';

/**
 * What a one-line page head gives up when the chip lane has already folded to `+n` and the line still does not fit, first to last (#4523):
 * first what is only read, then the editors, which open the same from `⋯`, then the brought condition (cleared in `+n`), then the end of
 * the title, then what the person works with now (analysis selection, changed-query actions), and finally the floor widths of the remaining
 * title and Scope chip when even everything folded still overflows (e.g. at a larger browser font).
 */
export const lineFoldOrder = ['notes', 'status', 'page', 'conditions', 'clear', 'title', 'selection', 'actions', 'lead'] as const;
export type LineFold = typeof lineFoldOrder[number];

/** `before`: the width the line needed with this part on it. `saved`: what folding it freed, null until the line is measured without it. `metric`: font-size key at measurement. */
type Folded = { before: number; saved: number | null; metric?: string };

/**
 * One step towards the parts that fit. `needed` is the narrowest the line gets with `folded` away. A part returns exactly at the width
 * it needs, so a line on which everything fits never looks folded, and folding and returning cannot take turns at one width.
 * When `metric` (font size) changes, saved widths from the previous font size are forgotten.
 */
export function nextLineFold(folded: readonly Folded[], parts: number, needed: number, width: number, metric = ''): readonly Folded[] {
  if (folded.length > 0 && (folded[0]?.metric ?? '') !== metric) return [];
  const last = folded[folded.length - 1];
  const saved = last?.saved ?? 0;
  if (last?.saved === null) return [...folded.slice(0, -1), { ...last, saved: Math.max(0, last.before - needed) }];
  // Boxes are fractional and the client width is whole.
  if (needed > width + 0.5) return folded.length < parts ? [...folded, { before: needed, saved: null, metric }] : folded;
  return last && needed + saved <= width ? folded.slice(0, -1) : folded;
}

function fontMetric(node: HTMLElement) {
  return `${getComputedStyle(node.ownerDocument.documentElement).fontSize}|${getComputedStyle(node).fontSize}`;
}

/** The line's width with every part at its narrowest. Reads layout: the row is squeezed for the read and put back before anything can see it. */
function neededWidth(row: HTMLElement) {
  const { flex, width } = row.style;
  row.style.flex = 'none';
  row.style.width = '0px';
  const { left } = row.getBoundingClientRect();
  const right = Math.max(left, ...Array.from(row.children, part => part.getBoundingClientRect().right));
  const needed = right - left + row.scrollLeft + (parseFloat(getComputedStyle(row).paddingRight) || 0);
  row.style.flex = flex;
  row.style.width = width;
  return needed;
}

/** `parts`: what is on this line, in folding order. `content` changes with what a folded part would draw, so its old width is not used again. */
export function useLineFold({ row, parts, content, enabled, menu, keepsOwnFocus }: {
  row: RefObject<HTMLElement | null>;
  parts: readonly LineFold[];
  content: string;
  enabled: boolean;
  /** The page's `⋯`: it takes the focus of a control that folds into it. */
  menu: RefObject<HTMLElement | null>;
  /** The chip lane moves focus between its chips and `+n` itself. */
  keepsOwnFocus: (active: Element) => boolean;
}): ReadonlySet<LineFold> {
  const key = enabled ? `${parts.join()}|${content}` : '';
  const [state, setState] = useState<{ key: string; folded: readonly Folded[] }>({ key, folded: [] });
  if (state.key !== key) setState({ key, folded: [] });
  const focused = useRef<HTMLElement | null>(null);
  const measure = useRef<() => void>(() => {});
  const count = parts.length;
  // After every commit: a part can change its width without changing the row's.
  useLayoutEffect(() => {
    const from = focused.current;
    focused.current = null;
    if (from && !from.isConnected && isFocusUnclaimed()) menu.current?.focus({ preventScroll: true });
    let asked = false;
    measure.current = () => {
      const node = row.current;
      // An observer can report again before React commits the last step.
      if (!enabled || !node || asked) return;
      const width = node.clientWidth;
      if (width <= 0) return;
      const folded = nextLineFold(state.folded, count, neededWidth(node), width, fontMetric(node));
      if (folded === state.folded) return;
      asked = true;
      const active = document.activeElement;
      if (active instanceof HTMLElement && !isFocusUnclaimed() && node.contains(active) && !keepsOwnFocus(active)) focused.current = active;
      setState({ key, folded });
    };
    measure.current();
  });
  useLayoutEffect(() => {
    const node = row.current;
    if (!enabled || !node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { measure.current(); });
    observer.observe(node);
    for (const part of node.children) observer.observe(part);
    return () => { observer.disconnect(); };
  }, [row, enabled, state]);
  return new Set(parts.slice(0, state.folded.length));
}
