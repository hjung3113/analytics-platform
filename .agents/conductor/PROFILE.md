# Conductor profile: analytics-platform

Root [AGENTS.md](../../AGENTS.md) wins on conflict. The lead also reads [lead.md](lead.md). Workers and reviewers use the applicable guides and lenses. Settings: [conductor.json](conductor.json).

## Flow

- A lane brief contains the goal and done condition: issue or outcome, acceptance, and only the fixed scope, owner decisions or risky invariants that change acceptance. Merge grant, host and Run settings are reusable lane metadata. The lane chooses order, verification, worker/model and work split. Note affected consumers or regressions when shared behavior is at risk.
- Use the engine's lane references and `references/lane-merge.md` for authorized squash merges to `main`. Lanes own their PRs, with independent review and exact-head CI as applicable. Report confirmed merges and actionable blockers by `lane-send.sh`; routine progress stays in `board.py`. The lead owns bot and release-docs merges and coordinates red main. Stop merges on red main so a bad base cannot invalidate later results.

## Size and path

Use tiers where they change review, verification or locking. Same-area issues can bundle, one commit per issue. Main fixes, configured shared paths and issues waiting for owner prototype decisions ship separately to keep merge and approval boundaries clear.

**Mechanical caps.** The [PR guard](../../.github/scripts/pr-guard.mjs) checks size (400 changed lines or 40 files, with exclusions), release scope and the [PR template](../../.github/pull_request_template.md) gates for intent, docs, tests, review and release notes. Use `Size:` to explain a larger diff. Run counts are telemetry, not reasons to block a merge.

**Owner labels and scope.** Apply `owner-ok:*` (such as `owner-ok:size`) only after the owner's yes to that PR's `질문 #n`; the owner or lead applies it and the lead quotes the yes in **Decisions**. Standing delegation allows the lead to apply `owner-ok:size` for fixes, finishing work or prerequisites of capabilities already in use; record `lead — 위임: <reason>` in **Decisions**. For scope, the release milestone on an issue (`v<major>.<minor>.<patch>`, open and untagged) is the approval. Only the lead sets or changes it, before or after the PR is opened. A new function needs the owner's word first, quoted in **Decisions**; standing delegation covers fixes, finishing work and prerequisites. After a milestone is set, `gh run rerun --job <guard job id>` reruns the guard and the job that collects it; `gh run rerun <run> --failed` also reruns every other failed job.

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

Owner gates cover menu presentation, root §UI A/B, platform UI contract (06) changes, three or more new menu screens, a new hierarchy or term, and release scope additions. The owner picks the menu look (panels, above-chart content, legend/note/option placement and density) from 2–3 variants in one Artifact, subject to root §UI exemptions and prototype requirements. The menu chooses how it uses SDK pieces within their contracts.

Send one actionable `질문 #n` with options and a recommendation; track it in `board.py` and continue independent work. Quote the owner's decision, capture it in the [issue](../../.github/ISSUE_TEMPLATE/work.md) or ADR and use `ready-for-human` only on handover without an answer. Ask before extending approved scope or adding compatibility paths.

## Heavy steps

Require `capacity.sh` `start=yes` and at most two workers per lane, including reviewers. Parallel issues must have disjoint files. Use the configured shared-path locks and `heavy.lock` for root test/build, `probe.ts`, screen integration and full local E2E reproduction so shared resources stay usable. Narrow E2E and package checks do not take the heavy lock.

## Launch

Feature launch uses `launch-worker.py <n> <slug> feature` and the [isolated issue DB rules](addenda/impl-rules-feature.md). One run owns an issue DB on port 5439 at a time; the lane drops only its own DB after merge. Only the lead stops the shared verify container, after all feature work and previews finish. Preserve the `verify-db.sh down` active-database guard.

## Verify

- Meet [required CI](#pre-go-live) on the exact shipped head. Use shared-cache changed-package checks and add targeted local proof for behavior CI cannot show. Rerun only invalidated evidence after a fix or rebase; keep final-head worktree hygiene and use `pnpm docs:links` for docs-only changes.
- Use the [feature verification guide](../../docs/agents/feature-implementation.md#verification) for additional static checks and DB-backed tests. Any reset or full migration gate uses the recreated issue DB from [Launch](#launch), never a dev or shared data DB.
- For public SDK changes, verify dependents and the API report, consumer SDK tests and changelog fragment (`pnpm sdk:api --report`, `pnpm sdk:test`, `pnpm sdk:changelog --check`). Intended CSS removals need `css-removal-ok` with a reason so the compatibility check can rerun.
- Before push, use `pnpm pr:check --body-file <path>` with the expected title and labels if they differ from defaults. The [pre-push hook](../../.githooks/pre-push) checks committed diffs offline; `PR_BODY_FILE` also checks the intended body.

## Browser evidence

See the [UX lens](addenda/lens-ux.md#browser-evidence) for isolated previews and reusable evidence.

## Review

- One independent review by default; a PASS ends it. Non-behavioral nits need delta verification, not a new full review. A reviewer independently closes named blockers on the affected diff, including compatibility, accessibility and contract defects. Recheck material behavior changes and invalidated proof, especially for permissions, data boundaries and state/races. Green CI or the author cannot clear a blocker.
- Genuine light work needs no code review. Public API, permissions, Scope, data boundaries, contract and state/ordering changes stay reviewed even if their paths or size look light; permissions use full tier. `review-plan.py` discovers **Read first** guides and risk flags. UX path hints prompt a check for visible impact, not another reviewer. [Fix history](hotspots.json) is a lookup for relevant prior defects, not a tier rule.
- Keep a passing `Review:` receipt that covers the candidate head where required. A PASS covers the head if it names the head or a pushed commit with identical changed paths, before/after contents, and modes. Review the pushed commit so CI can look it up. Get a verdict on the head when coverage cannot be verified. List verdicts oldest first. Only a later PASS that covers the head closes a recorded blocker. Review host runtime renames even if the installed classifier calls an unchanged-content move light.
- When a blocker from the same cause returns, redesign the part that produces it: get [one advisor judgment](addenda/lens-quality.md#advisor) on the simplest general design, then build it. Splitting or reverting the slice only frees other work meanwhile. Use the [review rules](addenda/review-rules.md) and add only the relevant [UX](addenda/lens-ux.md), [docs](addenda/lens-docs.md) or [quality](addenda/lens-quality.md) lens.
- Put durable cross-boundary rules in the owning folder's `rules.md` (or `## Invariants` in its `AGENTS.md` when it has no `rules.md`) only if changed-package tests could miss the violation. Follow the [checker's format and caps](../../.github/scripts/check-doc-code-paths.mjs); otherwise put the reason in the relevant test.

Until the compatible engine release is installed, keep satisfying `ship-check.sh` as before: `Guides read:` in full-tier review reports and `over-cap:` after more than two `review-final` launches. Remove this note when the compatible release ships. CI runs on PR open, synchronize and reopen. After a body-only edit, rerun the `PR guard` job. The compatible engine will check PR body policy at merge time.

## Pre-go-live

[PR, main, slice and tag schedule](addenda/lens-quality.md#pre-go-live).

## Fold scope

Keep the PR on its task. Extra paths are limited to the changed consumer's menu or platform source and i18n dictionary; do not fold in unrelated fixes.

## Deferrals

Give reachable pre-existing defects their own issue and finish them in the current release. An unreachable path is a review note. Record owner or release deferrals in [backlog](../../.planning/backlog.md) with the reason and reopen condition; link from the PR or release spec.

## Slice close

[Lead release rules](lead.md#slice-close) and [on-demand operational traps](addenda/traps.md).
