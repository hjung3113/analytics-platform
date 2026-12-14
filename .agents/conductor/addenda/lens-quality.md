## Review lens: quality

- **Scope:** `<last tag>...origin/main`.
- **References:** root and `packages/AGENTS.md` and the touched folders' `AGENTS.md`; `docs/integration/platform-packages.md` §3; 06 §24; `docs/AGENTS.md`.
- **Look for:** boundary leaks (Kernel, components or shell know about menus or mocks; reverse imports; menus using `@ap/*` internals; screen primitives outside `@ap/ui`; the frontend treated as the permission authority), wrong commonization, missing `$TURBO_ROOT$` turbo inputs, dead code (including `?variant=` leftovers), doc drift.
- **Depth (the `improve-codebase-architecture` lens, vocabulary from the `codebase-design` skill):** in the slice's hot spots, flag shallow modules (an interface nearly as complex as its implementation; the deletion test: deleting it would concentrate complexity, not just move it), concepts that need hops across many small modules, helpers extracted only for tests while the bugs sit in their callers (lost locality), and seams that leak. Assess reachability before requiring a fix. Reopen an ADR when the affected seam causes real friction.
- **Release blocker:** only boundary, 06 or permission violations that produce wrong behavior or data.
- **Rounds:** the run ends at the first round with zero blocker and zero major findings. A further round only traces the finding types already found, by `rg` over the whole tree, and never re-reviews the diff from scratch.
- **Input:** `pnpm dlx fallow@3.48.0 architecture` (import cycles) and `pnpm dlx fallow@3.48.0 dupes` (copy-paste), config `.fallowrc.json`. Report only cycles and clones the slice added or touched; the main baseline on 2026-11-26 was 48 cycles, 21 of them one permissions ↔ voc/tasks barrel knot (#3033). Not a CI gate; no fallow skill, MCP or hook (#3032).

## Advisor

Before review round three or a blocked rewrite retry, get an advisor report with the verdict and root cause. For a redesign include the design, invariants and test criteria. The advisor judges and the implementation worker fixes. Record the lane’s choice, tier and report in the PR body before editing. For recurring defects, review a rewrite plan, preserve existing tests, prove new tests by mutation and review the whole module.

## Pre-go-live

The owner names the go-live date (#1931). Put each new CI check on main push or release first. Use this schedule when changing CI.

- **Per PR:** PROFILE §Verify, PR CI (typecheck, lint, changed packages' tests, changed E2E specs, plus `menu-depths`, `log-lifecycle` and `contract-chart` when `packages/sdk/components/src/{chart,dock,drawer}/` source changes and `contract-board` when `packages/sdk/components/src/dock/` or `packages/sdk/shell/src/board/` source changes (#4044), with up to three simultaneous shards; two each when running beside integration, or three integration shards with one E2E shard). PRs touching the server or a contract run DB-backed backend integration (including real-server conformance); non-server PRs skip it. If E2E selection or estimation fails, CI runs the full mock suite. SDK changes also run the tarball and kit check. Follow PROFILE [Review](../PROFILE.md#review) and [Flow](../PROFILE.md#flow) for review and merge gates.
- **Per main push:** full E2E, backend integration (always), SDK upgrade gate, backend images and production assembly checks. Tag only after the tag SHA's own green run ([lead.md](../lead.md) §Slice close).
- **Per slice:** on `ux=required` screens, run review-ux, Impeccable critique and audit (`impl-complex-sol` at high effort, independent reviewer), and [prototype consistency](prototype-consistency.md). Give feature reviewers an [isolated real-server preview](lens-ux.md#browser-evidence). Apply [Deferrals](../PROFILE.md#deferrals) to findings.
- **Per slice, web-platform scan:** `env DISABLE_TELEMETRY=1 npx -y modern-web-guidance@1.0.0 legacy-scan .`. Resolve reachable findings with the release work. Identify false positives.
- **Before the go-live tag:** full cold CI (`full=true`), seeded `e2e:real`, [isolated real-server verification](lens-ux.md#browser-evidence) of changed state, requests and responses, quality review with the permission and data-leak lens, a walk-through of all screens changed since the prior pass, and a check of [backlog](../../../.planning/backlog.md) reopen conditions.
