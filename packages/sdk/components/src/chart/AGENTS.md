# @ap/components `src/chart/` — chart contract (06 §16)

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the chart rules only.

## Charts
- Keep no module-global annotation store (06 §16).
- Do not re-create the renderer from an effect dependency.
- Memoize the overlay array (a new array redraws the overlay layer once).
- Empty ECharts series first: same-id series merge even under `replaceMerge`, leaving stale keys. Any other replace-merge component whose retained id shifts slot or drops a key path—plus `dataZoom` on reset and `tooltip` on destination change—is emptied in the same `fresh` payload before the main `setOption` (#3644). The merge order keeps the inside-dataZoom pan controller and an in-progress Brush alive during mid-drag redraws (including `rowPitch` charts declaring `dataZoom: []`, #3669).

## Invariants

- **CHT-11** · `packages/sdk/components/src/chart/FramePointTools.tsx` · A visual replacement for a native control shows keyboard focus in forced colors, where shadow rings disappear · check: `packages/sdk/components/src/chart/__tests__/AnalysisChartFrame.status.test.tsx`
- **CHT-16** · `packages/sdk/components/src/selectionGesture.ts` · Whether a point click adds to the selection is decided only by `addsToSelection` (⌘, Ctrl or Shift), which `AnalysisChartFrame` and `AnalysisChart` share; both read a Ctrl `contextmenu` of a primary press (button 0, or `buttons` 1) on a mark as Ctrl+click and select once per press (`useCtrlPrimaryPress`), while a right click (`buttons` 2) and a press off a mark keep their menus · macOS sends Ctrl+click as a `contextmenu` whose shape differs by browser (Safari adds a `click` of the same press, without Ctrl when Ctrl is released first; Firefox release reports button 2), so a missed shape opens the browser menu and a double read removes the value a set selection just added · check: `packages/sdk/components/src/chart/__tests__/chartAdditiveGesture.test.tsx`
