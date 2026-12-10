# log-rules module

Owns the validation rule catalog the external Validator reports over a service token. Design: `docs/design/features/log-rules/README.md` (ADR-0122); API: `docs/architecture/platform-api/api/log-rules.md`.
Contract E2E: `apps/platform-e2e/tests-real/log-rules.admin.real.spec.ts` (synthetic fixture, run on the host, not in CI).

## Invariants

- Keep report validation order JSON → shape/limits → controls → secrets → duplicates. Bump the coverage digest prefix if canonicalization changes.
- Read catalog before the Knowledge Lookup model lock; use the pool in `coverageSummary` so model locks do not span iterations. Inject the coverage port through server assembly to preserve dependency direction.

- **LRL-01** · `apps/platform-api/src/modules/log-rules/report-route.ts` · Gate reports on token-only `validation.catalog.report`: token scope intersected with the owner's grants, with no Admin bypass. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-02** · `apps/platform-api/src/modules/log-rules/domain/report.ts` · Refuse extra report keys. Keep bodies, thresholds, parameters and scripts out of storage and logging. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-05** · `apps/platform-api/src/modules/log-rules/report-service.ts` · Under one workspace report lock, check replay, supersede, insert snapshots and audit in one transaction. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-06** · `apps/platform-api/src/modules/log-rules/repositories/report-write.ts` · Keep rows insert-only in SQL except for the supersede marker. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-08** · `apps/platform-api/src/modules/log-rules` · Keep the cross-package synthetic reporter out of production imports. · check: `apps/platform-api/src/modules/log-rules/__tests__/synthetic-reporter.test.ts`
- **LRL-09** · `apps/platform-api/src/modules/log-rules/catalog-endpoints.ts` · Catalog reads are workspace-bound and read-only under `platform:view`; missing/foreign targets are absent and no rule body is returned. · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-10** · `apps/platform-api/src/modules/log-rules/repositories/catalog-read.ts` · Read accepted, unsuperseded reports and derive revision order/current/diff from reported `supersedes`. · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-16** · `apps/platform-api/src/modules/log-rules/repositories/catalog-read.ts` · Sorting by every allow-listed key pages stably across ties: no row repeats and none is skipped over five pages · a page walk that reshuffles ties shows a row twice and drops another · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-17** · `apps/platform-api/src/modules/log-rules/repositories/catalog-read.ts` · A rule detail returns its declared targets in order with requirement ids as plain strings, exactly as stored · only coverage may match them, by exact string equality with log-knowledge's requirement keys · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-11** · `apps/platform-api/src/modules/log-rules/domain/coverage.ts` · Compute coverage on read by exact match; derive partial from `support`. · check: `apps/platform-api/src/modules/log-rules/__tests__/coverage.integration.test.ts`
- **LRL-13** · `apps/platform-api/src/modules/log-rules/coverage-port.ts` · Pass the current viewer into coverage and summary; hidden Model/SW yields `model_unknown` without details. · check: `apps/platform-api/src/modules/log-rules/__tests__/coverage.integration.test.ts`
- **LRL-14** · `apps/platform-api/src/modules/log-rules/coverage-port.ts` · Preserve the dataset caller's unchecked acceptance of unresolved revisions; link only matched revisions. · check: `apps/platform-api/src/modules/log-datasets/__tests__/rule-scope-check.test.ts`
- **LRL-15** · `apps/platform-api/src/modules/log-rules/coverage-port.ts` · Use viewer-filtered Knowledge Lookup for Model/SW options, returning IDs and display text only. · check: `apps/platform-api/src/modules/log-rules/__tests__/coverage.integration.test.ts`
