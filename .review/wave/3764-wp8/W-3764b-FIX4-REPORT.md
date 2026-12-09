## Summary

C3, C4, and C7 are complete in the existing worktree at `60f81748b`. Changes are uncommitted for the lane.

- `BatchActionBar.tsx` removes unavailable rows without recording failures, counts visible selection and pending rows separately, and preserves settled outcomes when a wait ends early.
- `permission-grants-screen.tsx` classifies pre-send refusals and sent requests separately, shares display names across the list and detail, and reports settled results through a session-scoped notice when leaving during a wait.
- `useRevokePermission.ts` types pre-send refusals and keeps them out of mutation error feedback.
- `permission-admin.ts` runs the final gate after request validation and just before transport.
- `permission-grant-detail.tsx` uses the same Scope and permission names as the list for headings and confirmation text.
- `permission-scope.ts` supplies the localized unknown-Space name.
- `admin-permissions.ts` supplies the localized partial-result notice.
- `FeaturePermissionGrants.tsx` resolves Space display names from the kernel registry.
- `PermissionGrantBatchList.tsx` connects the bar's departure notice to the grants screen.
- `permission-grants-batch.test.tsx` adds seven cases covering pre-send removal, waiting counts, clearing and leaving after partial completion, known and unknown Spaces, and session replacement.
- `permission-grants-scope.test.tsx` updates the two affected expectations for display names and checks that the visible capability identifier stays out of the row's accessible name.
- `docs/contract/components.md` records the result marker, selection callback timing, pending counts, and departure callback.
- `packages/sdk/changes/3764.md` adds the public SDK behavior and migration guidance.
- `platform/access/changes/3764.md` adds the grants screen behavior.
- 210 focused tests passed across the three changed packages. All three typechecks and lints, doc links, SDK change notes, and patch whitespace checks passed.
- Ten fault mutations were caught and restored. The existing sent-response-loss test still proves same-key and same-reason confirmation.
- Real-server integration, desktop verification, and the production bundle remain host-only. No open implementation decisions.

## Details

### FIX4 behavior

- **C3.** The final send gate runs when the mutation actually resumes. A disappeared row produces `unavailable: true`, so the bar removes its selection and omits it from failures and confirmation. An expiry or authorization refusal keeps its local reason. The recovery callback for an ambiguous result is created only after the validated request reaches the transport. Its replay uses the original reason and idempotency key and rechecks the admin boundary.
- **C4.** Each successful row is removed from selection as it settles. The visible count intersects selected IDs with the current list. The wait lists and counts only pending rows, which can differ from selection when a failed row stays selected or an eligible confirmation has left the list. A partial report remains visible while waiting and after clearing the selection. Leaving the tab or screen during the wait aborts queued work and presents the settled counts and failure reasons through the existing shell toast. The kernel scopes that notice to the issuing session. Session replacement also clears the old bar, selection, and reason draft.
- **C7.** Access supplies the current registry's localized Space display name. The screen resolves it once through the same rule for row labels and detail, with localized generic copy for a missing declaration. Selection, waiting, failure, row-open, detail, and revoke confirmation all use that display name. The detail title and revoke impact also use the same permission display name as the row, including the undeclared-capability fallback.

The existing Space test previously pinned slug strings. It now pins the two distinct display names in the same list, detail, and confirmation assertions and retains the assertion on the revoked record. The declared-capability test already failed at `60f81748b`, where the name and technical identifier were rendered separately. It now verifies both in the same row and checks that the identifier is excluded from the accessible name. The sent-response-loss, 429 same-key replay, and selection-lock assertions were preserved.

The new send-gate, count, partial-clear, partial-departure, and two Space cases failed before their fixes. Session replacement was an existing protection and passed on the baseline. Its mutation reproduced an additional HTTP request from the retired wait.

### Mutation proofs

| Area | Temporary fault | Observed failure |
| --- | --- | --- |
| C3 send gate | Treated a pre-send refusal as a confirmation candidate | The test clicked the offered confirmation and observed an unexpected POST. |
| C3 sent response loss | Minted a fresh key on confirmation | The fixture rejected the replay and the two-success result never appeared. |
| C4 selection count | Counted all selected IDs, including rows removed by a refresh | The bar failed to show one selected row after a pending row left the list. |
| C4 pending count | Used the visible selection count for the pending count | The bar failed to show two pending rows when a third selected row had already failed. |
| C4 clear selection | Cleared the report during the wait | The one-success, one-failure result disappeared. |
| C4 leave | Suppressed the departure callback | The tab switched, but the settled result notice was missing. |
| C7 row labels | Preferred the raw slug over the resolved name | Both known and unknown Space checkbox lookups failed. |
| C7 detail | Passed the raw slug only to the detail | Both detail display-name lookups failed. |
| C7 confirmation | Used the raw slug only in the confirmation description | Both accessible description lookups failed. |
| Session replacement | Dropped the kernel adapter's session-change subscriptions | The waiting grant sent a third POST after the two expected requests. |

The mutation runner restored each affected file byte for byte. The final verification ran after restoration.

### Worker verification

```sh
pnpm --config.verify-deps-before-run=false --filter @ap/components run test src/table/__tests__/BatchActionBar.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/menu-access run test src/pages/__tests__/permission-grants-batch.test.tsx src/pages/__tests__/permission-detail-focus.test.tsx src/pages/FeatureAccess.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/feature-screens run test src/features/admin/permissions/__tests__/permission-grants-screen.test.tsx src/features/admin/permissions/__tests__/permission-grants-scope.test.tsx src/features/admin/permissions/__tests__/permission-screens.host.test.tsx src/lib/api/__tests__/path.test.ts
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/feature-screens run typecheck
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/feature-screens run lint
node .github/scripts/check-doc-links.mjs
pnpm sdk:changelog --check
git diff --check
```

The focused runs passed with 12 SDK tests, 31 Access tests, and 167 feature-screen tests. The doc checker found zero broken links across 5,200 relative links and 1,024 anchors. The SDK change-note check accepted 87 rows. Both change fragments are append-only.

The same two existing Access cases for three revokes and 429 same-key resume passed at the committed baseline and after FIX4. The isolated runner's wall time was 3.29 s at the baseline and 3.26 s after FIX4, with a peak RSS of 320,512 KiB in both runs. These are test-process measurements. Desktop runtime and the production bundle were unmeasured.

### Host-only verification

The task reserved the real verify database and desktop checks for the lane. No new database test was added. The existing permissions integration command uses the lane's disposable verify environment.

```sh
PLATFORM_API_ENV_FILE="$PLATFORM_API_ENV_FILE" pnpm --config.verify-deps-before-run=false --filter @ap/platform-api run test:integration src/modules/permissions
```

Desktop verification covers the partial 429 result and live count, clear and leave behavior, the Space label in all affected surfaces, and clearing the wait on session replacement.

<!-- W-3764b-FIX4-DONE -->
