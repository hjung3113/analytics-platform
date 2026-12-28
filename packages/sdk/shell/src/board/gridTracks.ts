import { useLayoutEffect, useState, type RefObject } from 'react';
import { layoutShape, type Arrangement, type BoardLayout } from './boardModel';
import { GRID_GAP, PANE_BODY_MIN_HEIGHT, PANE_HEADER_HEIGHT, PANE_MIN_WIDTH } from './layout';

// Apart from `layout`, which the shell loads at the start: only the board draws a grid.

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Stored percentages stay untouched; responsive constraints apply only to the rendered tracks. */
export function effectiveTracks(layout: BoardLayout, arrangement: Arrangement, width: number, availableHeight: number) {
  const { rows, columns } = layoutShape(layout);
  const columnSpace = Math.max(columns * PANE_MIN_WIDTH, width - (columns - 1) * GRID_GAP);
  const columnBounds = columns === 1 ? { min: 100, max: 100 } : { min: PANE_MIN_WIDTH / columnSpace * 100, max: (columnSpace - PANE_MIN_WIDTH) / columnSpace * 100 };
  const firstWidth = columnSpace * clamp(arrangement.columns[0], columnBounds.min, columnBounds.max) / 100;
  const widths = columns === 1 ? [columnSpace] : [firstWidth, columnSpace - firstWidth];
  const minimums = Array.from({ length: columns }, (_, c) => Array.from({ length: rows }, (_, r) =>
    PANE_HEADER_HEIGHT + (arrangement.collapsed.includes(r * columns + c) ? 0 : PANE_BODY_MIN_HEIGHT)));
  const height = Math.max(availableHeight, ...minimums.map(values => values.reduce((a, b) => a + b, 0) + (rows - 1) * GRID_GAP));
  const rowSpace = height - (rows - 1) * GRID_GAP;
  const rowBounds = minimums.map((values, c) => {
    if (rows === 1) return { min: 100, max: 100 };
    if (arrangement.collapsed.includes(c)) return { min: values[0] / rowSpace * 100, max: values[0] / rowSpace * 100 };
    if (arrangement.collapsed.includes(columns + c)) return { min: (rowSpace - values[1]) / rowSpace * 100, max: (rowSpace - values[1]) / rowSpace * 100 };
    return { min: values[0] / rowSpace * 100, max: (rowSpace - values[1]) / rowSpace * 100 };
  });
  const heights = rowBounds.map((bounds, c) => {
    if (rows === 1) return [height];
    const first = rowSpace * clamp(arrangement.rows[c][0], bounds.min, bounds.max) / 100;
    return [first, rowSpace - first];
  });
  return { widths, heights, height, columnBounds, rowBounds };
}

/** The panel is flex-sized after head, Context and tabs; subtract actual padding and conditional guidance. */
export function useGridHeight(panel: RefObject<HTMLElement | null>, guidance: RefObject<HTMLElement | null>, allEmpty: boolean, active = true): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || !active) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const note = guidance.current;
      const noteHeight = note ? note.getBoundingClientRect().height + (parseFloat(getComputedStyle(note).marginBottom) || 0) : 0;
      setHeight(Math.max(0, element.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0) - noteHeight));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (guidance.current) observer.observe(guidance.current);
    return () => observer.disconnect();
  }, [panel, guidance, allEmpty, active]);
  return height;
}
