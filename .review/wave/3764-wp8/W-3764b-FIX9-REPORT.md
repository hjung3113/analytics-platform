## Summary

- C13, C14, C16 and C17 implemented on `8c2b87691`. Changes are uncommitted.
- Passed focused Vitest runs for menu (344), SDK paste grid (15), web `src/dev` (80), and API drift/parser (278). Typecheck and lint passed. All 24 distinct mutations failed at assertions and were restored with `cp` and verified with `cmp`.
- Pending on the lane are the catalog-import Playwright describe and API integration. Commands and the matrix are below.
- `importTemplate.ts` holds the menu template, field recognition and repeated-header rules.
- `endpoints.ts` exposes that template recognition to the staging mock through its permitted entry.
- `importModel.ts` uses it for grid preparation, serialization and CSV preview.
- `ImportWizard.tsx` checks the row cap before remounting a two-column grid.
- `messages.ts` names pasted extra columns and gives CSV/file guidance.
- `mock/imports.ts` maps the complete template and rejects header-only files.
- `import-headers.ts` recognizes case variants and matches repeated custom headings in any position.
- `PastedRowsInput.tsx` counts the prepared range against the grid limit.
- `importTemplate.cases.ts` defines the shared 153-case contract table.
- `modelImportContract.test.ts` checks grid and preview from that table.
- `catalog-menu-drift.test.ts` checks declarations and uses the table for staging CSV and model CSV/XLSX.
- `import-paste-apply.integration.test.ts` adds a zero-staging case for a reordered repeated custom heading.
- `PastedRowsInput.test.tsx` checks the 1,000/1,001 data-row boundary for TSV and HTML.
- `knowledge-import-wizard.test.tsx` checks draft preservation, the two-column limit and clean step 4.
- `features-log-knowledge-import.spec.ts` waits for and checks the 250-row step 4 result before export.
- `ItemsImportEnglishMode.test.tsx` compares the CSV name, preview rows and retry payload across languages.
- `ImportWizard.test.tsx` checks every draft cell and the staged TSV.
- `mock/imports.test.ts` checks original mapping, repeated custom headings and header-only refusal.
- `docs/contract/components.md` records the prepared range limit and CSV guidance.
- `docs/architecture/platform-api/api/log-knowledge.md` records alias case and repeated-heading matching.

## Details

| Cases in the one menu fixture | Grid paste | CSV preview | CSV staging action and model-file upload |
| --- | --- | --- | --- |
| Every Korean/English alias, the two- and three-column orders, BOM, trim, NFKC and mixed case | Skip a valid grid header. A different order names the misplaced field. | Align cells by field in grid order. | Map by field, keeping the original header spelling for each mapping. |
| Each legacy code or custom column at every position and every two-/three-name order, plus combined, blank and code-only examples | Name the extra column, direct the user to CSV and preserve the draft. | Preserve the file for checking. | Keep one mapped data row with the exact recognized values, including code cells. Custom columns stay outside the field mapping. |
| Repeated exact or reordered aliases, including reordered custom columns and blank code cells | Skip repeated headers in a grid-compatible sheet. Extra columns take the CSV path. | Tell the user to keep only the first header. | Refuse with `repeated_header`. |
| Header-only, missing, duplicate and blank headers | Skip a valid header-only range. Name malformed fields or extra columns. | Preserve the source for the file refusal. | Return `empty`, `missing_header`, `duplicate_header` or `invalid_headers`, with named header details where applicable. |
| Data with an incidental header word or a new note | Keep ordinary grid data. | Keep ordinary data or route the extra column to file checking. | Keep the data row with its mapped values. |

The menu runs the grid and preview cases, and the API drift suite runs the same fixture through the parsers used by the staging action and CSV/XLSX upload. The integration case reaches both server entry points and checks zero staged jobs or rows. Field aliases fold case after trim/NFKC. Custom heading keys keep case and repeated headings match them by name. The SDK gives preparation a bounded 4,000-row allowance before applying the grid cap to the returned data rows.

### 바꾼 시험

- Compared the migrated tests with `git diff origin/main -- <test>`. The English named-refusal test now retries after confirming the switch itself sent no request. The retry must carry the original bytes represented as text and the original source name. A filled two-row preview verifies file-name and body-cell contents before and after switching. The English apply and bilingual template assertions still cover the decided grid.
- The draft tests compare the full rendered cell values on restore, fresh start and session change. Restore also checks the canonical TSV sent to staging. The session assertions follow the already-decided generation boundary.
- The 250-row E2E waits for step 4, 250 additions and zero changes/exclusions, then asserts 250 applied. The existing 250 exported rows and first/last model assertions remain. The conflict/apply, missing-header and leave-before-apply E2Es retain their original outcome assertions.

### Proofs and checks

- Baseline reproduced grid/preview, API and TSV/HTML boundary failures. Mutations caught disabled custom/header recognition, extra-column refusal and draft preservation, skipped-header handling, duplicate/blank guards, three preview guards, server custom-position/case/code handling, mock mapping/empty handling, SDK pre-/post-preparation bounds, the remount bound, CSV text/name/rows, staged draft restoration and clearing, and forcing the clean flow to step 2. Every mutation ran a focused failing assertion, restored its backup with `cp`, and passed `cmp`.
- Used `pnpm --config.verify-deps-before-run=false --filter <pkg> exec vitest run` with the menu contract, English mode, wizard, import model and mock files, the SDK paste-grid file, web `src/dev`, and API `catalog-menu-drift`, `import-file`, `import-names` and `import-paste`. The final strengthened menu wizard file passed all 37 tests separately. Typechecks passed in menu, SDK, web, API and E2E. Package lint passed for menu, SDK and web, and focused ESLint passed for API and E2E changes. Doc links and `git diff --check` passed.
- Staging parser benchmark on a 1,000-row sheet with code and custom columns, 100 warmups and nine batches of 40, measured 2.596 → 2.481 ms median per parse. Peak process RSS was 208.0 → 218.9 MiB. Production bundle size is unmeasured.
- Host E2E from `apps/platform-e2e`: `pnpm exec playwright test tests/features-log-knowledge-import.spec.ts -g '카탈로그 가져오기 마법사\(#1195 c\)'`.
- Host API: `pnpm --filter @ap/platform-api test:integration src/modules/log-knowledge/__tests__/import-paste-apply.integration.test.ts`.

<!-- W-3764b-FIX9-DONE -->
