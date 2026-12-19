# @ap/components `src/chart/` — chart contract (06 §16)

[Chart design](DESIGN.md)

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the chart rules only.

## Charts
- Keep no module-global annotation store (06 §16).
- Do not re-create the renderer from an effect dependency.
- A first draw that waited its turn checks `dockPanelRevealDeferred` when it runs, because the panel may have been hidden and shown again meanwhile; the dock's fit then draws it at the committed size. The fit draws a chart that is not waiting at once. A failure in either draw goes to the panel boundary through `drawOutsideReact`, so the other charts of the fit still draw.
- Memoize the overlay array (a new array redraws the overlay layer once).
- Empty ECharts series first: same-id series merge even under `replaceMerge`, leaving stale keys. Any other replace-merge component whose retained id shifts slot or drops a key path—plus `dataZoom` on reset and `tooltip` on destination change—is emptied in the same `fresh` payload before the main `setOption` (#3644). The merge order keeps the inside-dataZoom pan controller and an in-progress Brush alive during mid-drag redraws (including `rowPitch` charts declaring `dataZoom: []`, #3669).

## Invariants

- **CHT-11** · `packages/sdk/components/src/chart/FramePointTools.tsx` · A visual replacement for a native control shows keyboard focus in forced colors, where shadow rings disappear · check: `packages/sdk/components/src/chart/__tests__/AnalysisChartFrame.status.test.tsx`
- **CHT-16** · `packages/sdk/components/src/selectionGesture.ts` · Whether a point click adds to the selection is decided only by `addsToSelection` (⌘, Ctrl or Shift), which `AnalysisChartFrame` and `AnalysisChart` share; both read a Ctrl `contextmenu` of a primary press (button 0, or `buttons` 1) on a mark as Ctrl+click and select once per press (`useCtrlPrimaryPress`), while a right click (`buttons` 2) and a press off a mark keep their menus · macOS sends Ctrl+click as a `contextmenu` whose shape differs by browser (Safari adds a `click` of the same press, without Ctrl when Ctrl is released first; Firefox release reports button 2), so a missed shape opens the browser menu and a double read removes the value a set selection just added · check: `packages/sdk/components/src/chart/__tests__/chartAdditiveGesture.test.tsx`
- **CHT-04** · `packages/sdk/components/src/chart/analysisChartGeometry.ts` · Measure the automatic gutter at the mounted caption size and remeasure after fonts load. · check: `packages/sdk/components/src/chart/__tests__/analysisChartGeometry.rowLabelGutter.test.ts`
- **CHT-05** · `packages/sdk/components/src/chart/buildChartOption.ts` · Within a clipped pane, wrap or ellipsize names inside the canvas only as needed for the minimum plot. Keep the full-name tooltip reachable. · check: `packages/sdk/components/src/chart/__tests__/buildChartOption.rowGroupsNarrow.test.ts`
- **CHT-07** · `packages/sdk/components/src/chart/AnalysisChart.tsx` · Check rendered Top N ticks for overlap at the mounted width and actual font. · check: `packages/sdk/components/src/chart/__tests__/AnalysisChart.topNTicks.test.tsx`
- **CHT-08** · `packages/sdk/components/src/chart/AnalysisChart.tsx` · At narrow rendered widths, scroll sideways and keep single-line cells with their spacing. · check: `packages/sdk/components/src/chart/__tests__/AnalysisChart.tableNarrow.test.tsx`
- **CHT-09** · `packages/sdk/components/src/chart/EChartImpl.tsx` · Send `onReady` once per engine after first draw, event binding and initial Brush cursor. Suppress it on first-draw failure. Use internal `onInit` for pre-draw listeners. · check: `pnpm --filter @ap/components exec vitest run src/chart/__tests__/EChartImpl.tooltipHost.test.tsx src/chart/__tests__/chartFailedStart.test.tsx`
- **CHT-10** · `packages/sdk/components/src/chart/buildChartOption.ts` · Follow the value axis’s visible drawn extent through zoom and keep the unit inside the live canvas. · check: `packages/sdk/components/src/chart/__tests__/buildChartOption.rowGroupsNarrow.test.ts`
- **CHT-15** · `packages/sdk/components/src/chart/buildChartOption.ts` · In a rendered narrow pane, reserve row identity and minimum plot width before fitting bar-end text inside the pane. Fit the fixed-pitch grid to measured width even with all label text undefined. · check: `pnpm --filter @ap/components exec vitest run src/chart/__tests__/buildChartOption.totalUnit.test.ts src/chart/__tests__/AnalysisChartFrame.rowLabels.test.tsx`
