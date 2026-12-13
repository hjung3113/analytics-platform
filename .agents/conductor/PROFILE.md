Workers read the sections named in their brief. Reviewers read their lens and report in Korean. The lead reads [lead.md](lead.md) and §§Flow, Size and path, Owner gates and questions.

# Conductor profile — analytics-platform

Overrides for the global `issue-wave-conductor` skill. Root `AGENTS.md` wins on conflict. Settings: [conductor.json](conductor.json). `$ENGINE` is the skill's scripts directory, and `$LANES` is its `lanes/` directory.

## Flow

- Squash to `main` from `feat/<n>-<slug>`; briefs in `$AP_MAIN/.review/wave/`.
- Run Mac and desktop lanes by the engine's `references/lanes-lane.md` (lane) and `references/lanes-lead.md` (lead). Each lane starts at most two workers including reviewers, on `capacity.sh` `start=yes`. The same worker fixes findings. Lanes own PR splits, size, rounds and rewrites within task scope. A reachable defect already on main gets its own issue and, for a redesign, a written plan and plan review.
- Send the lead actionable messages using `lane-send.sh`. Routine progress stays in `board.py`. Lead reporting and rotation: [lead.md](lead.md) §Lead duties.
- Lanes merge their own PRs by `references/lane-merge.md` and report `병합`. The lead merges release-docs and [Bot PRs](lead.md#lead-duties) and checks screen captures. Batch ready PRs with a red-main precheck on each. After release-docs merges, wait for its main run to start before the next merge.
- On red main stop merges and read `Main batch failure summary`. If it lacks tests or the base SHA, read failed job logs and `git log <last green SHA>..<run SHA>`. Retry infrastructure failures or known flakes once. Rank suspect PRs by failing spec, dependency or module. Revert the top suspect via `--main-fix`. If green, its lane fixes and reopens it. Otherwise reapply it and revert the next suspect.

## Size and path

The engine's `references/lanes.md` defines tiers. `tier.sh` reads `lanes.tier_full_regex`. Bundles may close several same-area issues, one commit per issue. Main fixes, shared paths (`lanes.shared_paths_regex`) and issues waiting for an owner prototype pick each ship alone.

**Draft PR at the first review.** Use the engine's `references/ship.md` §Draft PR from the first review so the guard counts fix pushes.

**Review rounds.** Two rounds, the second on the fix diff. Before round three or a blocked rewrite retry, follow the [advisor procedure](addenda/lens-quality.md#advisor).

Escalate after a block (`impl` → `impl-complex` → `impl-complex-sol`); the advisor re-judges at the top.

**Mechanical caps** (CI job `PR guard`, details in the header of [pr-guard.mjs](../../.github/scripts/pr-guard.mjs)).

- Size, 400 changed lines or 40 files. The guard prints the missing `Size:` line.
- Rounds, three pushes without an answer and advisor review before code review round three. The guard prints missing `Round cap:` and `Advisor:` lines.
- Tests, changed or removed tests need a decision and added tests need mutation proof. The guard prints missing `바꾼 시험:` and `변이 증명:` lines.
- Review, a non-light PR needs a passing review at a PR commit. The guard prints the missing `Review:` line.
- Scope, closed issues belong to an open release spec's `## 범위`. The guard names misses and exemptions.
- Docs and intent follow the [PR template](../../.github/pull_request_template.md). The guard prints missing `고친 문서:` and incomplete headings. After editing the body, rerun the failed guard.

**Owner labels.** Apply `owner-ok:*` after the owner’s yes to that PR’s `질문 #n`. The owner or lead applies it. The lead quotes the yes in **Decisions**. Under 2026-12-10 delegation, the lead may apply `owner-ok:scope` and `owner-ok:size` to fixes, finishing work or prerequisites of capabilities already in use. Record `lead — 위임: <reason>` in **Decisions**. New capabilities require a PR-specific yes.

**Doc terms.** Review new domain nouns in light PRs with [terms mode](addenda/lens-docs.md). Bundle same-domain design PRs opened that day. Review plans changing 06, package boundaries or SDK public API with `review-quality`.

## Lanes

[Request classification](lead.md#request-classification). Same area and host: second lane uses port +50.

| Label | Owns | Main paths | E2E port |
| --- | --- | --- | --- |
| `lane:sdk` | Public package contracts and parts, analysis workspace, SDK quality | `packages/sdk/*`, `tooling/sdk/`, `docs/contract/`, `docs/integration/sdk-*` | 4190 |
| `lane:platform` | App assembly, mock/real adapters, server conformance, sample menus, in-house rollout | `apps/platform-web`, `packages/host/`, `menus/*`, platform app menus outside feature bridges | 4590 |
| `lane:arch` | Refactors, folder structure, glossary, boundary lint, CI, doc structure | `tooling/{eslint,gen-menu,tsconfig,css-selectors}`, `.github/workflows`, `docs/INDEX.md`, `docs/AGENTS.md`, `GLOSSARY.md` | 4690 |
| `lane:features` | Platform feature screens and core-server feature domains | `apps/platform-api`, `packages/feature/*`, `ops/platform-api`, feature menus and bridges in `platform/`, feature docs | 4390 |
| `lane:ev` | equipment-visualization, AP side: EV packages, Studio, EV docs | `packages/eqv/*`, `tools` space, host-module fixtures, `docs/design/features/equipment-visualization/`, `docs/adr/history/eqv/` (frozen), `.agents/skills/reference-to-semantic-topview` | 4490 |
| `lane:site` | Intro site | `site/` | 4790 |
| `lane:ops` | Conductor profile, agent assets, owner-requested reports | `.agents/` (not this file), `docs/agents/` | 4990 |
| lead | Assignment, conflicts, release, board | `.planning/`, release notes, this file | 4890 |

## Owner gates and questions

Owner gates are the menu look gate, root `AGENTS.md` §UI tests A/B, 06 contract changes, 3+ new menu screens, a new hierarchy or term, and additions to release scope.

**Menu look gate.** Changing which panels appear, what sits above a chart or where legends, notes and options appear, or changing density, is the owner's decision. Bring 2–3 variants as one Artifact (`?variant=` prototypes, annotated captures or sketches) and implement the owner's pick. SDK pieces follow their own contract and the menu declares the use.

- Send one `질문 #n` with options and a recommendation. Track it in `board.py`. Only the owner answers or picks. Continue independent work.
- Quote firm decisions verbatim. Ask before putting extensions, compatibility paths or other changes in a brief. Visual options and captures follow the [UX lens](addenda/lens-ux.md).
- Use the [work issue template](../../.github/ISSUE_TEMPLATE/work.md) for decided content. Set `ready-for-human` only on handover without an answer. Record choices among alternatives in ADRs.

## Heavy steps

`heavy.lock` covers root test/build, `probe.ts`, screen integration and full local E2E for CI failure reproduction. Narrow E2E and package checks take no lock.

## Complexity

Route to `impl-complex` (full tier) for a Kernel contract plus consumers, 3+ packages, permission, Scope, URL security or data-leak changes, and state/ordering changes (query lifecycle, history, page keys).

## Launch

- Use `references/lanes.md` §Machine resources. Parallel issues have disjoint files. Visual decisions use `impl-complex-sol` at high effort for the visual work only.
- Feature work uses `launch-worker.py <n> <slug> feature` and the shared verify server on 5439. [Worker DB rules](addenda/impl-rules-feature.md)
- The conductor recreates its issue DB for the full migration gate. One run owns an issue DB at a time. Drop your own DB after merge. Only the lead stops the shared container, when all feature work and previews end. Preserve the active-database guard in `verify-db.sh down`.

## Verify

1. Run changed-package lint, typecheck and tests. Public SDK changes also check dependents from the SDK guide.
2. Run `bash $LANES/verify-root.sh --light <log-dir>` (lint and typecheck). Root tests and build stay in CI.
3. In `apps/platform-e2e`, run changed and brief Impact describes with `pnpm exec playwright test -g "A|B"`.
4. Menu manifest or `menus.ts` changes: `node tooling/gen-menu/scripts/probe.ts`.
5. Feature or CI changes: run `bash ops/platform-api/scripts/ci/gate.sh static-extra` and unit gates root test misses. Backend PRs use `PLATFORM_API_ENV_FILE="${ISSUE_DB_ENV:?}" pnpm --filter @ap/platform-api test:integration`, with `ISSUE_DB_ENV` set to the absolute `$WAVE_STATE/env.verify.<n>` path. `gate.sh integration` truncates its source DB. Migration PRs use the full gate on the recreated issue DB.
6. Run `python3 $ENGINE/worker-hygiene.py <worktree>`.
7. Public SDK API changes: build, inspect `pnpm sdk:api --report`, run `pnpm sdk:test` and validate the fragment with `pnpm sdk:changelog --check`. CSS removals require `css-removal-ok` and a rerun.
8. Before push run `pnpm pr:check --body-file <path>` with the expected title and labels when different from local defaults. The [pre-push hook](../../.githooks/pre-push) guards committed diffs offline. Set `PR_BODY_FILE` to check the intended body during push. Push ready PRs one at a time, waiting for each PR's CI.
9. Fix rounds repeat affected steps 1–3, screen gates, hygiene and step 7 if its inputs changed. Skip builds and probes with unchanged inputs. Push the whole round once without rebasing. Rebase only when GitHub reports a conflict or ship exits 25, then repeat fix checks. Final head needs hygiene.

## Browser evidence

[Preview and capture procedure](addenda/lens-ux.md#browser-evidence)

## Review

- `review-plan.py` provides tier, permission flags and `ux=required` for the slice screen walk-through. Light skips code review and permission changes are full. The plan's `guides` list opens every reviewer task as **Read first**.
- **Fix history.** Report counts and titles from [hotspots.json](hotspots.json). Hotspots raise the tier to at least small and override the small path conditions.
- `ship-pr.sh` runs `ship-check.sh` on full merges and exits 28 without a complete review record. Return a missing or malformed `Guides read:` line to the reviewer. Re-run review-final on the head when an older report predates the gate.
- **Keep-test.** Put a `Rule proposal:` in `## Invariants` only if breaking it leaves the changed package’s tests green (cross-package, cross-repo, main-only, real-server, visual or operation-order checks). Otherwise put the reason in the test title or a short comment. Use the [checker](../../.github/scripts/check-doc-code-paths.mjs)'s rule format and byte caps.
- [Review rules](addenda/review-rules.md) govern guide citations, permission, data leaks and real-server evidence.
- Screen PRs use review-final and [lead screen check](lead.md#screen-check). Apply [consistency rules](addenda/prototype-consistency.md) to every screen. A review-doc `conflict` blocks dependent implementation until the owner answers.
- **Impact** in every brief names consumers, docs and regression tests or E2E describes.

## Review lens: UX

[UX checklist](addenda/lens-ux.md)

## Review lens: docs

[Terms and release audits](addenda/lens-docs.md)

## Review lens: quality

[Quality checklist](addenda/lens-quality.md)

## Pre-go-live

[PR, main, slice and go-live checks](addenda/lens-quality.md#pre-go-live)

## Fold scope

A PR's only extra paths are its changed consumer's menu or platform source and the i18n dictionary.

## Deferrals

Finish reachable found work in the current release, with its own PR when it exceeds the task. An unreachable path is a note in the review report. This repo rule overrides the engine's cut line. Record each item the owner or a release leaves out as one row in [backlog](../../.planning/backlog.md) with its reason and reopen condition, and link it from the PR body or release spec.

## Slice close

Lead only: [lead.md §Slice close](lead.md#slice-close).

## Tools

Lane tools live in `$LANES`. Use `trash` for temporary files. ADR reservations follow [docs/AGENTS.md](../../docs/AGENTS.md).

## Traps

[traps.md](addenda/traps.md) covers brief writing and conductor operations.
