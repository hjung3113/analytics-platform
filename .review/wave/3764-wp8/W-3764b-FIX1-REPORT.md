## Summary

- Done. Fixed both grants defects, moved the paste variants from Round to catalog import, and routed clean checks directly to the apply summary. Uncommitted. 362 focused tests, 10 failing mutation proofs, six package typechecks and lints, and docs checks passed. Removed three Round prototype test cases. Lane captures and visual QA are pending.
- `apps/platform-web/src/dev/__tests__/knowledge-import-wizard.test.tsx` — added seven tests against the registered app mock.
- `docs/contract/components.md` — documented the retained reason and the grid draft and empty body.
- `docs/design/features/log-knowledge-hub/design-v0.6-candidate.md` — documented the clean-check transition.
- `menus/log-dev/log-knowledge/changes/3764.md` — noted both import changes.
- `menus/log-dev/log-knowledge/src/index.ts` — declared the temporary catalog variant key.
- `menus/log-dev/log-knowledge/src/messages.ts` — described the grid columns, blank process behavior and error recovery.
- `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.tsx` — wired the grid and direct summary.
- `menus/log-dev/log-knowledge/src/pages/import/importDraft.ts` — preserved editable preview drafts within their owner boundary.
- `menus/log-dev/log-knowledge/src/pages/import/importModel.ts` — serialized the grid to the existing staging format.
- `menus/log-dev/log-models/changes/3764.md` — restored the three pre-prototype release notes.
- `menus/log-dev/log-models/src/pages/LifecyclePage.host.test.tsx` — removed the Round prototype's two variant cases.
- `menus/log-dev/log-models/src/pages/LifecyclePage.tsx` — removed the Round sample-order grid consumer.
- `packages/feature/screens/src/features/log-lifecycle/__tests__/FormValidation.test.tsx` — removed the Round grid submission case.
- `packages/feature/screens/src/features/log-lifecycle/contracts.ts` — removed the Round grid presentation contract.
- `packages/feature/screens/src/features/log-lifecycle/forms.tsx` — restored the pre-prototype Round form.
- `packages/feature/screens/src/features/log-lifecycle/messages.ts` — removed Round prototype copy.
- `packages/sdk/changes/3764.md` — updated the two SDK change notes.
- `packages/sdk/components/src/table/BatchActionBar.tsx` — kept the entered reason after failure.
- `packages/sdk/components/src/table/PastedRowsInput.tsx` — moved the hint into the empty first cell and supported raw draft restore.
- `platform/access/changes/3764.md` — noted failure recovery in the grants prototype.
- `platform/access/src/pages/PermissionGrantBatchPrototype.tsx` — fixed the checkbox column and reserved the selected header height.
- `platform/access/src/pages/__tests__/permission-grants-batch.test.tsx` — added two partial-failure cases, including the B header geometry assertions.

## Details

### Defects and decisions

1. **Grants B geometry.** A fixed table layout and a persistent 48px checkbox column now determine the column positions. The label row and selected action row reserve the same 80px height at desktop density. The failure report sits below the controls inside the selected header and can add height when it displays results. The test asserts the fixed column and equal header reservation. Pixel positions need the lane's desktop capture.
2. **Grants partial failure.** The bar keeps the reason text, enables «권한 회수» for the remaining selection, and names the failed grant and its refusal. «실패한 행만 다시 시도» sends only the failed grant with the original reason. The app-level access test verifies both variants and cumulative totals.
3. **Catalog import.** The wizard already accepted tab- or comma-delimited text and optional CSV file input, with a staged dry run. Its variant switch now opens a grid with the real «설비사명 · 공정명 · 모델명» columns. A shows the hint in the blank first cell of the grid. B starts with the paste target and «표로 편집», and the first paste opens the same editable grid. Required cells are validated under their rows and block «검사» while invalid. The CSV control still opens the wizard's file-text input. The grid writes the recognized TSV headers and quotes cell text for the existing staging action. A blank process cell follows the catalog's explicit process-column rule and removes existing process links, as explained beside the grid. Raw grid drafts carry the preview's adapter, session, revision and Scope so step navigation can restore the cells.
4. **Clean-check summary and mock.** A validated job opens «4. 적용 결과» with the apply summary and the explicit «적용» control. The existing `validated` status means zero conflict rows and zero error rows. A plan with findings continues to «2. 검사 결과», where the user can read those rows. The app mock already supports valid and duplicate rows and returns the clean `validated` status. The new test exercises those registered handlers on `/log-dev/log-knowledge-catalog` and checks that the catalog write starts only after «적용».

### Round removals

- Removed the `Presentation.roundSampleOrder` slot and `RoundSampleOrderInput` type, the `LifecyclePage` grid implementation and `ROUND_SAMPLE_ROW_CAP`, and the Round form's `readWriteLookVariant` import and state. Removed its order draft, permutation validation, payload reordering, extra section, and the four messages `sampleOrderGrid`, `sampleOrderHint`, `sampleOrderNumber`, and `sampleOrderInvalid`.
- Removed the host test «shows sample-order paste errors before writing a Round in variant %s» for A and B, and the feature test «keeps a Round open when the sample-order grid reports an invalid row». Retired the associated mutation proofs «skipped the Round save guard» and «forced the same initial Round variant» from the round-1 results. The baseline «opens a Round with the explicit sample order and no client spec pin or UI row keys» passed.
- Removed the Round paste change note and restored its three predecessor bullets, which round 1 had overwritten. A targeted `git diff --exit-code f578ee36d^` across the seven Round files and change note paths listed above confirmed the pre-prototype baseline.

### Verification

Each package command used `pnpm --config.verify-deps-before-run=false --filter <package> run <script>`. The table lists the exact test arguments after `run test` and the final wall times from Vitest.

| Package | Test arguments | Passed | Wall time |
| --- | --- | ---: | ---: |
| `@ap/components` | `src/table/__tests__/BatchActionBar.test.tsx src/table/__tests__/PastedRowsInput.test.tsx` | 13 | 2.22 s |
| `@ap/menu-access` | `src/pages/__tests__/permission-grants-batch.test.tsx` | 4 | 3.79 s |
| `@ap/menu-log-knowledge` | `src/pages/import/ImportWizard.test.tsx src/pages/import/importModel.test.ts src/mock/imports.test.ts` | 119 | 11.17 s |
| `@ap/platform-web` | `src/dev/__tests__/knowledge-import-wizard.test.tsx src/dev/__tests__/wp8-grants-mock.test.ts` | 8 | 4.89 s |
| `@ap/menu-log-models` | `src/pages/LifecyclePage.host.test.tsx` | 117 | 28.17 s |
| `@ap/feature-screens` | `src/features/log-lifecycle/__tests__/FormValidation.test.tsx src/features/admin/permissions/__tests__/permission-grants-screen.test.tsx` | 100 | 14.07 s |
| `@ap/feature-screens` | `src/features/log-lifecycle/__tests__/Lifecycle.test.tsx -t 'explicit sample order'` | 1 | 3.73 s |

- `lint` and `typecheck` passed in all six packages. `pnpm docs:links` passed with 5,200 links and 1,024 anchors checked. `pnpm sdk:changelog --check` passed with 79 rows. `git diff --check` passed. The Log Models host suite logged jsdom's `window.scrollBy` diagnostic and still passed.
- Before the fixes, both grants tests failed with a blank reason, and the clean legacy import stopped at the check results. The clean path now takes one click from filled input to the apply summary, down from two, with the same staging and validation actions. Browser timing, memory and bundle size were unmeasured in this worker run.
- Each mutation used a `cp` backup, a targeted failing test, a `cp` restore, and a successful `cmp` against the backup. The affected SDK, grants and app suites passed again after all restores.

| Mutation | Targeted failure |
| --- | --- |
| Restored the unconditional first-attempt reason reset | Both grants variants found an empty reason instead of «분기 점검». |
| Removed the fixed table layout | Grants B lost the fixed-track assertion. |
| Removed the selected header height | Grants B had an empty height class where the label row reserved `h-20`. |
| Kept the empty hint on a populated grid | Catalog A still showed the placeholder after a paste. |
| Forced B to start in grid mode | Catalog B exposed the grid before the first paste. |
| Removed the grid error check blocker | Both variants enabled «검사» with a missing required cell. |
| Forced every successful check to step 2 | The A, B and default clean checks could not find «적용». |
| Forced every successful check to step 4 | The duplicate-row mock case could not reach «2. 검사 결과». |
| Omitted the initial grid rows on remount | The B back-navigation test could not find the edited grid. |
| Removed quote escaping from TSV serialization | The edited-grid test found a different staging payload. |

### Host-only capture list

Use Korean, the admin mock session, Chromium and 1440×900. Save all PNGs in `.review/capture-wp8/`. Start the host with `VITE_AP_WP8_MOCK=1 AP_E2E_ADDRESS_MODE=v1 pnpm --filter @ap/platform-web exec vite --host 127.0.0.1 --port 5187 --strictPort`.

**Catalog import:** `/log-dev/log-knowledge-catalog?variant=a` and `/log-dev/log-knowledge-catalog?variant=b`. Open «가져오기» from the model tab. Use two fresh mock rows per variant. The following example uses literal tabs between cells.

```text
Preview Maker A	Etch	Preview Model A1
Preview Maker A	Etch	Preview Model A2
```

For B, use maker `Preview Maker B` and models `Preview Model B1` and `Preview Model B2`. A fresh host also resets the catalog mock.

| State | Variant A | Variant B | Capture steps |
| --- | --- | --- | --- |
| Idle | `catalog-import-a-idle.png` | `catalog-import-b-idle.png` | Open the wizard. A shows the empty grid and its body hint. B shows the paste target and «표로 편집». |
| Pasted | `catalog-import-a-pasted.png` | `catalog-import-b-pasted.png` | Paste both TSV rows into A's first maker cell or B's paste target. Capture the editable two-row grid before «검사». |
| Row errors | `catalog-import-a-row-errors.png` | `catalog-import-b-row-errors.png` | Clear the maker cell in row 2. Capture its error directly below the row and the disabled «검사». |
| No rows to review → summary | `catalog-import-a-no-rows-summary.png` | `catalog-import-b-no-rows-summary.png` | Restore the maker cell and click «검사» once. Capture «4. 적용 결과» with the two rows to apply, «아직 아무것도 저장되지 않았습니다», and «적용». |
| Done | `catalog-import-a-done.png` | `catalog-import-b-done.png` | Click «적용». Wait for «적용했습니다» and the applied rows. |

**Grants:** `/operations/permission-grants?variant=a` and `/operations/permission-grants?variant=b`. Restart the mock host between grants variants to reset the one-time refusal and the four original grants.

| State | Variant A | Variant B | Capture steps |
| --- | --- | --- | --- |
| Idle | `grants-a-idle.png` | `grants-b-idle.png` | Wait for the four unchecked rows. For B, record the first checkbox and grant text x-coordinates and the first row y-coordinate. |
| Selected | `grants-a-selected.png` | `grants-b-selected.png` | Click row 1, Shift-click row 3 and enter «분기 점검». For B, compare row coordinates with idle once the action bar replaces the header labels. |
| Partial failure | `grants-a-partial-failure.png` | `grants-b-partial-failure.png` | Click «권한 회수». Wait for «2개 완료 · 1개 실패». Capture the selected «이서윤 · VOC 분류» row, its error, the retained «분기 점검» text, and the enabled «권한 회수». |
| Done | `grants-a-done.png` | `grants-b-done.png` | Click «실패한 행만 다시 시도». Capture «3개 완료 · 0개 실패» with only the fourth grant left. |

<!-- W-3764b-FIX1-DONE -->
