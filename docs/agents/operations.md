# Agent Operations Reference

Operational traps and workarounds, not rules. Work rules are in the root `AGENTS.md`; open work is in [`.planning/README.md`](../../.planning/README.md). Workflow: the global `issue-wave-conductor` skill plus [`PROFILE.md`](../../.agents/conductor/PROFILE.md); worker rules reach workers as `.review/00-IMPL-RULES.md` from [`addenda/`](../../.agents/conductor/addenda/).

## Worker (Codex) Sandbox

Workers launched with `codex … -s workspace-write` cannot use the network, write `.git` outside the worktree, open ports, or write `.agents/`. The coordinator commits, runs Playwright and servers, edits `.agents/`, and provides issue text as a file such as `.review/<n>-issue.md`.

- Assign workers only `pnpm --config.verify-deps-before-run=false --filter <pkg> run <script>`. Delete `.pnpm-store/` if a worker creates it.
- Worker-authored E2E tests often fail on a first run (missing mock values, primitive defaults, Radix behavior). Run only the new describe: `cd apps/platform-e2e && pnpm exec playwright test -g "<describe name>"`.
- Give the ADR format in the spec with an English example to copy ([`docs/adr/README.md`](../adr/README.md)).
- Reviewers start through `worker-launch.sh --role`, not by hand. GitHub status a reviewer needs goes into `.review/` as a snapshot.

## Memory (16 GB Machine)

- Vitest caps come from env vars in `~/.zshenv` (and `workerops.py`); they must stay in `turbo.json` `globalPassThroughEnv`. Without the caps a run starts 9 jsdom workers (~19 GiB); with them `--maxWorkers` is ignored, and after `--` it becomes a file filter.
- Root `pnpm test` already runs two packages at once (`"concurrency": "2"`). Do not add `--concurrency`.
- Workers run package-scoped checks only; root checks are the coordinator's.
- After a worker exit or Orca restart, find orphaned vitest processes (parent PID 1): `pgrep -fl vitest`, `lsof -a -p <pid> -d cwd`.
- Stop only your own checks (job ID, `$!`, or a PID whose cwd is your worktree). Never `pkill -f "turbo run"`.
- Never `pkill -f <pattern>` (or `pgrep -f | xargs kill`) from an agent shell: the pattern also matches the command line of the shell that runs it, so the shell kills itself (exit 144). Find the PID with `pgrep -fl <pattern>` and check its cwd, then `kill <pid>`.

## New Worktrees and pnpm

- `orca worktree create --setup run|skip` does not install → `pnpm install --frozen-lockfile --config.optimistic-repeat-install=false`. Close the default shell tab.
- With pnpm 11, a change only in `pnpm-workspace.yaml` (or `patchedDependencies`/`overrides`) makes `pnpm install` print `Already up to date` → rerun with `--config.optimistic-repeat-install=false`; if still stale, delete `node_modules/.pnpm-workspace-state-v1.json`.
- After merging `main` into a branch, a leftover `node_modules/.pnpm-workspace-state-v1.json` lets `pnpm install` skip a dependency the merge added (an importer stays `{}` in `pnpm-lock.yaml`), and a local `--frozen-lockfile` still passes while CI fails every job. Delete that file, regenerate with `CI=true pnpm install --lockfile-only`, and check the importer entry before pushing.
- Feature packages share the root workspace, lockfile and all four root tasks. The uncached ops lint leaf needs committed history and `FEATURE_LINT_BASE` (default `origin/main`) and fails without that base. Do not use `--only`: it clears dependency hashes, so the local cache cannot match CI.
- `pnpm docs:links` fails in a worktree without `node_modules`; run its three scripts directly: `node .github/scripts/check-doc-links.mjs`, `node .github/scripts/check-doc-code-paths.mjs`, `node .github/scripts/check-adr-topics.mjs`. Both checkers read only what git tracks: `git add -N` a new file (a linked document, or a code file a document names in backticks) or it is reported missing.
- Before moving a package, check `patchedDependencies` and floating-version dependencies; keep resolution aligned with `pnpm-lock.yaml`.

## macOS Shell (zsh and BSD)

Shared list: rule 8 of the global worker rules.

- zsh does not split an unquoted variable: `${T:+--terminal $T}` is one word → use an array or `$( [ -n "$T" ] && echo --terminal "$T" )`; to loop over commands use `eval "$c"`. Pass a function to Playwright `page.evaluate` as a string: `` `(${fn})()` ``.
- If a hook blocks one command in a multi-command call, the whole call does not run; rerun the rest.

## Git and PRs

- No hand-run force-push or rebase of a pushed branch; to pull main into it by hand, use `git merge origin/main`. The one exception is the ship path (`ship-pr.sh`, the engine skill's `references/lane-merge.md`), which rebases and pushes with `--force-with-lease` under a session's merge grant.
- Parallel PRs conflict in `06`, `DESIGN.md`, the i18n dictionary and E2E helpers; merge them one at a time.
- Removing an intended CSS class fails CSS selector CI: add the PR label `css-removal-ok` and a reason comment (adding the label re-evaluates).
- `apps/platform-web/src/style.css` imports `tailwindcss` without sources, so Tailwind scans Markdown under `apps/platform-web/` and class-like strings in tests (`'row-1'` becomes `.row-1`). Deleting such a document can fail selector comparison with "removed", and utility-shaped test IDs fail it with "added". Confirm with `git grep` that the class is absent from source, then add `css-removal-ok`. Moving source code can fail it the same way; confirm the classes belong only to the moved code.
- Squashing a branch: `git reset --soft $(git merge-base HEAD origin/main)`, never `reset --soft origin/main` (worktrees share `origin/*`; another fetch can make a commit that reverts merged PRs). After committing, `git diff origin/main --stat` shows only this PR's files.
- Root `pnpm lint` includes the `ops/platform-api` Biome gate (`scripts/gates/fe-biome-gate.mjs`), which checks only files committed since `origin/main`: run root lint after committing, or a format error passes locally and fails `Platform static` in CI. Fix with `pnpm exec biome format --write <file>` from `ops/platform-api` (its config); a bare `biome` reformats the whole file with defaults.
- A comment line starting with `// eslint-disable…` is parsed as a directive and errors without a rule name; do not start a line with it.
- `Closes #n` can lag: check once after merge and close manually. A review bot may not review a new commit again.
- CI wait procedure: [`traps.md`](../../.agents/conductor/addenda/traps.md) (`gh pr checks --watch` exits early on queued runs).
- CI Turbo cache uses `.turbo/cache` (key `turbo-<os>-node26.7.0-<static|test>-<sha>`). Only pushes to `main` save it. Tasks that consume files outside their package need those inputs in their Turbo dependency graph or as `$TURBO_ROOT$` inputs in `turbo.json`. Otherwise a stale cache can return a false green. CI runs `.github/scripts/check-turbo-cross-reads.mjs` on the `test` and `typecheck` graphs to check static relative imports and re-exports. It also checks literal file and directory paths in tests against the `test` graph. A test can mark paths that are only names with `// turbo-cross-reads: names-only — <reason>`. The script header describes the limits of the scan. `.github/scripts/check-ci-lists.test.mjs` checks that Turbo inputs match tracked files and that CI names standalone Node tests and script self-tests.

## Browser Checks and Captures

- Check changes to feature screens (`packages/feature/**`, `platform/**`) on the real server using the [isolated feature preview](../../.agents/conductor/addenda/lens-ux.md#browser-evidence) to exercise API permissions and stored data.
- Browser control is `ego-browser`; on failure (`ego-browser nodejs -e 'console.log(1)'`) say you substitute `apps/platform-e2e` Playwright.
- Capture scripts live under `apps/platform-e2e` (so `@playwright/test` resolves) and are deleted when finished.
- One dev-server port per worktree: `pnpm exec vite --host 127.0.0.1 --port 517x --strictPort`. Mock E2E uses 4190 for v1 (`E2E_PORT`), 4194 for state (`E2E_STATE_PORT`) and 4198 for the grants fixture (`E2E_GRANTS_PORT`). The SDK kit uses 4192 (`E2E_KIT_PORT`). Base-path previews use 4191 (`E2E_BASE_PATH_PORT`) and 4193 (`E2E_BASE_PATH_STATE_PORT`). The mock config starts its servers with `--strictPort` and waits for the address Vite prints, so a taken port fails the run instead of testing another run's server. The base-path and SDK kit configs also use `--strictPort`, but probe a URL with `reuseExistingServer: false`. If a port is already in use, pick another port (PROFILE §Lanes) and leave the other process running.
- Mock state is in memory: reselect the DevTools response scenario on each page open. The role is `localStorage platform:role`.
- Real-server previews (`pnpm --filter @ap/platform-api run dev` + `dev:real`): set `HOST=127.0.0.1` in the worktree's `ops/platform-api/.env` first (`.env.example` binds `0.0.0.0`, the file wins over an exported `HOST`, and `AUTH_PROVIDER=mock` would accept LAN logins). Confirm with `lsof -nP -iTCP:3011 -sTCP:LISTEN` showing `127.0.0.1:3011`.

Frequent capture URLs:

| What to inspect | URL or condition |
| --- | --- |
| Productivity KPI | `kpi=cycleTime` (or `occupancy`, `dwell`, `throughput`) |
| Compare | Productivity cycle-time detail (disabled in the overview manifest) |
| Access directory | As an administrator, `/admin/roles?v=1&focus=engineer` |
| Detail panel | `/equipment?v=1&scopeId=MEM&focus=PHOTO0103` |
| Equipment Maker mock values | AMX / ASM / LRC / TEL |

## Generator and Mock Registration

- Changing `tooling/gen-menu`: run `node tooling/gen-menu/scripts/probe.ts` on a clean tree.
- The mock registry is only `apps/platform-web/src/dev/mock-assembly.tsx` (`MOCK_ENDPOINTS`). Add sample values to `src/__tests__/query/server-conformance.test.ts` `PARAMS` for each endpoint that declares params; tests fail otherwise.

## Tests That Fail Only Under Load

- Root `pnpm test` failing with `Unable to find role …` only under Turbo parallelism, while the file passes alone: suspect the 1000 ms default of the first `findBy*`. Apply CPU load (`while :; do :; done` in `ncpu×2` background processes), run the file 8–16 times, count failures, and compare before/after the fix and against the original code under the same load; check each sibling file the same way. Stop load with `pkill`. For `*.compact-action.test.tsx` use `{ timeout: 8000 }` on the first `findByRole` (#434, #437).
- Turbo `test` stops the remaining tasks after the first failure: a failed root run has not checked the rest or `build`; rerun from the beginning.
- A lane host that runs other test runs (load average 10–40 on 16 cores) fails specs that pass in CI because the waits are sized for a free runner (#2129, #2150). Two measured causes: (1) a lazy chunk's first load in a vitest file (the real rich editor: tiptap and ProseMirror transform) takes several seconds, longer than the 1000 ms default of `waitFor`/`findBy*`; `packages/feature/screens/src/test/setup.ts` sets `asyncUtilTimeout` to 10 s, and 12 of 12 editor tests then pass. (2) A Vite dev server (`E2E_DEV_SERVER=1`, the real-server and capture servers) compiles each lazy chunk on its first request; a cold server needed 1 to 3.3 minutes for one screen, so locally `playwright.config.ts` raises the test timeout to 240 s and `expect` to 60 s (CI keeps 30 s and 5 s, so the gate does not change). A passing rerun of the one spec alone with those waits is a hint that the host was the cause, not proof: compare under equal load before and after, and run it several times, before you call a failure environmental (an intermittent application race also passes some runs).
