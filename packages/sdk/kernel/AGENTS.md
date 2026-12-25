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
- Module host stays UI-independent and screen-bound; module/menu share query/write launchers (release cancels reads, not dispatched writes). Sidebar/Home use `useRecentLinks` (current Context); gates use `menuPermissions(menu).every(can)`.

## Platform provider (`platform/`)

- A secondary read-only `PaneScreenProvider` on the same pane sets `countUsage={false}` (Shell’s Board Context bar) so only the primary provider counts usage.

- Follow [Context ownership](../../../docs/contract/kernel.md) for main and pane screen state. Keep app-level state and frequently changing screen state separate so unrelated consumers do not redraw.
- Align main/pane at entry boundary. Strip presentation keys (`expand`, `personal-settings`) before URLs leave (menus, nav, recents, sharing); follow [their contract](../../../docs/contract/kernel/06-05-presentation-keys.md).
- Use `linkTo` for guaranteed destinations ([ADR-0158](../../../docs/adr/0158-unregistered-link-destinations-and-declared-link-targets.md)). Keep return origin metadata separate from restored screen Context.

## Navigation and URL helpers

- Shell copy acknowledgements follow [SHL-05/06](../shell/AGENTS.md#invariants).

- For the board address handoff, follow [SHL-09](../shell/AGENTS.md#invariants).

- Before changing address, page keys, Back/Forward or short-state URLs, read [the URL contract](../../../docs/contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate). Keep long and short address modes aligned.
- State-address writes and copy confirmations belong to the session generation that initiated them and its Registry policy (after a host `run`, the committed one).
- Strip `returnTo` from persisted recents and space-last and from query-history normalization. Hidden return data is local-only and fails closed if storage fails.
- Keep the unsaved-navigation guard and `history.state.apIdx` in step with links and the shell confirmation UI ([ADR-0115](../../../docs/adr/0115-kernel-navigation-guard-for-unsaved-edits.md)). Gate `useSessionDraft` restore on confirmed identity and discard after save.

## Query lifecycle (`query/`)

- Follow [§19](../../../docs/contract/components.md) for query generations. Publish write invalidation after screen exit too.
- Test retired preview fetches and write invalidation across live and isolated readers, including pending first reads, to catch late dispatch and stale replies.
- Check contracts and HTTP/mock adapters for action or concurrency shape changes. Scope query history and Condition presets to their owners.

## Host entry and shared helpers

- Root `usePlatform()` narrows the same runtime value to the menu surface `MenuPlatform` (a `Pick` in `platform.tsx`). When a menu needs a `HostPlatform` field, promote that field to `MenuPlatform`; never grant host import. `adapter` stays on the menu surface (console and audit ports, my-activity session generation).
- `useSavedViews.tsx` — `@ap/kernel/host` §21 store gateway (write lifecycle, selected version). Delete Undo passes receipt/captured store after unmount; confirmed delete/restore refreshes active selector even if replaced in-session. `update`: raw patch + `expectedVersion`; `saveToSelected`: keeps unsupported fields/page keys and unchanged relative period (`overwritePatch` in `restore.ts`). Overwrites use `open-view.ts`. Tests: `__tests__/useSavedViews*`.
- Copy rule: [components §23](../../../docs/contract/components/23-design-tokens.md#23-design-tokens), #2174.

## Verification

App integration tests (`@ap/platform-web`) verify Registry and URL with real menus.

## Invariants

- **KRN-13** · `packages/sdk/kernel/src/platform/write-attempts.ts` · One store per Provider keeps generation-filtered write records and monotonic `epoch` / `done.seq` across session changes · a late answer would update another session, and resetting the counters would lose completion signals · check: `pnpm --filter @ap/kernel --filter @ap/components run test write-attempts.node.test.ts useWriteAttempts.test.tsx`
- **KRN-06** · `packages/sdk/kernel/src/platform/PlatformProvider.tsx` · Kernel drops old-generation toasts and ignores late calls without starting timers. Shell clears the toast list and both live regions with the new session key in the same render. · check: `pnpm --filter @ap/kernel --filter @ap/shell run test platform.toast-session.test.tsx AppShell.toast-session.test.tsx`
- **KRN-12** · `packages/sdk/kernel/src/host.ts` · `useEndpointWatchSnapshot` normalizes endpoint sets and changes only on watched bumps. Table kept-page keys use that snapshot, including set identity, rather than sums of counters. · check: `pnpm --filter @ap/kernel --filter @ap/components run test endpoint-watch.test.tsx PlatformDataTable.refreshOn.test.tsx`
- **KRN-14** · `packages/sdk/kernel/src/query/query.ts` · Publish a write’s refresh bump before displaying the following read. Suppress pre-bump results and follow an in-flight read with one fresh read. · check: `packages/sdk/kernel/src/query/__tests__/query-engine.test.tsx`
- **KRN-15** · `packages/sdk/kernel/src/query/protected-query.ts` · Run protected single reads through the internal effect-based activation core (`useActivationRead`) without QueryClient cache entries, clear prior answers in the retiring render, abort pending reads on every new activation (`refetch`, `refreshEpoch`, identity or gate reopen), ignore retired cancellations and late completions, and preserve offline waiting, Suspense reconnect and Activity reveal semantics. Cancel and refetch apply at the call against the committed activation, even in a held transition. Refetch uses the inputs committed at the call. A later input or epoch commit aborts it if pending and starts the current read. Reconnect schedules the passive effect to recheck online state and start with the latest committed callback. A reader waiting offline starts one read on Suspense reveal when reconnect occurs during the fallback. This keeps dispatch in React's committed effect order. Admit outcomes, including synchronous throws, only after an async boundary, while the owning effect is live and its read is still the committed pending read · check: `packages/sdk/kernel/src/query/__tests__/protected-query.test.tsx`
- **KRN-16** · `packages/sdk/kernel/src/platform/visit.ts` · Visit/owner rules ([§5](../../../docs/contract/kernel/05-05-screen-subscriptions.md)): identity checks, single `via` writer, owner-published `useSubscribeScreen` (returns wake, throws post-unmount). · check: `pnpm --filter @ap/kernel --filter @ap/shell run test platform.visit-table.test.tsx platform.live-scope-owner.test.tsx SavedViewControl.visit.test.tsx`

## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); contract source [06 Kernel contract](../../../docs/contract/kernel.md); shell design [07 App Shell](../../../docs/design/app-shell.md).
