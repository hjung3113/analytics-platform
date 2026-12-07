# Entity Links Module Agent Guide

## Ownership

- Entity Links owns relation registry, link creation, link visibility enforcement, and provider coordination.
- Entity Links owns link behavior even when link tables live in the `core` database schema.

## Invariants

- Cross-system optional relationships use `entity_links` unless a direct foreign key is explicitly approved.
- **ENL-01** · `apps/platform-api/src/modules/entity-links/evaluate-visibility.ts` · A `summary_visible` link exposes only the approved reporter-safe summary contract, never the target's operator object · a Reporter must learn nothing beyond the approved summary · check: `apps/platform-api/src/modules/entity-links/__tests__/entity-links.integration.test.ts`
- **ENL-02** · `apps/platform-api/src/modules/entity-links/evaluate-visibility.ts` · An `internal_only` link is hidden from a Reporter, whatever the readability of its ends · internal work must not reach the customer · check: `apps/platform-api/src/modules/entity-links/__tests__/evaluate-visibility.test.ts`
- Cross-workspace links are rejected.
- **ENL-03** · `apps/platform-api/src/modules/entity-links/commands.ts` · An ordinary source and target must resolve to the same Managed System; command-only Survey-response links are the FO ADR-0064 exception, requiring independent source Survey and target Finding authorization in one workspace · a link across Systems would leak one System's record into another's scope · check: `apps/platform-api/src/modules/entity-links/__tests__/entity-links.integration.test.ts`
  - The create-time check in `createLink` (`assertLinkManagedSystemCompatibility`) and the domain create-finding/link-finding paths are the authoritative enforcement seam.
  - No DB constraint exists because `core.entity_links` is polymorphic (`source_type`/`target_type` pick the owning table; a CHECK cannot subquery and per-type triggers would duplicate authorization in SQL).
- **ENL-04** · `apps/platform-api/src/modules/entity-links` · A link is written only for a tuple of `registeredEntityLinkPairs` (`packages/feature/shared/src/entity-links.ts`), and the DB `entity_links_tuple_check` CHECK constraint carries the same list; adding a relation type needs the shared-list entry and a migration extending the CHECK · a hand-copied list drifts from the constraint · check: `apps/platform-api/src/modules/entity-links/__tests__/entity-links.integration.test.ts`
- **ENL-05** · `apps/platform-api/src/modules/entity-links/service.ts` · `managed_system_id` is NULL only for `noManagedSystemEntityLinkPairs` (`manual_validation_attachment → validation_round`, `evidence_of`), and the DB check `entity_links_managed_system_check` carries the same list; every other tuple requires it (ADR-0123) · one list keeps the service and the DB from disagreeing · check: `apps/platform-api/src/modules/entity-links/__tests__/no-managed-system-link.integration.test.ts`
  - `LinkEndpointRow.managed_system_id` is `string | null`: a Managed-System provider reads it through `requireEndpointManagedSystemId`.
  - These tuples are command-only: `createNoManagedSystemLink` (called by the owning module in its own transaction) requires both ends' provider `canRead` and answers one `not_found.record` for an unresolved or unreadable end; the generic create, list, inventory and detach paths exclude them (`genericEntityLinkPairs`, `inventoryPredicates`).
  - A new no-Managed-System pair needs the shared-list entry, the DB check lists, a provider in the owning module, an audit detail variant, and a test of allowed, other-workspace, one-end-unreadable and missing-provider cases.

## Provider Contract

Each linkable module must provide `entity_type`, `assertExists`, `getPermissionSubject`, `getReporterSummary`, `getInternalSummary`, and `listExpectedLinks` before Entity Links or Dashboard code depends on that entity type.

## Verification

- Test source and target existence, workspace match, permissions, visibility, relation type validation, and Dashboard missing-link support when touched.

## Close-out contract (FO ADR-0067)

- FO ADR-0067 adds an injected transaction-aware Dashboard transition recorder for successful link mutations affecting recovery predicates.
- Keep links canonical; record projection transitions in the same transaction; deduplicate/no-op/replay; avoid command-barrel cycles.
- Dashboard must not write link/domain resolution decisions.

## Survey read-boundary cutover (FO ADR-0064; #740)

- Keep `core.entity_links` canonical with all statuses/history. Ordinary app SQL uses the filtered owner-backed `core.entity_links_app` view; exclude either Survey-response endpoint in every status. Revoke raw app SELECT/INSERT/UPDATE and column ACLs; no DELETE.
- Entity Links owns narrow Survey link mutations returning local link ID/inserted state only. Generic counts/cursors/detach never expose opaque Survey tuples; Results reaches them only through the Survey-owned authorized derived-Finding seam.
- Preserve ordinary provenance and active uniqueness; app-executable functions remain trusted application tools, not stolen-credential unlinkability.
