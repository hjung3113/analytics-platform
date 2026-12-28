# @ap/components `src/dock/` — the dock engine

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the dock rules; `PanelWorkspace` and `workspace/` have their own guide, [workspace/AGENTS.md](../workspace/AGENTS.md). The two are one area and change together.

## Dock
### `dock/` — host-only entry `@ap/components/dock`

- Derive group and separator positions from the tree in the first commit. Use observer sizes for keyboard limits and gesture calculations.
- Keep panel hosts keyed by panel ID, park their portal containers in their own dock surface before React removes or moves their group, and attach them to their slots with scroll restored before body layout effects. Maximize and restore use the same stored tree.
- A drawn tree group's key identifies its slot, including its full ancestor path. For floating siblings, also account for the groups React moves when it reconciles their order. Read offsets before moving content or taking away its layout. What a box in sight shows is its place, the top too. A scroll box holds its offset weakly only while it is parked or in a group a dock hides. The placement pass ends each hold once the box leaves those places and restores its offset if it has layout, before body layout effects. Errors and removal also clear holds.
- If something else hides a box before the dock restores or places it and reveals it afterward, the box may open at the top.
- Scope gestures and focus to the nearest dock. Test layout edits and mounted identities in jsdom, and check the resulting pixels in Chromium.

### `workspace/`
- `PanelWorkspace` and its state: [workspace/AGENTS.md](../workspace/AGENTS.md).

## Invariants

- **DCK-06** · `packages/sdk/components/src/dock/DockEngine.tsx` · Restore focus to the current group’s ⋯ trigger after disabling unused floating or closing Panel Settings. Keep groups mounted on both paths unless workspace width changes. · check: `pnpm --filter @ap/components exec vitest run src/workspace/__tests__/PanelWorkspace.test.tsx -t "returns focus to the (rebuilt group|merged chart)"`
- DCK-06 floating-toggle check: `packages/sdk/components/src/dock/__tests__/groupMenuFocus.test.tsx:29-52`.
