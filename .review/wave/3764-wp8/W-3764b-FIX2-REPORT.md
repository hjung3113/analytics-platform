## Summary

- Done and left uncommitted for the lane. Grants use the table header for batch actions and catalog import opens directly into the single-line grid. All 242 focused tests, 19 failing mutation proofs with byte-for-byte restores, five package typechecks and lints, and the docs and SDK change-note checks passed. Discarded test cases and nine host captures are listed below. No open implementation decisions.
- `apps/platform-web/src/dev/__tests__/knowledge-import-wizard.test.tsx` — final-grid tests, obsolete URL coverage, and press-to-validate coverage.
- `apps/platform-web/src/dev/wp8-grants-mock.ts` — retained the opt-in grants fixture and removed the presentation-specific plugin name.
- `docs/contract/components.md` and `packages/sdk/changes/3764.md` — documented the grid, focus recovery, and action API.
- `menus/log-dev/log-knowledge/changes/3764.md` — recorded the final import behavior.
- `menus/log-dev/log-knowledge/src/index.ts` — removed the catalog presentation key.
- `menus/log-dev/log-knowledge/src/messages.ts` — removed the retired paste editor copy.
- `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.test.tsx` — exercised the grid, the existing CSV action, and the draft boundary.
- `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.tsx` — mounted the grid directly and wired the pressable check to validation.
- `menus/log-dev/log-knowledge/src/pages/import/importDraft.ts` — retained the selected grid's adapter, session, revision, and Scope boundary.
- `menus/log-dev/log-knowledge/src/pages/import/importModel.ts` — kept grid serialization and removed the old editor example.
- `packages/feature/screens/src/features/admin/permissions/permission-grants-screen.tsx` — enabled the supplied batch renderer on the active grants tab and deleted its `lib/host/write-look-variant.ts` helper.
- `packages/feature/screens/src/lib/copy/admin-permissions.ts` — made the revoke label count-aware.
- `packages/sdk/components/src/index.ts` — exported the grid input handle type.
- `packages/sdk/components/src/table/BatchActionBar.tsx` — added the danger declaration, count-aware label, and required-reason focus and feedback.
- `packages/sdk/components/src/table/PastedRowsInput.tsx` — added dense single-line cells, the named delete icon, and first-error focus and summary.
- `packages/sdk/components/src/table/__tests__/BatchActionBar.test.tsx` — covered missing-reason activation and focus across actions.
- `packages/sdk/components/src/table/__tests__/PastedRowsInput.test.tsx` — covered input elements, the named delete icon, and single-line pasted values.
- `packages/sdk/components/src/table/clipboardRows.ts` — removed the paste-target-only parser option.
- `platform/access/changes/3764.md` — recorded the final grants behavior.
- `platform/access/src/pages/FeaturePermissionGrants.tsx` and `PermissionGrantBatchList.tsx` — renamed the batch list and enabled it on the regular route with fixed columns and matching idle and selected header heights.
- `platform/access/src/pages/__tests__/permission-grants-batch.test.tsx` — covered the counted danger control, reason recovery, header replacement, and retry.

## Details

### Implementation decisions

- `BatchAction.label` accepts a string or a function of the selected count. The grants menu declares the Korean count format as the visible button text, which supplies its accessible name. Optional `tone: 'danger'` uses the SDK destructive button. The SDK uses the secondary style by default. Pressing revoke with an empty reason moves focus to the reason field and announces «사유를 입력해 주세요.» beside the controls. The inline placement lets the header reserve the same space for the reason before and after validation. The lane will confirm the rendered geometry.
- The grid uses the PlatformDataTable small row-height setting (28px) with shared cell borders and square native text fields. An invalid field has its own error border and a description linked to the text below its row. The named trash button stays in the tab order. A pasted tab or line-delimited range still uses the parser. Embedded line breaks inside one quoted cell or inside text from an HTML cell become spaces so the displayed and submitted cell match.
- `PastedRowsInput` owns `reportErrors()`. It focuses the first invalid cell in table order and announces the distinct affected-row count in a polite status line. The wizard checks it before any action. A check on a blank grid focuses the first cell and shows the existing paste-or-CSV instruction. Selecting a CSV leaves the grid visible and stages the file text via the same action when checked. Editing the grid selects the grid as the input source. Draft restoration follows the selected grid's session generation and Scope, and clears on a boundary change. The separate resume prompt retains its state blocker.
- The only retained opt-in transport is `VITE_AP_WP8_MOCK=1` for the app's grants fixture. The app needs the feature API transport on `/operations/permission-grants` to serve the four grants and the one-time refusal for the second grant. Catalog import uses the app's registered mock actions through the regular mock adapter. The obsolete query values appear only in regression test URLs for the changed screens.

### Removed cases and changed assertions

- Removed grants A, «revokes three checked grants with one reason in variant a» and «keeps the failed grant and its reason ready to retry in variant a». Their B counterparts now verify the normal route and the final header even when the old A address is supplied. The partial-failure fixture still refuses the same grant once and verifies a retry with the retained reason.
- Removed catalog B, «shows row errors and prevents an incomplete check in variant b» and «goes directly from a clean check to the summary in variant b». Removed the legacy textarea case «goes directly from a clean check to the summary in variant undefined». The retained catalog case checks inline error associations, and a separate case verifies focus, the summary and zero requests on an invalid check. The clean and edited-grid draft tests retain their staging, stepping and payload expectations using the final grid.
- The SDK test «keeps separators and escaped quotes inside a quoted TSV cell» now checks that the embedded newline becomes a space. It still checks preservation of the tab and escaped quotes. The catalog case «names why 검사 is off until something is pasted» now verifies that pressing the button on a blank grid focuses the first cell and shows the same instruction. Catalog host tests enter the existing values through the grid. The server's missing-header test uses the CSV input to send its original malformed content.
- The session-switch case now checks that the window discards stale draft data on a new session generation. The existing same-session navigation case still checks that the entered cells and staged job are available on return.

### Verification

Commands used `pnpm --config.verify-deps-before-run=false --filter <package> run <script>`. `typecheck` and `lint` exited zero for each package. The final focused Vitest runs were:

| Package | Arguments after `run test` | Passed | Runner wall time |
| --- | --- | ---: | ---: |
| `@ap/components` | `src/table/__tests__/BatchActionBar.test.tsx src/table/__tests__/PastedRowsInput.test.tsx` | 17 | 1.77 s |
| `@ap/menu-access` | `src/pages/__tests__/permission-grants-batch.test.tsx` | 2 | 3.01 s |
| `@ap/platform-web` | `src/dev/__tests__/knowledge-import-wizard.test.tsx src/dev/__tests__/wp8-grants-mock.test.ts` | 8 | 4.38 s |
| `@ap/menu-log-knowledge` | `src/pages/import/ImportWizard.test.tsx src/pages/import/importModel.test.ts src/mock/imports.test.ts` | 119 | 9.88 s |
| `@ap/feature-screens` | `src/features/admin/permissions/__tests__/permission-grants-screen.test.tsx src/features/admin/permissions/__tests__/permission-grants-scope.test.tsx` | 96 | 13.66 s |

`pnpm docs:links` passed with 5,200 relative links and 1,024 anchors, and `pnpm sdk:changelog --check` accepted 79 rows. The source detector returned no findings. The focused red runs showed the old disabled buttons, textarea cells, multiline cell value, missing delete icon label, missing counted button, and URL-dependent layouts. The distinct-reason-action case also failed before tracking the selected action for focus. Browser performance, memory, bundle size, and screen-reader playback were unmeasured in the worker run.

Each proof below used `cp` to back up the source, a focused `vitest run` that failed on the guard, `cp` to restore it, and `cmp` to verify the restored bytes.

| Mutation | Failing check |
| --- | --- |
| Used the secondary tone for every action | The three-grant revoke button lacked the danger class. |
| Passed a constant count to the action label | The three-grant button could not be found by «3개 권한 회수». |
| Disabled the action when the reason was empty | The action failed the enabled check. |
| Skipped moving focus to the reason field | The reason field failed the focus check. |
| Omitted the missing-reason text | The field lost its accessible description. |
| Ignored action identity when focusing the missing reason | Switching to another required action left focus on its button. |
| Rendered a textarea for each cell | The cell tag was `TEXTAREA` instead of `INPUT`. |
| Omitted the delete button's accessible label | The icon button failed the «N행 삭제» label assertion. |
| Kept a line break in a quoted pasted cell | The cell failed the expected single-line value assertion. |
| Required a presentation query value to show the grants bar | The normal grants route did not expose the row checkboxes. |
| Let the old A URL keep the grants heading visible | The heading stayed visible after selection. |
| Let the old B URL hide the catalog grid | The table was absent on that URL. |
| Disabled «검사» on an invalid draft | The button failed the enabled check. |
| Skipped moving focus to the invalid cell | Focus stayed on «검사». |
| Omitted the invalid-row announcement | The polite summary could not be found. |
| Counted columns instead of error rows | The summary failed the expected two-row count. |
| Continued the check request after reporting row errors | `menuAction` was called once with an invalid draft. |
| Focused the wizard heading after an empty check | The first grid cell failed its focus check. |
| Retained a stale saved draft on a session generation change | The previous draft was still stored after changing the session. |

### Host-only captures

Use the Korean admin mock session in Chromium at 1440×900. Save the nine files in `.review/capture-wp8/`. Start a fresh fixture with `VITE_AP_WP8_MOCK=1 AP_E2E_ADDRESS_MODE=v1 pnpm --filter @ap/platform-web exec vite --host 127.0.0.1 --port 5187 --strictPort`. Restart that host if the grants fixture has already processed a revoke. Use the regular routes shown below. Browser capture and visual verification belong to the lane.

**Grants B on `/operations/permission-grants`**

| File | Capture steps |
| --- | --- |
| `grants-b-idle.png` | Wait for all four grants and the «대상 · 권한» heading. Record the first checkbox and grant text x-coordinates and the first row y-coordinate. |
| `grants-b-selected.png` | Check row 1 and Shift-click row 3. Press «3개 권한 회수» while the reason is empty to verify it focuses the reason field, displays «사유를 입력해 주세요.», and leaves all four grants present. Enter «분기 점검». Capture the danger button and header bar with three selections. Compare the row and checkbox coordinates with idle. |
| `grants-b-partial-failure.png` | Press «3개 권한 회수». Wait for «2개 완료 · 1개 실패». Capture the selected «이서윤 · VOC 분류» row, the refusal, the retained reason, and the enabled «1개 권한 회수» button. |
| `grants-b-done.png` | Press «실패한 행만 다시 시도». Capture «3개 완료 · 0개 실패» with only the fourth grant left. |

**Catalog import A on `/log-dev/log-knowledge-catalog`**

Open «가져오기» on the model tab. Paste the following sample into the first maker cell. Use fresh unique model names if the mock already has these records. The separators below are literal tabs.

```text
Preview Maker A	Etch	Preview Model A1
Preview Maker A	Etch	Preview Model A2
```

| File | Capture steps |
| --- | --- |
| `catalog-import-a-idle.png` | Capture the grid on entry with the hint in the first blank cell and the icon-only delete action. |
| `catalog-import-a-pasted.png` | Paste both rows. Capture the populated single-line grid before «검사». |
| `catalog-import-a-row-errors.png` | Clear the maker in row 2 and press «검사». Capture the focused invalid cell, its error border, the error line directly below row 2, and «1개 행에 오류가 있습니다. 표시된 셀을 고쳐 주세요.» near the grid. |
| `catalog-import-a-no-rows-summary.png` | Restore the maker in row 2 and press «검사» once. Capture «4. 적용 결과» with two rows to apply, «아직 아무것도 저장되지 않았습니다», and «적용». |
| `catalog-import-a-done.png` | Press «적용». Wait for «적용했습니다» and both applied rows. |

<!-- W-3764b-FIX2-DONE -->
