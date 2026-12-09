# @ap/components `src/table/` — PlatformDataTable and column filters

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the table rules only.

## Table

### `table/PlatformDataTable.tsx` — server-paged table
- The selection column appears only with export, copy or `bulkActions`. The `rowAction` column is pinned right. When 128px does not fit but 72px does, `rowAction(row, { compact })` is called with `compact: true` and stays pinned as a 72px icon-only form (ADR-0037, 06 §15).
- `RowAction.tsx` owns the action control (`compact`, icon, accessible name, text; `onClick`, `link` child, `textLink`, `disabled` + `aria-describedby`; it knows no menu name). It renders the same element tree in both forms, so DOM nodes and focus survive compact ↔ regular switches (the tooltip opens only in compact). Menus return one `<RowAction compact={compact} …/>`; never switch element type with `compact ? A : B`.
- Memoize data-column definitions independent of action width so a width-boundary switch does not rebuild cell content.
- Optional `isRowMuted(row)` renders data cells of true rows `text-text-muted` (`text-text-secondary` on hover, selected or active) and sets `data-muted="true"`. `_select`, `_action` and cells with their own colour classes are unchanged. It is a visual effect only, so put the meaning in a visible cell such as a status badge (06 §15).
- Cancellation is decided by the table's own `controller.signal.aborted` alone (a timeout `AbortError` is shown as an error).
- `table/useTableContextState.ts` resets the table-owned page, collapsed groups, row selection and cell focus during render on Context changes. Page, sort and filter gestures go through `useTableView().change`.
- In `table/usePagedRows.ts`, the request object carries Context, page, key and query. The key includes `dataVersion` (the `refreshOn` snapshot or `rows` counter). Kept pages use `['table', cacheKey, dataVersion, request.key, pageSize]`. A passive effect drops older snapshots under the current cache key. See [Components §15](../../../../../docs/contract/components.md).
- Query identity (`useTableContextState`) and export header (`useTableTransfer`) take the applied Context from Kernel `useQueryContext()` (narrowed by the applied Condition preset), never the raw `global` (06 §15, ADR-0083).

### Column filters
- `PlatformDataTable.tsx` only wires column filters; the widgets, declarations and validators are `filters/` ([filters/AGENTS.md](../filters/AGENTS.md)). Contract: Components §15.

### URL warnings and recovery (`table/tableUrlWarning.tsx`)
Reject invalid URL values; never repair them (06 §6).

- All three recovery paths use one `RecoverButton({ onRecover, label? })` (`RecoverButton.tsx`); it calls `focusPageFallback` first because it disappears with the message.

### Quick search, toolbar, size, groups

- Use `compact` for helper tables that share the title and count band, collect table actions under `⋯`, and omit a one-page pager. For caller-owned pagination, pass controls only when navigation is available. See [Components §15](../../../../../docs/contract/components.md#15-platform-data-table-contract).
- Draw only server `groups`; the table never groups or sums. "(이어서)" follows server `PageGroup.continued` only (never guess by count).

### Export and copy
**Table-owned export/copy ([ADR-0008](../../../../../docs/adr/0008-table-owned-export-fixed-toolbar.md), 06 §15).**
- Load XLSX (`write-excel-file/browser`) only through a dynamic `import()` on click, in a separate chunk.
- Accessibility and clipboard rules beyond the tests are in 06 §15 "표 내보내기·복사 구현 계약". When changing, fix the tests, 06 §15 and ADR-0008 first.

## Invariants

- **TBL-01** · `packages/sdk/components/src/table/PlatformDataTable.tsx` · A column resize, group resize, reorder or group pan ends on window blur, handle removal, pointer cancellation, lost pointer capture and a controller swap, keeping the last width and committing no drop · a drag that outlives its handle or pointer writes a width or order the user never chose · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.dragLifetime.test.tsx`
- **TBL-02** · `packages/sdk/components/src/table/usePagedRows.ts` · The kept-page key carries the watch revision of the listed endpoints, not a sum of the `refreshOn` set · equal sums for different sets reuse a page read before a write the table watches · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.refreshOn.test.tsx`
- **TBL-03** · `packages/sdk/components/src/table/usePagedRows.ts` · A failed read is never kept as a page, so returning to it reads again · a kept failure would show as a result on the next visit · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.resultCache.test.tsx`
  - An aborted read is never kept, and a read answered after its cache key changed is not written under the old key; the test file's other cases pin the off-screen half only.
- **TBL-04** · `packages/sdk/components/src/table/PlatformDataTable.tsx` · After a Context change, a kept page is back at scroll top before `onPageReadyChange` reports it ready, without a new read · a kept page shown at the old scroll place hides its first rows · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.resultCache.test.tsx`
  - The Context reset of page, selection and cell focus is `useTableContextState.ts` (the Table section above); no test of this file asserts it.
- **TBL-05** · `packages/sdk/components/src/table/PlatformDataTable.tsx` · One sort gesture is one commit: derived sort state is computed during render, not stored in an effect that commits again · two commits per sort double the reads and the URL writes · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.sortCommits.test.tsx`
- **TBL-06** · `packages/sdk/components/src/table/TableAnalysisSelection.tsx` · An analysis-selection cell adds with Ctrl, ⌘ or Shift through the shared `addsToSelection`, and reads a macOS Ctrl+primary `contextmenu` as that press's click once (`useCtrlPrimaryPress`, reset on the cell's `mousedown`), while a right click keeps the cell menu · a cell that read only ⌘ replaced a Windows user's set, and a double read removes the value just added · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.analysisSelection.test.tsx`
- **TBL-07** · `packages/sdk/components/src/table/batchAttempts.ts` · `retry-after` means this send was not applied. A continuing resend reuses its prepared request. Cancellation or deselection may drop an unapplied request and let a later run prepare anew. Keep an unknown request by action and row until confirmed within the mounted bar. Count only rows the run planned · minting another key can repeat a committed write · check: `packages/sdk/components/src/table/__tests__/BatchActionBar.test.tsx`
- **TBL-08** · `packages/sdk/components/src/table/batchAttempts.ts` · Prepare a new request for a first send or after a definite refusal. An explicit retry retains the approved reason · reusing the refused request can replay its refusal, and editing the draft cannot change the reason for a retry · check: `packages/sdk/components/src/table/__tests__/BatchActionBar.test.tsx`
- **TBL-09** · `packages/sdk/components/src/table/batchRun.ts` · Check live selection and `canSend` before each send except an unknown-result confirmation. The SDK supplies `ctx.attempt` to `send`. Validate the request's permission boundary on every send · refreshing the list can hide an applied row before its replay confirms it · check: `packages/sdk/components/src/table/__tests__/batchRun.test.ts`
- **TBL-10** · `packages/sdk/components/src/table/batchAttempts.ts` · Settle `gone` without a failure or retry · a row lost before transmission has no write to confirm · check: `platform/access/src/pages/__tests__/permission-grants-batch.test.tsx`
- **TBL-11** · `packages/sdk/components/src/table/BatchActionBar.tsx` · Count listed selected rows. Use the same queue eligibility for the waiting list and sends. A vanished unapplied row settles as `gone`. Follow TBL-07 for retention and run result counts · check: `packages/sdk/components/src/table/__tests__/BatchActionBar.test.tsx`
