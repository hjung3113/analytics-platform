# log-datasets module

Owns the test datasets of the log domain: dataset, its immutable revisions, the candidates that become datasets, expected baselines, regression suites and suite runs, comparison, coverage, and result review labels.
Design: `docs/design/features/log-test-datasets/README.md`; API: `docs/architecture/platform-api/api/log-datasets.md`. Dataset ≠ data-collection Source; Baseline ≠ metric Baseline (`GLOSSARY.md`).

## Invariants

- Reuse the log-lifecycle sample parser/digest and barrel request/result ports. Read spec pins via log-knowledge. Use the Source port without importing synthetic/dev code.
- Finish Source I/O before dataset locking. Lock dataset before baseline, then supersede the previous approval before approving a new one.
- Change suite classification with its unit test and the table in [the API contract](../../../../../docs/architecture/platform-api/api/log-datasets.md).

- **LDS-01** · `apps/platform-api/src/modules/log-datasets/repositories/dataset-read.ts` · Scope every statement by workspace and dataset visibility; return absence for hidden ids. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts`
- **LDS-02** · `apps/platform-api/src/modules/log-datasets/repositories/dataset-write.ts` · Keep revisions immutable in SQL; allocate sequence under the dataset lock and refuse duplicate digests. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts`
- **LDS-06** · `apps/platform-api/src/modules/log-datasets` · Commit writes and audit together; keep input bodies out of the shared audit schema. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts`
- **LDS-07** · `apps/platform-api/src/modules/log-datasets` · Only drafts can change; keep baseline events append-only in SQL. · check: `apps/platform-api/src/modules/log-datasets/__tests__/baselines.integration.test.ts`
- **LDS-08** · `apps/platform-api/src/modules/log-datasets/baseline-actions.ts` · Approve through the session-only sensitive right, record self-approval and refuse attempt-driven approval. · check: `apps/platform-api/src/modules/log-datasets/__tests__/baselines.integration.test.ts`
- **LDS-10** · `apps/platform-api/src/modules/log-datasets/repositories/suite-write.ts` · Keep runs and items immutable in SQL; derive state through the lifecycle request port. · check: `apps/platform-api/src/modules/log-datasets/__tests__/suite-runs.integration.test.ts`
- **LDS-11** · `apps/platform-api/src/modules/log-datasets/suite-actions.ts` · Lock before counting active runs, idempotently resolve approved baselines and check Source ACL before writing. · check: `apps/platform-api/src/modules/log-datasets/__tests__/suite-runs.integration.test.ts`
- **LDS-12** · `apps/platform-api/src/modules/log-datasets/domain/comparison.ts` · Compare the pinned baseline and last successful result through the lifecycle port on the same transaction. · check: `apps/platform-api/src/modules/log-datasets/__tests__/comparison.integration.test.ts`
- **LDS-13** · `apps/platform-api/src/modules/log-datasets/domain/comparison.ts` · An unclassified or non-comparable item is never a pass. · check: `apps/platform-api/src/modules/log-datasets/__tests__/comparison.integration.test.ts`
- **LDS-14** · `apps/platform-api/src/modules/log-datasets/review-label-actions.ts` · Append labels only for a matching item/revision/rule, under the session manage right; preserve both inputs and classification. · check: `apps/platform-api/src/modules/log-datasets/__tests__/comparison.integration.test.ts`
- **LDS-03** · `apps/platform-api/src/modules/log-datasets/dataset-endpoints.ts` · Recompute availability in datasetDetail for the latest revision only. Older revisions stay unchecked. Persist no verdict. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts:404`
- **LDS-09** · `apps/platform-api/src/modules/log-datasets/baseline-endpoints.ts` · Compute approved baseline staleness on read only, with Source-owner ACL before probing. Denied or unchecked comparisons stay unknown. Persist no read verdict. · check: `apps/platform-api/src/modules/log-datasets/__tests__/baselines.integration.test.ts:594`
