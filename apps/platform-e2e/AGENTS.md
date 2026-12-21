# apps/platform-e2e — automated platform contract checks (E2E)

Boots the assembled app (`apps/platform-web`, mock adapter) in a browser and checks the platform contract (#44), never menu-screen requirements. Menu screens are only windows onto the contract.

## What is checked

- Prove that a check really guards the contract by breaking the Kernel guard on purpose and seeing it fail (PR body "mutation check"). Do the same when you fix or add a check.
- **Known gap:** server-side menu-permission denial is checked by the mock-server unit test (`packages/host/mock-server/src/__tests__/menu-permission.test.ts`). The client route gate renders first, so the UI cannot show a server denial; the "direct URL denied" check observes the client gate. Space-entry denial (§9.1) has the same gap: E2E observes the `RouteOutlet` client gate.

## Rules

- Drive the app through the UI with no `@ap/*` imports. Use `./origin-guard` for `test` and `expect`; attach a listener yourself to any context opened via `browser.newContext()`.
- Selectors use roles and accessible names (Korean UI); update them when copy changes.
- Attach evidence screenshots with `evidence(page, testInfo, name)` at the moment the contract is visible (right after a transition).
- Only width-dependent contracts (ADR-0013 detail slot, ADR-0015 Context bar) use `setViewportSize` (1280, 1920, …) in their `test`.
- `layout="fill"` pages (cycle time) start with the head collapsed (#680). Before touching head controls (page filters, chip row) call `expandPageHead(page)` from `tests/support.ts`; clear the account-owned head key from `browserPreferenceKey` in `tests/support.ts` before load when it must not persist.
- Fixed-URL `page` must be inside the real range for that filter combination (#314: `page=2` on a table filtered to 1 row fails).
- A new page starts at `about:blank`, so `history.length` is not 1. Assert replace as "one Back leaves the app (`about:blank`)".
- Reproduce local-pass/CI-fail with CPU throttling (`Emulation.setCPUThrottlingRate` 8) and compare with main.
- For temporary captures, see [Operations](../../docs/agents/operations.md).

### Action-speed benchmark (`scripts/perf/`)

- Every number in a benchmark record must come from the pure function `analyze(recording, action)` over one immutable Chromium trace, because mixing live page snapshots with separate collectors produces clock-skew and poll-moment drift. Host load and recorder metadata belong in `record.meta`, not alongside analyzer values.
- Every metric passes through the single `clip(window, item)` rule (spans intersect, instants satisfy `start < ts <= end`, missing start/end lifetimes are clipped and counted as `unknownStart` / `pendingAtEnd`; an unknown-start lifetime with only post-cutoff evidence is discarded). Keep the tail, head, and additivity tests green so boundary bugs fail immediately.
- Process isolation (design §7, L2): the supervisor's import graph contains no Playwright (shared classifiers live in dependency-free modules) so a missing or broken browser dependency cannot bypass guarded startup and reporting. The supervisor enforces one deadline per worker call (`open`, `attempt`, `close`, contract `scenario`) and validates every operation reply against its schema, failing malformed or missing payloads as protocol errors so invalid replies cannot produce metric-less successes or skip teardown. Any non-reply (deadline, exit, error, protocol) records the ledger gap and ends the segment via kill procedure K before any progress or report I/O, so a timed-out segment can never receive a later clean close or lose foreign-request evidence. K maintains continuous browser process-group ownership from launch through pre-open exit (via the launcher handshake), requires a bounded successful process inventory, verifies every live member of owned groups without killing recycled PGIDs, and treats OS zombies as dead (Linux `/proc/<pid>/stat` state `Z`/`X`, macOS `ps -o stat=`) so healthy teardown succeeds without a container reaper. Both CLIs keep `SIGINT`/`SIGTERM`/`SIGHUP` handlers registered until K and final output finish, exiting with the signal's code and a named cause. After a verified K, measure continues in a new worker up to the dead-segment cap. Worker code uses plain `await`, native Playwright timeouts, and between-poll `StopTimeout` checks with no timer-race wrappers or stale-snapshot fallback.
- `analyze` throws `IncompleteRecording` when any precondition fails (data loss, missing `ap:rec`/`ap:t0`/`ap:stop`/`ap:done`/`ap:closed`, short pre-input or quiet margin, missing or late `Commit`, `ap:first` paint outside the window, or a continuous recording with no frame gaps); every successful record carries a finite primary metric and never substitutes a fallback value.
- Unit-test fixtures under `scripts/perf/fixtures/` are recorded from real Chromium on synthetic pages and modified only by named transforms (`shift`, `drop`, `truncate`, `append`), never hand-shaped.
- Compute the origin verdict once from the single `OriginLedger` after kill procedure K is verified (design §7, L4/L6), write it into both `results.json` and `results.md`, and set the exit code from that same object. A segment that ended without a `close` reply appends a ledger `gap` so `origin.ok` is false (killed attempts carry `origin.ok: null` and are not retried). Preserve any setup, recording, or analysis exception through finalization so an aborted or empty benchmark always records the failure and exits non-zero. Claimed foreign entries fail the attempt and block retry; retried attempts stay in `results.json` with `superseded: true`.
- Label approximate diagnostics (`shift(!ri) ≈`, `mock ≈`, `net ≈`, `kb / req ≈`, `dl ≈`, and sampled `React ≈` / `chart engine ≈` / `other script ≈` profile splits) with `≈` in reports; `shift` (all shifts) is decision-grade, and no decision rule may read diagnostics.
- Guard Playwright/Chromium bumps with `node apps/platform-e2e/scripts/perf/trace-contract.mjs` at CPU 1× and 6× (CPU 1× runs in the E2E CI job on shard 1), and run an A/A comparison with trace overhead measured whenever changing collection or analysis.

### Wheel and drag checks (#700, #705)

- A wheel goes to the nearest scroll container under the pointer. To observe outer scroll, first create a container with scroll room (inject height into `#platform-main`) and assert which element moved.
- A `has:` locator matches inside the outer element, so start it with a relative selector.
- Compare zoom on the stable horizontal-axis tick strip at the same pointer position, not on the whole plot (hover tooltips mix in).
- Before continuing after scrolling a table to the end, wait until row height is stable (two equal reads on consecutive `expect.poll` iterations, never a fixed sleep).
- To drag after zoom: move the pointer to an empty spot over the figure first, wheel-zoom (a pointer outside the figure does not zoom), drag with press → several move steps → release, then compare the tick strip at the same spot.
- Drag-and-drop: use press → several move steps → release. Wait for `panesLoaded` first (indicator visible, no busy skeletons); replacing a target during the drag loses the drop under CI throttling.
- Workspace height mode (#686, #3548). Poll the stored v2 record with `expect.poll` until `layout.mode` and `layout.rows[].px` match. Follow the [workspace key and scope index rules](../../docs/contract/layout/12-08-panelworkspace.md#128-panelworkspace-decided-adr-0067-결정-391822) to select the record. A narrow panel can still fix row px. Seed a `2x1` sheet when testing stacking in a board cell so it has room.
- Sequential Tab loops use a generous cap (300) plus a reach assertion. On failure, read the error-context snapshot for the focus position first (#356).

## Running and reporting

- If you set `PLAYWRIGHT_BROWSERS_PATH`, give the same value to install and run. Never reuse an old browser folder from another path: a folder lacking the revision the current Playwright wants fails every test at browser launch (#608).
- If the port is taken, find the PID with `lsof -nP -iTCP:<port> -sTCP:LISTEN`, check ownership with `lsof -a -p <PID> -d cwd`, and never kill another checkout's server; pick another port.
- CI sharding (#666):
  - To reproduce one shard run `pnpm e2e --shard=2/8`; never put `--` before the argument (Playwright reads it as a file filter).
  - Re-measure the weights from a merged report when a spec grows or a new slow spec lands.
- Storybook table CI: `pnpm --filter @ap/platform-e2e run e2e:storybook`. HTML and screenshots go to `playwright-report-storybook/`. See `.github/scripts/select-e2e.mjs` for PR triggers.

## Start-kit browser check (#1702)

- `playwright.kit.config.ts` drives `tests-kit/*.spec.ts` against an installed kit outside the repository. Like the other specs, it imports no `@ap/*`; the kit installs release tarballs only.
- Prepare with `pnpm sdk:pack --out <empty-directory>`, then `AP_SDK_KIT_DIR_FILE=<path-file> pnpm sdk:consumer-check <directory>`. On success the file contains the installed kit directory, which is retained for the browser run. Export that path as `AP_SDK_KIT_DIR`, then run `pnpm --filter @ap/platform-e2e exec playwright test --config playwright.kit.config.ts`. Remove the retained kit and tarball directory when finished.
- The static job runs the workflow pin tests in `tests-kit/*.test.mjs`.
- This gate proves mock 통과 only. It does not prove a real-server assembly.

## Real-server contract E2E (#593)

CI's platform-app browser checks use the mock assembly. Run changed real-server specs with `e2e:real` before pushing. See [`real-server-checklist.md`](../../docs/integration/real-server-checklist.md) for coverage and the flows unavailable on the real server.

- Use an isolated `platform_<name>` DB from `verify-db.sh`, with `platform_app` and `platform_migrate` on port 5439. Use core seed. Guard the URLs before any reset. Use SQL only for rate-limit cleanup and fixtures with no HTTP surface.
- For bridge coverage, register the expected GET before navigation, require 2xx, then assert loaded rows or an explicit empty state. Poll the authenticated usage-summary GET for persisted deltas.
- Worker-token tests use Node `fetch`, keep browser recording off and revoke tokens at teardown. Playwright writes failed request headers to its report. Keep the catalog and queue fixtures isolated per test.

### Procedure

1. Prepare the local env template and the throwaway DB container. Read an existing `ops/platform-api/.env` and leave it; copy `.env.example` only when absent. `up` creates the `platform-verify` container on port 5439 (memory cap default 2g, adjust with `VERIFY_DB_MEMORY`) and migrates the template DB. Record whether this call created the container. Use a container that was already running (possibly another session's).

   ```sh
   [ -f ops/platform-api/.env ] || cp ops/platform-api/.env.example ops/platform-api/.env
   export WAVE_STATE=/path/to/wave-scratch
   docker inspect platform-verify >/dev/null 2>&1 && CREATED_CONTAINER=0 || CREATED_CONTAINER=1
   bash ops/platform-api/conductor/scripts/verify-db.sh up
   ```

2. Create a named throwaway DB. The helper clones `platform_<name>`, writes `$WAVE_STATE/env.verify.<name>` and migrates that DB. Load the generated env, then set the core workspace ID and ports.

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

4. Clean up as soon as the run ends, whatever the result: drop the named DB, and `down` the container only if this run created it (`CREATED_CONTAINER=1`).

   ```sh
   bash ops/platform-api/conductor/scripts/verify-db.sh drop 593-real
   [ "$CREATED_CONTAINER" = 1 ] && bash ops/platform-api/conductor/scripts/verify-db.sh down
   ```
