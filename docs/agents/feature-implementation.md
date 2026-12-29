# Feature Implementation Guide

For work on feature domains: VOC, Finding, Task, Survey, Dashboard, Permission, Entity Linking. Repository conduct is in the root `AGENTS.md`; launch, review and merge are in the step files of [PROFILE.md](../../.agents/conductor/PROFILE.md). Paths are repository-root relative.

Before implementation, read every `AGENTS.md` from the root to the target folder, then the owner below of each subject you touch. A cross-system change also needs `docs/product/features/10-cross-system-workflows.md`.

## Source Of Truth

| Subject | Owner |
| --- | --- |
| Terms and stable domain invariants | `GLOSSARY.md` |
| Architectural decisions | `docs/adr/`; older feature decisions (FO ADR) in `docs/adr/history/feedbackops/` |
| Product behavior | `docs/product/features/` |
| Endpoints | `docs/architecture/platform-api/03-api-contracts.md`, `docs/architecture/platform-api/api/` |
| Permissions | `docs/architecture/platform-api/05-permission-policy.md` |
| Entity links | `docs/architecture/platform-api/06-entity-linking-contract.md` |
| Background jobs | `docs/adr/history/feedbackops/0009-background-jobs-with-pg-boss.md` |
| Database and migrations | `apps/platform-api/docs/04-database-and-migrations.md` |
| Backend module ownership | `apps/platform-api/docs/02-domain-module-boundaries.md` |
| Feature-screen documents and their precedence | `docs/design/features/README.md` |
| Routes, components, tokens | `packages/feature/screens/docs/` |

When two sources disagree:

1. An ADR wins on the decision it made. A current platform ADR wins over an FO ADR where it states so, including identity, session, layout and navigation (ADR-0097, ADR-0100).
2. `GLOSSARY.md` wins on words, not on architecture.
3. The root `AGENTS.md` wins over a folder guide.
4. Fix the stale document in the same change.

Stop and report which document must reopen when `docs/architecture/platform-api/` and `docs/product/features/` contradict each other, or when no line above settles it. Neither of those is a decision record, so picking one would invent a decision.

## UI Authority

The shipped screen is the reference for an existing surface (FO ADR-0060). A new surface follows the current platform contracts and the owner-confirmed prototype; prototype approval is in the root `AGENTS.md` §UI. Captures of the retired standalone app do not define navigation or permissions.

- Every screen is a `PageShell`, `ListShell` or `WorkbenchShell`; a special page extends one of the three (FO ADR-0020).
- Port the look of a prototype, not its plumbing: the platform owns routing, feature screens use the host seam, and rich text is TipTap (FO ADR-0002, FO ADR-0011).
- Copy follows the [product voice](../product/features/purpose.md#brand-personality). Take wording from the first source that has it: `packages/feature/screens/src/lib/copy/` and the shipped screen, the owner-confirmed prototype, `packages/feature/screens/docs/specs/`, `GLOSSARY.md`. Shipped strings live in `lib/copy`; change them there.

## Product Invariants

- VOC is AD-authenticated internal user-submitted voice; never create VOC from Survey Response.
- Finding is the bridge from evidence to execution.
- Task Request protects the Task backlog from unreviewed execution candidates.
- Task status and reporter-facing VOC status are separate state machines.
- Dashboard is an action queue surface, not a chart-only reporting page.
- Analytics Area is managed analytics-menu context, not a forced mirror of routes or code modules.
- Managed System is the MVP scope, filter, defaulting and Developer permission context; do not duplicate VOC, Survey, Task, Finding, Dashboard or Integration trees per Managed System.
- Cross-system history is canonical through `entity_links`, not convenience columns.

## Implementation Boundaries

- The product systems are bounded contexts inside the two apps, not separate deployable apps. Backend code lives in `apps/platform-api/src/modules/*`.
- Controllers parse HTTP and map responses. Application services own transactions, permissions, audits, idempotency and cross-system commands. Repositories write only tables their module owns.
- A source-shaped route does not give the source module write ownership of the target.
- Screens compose typed API hooks and shared components. The backend decides permissions.
- `packages/feature/screens/src/features/*` is frozen for new screens (ADR-0133); a new feature goes in `platform/<feature>/`. Existing folders: `home`, `voc`, `findings`, `voc-cluster`, `surveys`, `tasks`, `cross-system`, `integration`, `admin`, `api-tokens`, `log-lifecycle`, `log-datasets`.
- Findings mount at `/findings` and VOC Clusters at `/voc-clusters`. Evidence, Coverage and Links belong to Integration under `/integration/*` (FO ADR-0065). Managed System Registry, Analytics Areas, Permission Requests and workspace settings are Admin routes.
- `packages/feature/shared` imports neither app, and from the SDK only types of `@ap/contracts` (`import type`, `export type … from` or `import('…').T`, boundary rule 11). `packages/feature/screens/src/ui` calls no API and owns no domain mutation.

## Verification

What to run and when is in [steps/launch-verify.md](../../.agents/conductor/steps/launch-verify.md#verify). Feature-specific facts:

- Root `pnpm test` is DB-free and skips integration tests, so it proves nothing about stored data. DB-backed behavior needs `test:integration` on the isolated issue DB; port 5434 is the shared development DB and is never a test target. Reset grant, variables and recovery: [Test database reset authorization](../../apps/platform-api/docs/04-database-and-migrations.md#test-database-reset-authorization-4382).
- Feature gates belong to `@ap/platform-api-ops`: `pnpm --filter @ap/platform-api-ops <script>` (`check:boundaries`, `gate:*`, `feature:*`). Read `ops/platform-api/scripts/gates/AGENTS.md` before changing a baseline or allowlist.
- The feature packages lint with ESLint over the whole package. Biome covers the paths listed in `FEATURE_BIOME_SCOPE` in `ops/platform-api/paths.mjs`. It compares committed history with `origin/main`, so run it after committing. Screens CSS and JSON configs are covered by neither (not implemented).
- For a backend change, cover the permission, entity-link and audit effects it touches. For a screen change, check it on the platform host at desktop 1440.
- A docs-only change needs `pnpm docs:links`, not a gate run.

### Test Discipline

Fewer, sharper tests: each one costs time on every later change.

- Test behavior through the public surface. Assert mock calls only for external side effects.
- Search for existing coverage first. An integration test that covers the case makes a lower-level copy unnecessary.
- One concept per test; variants go in `it.each`. Leave passthrough, getters and framework behavior untested.
- Import shared helpers from `apps/platform-api/src/test-support/` and `packages/feature/screens/src/test/`. A copied helper misses later fixes: copies of `loginAs` kept logging in from one address after the shared one was fixed against rate limiting.
- A behavior-preserving backend refactor keeps the error code, HTTP status and `fields[].path`/`code`, because consumers depend on them.
- Before removing tests, list each candidate with the remaining test that covers it and get the owner's approval. Run the suite before and after.
