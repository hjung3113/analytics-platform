# tooling/gen-menu/ — `@ap/gen-menu`, `pnpm gen:menu`

Generates and removes one menu group package and its app wiring (import, spread, mock, styles, dependency). Shared tooling rules are in [`tooling/AGENTS.md`](../AGENTS.md).

## Rules

- Declare the sidebar group before running the generator, which manages the package's CODEOWNERS and [`owners.json`](../architecture/owners.json) rows and keeps a pre-existing docs-only group folder.
- Never edit generator marker regions by hand.
- Change the `--page-type` slots (`PAGE_SLOTS`) together with 06 §12.

## Invariants

- **GEN-07** · `tooling/gen-menu/src/templates.ts` · A freshly generated menu passes lint for every page type, with its copy in `messages.ts` · a menu that fails lint on generation fails the next PR · check: `tooling/gen-menu/src/generated-lint.test.ts`
- **GEN-08** · `tooling/gen-menu/src/repo-invariants.ts` · Each group needs its own CODEOWNERS entry even when a system-level line covers it, and a missing or extra wiring line is reported by the real import and spread, not by commented-out lines · a missing owner line leaves a group without a reviewer · check: `tooling/gen-menu/src/repo-invariants.test.ts`
- **GEN-09** · `tooling/gen-menu/scripts/probe.ts` · After a probe install the lockfile equals its snapshot and the install is frozen, whichever restore path ran · a probe that leaves a changed lockfile commits a dependency nobody chose · check: `tooling/gen-menu/src/probe-revert.test.ts`
- **GEN-01** · `tooling/gen-menu/src/generate.ts` · On a generate failure or a remove app-file write failure, restore attempted app-file writes from snapshots, including the partial write. If remove fails while deleting the package directory, leave the wiring removed because deletion can be partial. Exit 1 in these failure cases. See `tooling/gen-menu/src/remove.ts`. · check: `tooling/gen-menu/src/fault.test.ts`
