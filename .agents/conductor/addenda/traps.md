# Traps (read when writing a brief or when the topic comes up)

Append new traps at the end, one bullet each: the symptom, then what to do. No dates or stories. When a path changes, fix or delete its stale line.

- Worker setup pitfalls (new worktree install, pnpm 11, CSS selector CI, captures, mock registration): [`docs/agents/operations.md`](../../../docs/agents/operations.md).
- ADR numbers follow the one procedure in [`docs/AGENTS.md`](../../../docs/AGENTS.md); recheck `origin/main`'s `docs/adr` before ship, because a reservation does not stop another session.
- If `gh pr merge` rejects a merge by recommending `--auto`, check `gh pr view <n> --json state` before deleting the remote branch: deleting it closes the PR. Merge commands: `references/lane-merge.md`.
- Resolve `addenda/` paths from `$CONDUCTOR`, not the repository root.
- A task with no issue number cannot use `launch-worker.py` (`--issue` needs digits). Create the worktree with `orca worktree create --setup skip`, install, write TASK, use the shared runner.
- Do not edit source in a worktree while host root tests or E2E run there (Vite HMR causes spurious E2E failures), and never run a host check in a worktree a fix worker is editing.
- Put "Do not read the clipboard" at the start of UX review briefs: `navigator.clipboard.readText()` hands the Ego Lite task space to the user. Judge link copying from the success toast and the address bar.
- Include a `?variant=` value in menu `pageKeys`, or the previous variant stays visible.
- IA and menu-structure prototype captures: capture each space rail section (the sidebar shows only the selected section's menus) and clear that origin's localStorage and sessionStorage before each variant.
- Wait out the 200ms fade-in of popovers and menus before a capture; an intermediate frame looks like a transparency defect.
- Do not close slice or wave Epics during release cleanup; close only issues named by a PR body's `Closes`.
- For a second stage in a new worktree reuse `.review/W-<n>-REPORT.md` and `<!-- W-<n>-DONE -->`.
- Do not switch branches in a checkout where `ship-pr.sh` runs, especially `$MAIN`; ship from a `git worktree add` for that branch, or concurrent branch creation includes unmerged commits.
- UX reviews on the real server (`dev:real` + issue DB): name a Context-capable screen and a persona that can open it in the brief. Seed personas (Mock User, Mock Admin) have no analytics-space access, so the analysis menu shows "이 메뉴에 대한 권한이 없습니다"; the operations console's "변경 감사" has Context. "로그아웃" is inactive: switch users by selecting again at `/auth/login`.
- The real-server assembly cannot show the zero-space home (log-dev space needs only `platform:view`); verify it with the home unit test and do not request a "zero-space persona".
- If observed behavior differs from an assertion, compare the brief and contracts (06, ADR) before weakening the assertion; if they conflict, fix the code to match the contract.
- Verify release and tag state with `gh release list` and `git fetch --tags`; local tags may be stale.
- A `site/scripts/shots.mjs` capture of asynchronously loaded content waits for that content in its own preparation step; `go()`'s `aria-busy` wait does not.
- A delayed timer can run after a test in CI and call an API missing from jsdom, so vitest exits 1 after all tests pass. When stubbing a global absent from jsdom, leave the stub installed if there was no original; treat CI `Unhandled Errors` as failures.
- In briefs for code that rewrites URL keys, state each key's type. Do not prescribe `String(previous[key]) === value ? previous[key] : value`; reuse a previous value only after `previous[key] !== undefined &&`.
- To review another persona beside a reviewer on `dev:real`, open the same Vite server at `http://[::1]:5186`; cookies are host-specific, so the reviewer's `localhost` login is unaffected.
- Before accepting worker results, compare `git status --short | wc -l` with the report's changed-file count, and check `git diff --numstat` for files outside the task list (formatter churn). Briefs for files in the residual Biome scope (documentation roots, ops) say "`biome check --write <changed file paths>` — never a directory or `.`". `apps/platform-api`, `packages/feature/screens`, `packages/feature/shared` and `packages/feature/screens/src/ui` take their package `lint` (ESLint), never Biome.
- Briefs never tell workers to `git fetch`/`git show`; put every input file (prototype source, approved screenshots, captures) under the worktree's `.review/` before dispatch.
- `worker-wait.sh` can report `failed` while a codex browser worker is still mid-task. Read the terminal screen before closing it; closing kills the run.
- Codex workers under workspace-write cannot edit `.agents/` files. The conductor applies those edits before dispatch and keeps them out of the worker brief; preserve host edits on resume (conductor-engine#153, open).
- Gate a commit on the checks' exit status (`ok=1; pnpm lint || ok=0; …; [ $ok = 1 ] && git commit …`), never on `grep` of output or `(cmd && echo OK || echo FAIL); git commit`. A round that adds or edits tests also runs the package `typecheck`.
- Integration files share the unauthenticated per-IP rate-limit bucket (50/min). A suite that logs in clears `core.rate_limits where key like '127.0.0.%'` before its first `loginAs`.
- Rehearsing compose-based ops scripts (`scripts/backup/*`, `upgrade.sh`) on a disposable project: put `RELEASE_POSTGRES_VOLUME` / `RELEASE_MINIO_VOLUME` in that project's env file; without them compose falls back to the pinned production volume names.
- Workers, prototype agents and lanes never stop shared containers (`platform-verify` on 5439): a stopped one breaks every lane's verify DB. Recover with `verify-db.sh up` and recreate the DBs in use.
- If bundled Playwright Chromium will not launch, run E2E on installed Chrome with a throwaway config in `apps/platform-e2e`: `import base from './playwright.config'; export default { ...base, use: { ...base.use, channel: 'chrome' } };`, then `E2E_PORT=<port> pnpm exec playwright test -c <that file> <specs>`, and trash the file afterwards.
- `ship-pr.sh` stopping on a GraphQL 503/504: the PR may already exist. Check `gh pr view`, wait for its checks, then merge per `references/lane-merge.md`.
- Pass `worker-wait.sh --state` the exact state file of the worker you launched, never a `W-<n>*.json` glob: an older sibling state (`W-<n>-CAP.json`) matches first and the lane waits on a finished worker while the live one ends unseen.
- Retargeting a stacked PR's base to `main` does not start CI (zero checks, so the merge wait stalls). After a retarget, run `gh pr update-branch <n>` to start it (#1777).
- Run `tier.sh` only on the committed branch: a dirty tree under-reports the tier. Judge `ship-pr.sh` by its exit code and final JSON, never through a pipe such as `| tail`.
