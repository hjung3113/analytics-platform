# log-rules module

Owns the validation rule catalog the external Validator reports over a service token. Design: `docs/design/features/log-rules/README.md` (ADR-0122); API: `docs/architecture/platform-api/api/log-rules.md`.
Contract E2E: `apps/platform-e2e/tests-real/log-rules.admin.real.spec.ts` (synthetic fixture, run on the host, not in CI).

## Report and coverage

- LRL-07 caller is `apps/platform-api/src/modules/log-lifecycle/attempt-rule-set.ts:65`. Check read matching in `apps/platform-api/src/modules/log-rules/__tests__/revision-match.test.ts`.

- LRL-04: For the 2 MiB report limit, 8 MiB transport limit or validation order, read “Body size is judged before parsing” and “Validation order” in [Report](../../../../../docs/architecture/platform-api/api/log-rules.md#report). Check `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts:368` and `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts:378`.
- Bump the coverage digest prefix if canonicalization changes. Read catalog before the Knowledge Lookup model lock. Use the pool in `coverageSummary` to keep model locks out of iterations. Inject the coverage port in server assembly.

## Invariants

- **LRL-01** · `apps/platform-api/src/modules/log-rules/report-route.ts` · For report authorization, see [Report][lrl-01]. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-02** · `apps/platform-api/src/modules/log-rules/domain/report.ts` · For accepted report fields, see [Report][lrl-01]. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-05** · `apps/platform-api/src/modules/log-rules/report-service.ts` · For report replay or supersession, see [Idempotency and supersession][lrl-05]. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-06** · `apps/platform-api/src/modules/log-rules/repositories/report-write.ts` · For report mutability, see [Storage notes][lrl-06]. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts`
- **LRL-08** · `apps/platform-api/src/modules/log-rules` · For synthetic reporter imports, see [Synthetic reporter][lrl-08]. · check: `apps/platform-api/src/modules/log-rules/__tests__/synthetic-reporter.test.ts`
- **LRL-09** · `apps/platform-api/src/modules/log-rules/catalog-endpoints.ts` · For catalog endpoints, see [Catalog reads][lrl-09]. · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-10** · `apps/platform-api/src/modules/log-rules/repositories/catalog-read.ts` · Read accepted, unsuperseded reports and derive revision order/current/diff from reported `supersedes`. · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-16** · `apps/platform-api/src/modules/log-rules/repositories/catalog-read.ts` · Every allowed sort pages stably across ties, with no repeat or skip in a five-page walk · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-17** · `apps/platform-api/src/modules/log-rules/repositories/catalog-read.ts` · Return targets in declared order with exact stored requirement ID strings. Only coverage matches them to Log Knowledge keys by exact equality · check: `apps/platform-api/src/modules/log-rules/__tests__/catalog-read.integration.test.ts`
- **LRL-11** · `apps/platform-api/src/modules/log-rules/domain/coverage.ts` · For rule coverage computation, see [Coverage][lrl-11]. · check: `apps/platform-api/src/modules/log-rules/__tests__/coverage.integration.test.ts`
- **LRL-13** · `apps/platform-api/src/modules/log-rules/coverage-port.ts` · Pass the current viewer into coverage and summary; hidden Model/SW yields `model_unknown` without details. · check: `apps/platform-api/src/modules/log-rules/__tests__/coverage.integration.test.ts`
- **LRL-14** · `apps/platform-api/src/modules/log-rules/coverage-port.ts` · For revision matching or dataset validation, see [Coverage][lrl-11]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/rule-scope-check.test.ts`
- **LRL-15** · `apps/platform-api/src/modules/log-rules/coverage-port.ts` · For Model or SW options, see [Coverage][lrl-11]. · check: `apps/platform-api/src/modules/log-rules/__tests__/coverage.integration.test.ts`
- **LRL-07** · `apps/platform-api/src/modules/log-rules/report-service.ts` · Persist resolved `result_ref = resultRef ?? revision`. Lifecycle resolves the attempt’s `rule_set_revision` via the coverage port using exact matching and preserving ambiguity. · check: `apps/platform-api/src/modules/log-rules/__tests__/report.integration.test.ts:249`

## API contract references

[lrl-01]: ../../../../../docs/architecture/platform-api/api/log-rules.md#report
[lrl-05]: ../../../../../docs/architecture/platform-api/api/log-rules.md#idempotency-and-supersession
[lrl-06]: ../../../../../docs/architecture/platform-api/api/log-rules.md#storage-notes
[lrl-08]: ../../../../../docs/architecture/platform-api/api/log-rules.md#synthetic-reporter
[lrl-09]: ../../../../../docs/architecture/platform-api/api/log-rules.md#catalog-reads-r-b-1492
[lrl-11]: ../../../../../docs/architecture/platform-api/api/log-rules.md#coverage-r-d-1494
