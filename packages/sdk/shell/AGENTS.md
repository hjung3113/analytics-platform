# @ap/shell

[Shell design](DESIGN.md)

App Shell (06 §8–9, screen design [07](../../../docs/design/app-shell.md)). Read the menu list from the injected Registry; read choices and session from the adapter.

## Rules

- Do not compute domain choices (equipment, room, condition lists) in the shell. Display what the adapter returns, already filtered by session permission.
- Keep dev-only tools (role switch, response scenarios) out of the shell. The app injects them through `slots.topBarTools`, rendered below the rail (keep the slot name, ADR-0009).
- Layout dimensions and IA changes are 07/06 §9 changes. The workspace layer (06 §9.1) is built here and in the Registry.
- The shell owns the detail aside: width zero when closed, shared width clamped to §7 when docked. Docked detail leaves the body available (ADR-0013, §13). Expansion follows "Detail expansion" below.
- Resolve sidebar slots `scopeControl`, `navCounts` and `spaceNavSection` only when the matched route passes `canOpen`. Refuse them before mount on denied menus, including grant revocation. An unmatched route keeps the null-menu fallback.

## Frame

- Read [App Shell](../../../docs/design/app-shell.md) before changing rail/sidebar placement, permission or keyboard behavior. Keep the Registry and shell space-entry judgments aligned. The denied route must mount neither the menu nor its slots.
- A closing menu or dialog gives focus back (`onCloseAutoFocus`) after its pick ran. A pick that moves focus runs after that return (`useRunOnClose`) or stops it. Never take back focus the person moved.
- To focus a screen of the shown tab, use `sideFocus.ask` or the address that opens it. The person's press or key ends that request. A focus event does not (the late return is one too), except for a request that `follows` its cell, until it is drawn. The board's `focusSoon` ends at any focus move not marked as recovery: stop the menu's return there (`afterMenuClose`). Mark only the recovery of a lost place with `programmaticFocus`.
- Both sidebars render the menu's `navTree` after fixed rows. When collapsed, unmount the sidebars, return focus to the rail and preserve state across expansion.
- Use the access-request bridge for denial destinations and note text.
- Rail VOC composition exists only with `slots.vocCompose`. Keep the drawer mounted across presentation changes so its dirty draft and close guard survive.

## Context bars

- Keep the saved-view and history slots grouped in the toolbar. A saved-view picker depends on an injected store, the feature flag, menu support and the active surface.
- Use Kernel selection/draft ports and components' overflow metadata in both query editors. Keep one DOM host and preserve open dialogs and typed text across toolbar registration, until the editor closes. See [Context bar layout](../../../docs/contract/layout.md).
- When changing Scope chip focus or dismiss behavior, check the shell's Scope gate and the workspace editor together (CPSHL-06).

## Board (`board/`, docs/16)

- Secondary Board Context providers follow [Kernel usage ownership](../kernel/AGENTS.md#platform-provider-platform).

- Read [Analysis Board](../../../docs/design/analysis-board.md) for stored panes and layout. Always admit a stored screen before mounting it through Kernel `PaneScreenProvider`, and apply pane Context via `withPaneContext`.
- Keep `boardDockTree.ts` and `BoardDock.tsx` names distinct on case-insensitive filesystems. The app passes `OpenInBoardAction` as `slots.boardEntry`; its dialog uses the components overflow host.

## Detail expansion (ADR-0126)

- Coordinate shell geometry, Kernel's reserved address key, UI slot state and PlatformPage's inert covered body. Follow the [drawer contract](../../../docs/contract/components/13-14-detaildrawer.md#detaildrawer--docked-shell-slot-decided-adr-0013).
- Keep expanded content mounted. Measure against the actual sticky header and remeasure after layout or scroll. Clear expansion only on open-to-closed, so late registration can restore it. Preserve VOC draft guarding in both modes.

## Invariants

- **CPSHL-05** · `packages/sdk/shell/src` · Changing a shell accessible name or visible word also affects role/name E2E locators, including specs absent from the PR diff — search the word and scope ambiguous locators to their region · check: `rg -n <word> apps/platform-e2e/tests`
- **CPSHL-06** · `packages/sdk/shell/src/context/QueryBar.tsx` · Changing first focus, Escape or popover ownership also affects `WorkspaceQueryBar` and `DetailDrawer` — exercise deep-link restore and configuration in the browser · check: `pnpm --filter @ap/platform-e2e exec playwright test contract-context-links.spec.ts configuration.spec.ts`
- SHL-02 follows [KRN-06](../kernel/AGENTS.md#invariants) for session toast and live-region reset.
- Code of the shell that loses the focus among the screens of a tab calls `loseFocus` (`LoseFocusContext`) and names only the panes it prefers. `usePanes` alone focuses a screen, once `settledOf` says the arrangement is final, because the first screen can stand behind another one. The lint rule `ap/no-direct-pane-focus` refuses the rest.
- Approval review follows [KRN-16](../kernel/AGENTS.md#invariants): render compares snapshot identity and applied value only (`originShown` and `reviewShowable`), while events ask `originLive` (`visit.isCurrentAt(entry)`) and the source's live Scope (`useReadLiveScreenScope`, ahead of commit). `AppShell` owns one keyed review slot store per Shell instance read via `useSyncExternalStore` (render derives visibility without writing; the store subscribes via `useSubscribeScreen` — updating store state synchronously and returning `notify` for Kernel scheduling — and retires invalidated slots at each accepted change that loses eligibility, including committed prop updates while hidden under `<Activity>`, keeping eligible slots across hide/reveal; `close` retires the slot even while hidden and answers whether the review's focus is to be given on, which `loseFocus` then does); `openReview` returns a `ReviewHandle` whose `isOpen()` checks installed `slot.id`, Shell visibility, `originLive`, and live Scope to guard post-open outcomes and completion toasts (which follow the slot, not the initiating control's `alive`). The approved-copy toggle checks the captured `slot.id`. Before opening, `SavedViewControl` keeps pending reads and same-visit read-failure warnings under `pending()`. `ApprovalReviewFrame` settles its own submission state unconditionally and calls `onClose` on success.
- **SHL-03** · `packages/sdk/shell/src/frame/ShellBoundary.tsx` · Isolate Board Host, sidebar hierarchy and slot failures from the menu boundary and the surrounding shell. Key the sidebar nav section, feature block, counts wrapper, scope control and scope-chip boundaries by space. Keep Board Host unkeyed so space changes preserve the live board. See `packages/sdk/shell/src/routing/__tests__/RouteOutlet.boardFailure.test.tsx` and `packages/sdk/shell/src/frame/__tests__/AppShell.chunkFailure.test.tsx`. · check: `packages/sdk/shell/src/frame/__tests__/AppShell.boundaries.test.tsx`
- **SHL-05** · `packages/sdk/shell/src/context/ShareControl.tsx` · Wait for Kernel’s address-store acknowledgement before copying a stored address. Keep a pending short-link notice through completion even if its menu closes. · check: `packages/sdk/shell/src/context/__tests__/ShareControl.test.tsx`
- **SHL-06** · `packages/sdk/shell/src/context/GlobalContextBar.tsx` · Report copy success only after the clipboard write resolves. If no clipboard copy succeeds, warn with cause and action. · check: `packages/sdk/shell/src/context/__tests__/GlobalContextBar.test.tsx`
- **SHL-08** · `packages/sdk/shell/src/board/OpenInBoardAction.tsx` · Wait for confirmation before writing the board. A newer saved board blocks the write, states why and keeps the dialog open. · check: `packages/sdk/shell/src/board/__tests__/OpenInBoardAction.test.tsx`
- **SHL-09** · `packages/sdk/shell/src/board/OpenInBoardAction.tsx` · Pass Kernel’s hidden page-key pair to the board pane query so table filters survive. Strip the drawer expansion key. · check: `packages/sdk/shell/src/board/__tests__/BoardHiddenPageKeys.test.tsx`

## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); shell design [07 App Shell](../../../docs/design/app-shell.md).
