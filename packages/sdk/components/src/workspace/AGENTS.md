# @ap/components `src/workspace/` — menu façade `PanelWorkspace`

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). The dock and the workspace are one area; the dock engine has its own guide, [dock/AGENTS.md](../dock/AGENTS.md). This guide holds the `PanelWorkspace` rules (**Decided**, 06 §12.8, ADR-0067 decisions 18–22).

- The primary panel's body (the dock `[data-dock-panel]` element) alone carries `data-workspace-primary`. Contract checks find the current result there (`apps/platform-e2e/tests/menu-depths.spec.ts`), so keep this stable hook.
- `PanelWorkspace` is a root export. Before changing edge collapse, peek or floating (#2435), read [components §13](../../../../../docs/contract/components/13-04-panelworkspace-edge-collapse-peek-float.md#panelworkspace-edge-collapse-peek-and-float) for defaults, opt-outs, narrow projection and query ownership. `WorkspaceEdges` owns edge focus/tooltip; the internal `DockLayoutBase` floating capability leaves BoardDock unchanged.

## Invariants

- **DCK-01** · `packages/sdk/components/src/workspace/PanelWorkspace.tsx` · A preset switch, 기본 배치, tab activation, maximize and a move keep every panel mounted and call no query · a remounted panel loses its state and reads again · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.test.tsx`
- **DCK-02** · `packages/sdk/components/src/workspace/PanelWorkspace.tsx` · Saved stack rows are clamped once on arrival for every layout scope, not only the first · a later scope opens with rows that do not fit its height · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.test.tsx`
- **DCK-03** · `packages/sdk/components/src/workspace/PanelWorkspace.tsx` · Removing a panel for good clears the dock's remembered place, including a stored floating slot, while step-time absences and untouched storage stay · a removed panel's place brings it back or reserves room for nothing · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.permanentRemove.test.tsx`
- **DCK-04** · `packages/sdk/components/src/workspace/panelContext.ts` · `useWorkspacePanelRemove` always returns a remove function and a blocked reason together; the primary panel and kept panels are blocked with the reason · a caller that gets no reason cannot explain a refused delete · check: `packages/sdk/components/src/workspace/__tests__/PanelWorkspace.permanentRemove.test.tsx`
- **DCK-05** · `packages/sdk/components/src/workspace/state` · Showing a collapsed panel returns it beside its preset neighbour with its preset share of the whole row, never wrapping unrelated rows · restoring elsewhere undoes the arrangement the user chose · check: `packages/sdk/components/src/workspace/__tests__/workspaceState.test.ts`
