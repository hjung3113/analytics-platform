# @ap/app-host

The Host assembly function ([host contract](../../../docs/design/host-entry-contract.md) §3): `startAppHost` mounts what an assembler injects. Release unit 2; not in `SDK_PACKAGES`.

## Rules

- Domain-free: no space, menu or permission names, no `import.meta.env`, no Vite alias such as `#platform-assembly`, no font or CSS imports. Base path, assembly, slots and axes arrive as options.
- A registry rejection must surface as the Kernel's own `RegistryError` from `buildRegistry`; `startAppHost` shows `StartupFailure` (fixed copy, no error text). A later render throw no inner boundary contains (a Provider declaration error) also ends in `StartupFailure` through the root `StartupBoundary`.
- `pendingScreen` is opt-in and never paints over what follows: the 1 s timer is cleared once the Registry build and `createAssembly` settle, a synchronous throw included (#3559).
- `startAppHost` also installs the global stale-chunk notice (`stale-chunk-notice.tsx`, #1981): `vite:preloadError` and an unhandled chunk-load rejection show one non-blocking reload notice (fixed copy; no auto-reload, which would erase a draft). The failure of a download made ahead of need (a menu's `preload`, or the shell's chunks listed on `RouteOutlet`, which `start.tsx` starts for the start screen and `app-root.tsx` for a link rest) is the one exception, where each failed download accounts for one event with its error object (a promise two menus share counts once), so a chunk needed now still shows the notice even when it fails with the same error. Its chunk-failure matcher is `isChunkLoadFailure` from `@ap/kernel/host`, the one copy shared with shell and components.
