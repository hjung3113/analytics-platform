/** Minimum spacing between horizontal value-axis labels, in px. */
export const MIN_TICK_PITCH = 64;
/** The tick count below which a plot is treated as narrow; ECharts' own default is about this many. */
export const DEFAULT_TICKS = 5;

/**
 * Tick settings for a horizontal value axis whose plot is `gridPlotWidth` px wide, the Frame's rule (#3467): a plot that cannot hold
 * `DEFAULT_TICKS` labels at `MIN_TICK_PITCH` gets as many as fit (at least one), and labels that still touch are hidden; a wide plot keeps
 * ECharts' defaults instead of printing `1,0002,000`.
 */
export function fittedValueAxisTicks(gridPlotWidth: number): { splitNumber?: number; axisLabel?: { hideOverlap: true } } {
  const tickCount = Math.floor(gridPlotWidth / MIN_TICK_PITCH);
  return tickCount < DEFAULT_TICKS ? { splitNumber: Math.max(1, tickCount), axisLabel: { hideOverlap: true } } : {};
}
