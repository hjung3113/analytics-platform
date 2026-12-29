# @ap/feature-bridge

Runtime of the feature bridge (ADR-0071, ADR-0081). A consumer-side package, not an SDK.

## Rules

- Keep hosted navigation and rejected-write announcements aligned with [FSC-03/06](../screens/AGENTS.md#invariants).

- Pulling the full feature-screens entry into permanently loaded code puts feature screens in the main bundle (ADR-0071 decision 1).
- Do not re-export screens. Bridge menus import the exact feature entry directly.
- Keep session singletons in this package only. No other package creates `featureQueryClient` or a session.
- Put slot and page tests in the menu package that uses the slot, not here: they need the menu's manifest, registry and fixtures, and `packages/*` cannot import menus.
- Keep one `managedSystem` read/write rule: `src/feature/list-scope.ts` (`useListScope`), shared by the sidebar picker and the page-owned `ListScope` (root export, lazy) that 내 Task draws in its filter area.
- Keep one UUID check: `isUuid`, re-exported from `@ap/contracts` by `src/feature/uuid.ts` (root export). Code that only tests a value uses it. `UUID_PATTERN` (same file, root export) is the same rule for places that need a RegExp: `VOC_ID`, `SURVEY_ID` and route-table `detailPath.pattern` derive from it. `uuid.test.ts` proves both accept the same set.

## Sidebar slots (Kernel slot values; imported by app `main.tsx` only)

- Use module-level components for `scope-control` and `nav-counts`; creating one per call would remount the sidebar.

- Do not link an `/admin/…` path with no mapping or a fragment other than `#coverage`.
- `src/feature/RejectedPage.tsx` (root export): the shared rejection screen for a wrong address value (`값 지우기`). Every bridge-menu operations screen (all that use `FeatureScreenPage`, and `dashboard`) uses the same wording (ADR-0071 decision 9).
- Saved VOC views page: [docs/saved-views.md](docs/saved-views.md).

## Invariants

- **CPBR-23** · `packages/feature/bridge/src/testing.tsx` · Changing a slot to mount lazily also affects consumers’ first test query — give that query `LAZY_MOUNT_WAIT` so slow CI can observe its body · check: `packages/feature/bridge/src/__tests__/access-request-query.test.tsx`
- **CPBR-24** · `packages/feature/bridge/src/feature/session.ts` · A feature 401 only starts the host's session check: it may belong to an earlier sign-in, and ending the session on it would drop the reader's open form (#4342). Every feature JSON request carries the account of its own generation in `SESSION_ACTOR_HEADER` (`configureApiClient`'s `actorId`, `sessionActorId` for space links), because only the server can compare it with the cookie the browser attached. A host with a feature API ends the session when the account changes and never publishes a second user in one document; the host's session store owns «this session is over», and both transports read it through `FeatureApi.isSessionOver` at each send, so nothing leaves between the confirmed end and the teardown or before a feature screen mounts. Do not add a second mark for it. Only for a host without `isSessionOver` does the bridge's retired generation answer (`isSessionOver` in `session.ts`). · check: `packages/feature/bridge/src/feature/__tests__/session-live.test.tsx`
