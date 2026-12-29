# Notifications

Index and global rules: [03-api-contracts.md](../03-api-contracts.md). This
file is the normative contract for the endpoints below.

## Producers

Each producer resolves recipients inside the request transaction, writes the
domain change and audit row, then calls `notify()` in that same transaction.
The dispatcher drops recipient Actor ids that do not belong to the event's
workspace before enqueueing jobs.

| Event | Producer | Recipients |
| --- | --- | --- |
| `voc.submitted` | `voc/commands/create.ts` `createVoc` | Internal workspace Actors with `voc.triage` on the VOC's Managed System, resolved with the triage scope rule; excludes the submitter. Subject is the VOC operation detail. |
| `voc.assigned_to_me` | `voc/commands/update-triage.ts` `updateVoc` (exposed via `voc/service.ts`) | The newly assigned user owner; team-only ownership has no Actor recipient. |
| `voc.reporter_replied` | `voc/conversation-service.ts` `postReporterReply` | The current user owner, if set, plus every workspace Actor with `role_level = admin`. |
| `voc.public_update_posted` (#1182) | `voc/conversation-service.ts` `postPublicUpdate` | The VOC's Reporter, once per posted Public Update or Reporter-facing status change (body only, body + status, or skip + status); in-app only, summary `VOC 진행 상태가 변경되었습니다.` when the status changed, otherwise `VOC에 공개 업데이트가 등록되었습니다.`; detail carries the VOC/update/actor ids, the new Reporter-facing status, and the public update number when a public update was posted. |
| `voc.severity_set_high_or_critical` | `voc/commands/update-triage.ts` `updateVoc` (exposed via `voc/service.ts`) | On a change to `high` or `critical`, the current user owner, if set, plus every workspace Actor with `role_level = admin`. |
| `task_request.approved`, `task_request.rejected`, `task_request.needs_more_evidence` | `task-requests/service.ts` `decideTaskRequest` | The Task Request creator (`requester_actor_id`), including self-approval. |
| `task.assigned_to_me` | `tasks/service.ts` `convertTaskRequest` | The new assignee, only when `assignee_actor_id` is set. |
| `task.released` | `voc/public-update-review-candidates/service.ts` `createForReleasedTask` | The linked VOC's current user owner, once per newly inserted review candidate, unless that owner is the releasing actor, Task assignee, or Reporter. |
| `improvement.assigned_to_me` (#1328 e1) | `improvement-items/item-actions.ts` `itemCreate`, `itemAssign` | The new assignee, in the write transaction; none for self-assignment, an unchanged assignee, a cleared assignee or an assignee outside the workspace. Subject `improvement_item`, in-app only, summary `개선 아이템 IM-<n>이 지정되었습니다.`; detail carries `item_id`, `item_no`, the actor id and item status, never problem or action text. |
| `permission_request.submitted` | `permissions/request-service.ts` `createRequest` | Every workspace Actor whose `role_level` is `admin`. `core.actors` has no active/deactivated flag. |
| `permission_request.decided` | `permissions/decision-service.ts` `decide` | The requester, for `approve` (`approved`), and `reject` or the explicit `deny` (both `rejected`); `need_more_info` does not notify. |
| `permission_grant.revoked` (FO ADR-0061) | `permissions/grant-admin-service.ts` `revokeGrant` | The grant's Actor; in-app and email, summary `권한이 취소되었습니다.` |

FO ADR-0066 proposed requester edit/withdrawal/supplementation and requestless direct
grants add no notification catalogue entries; direct grants must not fabricate
`permission_request.decided`. Existing approval/reject/deny and grant-revocation
notifications remain.

No notification is created for Permission Request `need_more_info`, Task Request `self_approval_denied`, idempotent
replays, no-op Task Request decisions that already have the target status,
no-op VOC owner or severity updates, `low`/`medium`/null VOC severity changes,
`voc.assigned_to_me` or `task.released` for a team-only VOC (no user owner),
a `task.released` candidate insert skipped by its unique key, or a Public Update
posted by the VOC's own Reporter. Team-only ownership
removes only the owner from `voc.reporter_replied` and
`voc.severity_set_high_or_critical` recipients; workspace admins are still
notified. The `task.released` policy excludes the releasing actor, Task
assignee, Reporter, and worker actor when the owner matches; this producer can
compare the first three ids, while the release payload and linked rows expose
no worker Actor id. VOC create requests do not accept owner or severity fields.
Notification details contain ids and allowlisted enum state or count fields only.
Decision reasons, notes, reply bodies, titles, and other free text stay in their
domain records and audit events. Producers include `actor_id` and the resulting
state where available so clients can resolve the actor display name and render a
state label without exposing raw ids or capability keys.

## Notifications Inbox

`GET /notifications`

- Authenticated and scoped to the session Actor and workspace. It returns only
  that Actor's notification rows; there is no list-all or recipient override.
- Optional `unread` is `true` or `false`. Optional `include_archived` defaults
  to `false`; `limit` defaults to `50` and must be an integer from `1` through
  `100`. `cursor` is an opaque cursor for the `(created_at, id)` descending
  order.
- Returns `{ items, page, unread_count }`. Each item contains `id`,
  `event_type`, `subject_type`, `subject_id`, `summary`, `detail`,
  `created_at`, `read_at`, `archived_at`, and `subject_ref`. `page` contains
  `has_more` and, when another page exists, the next `cursor`.
- `subject_ref` is optional in the shared DTO for compatibility with older
  clients and fixtures. New API responses always include either
  `{ visibility_state: 'allowed', display_id, title }` or
  `{ visibility_state: 'unavailable' }`.
- Subject text is resolved at read time for the current Actor. VOC and public
  update review candidate references use the canonical VOC read decision;
  Task and Task Request references use their Entity Link provider read gate;
  Permission Request references are available only to the requester or a
  workspace Admin. Permission Grant references are available only to the
  grantee or a workspace Admin. Improvement item references (`improvement_item`,
  #1328 e1) are available to any session holding `platform:view` for an item of
  the Actor's own workspace and carry only `IM-<n>` plus the current Korean
  status label, never the problem or action text. Missing, archived, hidden, denied, summary-only,
  foreign-workspace, non-UUID or unknown subjects return only `{ visibility_state: 'unavailable' }`.
- Notification rows continue to store subject ids and event summaries only.
  They do not store a historical subject title or display id, so later reads
  reflect current authorization and current subject text.
- `event_type` is one of `voc.submitted`, `voc.assigned_to_me`, `voc.reporter_replied`,
  `voc.public_update_posted`, `voc.severity_set_high_or_critical`, `task_request.approved`,
  `task_request.rejected`, `task_request.needs_more_evidence`,
  `task.assigned_to_me`, `task.released`, `improvement.assigned_to_me`, `permission_request.submitted`,
  `permission_request.decided`, or `permission_grant.revoked`.
- The closed event set is `notificationEventTypeSchema` in
  `packages/feature/shared/src/core/notifications.ts`.
- `unread_count` counts this Actor's unarchived rows whose `read_at` is null;
  it is independent of the current page, cursor, and unread filter.
- Sets `cache-control: private, no-cache`. Invalid query parameters or cursor
  return `validation.failed` (422).

`POST /notifications/:id/read`

- Authenticated and scoped to the session Actor and workspace. A notification
  owned by another Actor, another workspace, or an unknown id returns
  `not_found.record` (404).
- Sets `read_at` once and returns the updated notification. Repeating the
  request preserves the first `read_at`; no `Idempotency-Key` is required.
- Uses the `notification_state` rate-limit tier (60 requests per minute per
  Actor, its own bucket separate from `mutation`).

`POST /notifications/:id/archive`

- Uses the same authentication, Actor/workspace scope, 404 behavior, response,
  and `notification_state` rate-limit tier (60 requests per minute per Actor,
  its own bucket separate from `mutation`) as the read endpoint.
- Sets `archived_at` once and preserves `read_at`; archiving does not mark the
  notification as read. No `Idempotency-Key` is required.

Invalid notification ids return `validation.failed` (422). Notification rows
are recipient-private: ownership checks are part of each read and mutation
query, so a foreign row is indistinguishable from an absent row.
