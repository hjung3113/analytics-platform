# VOC Clusters Module Agent Guide

## Ownership

- VOC Clusters owns `voc_cluster.voc_clusters` and `voc_cluster.voc_cluster_members`, the `/voc-clusters/*` routes, bulk public-update application, and the cluster-to-Finding commands in `conversion.ts` (create, link existing, unlink).
- The autogen shadow job (FO ADR-0054, `../voc/jobs/cluster-autogen-shadow.ts`) records measurement rows only and never creates clusters, members, or audit events.

## Invariants

- **VCL-01** · `apps/platform-api/src/modules/voc-clusters/service.ts` · Cluster read and mutation authority is the Finding capability pair, not a VOC capability: `canReadCluster` and `canManageCluster` use `finding.read` / `finding.manage` with `requireElevatedRole: true`, and a write without `finding.manage` persists nothing · a cluster is Finding work, so VOC rights must not mutate it · check: `apps/platform-api/src/modules/voc-clusters/__tests__/mutation-authz-audit.integration.test.ts`
- **VCL-02** · `apps/platform-api/src/modules/voc-clusters/service.ts` · Cluster detail and list omit members the actor cannot read and report `member_count` as the count of readable members; a member the actor reported stays visible without `voc.read` scope · an unreadable member must be omitted, not masked · check: `apps/platform-api/src/modules/voc-clusters/__tests__/member-visibility.integration.test.ts`
  - Member visibility delegates to VOC's `isVocVisibleToActor` (`isAuthorizedMember`) and additionally requires a non-archived VOC in the cluster's own Managed System; the predicate is not copied.
- **VCL-03** · `apps/platform-api/src/modules/voc-clusters/conversion.ts` · A cluster, its Finding, and any link between them must share a Managed System (`assertLinkManagedSystemCompatibility` guards create-finding and link-finding); a cross-System target persists nothing · a link across Systems would leak one System's record into another's scope · check: `apps/platform-api/src/modules/voc-clusters/__tests__/mutation-authz-audit.integration.test.ts`
- **VCL-04** · `apps/platform-api/src/modules/voc-clusters/conversion.ts` · Create Finding from a cluster runs in one transaction with the FO ADR-0015 idempotency frame and writes the Finding and the link through `../findings/commands.ts` and `../entity-links/commands.ts`, never those tables directly · a half-created Finding or link must roll back whole · check: `apps/platform-api/src/modules/voc-clusters/__tests__/mutation-authz-audit.integration.test.ts`
  - `createFindingFromCluster` may also link selected current, readable cluster members as `(voc, finding, evidence_of)`; it reuses `isAuthorizedMember` and `canReadVocAsSource`, captures Finding/VOC recovery subjects before evidence links, and fails the whole command with `not_found.record` for any invalid selection.
  - These evidence links are entity links only: they do not increment `finding.evidence_count` or create evidence highlights.
  - A Finding outside the actor's read scope is reported as `not_found.record`.
- `POST /voc-clusters/:id/request-task` is hosted here, but the Task Request write is `taskRequestsService.createFromVocCluster` (FO ADR-0028); a cluster cannot create a Task directly.

## Cross-System Rules

- Bulk public updates reuse the injected VOC `postPublicUpdate`; do not write Public Updates from this module.

## Verification

- Test member visibility for a reporter-only and an out-of-scope actor, cross-Managed-System link rejection, the missing-grant error shape on link/unlink, idempotent replay of create/link/unlink, and the audit and `entity_links` side effects when touched.

## Close-out contract (FO ADR-0067)

- FO ADR-0067 responsibility writes belong to destination Finding/Task Request commands; wire Cluster sources through those seams, preserving same-system links and replay/audit.
- Cluster routing never grants permissions or writes target assignment tables.

## Suggestion confirmation boundary (FO ADR-0068)

- Suggestions are VOC-owned operational records, not Cluster rows. Only human confirmation invokes exported Cluster creation/member/confirmation commands, with human provenance and atomic suggestion/Cluster audits.
- Suggestion writers acquire the workspace recovery lock first, serializing with unchanged recovery-first manual/saved membership writers; a new member during review makes suggestion confirmation stale.
- Keep manual draft behavior and saved join-newest unchanged; no system actor, auto-origin/provisional/discard columns, or pre-accept domain use guards.
- Never accept suggestion UUIDs as linkable/execution source Clusters.
