// Apart from `chartMarks.ts`: every page's start reads these numbers, and the drawing code there loads with the first chart.
/**
 * Plot heights by size step, px (#2725). `regular` is the AnalysisChart kinds' default and `regularFrame` the time-series Frame's; both sit
 * in the 240–280 band. Row-based charts (topNBar, horizontal bars with `rowPitch`) grow by rows instead: `rowPitch` per row.
 */
export const CHART_HEIGHTS = { compact: 200, regularFrame: 260, regular: 280, hero: 360, fillMin: 320, rowPitch: 28 } as const;
