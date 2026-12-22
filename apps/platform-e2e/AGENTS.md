# apps/platform-e2e — automated platform contract checks (E2E)

Boots the assembled app (`apps/platform-web`, mock adapter) in a browser and checks the platform contract (#44), never menu-screen requirements; menus are only windows onto the contract.

## What is checked

- Prove a check guards the contract by breaking the Kernel guard and seeing it fail (PR body "mutation check"); likewise when you fix or add one.
- **Known gap:** only the mock-server unit test (`packages/host/mock-server/src/__tests__/menu-permission.test.ts`) covers server-side menu-permission denial: E2E observes the client route gate, which renders first. Space-entry denial (§9.1) is the same (`RouteOutlet`).

## Rules

- The suite builds the app once per run and serves that build on all three servers, so there are no source modules to route or import. Reach the mock only through the test seam in [`e2e-seams.ts`](../platform-web/src/dev/e2e-seams.ts). `E2E_DEV_SERVER=1` uses the dev server while you edit the app.
- Drive the app through the UI with no `@ap/*` imports. Use `./origin-guard` for `test` and `expect`; attach a listener yourself to any context opened via `browser.newContext()`.
- Selectors use roles and accessible names (Korean UI); update them when copy changes.
- Attach evidence screenshots with `evidence(page, testInfo, name)` at the moment the contract is visible (right after a transition).
- Only width-dependent contracts (ADR-0013 detail slot, ADR-0015 Context bar) use `setViewportSize` (1280, 1920, …) in their `test`.
- `layout="fill"` pages (cycle time) start with the head collapsed (#680). Before touching head controls (page filters, chip row) call `expandPageHead(page)` from `tests/support.ts`; clear the account-owned head key from `browserPreferenceKey` there before load when it must not persist.
- Fixed-URL `page` must be inside the real range for that filter combination (#314: `page=2` on a table filtered to 1 row fails).
- A new page starts at `about:blank`, so `history.length` is not 1. Assert replace as "one Back leaves the app (`about:blank`)".
- Reproduce local-pass/CI-fail with CPU throttling (`Emulation.setCPUThrottlingRate` 8) and compare with main.
- For temporary captures, see [Operations](../../docs/agents/operations.md).

### Action-speed benchmark (`scripts/perf/`)

- Rules and reasons: [BENCHMARK.md](scripts/perf/BENCHMARK.md) (binding).
- Metrics come only from `analyze(recording, action)` over one immutable trace: collectors drift apart.
- Launch the binary Playwright selects by default, so overhead and trace checks compare one browser.

### Wheel and drag checks (#700, #705)

- A wheel goes to the nearest scroll container under the pointer. To observe outer scroll, give `#platform-main` scroll room (inject height) and assert which element moved.
- A `has:` locator matches inside the outer element, so start it with a relative selector.
- Compare zoom on the stable horizontal-axis tick strip at the same pointer position, not on the whole plot (hover tooltips mix in).
- After scrolling a table to the end, wait until row height is stable (two equal reads on consecutive `expect.poll` iterations, never a fixed sleep).
- To drag after zoom: move the pointer to an empty spot over the figure, wheel-zoom (a pointer outside the figure does not zoom), drag press → several move steps → release, then compare the tick strip at the same spot.
- Drag-and-drop: press → several move steps → release. Wait for `panesLoaded` first (indicator visible, no busy skeletons); replacing a target mid-drag loses the drop under CI throttling.
- Workspace height mode (#686, #3548): poll the stored v2 record with `expect.poll` until `layout.mode` and `layout.rows[].px` match; select it by the [workspace key and scope index rules](../../docs/contract/layout/12-08-panelworkspace.md#128-panelworkspace-decided-adr-0067-결정-391822). A narrow panel can still fix row px. Seed a `2x1` sheet to test stacking in a board cell.
- Sequential Tab loops use a generous cap (300) plus a reach assertion. On failure, first find the focus in the error-context snapshot (#356).

## Running and reporting

- Give `PLAYWRIGHT_BROWSERS_PATH` the same value for install and run, or every launch can fail on a missing revision (#608).
- Port taken: check the owner (`lsof -nP -iTCP:<port> -sTCP:LISTEN`, then `lsof -a -p <PID> -d cwd`), never kill another checkout's; pick another port.
- CI sharding (#666):
  - To reproduce one shard run `pnpm e2e --shard=2/8`; never put `--` before the argument (Playwright reads it as a file filter).
  - Re-measure the weights from a merged report when a spec grows or a new slow spec lands.
- Storybook table CI: `pnpm --filter @ap/platform-e2e run e2e:storybook`; output in `playwright-report-storybook/`. PR triggers: `.github/scripts/select-e2e.mjs`.

## Start-kit browser check (#1702)

- `playwright.kit.config.ts` drives `tests-kit/*.spec.ts` against an installed kit outside the repo; like other specs it imports no `@ap/*`, and the kit installs release tarballs only.
- Prepare: `pnpm sdk:pack --out <empty-directory>`, then `AP_SDK_KIT_DIR_FILE=<path-file> pnpm sdk:consumer-check <directory>`. The file then holds the retained installed kit directory: export it as `AP_SDK_KIT_DIR` and run `pnpm --filter @ap/platform-e2e exec playwright test --config playwright.kit.config.ts`. Remove the kit and tarball directory afterwards.
- The static job runs the workflow pin tests in `tests-kit/*.test.mjs`.
- This gate proves mock 통과 only. It does not prove a real-server assembly.

## Real-server contract E2E (#593)

CI's platform-app browser checks use the mock assembly. Run changed real-server specs with `e2e:real` before pushing. See [`real-server-checklist.md`](../../docs/integration/real-server-checklist.md) for coverage and the flows unavailable on the real server.

- Use an isolated `platform_<name>` DB from `verify-db.sh`, `platform_app` and `platform_migrate` on port 5439, and core seed. Guard the URLs before any reset. SQL only for rate-limit cleanup and fixtures with no HTTP surface.
- Bridge coverage: register the expected GET before navigation, require 2xx, then assert loaded rows or an explicit empty state. Poll the authenticated usage-summary GET for persisted deltas.
- Worker-token tests use Node `fetch`, keep browser recording off and revoke tokens at teardown (Playwright writes failed request headers to its report). Keep catalog and queue fixtures isolated per test.

### Procedure

1. Prepare the env template and throwaway DB container. Read an existing `ops/platform-api/.env` and leave it; copy `.env.example` only when absent. `up` creates `platform-verify` on port 5439 (memory cap default 2g, `VERIFY_DB_MEMORY`) and migrates the template DB. Record whether this call created the container; one already running may be another session's.

   ```sh
   [ -f ops/platform-api/.env ] || cp ops/platform-api/.env.example ops/platform-api/.env
   export WAVE_STATE=/path/to/wave-scratch
   docker inspect platform-verify >/dev/null 2>&1 && CREATED_CONTAINER=0 || CREATED_CONTAINER=1
   bash ops/platform-api/conductor/scripts/verify-db.sh up
   ```

2. Create a named throwaway DB: the helper clones `platform_<name>`, writes `$WAVE_STATE/env.verify.<name>` and migrates it. Load that env, then set the core workspace ID and ports.

   ```sh
   bash ops/platform-api/conductor/scripts/verify-db.sh create 593-real
   set -a
   . "$WAVE_STATE/env.verify.593-real"
   set +a
   export WORKSPACE_ID=00000000-0000-0000-0000-000000000001
   export E2E_PORT=4290 E2E_REAL_BACKEND_PORT=3011
   ```

3. Build and run against the real production build. Drop the env file's `NODE_ENV=development` for the build.

   ```sh
   env -u NODE_ENV pnpm --filter @ap/platform-web run build:real-prod
   pnpm --filter @ap/platform-e2e run e2e:real
   ```

4. Clean up right after the run, whatever the result: drop the named DB; `down` the container only if this run created it (`CREATED_CONTAINER=1`).

   ```sh
   bash ops/platform-api/conductor/scripts/verify-db.sh drop 593-real
   [ "$CREATED_CONTAINER" = 1 ] && bash ops/platform-api/conductor/scripts/verify-db.sh down
   ```
