# Home Feature Agent Guide

## Ownership

Home owns the landing action queue surface for the current actor, workspace, and Managed System scope. Home is not a chart-only dashboard and must not duplicate source-system workflow logic.

## Route Boundary

- May deep-link into VOC, Tasks, Surveys, Integration, or Admin routes with action intent.
- Preserve permission-aware summaries for direct route access.

## Rules

- Prioritize backend-provided next actions over decorative metrics.
- Show only queues and summaries allowed for the actor.
- Include source object type, source object id, target route, selected object, and action intent in next-action links.

## Key files

Paths are relative to `packages/feature/screens/src/`.

  - Props: `managedSystemId` only — no title/tabs/head buttons/recovery queue (recovery queue targets belong to 연동, #763). Needs a `HostSeamProvider`; links via `HostLink`, toasts via the seam.
- `features/home/todo/HomeTodoPanel.tsx` — the platform home `내 할 일`: permission-gated review counts (`검토할 권한 요청` = pending batches; `분류할 VOC` = unassigned triage) above surveys to answer, my VOCs with an unread public update, and my permission requests. Queue counts link to their exact destinations and hide at zero or without access; bridge-only (`src/global-screens`), no feature route (platform ADR-0070 decision 8).
  - The platform bridge loads `InboxPanel` lazily through its own entry `global-screens/inbox-panel` (#820), not `global-screens/core`; the platform `check:lazy-chunks` marker (the value of `HOME_INBOX_COPY.filterLabel`) fails if the panel leaks back into the main chunk.
  - Anything `core` reaches lands in the main chunk, so copy for a lazily loaded bridge screen goes in its own module (`lib/copy/permission-requests.ts`, `lib/copy/home-todo.ts`; #657 hit this twice).

## Verification

- When touched: Role Level-specific Home content, Managed System filtering, permission-limited summaries, deep links.

## Invariants

- **HOME-01** · `packages/feature/screens/src/features/home/permission-requests/PermissionRequestsScreen.tsx` · Treat opener-provided request values as clean until the user edits them · a linked prefill must not ask the user to discard an untouched form · check: `pnpm --filter @ap/platform-web exec vitest run src/__tests__/assembly/form-surface.test.tsx`
- **HOME-02** · `packages/feature/screens/src/features/home/inboxReadState.ts` · One bulk «모두 읽음» per session generation; while it runs, single reads and a second bulk read are blocked; it waits through 429s and stops when the session generation is replaced · overlapping reads lose or double-count unread state · check: `packages/feature/screens/src/features/home/__tests__/InboxPanel.test.tsx`

## Permission close-out contract

- FO ADR-0066 accepts owner-scoped Permission Request detail from Home open-request rows (`OwnerPermissionRequestDialog`): same-ID pending edit, needs_more_info supplementation with the latest Admin question, and requester-only `요청 철회`.
- Render server allowed actions/scope candidates and send `expected_revision`. Preserve unsaved input and focus on stale/error responses; form closing is not withdrawal.
- Closing or Escape never sends withdrawal. Reopening waits for a fresh selected read; stale reconciliation preserves the draft and requires explicit confirmation against latest values.
- Withdrawal removes only the affected open row; refresh relevant mine/check/scope queries. Requester detail must not expose Admin risk/deny internals or email.

## Close-out contract (FO ADR-0067)

- Recovery item UI is consumed through Integration's explicit public `features/integration/public.ts` seam; Home includes only personally actionable items, scope-wide totals remain operational.
- Personal pending Task Requests use actual assigned-reviewer `me` filtering, not all pending rows. Do not infer team membership. Show last successful server computation time/stale state.
- Recovery registers `PageShell.detailPanel` only on Dashboard; Inbox/unmount unregisters the slot and retains URL selection. Late PATCH completion only refreshes caches.
