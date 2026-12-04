/** Minimum spacing between horizontal value-axis labels, in px. */
export const MIN_TICK_PITCH = 64;
/** The tick count below which a plot is treated as narrow; ECharts' own default is about this many. */
export const DEFAULT_TICKS = 5;

/** The tick count a fitted axis gets; `null` leaves the count to ECharts. */
export type FittedSplit = number | null;

/** How many value-axis ticks fit `gridPlotWidth` px: fewer than `DEFAULT_TICKS` labels at `MIN_TICK_PITCH`, else ECharts' own count (`null`). */
export function fittedSplit(gridPlotWidth: number): FittedSplit {
  const tickCount = Math.floor(gridPlotWidth / MIN_TICK_PITCH);
  return tickCount < DEFAULT_TICKS ? Math.max(1, tickCount) : null;
}

/**
 * Tick settings for a horizontal value axis with a fitted tick count (the Frame's rule, #3467): labels that still touch are hidden.
 */
export function ticksForSplit(split: Exclude<FittedSplit, null>): { splitNumber: number; axisLabel: { hideOverlap: true } } {
  return { splitNumber: split, axisLabel: { hideOverlap: true } };
}

/** Tick settings for a horizontal value axis whose plot is `gridPlotWidth` px wide, the Frame's rule (#3467). */
export function fittedValueAxisTicks(gridPlotWidth: number): Partial<ReturnType<typeof ticksForSplit>> {
  const split = fittedSplit(gridPlotWidth);
  return split === null ? {} : ticksForSplit(split);
}
