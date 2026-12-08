# Stage 4 — Screen structure (`## 4.`, IDs `S`)

Goal: where the panels sit, at each drill depth, and how the person moves between depths.

## Start point — state it, then ask

Start from «한 화면, 연결된 패널» (ADR-0078): all panels on one screen, linked by selection, no tabs on the analysis path. Ask only whether the menu has a reason to leave it.

Also prefill, not ask: where the menu sits in navigation comes from `docs/contract/kernel.md` §9 alone; a record the person investigates opens as list + detail (DetailDrawer), not as a chain of modals; every summary keeps a path to its underlying rows.

## Decisions, in this order

1. **Archetype** (S): one of the five Page Archetypes (`docs/contract/layout.md` §12); analysis menus are usually Analysis Workspace. Recommend from the Qs.
2. **Layout identity across depth** (S), before any per-depth sketch: one layout whose panels change content as the person drills, or a layout per depth. State the cost: per-depth layouts remount panels and lose selection and scroll. Recommend one layout unless a depth needs panels the others do not.
3. **Per depth** (one `### <depth>` each): panels and their place (12-column grid), what persists across the drill (filters, selection, compare) and what changes. Build one `layout` page with a sheet per depth and 2–3 variants; the person picks.
4. **Overlays** (S): one table: Drawer, settings, Inspector — which URL key opens each. The Drawer follows `focus` only.
5. **Way back** (S): breadcrumb path, browser back, URL depth. Titles follow the shown result (`resultParams`), not the drill state being edited.
6. **Cross-menu links** (S): which other menus this one links to and the destination ID passed (kept apart from the analysis Context, `docs/contract/cross-menu-links.md`). «해당 없음» is common.

## Check

- Every panel from stage 3 has a place at each depth where its Q is asked.
- `pnpm -s menu:status <spec>` names stage 5 next (or P if a shortage is still open).
- Tell the person: stage 5 generates the menu skeleton from these decisions.
