# @ap/components `src/workspace/` — menu façade `PanelWorkspace`

`PanelWorkspace` rules: **Decided**, 06 §12.8, ADR-0067 decisions 18–22.

- When a preview starts a read, test an open reader of the same key against a different preview answer, a refusal and kept-page invalidation. Hovering must leave the open panel’s result and notices intact.
- The primary panel's body (the dock `[data-dock-panel]` element) alone carries `data-workspace-primary`. Contract checks find the current result there (`apps/platform-e2e/tests/menu-depths.spec.ts`), so keep this stable hook.
- Before changing edge collapse, peek or floating (#2435), read [components §13](../../../../../docs/contract/components/13-04-panelworkspace-edge-collapse-peek-float.md#panelworkspace-edge-collapse-peek-and-float) for defaults, opt-outs, narrow projection and query ownership. `WorkspaceEdges` owns edge focus/tooltip.
- `state.layout` is what is on screen; `state.wholeLayout` also holds the panels of other steps and the hidden, floated or collapsed ones, and is absent while it says nothing more than the screen, so read it with `wholeOf(state)`. Both are a `Layout`, so the types do not catch a mix-up. An edit of the whole keeps the panels the screen lacks, and a size or front tab the screen chose by itself is not carried into it. The header of `state/wholeLayout.ts` summarizes the rules.
- The types keep a drawn height (`DrawnPx`) out of a stored place (`StoredPx`), but arithmetic drops the mark: read [layout §12.8](../../../../../docs/contract/layout/12-08-height-mode-switch.md#높이-방식--모드-전환과-저장) before you store a height computed from what is on screen or from the 900px fallback for an unmeasured area (a plain number), or record a preference as answered (`preferredSeen`, `state/rows.ts`) because of one.
