## Summary

- C13, C14 and C15 implemented on `175ecf70a`. Changes are uncommitted.
- The grid, clipboard, serializer, CSV preview and mock use the menu template in `endpoints.ts`. The API drift test compares field order, Korean and English aliases, code columns, optional fields and repeated-header cases.
- Clipboard ranges use the legacy maker → process → model order. A misplaced header names the affected field and preserves the draft. An empty grid accepts the maker → model template and omits the process column from the request, preserving existing links.
- CSV still maps columns by header and retains the original file until editing. The preview, menu action and model upload reject repeated headers before staging, including a file with an extra code column. The SDK paste hook runs on the same single-line cell values the grid displays.
- Passed locally: menu 187 tests, web `src/dev` 77, API 125 including drift, SDK paste grid 13. Menu, web, SDK, API and E2E typechecks passed. Menu and web lint, targeted API/SDK/E2E lint, doc links, SDK change notes and `git diff --check` passed.
- Seven existing cases migrated under **바꾼 시험**. Eight mutation runs failed at their intended assertions, then restored with `cp` and verified with `cmp`.
- Lane checks pending: E2E describe `카탈로그 가져오기 마법사(#1195 c)`, real API integration suite `import-paste-apply.integration.test.ts`, and production build/bundle measurement.

## Details

### 바꾼 시험

- `ItemsImportEnglishMode.test.tsx` · English wizard through apply. Paste TSV into the first grid cell and check the displayed template, keeping the language, review, apply and result assertions.
- `ItemsImportEnglishMode.test.tsx` · Named missing-field refusal. Open the incomplete input as CSV to exercise the server refusal. Keep the draft and one request through the language switch.
- `ItemsImportEnglishMode.test.tsx` · Template in both languages. The 2026-12-09 grid A decision replaces Copy template with the visible header row. Assert the same ordered columns and required marks in English and Korean.
- `features-log-knowledge-import.spec.ts` · Paste, check, skip and apply. Paste into the grid. The fixture uses a model name over 64 characters to retain a server-side error row after the grid takes over required-cell validation. Keep conflict and catalog assertions.
- `features-log-knowledge-import.spec.ts` · Named missing-header refusal. Open an incomplete CSV and keep the named refusal, current step and enabled Check assertions.
- `features-log-knowledge-import.spec.ts` · Export over 200 rows. Paste into the grid and keep the assertions for all 250 exported rows, including the first and last.
- `features-log-knowledge-import.spec.ts` · Leave before apply. Paste into the grid and keep the confirmation, cancellation and unapplied catalog assertions.

### Proofs and verification

- Baseline reproduced four alias CSV preview/refusal failures, three clipboard failures and three API action failures. Mutations: bypassing paste preparation failed three grid checks at cell values. Reversing the serializer failed the request payload check. Bypassing the CSV guard and alias lookup failed three refusals and the alias preview. Disabling the API guard failed three action refusals and one XLSX parse. Removing a server alias failed drift. Removing the mock guard failed its refusal. Removing the refusal mapping failed its copy check. Passing a raw newline to the SDK hook failed the two-column request payload check. Each mutant used `cp` backup, a failing run, `cp` restore and `cmp`.
- Commands used `pnpm --config.verify-deps-before-run=false --filter <pkg>`. Menu `exec vitest run` selected `ImportWizard`, `importModel`, `ItemsImportEnglishMode`, `mock/imports` and `mock/index`. Web ran `exec vitest run src/dev` and printed the existing jsdom canvas diagnostic with exit 0. API selected `catalog-menu-drift`, `import-paste`, `import-file` and `import-names`. SDK selected `PastedRowsInput.test.tsx`. Ran `run typecheck` for all five packages, `run lint` for menu and web, and `exec eslint` on touched API, SDK and E2E files.
- A local 1,000-row alias CSV parse benchmark with 100 warmups and nine batches of 40 measured 1.838 → 2.528 ms median per parse. Peak process RSS in the two runs was 144.9 → 138.2 MiB. Production bundle size is unmeasured.
- Lane E2E from `apps/platform-e2e`: `pnpm exec playwright test tests/features-log-knowledge-import.spec.ts -g '카탈로그 가져오기 마법사\(#1195 c\)'`. Lane API: `pnpm --filter @ap/platform-api test:integration src/modules/log-knowledge/__tests__/import-paste-apply.integration.test.ts`. The new request cases assert both intakes refuse repeated headers and stage zero jobs or rows. Browser and DB execution are pending.

### Changed files

- `apps/platform-api/src/modules/log-knowledge/__tests__/catalog-menu-drift.test.ts`
- `apps/platform-api/src/modules/log-knowledge/__tests__/import-names.test.ts`
- `apps/platform-api/src/modules/log-knowledge/__tests__/import-paste-apply.integration.test.ts`
- `apps/platform-api/src/modules/log-knowledge/__tests__/import-paste.test.ts`
- `apps/platform-api/src/modules/log-knowledge/domain/import-file.ts`
- `apps/platform-api/src/modules/log-knowledge/domain/import-headers.ts`
- `apps/platform-api/src/modules/log-knowledge/import-intake-actions.ts`
- `apps/platform-api/src/modules/log-knowledge/import-routes.ts`
- `apps/platform-e2e/tests/features-log-knowledge-import.spec.ts`
- `apps/platform-web/src/dev/__tests__/knowledge-import-wizard.test.tsx`
- `docs/architecture/platform-api/api/log-knowledge.md`
- `docs/contract/components.md`
- `docs/design/features/log-knowledge-hub/design-v0.6-candidate.md`
- `menus/log-dev/log-knowledge/changes/3764.md`
- `menus/log-dev/log-knowledge/src/endpoints.ts`
- `menus/log-dev/log-knowledge/src/messages.ts`
- `menus/log-dev/log-knowledge/src/mock/imports.test.ts`
- `menus/log-dev/log-knowledge/src/mock/imports.ts`
- `menus/log-dev/log-knowledge/src/pages/__tests__/ItemsImportEnglishMode.test.tsx`
- `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.test.tsx`
- `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.tsx`
- `menus/log-dev/log-knowledge/src/pages/import/importModel.test.ts`
- `menus/log-dev/log-knowledge/src/pages/import/importModel.ts`
- `packages/sdk/changes/3764.md`
- `packages/sdk/components/src/table/PastedRowsInput.tsx`

<!-- W-3764b-FIX8-DONE -->
