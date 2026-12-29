# SDK change notes and release baselines

For public SDK changes, write `changes/<issue>.md` (a second PR of the same issue adds its own `changes/<issue>-<name>.md`, because two PRs that edit one file conflict): one or more four-cell rows in the same form as the [change log](CHANGELOG.md), with `다음 릴리스 (#<issue>)` matching the leading issue number. Include the affected packages, public behavior and consumer migration guidance; escape pipes inside cells with `\|`. Run `pnpm sdk:changelog --check`.

PRs leave `CHANGELOG.md` and `tooling/sdk/api/*.api.txt` unchanged so parallel SDK changes do not conflict on shared release files.
`pnpm sdk:api --declared` (main push and `workflow_dispatch` CI runs) compares strictly: a snapshot that differs from `tooling/sdk/api/*.api.txt` passes only while a pending fragment names its package in the package cell, so name every package whose public API moves. After a release folds the fragments it must match again (#3489).

Package-specific guides below this folder still own package rules.

## Invariants

- **CPSDK-18** · `packages/sdk` · Changing a public SDK prop, default or contracts type also affects downstream packages absent from the PR test selection — run the transitive dependents (substitute the changed SDK package when applicable) · check: `pnpm exec turbo run typecheck test --filter=...@ap/contracts --continue`
