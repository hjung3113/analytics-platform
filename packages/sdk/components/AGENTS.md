# @ap/components

Platform Component layer (06 §13), chart contract (§16) and page archetype skeletons (§12). Menus assemble these parts.

## Rules

- Components own the 06 §19 states, §18 Data Trust and the accessibility duties (keyboard, focus return, labels). Pages must not reimplement them.
- Never change the global Context silently from a chart click. Offer only explicit callbacks (`onPointClick`, "분석 구간 적용").

## Layout

### Matrix

- Reuse table size and page-bound registration. `TreeMatrix` has no built-in filter or toolbar (#2523): consumers build the filter line outside the matrix with `FilterLine` ([Components §13](../../../docs/contract/components.md#treematrix--서버-윈도-트리-행렬-decided-adr-0169-1768) «필터»). Keep `table/*` unchanged when extending the matrix. `MatrixLevelOrder` uses the table column-list primitives; the consumer stores its page key and the server regroups.
- `MatrixEmphasisBar`, the row editor and `sameValueRule` share transient typed rules. Only matching column ids survive window changes; change `generation` on session/Scope/query-order changes to clear these and pending focus. Never persist emphasis. Tests live in `matrix/__tests__/`.

## Page archetypes

### `archetypes/PlatformPage.tsx` — page top level

- The body is identified by `data-platform-page-content` (excludes header, global Context, page extension; the Scope gate renders inside it). Contract checks use this stable hook, not style classes.
- The page conditions follow [layout §12.2](../../../docs/contract/layout.md#122-analysis-workspace) (#3742).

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

- **CPCMP-05** · `packages/sdk/components/src/archetypes` · Changing a page-head accessible name or visible word also affects role/name E2E locators — search the word and scope ambiguous locators to their region · check: `rg -n <word> apps/platform-e2e/tests`
- **CPCMP-06** · `packages/sdk/components/src/archetypes/WorkspaceQueryBar.tsx` · Changing query-bar or drawer focus, Escape or popover ownership also affects the shell and deep-link restore — exercise those layers with configuration in the browser · check: `pnpm --filter @ap/platform-e2e exec playwright test contract-context-links.spec.ts configuration.spec.ts`
- **CPCMP-07** · `packages/sdk/components/src/state/QueryPanel.tsx` · Changing a page to add another read also affects shared notices when mock global failure hits both reads — check that the list keeps its state title and retry in «공통 상태 화면» · check: `pnpm --filter @ap/platform-e2e exec playwright test contract-components.spec.ts -g 공통`
- **CPCMP-08** · `packages/sdk/components/src/chart/buildChartOption.ts` · Changing chart update or animation semantics also affects click targets when bars move on refresh — check the hw-time point-activation drills · check: `pnpm --filter @ap/platform-e2e exec playwright test hw-time.spec.ts -g "point activation drills"`
- **CPCMP-09** · `packages/sdk/components/src/chart/__tests__/buildChartOption.rowGroups.test.ts` · Changing mock equipment identifiers also affects hard-coded row-group and consumer fixtures — search the old ID across packages and menus · check: `rg -n <old-id> packages menus`
- **CPCMP-17** · `packages/sdk/components/src/state/QueryPanel.tsx` · Changing whether a pending panel registers in `DockChartHead` also affects analysis-board header merging and focus on the first result — check pending chart registration · check: `packages/sdk/components/src/state/__tests__/QueryPanel.pendingChart.test.tsx`

- **CMP-18** · `packages/sdk/components/src/file-attach/useFileAttachments.tsx` · A draft citation to a confirmed archived file stays removable and shows as an inert tombstone without its file name · a saved draft must respect the current file state · check: `pnpm --filter @ap/components exec vitest run src/file-attach/__tests__/FileAttachmentRegion.test.tsx && pnpm --filter @ap/menu-log-models exec vitest run src/pages/__tests__/LifecyclePage.issue-files.host.test.tsx`
- **CMP-23** · `packages/sdk/components/src/messages.ts` · A message that states a limit takes the number as a parameter (`{groups}`, `{limit}`, `{count}`) that the caller fills from the contracts constant; no limit is typed into the dictionary · a typed limit disagrees with the constant the server enforces after the next change · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.groupLimitMessage.test.tsx`
## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); contract sources [common components](../../../docs/contract/components.md) and [chart contract](../../../docs/contract/chart.md); TopN·Lane chart usage [docs/charts.md](docs/charts.md).
