# @ap/components `src/dock/` and `src/workspace/` — dock and PanelWorkspace

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). The dock and `workspace/` are one area; this guide holds their rules.

## Dock and workspace
### `dock/` — host-only entry `@ap/components/dock`

- Zero remount: A new `layout` is fitted to the live engine with `fromJSON(…, { reuseExistingPanels: true })`; never call `clear()` or `close()`.
- When the size changes while maximized, the engine returns the hidden group's px sizes at old values (skewing ratios), so `DockEngine` re-applies the stored ratios on restore.
- Tests: jsdom has no engine geometry, so assert structure only; sizes are checked in E2E.

### `workspace/` — menu façade `PanelWorkspace` (root export, **Decided**, 06 §12.8, ADR-0067 decisions 18–22)
- Before changing edge collapse, peek or floating (#2435), read [components §13](../../../../../docs/contract/components.md#panelworkspace-edge-collapse-peek-and-float) for defaults, opt-outs, narrow projection and query ownership. `WorkspaceEdges` owns edge focus/tooltip; the internal `DockLayoutBase` floating capability leaves BoardDock unchanged.

## Invariants

- **DCK-01** · `packages/sdk/components/src/workspace/PanelWorkspace.tsx` · A preset switch, 기본 배치, tab activation, maximize and a move keep every panel mounted and call no query · a remounted panel loses its state and reads again · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.test.tsx`
- **DCK-02** · `packages/sdk/components/src/workspace/PanelWorkspace.tsx` · Saved stack rows are clamped once on arrival for every layout scope, not only the first · a later scope opens with rows that do not fit its height · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.test.tsx`
- **DCK-03** · `packages/sdk/components/src/workspace/PanelWorkspace.tsx` · Removing a panel for good clears the dock's remembered place, including a stored floating slot, while step-time absences and untouched storage stay · a removed panel's place brings it back or reserves room for nothing · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.permanentRemove.test.tsx`
- **DCK-04** · `packages/sdk/components/src/workspace/panelContext.ts` · `useWorkspacePanelRemove` always returns a remove function and a blocked reason together; the primary panel and kept panels are blocked with the reason · a caller that gets no reason cannot explain a refused delete · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.permanentRemove.test.tsx`
- **DCK-05** · `packages/sdk/components/src/workspace/state` · Showing a collapsed panel returns it beside its preset neighbour with its preset share of the whole row, never wrapping unrelated rows · restoring elsewhere undoes the arrangement the user chose · check: `packages/sdk/components/src/workspace/__tests__/workspaceState.test.ts`
- **DCK-06** · `packages/sdk/components/src/dock/DockEngine.tsx` · Turning floating off with nothing floating, and closing panel settings, rebuild no group; focus returns to the same group's current `⋯` trigger · a rebuilt group remounts its panels and drops focus to body · check: `packages/sdk/components/src/dock/__tests__/groupMenuFocus.test.tsx`
- **DCK-07** · `packages/sdk/components/src/dock/DockChartHead.tsx` · A docked chart head that switches a tool between icon and text keeps that tool the same control, focused and named · a swapped control loses keyboard focus and its accessible name · check: `packages/sdk/components/src/dock/__tests__/DockChartHead.test.tsx`
