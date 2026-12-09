## Summary

C10 is complete on `ebe1e2cd9`. Changes are uncommitted for the lane.

- `BatchActionBar.tsx` builds one attempt snapshot for the wait and resume. A prior confirmation already absent at the start of a new run remains available through the explicit failed-row retry.
- `permission-grants-batch.test.tsx` adds two cases for the waiting list, remaining count, exact resume requests, and replay with the original key and reason. Existing tests were preserved.
- Typecheck and lint passed for all three packages. Focused tests passed in `@ap/components` (12), `@ap/menu-access` (37), and `@ap/feature-screens` (380). `git diff --check` passed.
- Both mutations failed at the intended assertions. `cp` restored the source after each mutation and `cmp` verified it byte for byte.
- The existing contract covers this fix. Desktop verification optionally paired with real-server integration remains with the lane. No open implementation questions.

## Details

The vanished-row case failed before the fix and again when the attempt filter was removed. Both failures showed an extra waiting row. The still-listed case failed when a new attempt stopped reusing a matching prior confirmation. The observed request used a fresh key. The restored code sends the same key for the rate-limited row on resume, confirms a still-listed row with its original key, and allows a separate same-key confirmation of a vanished row.

Worker checks:

```sh
pnpm --config.verify-deps-before-run=false --filter @ap/components run test src/table/__tests__/BatchActionBar.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/menu-access run test src/pages/__tests__/permission-grants-batch.test.tsx src/pages/__tests__/permission-detail-focus.test.tsx src/pages/FeatureAccess.test.tsx src/pages/FeaturePermissionGrantsPrimaryAction.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/feature-screens run test src/features/admin/permissions/__tests__ src/lib/api/__tests__/path.test.ts
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/feature-screens run typecheck
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/feature-screens run lint
git diff --check
```

The feature-screen run emitted jsdom navigation diagnostics and exited successfully. One isolated run of the same three passing Access cases measured 3.19 s and 327,668 KiB peak RSS before the fix, and 3.28 s and 327,264 KiB after restoration. These figures measure the test process. Desktop runtime and bundle size were unmeasured.

<!-- W-3764b-FIX5-DONE -->
