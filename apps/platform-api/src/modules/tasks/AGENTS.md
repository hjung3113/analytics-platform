# Tasks Module Agent Guide

## Ownership

- Task owns Task Request, Task, Milestone, internal task status, and execution read models.
- Task Requests are a separate top-level module directory (`../task-requests/`) but logically owned by Task for boundary/permission purposes.
- Managed System Registry belongs to Core. Task may consume Managed System scope and defaults, but must not own Managed System lifecycle. Future Work Initiative / Project grouping may live with Task only after MVP if needed.

## Invariants

- **TSK-01** · `apps/platform-api/src/modules/tasks` · A Released Task creates a reporter-facing review candidate when required; it does not automatically resolve VOC, and the candidate is applied explicitly · the customer-facing status changes only through a reviewed Public Update · check: `apps/platform-api/src/modules/voc/__tests__/public-update-review-candidates.integration.test.ts`
- **TSK-02** · `apps/platform-api/src/modules/tasks/permission-source-projection.ts` · Source evidence in Task detail stays visible or is safely summarized per the reader's VOC authority: a non-reporter with an explicit `voc.read` deny sees only a summary, and with `voc.triage` denied too nothing · a Task must not reveal a VOC the reader cannot open · check: `apps/platform-api/src/modules/tasks/__tests__/task-source-voc.integration.test.ts`
- **TSK-03** · `apps/platform-api/src/modules/tasks` · Standalone Tasks are valid and do not require source evidence, Finding, VOC, or Survey links: their detail answers a null source · execution work may exist without a customer origin · check: `apps/platform-api/src/modules/tasks/__tests__/task-detail-and-finding-link.integration.test.ts`
- **TSK-04** · `apps/platform-api/src/modules/tasks/repo.ts` · Task progress notes are the Task-owned `task.task_comments` timeline (ADR in `docs/adr/history/feedbackops/0049-finding-task-progress-notes.md`): a status change creates one `status_change` row and a no-op status change creates none, and `GET` and `POST /tasks/:id/comments` refuse an actor without Task manage access · Task history is an operator read, unlike Finding's · check: `apps/platform-api/src/modules/tasks/__tests__/progress-comments.integration.test.ts`
  - The timeline is append-only; no test attempts an UPDATE or a DELETE on it. The right of both routes is `finding.manage` on an elevated role; the test refuses only a User and actors without the grant.

## Cross-System Rules

- Task creation from a reviewed Task Request must record entity links and audit events.
- Task repositories write only Task-owned tables.
- Reporter-facing updates are requested through VOC-owned APIs, not direct Task writes.
- Managed System filters refine Task and Task Request lists; they do not create per-Managed-System route or module trees.

## Verification

- Test request approval, conversion, release review candidates, reopened flows, and source evidence visibility when touched.

## Close-out contract (FO ADR-0067)

- Task Request accepts assigned-reviewer Actor/team fields distinct from actual `reviewer_actor_id`, plus Task `assignee_team_id`. Default changes never reassign.
- Task Request reviewer default precedes eligible owner/AA team/scoped queue; conversion uses owner defaults. Invalid explicit rejects, invalid automatic skips, authorized null opts out.
- Preserve pending/Backlog, open authorized review and self-approval checks, links/audit/replay; notify only a concrete assignee once. Reviewer filters narrow the Task Request list, `total` and `status_counts` together; Dashboard summary counts ignore them.
- Source mutations use the injected Dashboard recorder, not direct projection/source rewrites.

## Survey source defaults (FO ADR-0064)

- Survey-derived Finding/source summaries and Task Request draft defaults contain metadata only. Approved text requires a fresh authorized highlight projection, never a cached summary or private response/link/audit reconstruction.
- Preserve ordinary source permissions and authored Task/Task Request prose; no bulk history rewrite is authorized. Consume the existing owning-module seams.
