# @ap/components `src/chart/` — chart contract (06 §16)

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the chart rules only.

## Charts
- Keep no module-global annotation store (06 §16).
- Do not re-create the renderer from an effect dependency.
- Memoize the overlay array (a new array redraws the overlay layer once).
- Empty ECharts series first: same-id series merge even under `replaceMerge`, leaving stale keys. Any other replace-merge component whose retained id shifts slot or drops a key path—plus `dataZoom` on reset and `tooltip` on destination change—is emptied in the same `fresh` payload before the main `setOption` (#3644). The merge order keeps the inside-dataZoom pan controller and an in-progress Brush alive during mid-drag redraws (including `rowPitch` charts declaring `dataZoom: []`, #3669).

## Invariants

- **CHT-01** · `packages/sdk/components/src/chart/EChartImpl.tsx` · A merged update leaves the same engine state as a fresh chart of the same option, and keeps an in-progress Brush and the pan controller across mid-drag redraws · stale keys and a reset Brush make an updated chart differ from a reopened one · check: `packages/sdk/components/src/chart/__tests__/EChartImpl.freshState.test.ts`
- **CHT-02** · `packages/sdk/components/src/chart/EChartImpl.tsx` · A redraw that changes only the theme or media branch keeps the user's zoom range · a theme change is not a data change and must not undo the user's view · check: `packages/sdk/components/src/chart/__tests__/EChartImpl.themeZoom.test.tsx`
- **CHT-03** · `packages/sdk/components/src/chart/EChartImpl.tsx` · A changed tooltip destination is applied as one engine action that keeps media branches, the live zoom and callbacks · a destination change made by a full option reset drops them · check: `packages/sdk/components/src/chart/__tests__/EChartImpl.tooltipHost.test.tsx`
- **CHT-04** · `packages/sdk/components/src/chart/analysisChartGeometry.ts` · An automatic row-label gutter is sized from text measured at the caption size of the mounted chart, and measured again when fonts arrive · an estimated width cuts or truncates equipment and Module names · check: `packages/sdk/components/src/chart/__tests__/analysisChartGeometry.rowLabelGutter.test.ts`
- **CHT-05** · `packages/sdk/components/src/chart/buildChartOption.ts` · Group columns are cut only when a whole line per name would leave the plot narrower than its minimum; names wrap or end in an ellipsis inside the canvas and tip their whole name · labels drawn outside the canvas are clipped by the pane · check: `packages/sdk/components/src/chart/__tests__/buildChartOption.rowGroupsNarrow.test.ts`
- **CHT-07** · `packages/sdk/components/src/chart/AnalysisChart.tsx` · A Top N horizontal bar fits its tick count to the measured width, so no two tick labels overlap, and rebuilds only when the tick setting changes · overlapping ticks are unreadable, and a rebuild per resize redraws the plot · check: `packages/sdk/components/src/chart/__tests__/AnalysisChart.topNTicks.test.tsx`
- **CHT-08** · `packages/sdk/components/src/chart/AnalysisChart.tsx` · In the table view a narrow chart keeps cell spacing and one line per cell, scrolling sideways · squeezed cells stack their text and grow the row height · check: `packages/sdk/components/src/chart/__tests__/AnalysisChart.tableNarrow.test.tsx`
- **CHT-09** · `packages/sdk/components/src/chart/EChartImpl.tsx` · `onReady` fires once per engine, after the first option is drawn, `onEvents` are bound and the initial Brush cursor is applied, and never after a failed first draw; listeners that must precede the first draw use the package-internal `onInit` · an action sent from `onReady` before the engine has a model is dropped, so a caller's Brush or cursor never takes effect · check: `packages/sdk/components/src/chart/__tests__/EChartImpl.tooltipHost.test.tsx`
