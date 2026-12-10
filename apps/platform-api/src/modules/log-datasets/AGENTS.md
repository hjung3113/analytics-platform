# log-datasets module

Owns the test datasets of the log domain: dataset, its immutable revisions, the candidates that become datasets, expected baselines, regression suites and suite runs, comparison, coverage, and result review labels.
Design: `docs/design/features/log-test-datasets/README.md`; API: `docs/architecture/platform-api/api/log-datasets.md`. Dataset ≠ data-collection Source; Baseline ≠ metric Baseline (`GLOSSARY.md`).

## Invariants

- Reuse the log-lifecycle sample parser/digest and barrel request/result ports. Read spec pins via log-knowledge. For RuleSet Revision resolution, see [LRL-14](../log-rules/AGENTS.md#invariants). Use the Source port without importing synthetic/dev code.
- Finish Source I/O before dataset locking. Lock dataset before baseline, then supersede the previous approval before approving a new one.
- Change suite classification with its unit test and the table in [the API contract](../../../../../docs/architecture/platform-api/api/log-datasets.md).

- **LDS-01** · `apps/platform-api/src/modules/log-datasets/repositories/dataset-read.ts` · For dataset visibility, see [Dataset visibility][lds-01]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts`
- **LDS-02** · `apps/platform-api/src/modules/log-datasets/repositories/dataset-write.ts` · For revision writes, see [Writes][lds-02]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts`
- **LDS-06** · `apps/platform-api/src/modules/log-datasets` · For write transactions or audit detail, see [Audit][lds-06]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts`
- **LDS-07** · `apps/platform-api/src/modules/log-datasets` · For baseline or event mutability, see [Baselines][lds-07]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/baselines.integration.test.ts`
- **LDS-08** · `apps/platform-api/src/modules/log-datasets/baseline-actions.ts` · For baseline approval or draft copying, see [Baselines][lds-07]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/baselines.integration.test.ts`
- **LDS-10** · `apps/platform-api/src/modules/log-datasets/repositories/suite-write.ts` · For run state or storage, see [Suite run reads and storage][lds-10]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/suite-runs.integration.test.ts`
- **LDS-11** · `apps/platform-api/src/modules/log-datasets/suite-actions.ts` · For suite run submission, see [Suites and runs][lds-11]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/suite-runs.integration.test.ts`
- **LDS-12** · `apps/platform-api/src/modules/log-datasets/domain/comparison.ts` · For comparison inputs, see [Comparison][lds-12]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/comparison.integration.test.ts`
- **LDS-13** · `apps/platform-api/src/modules/log-datasets/domain/comparison.ts` · For comparison classification, see [Comparison][lds-12]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/comparison.integration.test.ts`
- **LDS-14** · `apps/platform-api/src/modules/log-datasets/review-label-actions.ts` · For review label writes, see [Review label writes][lds-14]. · check: `apps/platform-api/src/modules/log-datasets/__tests__/comparison.integration.test.ts`
- **LDS-03** · `apps/platform-api/src/modules/log-datasets/dataset-endpoints.ts` · Recompute availability in datasetDetail for the latest revision only. Older revisions stay unchecked. Persist no verdict. · check: `apps/platform-api/src/modules/log-datasets/__tests__/log-datasets.integration.test.ts:404`
- **LDS-09** · `apps/platform-api/src/modules/log-datasets/baseline-endpoints.ts` · Compute approved baseline staleness on read only, with Source-owner ACL before probing. Denied or unchecked comparisons stay unknown. Persist no read verdict. · check: `apps/platform-api/src/modules/log-datasets/__tests__/baselines.integration.test.ts:594`

## API contract references

[lds-01]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#dataset-visibility
[lds-02]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#writes
[lds-06]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#audit
[lds-07]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#baselines-1478-d-b
[lds-10]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#suite-run-reads-and-storage
[lds-11]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#suites-and-runs-1479-d-c
[lds-12]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#comparison-coverage-review-labels-rerun-diff-1480-d-d
[lds-14]: ../../../../../docs/architecture/platform-api/api/log-datasets.md#review-label-writes
