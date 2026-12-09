## Summary

C11 is fixed in the worktree at `a8e04a567`. Changes are uncommitted for the lane.

- `BatchActionBar.tsx` renders waiting rows, remaining counts, and settled results from one collection of row attempts.
- `batchAttempts.ts` plans requests and applies outcomes. It reuses the consumer's original request for a listed confirmation and reserves a confirmation already missing at press time for the explicit failed-row retry.
- `batchAttempts.test.ts` adds 21 cases across all five states, including rate-limit resumption and live waiting-list eligibility.
- `permission-grants-batch.test.tsx` adds the C11 wire regression. The existing FIX3–FIX5 cases and assertions passed verbatim.
- Focused tests passed in `@ap/components` (33), `@ap/menu-access` (38), and `@ap/feature-screens` (380). All three package typechecks and lints passed, as did `git diff --check`.
- All 17 mutation runs failed at their intended assertions. Every source restore used `cp` and matched its backup by `cmp`.
- The existing component contract covers the fix. Desktop and real-server verification remain with the lane. Open questions: none.

## Details

The Access regression failed before the rewrite because the listed row sent a new key and the edited reason. After the rewrite, it confirms with its original key and reason, while a fresh row sends the edited reason with its own key. The consumer creates and retains the wire key inside its replay callback. The planner gives that replay precedence for the same row and preserves the selection order pinned by FIX5.

Mutation proofs covered fresh planning with old reasons, automatic replay with an edited reason, missing confirmations entering a new run, explicit replay eligibility, and dropped rows reentering the report. Other mutations changed success, drop, failure, and unknown outcomes, removed the 429 continuation, discarded a previous failure before settlement, or changed waiting-list visibility. The two Access mutations reproduced the wrong wire request and the extra waiting row. Each proof used a source backup and ended with a byte-for-byte comparison after restoration.

```sh
pnpm --config.verify-deps-before-run=false --filter @ap/components run test src/table/__tests__/BatchActionBar.test.tsx src/table/__tests__/batchAttempts.test.ts
pnpm --config.verify-deps-before-run=false --filter @ap/menu-access run test src/pages/__tests__/permission-grants-batch.test.tsx src/pages/__tests__/permission-detail-focus.test.tsx src/pages/FeatureAccess.test.tsx src/pages/FeaturePermissionGrantsPrimaryAction.test.tsx
pnpm --config.verify-deps-before-run=false --filter @ap/feature-screens run test src/features/admin/permissions/__tests__ src/lib/api/__tests__/path.test.ts
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/feature-screens run typecheck
pnpm --config.verify-deps-before-run=false --filter @ap/components --filter @ap/menu-access --filter @ap/feature-screens run lint
git diff --check
```

The permissions suite emitted the existing jsdom navigation diagnostics and exited successfully. A single isolated run of the same four existing Access cases measured 3.39 s and 335,428 KiB peak RSS before the rewrite, and 3.57 s and 334,508 KiB afterward. These are test-process measurements. Production runtime and bundle size are unmeasured.

<!-- W-3764b-FIX6-DONE -->
