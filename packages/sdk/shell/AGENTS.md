# @ap/shell

App Shell (06 §8–9, screen design [07](../../../docs/design/app-shell.md)). Read the menu list from the injected Registry; read choices and session from the adapter.

## Rules

- Do not compute domain choices (equipment, room, condition lists) in the shell. Display what the adapter returns, already filtered by session permission.
- Keep dev-only tools (role switch, response scenarios) out of the shell. The app injects them through `slots.topBarTools`, rendered below the rail (keep the slot name, ADR-0009).
- Layout dimensions and IA changes are 07/06 §9 changes. The workspace layer (06 §9.1) is built here and in the Registry.
- The shell owns the detail aside: width zero when closed, shared width clamped to §7 when docked. Docked detail leaves the body available (ADR-0013, §13). Expansion follows "Detail expansion" below.
- Resolve sidebar slots `scopeControl`, `navCounts` and `spaceNavSection` only when the matched route passes `canOpen`. Refuse them before mount on denied menus, including grant revocation. An unmatched route keeps the null-menu fallback.

## Frame

- Read [App Shell](../../../docs/design/app-shell.md) before changing rail/sidebar placement, permission or keyboard behavior. Keep the Registry and shell space-entry judgments aligned. The denied route must mount neither the menu nor its slots.
- On a system switch, close the popover and navigate from `onCloseAutoFocus` after its focus trap releases so Kernel arrival focus can reach the new title.
- Both sidebars render the menu's `navTree` after fixed rows. When collapsed, unmount the sidebars, return focus to the rail and preserve state across expansion.
- Preserve separate error boundaries for the menu and independently lazy shell regions. Use the access-request bridge for denial destinations and note text.
- Rail VOC composition exists only with `slots.vocCompose`. Keep the drawer mounted across presentation changes so its dirty draft and close guard survive.

## Context bars

- Keep the saved-view and history slots grouped in the toolbar. A saved-view picker depends on an injected store, the feature flag, menu support and the active surface.
- Use Kernel selection/draft ports and components' overflow metadata in both query editors. Keep one DOM host and preserve open dialogs and typed text across toolbar registration, until the editor closes. See [Context bar layout](../../../docs/contract/layout.md).
- When changing Scope chip focus or dismiss behavior, check the shell's Scope gate and the workspace editor together (CPSHL-06).

## Board (`board/`, docs/16)

- Read [Analysis Board](../../../docs/design/analysis-board.md) for stored panes and layout. Always admit a stored screen before mounting it through Kernel `PaneScreenProvider`, and apply pane Context via `withPaneContext`.
- Keep `boardDockTree.ts` and `BoardDock.tsx` names distinct on case-insensitive filesystems. The app passes `OpenInBoardAction` as `slots.boardEntry`; its dialog uses the components overflow host.

## Detail expansion (ADR-0126)

- Coordinate shell geometry, Kernel's reserved address key, UI slot state and PlatformPage's inert covered body. Follow the [drawer contract](../../../docs/contract/components.md#detaildrawer--docked-shell-slot-decided-adr-0013).
- Keep expanded content mounted. Measure against the actual sticky header and remeasure after layout or scroll. Clear expansion only on open-to-closed, so late registration can restore it. Preserve VOC draft guarding in both modes.

## Verification

Check by hand with `pnpm dev`: sidebar, rail, Context bar, and menu exposure after a role switch.

## Invariants

- **CPSHL-05** · `packages/sdk/shell/src` · Changing a shell accessible name or visible word also affects role/name E2E locators, including specs absent from the PR diff — search the word and scope ambiguous locators to their region · check: `rg -n <word> apps/platform-e2e/tests`
- **CPSHL-06** · `packages/sdk/shell/src/context/QueryBar.tsx` · Changing first focus, Escape or popover ownership also affects `WorkspaceQueryBar` and `DetailDrawer` — exercise deep-link restore and configuration in the browser · check: `pnpm --filter @ap/platform-e2e exec playwright test contract-context-links.spec.ts configuration.spec.ts`


## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); shell design [07 App Shell](../../../docs/design/app-shell.md).
