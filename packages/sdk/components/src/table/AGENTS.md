# @ap/components `src/table/` — PlatformDataTable and column filters

[Table design](DESIGN.md)

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the table rules only.

## Table

### `table/PlatformDataTable.tsx` — server-paged table
- The selection column appears only with export, copy, `bulkActions` or `rowSelection`. The `rowAction` column is pinned right. When 128px does not fit but 72px does, `rowAction(row, { compact })` is called with `compact: true` and stays pinned as a 72px icon-only form (ADR-0037, 06 §15).
- `drawer/RowAction.tsx` owns the action control (`compact`, icon, accessible name, text; `onClick`, `link` child, `textLink`, `disabled` + `aria-describedby`; it knows no menu name). It renders the same element tree in both forms, so DOM nodes and focus survive compact ↔ regular switches (the tooltip opens only in compact). Menus return one `<RowAction compact={compact} …/>`; never switch element type with `compact ? A : B`.
- Memoize data-column definitions independent of action width so a width-boundary switch does not rebuild cell content.
- Optional `isRowMuted(row)` renders data cells of true rows `text-text-muted` (`text-text-secondary` on hover, selected or active) and sets `data-muted="true"`. `_select`, `_action` and cells with their own colour classes are unchanged. It is a visual effect only, so put the meaning in a visible cell such as a status badge (06 §15).
- Cancellation is decided by the table's own `controller.signal.aborted` alone (a timeout `AbortError` is shown as an error).
- `table/useTableContextState.ts` resets the table-owned page, collapsed groups, row selection and cell focus during render on Context changes. Page, sort and filter gestures go through `useTableView().change`.
- Ordinary tables keep their existing `(Context, user.id, filterKey, revision)` reset boundary; only an owned selection (`rowSelection`) and its bar are scoped to the Kernel session generation (`useScreenSessionGeneration`).
- `BatchActionBar` approval (`confirm`) belongs to each row (`Approval = { actionKey, reasonRule, rowKey }` on `AttemptRow`): `confirmKey` and `reason` rule are read once per question and `rowConfirmKey` once per listed row when `confirm` opens (throwing keys are unreadable and never match), and an approved run sends the exact reason shown to `confirm`. Everything is compared in one place (`approvalHolds`) after the answer, before a retry without a question, and before first sends and `after-unapplied` resends. Partial re-approval and multi-reason retries (one question per reason, starting from the first row that does not hold) keep every other row's approval, and a retried row writes its new approval onto its `previous` failure. Before `confirm` opens on a new run or failed-row retry, rows with an unknown result under any offered action leave the run (if no listed row remains, no question opens and no lock is taken); unknown-result confirmations (`after-unknown`) keep their original request without asking.
- Exercise preview clamp and teardown with controlled URL and readiness callbacks. Both must stay silent so a preview cannot change the live table’s address or readiness.
- In `table/usePagedRows.ts`, the request object carries Context, page, key and query. The key includes `dataVersion` (the `refreshOn` snapshot or `rows` counter). Kept pages use `['table', cacheKey, dataVersion, request.key, pageSize]`. A passive effect drops older snapshots under the current cache key. See [Components §15](../../../../../docs/contract/components.md).
- Query identity (`useTableContextState`) and export header (`useTableTransfer`) take the applied Context from Kernel `useQueryContext()` (narrowed by the applied Condition preset), never the raw `global` (06 §15, ADR-0083).

### Column filters
- `PlatformDataTable.tsx` only wires column filters; the widgets, declarations and validators are `filters/` ([filters/AGENTS.md](../filters/AGENTS.md)). Contract: Components §15.

### URL warnings and recovery (`table/tableUrlWarning.tsx`)
Reject invalid URL values; never repair them (06 §6).

- All three recovery paths use one `RecoverButton({ onRecover, label? })` (`state/RecoverButton.tsx`); it calls `focusPageFallback` first because it disappears with the message.

### Quick search, toolbar, size, groups

- Use `compact` for helper tables that share the title and count band, collect table actions under `⋯`, and omit a one-page pager. For caller-owned pagination, pass controls only when navigation is available. See [Components §15](../../../../../docs/contract/components/15-01-static-table-selection.md#15-platform-data-table-contract).
- Draw only server `groups`; the table never groups or sums. "(이어서)" follows server `PageGroup.continued` only (never guess by count).

### Export and copy
**Table-owned export/copy ([ADR-0008](../../../../../docs/adr/0008-table-owned-export-fixed-toolbar.md), 06 §15).**
- Load XLSX (`write-excel-file/browser`) only through a dynamic `import()` on click, in a separate chunk.
- Accessibility and clipboard rules beyond the tests are in 06 §15 "표 내보내기·복사 구현 계약". When changing, fix the tests, 06 §15 and ADR-0008 first.

For catalog import header recognition, see [LOG-13](../../../../../menus/log-dev/AGENTS.md#invariants).

## Invariants

- **TBL-06** · `packages/sdk/components/src/table/TableAnalysisSelection.tsx` · An analysis-selection cell adds with Ctrl, ⌘ or Shift through the shared `addsToSelection`, and reads a macOS Ctrl+primary `contextmenu` as that press's click once (`useCtrlPrimaryPress`, reset on the cell's `mousedown`), while a right click keeps the cell menu · a cell that read only ⌘ replaced a Windows user's set, and a double read removes the value just added · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.analysisSelection.test.tsx`
- **TBL-07** · `packages/sdk/components/src/table/batchAttempts.ts` · `retry-after` means this send was not applied. A continuing resend reuses its prepared request. Cancellation or deselection may drop an unapplied request and let a later run prepare anew. Keep an unknown request by action and row until confirmed within the mounted bar. Count only rows the run planned · minting another key can repeat a committed write · check: `packages/sdk/components/src/table/__tests__/BatchActionBar.test.tsx`
- **TBL-09** · `packages/sdk/components/src/table/batchRun.ts` · Check live selection and `canSend` before each send except an unknown-result confirmation. The SDK supplies `ctx.attempt` to `send`. Validate the request's permission boundary on every send · refreshing the list can hide an applied row before its replay confirms it · check: `packages/sdk/components/src/table/__tests__/batchRun.node.test.ts`
- **TBL-10** · `packages/sdk/components/src/table/batchAttempts.ts` · Settle `gone` without a failure or retry · a row lost before transmission has no write to confirm · check: `platform/access/src/pages/__tests__/permission-grants-batch.test.tsx`
- **TBL-01** · `packages/sdk/components/src/table/PlatformDataTable.tsx` · End column/group resize, reorder and group pan on native blur, handle removal, pointer cancellation, lost capture or controller swap. Keep the last width and discard the drop. · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.dragLifetime.test.tsx`
- **TBL-04** · `packages/sdk/components/src/table/PlatformDataTable.tsx` · On Context change, restore the kept page to scroll top without rereading, before `onPageReadyChange` reports ready. · check: `packages/sdk/components/src/table/__tests__/PlatformDataTable.resultCache.test.tsx`
- **TBL-08** · `packages/sdk/components/src/table/batchAttempts.ts` · Prepare a fresh request on first send or after definite refusal. Explicit retry keeps the approved reason. · check: `packages/sdk/components/src/table/__tests__/BatchActionBar.test.tsx`
- TBL-02 follows [KRN-12](../../../kernel/AGENTS.md#invariants) for kept-page invalidation.
