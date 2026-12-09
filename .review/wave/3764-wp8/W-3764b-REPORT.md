## Summary

- Implemented `BatchActionBar` and `PastedRowsInput` in `@ap/components`, with public exports, contract text and #3764 change notes.
- Implemented both Gate A variants on Permission Grants and Round open. The Grant flow supports four steps through Shift-range selection, one reason and one submission. Round paste accepts sample order. Path and SHA-256 remain with the existing controls pending WP-7.
- Added «모두 읽음» to the Inbox header and bell popover. It reads across pages and reports failed writes.
- Added an opt-in mock Vite transport with four named grants and one retryable refusal.
- Local verification passed. Five package typechecks, five package lints, 185 focused test passes, 18 distinct mutation checks and 5,200 relative links checked.
- One existing Inbox keyboard action sequence now visits the requested header control before preserving its Archive focus assertion. Twenty test cases were added.
- Pending host verification: 16 viewport captures, visual QA and the owner's pick. The worker addendum reserves dev servers and browsers for the host.
- Pending spec clarification: the logtools-12 automatic summary appears in WP-8 acceptance. The brief conditions implementation on §2 stating the fix, and §2 describes the existing flow. The catalog wizard received no edit.
- Upstream: the capture instruction requests Vite and Playwright while the worker addendum reserves both for the host. Assign captures in the lane brief or explicitly delegate this capture run to the worker.

## Details

### Files

- SDK table: `BatchActionBar.tsx`, `PastedRowsInput.tsx`, `clipboardRows.ts`, `useTableSelection.ts`, and the two new files under `table/__tests__/`.
- SDK public exports and change note: `packages/sdk/components/src/index.ts`, `packages/sdk/changes/3764.md`.
- Grants feature: `permission-grants-screen.tsx`, `useRevokePermission.ts`, `lib/copy/admin-permissions.ts`, and `operator-screens/permission-grants/index.ts` under `packages/feature/screens/src/`.
- Round feature: `log-lifecycle/contracts.ts`, `forms.tsx`, `messages.ts` and `__tests__/FormValidation.test.tsx`. Both features use `lib/host/write-look-variant.ts` to read the temporary query parameter.
- Inbox feature: `features/home/InboxPanel.tsx`, `features/home/__tests__/InboxPanel.test.tsx`, and `lib/copy/home.ts`.
- Access consumer: `FeaturePermissionGrants.tsx`, `PermissionGrantBatchPrototype.tsx`, `permission-grants-batch.test.tsx`, and `platform/access/changes/3764.md`.
- Log Models consumer: `LifecyclePage.tsx`, `LifecyclePage.host.test.tsx`, and `menus/log-dev/log-models/changes/3764.md`.
- Web mock: `apps/platform-web/vite.config.ts`, `src/dev/mock-assembly.tsx`, `src/dev/wp8-grants-mock.ts`, and `src/dev/__tests__/wp8-grants-mock.test.ts`.
- Contract: `docs/contract/components.md`, spreadsheet and shared-reason paragraphs under ADR-0183.

### Decisions

- Batch writes are serial, so the command endpoint has at most one write in flight per batch and the next row sees fresh authorization. It uses the same revoke command, cache invalidations and audit path as the single grant action. The client rechecks workspace admin approval and current row eligibility immediately before the write. Failed rows keep their selection and retry with the original reason and per-row idempotency key. The result reports cumulative successes across retries. The workspace's current checkout has no `useActionOutcome`, so the grants host emits one existing success notice per attempt with successful writes.
- Both grants layouts share the same SDK action bar and `useTableSelection` state. The existing list used object rows, so the two looks add a compact table header for the prototype. Variant A docks the bar at the list's lower edge. Variant B replaces the header labels while the selection is active. The first checkbox and Shift-click on the third cover selection in two steps. Entering the reason and invoking `권한 회수` complete the other two. The integration test observed three writes with the same reason and verified that the fourth grant stayed in the list.
- The Round contract exposes order as the only non-key value per sample. The optional grid describes a permutation of the existing sample rows. It validates malformed cells under their rows, rejects incomplete or duplicate permutations before submit and preserves the path/hash pairing when reordering. The 1,000-row paste cap matches the current Round server contract. The grid preserves prior input and names the cap in its attachment notice.
- `useTableTransfer` in this checkout serializes clipboard output. The rich editor exposes no reusable table-range parser here. The grid therefore has a single reader for quoted TSV and literal HTML table cells. HTML stays in an inert template. The keyboard plain-paste escape allows the browser's normal paste into the current control.
- The Inbox uses a header action because §2 describes an immediate read and a bulk read requires no separate selection. It snapshots unread IDs across cursor pages before writing, with one outstanding write and one refresh afterward. The notification query identity stops remaining writes on session-cache replacement.
- The logtools-12 audit identifies `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.tsx` on `/log-dev/log-knowledge-catalog`. The empty-review path skips the review stage when «다음 단계» is pressed. §2.3 cites the existing dry run as the example for `PastedRowsInput`. The lane can reconcile that wording with WP-8 acceptance.

### Verification

All package commands use `pnpm --config.verify-deps-before-run=false --filter <package> run <script>`. Test arguments were restricted to the named files or cases below.

| Package | Test files or filter | Passed | Test run wall time |
| --- | --- | ---: | ---: |
| `@ap/components` | `BatchActionBar.test.tsx`, `PastedRowsInput.test.tsx`, `PlatformDataTable.selectAll.test.tsx` | 26 | 3.30 s |
| `@ap/feature-screens` | `permission-grants-screen.test.tsx`, `InboxPanel.test.tsx`, `FormValidation.test.tsx`, `token-class-coverage.test.ts` | 149 | 17.11 s |
| `@ap/feature-screens` | `Lifecycle.test.tsx -t 'explicit sample order'` | 1 | 3.36 s |
| `@ap/menu-access` | `permission-grants-batch.test.tsx`, `permission-detail-focus.test.tsx` | 6 | 2.78 s |
| `@ap/menu-log-models` | `LifecyclePage.host.test.tsx -t 'sample-order paste'` | 2 | 2.23 s |
| `@ap/platform-web` | `wp8-grants-mock.test.ts` | 1 | 1.57 s |

- `typecheck` and `lint` passed for each package above. `node .github/scripts/check-doc-links.mjs` passed with 5,200 relative links and 1,024 anchors checked.
- The SDK tests initially failed with the modules absent. The grants range test initially produced a smaller batch. The feature tests initially failed to find the bulk-read action or the sample order input. The quoted-TSV regression initially refused the range at the row cap.
- Each mutation used `cp` to back up the source, ran its failing targeted test, restored with `cp`, and passed `cmp` against the backup.
  - Batch: ran all loaded rows, skipped permission checks, retried successful rows, removed the in-flight guard, and removed required-reason checks.
  - Paste: bypassed TSV conversion, skipped HTML, dropped row errors, hid the row-cap notice, dropped typed cell updates, ignored the plain-paste shortcut, and disabled quoted-field detection.
  - Consumers and mock: skipped the Round save guard, changed the reason sent to the grant API, read only one notification, removed the mock refusal, forced the same initial Round variant, and disabled the range-selection gesture.
- The audit reports 12 interaction steps for three individual revokes. The tested range flow uses four and sends three existing row writes. Browser latency, build size and memory were outside the verification run.

### Host-only capture list

Use a Korean mock session with Chromium through `apps/platform-e2e` at a 1440×900 viewport. The worker addendum prohibits launching the server or browser here, so the PNGs are pending. The opt-in command for the host is `VITE_AP_WP8_MOCK=1 AP_E2E_ADDRESS_MODE=v1 pnpm --filter @ap/platform-web exec vite --host 127.0.0.1 --port 5187 --strictPort`.

- `grants-a-idle.png`, `grants-a-selected.png`, `grants-a-partial-failure.png`, `grants-a-done.png`.
- `grants-b-idle.png`, `grants-b-selected.png`, `grants-b-partial-failure.png`, `grants-b-done.png`.
- `round-a-idle.png`, `round-a-pasted.png`, `round-a-row-errors.png`, `round-a-done.png`.
- `round-b-idle.png`, `round-b-pasted.png`, `round-b-row-errors.png`, `round-b-done.png`.

Save them under `.review/capture-wp8/`. For grants, use `/operations/permission-grants?variant=a` or `b`. Select the first through third rows and enter a reason. The second row fails once. Retry it to reach done. Restart the mock Vite server between grants variants to restore its fixture. For Round, use an active mock project with no open Round. The fixture's existing Round can be closed in the same SPA session to reach this state. Apply the variant query before opening the drawer. Enter two samples in the existing key fields, paste `2\n1` into the order input, paste a malformed second order for the error shot, correct it, then submit for the done shot.

After the owner picks, the lane can remove the unused presentation and temporary variant switch. Changes are uncommitted.
<!-- W-3764b-DONE -->
