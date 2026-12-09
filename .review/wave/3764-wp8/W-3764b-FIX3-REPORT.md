## Summary

C2–C9 implemented in the existing worktree. The lane owns the commit, Postgres integration runs, and C1 real-server capture.

- `BatchActionBar.tsx` and its tests cover a synchronous selection lock, the pressed selection, per-write eligibility, retry reports, and a cancellable 429 pause.
- `PermissionGrantBatchList.tsx` and `permission-grants-batch.test.tsx` wire the row and Shift controls to the lock and exercise the normal grants route.
- `permission-grants-screen.tsx`, `useRevokePermission.ts`, `permission-admin.ts`, and `types.ts` bind revoke retries to the original command and admin boundary. Grant and deny row names use readable permission and Scope or system names.
- `InboxPanel.tsx`, `inboxReadState.ts`, `notifications.ts`, `home.ts`, and `InboxPanel.test.tsx` share read state across both Inbox surfaces and abort on session replacement.
- `clipboardRows.ts`, `PastedRowsInput.tsx`, and its tests reject merged HTML ranges before replacing the grid and keep a space at HTML line breaks.
- Catalog `messages.ts` and `importModel.test.ts` distinguish grid paste from CSV header recovery in Korean and English.
- `revoke.integration.test.ts` and the notification `routes.integration.test.ts` pin the live wire and database contracts.
- `docs/contract/components.md` documents the additive SDK options. The SDK, access, My Activity, and catalog change notes add the behavior. All overwritten `#3764` note lines were restored from `origin/main`.
- Worker results include 362 focused tests passing across six packages, six package typechecks and lints passing, and clean documentation, SDK change-note, and patch whitespace checks.
- Added 21 client regression cases and three DB integration cases. Existing assertions and fixtures were preserved.
- The verify database and desktop capture are host-only. Exact commands and capture steps follow.

## Details

### FIX3 changes

- **C2.** The bar locks before dispatch. Both checkbox handlers consult the current run signal, including the Shift gesture, and the UI shows «처리 중». Writes use the selected IDs copied at press time and check the latest selection and active eligibility before sending each row.
- **C3.** An ambiguous revoke keeps its original label and a retry callback bound to the approved reason, idempotency key, and admin boundary. This callback remains available if a refresh removes the grant. A new request still checks the active list. Selected rows that disappear before a request are removed from selection. The server already authorizes before replay and checks active status for a fresh key.
- **C4.** A 429 queues the current and remaining rows and resumes from the same row after `Retry-After`. Both write loops show the wait. The grants bar lists the rows and offers «선택 해제» during the pause. Inbox shows the waiting notification list and reports failed rows by mapped error kind. Batch operations use a five-second fallback when the server omits the interval and a one-second minimum for a zero-second value.
- **C5.** The shared QueryClient holds one read state per cache generation. The page and bell share both the bulk lock and the single-read gate. The initiating surface cancels its bulk run on unmount. A cache clear cancels the timer and the in-flight unread query or write through its abort signal. The generation check also protects final cache updates and single-read requests that were waiting to send.
- **C6.** HTML paste rejects a table containing span attributes and preserves all previous input. Inline `<br>` becomes a space within its cell.
- **C7.** Selection and failure labels include the visible Scope or system. Both the grant and deny row detail controls derive accessible names from the display label and visible Scope or system. The raw capability sits in the visual metadata and is excluded from the accessible name.
- **C8–C9.** The complete `git diff origin/main -- '*changes/3764.md'` has zero deletions. Restoration also fixed the pre-existing Log Analysis, Log Models, and Log Rules note diffs, which now match main. The import recovery copy tells operators to paste data rows into the grid and include a header as the first CSV line.

### 바꾼 시험

| Suite | Added | Regression covered |
| --- | ---: | --- |
| SDK batch bar | 4 | Waiting names, clear and unmount cancellation, selection recheck before a queued write, disappearing idle row |
| SDK pasted rows | 3 | Rowspan and colspan preserve the filled grid, HTML line break preserves the cell boundary |
| Normal grants route | 7 | Delayed response and locked plain or Shift input, lost-response key replay, missing or expired pending row, Scope labels, undeclared grant and deny names, 429 resume using the same key |
| Inbox | 5 | Shared page and bell lock plus single-read gate, cursor snapshot, aborted generation, timed resume with failure kind, cancellation on page exit and session replacement |
| Import model | 2 | Grid and CSV header recovery in Korean and English |
| API integration | 3 | Same-key replay after a grant leaves the active list and the original admin boundary is rechecked, revoke limit preserves the sixth grant, notification limit preserves the unread cursor row |

Frontend regressions were exercised through rendered controls and HTTP fixtures. The expiry case also passed on the old implementation and now pins that existing guard. The server cases characterize behavior already present on the backend and still require execution in the lane.

### Mutation proofs

| Finding | Mutation and observed failure |
| --- | --- |
| C2 | Removed the checkbox disable and both gesture guards. Shift selected the third grant during the held first response. Skipped the live selected-ID guard and the test observed Mina's extra write. Skipped the expiration check and the expected one-success/one-failure outcome disappeared. |
| C3 | Required a visible row for confirmation and the retry button became disabled after a lost response. Treated a pending disappeared grant as inactive and its zero-failure outcome failed. Removed idle pruning and its unavailable-ID callback was never called. Minted a new key at send time and the lost-response confirmation failed. |
| C4 | Minted a new key on grant resume and the two request headers differed. Removed both bar abort calls and the clear/unmount checks each observed later writes. Skipped the Inbox wait and the pause status disappeared. Replaced the mapped error with generic copy and the refusal-kind assertion failed. |
| C5 | Restored the old per-panel read state and the bell bulk control stayed enabled. Removed the unmount and cache-removal aborts. The intercepted signal stayed live on session replacement, and the cancellation cases observed additional writes. |
| C6 | Restored the old HTML parser. Both merged fixtures overwrote the first cell and the line-break fixture produced `DryClean`. |
| C7 | Removed Scope from the batch name and the Scope-labelled checkbox lookup failed. Exposed the raw metadata to assistive technology and the undeclared-ID assertion found a row button. |
| C8 | Temporarily removed a restored access line. The change-note comparison detected a deletion. |
| C9 | Restored the old recovery message. Both locale assertions failed on the header instruction. |

All mutations were reverted byte for byte. The DB-backed mutation checks await the lane's verify database. Moving admin authorization inside the fresh-revoke callback should break the replay 403 assertion. Requiring active status before idempotent lookup should break the same-key 200 assertion. Removing a 429 interval header should break its numeric interval assertion.

### Worker verification

Each focused command ran from the repository root.

```sh
pnpm --config.verify-deps-before-run=false --filter @ap/components run test src/table/__tests__/BatchActionBar.test.tsx src/table/__tests__/PastedRowsInput.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/menu-access run test src/pages/__tests__/permission-grants-batch.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/feature-screens run test src/features/home/__tests__/InboxPanel.test.tsx src/features/admin/permissions/__tests__/permission-grants-screen.test.tsx src/lib/api/__tests__/path.test.ts src/lib/api/__tests__/client.test.ts
pnpm --config.verify-deps-before-run=false --filter @ap/menu-log-knowledge run test src/pages/import/importModel.test.ts src/pages/import/ImportWizard.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/menu-my-activity run test src/pages/Notifications.test.tsx src/notifications-slot.test.tsx
env -u DATABASE_URL -u DATABASE_URL_MIGRATE -u WORKSPACE_ID ALLOW_SKIPPED_INTEGRATION=1 pnpm --config.verify-deps-before-run=false --filter @ap/platform-api exec vitest run src/lib/__tests__/rate-limit-actor-cache.test.ts

pnpm --config.verify-deps-before-run=false --filter @ap/contract-schemas run build
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/menu-log-knowledge --filter @ap/menu-my-activity run typecheck
pnpm --config.verify-deps-before-run=false --filter @ap/feature-screens --filter @ap/platform-api run typecheck
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/menu-log-knowledge --filter @ap/menu-my-activity --filter @ap/feature-screens --filter @ap/platform-api run lint

node .github/scripts/check-doc-links.mjs
pnpm sdk:changelog --check
git diff --check
git diff --numstat origin/main -- '*changes/3764.md'
```

The six focused runs passed in the order above with 25, 9, 205, 98, 22 and 3 tests. The schema build generated the previously absent declarations required by the API typecheck. All six package lints and typechecks passed. The doc checker found 5,200 relative links and 1,024 anchors with zero broken links. The SDK change-note check accepted 86 rows. All four change-note diffs against main contain additions only.

The fake-clock tests verified the 3-second wait and the absence of extra writes during it. The full focused runner times were 7.29 seconds for components, 13.87 seconds for access, 34.35 seconds for feature screens, 45.37 seconds for catalog, 30.10 seconds for My Activity, and 2.74 seconds for the API unit test. Production browser timing, memory, and bundle size remain unmeasured.

### Lane verification

Point `PLATFORM_API_ENV_FILE` at the lane's absolute verify environment path. Both role URLs must point to its disposable database. The integration gate resets that database before each command. Run the commands sequentially.

```sh
: "${PLATFORM_API_ENV_FILE:?Set the lane verify environment file path}"
PLATFORM_API_ENV_FILE="$PLATFORM_API_ENV_FILE" pnpm --config.verify-deps-before-run=false --filter @ap/platform-api run test:integration src/modules/permissions
PLATFORM_API_ENV_FILE="$PLATFORM_API_ENV_FILE" pnpm --config.verify-deps-before-run=false --filter @ap/platform-api run test:integration src/modules/notifications
```

1. **Grants.** On the real desktop app, use a verify workspace and an authorized admin. Open Operations Console → «부여 목록», select two disposable grants, type one reason, and start the batch. Capture the held first response if available, with «처리 중» and locked checkboxes. Try a plain click and Shift click during the hold. Match the selected IDs to the completed revoke requests and audit rows, including targets and reason, and verify an unselected grant is still active. For the rate limit, select at least six disposable grants from a fresh admin bucket. Capture the sixth request's 429 and `Retry-After`, the waiting names, and the resumed request using the same key. Use a non-admin session to capture the denied grants read or write and confirm there is no matching audit event.
2. **Inbox.** Open the real «알림» page, start «모두 읽음», and open the shell bell while it runs. Capture the shared disabled controls and the final result. With a disposable Actor who has enough unread items for multiple pages, record the unread cursor requests before the row writes. If the Actor reaches the 60-per-minute bucket, capture the waiting list and resumed writes. Verify the resulting unread count and Actor isolation.
3. **Catalog import.** Go to Log Dev → catalog → Models → «가져오기». Paste two data rows under 설비사명·공정명·모델명, including an HTML cell with a line break. Try a merged range and capture the notice and preserved rows. Use a CSV whose first line is the header for the file-open path. Click «검사», capture the applicable review or apply summary, and verify the request log and catalog state show staging or validation at this point. Click «적용» explicitly on a disposable job and verify the catalog write appears after that step.

Record the captures and their real-server provenance with the lane's verification artifact. The worker left the change uncommitted.

<!-- W-3764b-FIX3-DONE -->
