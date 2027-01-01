# Chart review checks

Checks that stay for a real browser beyond the existing automated tests:

- **Escape during a drag:** `brushDragEscape.test.tsx`, `LaneTimeline.brush.test.tsx` and `OrderedIntervalTrack.test.tsx` cover synthetic Escape cleanup; verify input really delivered by the browser on Escape mid-Brush or mid-pan ends the drag cleanly and leaves the host responsive.
- **Error screen in the narrowest cell:** `chartUnavailable.test.tsx` and `contract-side-pane-surfaces.spec.ts` check fallback markup and shared guidance width; inspect text in the narrowest dashboard or dock cell to confirm it wraps without clipping or overlapping controls.
- **Fonts that load late:** `buildChartOption.rowLabelFonts.render.test.ts` and `chartLateFont.test.tsx` cover mocked font arrival and redraw; verify real font metrics after a late web font arrives so axis labels, gutters, ticks and mark labels remeasure without clipping or overlap.
