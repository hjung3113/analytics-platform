# Findings Module Agent Guide

## Ownership

Findings owns Finding records, evidence highlights, finding status, evidence-first detail read models, and execution handoff commands.

## Invariants

- **FND-01** · `apps/platform-api/src/modules/findings` · A Finding keeps its immutable source columns and its source link after conversion, so the evidence stays traceable · a converted record without its source cannot be audited back · check: `apps/platform-api/src/modules/findings/__tests__/create-finding.integration.test.ts`
- **FND-02** · `apps/platform-api/src/modules/findings` · A Finding can be not actionable: the list keeps the `execution=none` filter and nothing forces every Finding into execution · not every Finding is worth executing · check: `apps/platform-api/src/modules/findings/__tests__/create-finding.integration.test.ts`
- Impact and confidence are decision inputs, not automatic priority engines.
- **FND-03** · `apps/platform-api/src/modules/findings/comments.ts` · Finding progress notes are the Finding-owned `finding.finding_comments` timeline (ADR in `docs/adr/history/feedbackops/0049-finding-task-progress-notes.md`): a note creates one row with its audit row, a status change creates one `status_change` row with the reason, and a no-op status change creates none; Task progress notes are not this module's table · the two timelines belong to two owners · check: `apps/platform-api/src/modules/findings/__tests__/progress-comments.integration.test.ts`
  - The timeline is append-only; no test attempts an UPDATE or a DELETE on it.
- **FND-04** · `apps/platform-api/src/modules/findings/comments.ts` · `GET /findings/:id/comments` is Admin, or a Developer with `finding.read` (`requireElevatedRole: true`; a User is denied before grants, even with `finding.read`) · history is an operator read · check: `apps/platform-api/src/modules/findings/__tests__/progress-comments.integration.test.ts`
- **FND-05** · `apps/platform-api/src/modules/findings/comments.ts` · `POST /findings/:id/comments` is `finding.manage` with `requireElevatedRole: false`, so an explicit grant is enough, including for a User · a grantee may add a note without the elevated role · check: `apps/platform-api/src/modules/findings/__tests__/progress-comments.integration.test.ts`

## Cross-System Rules

- Finding may request Task, create Task, or create Milestone only through application services that write required `entity_links`.
- Finding must preserve source previews for VOC and Survey evidence within permission limits.

## Verification

- Test evidence preservation, link creation, permission-limited summaries, and execution handoff errors when touched.

## Close-out contract (FO ADR-0067)

- The FO ADR-0067 owner Actor/team pair is Finding-owned; wire VOC, Cluster and Survey-response creation without deriving assignment from `created_by`.
- Target-system `finding.manage` eligibility follows source visibility (Survey personal gate first); explicit/null/default/fallback semantics keep audit/links/replay atomic.
- Source mutations use the injected Dashboard recorder; it writes only Dashboard projections.

## Survey provenance and excerpts (FO ADR-0064)

- Finding owns parent/highlight lifecycle and counters; Survey owns proposed/new protected response/approval/text extensions. Write them through Survey's seam, canonical links through Entity Links' seam, in the command transaction.
- Public Survey Finding `source_id` and Survey highlight binding/text fields are NULL after cutover. Survey-generated title/summary/provider/mutation cache and Task Request defaults contain deterministic metadata only. Keep ordinary VOC/Cluster IDs, VOC source checks and authored note text unchanged.
- Hydrate Survey highlight quotes with fresh target read/source read/exact active approval in one snapshot; deny/revoke omits text with safe unavailable local metadata. Existing highlight audience differs from result-picker suppression.
- The #1109 attachment accepts an approved selection — not a response UUID or free quote — requires source/result eligibility plus target `finding.manage`, and atomically writes binding/highlight/counter/`evidence_of`/audit/idempotency. Never add `generated_finding` to an existing Finding.
