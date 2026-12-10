# apps/platform-web — assembly point

The app assembles the platform packages (dev and tests inject the mock adapter). Menu screens live in [`menus/*/*`](../../menus/AGENTS.md) and [`platform/*`](../../platform/AGENTS.md) packages; the app only assembles (root `AGENTS.md`).

## Invariants

- **CPWEB-04** · `apps/platform-web/src` · Changing app assembly, including address mode, also affects the production real-server assembly with a restricted type environment — check the real production build · check: `pnpm --filter @ap/platform-web run build:real-prod`
- **CPWEB-21** · `apps/platform-web/src/menus.ts` · Changing `GROUPS` order also affects E2E sidebar-order assertions — check `features-navigation.spec.ts`, `contract-shell.spec.ts` and `contract-features.spec.ts` · check: `pnpm --filter @ap/platform-e2e exec playwright test features-navigation.spec.ts contract-shell.spec.ts contract-features.spec.ts`

- **APP-01** · `apps/platform-web/src/__tests__/declarations/messages.test.ts` · Discover and validate the exported runtime dictionaries of registered menu and platform packages so a missing translation cannot escape through a module name · check: `apps/platform-web/src/__tests__/declarations/messages.test.ts`
- **APP-02** · `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts` · Declare any response-specific equipment ID fields and check those IDs against the Scope master in a successful sample · check: `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts`
- **APP-03** · `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts` · Require an answered sample for every Scope-bound endpoint and name the menu and endpoint when the default and applied samples are refused · check: `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts`
- **APP-04** · `apps/platform-web/src/__tests__/declarations/required-context.test.tsx` · An auto-querying screen sends no request with required Context missing and sends the request on the same screen with that Context present · check: `apps/platform-web/src/__tests__/declarations/required-context.test.tsx`
- **APP-05** · `apps/platform-web/src/__tests__/query/test-support.tsx` · Classify generic load failures by SDK state semantics, compare error titles within the same status region, and flag identical normalized visible text across all three forced outcomes of a read on a screen. Flag a Retry action in a `too_large` or `forbidden` notice as a generic error because retrying cannot change either answer. Allow retry or refresh for `empty` because data may arrive · check: `apps/platform-web/src/__tests__/query/endpoint-outcomes.test.tsx`
- **APP-06** · `apps/platform-web/src/__tests__/query/test-support.tsx` · Compare settled control and forced mounts in the same query generation, including reads that start after the first refusal. Mount both on an adapter with `probeSamples: true`, so a read whose seed answers empty has a declared non-empty control · check: `apps/platform-web/src/__tests__/query/endpoint-outcomes.test.tsx`
- **APP-07** · `apps/platform-web/src/__tests__/query/endpoint-outcomes.known-failures.ts` · Validate both lists and allow only removals relative to the PR base. Allow initial-introduction comparison only when the base has neither the cutoff file nor the list file. Reject a base that has the cutoff file and lacks the list file. Admit the approved baseline additions when the base has the initial list but predates the cutoff. Keep reclassified Model Items failures under their original cutoff identities · check: `node .github/scripts/check-endpoint-outcome-failures.mjs origin/main`
- **APP-08** · `apps/platform-web/src/__tests__/query/test-support.tsx` · Exercise all outcomes for every registration that answers in a control or forced mount, retaining the setup that reached dependent reads, and declare a reason for each unreached registration · check: `apps/platform-web/src/__tests__/query/endpoint-outcomes.test.tsx`
- **APP-09** · `apps/platform-web/src/__tests__/query/test-support.tsx` · A family in `SEPARATE_SURVEY_FAMILIES` is surveyed only in its own `endpoint-outcomes.<family>.test.tsx`, so CI workers spread the survey. Each survey file first fails an unreachable declaration naming no registered endpoint, then judges coverage, unreachable declarations and stale known failures over the endpoints its families own, and fails when one of its screens reads an endpoint another survey file owns · check: `apps/platform-web/src/__tests__/query/endpoint-outcomes.hw-time.test.tsx`

## Rules

- Write menu screens by [README "페이지 작성 가이드"](README.md#페이지-작성-가이드-consumer-규칙), the source. Summary: top-level `PlatformPage`; menu data via `useMenuQuery(endpoint, params)` + `QueryView` (only the operations console's Kernel store queries use `usePlatformQuery`, ADR-0019); navigation via `linkTo()`; page state only through registered `pageKeys`.
- Pages never modify `packages/*`. When a common part is missing, report the need and raise it as platform work.
- Declare a new menu in the `manifests` of its group package (`menus/<space>/<group>/src/index.ts` or `platform/<feature>/src/index.ts`) and check 06 §5 (Menu Extension Contract) and §29 (Platform Done).
- Import the design-system CSS through `@ap/ui/styles.css` ([packages/sdk/ui/AGENTS.md](../../packages/sdk/ui/AGENTS.md)). Menu styles sit in the generator region.

## Assembly (`src/main.tsx`, `@ap/app-host`)

- Tree: `I18nProvider` → `AppRoot` (`PlatformProvider adapter registry slots` → `AppShell` + `RouteOutlet`). Assemble only.
- Put the assembly's `featureApi` (real-server assembly only; mock otherwise) into `@ap/feature-bridge/feature-api` (ADR-0071).

### Slots

- The `features` slot comes from `featureSlot()` in `src/feature-systems.ts` (ADR-0045, ADR-0110 decision 5). The space → Managed System link lives on the server and is received by the `src/space-systems.ts` store:
  - Only `declared` links make entries (withdrawn or unlinked spaces get no block). `managedSystemFor(null)` (spaceless screens: home, 소통, 내 활동) is the «플랫폼» system.
  - Rail `VOC 등록` blocks submit until `useComposeDefaultStatus()` is `ready` (the form still opens); after a failure it re-reads on the next open.
  - Every entry is a shell menu with no all-link. The block shows only to `features:access` holders.

## Files

- `reservedRoots` stop a space id from capturing paths the app serves outside the Registry (06 §6.4).
- Package links (import and spread) are `gen:menu` marker regions written by `pnpm gen:menu`. Write `SPACES` and `GROUPS` by hand. Each menu package owns its lazy screen imports.
- `src/dev/mock-assembly.tsx` — mock assembly. Register menu mock endpoints in the single `export const MOCK_ENDPOINTS` (`createMockAdapter` and the server conformance test read the same list) by spreading each menu's `<g>Mock` array from `@ap/menu-<g>/mock`. The `/mock` imports and spreads sit in the `// <gen:menu-mock-imports>` / `// <gen:menu-mock-spreads>` marker regions written by `pnpm gen:menu` (analytics mock included); never register by hand there, and wire outside the regions by hand.
  - The `platform:mock-menu-query` performance mark counts E2E requests: it carries only the endpoint name, never Context.
  - It hands `@eqv/core`'s Sample Window import check and Inventory build (re-exported by `@ap/menu-topview/mock-data`) to the 설비 온보딩 mock with `setSampleWindowImport`, because menu mock code may not import `@eqv/core`. Proof: `src/dev/__tests__/eqv-onboarding-import.test.ts`.
- The mock for the three EV reads (`eqv.equipment-options`, `eqv.topview-context`, `eqv.topview-events`) is `topviewMock` of `@ap/menu-topview/mock` (`mart: false`), registered in the `MOCK_ENDPOINTS` marker like every menu mock. The assembly hands it the synthetic fixture of `@ap/menu-topview/mock-data` with `setTopviewMockSource`, because menu mock code may not import `@eqv/core`.
- `src/real/endpoint-invalidation.ts` (the mounting bridge is `EndpointInvalidationBridge` in `@ap/app-host`) — refresh the Home banner after a notice write ([ADR-0098](../../docs/adr/0098-adapter-preferences-people-notices-ports.md) §4).
  - The real assembly wraps `saveNotice`, `deleteNotice` and the optional `restoreNotice` once. After `ok`, `conflict`, `unknown` or a throw, it emits the app-declared `home.notices` through `Assembly.invalidation`.
  - `startAppHost` mounts one `EndpointInvalidationBridge` under `PlatformProvider`; it calls `refreshEpochs.bump` for that query only (not the full `adapter.subscribe` invalidation; the Kernel knows no menu names).
  - Create the decorated adapter once per bootstrap, never per render. Proof: `src/__tests__/slots/notice-invalidation.test.tsx`.
- `src/query-history-store.ts` — current-browser local implementation of the SDK history port (06 §11), injected by `main.tsx`. It owns tuple keys, schema validation, Web Locks serialization and the 20-entry merge/retention. A storage exception is rejected with a fixed non-sensitive error; content never goes to instrumentation.
- The browser-local mock of the SDK saved-view port (`createLocalSavedViewStore`, 06 §21) lives in `@ap/mock-server` (`packages/host/mock-server/src/saved-view/`); `src/dev/mock-assembly.tsx` injects it as `PlatformProvider savedViews`. It simulates server ACL only (no server storage, audit or `PlatformAdapter` extension).
  - Current user comes from the `platform:role` session role; user ID equals the mock session `user.id` (`engineer|admin|viewer`). Menu permission is judged by a lookup `main.tsx` injects from the Registry (unregistered menu denied).
  - An edit to an official registered view is kept as a pending-approval change set separate from the approved copy. Per-object capability, approval/group transitions, conflict and the people directory are computed only here.
  - Keys are user·menu JSON tuples (`platform:saved-views:v1:`, `…-default:v1:`, `…-groups:v1:`). Serialize mutations with one Web Lock; without locks, fail closed. The seed (fictional people; out-of-permission, stale and pending views) is the package's default seed, replaceable whole through the store's `seed` option.

## Adding a space

A new business system (space) needs these app edits beyond its menu packages (`menus/AGENTS.md`: `GROUPS`, `PERMISSIONS`, CODEOWNERS, `pnpm install`). Each step names the test that fails without it.

1. `src/menus.ts`: a `SPACES` row and its `GROUPS` rows (hand-written, see Files).
2. `src/menus.ts` `HOME_LAUNCHER_GROUPS`: put the space in one home category ([ADR-0102](../../docs/adr/0102-home-launcher-app-groups.md)). `src/__tests__/slots/home-launcher.test.tsx` «classifies every declared space exactly once»; the rendered cards follow the declaration, so nothing else changes there.
3. A space with `feedbackTracking: true` (a Managed System of the feature server):
   - run `pnpm gen:platform-systems` and commit `platform-systems.json` (`src/__tests__/space-systems/platform-systems.test.ts` reports it stale);
   - add its row to `src/dev/mock-space-systems.ts` with a new synthetic v4 uuid (`src/__tests__/space-systems/feature-systems.test.ts` names the missing space).
4. A space none of whose menus sets `requiresScope: true` declares `scopePresentation: 'hidden'`; otherwise each of its pages without a sidebar list-scope control falls back to the title-row «Scope 선택» chip, which changes nothing there (#3764). A menu's own list-scope control still draws under `hidden` (#1251). `src/__tests__/query/server-conformance.test.ts` «every space with no Scope-requiring menu hides the Scope selector».
5. `src/__tests__/assembly/workspace-assembly.test.tsx` «registers … the decided group order» pins the whole `GROUPS` and `SPACES` order on purpose (the owner decides the composition): update both lists in the same change.

## Verification

Check screens on `pnpm dev` (http://127.0.0.1:5173) with the role switch and scenario simulator.

- Production assembly and module graph: [ADR-0009](../../docs/adr/0009-production-assembly-injection.md), [checklist §1](../../docs/integration/real-server-checklist.md).
