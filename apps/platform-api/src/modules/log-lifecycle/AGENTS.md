# log-lifecycle module

Owns Model projects, Rounds, history, validation queue (ADR-0117) and Gate. Design: `docs/design/features/log-lifecycle/README.md`. [API](../../../../../docs/architecture/platform-api/api/log-lifecycle.md). History is append-only by DB trigger and grants.

## Invariants

Quoted sections are in the API contract.

- **CPLLC-13** · `apps/platform-api/src/modules/log-lifecycle/domain/vf-human-input.ts` · For VF decision or secret-text changes, update shared vectors first. Check the claim parser at the pinned VF commit · check: `packages/sdk/contract-schemas/fixtures/vf-apply-reason-vectors.json`
- **CPLLC-14** · `apps/platform-api/src/modules/log-lifecycle` · For stored rationale, observed or vendor text changes, check retention and `excerptDelete` via `erase_excerpts` (ADR-0185 d11) · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/vf-recommendation-erase.integration.test.ts`
- **LLC-02** · `apps/platform-api/src/modules/log-lifecycle` · Use the partial unique index to enforce one open project per model. Map violations to `open_project_exists` · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-03** · `apps/platform-api/src/modules/log-lifecycle/domain/stage-transitions.ts` · For stage moves, see “Stage transitions”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/stage-transitions.test.ts`
- **LLC-04** · `apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-write.ts` · Allocate sequences per “History and sequence allocation”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-05** · `apps/platform-api/src/modules/log-lifecycle/repositories/lifecycle-write.ts` · For Round creation or close, see “Rounds”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-06** · `apps/platform-api/src/modules/log-lifecycle` · Commit row changes, project events and body-free audit together using the shared audit schema. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-07** · `apps/platform-api/src/modules/log-lifecycle/round-actions.ts` · For manual Round evidence, see “Manual validation attachment”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-evidence.integration.test.ts`
- **LLC-08** · `apps/platform-api/src/modules/log-lifecycle/round-actions.ts` · For evidence Entity Links, see “Manual validation attachment”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-evidence.integration.test.ts`
- **LLC-12** · `apps/platform-api/src/modules/log-lifecycle` · Keep `authorizeAtCommit` only where post-write differs from `authorize`; dispatcher runs `authorizeAtCommit ?? authorize`. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/final-judgment.test.ts`
- **LLC-14** · `apps/platform-api/src/modules/log-lifecycle` · Apply “Request visibility and validation” to Lifecycle access and inputs. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/log-lifecycle.integration.test.ts`
- **LLC-15** · `apps/platform-api/src/modules/log-lifecycle/domain/validation-issue-input.ts` · For issue comment secret checks, see “Comment field errors”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/validation-issue-rich-comment.integration.test.ts`
- **LLC-16** · `apps/platform-api/src/modules/log-lifecycle/lifecycle-endpoints.ts` · For Round evidence projection, see “Manual validation attachment”. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-evidence.integration.test.ts`
- **LLC-28** · `apps/platform-api/src/modules/log-lifecycle/round-actions.ts` · Store summary references in `result_sent`. Keep the recipient out of audit · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-result-send.integration.test.ts`
- **LLC-29** · `apps/platform-api/src/modules/log-lifecycle` · Store the Round's pinned ID when present in `after.softwareId` so N−1 hides Round-scoped events from viewers without software access · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-logs.integration.test.ts`

## Human validation records (#1808 N1/N2)

- Attempt Revision reads: [LRL-07/14](../log-rules/AGENTS.md#invariants).

- Use log-knowledge's barrel for write-side Model/SW lookups; keep Round attachment and Entity Link readers bound to the same owner visibility.
- Recheck authority last after locks at READ COMMITTED. Dispatcher runs `authorizeAtCommit ?? authorize` after idempotency under its savepoint; keep `authorizeAtCommit` only when post-write differs (LLC-12). Use a `workerWrite` savepoint before mapping DB errors. Lock and recheck handoff on explorer tx.
- Map missing/moved/foreign hierarchy targets to the menu Source's `HierarchyFailure('deleted')`.

- Match SQL checks to `VALIDATION_ISSUE_LIMITS` and the issue-transition table.
- Lock project, then Round, then owner access. Lock the project for both a citing comment and file deletion. Share citation validation and file-delete reason rules with Item comments/files (LKN-08/09), and tombstone archived files through the Attachments barrel. Secret checks: [LKN-05](../log-knowledge/AGENTS.md#invariants).
- **LLC-17** Link issue uploads and file history atomically through Attachments (ATT-12/14/15). For log reads, deletion and replay, see “Received Round logs” and ATT-16.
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
- Requeue expired leases, then filter candidates by profile and VF capability before locking so earlier incompatible requests never block eligible ones.
- Source ACL and human session gate excerpt reads. Keep excerpt text out of list, audit and notifications and use `log_lifecycle.erase_excerpts` for both the daily job and Admin action.
- Recheck worker lease, owner and token in the archive slot. Audit before storage. Keep reverse evidence viewer-bound and body-free. Opinions and worker identity stay outside result, verdict, Gate, regression and VF receipt.

## Gate decision

- Lock project then Round, matching `roundOpen`. Bump the project version with every decision and move the stage on approval in the same transaction. Keep request verdicts independent of the Gate.
- Keep Round and suite subjects exclusive. Use the lifecycle ports on the caller transaction. Start suite retention at suite finish.
