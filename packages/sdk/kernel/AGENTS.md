# @ap/kernel

Platform Kernel runtime (contract/kernel.md §4). It knows neither the menu list nor the server implementation; the app injects both.

## Rules

- Keep the exact `@tanstack/react-query` pin `5.62.7` in step with `@ap/feature-bridge` (ADR-0086).
- Reach the server and session only through `adapter`. A session is a synchronous snapshot plus `subscribe`; on a change notice raise the revision to hide earlier results. `adapter.test.tsx` pins this invalidation contract: change the test first.
- When changing Registry validation, add a failing case to `registry.test.ts`. Tests use fixture Registries only and never import real menus (a test needing real menus is an app integration test).
- When adding a port method, fix the test adapter defaults here in the same PR.
- Add a slot to `PlatformSlots` only when [Shell Slots §8](../../../docs/contract/layout/08-00-shell-slots.md#8-shell-slots) grounds it.

## Registry (`registry.ts`, `module.ts`, `module-host.ts`)

- Before changing declarations, module host or navigation, read [the Kernel contract](../../../docs/contract/kernel.md) and [panel lending](../../../docs/adr/0171-registered-panel-lending.md). Check Registry, app declarations and the shell consumers together.
- Keep the module host independent of UI and bound to its owning screen. Module and menu requests share the same query and write launchers; releasing a host cancels its reads but cannot cancel a dispatched write. Sidebar and Home use `useRecentLinks` so recents restore with current Context. Reuse `menuPermissions(menu).every(can)` for menu gates.

## Platform provider (`platform/`)

- A secondary read-only `PaneScreenProvider` on the same pane sets `countUsage={false}` (Shell’s Board Context bar) so only the primary provider counts usage.

- Follow [Context ownership](../../../docs/contract/kernel.md) for main and pane screen state. Keep app-level state and frequently changing screen state separate so unrelated consumers do not redraw.
- Keep main-screen and pane behavior aligned at the main URL/pane entry boundary. Detail expansion uses the reserved key internally, stripped before URLs reach menus, navigation, recents or sharing. Apply the drawer rules in [ADR-0126](../../../docs/adr/0126-detail-panel-content-region-expansion.md) with the shell and UI.
- Use `linkTo` for guaranteed destinations ([ADR-0158](../../../docs/adr/0158-unregistered-link-destinations-and-declared-link-targets.md)). Keep return origin metadata separate from restored screen Context.

## Navigation and URL helpers

- Shell copy acknowledgements follow [SHL-05/06](../shell/AGENTS.md#invariants).

- For the board address handoff, follow [SHL-09](../shell/AGENTS.md#invariants).

- Before changing address, page keys, Back/Forward or short-state URLs, read [the URL contract](../../../docs/contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate). Keep long and short address modes aligned.
- State-address writes and copy confirmations belong to the session generation and Registry policy that initiated them.
- Strip `returnTo` from persisted recents and space-last and from query-history normalization. Hidden return data is local-only and fails closed if storage fails.
- Keep the unsaved-navigation guard and `history.state.apIdx` in step with links and the shell confirmation UI ([ADR-0115](../../../docs/adr/0115-kernel-navigation-guard-for-unsaved-edits.md)). Gate `useSessionDraft` restore on confirmed identity and discard after save.

## Query lifecycle (`query/`)

- Follow [§19](../../../docs/contract/components.md) for query generations. Publish write invalidation after screen exit too.
- Test retired preview fetches and write invalidation across live and isolated readers, including pending first reads, to catch late dispatch and stale replies.
- Check contracts and HTTP/mock adapters for action or concurrency shape changes. Scope query history and Condition presets to their owners.

## Host entry and shared helpers

- Root `usePlatform()` narrows the same runtime value to the menu surface `MenuPlatform` (a `Pick` in `platform.tsx`). When a menu needs a `HostPlatform` field, promote that field to `MenuPlatform`; never grant host import. `adapter` stays on the menu surface (console and audit ports, my-activity session generation).
- `useSavedViews.tsx` — host saved-view hook (`@ap/kernel/host`, §21), the single gateway for shell store writes. Keep the write lifecycle and selected-version policy here. For delete Undo, `remove` forwards the receipt and `restore` uses the captured store after selector unmount. A confirmed delete or restore refreshes the active selector's lists even if the initiating selector was replaced within the same session. `update` forwards a raw patch and `expectedVersion`; `saveToSelected` captures applied conditions and keeps the stored fields and page keys the menu does not support, plus an unchanged relative period (`overwritePatch` in `restore.ts`). Test: `__tests__/useSavedViews.test.tsx`.
- Copy rule: [components §23](../../../docs/contract/components/23-design-tokens.md#23-design-tokens), #2174.

## Verification

App integration tests (`@ap/platform-web`) verify Registry and URL with real menus.

## Invariants

- **KRN-13** · `packages/sdk/kernel/src/platform/write-attempts.ts` · One store per Provider keeps generation-filtered write records and monotonic `epoch` / `done.seq` across session changes · a late answer would update another session, and resetting the counters would lose completion signals · check: `pnpm --filter @ap/kernel --filter @ap/components run test write-attempts.test.ts useWriteAttempts.test.tsx`
- **KRN-06** · `packages/sdk/kernel/src/platform/PlatformProvider.tsx` · Kernel drops old-generation toasts and ignores late calls without starting timers. Shell clears the toast list and both live regions with the new session key in the same render. · check: `pnpm --filter @ap/kernel --filter @ap/shell run test platform.toast-session.test.tsx AppShell.toast-session.test.tsx`
- **KRN-12** · `packages/sdk/kernel/src/host.ts` · `useEndpointWatchSnapshot` normalizes endpoint sets and changes only on watched bumps. Table kept-page keys use that snapshot, including set identity, rather than sums of counters. · check: `pnpm --filter @ap/kernel --filter @ap/components run test endpoint-watch.test.tsx PlatformDataTable.refreshOn.test.tsx`
- **KRN-14** · `packages/sdk/kernel/src/query/query.ts` · Publish a write’s refresh bump before displaying the following read. Suppress pre-bump results and follow an in-flight read with one fresh read. · check: `packages/sdk/kernel/src/query/__tests__/query-engine.test.tsx`
- **KRN-15** · `packages/sdk/kernel/src/query/protected-query.ts` · Run protected single reads through the internal effect-based activation core (`useActivationRead`) without QueryClient cache entries, clear prior answers in the retiring render, abort pending reads on every new activation (`refetch`, `refreshEpoch`, identity or gate reopen), ignore retired cancellations and late completions, and preserve offline waiting, Suspense reconnect and Activity reveal semantics. Cancel and refetch apply at the call against the committed activation, even in a held transition. Refetch uses the inputs committed at the call. A later input or epoch commit aborts it if pending and starts the current read. Reconnect schedules the passive effect to recheck online state and start with the latest committed callback. A reader waiting offline starts one read on Suspense reveal when reconnect occurs during the fallback. This keeps dispatch in React's committed effect order. Admit outcomes, including synchronous throws, only after an async boundary, while the owning effect is live and its read is still the committed pending read · check: `packages/sdk/kernel/src/query/__tests__/protected-query.test.tsx`
- **KRN-16** · `packages/sdk/kernel/src/platform/visit.ts` · State lives on its owner and is replaced with it; effects run after acceptance (`onWritten` for parked return filters, `mainAddress.publishVia()` as the single writer for `usageNav.current.via`). Mint one opaque `ScreenVisit` per screen arrival and compare owners only by identity (`===` / `visit.isCurrent()` / `visit.isCurrentAt(appliedUrl)`), never by a reconstructible tuple or proposal buffer. Keep structural comparison only at the arrival boundary between consecutive accepted addresses (`continuesVisit`). Controlled screens (`PaneScreenProvider`, `SavedViewPreview`) keep their staging buffer on an `AddressEntry` replaced on `generation`, `registry`, `instanceId` or `url` change (proposal writes require `committedEntry.current === entry`), while retained pane writers check `committedEntry.current?.instance === entry.instance` so they stay live across accepted pushes inside the same pane instance and retire on pane replacement. Immediate screen writers (`deriveScreenState` `commit`/`go`) check `isCurrentGeneration()` directly, `MainScreenProvider.readAddress` checks address-state policy, and `main-address.ts` `admitWrite` re-checks `authority` at entry and after `options.run`. Main `switchSpace` passes through into panes and previews without rebinding; live draft setters return render-closure functions behind the same gate. `visit.isCurrent()` is `false` while hidden under `<Activity>` and returns to the same identity on reveal. Visit events (`retryScope`, refused-basis notices) admit once through `post` (`visit.isCurrent()`); `visit.isCurrentAt(appliedUrl)` reads `ScreenSource.readAccepted()` (never a pane proposal). `useReadLiveScreenScope()` and `useSubscribeScreen()` follow `NearestOwner` (including lent header receiver handoff) and throw after their nearest screen unmounts. `usePageParams` uses a per-key provider only when its owner matches the nearest screen; `SavedViewPreview` owns its own screen even inside a pane. · check: `pnpm --filter @ap/kernel --filter @ap/shell run test platform.visit-table.test.tsx platform.live-scope-owner.test.tsx SavedViewControl.visit.test.tsx`

## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); contract source [06 Kernel contract](../../../docs/contract/kernel.md); shell design [07 App Shell](../../../docs/design/app-shell.md).
