# Navigation Read Model Agent Guide

## Ownership

Navigation owns the read-only aggregation that supplies sidebar badge counts.
It does not own Dashboard action queues, domain records, or navigation layout.

## Invariants

- **NAV-01** · `apps/platform-api/src/modules/nav/service.ts` · A count is obtained through the owning module's list predicate and caller read scope, so every badge equals the list it opens · a count that disagrees with its list misleads the operator · check: `apps/platform-api/src/modules/nav/__tests__/nav-counts.integration.test.ts`
- **NAV-02** · `apps/platform-api/src/modules/nav/service.ts` · No key is emitted without a real backing list filter; a key with none is omitted instead of returning a stub zero · a zero that opens no list reads as empty work · check: `apps/platform-api/src/modules/nav/__tests__/nav-counts.integration.test.ts`
- **NAV-03** · `apps/platform-api/src/modules/nav/service.ts` · `managed_system_id` narrows every count the same way as the backing list route, and an invalid value is rejected · a badge must match the list shown under the same filter · check: `apps/platform-api/src/modules/nav/__tests__/nav-counts.integration.test.ts`
- **NAV-04** · `apps/platform-api/src/modules/nav/service.ts` · A key may be absent only because it has no backing filter or because resolving its backing list scope raises `permission.denied` or `permission.scope_required`: absence is permission-shaped and is not a zero count, and unexpected failures propagate as errors · a silent zero would hide an outage · check: `apps/platform-api/src/modules/nav/__tests__/nav-counts.integration.test.ts`
