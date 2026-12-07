# @ap/components `src/dock/` — the dock engine

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the dock rules; `PanelWorkspace` and `workspace/` have their own guide, [workspace/AGENTS.md](../workspace/AGENTS.md). The two are one area and change together.

## Dock
### `dock/` — host-only entry `@ap/components/dock`

- Zero remount: A new `layout` is fitted to the live engine with `fromJSON(…, { reuseExistingPanels: true })`; never call `clear()` or `close()`.
- When the size changes while maximized, the engine returns the hidden group's px sizes at old values (skewing ratios), so `DockEngine` re-applies the stored ratios on restore.
- Tests: jsdom has no engine geometry, so assert structure only; sizes are checked in E2E.

### `workspace/`
- `PanelWorkspace` and its state: [workspace/AGENTS.md](../workspace/AGENTS.md).

## Invariants

- **DCK-06** · `packages/sdk/components/src/dock/DockEngine.tsx` · Turning floating off with nothing floating, and closing panel settings, rebuild no group; focus returns to the same group's current `⋯` trigger · a rebuilt group remounts its panels and drops focus to body · check: `packages/sdk/components/src/dock/__tests__/groupMenuFocus.test.tsx`
- **DCK-07** · `packages/sdk/components/src/dock/DockChartHead.tsx` · A docked chart head that switches a tool between icon and text keeps that tool the same control, focused and named · a swapped control loses keyboard focus and its accessible name · check: `packages/sdk/components/src/dock/__tests__/DockChartHead.test.tsx`
