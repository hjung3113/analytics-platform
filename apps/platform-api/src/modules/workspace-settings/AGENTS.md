# Workspace Settings Module Agent Guide

## Ownership

Workspace Settings owns workspace-level policy storage and its admin-only API. Consumers read the exported resolved-settings seam; they do not write this table directly.

## Invariants

- **WSS-01** · `apps/platform-api/src/modules/workspace-settings/service.ts` · A missing row resolves to the documented defaults on GET · an unset workspace must behave like the default policy · check: `apps/platform-api/src/modules/workspace-settings/__tests__/workspace-settings.integration.test.ts`
- **WSS-02** · `apps/platform-api/src/modules/workspace-settings/service.ts` · PATCH serializes through the singleton row and audits effective changes only; overlapping partial PATCHes each keep their disjoint metrics · one policy row must not be written concurrently, and a no-op leaves no audit · check: `apps/platform-api/src/modules/workspace-settings/__tests__/workspace-settings.integration.test.ts`
- Policy consumer wiring belongs to its owning module and is out of scope here.

## Close-out Coverage contract (FO ADR-0067)

- Five-metric Coverage pairs, default 75/40, integer `0 <= warn < good <= 100`. Missing keys resolve defaults; unknown/reserved keys reject.
- Partial maps merge complete pairs or single-cutoff updates with the stored pair under the singleton lock and reject an invalid merged pair with `validation.failed`; strict resolved/audit schemas retain all effective per-metric changes. No-op rolls back singleton insertion and stays mutation/audit-free; consumers own color behavior.

## Cluster suggestion policy (FO ADR-0068)

- `voc_cluster_suggestions_enabled:boolean=false` is included in resolved settings and accepted by strict partial Admin PATCH with effective-change audit only. Preserve other settings; missing rows default off.
- Toggles do not touch suggestion/counter/cursor state.
- VOC generation locks/rechecks the exported resolved-settings-for-update seam; disabling serializes through the singleton and never reverses VOC's admission lock order. Pending suggestions/history remain reviewable.
- Do not add model/cut/quota/per-MS switches or Core-owned AI behavior.
