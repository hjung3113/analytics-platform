## Feature implementation addendum

Follow the [feature guide](../../../docs/agents/feature-implementation.md) and [backend guide](../../../apps/platform-api/AGENTS.md) for module boundaries, shared fixtures and checks.

Use only the worktree's absolute `.review/env.verify` for DB-backed tests. Integration resets and reseeds the issue DB, so check that the target is your own `platform_<n>` on port 5439, never the dev DB on 5434. Run application checks as `platform_app`. Before migrating, check that `DATABASE_URL_MIGRATE` targets the same isolated DB. Leave other env files and the shared container alone.
