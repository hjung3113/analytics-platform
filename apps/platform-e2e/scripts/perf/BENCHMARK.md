# Action-speed benchmark — rules and reasons (#4443)

Owning guide: [AGENTS.md](../../AGENTS.md). Design §7. Every benchmark change must keep each rule below true, because the benchmark is decision-grade only while all of them hold.

## Rules

- Every number in a benchmark record must come from the pure function `analyze(recording, action)` over one immutable Chromium trace, because mixing live page snapshots with separate collectors produces clock-skew and poll-moment drift. Host load and recorder metadata belong in `record.meta`, not alongside analyzer values.

- Every metric passes through the single `clip(window, item)` rule (spans intersect, instants satisfy `start < ts <= end`, missing start/end lifetimes are clipped and counted as `unknownStart` / `pendingAtEnd`; an unknown-start lifetime with only post-cutoff evidence is discarded). Keep the tail, head, and additivity tests green so boundary bugs fail immediately.

- Process isolation (design §7, L2): the supervisor's import graph contains no Playwright (shared classifiers live in dependency-free modules) so a missing or broken browser dependency cannot bypass guarded startup and reporting. The supervisor enforces one deadline per worker call (`open`, `attempt`, `close`, contract `scenario`) and validates every operation reply against its schema, failing malformed or missing payloads as protocol errors so invalid replies cannot produce metric-less successes or skip teardown. Any non-reply (deadline, exit, error, protocol) records the ledger gap and ends the segment via kill procedure K before any progress or report I/O, so a timed-out segment can never receive a later clean close or lose foreign-request evidence. K maintains continuous browser process-group ownership from launch through pre-open exit (via the launcher handshake), requires a bounded successful process inventory, verifies every live member of owned groups without killing recycled PGIDs, and treats OS zombies as dead (Linux `/proc/<pid>/stat` state `Z`/`X`, macOS `ps -o stat=`) so healthy teardown succeeds without a container reaper. Both CLIs keep `SIGINT`/`SIGTERM`/`SIGHUP` handlers registered until K and final output finish, exiting with the signal's code and a named cause. After a verified K, measure continues in a new worker up to the dead-segment cap. Worker code uses plain `await`, native Playwright timeouts, and between-poll `StopTimeout` checks with no timer-race wrappers or stale-snapshot fallback.

- `analyze` throws `IncompleteRecording` when any precondition fails (data loss, missing `ap:rec`/`ap:t0`/`ap:stop`/`ap:done`/`ap:closed`, short pre-input or quiet margin, missing or late `Commit`, `ap:first` paint outside the window, or a continuous recording with no frame gaps); every successful record carries a finite primary metric and never substitutes a fallback value.

- Unit-test fixtures under `scripts/perf/fixtures/` are recorded from real Chromium on synthetic pages and modified only by named transforms (`shift`, `drop`, `truncate`, `append`), never hand-shaped.

- Compute the origin verdict once from the single `OriginLedger` after kill procedure K is verified (design §7, L4/L6), write it into both `results.json` and `results.md`, and set the exit code from that same object. A segment that ended without a `close` reply appends a ledger `gap` so `origin.ok` is false (killed attempts carry `origin.ok: null` and are not retried). Preserve any setup, recording, or analysis exception through finalization so an aborted or empty benchmark always records the failure and exits non-zero. Claimed foreign entries fail the attempt and block retry; retried attempts stay in `results.json` with `superseded: true`.

- Label approximate diagnostics (`shift(!ri) ≈`, `mock ≈`, `net ≈`, `kb / req ≈`, `dl ≈`, and sampled `React ≈` / `chart engine ≈` / `other script ≈` profile splits) with `≈` in reports; `shift` (all shifts) is decision-grade, and no decision rule may read diagnostics.

- The guarded launch runs the binary Playwright selects by default (`chromium-headless-shell`): `guardedLaunchOptions` routes `chromium.launch()` through `launch-browser.sh`, and a wrapper that named another binary would make overhead and trace checks compare different browsers. `launch.live.mjs` fails on any difference; it launches a real browser, so CI runs it in the E2E shard job (Playwright image), never in Platform static. The resolver takes the revision directory nearest the executable, so a cache root that itself contains `chromium-<number>` resolves correctly (`record.test.mjs`).

- Guard Playwright/Chromium bumps with `node apps/platform-e2e/scripts/perf/trace-contract.mjs` at CPU 1× and 6× (CPU 1× runs in the E2E CI job on shard 1), and run an A/A comparison with trace overhead measured whenever changing collection or analysis.

- The CPU throttle is in force only while an action runs: `recordAction` sets the run's rate before the action's first step and parks a warm page at rate 1 when it ends, because Chromium keeps a throttled renderer busy (most of a core) even while its page is idle, and idle warm pages would add CPU contention to the measured action. A warm context that cannot be parked (the page no longer answers a body or screenshot read, or the reset fails or does not reply within its time bound) is closed instead, so a hung reset cannot replace the action's own outcome with an attempt timeout.

- First and repeat opens (`open.*.first`, `open.*.repeat`) run on a page Playwright does not own (`raw-page.mjs`), on mock and production builds alike, and nothing may send `Runtime.enable` to it. Playwright enables the DevTools `Runtime` domain on every page it owns, and with it V8 parses the start module a second time inside the measured window, which no user pays for. `launch.live.mjs` fails when the domain is on. Playwright still drives every other action, so in-app opens and all other actions keep that tool share.

- First and repeat opens are not comparable with in-app opens, nor with a first or repeat open recorded before `raw-page.mjs` existed: those values contain the tool share. A run states its conditions (`conditions` in `results.json`, the header of `results.md`); compare two results only when both state the same ones.

- A first visit runs on the `--net` line: `10mbit` (default), `lan` or `none`, defined once in `conditions.mjs` with the viewport and the locale. A repeat open has no limit: its hashed files come from the cache, but the HTML revalidates and a production build's session request is not cached, so those two run without the line's delay.

- A production site runs first and repeat opens only; any other selected action is refused before a worker starts, because no data stands behind the screens. The harness serves the signed-in session with every permission the snapshot declares and every menu's primary one, and answers any other `/api/` or `/auth/` path with a plain 404 after the same `--server-ms`, so the final screen is the menu's frame with its data requests refused, not a screen with data. A detail screen whose heading comes from data never shows it there and fails with a stop timeout. The build kind is read from the dist directory (only a non-mock build contains `menu-declarations.snapshot.json`); `--build name=kind` states what the caller expects and fails on a difference. What the loaded app asks for is the evidence of its build, on both page kinds: a site taken for a mock build that asks for the server session, or one taken for a production build that never does, fails the attempt, so the wrong build is never timed. A dist built with a base path is not supported.

- The page's DevTools transport (`raw-page.mjs`) has timers only for commands that carry a limit of their own; it drops their late replies, and every other wait is a between-poll deadline or the supervisor's. A page crash or a lost session rejects every open command and the wait for the trace's end, so an attempt ends with that reason.

- The error list of a first or repeat open is narrower than Playwright's: Chromium's log errors for the whole attempt, but uncaught errors, unhandled rejections and `console.error` only from the last document, and only while it still answers. Errors inside workers and the details of cross-origin script errors are not seen. Requests made inside a web worker of a first or repeat open are not in the origin ledger (no shipped screen starts a worker while it opens; Excel export does, on demand).

- The app states its own facts (`platform:dock-gesture`, `chart-range`, `dock-layout`) as marks only on a page that asked before the app loaded; `installProbe` asks on both page kinds. Read them as the owner of the fact words them: `edited` is an edit handed out; `rangeDrawn` is a draw applied, not a presented frame.

- Whether an edit was taken is read from one isolated drag: `gesture` says `edited`, and `layouts` counts the drawing that followed. `layouts` counts every shown drawing of the window and names no gesture. `layouts: null` beside `edited` says only that the recording holds no qualifying drawing, so alone it does not prove that the edit was refused.

- `layouts` and `layoutCorrected` count the drawings of a dock that were shown: a main-thread compositor `Commit` followed before that dock's next drawing and before `ap:stop`. That is not proof of a presented frame. A drawing replaced before any `Commit` was never shown, and its successor takes over its `first`.

- The observation fields read `[t0, ap:stop]` through the same `clip` rule, because a gesture settles and a layout is corrected after W ends; every other metric keeps W.

- `gesture`, `rangeDrawn`, `layouts` and `layoutCorrected` are `null` when the recording holds no such mark (for the last two: no shown drawing) from t0 to `ap:stop`, never 0 or `false`, because a build without the marks must not look clean. No decision rule reads them.

- Compare builds with `compare.mjs` over one run of three sites: main, a second copy of the same main build, and the trial. A median difference `inside` the largest same-build difference is no larger than what two identical builds showed in that run, which does not prove zero change; `outside` is a difference to explain, not a failure. Use five rounds or more: with fewer, two identical builds can fall outside by chance. It exits non-zero only when samples cannot be compared (missing or failed sample, failed run or origin check, `--profile`, different run conditions).

- The same-build spread is a maximum over the rounds, so one disturbed round can set it and adding rounds never narrows it. Beside `inside`, read the median difference, in how many rounds the trial was higher (from the raw pairs), and the recorded host load. A spread as large as the change being looked for cannot rule that change out: two copies of one main build have differed by more than 1 s in a repeat open of HW Time at CPU 6×.

## Files

- `conditions.mjs`: viewport, locale, `--net` lines and the stated run conditions. `raw-page.mjs`: the page of first and repeat opens and its state table. `serve.mjs`: static server, build kind, production session.

- `record.mjs` (`guardedLaunchOptions`, `defaultChromiumExecutable`), `launch-browser.sh`: guarded browser launch.
- `launch.live.mjs`: C15 binary check, `Runtime` check and crash teardown of the open page (real browser). `record.test.mjs`: C18 resolver paths, the warm-context throttle and the open page, no browser.
- `compare.mjs`: trial against main within the same-build spread.
- `analyze.mjs`, `measure.mjs`, `trace-contract.mjs`, `supervise.mjs`, `origin.mjs`: analyzer, benchmark, trace contract, supervisor, ledger.
