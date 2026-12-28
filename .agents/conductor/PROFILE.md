# Conductor profile: analytics-platform

Root [AGENTS.md](../../AGENTS.md) wins on conflict. The lead also reads [lead.md](lead.md). Workers and reviewers use the applicable guides and lenses. A section that only links to `steps/` is read when that step comes. Settings: [conductor.json](conductor.json).

## Flow

Brief, merge and red main: [steps/flow.md](steps/flow.md#flow).

## Size and path

Bundling, PR size, owner labels and release scope: [steps/flow.md](steps/flow.md#size-and-path).

## Lanes

Labels, paths and ports: [steps/lanes.md](steps/lanes.md#lanes).

## Owner gates and questions

Owner gates cover menu presentation, root §UI A/B, platform UI contract (06) changes, three or more new menu screens, a new hierarchy or term, and release scope additions. The owner picks the menu look (panels, above-chart content, legend/note/option placement and density) from 2–3 variants in one Artifact, subject to root §UI exemptions and prototype requirements. The menu chooses how it uses SDK pieces within their contracts.

Send one actionable `질문 #n` with options and a recommendation; track it in `board.py` and continue independent work. Quote the owner's decision, capture it in the [issue](../../.github/ISSUE_TEMPLATE/work.md) or ADR and use `ready-for-human` only on handover without an answer. Ask before extending approved scope or adding compatibility paths.

## Heavy steps

Require `capacity.sh` `start=yes` and at most two workers per lane, including reviewers. Parallel issues must have disjoint files. Use the configured shared-path locks and `heavy.lock` for root test/build, `probe.ts`, screen integration and full local E2E reproduction so shared resources stay usable. Narrow E2E and package checks do not take the heavy lock.

## Launch

Feature work, its issue DB and the shared verify container: [steps/launch-verify.md](steps/launch-verify.md#launch).

## Verify

Checks before a push and after a fix or rebase, public SDK checks, and which database a reset may use: [steps/launch-verify.md](steps/launch-verify.md#verify).

## Browser evidence

See the [UX lens](addenda/lens-ux.md#browser-evidence) for isolated previews and reusable evidence.

## Review

Reviewers, receipts, blockers, a PR body edit after CI, and where a durable rule goes: [steps/review-policy.md](steps/review-policy.md#review).

## Pre-go-live

[PR, main, slice and tag schedule](addenda/lens-quality.md#pre-go-live).

## Fold scope

Keep the PR on its task. Extra paths are limited to the changed consumer's menu or platform source and i18n dictionary; do not fold in unrelated fixes.

## Deferrals

Give reachable pre-existing defects their own issue and finish them in the current release. An unreachable path is a review note. Record owner or release deferrals in [backlog](../../.planning/backlog.md) with the reason and reopen condition; link from the PR or release spec.

## Slice close

[Lead release rules](lead.md#slice-close) and [on-demand operational traps](addenda/traps.md).
