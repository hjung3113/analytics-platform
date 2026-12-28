# Backend Agent Guide

DB/role identity: `platform` database and `platform_*` roles. Fresh or uncut clusters run `ops/platform-api/scripts/db/cutover-0076-platform-identity.sh` (staged procedure: `apps/platform-api/docs/04-database-and-migrations.md`).

## Required Docs

- Before backend changes: `docs/architecture/platform-api/README.md`.
- Endpoint behavior: `docs/architecture/platform-api/03-api-contracts.md` + `docs/architecture/platform-api/api/`.
- Storage: `apps/platform-api/docs/04-database-and-migrations.md`. Access control and link contracts: `docs/architecture/platform-api/`.
- Before adding or moving modules: `apps/platform-api/docs/02-domain-module-boundaries.md`.
- Before writing or debugging an integration test: [integration test traps](docs/08-integration-test-traps.md) (429, 401, teardown order, tests that prove nothing).
- Before a migration, grant or `permission denied` fix: [migration traps](docs/09-migration-traps.md).

## Layer Rules

Layer boundaries live in `docs/agents/feature-implementation.md` → Implementation Boundaries. Backend additions:

- Domain services own local business rules only.
- Read models may compose approved projections but never become mutation paths.

- Mutation services type their handle `Tx` (`Db | DrizzleTx`, `db/tx.ts`) and run inside the caller's transaction; never re-introduce `type Tx = Db`.
- Read multipart bodies only through `multipartParts` (`src/lib/multipart-parts.ts`), never the plugin's `req.parts()`/`file()`/`files()`/`saveRequestFiles()`: the plugin ends the parts normally on a body without its closing boundary, and only the helper turns that into an error (#3851). `src/lib/__tests__/multipart-parts-only-path.test.ts` fails on any other call.
- Register every new drizzle migration in `migrations/meta/_journal.json` in the same chunk — drizzle silently skips an unregistered `.sql` while `db:migrate` reports success.
- A release's migrations only add: no `DROP TABLE`/`DROP COLUMN`, `RENAME`, `ALTER COLUMN … TYPE` or `SET NOT NULL`; the removing step goes in the next release. Reason: a rollback runs the previous backend on this schema (ADR-0177). `ops/platform-api/scripts/release/migration-additive-check.mjs` enforces it on main push; an exception carries `-- additive-check: allow <reason>`.
- A new value of a stored or answered enum or discriminant (`kind`, `status`) breaks compatibility: in a rolling deploy or after an image-only rollback the previous server and web reject it, and no CI run pairs a server with another release's web. An adapter port accepts a new answer key, except among the fixed fields a person saved ([§8](../../docs/integration/http-adapter-contract.md#8-버전)); a `.strict()` feature schema refuses it. What a client must not ignore needs a new discriminant or `/api/v2`.

## Cross-System Commands

- A cross-system command validates workspace ownership, checks permissions, writes the target object, writes required `entity_links`, appends required audit events, and returns data suitable for pending or optimistic UI.
- Source-shaped routes may parse the request; target object writes go through the target module's application command or an orchestration service documented in `apps/platform-api/docs/02-domain-module-boundaries.md`.
- Analytics Area is business context inside one Managed System, not an MVP permission boundary (Managed System invariant: `docs/agents/feature-implementation.md` → Product Invariants).

## Verification

- A reset, seed or DB-enabled suite needs a run-scoped grant: `TEST_DB_ALLOW_RESET=1` and `TEST_DB_RESET_TARGET=<host>:<port>/<database>` equal to the effective target of both URLs. The generated issue DB env file carries it. A direct `vitest run`, an IDE or `test:watch` session and the wrapper without it are refused before any write; `TEST_DB_NO_RESET=1` only skips the reset of an authorized target. Direct, IDE and watch workflow, the dev-database override and recovery: [04-database-and-migrations.md](docs/04-database-and-migrations.md) → Test database reset authorization.

- Narrow test non-null assertions with `src/test-support/defined.ts`.
- Cover, when touched: permission policy, entity-link side effects, API error codes, validation paths, audit events, transaction behavior. Never rely on frontend checks as the source of authorization truth.

- `src/modules/platform-port/__tests__/platform-conformance.integration.test.ts` runs the conformance kit over the real HTTP adapter via `app.inject`; an unserved port is a skipped test (the readiness table), never a pass.
- A test importing those packages is excluded from `tsconfig.json` and type-checked by `tsconfig.platform-tests.json`; `typecheck` runs both — list a new such test in both. Reason: the image build installs them from their manifest only and its `tsc` would fail with TS2307, which only main push and manual runs build, never a PR. `src/__tests__/image-build-tsconfig.test.ts` reads the manifest-only packages from `Dockerfile` and fails a PR that misses either list.
- Use the isolated issue DB and `test:integration` for DB-backed verification. After focused diagnosis, gate the whole touched module. The gate resets product tables and reseeds. Widespread mock-login 500s: run `pg_isready -h localhost -p 5434` (or the isolated port). Follow [PROFILE §Verify](../../.agents/conductor/PROFILE.md#verify).
- Use `platform_app` for queries and `platform_migrate` for migrations and teardown of audit rows and `permission.permission_requests` by `requester_actor_id` before deleting Actors. A failed delete skips later teardown and leaks fixtures into the exact-set seed check. Assert Actor deltas because Actors are shared across files.
- Run the opt-in [synthetic dataset checks](../../docs/integration/synthetic-dataset-engines.md) separately. Scale seed is for throwaway DBs.

## Invariants

- **CPAPI-01** · `apps/platform-api/migrations` · Sync with base, then append journal numbers and `when` values after its last entry, or remove only its tail with the SQL files (a revert). Re-land a reverted migration with a new `when` · check: `pnpm pr:check --diff-only`
- **CPAPI-02** · `apps/platform-api/migrations` · Column or grant changes affect application-role grants. Conductor checks the migrated DB · check: `PLATFORM_API_ENV_FILE="${ISSUE_DB_ENV:?}" pnpm --filter @ap/platform-api test:integration src/db/__tests__/role-grants-product-tables.integration.test.ts`
- Changing a backend transport or size limit also affects time and memory — measure wall time, worst event-loop delay and peak memory with a maximum-size request on a throwaway DB.
- **CPAPI-20** · `apps/platform-api/migrations` · Migrations affect integration beyond the touched module, including workspace-first indexes. The conductor runs the full gate on the recreated issue DB · check: `PLATFORM_API_ENV_FILE="${ISSUE_DB_ENV:?}" pnpm --filter @ap/platform-api test:integration`

- **API-01** · `apps/platform-api/src/config.ts` · Every `envSchema` key is an active assignment in `ops/platform-api/.env.example`, empty where an empty value means unset · a commented-out key hides a setting from operators who copy the example · check: `apps/platform-api/src/__tests__/env-example-completeness.test.ts`
- **API-02** · `apps/platform-api/src/composition/core-server.ts` · No app token is signed with an IdP credential: the attachments service gets its preview resume key only from `ATTACHMENT_PREVIEW_RESUME_KEY` (absent = a per-process key), checked through `buildServer` · reusing the OIDC client secret ties IdP secret rotation and exposure to app tokens · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/validation-issue-preview.integration.test.ts`
- **API-03** · `apps/platform-api/src/modules/platform-port/__tests__/platform-conformance.integration.test.ts` · When a declaration moves from the inline list to the SDK snapshot, keep it in the registered permission and parameter-key comparison · a request sample can miss optional key drift · check: `PLATFORM_API_ENV_FILE="${ISSUE_DB_ENV:?}" pnpm --filter @ap/platform-api test:integration src/modules/platform-port/__tests__/platform-conformance.integration.test.ts`
