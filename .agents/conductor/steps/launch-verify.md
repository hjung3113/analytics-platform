# Launch and verify

Part of the [conductor profile](../PROFILE.md).

## Launch

Feature launch uses `launch-worker.py <n> <slug> feature` and the [isolated issue DB rules](../addenda/impl-rules-feature.md). One run owns an issue DB on port 5439 at a time; the lane drops only its own DB after merge. Only the lead stops the shared verify container, after all feature work and previews finish. Preserve the `verify-db.sh down` active-database guard.

## Verify

- Meet [required CI](../PROFILE.md#pre-go-live) on the exact shipped head. Use shared-cache changed-package checks and add targeted local proof for behavior CI cannot show. Rerun only invalidated evidence after a fix or rebase; keep final-head worktree hygiene and use `pnpm docs:links` for docs-only changes.
- Use the [feature verification guide](../../../docs/agents/feature-implementation.md#verification) for additional static checks and DB-backed tests. Any reset or full migration gate uses the recreated issue DB from [Launch](#launch), never a dev or shared data DB.
- For public SDK changes, verify dependents and the API report, consumer SDK tests and changelog fragment (`pnpm sdk:api --report`, `pnpm sdk:test`, `pnpm sdk:changelog --check`). Intended CSS removals need `css-removal-ok` with a reason so the compatibility check can rerun.
- Before push, use `pnpm pr:check --body-file <path>` with the expected title and labels if they differ from defaults. The [pre-push hook](../../../.githooks/pre-push) checks committed diffs offline; `PR_BODY_FILE` also checks the intended body.
