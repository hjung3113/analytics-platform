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
- The page conditions follow [layout §12.2](../../../docs/contract/layout.md#122-analysis-workspace) (#3742); the host stability of `contextExtension` is CMP-01 below.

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

- **CMP-01** · `packages/sdk/components/src/archetypes/PlatformPage.tsx` · `usePageExtension` keeps one portal host for the page conditions across a late workspace toolbar registration and unregistration: its DOM node, typed input and focus stay, and an editor in use stays inline until closed without auto-pinning · a new host remounts the editor and drops what the user typed · check: `packages/sdk/components/src/archetypes/__tests__/PlatformPage.extensionStability.test.tsx`
- **CMP-02** · `packages/sdk/components/src/archetypes/PlatformPage.tsx` · The result strip reads a query the Kernel refused before sending as not queried, and a real failure as a load failure · a refusal caused by the conditions is not a server error and gets no retry · check: `packages/sdk/components/src/archetypes/__tests__/PlatformPage.query-result.test.tsx`
- **CMP-03** · `packages/sdk/components/src/archetypes/PlatformPage.tsx` · A not-allowed analysis action stays in the header `⋯` menu as an `aria-disabled` row that Tab reaches and that states its reason; a click does nothing and keeps the menu open · removing the row hides from keyboard users that the action exists and why it is blocked · check: `packages/sdk/components/src/archetypes/__tests__/PlatformPage.analysis-actions.test.tsx`
- **CMP-04** · `packages/sdk/components/src/filters/OutcomeScope.tsx` · Widgets the query refused before sending group into one neutral notice that names the cause, without a server-error banner or a retry · retrying a refusal caused by the conditions cannot help and reads as a failure · check: `packages/sdk/components/src/filters/__tests__/OutcomeScope.test.tsx`
- **CMP-05** · `packages/sdk/components/src/filters/OutcomeScope.tsx` · Forbidden widgets keep their panel names in one group and offer no retry · a retry on a missing permission repeats the refusal, and without names the user cannot tell which panel is blocked · check: `packages/sdk/components/src/filters/__tests__/OutcomeScope.test.tsx`
- **CMP-06** · `packages/sdk/components/src/drawer/DetailDrawer.tsx` · A second detail opened in the same pane takes the shared slot without closing the first, which returns when the second closes · closing the first loses the user's way back along the drill · check: `packages/sdk/components/src/drawer/__tests__/DetailDrawer.pane.test.tsx`
- **CMP-07** · `packages/sdk/components/src/drawer/DetailDrawer.tsx` · A reveal keeps a detail that is already in front and takes the slot back from a drawer that borrowed it, without reading the detail again · a hidden detail shown again as new repeats its read and loses its place · check: `packages/sdk/components/src/drawer/__tests__/DetailDrawer.reveal.test.tsx`
- **CMP-08** · `packages/sdk/components/src/state/QueryPanel.tsx` · The first drawn chart panel stays out of the pane head while another chart panel is still loading, and joins once it draws · a pane head that merges and splits while panels load moves focus and breaks keyboard use · check: `packages/sdk/components/src/state/__tests__/QueryPanel.pendingChart.test.tsx`
- **CMP-09** · `packages/sdk/components/src/status-change/StatusChangeControl.tsx` · One reducer owns the panel, request lock and focus intent. Callbacks carry the `Selection` identity. The render that withdraws a target or disables the control discards its draft and errors at once while the lock waits for the response. `targetError` is the sole source of target errors · stale callbacks and responses can otherwise affect a new draft, and treating a menu key as a target error misroutes feedback and focus · check: `packages/sdk/components/src/status-change/__tests__/StatusChangeControl.test.tsx`
- **CMP-10** · `packages/sdk/components/src/status-change/StatusChangeControl.tsx` · `onSubmit` runs once per submit, inside the submit event, and its guard is released only after the call's outcome arrives asynchronously; a synchronous throw is a rejection · a guard released inside the batch lets a second submit of that batch send the command again before the failure is shown · check: `packages/sdk/components/src/status-change/__tests__/StatusChangeControl.test.tsx`
- **CMP-11** · `packages/sdk/components/src/status-change/StatusChangeControl.tsx` · A rejection applied to its selection ends in one visible failure: a non-blank `targetError`, a non-blank field message on an active `aria-invalid` control, or the form error once. Blank messages count as absent, decided once where the response is read · a rejection with empty or blank messages otherwise unlocks the form with no sign that it failed · check: `packages/sdk/components/src/status-change/__tests__/StatusChangeControl.test.tsx`
- **CMP-12** · `packages/sdk/components/src/StateView.tsx` · Grouped empty outcomes keep each response's trace number inside the folded «기술 정보», also when the trace is the only diagnostic · the folded trace is the per-widget support path (06 §19) · check: `packages/sdk/components/src/filters/__tests__/OutcomeScope.test.tsx`
- **CMP-13** · `packages/sdk/components/src/StateView.tsx` · An ungrouped successful empty outcome keeps its trace number inside the folded «기술 정보». The declared empty card in [Components §19](../../../docs/contract/components.md#19-loading--empty--error-taxonomy) omits the trace. A table may add the optional `emptyBody` next-step line. Failure and refusal states keep the inline trace, as does the unknown fallback when it carries a server diagnostic; the one exception is a refused filter-options read in the table filter editor, whose list-named notice folds its trace ([Components §15](../../../docs/contract/components.md)) · an inline trace under «결과가 없습니다» reads as an error (#3764) · check: `packages/sdk/components/src/state/__tests__/OutcomeView.traceId.test.tsx`
- **CMP-14** · `packages/sdk/components/src/state/AccessRequestEntry.tsx` · A `kind="link"` entry renders no dialog, offers the request only as the app's form link, keeps a busy request while the read checks, and after a failed read offers retry and no request · a request control with no form link opens nothing · check: `packages/sdk/components/src/state/__tests__/AccessRequestEntry.test.tsx`
- **CMP-15** · `packages/sdk/components/src/archetypes/PlatformPage.tsx` · Header thresholds forced by a clipped title lead expire on a Scope or language change or when the lead is replaced or removed. Header-band overflow and an unchanged lead retain restore slack · carrying a clipped lead's thresholds into a fitting Scope keeps the stages closed at the same width · check: `packages/sdk/components/src/archetypes/__tests__/PlatformPage.header-yield.test.tsx`
- **CMP-16** · `packages/sdk/components/src/drawer/DetailRegions.tsx` · While `regions.reading` is true the drawer keeps the regions it last drew mounted behind the declared stand-in, `hidden` and `inert`, and closes the popovers and menus they opened; when it turns false the regions declared then take their place, so a refusal, not-found or failure leaves nothing of the earlier answer · a re-read must neither drop what a person is typing nor show an answer the new read may have revoked · check: `packages/sdk/components/src/drawer/__tests__/DetailDrawer.readingHold.test.tsx`
- **CMP-17** · `packages/sdk/components/src/archetypes/PlatformPage.tsx` · The page header's full-title and description tooltips render in a portal; the description tooltip has a bounded width that also wraps a token without spaces, and the full-title tooltip has no width bound so a consumer's truncated title child shows whole · inside the header the sticky query bar row covers them, an unbounded description leaves the viewport, and a bounded title cuts a long ID again · check: `pnpm --filter @ap/components exec vitest run src/archetypes/__tests__/PlatformPage.header-yield.test.tsx src/archetypes/__tests__/PlatformPage.scope.test.tsx -t "outside the page"`
- **CMP-18** · `packages/sdk/components/src/file-attach/useFileAttachments.tsx` · A draft citation to a confirmed archived file stays removable and shows as an inert tombstone without its file name · a saved draft must respect the current file state · check: `pnpm --filter @ap/components exec vitest run src/file-attach/__tests__/FileAttachmentRegion.test.tsx && pnpm --filter @ap/menu-log-models exec vitest run src/pages/__tests__/LifecyclePage.issue-files.host.test.tsx`
- **CMP-19** · `packages/sdk/components/src/action-outcome/useActionOutcome.ts` · `useActionOutcome` reports one write's outcome: a success raises exactly one Kernel toast with `durationMs` (4 s, 8 s with «되돌리기») and at most one action, a failed write raises no toast and reaches `onError`, and an undo runs once per toast · a toast raised next to it over the Kernel's visible-toast cap can evict an earlier one before it is read or acted on, and an error carried by a toast alone leaves with it · check: `pnpm --filter @ap/components exec vitest run src/action-outcome/__tests__/useActionOutcome.test.tsx`
- **CMP-20** · `packages/sdk/components/src/file-preview/usePreviewWindows.ts` · A current, unaborted access refusal on any FilePreview read, including a copy-header read, clears accepted preview data and actions · a prior successful read can no longer justify showing the rows, filename, selection, copy or download · check: `packages/sdk/components/src/file-preview/__tests__/FilePreview.test.tsx`
- **CMP-21** · `packages/sdk/components/src/action-outcome/useWriteAttempts.ts` · Readers share a Provider write lock, show failures for matching row fingerprints, and advance the read epoch on confirmed Undo success; lent panels can only read the epoch · screen-local locks lose writes on remount, and a failed Undo must leave the read epoch alone · check: `packages/sdk/components/src/action-outcome/__tests__/useWriteAttempts.test.tsx`
- **CMP-22** · `packages/sdk/components/src/drawer/DetailDrawer.tsx` · Focus recovery inside the drawer acts only when focus was really lost: no focus move names a destination that can still hold it. It never acts while the browser is moving focus from one control to another (Tab, Shift+Tab, a click), including when the outgoing control drops a child or itself on blur · `activeElement` reads `body` in the middle of a move, and recovering then takes the focus from the browser, so Tab loops and later controls are unreachable by keyboard · check: `pnpm --filter @ap/components exec vitest run src/drawer/__tests__/DetailDrawer.focusMove.test.tsx`
- **CMP-23** · `packages/sdk/components/src/messages.ts` · A message that states a limit takes the number as a parameter (`{groups}`, `{limit}`, `{count}`) that the caller fills from the contracts constant; no limit is typed into the dictionary · a typed limit disagrees with the constant the server enforces after the next change · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.groupLimitMessage.test.tsx`
## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); contract sources [common components](../../../docs/contract/components.md) and [chart contract](../../../docs/contract/chart.md); TopN·Lane chart usage [docs/charts.md](docs/charts.md).
