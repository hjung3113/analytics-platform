# Milestones Module Agent Guide

## Ownership

- Milestones owns `task.milestones` (create, read, update — no delete; `platform_app` has no DELETE grant and both FKs are ON DELETE RESTRICT).
- Reads of Tasks or Findings go through those modules' `index.ts` seams, never their repos.

## Invariants

- **MIL-01** · `apps/platform-api/src/modules/milestones/service.ts` · Writes require Admin or Developer with `finding.manage` on the Milestone's Managed System (`checkFindingManage` with `requireElevatedRole: true`); a Developer with the grant on another System is refused · a Milestone's plan is managed only by that System's managers · check: `apps/platform-api/src/modules/milestones/__tests__/milestone-owner.integration.test.ts`
- **MIL-02** · `apps/platform-api/src/modules/milestones/service.ts` · `primary_managed_system_id` is create-only: no update path writes it, and PATCH rejects it while the row keeps its Managed System · a Milestone belongs to the System it was planned under · check: `apps/platform-api/src/modules/milestones/__tests__/patch-milestone.integration.test.ts`
- **MIL-03** · `apps/platform-api/src/modules/milestones/service.ts` · `status` is a plain text column defaulting to `planning`, with the persisted set fixed by FO ADR-0050 to `planning | in_progress | blocked | released`: Create accepts an optional value in that set and PATCH may set any value in the set; a value outside it writes no row · the list filters and the progress math read these four names only · check: `apps/platform-api/src/modules/milestones/__tests__/patch-milestone.integration.test.ts`
- `finding.findings.linked_milestone_id` has no application writer in this module. The FK exists; the writer does not.
- `milestones/repo.ts` writes only `task.milestones` and never reads `task.tasks` or `finding.findings` (module-seams guard).
