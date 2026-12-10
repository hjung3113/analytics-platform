# @ap/components `src/dock/` — the dock engine

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the dock rules; `PanelWorkspace` and `workspace/` have their own guide, [workspace/AGENTS.md](../workspace/AGENTS.md). The two are one area and change together.

## Dock
### `dock/` — host-only entry `@ap/components/dock`

- Zero remount: A new `layout` is fitted to the live engine with `fromJSON(…, { reuseExistingPanels: true })`; never call `clear()` or `close()`.
- When the size changes while maximized, the engine returns the hidden group's px sizes at old values (skewing ratios), so `DockEngine` re-applies the stored ratios on restore.
- Tests: jsdom has no engine geometry, so assert structure only; sizes are checked in E2E.

### `workspace/`
- `PanelWorkspace` and its state: [workspace/AGENTS.md](../workspace/AGENTS.md).
