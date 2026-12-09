Workers read the sections their brief names (SKILL §0 full read does not apply; this profile wins). The lead reads [`lead.md`](lead.md) plus §Flow, §Size and path and §Owner gates and questions here. Reviewers read only their lens section. Review reports are in Korean.

# Conductor profile — analytics-platform

Repository-specific settings for the global `issue-wave-conductor` skill; root `AGENTS.md` wins on conflict. `$ENGINE` = `~/.agents/skills/issue-wave-conductor/scripts`, `$LANES` = `$ENGINE/lanes`. Settings: [`conductor.json`](conductor.json).

## Flow

- Base is `main`. Squash merge. Branch name is `feat/<n>-<slug>`. `$MAIN` = `AP_MAIN`. `WAVE_BRIEFS` = `$AP_MAIN/.review/wave/`.
- **Lanes on two hosts.** Lane sessions run on the Mac and the desktop host, one per area of the release scope, by the engine's `references/lanes-multisession.md`; the lead assigns issues, answers questions and releases. A lane runs at most 2 workers at once (reviewers included) and starts one only when `capacity.sh` on its host says `start=yes`; a newly paired host follows the engine's remote ramp. The same worker fixes its own review findings. The lane decides the PR split, size, review rounds and any rewrite of the work it was given, writes the `Size:` and `Round cap:` lines itself. A PR does only its task. A defect that was already on `main` is filed as its own issue, not fixed in the PR. When the work would carry the PR past its task, the lane stops instead of fixing as it goes: a fresh research pass, a written plan with one review, then a new PR that takes the new defects with it. Reason for the scope rule: fixes made the moment they are found fill the PR with patches, and each one opens the next finding. Reason for the hosts: the second host adds capacity only when work runs there, and per-host limits keep either machine from saturating.
- **Lane messages:** a lane messages the lead only through `lane-send.sh` (engine `references/lanes-multisession.md` §Lane session step 3), which refuses any other kind and wakes the lead only for a question, a block, red `main`, rotation or an actionable wait; there is no kind for plain progress (a worker started, a review round passed, CI running), which stays in `board.py`. Reason: every lead turn re-reads the lead's whole context, measured 120k–230k tokens per turn.
- **Batch merges.** Each lane merges its own PRs by the engine's `references/lane-merge.md` and reports `병합` (after the lead's screen check for a screen PR, [`lead.md`](lead.md) §Screen check); the lead merges only bot PRs and the release-docs PR. Ready PRs merge back to back, without waiting for `main` CI between them; `merge-precheck` still stops every merge while the latest completed `main` run is red. CI lets a running `main` run finish and keeps only the newest pending one, so a batch gets one or two runs and the last one tests the whole batch. Reason: PR CI runs only what a PR changed, so full E2E and integration run first on `main`, and waiting for green after each merge added about 14 minutes per merge. Merges never wait for a release tag; the tag SHA is the release-docs PR's merge commit ([`lead.md`](lead.md) §Slice close).
- **Release-docs merge:** merge nothing else until the `main` run of the release-docs merge commit has started (`in_progress`). Reason: a later merge cancels a pending run, and the tag needs that SHA's own green run.
- **Red `main` after a batch:** merges stop (the precheck blocks them) until `main` is green again. Handle each failing test on its own.
  1. Read the run's `Main batch failure summary`: the PRs merged since the last green SHA and the failing tests. When it names no test or no baseline, read the failed jobs' logs and `git log <last green SHA>..<run SHA>`.
  2. A failure in no batch PR's area (runner network, registry, a known flake): rerun the failed jobs once.
  3. Rank the candidates: the batch PRs whose diff touches the failing test's spec, package, the packages it depends on, or the server module. Revert the top candidate in a `--main-fix` PR and read that run.
  4. The failure is gone: that PR is the culprit and goes back to its lane, which reopens it with the fix. The failure stays: the PR was not the cause, so the next fix PR re-applies it (revert the revert) and reverts the next candidate.

## Size and path

Tiers (`tier.sh` decides): the global `issue-wave-conductor` skill's `references/lanes.md` §Size and path. Full-tier paths are `lanes.tier_full_regex`. AP specifics:

- **PR cap:** aim for at most 400 lines and 40 files per PR; going over is the lane's call, recorded as `Size: lane — <reason>`. Reason: review rounds grow with PR size.
- **Draft PR at the first review:** the lead opens the PR as a draft (`ship-pr.sh … --draft --no-rebase`, engine `references/ship.md` §Draft PR from the first review) at the commit the first review reads, pushes every fix round to it, and marks it ready only to merge. Reason: fix rounds that ran before the PR opened never reached the PR guard's round count.
- **Review rounds:** at most two code-review rounds; the second covers only the fix diff. A third round starts only after the `advisor` role has judged the PR: the lane pauses the PR, the advisor reads the reviews and the code and writes a report with its verdict (rebuild, refactor or continue), the root cause and, for a rebuild or refactor, the design, its invariants and test criteria; the lane then makes its call (rewrite, revert, split or a fix) from that report, written in the PR body before the fix. When findings keep coming from earlier fixes or from older code the change interacts with, the default is rewrite, not another narrow fix: stop the fix rounds, redesign that part from a written plan (one `review-quality` plan review), keep every existing test as the spec without changing an assertion, prove each new test fails on the fault it guards (a mutation), and review the whole rewritten module. Prefer a rebuild of the part over a refactor of the patched code. Each time a PR is blocked again (a major after round two, or after a rewrite), the `advisor` role first judges how to solve it (rebuild or refactor, the design, its invariants and test criteria) and writes that judgment as a report; the advisor never implements. The next attempt then runs one tier higher on the implementer ladder (`impl` → `impl-complex` → `impl-complex-sol`) from that judgment; past the top tier, the advisor re-judges the design instead. The lane records the tier, the advisor report and the reason in the PR body. Do not shrink a rewrite because it looks hard. A commit that fixes round-2 findings (title `리뷰 2회차`) needs a `Round cap: <lane|lead|owner> — …` line and an `Advisor: <report>.md — <REBUILD|REFACTOR|CONTINUE>` line in the PR body; `PR guard` fails without them. Reason: findings after round two came from the fixes themselves, and narrow patches on code that keeps failing cost more rounds than a clean rebuild with the tests kept.
- **Real server first:** permission and feature work attaches one real-server capture before the first review; the review task names its path, and a permission or feature review without one returns `CHANGES` ([`addenda/review-rules.md`](addenda/review-rules.md)). Reason: the mock and the real server answer differently on denial.
- **Docs line in every PR body (#2284):** each PR body carries one line at the line start, `고친 문서: <owner documents changed>` or `고친 문서: 없음 — <why none was needed>`. Reason: a body without it cannot tell "no document needed changing" from "forgot the document". The PR guard's `docs` row fails a PR without the line (a template placeholder left as is counts as none); it checks only PRs created after #3135 merged, so PRs already open keep passing. Moved or deleted files: `pnpm docs:links` fails on any living document that still names the old path in backticks, also one this PR did not touch.
- **PR body sections (#3745):** the body follows `.github/pull_request_template.md`: `## 왜` (the user-visible problem, why now), `## 무엇을 바꿨나`, `## 먼저 볼 곳 · 위험한 곳`, `## 일부러 안 한 것` (`없음` is an answer), `## Decisions`, `## 검증`, each filled; the guard lines sit in the template as comments to fill when they apply. Reviewers read `왜`, `먼저 볼 곳` and `일부러 안 한 것` first ([`addenda/review-rules.md`](addenda/review-rules.md) «Intent»). The release-docs PR's release notes have fixed parts too ([`lead.md`](lead.md) §Release spec). The PR guard's `sections` and `release notes` rows check them for PRs created after `INTENT_FROM_PR` merged; until the constant is set one `intent` row says they are off. Reason: a body without the intent and the risky spots sends the reviewer and the lead to rebuild them from the diff.
- **Mechanical caps (CI job `PR guard`; rules in the header of `.github/scripts/pr-guard.mjs`):** size (400 lines / 40 files; passed by a `Size: <lane|lead|owner> — <reason>` line in the PR body or the owner label `owner-ok:size`); rounds (the fourth push of a branch, or any commit titled as a fix for review round 2 or later, needs a `Round cap: <lane|lead|owner> — <rewrite | revert | split | fix | 질문 #n>` line in the PR body, written only after that choice; a fix commit for round 2 or later also needs `Advisor: <report>.md — <REBUILD|REFACTOR|CONTINUE>`); scope (every closed issue is in the `## 범위` of an open release spec on `main`, one whose `v<semver>` tag does not exist yet, so two overlapping releases both pass; owner label `owner-ok:scope`, also for a PR that adds numbers there; a PR whose only changed file is `tooling/sdk/previous-bundle.json`, the SDK upgrade-gate pin after a tag, is exempt and the guard row says so, owner 2026-12-07). For PRs created after `INTENT_FROM_PR` merged (#3746; until it is set one `intent` row says these are off), besides `sections` and `release notes` above: review (a PR that `tier.sh` would call non-light, that is a non-test, non-`.md` change under `lanes.tier_full_regex`, needs `Review: <role> <PASS|PASS-WITH-NITS|CHANGES-REQUIRED> @<sha>` naming a commit of the PR; several lines may stand, one must be PASS or PASS-WITH-NITS); tests (an edited, removed or changed-and-renamed test file needs `바꾼 시험: <file — decision that changed>`, an added one `변이 증명: <what was broken → which test failed>`, the merge criteria of the engine's `references/lane-merge.md`); rule (a fix PR, title `fix(`/`fix:`/`Revert` or one closing a `bug` issue, needs `규칙: <rule IDs added or changed>` or `규칙: 없음 — <reason>`). A `Revert` title needs no review or tests line (it restores reviewed, tested code); a `dependabot[bot]` PR needs no sections, review or tests line (the bot rewrites its body). These lines guard against forgetting, not forgery. Body lines (`Size:`, `Round cap:`, `Advisor:`, `고친 문서:`, `Review:`, `바꾼 시험:`, `변이 증명:`, `규칙:`, at the line start) are read when CI runs: after editing the body, rerun the failed `PR guard` job. An `owner-ok:*` label goes on only with the owner's yes to that PR's `질문 #n`: the owner applies it, or the lead applies it after that yes and quotes it in the PR body under **Decisions**. Standing delegation (owner 2026-12-10): the lead applies `owner-ok:scope` and `owner-ok:size` itself, without a `질문 #n`, for fixes, finishing work and prerequisites of functions already in use, and writes the reason under **Decisions** (`lead — 위임: <reason>`); a wholly new capability still needs the owner's yes. The guard prints who applied one. Reason: a limit that only lives in text gets waived, and waiting for the owner to type the label stalled approved PRs.

- **Domain-noun docs (`review-doc` terms):** a light PR that adds domain nouns under `docs/design/**`, a new ADR, `docs/product/**`, a new API contract file or `GLOSSARY.md` gets one `review-doc` terms run (persona `doc-steward`). Design PRs of the same domain opened the same day share one run. Skip it when the changed lines add no bold term outside the glossary, no new enum/table/capability name and no new menu label. Reason: a term caught before code avoids a migration to rename it.
- **Bundles:** one PR may close several same-area issues, one commit per issue. Never bundled: a `main` fix, a shared-path change (`lanes.shared_paths_regex`), an issue waiting on an owner prototype decision. Reason: a PR's fixed cost (a CI run, a review, a merge turn) outweighed its diff.
- **Plan review:** the `review-quality` plan review applies when a brief changes 06 contracts, package boundaries or `sdk:api`. Owning docs follow [`docs/AGENTS.md`](../../docs/AGENTS.md).

## Lanes

Each lane session owns one area of the table. Request classification ([`lead.md`](lead.md)) picks the area, and the lane's workers use its E2E port. Two lanes in one area on one host use the port +50.

| Label | Owns | Main paths | E2E port |
| --- | --- | --- | --- |
| `lane:sdk` | Public package contracts and parts, analysis workspace, SDK quality | `packages/sdk/*`, `tooling/sdk/`, `docs/contract/`, `docs/integration/sdk-*` | 4190 |
| `lane:platform` | App assembly, mock/real adapters, server conformance, sample menus, in-house rollout | `apps/platform-web`, `packages/host/` (release unit 2), `menus/*`, `platform/{admin,home,improvement-items,my-activity,notice-voc}` (not screen bridge consumers) | 4590 |
| `lane:arch` | Refactors, folder structure, glossary, boundary lint, CI, doc structure | `tooling/{eslint,gen-menu,tsconfig,css-selectors}`, `.github/workflows`, `docs/INDEX.md`, `docs/AGENTS.md`, `GLOSSARY.md` | 4690 |
| `lane:features` | Platform feature screens and core-server feature domains | `apps/platform-api`, `packages/feature/screens`, `packages/feature-{shared,ui}`, `packages/feature/bridge`, `ops/platform-api`, `platform/{access,dashboard,voc,findings,tasks,integration,surveys,systems,feature-admin}`, feature bridges in `platform/{home,my-activity,notice-voc}`; `docs/{product/features,architecture/platform-api,design/features,user-guide/features}` | 4390 |
| `lane:ev` | equipment-visualization, AP side: EV packages, Studio, EV docs | `packages/eqv/*`, `tools` space, host-module fixtures, `docs/design/features/equipment-visualization/`, `docs/adr/history/eqv/` (frozen), `.agents/skills/reference-to-semantic-topview` | 4490 |
| `lane:site` | Intro site | `site/` | 4790 |
| `lane:ops` | Conductor profile, agent assets, owner-requested reports | `.agents/` (not this file), `docs/agents/` | 4990 |
| lead | Assignment, conflicts, release, board | `.planning/`, release notes, this file | 4890 |

## Owner gates and questions

This is the repo's one home for owner questions; other files point here. Owner gates: the menu look gate below, root `AGENTS.md` §UI tests A and B, 06 contract changes, 3+ new menu screens, a new hierarchy or term, and any addition to the release scope.

**Menu look gate.** How a menu screen presents its information (which panels, what shows above a chart, where legends, notes and options sit, how dense it is) is the owner's taste, not a general rule. Before implementing such a change, the lead brings 2–3 variants (`?variant=` prototypes, or annotated captures or sketches when that is enough) as one Artifact and sends `질문 #n`; it implements only the chosen one. SDK pieces stay under the usual rules: the general piece and its default ship as decided, and the menu declares which level it uses. Reason: SDK pieces are general, but each menu follows the taste of whoever builds it.

- A decision only the owner can make goes to the owner as `질문 #n`, with the options and a recommendation; work on other items continues. Nothing that depends on the answer is implemented first.
- A firm owner decision is applied as stated. No lead, lane or worker adds its own extension, compatibility path, safety net or hardening on top of it, not even as a "reversible lead call"; if one seems needed, it goes to the owner as `질문 #n` with a recommendation before it enters a brief. Briefs quote the decision verbatim. Reason: a migration path the lead added to an owner's "start fresh, no compatibility" decision produced most of the review findings across several rounds of one PR.
- Owner awake: the lead asks one numbered question, once. It does not repeat the question or re-attach it to later reports; the open question lives in `board.py`.
- Owner away: owner decisions wait for the owner. Work that does not depend on the answer continues. No agent or reviewer answers an owner question or picks a variant. Reason: the owner reversed choices agents made overnight.
- Issues are opened with `gh issue create --template "작업 이슈"` (`.github/ISSUE_TEMPLATE/work.md`); its checks are the rules below. Issues carry decided content only. Quote the owner's words as the decision; mark the lead's own text «제안:». A new axis, hierarchy or term gets one line checking it against `GLOSSARY.md`, the lead's own wording included. Reason: a hierarchy the lead wrote into an issue body shipped as if the owner had decided it.
- Add `ready-for-human` to the issue only when the session hands over without an answer. A decision chosen among real alternatives is recorded as an ADR in `docs/adr/`.

Reason: repeated questions cost hours of waiting.

## Heavy steps

`heavy.lock` also covers: Root `pnpm test` and `build`, `probe.ts`, screen integration, and a full local `pnpm e2e` (only to reproduce a CI failure). Narrowed E2E (`-g`) and package checks take no lock.

## Complexity

Route to `impl-complex` (always full) if any of these hold:
- A Kernel contract and its consumers change together, or 3+ packages change.
- Permissions, Scope, URL security boundaries (`safeReturnTo`, destination ID vs Context), or data-leak rules change.
- State or ordering logic changes: query lifecycle (cancel, generation, `ready` gate), history push/replace, page-key cleanup on Context change.

## Launch

- Capacity, slots and waiting: `references/lanes.md` §Machine resources. Run issues in parallel only when their files do not overlap; only §Heavy steps are serial.
- **Visual-judgment floor:** work that decides how a screen looks (layout, spacing, hierarchy, new component visuals, `?variant=` prototypes, screen-shape fix rounds, `site/` design) runs on role `impl-complex-sol` with `--effort high`. Plain coding stays on the routing default. Split an issue so only its visual part goes to that worker. Captures and non-visual fixes never use this role. Reason: lower models code fine but make the UI ugly.
- Feature issues (verify container: `verify-db.sh up` once): `launch-worker.py <n> <slug> feature` runs `scripts/feature-prepare.sh`, which fills `.env` and creates the issue DB on 5439; rules in `addenda/impl-rules-feature.md`. A branch that adds a migration recreates the DB (`verify-db.sh drop <n>`, then `create <n> --migrate-from <worktree>`) before integration tests. Drop your own DB after merge. Only the lead runs `verify-db.sh down`, when no lane has feature work or a preview left; the script refuses while any `platform_<name>` DB exists (`--force` only after checking each one is unused). Reason: the container is shared, so a `down` stops every other session's server and checks mid-run.

## Verify

Every step must exit 0 before commit.

1. Changed-package checks: each changed package's lint, typecheck and tests.
2. Root checks, every tier: `bash $LANES/verify-root.sh --light <log-dir>` (lint + typecheck). Root test and build are PR CI's, whatever `tier.sh` says for `verify`. Reason: package checks catch what root test and build would, and those hold `heavy.lock`.
3. E2E, when the diff touches app code: in `apps/platform-e2e`, run every describe the diff adds or changes, then the brief's Impact describes, with `pnpm exec playwright test -g "A|B"`. Never run full `pnpm e2e` locally, except to reproduce a CI failure. PR CI runs only the specs the PR changes (`.github/scripts/select-e2e.mjs`), so the Impact describes run only here before the merge; `main`-push CI runs every spec, and the weekly `full=true` run is the cold record ([`lead.md`](lead.md) §Slice close).
4. Menu manifests or `menus.ts` changed: `node tooling/gen-menu/scripts/probe.ts`.
5. Feature gates, when feature packages or `.github/workflows/ci.yml` change:
   - `bash ops/platform-api/scripts/ci/gate.sh static-extra`; `unit` only for suites the root test does not cover.
   - Integration: `PLATFORM_API_ENV_FILE=$WAVE_STATE/env.verify.<n> pnpm --filter @ap/platform-api test:integration`, not `gate.sh integration` (it truncates the source DB). PR CI runs only the server's tests without a database, so a server PR runs this locally before the push. A migration node runs the full suite on its recreated DB. One issue DB serves one run at a time: wait for the worker to end first.
6. Hygiene: `python3 $ENGINE/worker-hygiene.py <worktree>`.
7. Gates that run only in CI — run them locally when their inputs change:
   - Public SDK types or exports change → `pnpm build`, then `pnpm sdk:api --report` (read the diff; PR CI writes the same diff to its summary), `pnpm sdk:test`. Write the change as `packages/sdk/changes/<issue>.md` (`pnpm sdk:changelog --check`); never edit `packages/sdk/CHANGELOG.md` or run `sdk:api --update` in a PR. Reason: parallel PRs that each edited those two files conflicted on every rebase; the release folds them once.
   - A CSS rule is removed → add the `css-removal-ok` label and wait for the rerun before ship.
8. Before the push: `pnpm pr:check --body-file <PR body file>` (add `--labels owner-ok:scope` when the lead said the label comes, `--title` when the PR title is not the last commit's). It runs the test-location check and every PR guard row on the local diff (the `rule` row's bug label is CI's). The committed `.githooks/pre-push` runs `pr-guard --local --diff-only --head <sha>` for each pushed branch commit (tag and delete pushes skipped), plus the test-location check when that commit is HEAD: body rows «not checked» (the open PR's body may be older than the one `ship-pr.sh` sets after the push, or older than the rule); size, scope and a CI budget raise, which a body line or owner label can still answer, only warn; menu changelog, release notes, test location and a deleted or invalid CI budget fail. It reads no network, does nothing when `CI` is set or `node` is missing; `PR_BODY_FILE=<path> git push` also checks the body you are about to send. The root `prepare` script (`pnpm install`) sets `core.hooksPath` to `.githooks` only when it is unset and prints a note when you have your own. The escape is `git push --no-verify`; CI's `PR guard` decides. Reason: those two checks failing in CI cost a run and a push each.
9. When several PRs are ready, push them one at a time: push the next only when the previous PR's CI has finished. Reason: a PR takes up to 9 of the repo's 20 concurrent jobs, and the lanes share them.

- **Fix round:** steps 1–3 on what changed, affected screen gates, hygiene, and step 7 if its inputs changed. No build, full E2E or probe unless a build input changed. The whole round is one push of the branch as is (the engine's `ship-pr.sh --no-rebase`); never push a partial fix.
- **Rebase:** only when `merge-precheck` exits 3 or GitHub reports a conflict; then rerun the fix-round checks. Reason: squash merge under a non-strict ruleset needs no up-to-date branch, and each rebase costs a CI run and a turbo-cache miss.
- **Final head:** hygiene only.

## Browser evidence

- UX reviewers drive the previews themselves: `$ENGINE/app-preview.py start <checkout> --name <n>-branch` (baseline `<n>-main`). Stop the preview in the same turn and close the ego tabs (`references/lanes.md` §Machine resources).
- Browser control is `ego-browser`; if it is blocked, use a one-off Playwright capture from `apps/platform-e2e` and record the substitution in VERIFY.

## Review

- Plan: `python3 $ENGINE/review-plan.py <checkout>`. Light tier gets no reviewers. `flags.permission` always makes the PR full; `ux=required` marks the PR's screens for the slice walk-through (§Pre-go-live). The plan's `guides` list (every folder `AGENTS.md` above a changed file) opens each reviewer task as `Read first`.
- **Fix hotspots (#3747):** the plan's `hotspots` list names each changed file that at least four fix or revert commits touched in the 90 days before the last slice close ([`hotspots.json`](hotspots.json), written by `tooling/scripts/hotspots.mjs`). `tier.sh` never puts such a diff below `small` (`why=hot:<path>`; merge as it prints, verify by §Verify, §Small path conditions do not apply), and every reviewer task carries the list as `Fix history` (count and recent fix titles per file). Reason: about a third of the fixes landed outside the full paths, where a PR could pass with no reviewer, and a reviewer who does not know a file's fix history re-finds only what the diff shows.
- **Ship check (#3744):** every full-tier merge runs `bash $LANES/ship-check.sh <issue> <worktree>` first (engine `references/lane-merge.md` §Every path 2); it refuses a review-final report whose `Guides read:` line misses a planned guide. It applies to PRs whose review-final launched after #3744 merged; an earlier review shows `ship-check` exit 1 and the lane re-runs review-final on the head, never edits the report. A later review whose `Guides read:` line is only missing or malformed goes back to the same reviewer to complete that line (the reviewer reads any guide it skipped first), not to a new review round. Reason: two thirds of review tasks named no folder guide, so the folder's rules and failure history never reached the reviewer.
- **Guide rules:** a folder `AGENTS.md` keeps its invariants in `## Invariants`, at most 25 lines, read by implementers and reviewers alike; a bullet that starts with `- **<ID>**` is a rule ``- **<ID>** · `<repo path>` · <what must hold> · check: `<test path or command>` ``, the ID prefix is the folder's (`KRN-`, `CHT-`) and unique across the repo, rule plus reason without incident history; free-text bullets stay until rewritten as rules (#3748). A reviewer's `Rule proposal:` line becomes a rule in the same fix round. `pnpm docs:links` (`check-doc-code-paths.mjs`) fails a malformed rule, a duplicate ID, a missing path or check, or a section over 25 lines. Reason: an implementer who never sees the rule breaks it and costs a review round; a rule nobody can check, or whose guard test was renamed, decays silently.
- Screen PR reviewers: `review-final` only, plus the lead's pre-merge capture check ([`lead.md`](lead.md) §Screen check). `review-ux`, Impeccable and platform consistency run per slice on the changed screens (§Pre-go-live).
- Prototype consistency: every `?variant=` prototype passes [`addenda/prototype-consistency.md`](addenda/prototype-consistency.md) before the Artifact is sent. Its rules 1–2 apply to all screen work. Reason: the owner decides from that Artifact.
- Prototypes: offer 2–3 variants only when there are real placement alternatives; otherwise one variant plus the current screen. The implementer takes its own captures (before/after, prototype, real server); no separate capture worker. Reason: a capture worker adds a launch and a hand-off per round and sees the screen without the implementer's context. Follow-up checks, polish and fixes on a prototype are one fix round.
- `conflict` terms from `review-doc`: no dependent implementation node (screen copy, new table names) starts until the owner list is answered. Reason: a name that reaches schema or API contracts costs a migration to change.
- Siblings: each blocker or major finding lists its sibling sites (`addenda/review-rules.md` «Siblings»); the fix round fixes them all or files one follow-up issue for the rest. Reason: the class was wider than the diff each time.
- Every brief has an **Impact** section: consumers found with `rg`, docs that must change, regression risks with the test that catches each (name the E2E describes).

## Review lens: UX

- **Preview:** mock assembly only. Set the role in localStorage `platform:role` as a JSON string (`"admin"`). Pick loading, empty and error states in mock DevTools each time a page opens.
- **Viewport:** root `AGENTS.md` desktop scope: 1440×900, plus 1280 with a detail slot open.
- **References:** root `AGENTS.md`, `DESIGN.md`; `GLOSSARY.md` only to look up a term; `docs/contract/platform-ui-contract.md` (shell §7, detail slot §13, charts §16, status §19, cross-menu links §22, plus the issue's sections and ADRs); the owner-confirmed `?variant=` prototype — if the implementation differs, raise `owner-question`.
- **Checks:**
  - URL: refresh, back/forward and copied links give the same screen. Context bar changes keep or clear page values per 06 §6.4.
  - Keyboard: 06 §26.
  - Copy: Korean, existing i18n wording, `GLOSSARY.md` terms.
  - Visuals: 50px page header, tokens, `@ap/ui`/`@ap/components`.
- **Severity:** blocker = data from another Scope is visible. major = 06 violation.

## Review lens: docs

- **Authority:** `GLOSSARY.md` (bold entries, `_Avoid_`, Flagged Ambiguities); `docs/AGENTS.md` (status words, single ownership, no process history); `docs/agents/domain.md` (glossary changes); `docs/INDEX.md` (a new owner document needs a row).
- **Code names:** `apps/platform-api/src/db/schema/*`, `docs/architecture/platform-api/api/*`, menu manifests and i18n labels under `menus/*/*/src`, capability names.
- **`conflict` examples:** a menu's own "project" or "task" noun beside the glossary's 과제(Quest), Finding or Task; the Korean "워크스페이스" where the glossary bans it; "게시" where the glossary says 발행; a term that blurs a permission or security boundary.
- **Modes:** `terms` for a design PR (report path and PR number from the task file); `release-audit` follows [`addenda/doc-audit.md`](addenda/doc-audit.md).
- **Out of scope:** `site/`, `.agents/`, `docs/agents/`, `docs/*/history/`; link and anchor checks (`pnpm docs:links`); screen copy against the glossary (`review-ux` Copy).

## Review lens: quality

- **Scope:** `<last tag>...origin/main`.
- **References:** root and `packages/AGENTS.md` and the touched folders' `AGENTS.md`; `docs/integration/platform-packages.md` §3; 06 §24; `docs/AGENTS.md`.
- **Look for:** boundary leaks (Kernel, components or shell know about menus or mocks; reverse imports; menus using `@ap/*` internals; screen primitives outside `@ap/ui`; the frontend treated as the permission authority), wrong commonization, missing `$TURBO_ROOT$` turbo inputs, dead code (including `?variant=` leftovers), doc drift.
- **Depth (the `improve-codebase-architecture` lens, vocabulary from the `codebase-design` skill):** in the slice's hot spots, flag shallow modules (an interface nearly as complex as its implementation; the deletion test: deleting it would concentrate complexity, not just move it), concepts that need hops across many small modules, helpers extracted only for tests while the bugs sit in their callers (lost locality), and seams that leak. Classify these as follow-up unless they produce wrong behavior; an ADR is re-opened only when the friction is real. Reason: the skill itself is interactive (local HTML report, then a question to the owner), so the reviewer carries its questions, not the skill.
- **Release blocker:** only boundary, 06 or permission violations that produce wrong behavior or data.
- **Rounds:** the run ends at the first round with zero blocker and zero major findings. A further round only traces the finding types already found, by `rg` over the whole tree, and never re-reviews the diff from scratch. Reason: a reviewer that samples a different part each round never converges; the `pnpm quality:report` list fixes the sites and the types fix the question.
- **Input:** `pnpm dlx fallow@3.48.0 architecture` (import cycles) and `pnpm dlx fallow@3.48.0 dupes` (copy-paste), config `.fallowrc.json`. Report only cycles and clones the slice added or touched; the main baseline on 2026-11-26 was 48 cycles, 21 of them one permissions ↔ voc/tasks barrel knot (#3033). Not a CI gate; no fallow skill, MCP or hook (#3032).

## Pre-go-live

Until production (go-live date: owner, [#1931](https://github.com/hjung3113/analytics-platform/issues/1931)) these checks run per slice or once before go-live, not per PR. Reason: root `AGENTS.md` §Verification.

- **Stays per PR:** §Verify, PR CI (typecheck, lint, the changed packages' tests, the server's tests without a database when it changed, and only the E2E specs the PR changes, on as many shards as their estimated test time needs and at most three at a time (#3471); when the changed specs cannot be computed or the time estimate fails after they are known, the PR runs the full mock suite three shards at a time instead), `review-final` with the permission and data-leak rules, the red-`main` precheck, the lead's screen check.
- **Per `main` push:** every E2E spec (contract smoke included), backend integration, the SDK upgrade gate, backend images and the production assembly checks. A release tags only on a green `main`-push run of its SHA ([`lead.md`](lead.md) §Slice close step 3).
- **Per slice** ([`lead.md`](lead.md) §Slice close step 1): the screens of the slice's `ux=required` PRs get one `review-ux` walk-through, one Impeccable `critique` + `audit` (role `impl-complex-sol`, effort `high`, 1440×900, never the implementer) and the [`addenda/prototype-consistency.md`](addenda/prototype-consistency.md) checklist. When those screens include `packages/feature/*` screens, the walk-through task also gives a real-server preview (`ops/platform-api/conductor/scripts/app-preview.py start <checkout> --backend --seed`); reason: the mock shows feature screens only as «실서버 필요». A major or worse finding is fixed in the slice or gets a §Deferrals row.
- **Per slice, web-platform scan:** `env DISABLE_TELEMETRY=1 npx -y modern-web-guidance@1.0.0 legacy-scan .`; file each finding as an issue or mark it a false positive. Not in PR CI: many false positives, and it sends telemetry by default.
- **Pre-go-live pass,** once on the release candidate before the go-live tag: full cold CI (`full=true`); `e2e:real` on a seeded database; a real-server check of each state, request or response change since the last pass (`ops/platform-api/conductor/scripts/app-preview.py start <checkout> --backend --env $WAVE_STATE/env.verify.<n> --seed`); `review-quality` of the accumulated diff with the permission and data-leak lens; the per-slice walk-through over every screen changed since the last pass; and a sweep of `.planning/backlog.md` rows with a reopen condition.

## Fold scope

A PR may also touch, outside the issue diff, only the changed consumer's `menus/<space>/<group>/src/` or `platform/<feature>/src/` and the i18n dictionary.

## Deferrals

Every item not done now — an owner "not now", an accepted limit, a `major` or worse finding below the cut line — is recorded the same day as one row in [`.planning/backlog.md`](../../.planning/backlog.md) (item, reason, reopen condition), linked from the PR body under **Deferred**.

## Slice close

Lead only: [`lead.md`](lead.md) §Slice close (release order, tag rule, weekly cold run).

## Tools

Lane tools: `~/.agents/skills/issue-wave-conductor/scripts/lanes/` (`references/lanes.md`). Repo script: `bash tooling/scripts/next-adr.sh` (next ADR number; reservation rule in §Traps).

## Traps

[`addenda/traps.md`](addenda/traps.md): read it when you write a brief and when its topic comes up. Append new traps there, one bullet each. Next ADR number: `bash tooling/scripts/next-adr.sh`.
