# Feature addendum to 00-IMPL-RULES.md (read both) — launch mode `feature`

Run every feature command from the repository root (`pnpm --filter @ap/platform-api-ops <script>`); root lint/typecheck/test/build stay conductor-owned.

1. Read `docs/agents/feature-implementation.md`, `apps/platform-api/AGENTS.md` and every module `AGENTS.md`
   you touch, plus `apps/platform-api/docs/02-domain-module-boundaries.md` §Approved cross-module
   surfaces.
2. Run `pnpm --filter @ap/platform-api test` for the unit gate. This unit gate overrides the shared focused-run rule and clears DB connection variables.
   For integration run only the files you added or touched:
   `PLATFORM_API_ENV_FILE=<abs worktree>/.review/env.verify pnpm --filter @ap/platform-api test:integration <files>`.
   The issue DB on port 5439 is truncated and reseeded for that run. Use the low-privilege `platform_app` runtime role.
   A migration may run against your own `platform_<n>` issue DB after checking that the provided file's
   `DATABASE_URL_MIGRATE` names that database on 5439. Load that file's exported values for
   `pnpm --filter @ap/platform-api db:migrate`. Use only the worktree's `.review/env.verify`.
   Leave other env files and the shared container alone. The [conductor gate](../PROFILE.md#verify) covers the full suite and grants checks on unchanged tests.
3. Behaviour-preserving refactor: the error code, HTTP status and `fields[].path`/`code` of every existing failure
   path stay byte-identical.
4. Shared seed helpers live in `apps/platform-api/src/test-support/`; reuse them instead of new ad-hoc seeds.
5. You may run `pnpm --filter @ap/platform-api-ops feature:typecheck` and the backend's typecheck.
   Generate migration snapshots with `pnpm --filter @ap/platform-api db:generate`.
   Use the feature test and migration commands in rule 2 for DB work.
6. For hand-written SQL use existing patterns: pg-boss inserts list every column as in
   `0051_voc_cluster_autogen_shadow.sql`; wrap `CASE … THEN … END` in a plpgsql `IF` in parentheses.

7. Before finishing, lint what you touched:
    - Under `apps/platform-api`, `packages/feature/screens` or `packages/feature/shared`: run that package's `pnpm --filter <pkg> lint` and fix what it reports. Never pass these files to Biome (`check` or `format`); ESLint has no formatter step. Rule correspondence with the former Biome lint: `docs/integration/platform-packages.md` §6.
