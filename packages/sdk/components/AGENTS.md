# @ap/components

[Archetype design](src/archetypes/DESIGN.md) · [Chart design](src/chart/DESIGN.md) · [Table design](src/table/DESIGN.md) · [Filter design](src/filters/DESIGN.md) · [Rules](rules.md)

Platform Component layer (06 §13), chart contract (§16) and page archetype skeletons (§12). Menus assemble these parts.

## Rules

- For outcome or Retry markup, follow [APP-05](../../../apps/platform-web/AGENTS.md#invariants).

- Components own the 06 §19 states, §18 Data Trust and the accessibility duties (keyboard, focus return, labels). Pages must not reimplement them.
- Never change the global Context silently from a chart click. Offer only explicit callbacks (`onPointClick`, "분석 구간 적용").

## Layout

### Matrix

- Reuse table size and page-bound registration. `TreeMatrix` has no built-in filter or toolbar (#2523): consumers build the filter line outside the matrix with `FilterLine` ([Components §13](../../../docs/contract/components/13-11-treematrix.md#treematrix--서버-윈도-트리-행렬-decided-adr-0169) «필터»). Keep `table/*` unchanged when extending the matrix. `MatrixLevelOrder` uses the table column-list primitives; the consumer stores its page key and the server regroups.
- `MatrixEmphasisBar`, the row editor and `sameValueRule` share transient typed rules. Only matching column ids survive window changes; change `generation` on session/Scope/query-order changes to clear these and pending focus. Never persist emphasis. Tests live in `matrix/__tests__/`.

## Page archetypes

### `archetypes/PlatformPage.tsx` — page top level

- The body is identified by `data-platform-page-content` (excludes header, global Context, page extension; the Scope gate renders inside it). Contract checks use this stable hook, not style classes.
- The page conditions follow [layout §12.2](../../../docs/contract/layout/12-02-analysis-workspace.md#122-analysis-workspace) (#3742).

- In pane mode, do not mount the protected body while denied or validating.

### Other archetypes
- In `PageFilterBar`, Inputs and Selects use the 40px default height; never override it. The bar has no apply means of its own (ADR-0112).
- Keep the Outcome group registration hook before state branching and release the previous group.

## Detail drawer
- Use `DetailDrawer` only under AppShell or the same `DetailPanelSlotProvider`.

### Detail expansion (ADR-0126)
`DetailDrawer` consumes the existing UI slot context and shared toggle/Escape handler; do not add a second expansion owner or per-menu option. Contracts: components §13 and kernel §6.4.

## Hierarchy navigation (`hierarchy/`)
- Never cache hierarchy navigation state globally; never serialize expansion/search into URLs.

## Inspector, floating, saved views

- Section content owns no query; put the query above the Inspector.

## Sub-guides

- Table and column filters: [src/table/AGENTS.md](src/table/AGENTS.md) (`table/`); the filter widgets: [src/filters/AGENTS.md](src/filters/AGENTS.md) (`filters/`).
- Chart contract: [src/chart/AGENTS.md](src/chart/AGENTS.md).
- Dock: [src/dock/AGENTS.md](src/dock/AGENTS.md) (`dock/`); PanelWorkspace and the workspace: [src/workspace/AGENTS.md](src/workspace/AGENTS.md) (`workspace/`). The two are one area.

## Invariants

- **CPCMP-05** · `packages/sdk/components/src/archetypes` · Page-head name or copy change: search role/name E2E locators and scope ambiguous matches to their region · check: `rg -n <word> apps/platform-e2e/tests`
- **CPCMP-06** · `packages/sdk/components/src/archetypes/WorkspaceQueryBar.tsx` · For query-bar/drawer focus, Escape or popover ownership changes, check Shell, deep-link restore and configuration in the browser · check: `pnpm --filter @ap/platform-e2e exec playwright test contract-context-links.spec.ts configuration.spec.ts`
- **CPCMP-07** · `packages/sdk/components/src/state/QueryPanel.tsx` · When adding a read, force mock global failure for both reads. Keep the list state title and Retry in «공통 상태 화면» · check: `pnpm --filter @ap/platform-e2e exec playwright test contract-components.spec.ts -g 공통`
- **CPCMP-08** · `packages/sdk/components/src/chart/buildChartOption.ts` · For chart update or animation changes, check HW Time point activation as bars move on refresh · check: `pnpm --filter @ap/platform-e2e exec playwright test hw-time.spec.ts -g "point activation drills"`
- **CPCMP-09** · `packages/sdk/components/src/chart/__tests__/buildChartOption.rowGroups.test.ts` · For mock equipment ID changes, search packages and menus for old IDs in row-group and consumer fixtures · check: `rg -n <old-id> packages menus`
- **CPCMP-17** · `packages/sdk/components/src/state/QueryPanel.tsx` · Pending `DockChartHead` registration changes affect board header merging and first-result focus. Check pending chart registration · check: `packages/sdk/components/src/state/__tests__/QueryPanel.pendingChart.test.tsx`

- **CMP-18** · `packages/sdk/components/src/file-attach/useFileAttachments.tsx` · A saved draft respects current file state. For a confirmed archived file, show a removable, inert citation tombstone without a filename · check: `pnpm --filter @ap/components exec vitest run src/file-attach/__tests__/FileAttachmentRegion.test.tsx && pnpm --filter @ap/menu-log-models exec vitest run src/pages/__tests__/LifecyclePage.issue-files.host.test.tsx`
- **CMP-23** · `packages/sdk/components/src/messages.ts`, `packages/sdk/components/src/table/messages.ts`, `packages/sdk/components/src/file-attach/messages.ts` · Write limit messages with placeholders like `{groups}`, `{limit}` or `{count}`. Pass the formatted contract constant at the call site to keep the shown limit aligned with enforcement. · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.groupLimitMessage.test.tsx`
- **CMP-10** · `packages/sdk/components/src/status-change/StatusChangeControl.tsx` · Hold the submit guard across the caller’s pending submission until settlement to prevent duplicate writes. · check: `packages/sdk/components/src/status-change/__tests__/StatusChangeControl.test.tsx`
- **CMP-13** · `packages/sdk/components/src/StateView.tsx` · Keep table `emptyBody` and fold refused filter-option traces. See [Components §19](../../../docs/contract/components/19-01-rules.md#19-loading--empty--error-taxonomy) for outcome traces. · check: `pnpm --filter @ap/components exec vitest run src/table/__tests__/PlatformDataTable.outcome-scope.test.tsx src/table/__tests__/PlatformDataTable.filterEditor.test.tsx`
- **CMP-17** · `packages/sdk/components/src/archetypes/PlatformPage.tsx` · Verify both header tooltip portals clear the sticky query bar. Keep description text, including unbroken tokens, wrapped within the viewport and show the full title uncut. · check: `pnpm --filter @ap/components exec vitest run src/archetypes/__tests__/PlatformPage.header-yield.test.tsx src/archetypes/__tests__/PlatformPage.scope.test.tsx -t "outside the page"`
- **CMP-22** · `packages/sdk/components/src/drawer/DetailDrawer.tsx` · Recover only lost focus. Preserve native Tab, Shift+Tab and click destinations even when blur removes the outgoing control or a child. · check: `apps/platform-e2e/tests/detail-drawer-tab-loop.spec.ts`

For protected Issue detail re-reads, see [LOG-09](../../../menus/log-dev/AGENTS.md#invariants).

## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); contract sources [common components](../../../docs/contract/components.md) and [chart contract](../../../docs/contract/chart.md); TopN·Lane chart usage [docs/charts.md](docs/charts.md); reorderable lists [docs/list-reorder.md](docs/list-reorder.md).
