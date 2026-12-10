# apps/platform-web — assembly point

Assembly only. Dev and tests inject the mock adapter. Screens live in [menus](../../menus/AGENTS.md) and [built-in consumers](../../platform/AGENTS.md).

## Invariants

- **CPWEB-04** · `apps/platform-web/src` · Assembly and address mode affect the real production build · check: `pnpm --filter @ap/platform-web build:real-prod`
- **CPWEB-21** · `apps/platform-web/src/menus.ts` · `GROUPS` sets E2E sidebar order · check: `pnpm --filter @ap/platform-e2e exec playwright test features-navigation.spec.ts contract-shell.spec.ts contract-features.spec.ts`

- **APP-01** · `apps/platform-web/src/__tests__/declarations/messages.test.ts` · Discover and validate the exported runtime dictionaries of registered menu and platform packages so a missing translation cannot escape through a module name · check: `apps/platform-web/src/__tests__/declarations/messages.test.ts`
- **APP-02** · `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts` · Declare any response-specific equipment ID fields and check those IDs against the Scope master in a successful sample · check: `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts`
- **APP-03** · `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts` · Require an answered sample for every Scope-bound endpoint and name the menu and endpoint when the default and applied samples are refused · check: `apps/platform-web/src/__tests__/declarations/mock-scope.test.ts`
- **APP-04** · `apps/platform-web/src/__tests__/declarations/required-context.test.tsx` · An auto-querying screen sends no request with required Context missing and sends the request on the same screen with that Context present · check: `apps/platform-web/src/__tests__/declarations/required-context.test.tsx`
- **APP-07** · `apps/platform-web/src/__tests__/query/endpoint-outcomes.known-failures.ts` · Validate both lists. Allow only removals versus base. Compare initial introduction only if base lacks both cutoff and list. Reject cutoff without list. Admit approved additions if base has the initial list and predates cutoff. Keep original cutoff IDs on reclassified Model Items failures · check: `node .github/scripts/check-endpoint-outcome-failures.mjs origin/main`

- **APP-09** · `apps/platform-web/src/__tests__/query/test-support.tsx` · Survey `SEPARATE_SURVEY_FAMILIES` only in their own `endpoint-outcomes.<family>.test.tsx` for CI sharding. First reject unreachable declarations for unregistered endpoints. Judge coverage, unreachable reasons and stale known failures for owned families. Fail a read owned by another survey · check: `apps/platform-web/src/__tests__/query/endpoint-outcomes.hw-time.test.tsx`
- **APP-05** · `apps/platform-web/src/__tests__/query/test-support.tsx` · Update both surveys with SDK outcome/Retry markup. Compare same-region titles. Identical normalized text across all three outcomes or Retry on `too_large`/`forbidden` signals generic failure. Empty may retry or refresh. · check: `apps/platform-web/src/__tests__/query/endpoint-outcomes.test.tsx`
- **APP-06** · `apps/platform-web/src/__tests__/query/test-support.tsx` · Use `probeSamples: true` on control and forced mounts so seed-empty reads get their declared non-empty controls. Settle the same query generation, including follow-up reads. · check: `apps/platform-web/src/__tests__/query/endpoint-outcomes.test.tsx`
- **APP-08** · `apps/platform-web/src/__tests__/query/test-support.tsx` · In both surveys (see APP-09), force every applicable outcome for reads reached by any control or forced mount. Reuse the address and controls that reached each dependent read. Explain each unreached registration. · check: `pnpm --filter @ap/platform-web exec vitest run src/__tests__/query/endpoint-outcomes.test.tsx src/__tests__/query/endpoint-outcomes.hw-time.test.tsx`

## Rules

- Follow the [page guide](README.md#페이지-작성-가이드-consumer-규칙). Use top-level `PlatformPage`, `useMenuQuery` + `QueryView`, `linkTo()` and registered `pageKeys`. Only console Kernel store queries use `usePlatformQuery` (ADR-0019).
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

- Generate menu imports/spreads with `pnpm gen:menu`. Declare `SPACES` and `GROUPS` by hand. Mock adapter and server conformance share `MOCK_ENDPOINTS`; wire mocks inside the generator regions through the generator.
- Keep the performance mark `platform:mock-menu-query` free of Context. Inject EV and Sample Window mock dependencies from assembly because menu mocks cannot import `@eqv/core`.
- Keep real notice mutations and the app-host invalidation bridge aligned on `home.notices`; create the decorated adapter once per bootstrap. See [ADR-0098 §4](../../docs/adr/0098-adapter-preferences-people-notices-ports.md).
- This app injects the browser-local history and mock saved-view stores. The mock saved-view store derives identity from the session, permission from the Registry, and fails closed without Web Locks.

## Adding a space

For a new space, also follow `menus/AGENTS.md` for `GROUPS`, `PERMISSIONS`, CODEOWNERS and `pnpm install`.

1. `src/menus.ts`: a `SPACES` row and its `GROUPS` rows (hand-written, see Files).
2. `src/menus.ts` `HOME_LAUNCHER_GROUPS`: assign exactly one home category ([ADR-0102](../../docs/adr/0102-home-launcher-app-groups.md), `src/__tests__/slots/home-launcher.test.tsx`). Cards follow the declaration.
3. A space with `feedbackTracking: true` (a Managed System of the feature server):
   - run `pnpm gen:platform-systems` and commit `platform-systems.json` (`src/__tests__/space-systems/platform-systems.test.ts` reports it stale);
   - add its row to `src/dev/mock-space-systems.ts` with a new synthetic v4 uuid (`src/__tests__/space-systems/feature-systems.test.ts` names the missing space).
4. With no Scope-requiring menus, set `scopePresentation: 'hidden'` to hide the ineffective title-row Scope chip (#3764). A menu’s own list-scope control still draws (#1251, `src/__tests__/query/server-conformance.test.ts`).
5. `src/__tests__/assembly/workspace-assembly.test.tsx` pins the owner-decided `GROUPS` and `SPACES` order. Update both together.

## Verification

Check screens on `pnpm dev` (http://127.0.0.1:5173) with the role switch and scenario simulator.

- Production assembly and module graph: [ADR-0009](../../docs/adr/0009-production-assembly-injection.md), [checklist §1](../../docs/integration/real-server-checklist.md).
