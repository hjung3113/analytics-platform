# tooling/gen-menu/ — `@ap/gen-menu`, `pnpm gen:menu`

Generates and removes one menu group package and its app wiring (import, spread, mock, styles, dependency). Shared tooling rules are in [`tooling/AGENTS.md`](../AGENTS.md).

## Rules

- When you create a group folder, add its group line to `.github/CODEOWNERS` yourself; `repo-invariants` catches a missing line and a line pointing at a missing folder. The generator adds no sidebar group.
- Never edit generator marker regions by hand.
- Change the `--page-type` slots (`PAGE_SLOTS`) together with 06 §12.
- A generate or remove run is one transaction: a failed write leaves the tree as it was.

## Invariants

- **GEN-01** · `tooling/gen-menu/src/generate.ts` · A write that fails mid-run exits 1 and restores every file the run had already written · a half-generated group leaves the app not building and the tree dirty · check: `tooling/gen-menu/src/transaction.test.ts`
- **GEN-02** · `tooling/gen-menu/src/generate.ts` · Markers that are duplicated, reversed, moved outside their array, or hidden inside a block comment are refused, never skipped · writing next to a false marker lands the line in the wrong place or in a comment · check: `tooling/gen-menu/src/markers.test.ts`
- **GEN-03** · `tooling/gen-menu/src/generate.ts` · A manifest form the generator cannot parse (an overriding spread, a computed key, a re-exported `manifests`) is refused instead of skipped · a skipped form is wired twice or not at all · check: `tooling/gen-menu/src/manifest-parse.test.ts`
- **GEN-04** · `tooling/gen-menu/src/generate.ts` · A dependency line is inserted in lexicographic order, keeps CRLF endings and keeps the JSON valid when the block ends the object or the last entry has no comma · a misplaced or comma-less insert breaks the app manifest · check: `tooling/gen-menu/src/dep-wiring.test.ts`
- **GEN-05** · `tooling/gen-menu/src/generate.ts` · A `menus/` or space folder that is a symlink pointing outside the repository root is refused and nothing is written outside · the generator writes whole folders and would follow the link out of the repo · check: `tooling/gen-menu/src/boundary.test.ts`
- **GEN-06** · `tooling/gen-menu/src/remove.ts` · Remove deletes only the generated line inside its marker region; an identical hand-written line outside the region stays, and an in-region line that appears twice or is indented is refused · removing by text match would delete a hand edit · check: `tooling/gen-menu/src/ownership.test.ts`
- **GEN-07** · `tooling/gen-menu/src/templates.ts` · A freshly generated menu passes lint for every page type, with its copy in `messages.ts` · a menu that fails lint on generation fails the next PR · check: `tooling/gen-menu/src/generated-lint.test.ts`
- **GEN-08** · `tooling/gen-menu/src/repo-invariants.ts` · Each group needs its own CODEOWNERS entry even when a system-level line covers it, and a missing or extra wiring line is reported by the real import and spread, not by commented-out lines · a missing owner line leaves a group without a reviewer · check: `tooling/gen-menu/src/repo-invariants.test.ts`
- **GEN-09** · `tooling/gen-menu/scripts/probe.ts` · After a probe install the lockfile equals its snapshot and the install is frozen, whichever restore path ran · a probe that leaves a changed lockfile commits a dependency nobody chose · check: `tooling/gen-menu/src/probe-revert.test.ts`
