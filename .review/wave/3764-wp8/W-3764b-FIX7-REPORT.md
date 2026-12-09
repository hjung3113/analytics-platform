## Summary

Done. C12 and C13 are fixed in the existing worktree at `4ed2cf731`. Changes are uncommitted.
- `ImportWizard.tsx` uses the original CSV text and file name until the user edits the grid. The edited grid includes the file's rows, and the filename chip disappears.
- `importModel.ts` previews CSV with the same parser version as staging, skips Korean and English template headers in grid submissions, and detects repeated CSV headers.
- `importDraft.ts` saves one input source and the staged job under the existing adapter, session, revision and Scope owner.
- `messages.ts` explains which rows are checked and how to switch back to an empty grid.
- `ImportWizard.test.tsx` adds six cases for original and edited CSV, file-only CSV, omitted process columns, and repeated headers in both file modes.
- `knowledge-import-wizard.test.tsx` adds three cases for Korean and English header-only paste and staging/applying data with headers interleaved.
- `package.json` declares the existing locked `csv-parse` version for the browser preview.
- `pnpm-lock.yaml` adds that version to the menu importer.
- `docs/contract/components.md` records the source transition and header behavior.
- `changes/3764.md` updates the release note.
- Checks passed after restoring the mutations. Menu typecheck and lint, 104 focused tests. Platform web typecheck and `src/dev` lint, 73 dev tests. Doc links and `git diff --check` passed.
- All nine new cases failed under targeted mutations. Each `cp` restore matched its backup with `cmp`. Existing tests kept their original assertions and fixtures.
- Host verification remains for desktop interaction, real-server staging and production bundle size. No implementation questions.

## Details

- **Sibling sweep.** In `ImportWizard.tsx`, file reads preserve the current draft when they fail and ignore results after unmount. File-only CSVs, including files with code columns, non-template headers or multiline cells, stay available for file checking. «CSV 제거» explicitly returns to a new grid. Two-column files retain their two-column layout through edits so existing process links are preserved. In `importDraft.ts`, the restored input retains its source, raw rows or file text, and job ID. In `importModel.ts`, header-only grid input produces no staging request, blank rows are omitted, and recognized repeated CSV headers are refused before staging. The server consumes the first record as the header and rejects a header-only file as empty.
- **Mutation proof.** After `cp` backup, omitting the opened rows failed the edited CSV test (1). Trimming the original, unlocking file-only edits, adding a process column on grid serialization and bypassing the repeated-header guard failed the corresponding CSV tests (5). Removing the grid header filter failed both header-only checks and the staged payload assertion (3). Restored both source files with `cp` and verified them with `cmp` after each run.
- **Commands.** Used `pnpm --config.verify-deps-before-run=false --filter <pkg>` with `run typecheck` in both packages, `run lint` in the menu and `exec eslint src/dev` in web. Ran `exec vitest run src/pages/import/ImportWizard.test.tsx src/pages/import/importModel.test.ts` in the menu (17.71 s wall) and `exec vitest run src/dev` in web (37.76 s wall). Web emitted a jsdom canvas diagnostic and exited 0. `node .github/scripts/check-doc-links.mjs` found zero broken links.
- **Local measurement.** Before this change opening a file did no client parsing. With the lazy browser parser, a 1,000-row, 28,928-byte sample in Node parsed at 1.42 ms median and 2.37 ms p95 across 50 warm runs. The shipped parser module before bundling is 122,302 bytes, or 25,716 bytes gzipped. Local checks linked the preinstalled locked package in ignored `node_modules`.

<!-- W-3764b-FIX7-DONE -->
