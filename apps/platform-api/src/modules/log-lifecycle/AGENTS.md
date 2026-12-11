# log-lifecycle module

Owns the development project of a model, its append-only history and its validation rounds, plus the validation request queue (ADR-0117) and the Gate decision. Design: `docs/design/features/log-lifecycle/README.md`; API: [Log Lifecycle](../../../../../docs/architecture/platform-api/api/log-lifecycle.md). «Append-only» below always means: DB trigger plus no UPDATE/DELETE grant.

## Invariants

Quoted sections below are in the API contract.

- **CPLLC-13** · `apps/platform-api/src/modules/log-lifecycle/domain/vf-human-input.ts` · Changing VF decision text or secret-text validation also affects the VF repository claim parser — update shared vectors first and compare rules against the pinned VF commit · check: `packages/sdk/contract-schemas/fixtures/vf-apply-reason-vectors.json`
- **CPLLC-14** · `apps/platform-api/src/modules/log-lifecycle` · Changing stored rationale, observed text or vendor text also affects both retention and `excerptDelete` via `erase_excerpts` — check coverage under ADR-0185 decision 11 · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/vf-recommendation-erase.integration.test.ts`
- **LLC-02** · `apps/platform-api/src/modules/log-lifecycle` · One open project per model: the partial unique index is the judge and a violation maps to `open_project_exists` · two open projects would split one model's history · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-03** · `apps/platform-api/src/modules/log-lifecycle/domain/stage-transitions.ts` · For stage moves, see “Stage transitions”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/stage-transitions.test.ts`
- **LLC-04** · `apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-write.ts` · For event or Round sequences, see “History and sequence allocation”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-05** · `apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-write.ts` · For Round creation or close, see “Rounds”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-06** · `apps/platform-api/src/modules/log-lifecycle` · Commit row changes, project events and body-free audit together using the shared audit schema. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-07** · `apps/platform-api/src/modules/log-lifecycle/round-actions.ts` · For manual Round evidence, see “Manual validation attachment”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-evidence.integration.test.ts`
- **LLC-08** · `apps/platform-api/src/modules/log-lifecycle/round-actions.ts` · For evidence Entity Links, see “Manual validation attachment”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-evidence.integration.test.ts`
- **LLC-12** · `apps/platform-api/src/modules/log-lifecycle` · Set `authorizeAtCommit` on lifecycle actions, dataset suite run and explorer handoff; keep dispatcher hook order. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/final-judgment.test.ts`
- **LLC-14** · `apps/platform-api/src/modules/log-lifecycle` · For Lifecycle access or input validation, see “Request visibility and validation”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-15** · `apps/platform-api/src/modules/log-lifecycle/domain/validation-issue-input.ts` · For issue comment secret checks, see “Comment field errors”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/validation-issue-rich-comment.integration.test.ts`
- **LLC-16** · `apps/platform-api/src/modules/log-lifecycle/lifecycle-endpoints.ts` · For Round evidence projection, see “Manual validation attachment”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-evidence.integration.test.ts`

## Human validation records (#1808 N1/N2)

- Attempt Revision reads: [LRL-07/14](../log-rules/AGENTS.md#invariants).

- Use log-knowledge's barrel for write-side Model/SW lookups; keep Round attachment and Entity Link readers bound to the same owner visibility.
- Check authority as the last statement after lock waits, at READ COMMITTED. LLC-12 limits `authorizeAtCommit` to capability, role and human checks. Skip target reads, state changed by the action and redundant per-lock checks. The dispatcher judges after idempotency under its savepoint; worker writes use `workerWrite` and need a savepoint before mapping a DB error. Evidence handoff locks and rechecks locally because the explorer calls it on its transaction.
- Keep the hierarchy's missing/moved/foreign outcome aligned with the menu Source's `HierarchyFailure('deleted')`.

- Keep `VALIDATION_ISSUE_LIMITS` and SQL checks aligned, and mirror the issue-transition table in its DB guard.
- Lock project, then Round, then owner access. Lock the project for both a citing comment and file deletion. Share citation validation and file-delete reason rules with Item comments/files (LKN-08/09), and tombstone archived files through the Attachments barrel. Shared secret checks: [LKN-05](../log-knowledge/AGENTS.md#invariants).
- **LLC-17** Link issue uploads and record file history atomically through Attachments. Use ATT-12/14/15 for audit, preview and erasure. Received logs: ATT-16.
- **LLC-18** Use `vfDecisionReason` for all claim-bound reasons, including auto decisions. Recheck on apply creation and delivery. Retire an invalid frozen apply once and coordinate vectors with VF (CPLLC-13).

### VF review

- Read [VF worker REST](../../../../../docs/architecture/platform-api/api/log-lifecycle.md#worker-rest-for-vf-review) before changing admission, payloads or decisions. **LLC-19** Check both SDK shape and server admission when changing snapshot caps or opaque digest handling.
- **LLC-20** Keep VF's exact `checkId|target` spelling and its workspace/request/revision uniqueness.
- **LLC-21**, **LLC-22** Keep classification, fixed reason and decision digest aligned with the VF 0.1 contract. Carry/apply eligibility compares four item digests, apply freshness compares the set digest, and a new submission checks all five plus revision.
- **LLC-23** Keep the waiting-time trigger and queue/Round derivation aligned on the four item digests, and the SQL and TypeScript defect predicate aligned on the decision's own revision.
- **LLC-24** Exclude carried applies before candidate locking unless the worker declares boolean `carriedDecisions: true` (VF 0.1 rejects them).
- **LLC-25**, **LLC-26** Admit log refs against the pinned Round sample; resolve similar cases only in the same viewer-bound read.
- **LLC-27** Erase recommendation rationale and expected/observed text through the same erasure function as the retention and Admin paths (CPLLC-14). Preserve classification and references.

## Validation request queue

- Suite ports: [LDS-10/12](../log-datasets/AGENTS.md#invariants).

- Align state, SQL guards (`REQUEST_RESTORE`) and lease/cancel predicates with the API.
- Requeue expired leases before claiming, then apply profile and VF capability predicates in the candidate select before locking. This leaves eligible requests claimable regardless of earlier incompatible candidates.
- Source ACL and human session gate excerpt reads. Keep excerpt text out of list, audit and notifications and use `log_lifecycle.erase_excerpts` for both the daily job and Admin action.
- Recheck worker lease, owner and token in the archive slot. Audit before storage. Keep reverse evidence viewer-bound and body-free. Opinions and worker identity stay outside result, verdict, Gate, regression and VF receipt.

## Gate decision

- Lock project then Round, matching `roundOpen`. Bump the project version with every decision and move the stage on approval in the same transaction. Keep request verdicts independent of the Gate.
- Keep Round and suite subjects exclusive. Use the lifecycle ports on the caller transaction. Start suite retention at suite finish.
