# VOC Module Agent Guide

## Ownership

- VOC owns VOC records, VOC clusters, reporter-facing VOC status, public updates, and VOC-specific read models.
- VOC Clusters is a separate module directory (`../voc-clusters/`) but logically owned by VOC. Recommendations and pre-submit peers live under this module.

## Invariants

- VOC means customer or user-submitted voice.
- Reporter-facing VOC status is separate from Task status; Task Done or Released must not automatically mark a VOC as resolved.
- Public updates are distinct from internal comments.
- **VOC-01** · `apps/platform-api/src/modules/voc/authorization.ts` · The FO ADR-0031 visibility rule (Managed System in the actor's `voc.read` scope, or the actor reported it) has one definition whose SQL face (`similarVocVisibilityPredicate`) and object face (`isVocVisibleToActor`) admit the same VOCs; they change together and no fourth face is added · two copies of one visibility rule drift and open a read path · check: `apps/platform-api/src/modules/voc/__tests__/voc-visibility-predicate.integration.test.ts`
  - `similarVocVisibilityPredicate` (SQL; callers pass the row alias)
  - `isVocVisibleToActor` (already-loaded rows with a loaded scope)
  - `canReadVocAsSource` (one subject through `CheckService`; the only source-VOC read for Findings, Task Requests and Entity Links, exported from `index.ts`)
  - They must change together. `__tests__/voc-visibility-predicate.integration.test.ts` pins the first two, including an SQL/object agreement matrix, and the callers' route tests pin the third. Do not add a fourth.
- The VOC public-read rule (ADR-0110 decision 3: reporter, or `voc.read_public ∪ voc.read ∪ voc.triage` scope, or the 「플랫폼」 system) is a separate rule in `public-read/` with its own SQL and object faces (`publicVocVisibilityPredicate`, `isVocPubliclyVisible`).
  - Do not merge it into the FO ADR-0031 faces above, and do not add `voc.read_public` to `actorEffectiveScope`: that would open every operator, peer, recommendation, cluster and dashboard path.
  - Public responses are built from the allowlist in `@ap/feature-shared` (`vocs/public-view.ts`), never by deleting fields from an operator object.

## Cross-System Rules

- VOC may create Finding through the approved application command.
- VOC links to Findings, Tasks, and other entities through `entity_links`.
- Convenience projections are allowed only when canonical history remains in `entity_links`.

## Embedding And Recommendations

Provider, ingestion, threshold, and the recommendation HTTP surface are FO ADR-0034 (D2, D4, D5, D6); D4 reuses `similarVocVisibilityPredicate`. Do not restate those rules here.

## Verification

- Test reporter-facing status transitions, public update behavior, VOC-to-Finding creation, cluster-to-Finding creation, and forbidden Survey Response-to-VOC paths when touched.

## Close-out contract (FO ADR-0067)

- Ordinary reporters cannot supply owner fields; privileged overrides require server `voc.triage`.
- Explicit invalid values reject; absent/invalid automatic defaults fall through to the visible scoped unassigned queue with an Admin warning. Authorized null opts out; omission requests defaults.
- Persist Actor/team ownership while staying untriaged; safe response/audit metadata excludes private candidate IDs for Reporter. Source/link repairs use the injected Dashboard recorder.

## Accepted close-out additions (FO ADR-0068)

- VOC owns Cluster suggestion state/job/cursor/caps and paid-preview ledger/budgets/cleanup. Keep shadow measurement and saved recommendations separate.
- Automatic pairs write no Cluster/member/decision/domain-audit rows; human confirmation uses VOC Clusters' exported commands in the same transaction. Do not add a system actor or foreign repo access.
- Follow FO ADR-0068's coordinated admission lock order.
- Paid preview is explicit-click, bounded, zero automatic retries, with atomic four-budget Postgres reservation and fresh visibility on completion/replay.
- API authority: `docs/architecture/platform-api/api/voc.md`; suggestion and preview fields are shipped in `docs/product/features/15-data-contracts.md`.
