# Permissions Module Agent Guide

## Ownership

- Permission owns permission requests, permission decisions, explicit deny handling, and access decision read models.
- Permission is not a generic shared utility package.

## Invariants

- Permission errors must include requestable permission information only when safe.
- Permission-limited content should expose approved summary contracts, not raw restricted data.
- Frontend permission states are display hints only; backend decisions are authoritative.
- A display hint must still agree with the route that enforces it:
  - `checkCapability` answers for the generic role layer only (`roleSatisfies`).
- **PRM-02** · `apps/platform-api/src/modules/permissions/request-target.ts` · `checkPermissionRequestTarget` applies `applyAdminModuleBypass` to the check service's decision, so `GET /me/permissions/check` for Admin with `survey.manage` answers exactly what the enforcing `checkSurveyManage` judges · a display hint must agree with the route that enforces it · check: `apps/platform-api/src/modules/permissions/__tests__/check-route.integration.test.ts`
  - The bypass itself is declared once in `CAPABILITY_META.adminModuleBypass` (`packages/feature/shared/src/core/enums/capabilities.ts`) and applied by `applyAdminModuleBypass` (`admin-module-bypass.test.ts`); adding or moving a module-level bypass without updating that declaration is the #372 defect.
- Capability meta is read through the server's `CapabilityRegistry` (`capability-registry.ts`, ADR-0157): platform `CAPABILITY_META` ∪ the declaration bundle's `ext.*` capabilities. Services take it from the check service (`capabilitiesOf`); never branch on a hand list for a name the registry may hold, and never let an unregistered name fall through to an open answer.
- A new Role Level extends `ROLE_LEVEL_VALUES` in `packages/feature/shared/src/core/enums/actors.ts` and the layers in `docs/adr/history/feedbackops/0048-role-level-extension.md`.
  - `roleSatisfies` in `check-service.ts` is the implicit-capability arm; domain modules that compare `role_level` themselves are part of that same change.

## Cross-System Rules

- For changes to decision shape or scope, follow the scoped-list seam in [FSC-02](../../../../../packages/feature/screens/AGENTS.md#invariants).

- Domain modules call Permission through approved check APIs.
- For catalog-report token authorization, see [LRL-01](../log-rules/AGENTS.md#invariants).
- Permission decisions that affect access must be auditable.

## Verification

- Test allow, deny, explicit deny override, request approval, rejection, expiry, revocation, and safe error payloads when touched.

## Close-out contract (FO ADR-0066)

- Centralize capability/scope candidates; reject unsupported object authorization rather than stripping it into a broader grant. Source objects are provenance.
- Approval and direct grant share a Permission-owned grant command; expired reissue preserves history through a new grant ID and superseded_at. Never revive or fake-revoke the predecessor.
- Serialize by recipient through Auth's approved lock seam, then request, workspace policy, grant; requester commands preserve owner/workspace 404 privacy, and Admin authorization precedes replay.
- Use Core-owned audit-question and authorized source-summary projections; requester reads omit risk/deny internals and all UI-facing reads omit email/restricted Survey data.
- Selected request reads consume authorized source summaries only through `PermissionSourceSummaryProvider` (`source-summary-provider.ts`), contributed at server assembly (`src/composition/reference.ts`); `permissions` does not import product source modules directly, and unregistered source types return `null`. Both `createSelectedReadService` and `createPermissionServices` require an explicit registry (pass an explicit empty registry in product-free assemblies); audit target label lookup uses `createPermissionAdminTargetLabelReader` with no summary dependency.
