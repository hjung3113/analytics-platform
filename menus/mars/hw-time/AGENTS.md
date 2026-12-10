# menus/mars/hw-time/ — HW Time (MARS)

Sample menu for the Analysis Workspace archetype: left hierarchy, stepped charts, a raw table and a workspace-owned equipment detail drawer. The menu rules in [`menus/AGENTS.md`](../../AGENTS.md) apply; this guide holds only what is specific to this folder.

- Panel and chart behaviour comes from `@ap/components` (`PanelWorkspace`, `AnalysisChartFrame`); this folder declares panels and recipes, it does not re-implement dock or chart behaviour.
- The left hierarchy is built from the queried equipment's Module types, Motions and Modules (`src/mock/overview.ts`, `src/endpoints.ts`), never from a fixed catalog.
- The workspace (`src/pages/analysis/`) owns one equipment detail drawer; the address carries only the equipment focus.

## Invariants

- Keep the cell as the active row in `RawTablePanel.tsx`; the address and drawer test does not observe the row display.
- **HWT-09** · `menus/mars/hw-time/src/endpoints.ts` · Row and trend IDs follow the platform equipment ID rule; an invalid sub-item suffix is rejected · an ID outside the rule cannot be parsed back into a drill · check: `menus/mars/hw-time/src/__tests__/endpoints.equipment-id.test.ts`
- **HWT-12** · `menus/mars/hw-time/src/index.ts` · The manifest applies Line so the target picker offers it, requires a target on entry and keeps lent equipment labels out of the URL · a classification the manifest does not apply is dropped from the picker and from saved views · check: `menus/mars/hw-time/src/manifest.test.ts`
- **HWT-06** · `menus/mars/hw-time/src/pages/analysis/AnalysisWorkspace.tsx` · Raw-table sort or paging redraws no chart unaffected by its drill. Verify zoom and selection survive both gestures in the rendered workspace. · check: `menus/mars/hw-time/src/pages/analysis/__tests__/ChartIsolation.test.tsx`
- **HWT-08** · `menus/mars/hw-time/src/endpoints.ts` · Offer details only for observed equipment–Module cells. Distinguish measured zero, unmeasured Motion and absent pairs in `menus/mars/hw-time/src/pages/analysis/__tests__/BarApplicability.test.tsx:53`. · check: `menus/mars/hw-time/src/pages/analysis/__tests__/HeatmapDetails.test.tsx`
