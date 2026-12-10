# @ap/components `src/workspace/` — menu façade `PanelWorkspace`

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). The dock and the workspace are one area; the dock engine has its own guide, [dock/AGENTS.md](../dock/AGENTS.md). This guide holds the `PanelWorkspace` rules (**Decided**, 06 §12.8, ADR-0067 decisions 18–22).

- The primary panel's body (the dock `[data-dock-panel]` element) alone carries `data-workspace-primary`. Contract checks find the current result there (`apps/platform-e2e/tests/menu-depths.spec.ts`), so keep this stable hook.
- `PanelWorkspace` is a root export. Before changing edge collapse, peek or floating (#2435), read [components §13](../../../../../docs/contract/components/13-04-panelworkspace-edge-collapse-peek-float.md#panelworkspace-edge-collapse-peek-and-float) for defaults, opt-outs, narrow projection and query ownership. `WorkspaceEdges` owns edge focus/tooltip; the internal `DockLayoutBase` floating capability leaves BoardDock unchanged.
