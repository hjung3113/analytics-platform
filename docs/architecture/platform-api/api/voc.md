# VOC

Index and global rules: [03-api-contracts.md](../03-api-contracts.md). This file is the normative contract for the sections below.

## Reporter-safe VOC wire projection (#1173, #696)

A VOC is in the reporter arm when its Reporter is the caller and its Managed
System is in neither the caller's deny-aware `voc.read` scope nor `voc.triage`
scope (`isReporterArm`). List rows, detail, and every post-write VOC envelope
(create, description edit including no-op, and Reporter Reply's `voc`) omit the
internal-triage keys for this arm. Omitted set per surface:

- List row: `severity`, `analytics_area_id`, `owner_user_id`, `owner_team_id`,
  `similar_count`.
- Detail and Reporter Reply's `voc`: the list set plus `similar` and `follow_up`.
- Create and description-edit responses: `severity`, `analytics_area_id`,
  `owner_user_id`, `owner_team_id`. Create keeps `default_resolved`, `source_rule`
  and `managed_system_id`.

Cluster members and candidate peers (`GET /voc-clusters/:id`,
`GET /voc-clusters/:id/candidate-peers`) omit `severity` for rows in the caller's
reporter arm. Operators, including a Reporter with operational access, retain
every field unchanged. Absent means hidden; `null` means visible but unset. `triage_state`
stays on every surface for the arm: the Reporter's own description-edit gate
reads it and the edit endpoint's 409 returns `detail.current_triage_state`.
Replacing it needs a Reporter capability field (deferred, see
`.planning/post-mvp-feature-backlog.md`). Explicit Admin denies are honoured. Denied
non-owners keep the existing not-found response.

`view=my` is the reporter-perspective list for every actor. It rejects
`filter.severity`, `sort=severity:asc|desc`, `tab=high`, and `tab=high-no-link`
with HTTP 422 `validation.failed` at that field (`invalid_for_view`). My VOC
counts never split by severity. Inbox and Triage keep their existing filters,
sorts, tabs, and operator projections.

## Detail follow-up and provenance (#1225)

Both FULL detail paths (`GET /vocs/:id` and the transaction-aware post-write
reader) project `linked_execution` as follows. SUMMARY envelopes are unchanged.

- `findingRef: { type: 'finding', id: uuid } | null` and
  `taskRef: { type: 'task', id: uuid } | null` name only allowed endpoints.
  Compatibility refs select the first allowed target in root `created_at, id`
  order, then breadth-first downstream order (`created_at DESC, id DESC`). They never
  replace the complete trails array and carry no unreadable IDs.
- Optional `trails[]` preserves all direct roots, all Cluster roots, and every
  active Finding → Task Request / Task and Task Request → Task branch. Each
  trail has `origin: 'direct' | 'cluster'`, an optional provider-approved
  `cluster` summary, and `links: EntityLinkDto[]`. Link source identities remain
  canonical; inherited edges are never rewritten as VOC-source edges.
- A readable Cluster membership with no disclosed follow-up has a Cluster
  trail with `links: []`. Membership disclosure requires the same elevated-role,
  deny-aware `finding.read` scope as `GET /voc-clusters/:id`; a User grant alone
  does not disclose membership. Membership is not a persisted entity-link tuple and
  is not execution. Multiple Clusters, Findings, Requests and Tasks are kept.
  A Request without a Task already constitutes follow-up.
- Every edge uses Entity Links' provider authorization, visibility evaluator
  and DTO serialization. Hidden edges are omitted from this projection with
  no refs, summaries or presence flag; denied edges carry only the existing
  safe category/metadata shape; `summary_visible` carries only the approved
  Task reporter summary. Traversal stops at an undisclosed intermediate edge.
  Readable membership alone cannot reveal whether a hidden follow-up exists.
- `links` keeps its direct, bidirectional, non-transitive Entity Links semantics.
  The command-only Cluster → Finding `evidence_of` edge is available only via
  this owner-backed detail read, never by widening generic Entity Links APIs.
  With neither disclosed follow-up nor readable memberships, the compatibility
  shape remains `{ findingRef: null, taskRef: null }` (no `trails` key).

Canonical queue presence comes from `vocFollowUpRootsSql` in VOC's
`read-projections.ts`, shared with detail root selection: an active outgoing
VOC → Finding / Task / Task Request, or membership in a Cluster with an active
outgoing Cluster → Finding / Task Request. No Cluster-status or target-read
filter applies to presence. Bare membership, incoming links, VOC `related_to`,
and non-active rows do not qualify. Detail is permission-projected, so an
actor may legitimately see no follow-up while the operator queue counts one.
Independent direct-Task coverage and released-Task recovery remain direct-only.

## Post-write VOC envelope follows the read matrix (#1187)

A write that returns a VOC payload builds it through the same verdict as
`GET /vocs/:id` (`resolveVocAccess`), decided inside the write transaction.
`full` (VOC in the caller's `voc.read` scope, or the caller is the Reporter)
returns the full detail envelope without `review_postponed_at` (which is only on
`GET /vocs/:id`, because cached write responses may be replayed after permission
loss); the flat `PATCH /vocs/:id` envelope is unchanged. `summary` (no full read, not the Reporter,
but in effective scope, e.g. a Developer holding only `voc.triage` or an Admin
with an explicit `voc.read` deny) returns the `VocSummaryEnvelope` exactly as
`GET /vocs/:id` returns it for that actor: `id`, `display_id`,
`primary_managed_system_id`, `reporter_facing_status`, `created_at`,
`permission_decisions._self`. No title, description, severity, owner, Analytics
Area, attachments or conversation (public or internal) is returned. The write
itself still succeeds with its normal status; triage never implies read.

| Route | VOC payload | Summary arm |
| --- | --- | --- |
| `POST /vocs/:id/public-updates` | `voc` (detail) | `voc` is the summary |
| `POST /vocs/:id/internal-comments` | `voc` (detail) | `voc` is the summary |
| `POST /vocs/:id/apply-public-update-candidate` (apply) | `public_update.voc` (detail) | summary |
| `POST /vocs/:id/no-follow-up`, `DELETE /vocs/:id/no-follow-up` | detail (internal full readers) | `VocSummaryEnvelope` |
| `PATCH /vocs/:id` (including the no-op diff) | flat `VocEnvelope` | `VocSummaryEnvelope` |
| `POST /vocs/:id/reporter-replies` | `voc` (reporter-only write) | unchanged |
| `PATCH /vocs/:id/description`, `POST /vocs` | flat reporter envelope (#1173) | unchanged |

Dismiss, Recommendation confirm/dismiss, Cluster-suggestion confirm/discard/restore,
`POST /attachments`, Cluster bulk apply (`outcomes` only), `create-finding` and
`request-task` return no VOC payload (candidate/action, Cluster metadata, new
attachment metadata, or their target DTO) and keep their own read requirements.
Similarity preview returns read-filtered candidates. The shared response schema
`public_update.voc` accepts the detail-or-summary union. For the remaining
commands outside the three conversation endpoints and the two no-follow-up verbs,
replaying a cached envelope after access loss is the accepted limit of #1196.

## VOC

```text
POST /vocs
GET /vocs
GET /vocs/pre-submit-peers?managed_system_id=<uuid>
GET /vocs/:id
GET /vocs/:id/conversation
POST /vocs/:id/no-follow-up
DELETE /vocs/:id/no-follow-up
PATCH /vocs/:id
PATCH /vocs/:id/description
GET /vocs/:id/public-update-candidates
POST /vocs/:id/apply-public-update-candidate
GET /vocs/:id/recommendations
POST /vocs/:id/recommendations/:candidate_id/confirm
POST /vocs/:id/recommendations/:candidate_id/dismiss
POST /vocs/:id/create-finding
POST /vocs/:id/request-task
POST /vocs/:id/public-updates
POST /vocs/:id/reporter-replies
POST /vocs/:id/internal-comments
```

## VOC Create And Conversation Contract

`POST /vocs` request body must include:

```text
primary_managed_system_id required
title required
description_rich_content required (TipTap doc)
analytics_area_id optional
source_context optional enum: direct_use | proxy_report | operational_discovery | stakeholder_request
attachment_ids optional uuid[] (max 10, pre-uploaded via POST /attachments)
trace_id optional string (#606): the client correlation id an error screen shows, `client-` prefix, [A-Za-z0-9._-], at most 80 characters
screen_context optional strict object (#4694): `{ screen: string | null, items: { label: string, value: string }[], path: string | null }`
```

`trace_id` absent stays absent (stored `null`). An invalid value returns `422 validation.failed` at path `trace_id`. It is
part of the idempotency request hash: replaying the same key with the same `trace_id` replays the first response; a
different `trace_id` under the same key is `409 conflict.idempotency_key_reuse`. The column `voc.vocs.trace_id` is
nullable, indexed `(workspace_id, trace_id)`, and a lookup key only — knowing an id grants nothing.

**Screen context (#4694).** `screen_context` is optional on `POST /vocs`, write-once at creation, and stored in nullable
`voc.vocs.screen_context jsonb` (existing rows stay `NULL`). Bounds: at most 50 `items`, `screen` 1–200 chars (when non-null),
item `label` 1–100 chars, item `value` and `path` at most 65,536 chars (the bound of the addresses the platform already stores; a page value is
a part of the address), and all item `value`s together at most 131,072 chars (128 Ki, reported at `screen_context.items`, so 3-byte text
values plus the address still leave room for the description under the 1 MiB request limit). The app can hold an address over 64 KiB in
memory (`platform.address-state.test.tsx`); the server refuses it with a field error, and the form of the next release must say so.
Text with NUL or an unpaired surrogate is refused. Unknown keys on the object or
any item are refused (`422 validation.failed`); oversized inputs are refused, never truncated or dropped. `path` is an
address without an origin: it resolves to a fixed origin, its pathname starts with a single `/` and holds no `//` or `\`
(written, percent-encoded or after dot segments), and it has no `#`, control character or outer whitespace. Create echoes `screen_context` (including on
idempotency replay) and records only `has_screen_context: boolean` in `voc_created` audit detail (never the content). Both
`PATCH /vocs/:id` and `PATCH /vocs/:id/description` refuse `screen_context` with `422 validation.unexpected_field`, and a
description edit leaves it unchanged. `deriveVocEmbeddingText` ignores `screen_context`. On reads, `screen_context` is
returned only on the internal full-detail envelope (`GET /vocs/:id` and post-write transaction detail responses) to the
reporter and staff with `voc.read`; it is never present on public detail/list, summary («권한 제한»), internal list rows,
similar-VOC or cluster responses, notifications, logs, or Finding/Task request drafts.

**Trace id on reads (#606).** `VocListItem` and the detail envelope carry `trace_id: string | null` for every reader of the
full VOC (the reporter's own view and the operational/triage view). The public projection (`/vocs/public`, `/vocs/public/:id`)
is an allowlist and never carries `trace_id` or `error_report`. Mutations returning a refreshed full-detail `voc` (the
public-update and the other conversation writes, and the no-follow-up writes) follow the same `trace_id`/`error_report`
visibility as `GET /vocs/:id`; only the compact mutation envelopes omit both fields (create is the exception: it echoes
`trace_id`). `GET /vocs` accepts `filter.trace_id` (exact match, same format as the create field), applied
inside the list predicate after the read-scope clause and the workspace clause.

**Error report link (#606).** The detail envelope of a reader who holds the operational VOC read (not the reporter arm)
carries `error_report`: `null` when `trace_id` is `null`; otherwise `{ reported, menu_id, path, name, reported_at }`, joined
from `platform.client_errors` on `correlation_id = trace_id` in the same workspace (earliest `received_at` when several rows
share the id; all fields `null` and `reported: false` when none matches). Only the identity columns are read — no message,
stack or URL exists in that table, and `actor_id` / `request_id` are not readable by the app role. The key is absent for the
reporter arm. There is no new write path into `client_errors`.

`title` must contain at least one character after trimming; the trimmed value is
stored. `description_rich_content` must contain non-whitespace content. Either
required-value violation returns `422 validation.failed`.

`POST /vocs` must not accept the following server fields:

```text
reporter_id
severity (voc.severity_not_user_settable)
reporter_facing_status
triage_state
display_id
(all others: validation.unexpected_field)
```

Optional nullable `owner_user_id` / `owner_team_id` require server `voc.triage` on
this Managed System; ordinary Reporter input still returns `validation.unexpected_field`.
A concrete owner Actor must be a workspace `internal_member` with effective
`voc.triage` and `voc.read` in the VOC's Managed System (deny-first, including
expiry/revocation, in the creation transaction). Invalid explicit actors return
422 `validation.failed`, with `fields[{ path: ['owner_user_id'], code:
'ineligible_actor' }]`; missing/foreign-workspace actors use `foreign_workspace`.
Invalid automatic defaults fall through and record the existing diagnostic.
Explicit Actor/team/null skips defaults. Omission resolves eligible Managed System owner,
then active same-system Analytics Area owner team, then null fallback. Creation stays
`untriaged`, with null severity and `received` reporter status. The response and
`voc_created` audit carry the persisted pair (a reporter-arm response omits the
pair and the audit keeps it), `default_resolved`, `source_rule`
(`explicit`, `managed_system_owner`, `analytics_area_owner`, `workspace_fallback_queue`),
and `managed_system_id`. Configured-but-invalid skipped candidates append safe diagnostics
regardless of the final outcome; empty (`missing`) skipped candidates append only when
creation ends at `workspace_fallback_queue`, within the same transaction. Replays and
rejected creation append nothing. Actor eligibility uses current `voc.triage`
including explicit denies, expiry and revocation. Teams must be active and same-workspace.

Reporter is derived from the authenticated Actor. Severity is assigned during
triage by an authorized Admin or same-Managed-System Developer. The Reporter
may edit title, description, and attachments only before triage begins. After
triage begins, additional Reporter input must be captured through Reporter
Reply, not by mutating the original description.
MVP has no affected_user field; proxy-report context is captured in the VOC
description.
Any AD-authenticated Actor may call `POST /vocs` to create their own VOC
without a Permission Request in a Managed System whose `voc_create_mode` is
`open` (the default). Task, Finding, Developer, or Admin permissions are not
required. A `restricted` system admits only Admin and holders of an active
`voc.create` grant (that system or workspace-wide); an explicit `voc.create` deny
blocks both modes, Admin included. The 「플랫폼」 system (`external_key='platform'`)
is always open. See "VOC create permission per Managed System" below.

VOC conversation endpoints:

```text
POST /vocs/:id/public-updates
- Admin or Developer in the same Managed System Permission Scope only.
- Creates reporter-visible Public Update.

POST /vocs/:id/reporter-replies
- Reporter on their own VOC only.
- Creates reporter-visible Reporter Reply and may return Waiting Reporter VOCs to the follow-up queue.

POST /vocs/:id/internal-comments
- Admin or Developer in the same Managed System Permission Scope only.
- Creates private Internal Comment.
```

Idempotent replay on the three conversation endpoints (`public-updates`,
`reporter-replies`, `internal-comments`):

- The stored idempotency record holds only the command receipt (the created
  entry without `voc`). On a matching `Idempotency-Key` and request hash, the
  server takes the same VOC and parent Managed System locks as a first write
  (`lockVocForConversationCommand`), re-checks the command's current write
  access (`voc.triage` for Public Updates and Internal Comments; Reporter
  ownership for Reporter Replies), and rebuilds `voc` through the same
  write-response projection (`composeDetailEnvelope` / `resolveVocAccess`) as a
  fresh write.
- An archived VOC is refused (`409 conflict.record_archived`) and an archived
  parent Managed System is refused (`409 conflict.parent_archived`), matching
  first-run behavior. Withdrawn write access is refused (`403`) with no stored
  body. Mere state changes after the first run (such as a changed
  `reporter_facing_status`) do not refuse replay.
- Because `voc` is rebuilt from current state on every replay, the replayed
  `voc` reflects the caller's present read scope (full, Reporter arm, or
  `VocSummaryEnvelope`), including current conversation visibility, attachment
  metadata, linked targets, and `permission_decisions`. Any legacy stored row
  that still contains `voc` has its stored `voc` ignored on replay.
- The entry in the receipt is the writer's own command result and stays in the
  replay response, including for a writer who now receives a
  `VocSummaryEnvelope` for `voc`.
- The stored-response size bound is `128 KiB` for these three conversation
  commands so a single large entry above the `16 KiB` default replays cleanly
  while thread size no longer affects the stored receipt. A single entry whose
  receipt exceeds `128 KiB` is still stored, and an unchanged repeat answers
  `409 conflict.idempotency_key_reuse`. Other commands keep their own bounds
  (the `16 KiB` default unless overridden).

`GET /vocs/:id` (inline conversation) and `GET /vocs/:id/conversation`
retain skipped Public Update rows and their status-before/status-after fields.
Only readers with `canTriage` receive the stored `skip_reason`; all other
conversation readers, including the reporter, receive `skip_reason: null`.
The separate public-read surface continues to exclude skipped updates entirely.

Conversation entries are append-only in MVP. The API does not expose general
edit/delete, reaction, read receipt, or threaded reply behavior. Internal
Comments accept `mentions` (Actor ids, validated in `conversation-service.ts`);
Public Updates and Reporter Replies do not. Admin
moderation delete may be added later as an explicit audit-backed endpoint.

Public Update, Reporter Reply, Internal Comment, and VOC description fields use
rich content. Backend validation must sanitize/render safely, enforce
attachment visibility, reject base64 inline body images, and prevent external
image URLs from rendering inline.
Attachment downloads enforce the same per-entry visibility as the conversation
read, through VOC's `canReadConversationEntry` read seam. After the VOC conversation
access gate, Public Updates are visible to conversation readers; Internal Comments
require deny-aware `voc.triage` scope on the VOC's Managed System. Reporter Replies
require that triage scope, or both that the caller is the VOC Reporter and that the
reply's `actor_id` equals the caller. Full VOC detail alone does not authorize a
private conversation attachment.


VOC Cluster is not a reporter-visible object in MVP. Cluster-level bulk update
behavior may generate a candidate only; applying it creates separate Public
Update records for selected VOCs and does not automatically change
reporter_facing_status.

Reporter-facing VOC Status may be changed only by workspace Admin or Developer
within the same Managed System Permission Scope, through an explicit Public
Update flow or reporter-status review action. Task Done, Task Released,
Reporter Reply, and cluster bulk update candidates must not automatically
change reporter_facing_status. Status changes are per-VOC audited decisions and
should return whether a Public Update was created, skipped with reason, or still
recommended.

MVP APIs must not expose a direct bulk reporter_facing_status mutation. Bulk or
cluster endpoints may return status update candidates and shared draft content,
but apply requests must resolve into separate per-VOC status decisions, Public
Update records or skip reasons, and audit events.

VOC Cluster member detail projects `voc_id`, `added_by`, `added_at`, and the
optional enrichment fields `display_id`, `title`, `severity`, and
`reporter_facing_status`. Both rows and `member_count` use the same predicate:
Admin, `voc.read` on the member Managed System, or reporter ownership.
Triage-only effective scope is not member-read authority.

`DELETE /voc-clusters/:id/vocs/:voc_id` returns the identical
`not_found.record` 404 envelope when the VOC is unreadable, missing, or exists
but is not a member. A successful authorized removal returns 204 and records
the normal membership-removal audit event.

`POST /voc-clusters/:id/public-update-candidate` validates and returns shared
draft content after `finding.manage`; it writes no VOC. `POST
/voc-clusters/:id/apply-public-update-candidate` accepts selected `voc_ids` and
the Public Update request. Each readable selected member is delegated to the
existing per-VOC Public Update command in its own transaction, which rechecks
`voc.triage`, archive state, transition validity, sanitization, and audit.
Outcomes are `applied` or `skipped` with a reason. Hidden membership and absent
membership both produce the same `not_found` skipped outcome; no unselected or
hidden row is identified.

Status-change requests that omit Public Update creation must include
`skip_public_update: true` and a non-empty `skip_reason`. The audit event must
record `public_update_created` or `skipped_with_reason`, the previous and next
reporter_facing_status, actor id, managed_system_id, and source action id.

VOC Cluster endpoint catalog: [voc-clusters.md](voc-clusters.md) §VOC Cluster.

## PATCH /vocs/:id/description — Reporter pre-triage edit (Slice 3 #17)

| Aspect | Contract |
|---|---|
| Purpose | Reporter-only edit of `title` / `description_rich_content` / `attachment_ids` while VOC is in `triage_state='untriaged'`. Closes the Slice 3 BE exit criterion. |
| Headers | `Idempotency-Key: <uuidv4>` (required) · `If-Match: <updated_at ISO>` (required) · session cookie |
| Body | `{ title?: 1..200, description_rich_content?: TipTapDoc, attachment_ids?: uuid[] }` — at least one field; `.strict()` (zod) rejects unknown keys. `title` follows the create rule (one shared schema, #5131): it is trimmed and must then have at least one character, so a title of only spaces returns `422 validation.failed` at path `title` and the trimmed value is stored |
| Forbidden fields (UX-named) | `severity`, `owner_user_id`, `owner_team_id`, `analytics_area_id`, `triage_state`, `cluster_decision`, `reporter_facing_status`, `source_context`, `primary_managed_system_id`, `reporter_id`, `archived_at`, `workspace_id`, `display_id`, `id`, `created_at`, `updated_at` → 422 `validation.unexpected_field` |
| Permission | `actor.actor_id === voc.reporter_id` — exclusive. Admin / Developer (with capability) / any non-reporter → 403 `permission.denied`. No admin elevation on this endpoint. |
| State gate | `voc.triage_state === 'untriaged'` — else 409 `conflict.triage_already_committed` with `detail.current_triage_state` |
| Optimistic concurrency | `If-Match` compared against `voc.updated_at`; mismatch → 409 `conflict.stale_write` with `detail.current_updated_at` |
| Service ordering | `SELECT FOR UPDATE voc → reporter check → state gate → If-Match → SELECT FOR UPDATE managed_system → sanitize description (surface `voc-description`) → link `attachment_ids` with `linkAttachments` in the same transaction → diff → UPDATE (only when diff is non-empty) → audit emit → refresh envelope` |
| Empty-diff semantics | If sanitizer normalizes input to match current row (per-field check; description hashed via `stableStringify` → SHA-256) → 200 returns current envelope without bumping `updated_at` and without emitting an audit row. Idempotency cache still records the 200 envelope so replay is byte-equal. |
| Audit event | `voc_description_edited` with `changes: { title?: {from, to}, description_rich_content?: {from_hash, to_hash}, attachments?: {from, to} }` (per-field shape; non-empty required). |
| Idempotency hash | Includes `vocId`, `ifMatch`, route, and request body — a retry with a refreshed `If-Match` (post-409 refetch) produces a new hash; client must mint a fresh `Idempotency-Key` for each distinct `If-Match` value (same caveat as `PATCH /vocs/:id`). |
| Rate limit | 30/min per actor — dedicated `reporterEdit` bucket, separate from the 10/min `mutation` tier. |
| Error codes | `validation.failed` · `validation.unexpected_field` · `permission.denied` · `not_found.record` · `conflict.triage_already_committed` (new in #17) · `conflict.stale_write` · `conflict.record_archived` · `conflict.parent_archived` · `conflict.idempotency_key_reuse` · `rich_content.disallowed_node` · `rich_content.disallowed_attr` · `rich_content.invalid_attr_value` · `rich_content.missing_required_attr` · `rich_content.external_image_forbidden` · `rate_limited.actor` |

## VOC create permission per Managed System (ADR-0113, #1358)

`POST /vocs` decides `canCreateVoc(actor, system)` (`modules/permissions/voc-create-policy.ts`) inside the Managed System lock transaction. Real order in `commands/create.ts`: the forbidden-owner-field check (`voc.triage`; 422 `validation.unexpected_field`) first, then the lock and unknown system → 404 `not_found.record`, archived → 409 `conflict.parent_archived`, then `canCreateVoc` not allowed → **403 `permission.denied`** (message `you cannot file a VOC in this managed system`; no mode, grant or deny detail, no `requestable` hint). Only new creation is checked: VOCs filed before a system became `restricted` keep every read and write rule. The `analytics_area_id` check follows the permission check. The owner-field check running first is not a bypass: it only rejects a field the actor may not send and writes nothing.

`GET /vocs/create-targets` — any signed-in session, no query. Response `{ items: VocCreateTarget[] }` (`vocCreateTargetsSchema`, `packages/feature/shared/src/vocs/create-targets.ts`), one item per live (non-archived) Managed System of the workspace ordered by name then id: `{ managed_system_id, allowed: boolean, reason?: 'restricted' }`. `reason` is present exactly when `allowed` is false and is `restricted` for an explicit deny too, so the wire does not say which row applied. The rule is the one `POST /vocs` uses; the list costs one deny query, one grant query and one system query, whatever the number of systems. It is a pre-submit hint; the `POST` answer is final. Client: `fetchVocCreateTargets` (`packages/feature/screens/src/lib/api/voc-create-targets.ts`).

## VOC public read (ADR-0110 decision 3, #1288 g)

Two routes, separate from the operator `/vocs` handlers (`routes/public-read.ts`; no shared branch). Both need a session; rate-limit key `<workspace_id>:<actor_id>` (read bucket). The rule is `modules/voc/public-read/rule.ts` (see `05-permission-policy.md`); the response is built from an allowlist and parsed with the strict schemas in `packages/feature/shared/src/vocs/public-view.ts`.

`GET /vocs/public` — query: `mine` (`true|false`, default `false`; `true` = only the caller's VOCs), `managed_system_id` (uuid, narrows inside the visible set), `q` (trimmed, ≤100 chars; `display_id` prefix or title contains), `cursor` (opaque, the shared list cursor), `limit` (1–50, default 20). Order `created_at desc, id desc`. Response `{ items: PublicVocListItem[], page: { cursor?, has_more } }`; an item is exactly `id, display_id, title, reporter_facing_status, managed_system { id, name }, created_at, updated_at, mine`. Malformed query or cursor → 422 `validation.failed`.

`GET /vocs/public/:id` — response exactly `id, display_id, title, description_rich_content, reporter_facing_status, managed_system { id, name }, created_at, updated_at, mine, entries[], attachments[]`. `entries[]` holds only `public_update` entries that carry a body (skipped updates excluded), newest 200, oldest first: `id, kind: 'public_update', body_rich_content, created_at, attachments[]`. Attachments are `id, name, size_bytes, mime_type, created_at, linked_at` — the `LinkedAttachment` shape without `uploaded_by_actor_id`, never a storage key or URI. Rich content is passed through as stored: it was sanitized on write for the `voc-description` / `public-update` surfaces, neither of which admits `mention` nodes; `attachmentRef.id` and opt-in `image.id` values in it are downloadable under the attachment rule below.

A nonexistent, archived, other-workspace or not-visible id returns the same 404 `not_found.record` through one query (the visibility predicate is part of the WHERE); a non-UUID id is the usual 422.

Attachment downloads gain one arm: when the existing rule denies, the attachment of the VOC body or of a bodied `public_update` is allowed if the VOC passes the public rule (`VocPublicAttachmentReader.canReadPublicAttachment`). Reporter-reply and internal-comment attachments keep the 403 above; the cross-workspace 404 and the unlinked uploader-only rule are unchanged.

## VOC List And Triage Fields

`GET /vocs` (query schema `listVocsQuerySchema`, `packages/feature/shared/src/vocs/list-query.ts`):

- `tab=all` and `tab=mine` are explicit Inbox selectors. With any other view they return `422 validation.failed` (`invalid_for_view` at `tab`). For API requests, `tab=all` and omitting the tab both use the full Inbox status range. The Inbox screen sends `tab=untriaged` for its bare address.
- `tab=mine` matches `owner_user_id` to the Actor from the authenticated session. Team-only assignments do not qualify. Workspace, `voc.read` scope, the selected Managed System, Analytics Area and other filters intersect with this match before sorting and paging. Assigned resolved and closed VOCs remain visible under the normal Inbox archival rules. Mine takes no Actor parameter and returns no `out_of_scope_summary`. Its count predicate, where used internally, has the same scope and ownership restrictions.
- `tab=untriaged` with `view=triage` is `triage_state = 'untriaged' AND triage_state_review_postponed_at IS NULL`: postponed VOCs are excluded and are in `tab=waiting`. With `view=inbox` or `view=my`, `tab=untriaged` stays `triage_state = 'untriaged'` and still includes postponed rows, because those views have no `waiting` tab (`tab=waiting` is triage-only).
- `view=triage` (every tab) and the Triage navigation counts (`voc.triage`, `voc.tab.*` on `GET /nav/counts`) exclude VOCs whose primary Managed System is archived (#951): Triage shows only actionable items, and every triage command on such a VOC fails with 409 `conflict.parent_archived`. `view=inbox` / `view=my` still return those VOCs. The counts drop with the queue because they are computed from the same `buildVocListPredicate`. `pin_voc_id` drops such a VOC silently, like an archived VOC.
- `pin_voc_id` (uuid, #383) is valid only with `view=triage`; any other view returns `422 validation.failed` (`invalid_for_view`). It prepends one VOC that the triage tab predicate would exclude, so the detail panel's re-triage deep link works on an already-triaged VOC. It is honoured only inside the caller's triage scope: an out-of-scope, archived, foreign-workspace, or unknown id — and, since #951, a VOC of an archived Managed System — is dropped silently with `200` (a 403/404 would be an existence probe). A VOC the tab already returns is not duplicated, and `page.cursor` / `page.has_more` come from the tab query alone.
- `q` (string, #821) is valid for `view=inbox` and `view=my`; with `view=triage` it returns `422 validation.failed` (`invalid_for_view` at path `q`), the same shape as `pin_voc_id`. It is trimmed, an empty or blank value is treated as absent (no filter, no error), and more than 100 characters returns `422 validation.failed` at path `q` (zod `too_big`). Matching is case-insensitive: `display_id ILIKE <q>%` (prefix) OR `title ILIKE %<q>%` (contains), with `\`, `%`, and `_` escaped and `ESCAPE '\'`, so `%` and `_` match literally; only bound parameters are used — never interpolation. `q` is applied inside the list predicate after the read-scope clause, so a VOC outside the caller's read scope never appears because its title matched, and `out_of_scope_summary` ignores `q`: it stays the count it would be without `q`, so the summary cannot be used to probe titles. Counts, navigation counts, and `pin_voc_id` never take `q`. Cursor pagination keeps working with `q` (same sort keys).
- Each `VocListItem` includes required `review_postponed_at: string | null`: an ISO timestamp mapped from `triage_state_review_postponed_at`, or `null` when not postponed. Among list views, only the authorized `view=triage` (`voc.read` ∩ `voc.triage`) exposes the timestamp; every other list view (including reporter `view=my` and `voc.read`-only inbox reads) returns `null`, preserving the required nullable response shape. On `GET /vocs/:id`, `review_postponed_at` is an optional nullable ISO timestamp included under the same `voc.read` ∩ `voc.triage` scope (`string` when postponed, `null` when not postponed) and omitted (key absent) for reporter-arm readers, `voc.read`-only readers, triage-only readers, summaries, and public reads. Post-write full detail envelopes omit `review_postponed_at` for every reader (cached write responses can be replayed after permission loss), and the flat `PATCH /vocs/:id` answer is unchanged. Triage `tab=unassigned` and `tab=high` retain postponed rows.
- The response is `{ items, page: { cursor?, has_more }, out_of_scope_summary? }`. `out_of_scope_summary: { count, severity_distribution }` is computed for `view=inbox` with a scoped read except on `tab=mine`, and is omitted when there is nothing outside the caller's scope (`voc/read/list.ts`).
- `view=triage` scope is deny-aware `voc.read` ∩ `voc.triage`. An empty intersection returns 403 `permission.denied`. When the actor holds `voc.triage` on the selected Managed System — or, with no selection, holds `voc.triage` anywhere — but lacks `voc.read` there, `requestable_permission` is `{ permission: 'voc.read', managed_system_id }` for that System; with no selection the System is the triage scope's only Managed System when triage is scoped to exactly one, and `null` when the triage scope covers several Systems or is workspace-wide (`voc.read` is requestable only per Managed System — the actor must select one). Otherwise the empty intersection still requests `{ permission: 'voc.triage', managed_system_id: null }`, including a selected System where triage is not held. A non-empty intersection with a selected System outside it returns 403 `permission.scope_required` and requests `voc.read` on that System when triage is held there but read is not; a selection that lacks triage there still requests `voc.triage` on that System.
- The preceding rules select the permission and System for a possible hint. A 403 from the shared VOC list scope resolver includes a concrete Managed System hint only if the same target check used by `GET /me/permissions/check` permits a new request or finds the actor's own `pending` or `needs_more_info` request on a supported System. In the latter case, the request button opens the existing request's progress. Explicit denies, archived Systems, unknown UUIDs, Systems in another workspace, and failed hint lookups leave the 403 code and message intact and omit `requestable_permission`. A hint with `managed_system_id: null` still lets the actor choose a System. Navigation and grouped counts skip these lookups.

`PATCH /vocs/:id` (body schema `packages/feature/shared/src/vocs/patch-request.ts`, `.strict()`) accepts `severity`, `owner_user_id`, `owner_team_id` (not both non-null), `analytics_area_id`, `triage_state`, `postpone_review`, and compensation-only `restore_review_postponed_at`. `postpone_review: true` sets `triage_state_review_postponed_at` on an untriaged VOC and emits `voc_triage_postponed`; on a VOC that is not untriaged it returns `422 validation.failed` (`invalid_state`). `postpone_review: false` clears `triage_state_review_postponed_at` to null on an untriaged VOC whose timestamp is set and emits one `voc_triage_postpone_cleared` row (same detail shape as `voc_triage_postponed`: `voc_id`, `actor_id`); when the VOC is not postponed the timestamp is unchanged and no postpone audit row is written. `postpone_review` together with `triage_state` is `422 validation.failed`. Other fields in the same request keep their normal audit rows and are applied in the same transaction. `restore_review_postponed_at` accepts an ISO-8601 datetime with offset only together with `triage_state: 'untriaged'`, mutually exclusive with `postpone_review`, and only when the current VOC is not untriaged. Invalid shape or field combinations return `422 validation.failed` at `restore_review_postponed_at` (the existing `postpone_review`/`triage_state` mutex still reports `postpone_review` first). A currently untriaged VOC returns `422 validation.failed` (`invalid_state`); a timestamp later than database `NOW()` returns `422 validation.failed` (`invalid`), both at `restore_review_postponed_at`. Restoration writes the exact supplied instant with no postpone audit row (`voc_triage_postponed` or `voc_triage_postpone_cleared`); ordinary triage-state/severity/owner/Analytics Area audits remain unchanged. New postpones store `date_trunc('milliseconds', NOW())` so the authorized read timestamp round-trips exactly; older postpones restore to the client-visible millisecond. In the same transaction, a postpone answer's `updated_at` equals the stored `triage_state_review_postponed_at` to the millisecond.

## VOC Owner Candidates And Changed Ownership (#1172)

`PATCH /vocs/:id` validates a changed resolved owner pair inside its transaction
against the locked VOC Managed System using the creation validator. A concrete
Actor requires same-workspace `internal_member`, effective `voc.triage` and
`voc.read` (deny-first, including expiry/revocation). Failures are 422
`validation.failed` with `fields[{ path: ['owner_user_id' | 'owner_team_id'],
code: <category> }]`, naming the field carrying the new value. Categories remain
`invalid_pair`, `foreign_workspace`, `archived_team`, `ineligible_actor`.
Existing pair-mutex error precedence is preserved. Any failure rolls back the
entire PATCH, including severity/Analytics Area/state and audit writes. Teams
keep active same-workspace validation; explicit null/null unassigns. Unchanged
ownership is not revalidated; historical records are not reassigned.

`GET /vocs/:id/owner-candidates` (requirement #1172 / U1-7):

- Session and workspace required; UUID `id` invalid → 422 `validation.failed`.
- Uses the detail visibility decision: hidden/missing/archived/foreign VOC →
  404 `not_found.record`. A visible VOC requires caller `voc.triage` on its
  Managed System, with the same denial and request-access detail as triage PATCH.
- Strict shared response: `{ actors: [{ id: uuid, display_name: string,
  eligible: boolean }] }`. No emails or teams. Eligible actors pass the exact
  mutation validator. Retain the current same-workspace owner Actor with
  `eligible: false` when ineligible; never disclose foreign-workspace actors.
- Evaluate workspace internal members in one bounded pass on one transaction /
  connection; order by display name then id. This is an advisory read; mutation
  revalidates current authority. No data writes, audit, entity links, queue
  changes or idempotency key. Response cache is private/no-cache.
- Triage uses these actor candidates; retained ineligible owners are labelled
  and disabled. A late owner 422 follows existing optimistic failure recovery:
  reselect/restore the originating VOC and show an owner-specific toast, without
  placing errors or staged values on another VOC.

## VOC Similarity Projection

`GET /vocs/pre-submit-peers?managed_system_id=<uuid>` is an authenticated,
read-only pre-submit peer query. It returns `200 { items: [{ id, display_id,
title, created_at }] }`: at most three active, authorized VOCs in the session
workspace and requested primary Managed System, ordered `created_at DESC, id
DESC`. `managed_system_id` is required and must be a UUID (`422
validation.failed`); a nonexistent or unreadable Managed System and no peers
are normal `200 { items: [] }` results. It uses the per-actor read rate-limit
tier and must not expose embedding availability, scores, totals, or counts.

`GET /vocs` returns a real `similar_count` for each operator list item
(reporter-arm rows omit it, #696 — §Reporter-safe VOC wire projection).
`GET /vocs/:id`
returns that same sole total plus `similar: { items }`; items are capped at
three, ordered `created_at DESC, id DESC`, and contain only `id`, `display_id`,
`title`, `reporter_facing_status`, and `severity`.

The peer predicate requires the same workspace and primary Managed System,
active (non-archived) status, non-self identity, and peer visibility through
the actor's `voc.read` scope or peer reporter ownership. Reporter ownership of
the source does not broaden peer visibility. Summary/triage-only envelopes omit
similarity entirely. Detail ignores `If-None-Match` and returns 200 while this
peer-derived projection has no projection-aware validator. See FO ADR-0031.

## Task release side effect (Issue #165)

`PATCH /tasks/:id` changing Task status into `released` snapshots active direct
`voc -> task evidence_of` links whose VOCs are active and in the same workspace,
then atomically publishes `tasks.create_public_update_review_candidates` inside
the request transaction. `PATCH /tasks/:id` itself exposes no candidate API; the
review endpoints are below. It does not change Reporter-Facing VOC Status or
create a Public Update.

`GET /vocs/:id/public-update-candidates` returns pending released-Task review
candidates only to Admins and Developers with `voc.triage` on the VOC's Managed
System. `POST /vocs/:id/apply-public-update-candidate` accepts a discriminated
`apply` or `dismiss` action. Apply requires the reviewer-supplied Public Update,
including `next_reporter_facing_status`; it never derives reporter status from
Task state (FO ADR-0005), creates the normal Public Update/audits, then actions the
candidate. Dismiss requires a non-empty `dismissal_reason` and records
`public_update_review_candidate_dismissed`. An out-of-scope Developer receives
the same `404 not_found.record` as an absent VOC; a Reporter receives `403`.

## POST /vocs/:id/create-finding

`POST /voc-clusters/:id/create-finding` reuses this request body and
idempotency rules; its own behavior is in [voc-clusters.md](voc-clusters.md).

```text
requirement_id: FOP-FIND-001
headers: Idempotency-Key UUIDv4 required
request body: strict object
  title string, trimmed, 1..200
  summary string, trimmed, required non-empty
  severity low|medium|high|critical required
  confidence optional low|medium|high
  owner_actor_id / owner_team_id optional nullable uuid (Finding responsibility)
  analytics_area_id optional uuid
  primary_managed_system_id optional uuid; defaults to the VOC's Primary
    Managed System and, when sent, must equal it
response body: 201 FindingDto with source_type 'voc', source_id <voc id>, and
  source { type: 'voc', id: <voc id>, relation_type: 'created_finding', link_id }
auth and permission:
  authenticated Actor in the workspace
  source VOC readable: the Reporter, or an Actor with voc.read on the VOC's
    Managed System (Admin included)
  finding.manage on the target Managed System (checkFindingManage with
    requireElevatedRole: false; Admin bypasses the grant)
validation errors:
  - id path param is not a UUID: 422 validation.failed
  - missing Idempotency-Key: 422 validation.failed
  - Idempotency-Key is not a UUIDv4: 422 validation.malformed_idempotency_key
  - invalid body or unknown keys: 422 validation.failed
auth and state errors, in check order:
  - VOC missing, archived, or not readable by the Actor: 404 not_found.record
    (the same envelope for all three)
  - target Managed System missing: 404 not_found.record
  - target Managed System archived: 409 conflict.parent_archived, field path
    primary_managed_system_id
  - Actor cannot manage Findings on the target Managed System: 403
    permission.denied
  - primary_managed_system_id differs from the VOC's Primary Managed System:
    422 validation.failed, field path primary_managed_system_id, code
    managed_system_mismatch
  - analytics_area_id unknown: 404 not_found.record
  - analytics_area_id in another Managed System: 422 validation.failed, field
    path analytics_area_id, code out_of_scope
  - analytics_area_id archived: 409 conflict.parent_archived, field path
    analytics_area_id
side effects: INSERT one Finding (source_type 'voc', source_id <voc id>) and
  one (voc, finding, created_finding) entity link with visibility
  internal_only, scoped to the VOC's Primary Managed System, in one
  transaction
audit events: finding_created_from_voc (subject is the Finding);
  entity_link.created when the link row was newly inserted
entity_links: (voc, finding, created_finding)
idempotency behavior: Idempotency-Key required. The hash is the raw body plus
  the VOC id and the route identity voc.create_finding. Replay of the same key
  and hash returns the stored 201; a reused key with a different hash is 409
  conflict.idempotency_key_reuse. Overload on the configured mutation bucket
  is 429 rate_limited.actor.
```

## VOC Recommendations

Embedding-based similar-VOC recommendations for one source VOC
(FR-VOC-004, `docs/adr/history/feedbackops/0034-voc-embedding-similarity-infrastructure.md`). The
FO ADR-0031 same-Managed-System projection in "VOC Similarity Projection" above
is a separate read. Recommendations are computed on read and never create or
join a cluster by themselves; only `confirm` does.

A VOC is visible to an Actor under the single FO ADR-0031 rule: the Actor has
`voc.read` scope on the VOC's Managed System (Admin has workspace-wide scope)
or reported it, and the VOC is not archived. The source VOC and every
candidate pass that rule.

`GET /vocs/:id/recommendations`

```text
requirement_id: FR-VOC-004
response body: 200, header Cache-Control: private, no-cache
  { available: true, embedding_version: int, items: Item[], total: int }
  { available: false, reason: "provider_disabled" | "source_not_embedded",
    embedding_version: int, items: [], total: 0 }
  Item { voc_id: uuid, display_id: string, title: string,
    severity?: low|medium|high|critical|null, reporter_facing_status,
    score: number 0..1 }
  severity is omitted for each candidate visible only through Reporter ownership
    (outside both deny-aware voc.read and voc.triage scopes for its Managed System).
    Operators retain severity, including null for an unclassified candidate.
  provider_disabled: the environment has no embedding provider.
  source_not_embedded: the source VOC has no vector at the active
    embedding_version yet. available false is never a silently empty list.
  items are candidates with cosine similarity score >= 0.75 (pinned in code,
    FO ADR-0034 D5), ordered by score DESC then id, at most 10. total counts all
    visible qualifying candidates before the 10 cap, so it can exceed
    items.length.
  Excluded and uncounted: archived VOCs, VOCs the Actor cannot see, the
    source itself, source-to-candidate pairs already confirmed, and pairs
    dismissed under the Actor's dismissal scope (below).
auth and permission: authenticated Actor in the workspace; source VOC visible
  to the Actor
validation errors: id path param is not a UUID: 422 validation.failed, field
  path id
auth and state errors: source VOC missing, archived, or not visible:
  404 not_found.record
idempotency behavior: none (read). Read rate-limit tier.
```

`POST /vocs/:id/recommendations/:candidate_id/dismiss` and
`POST /vocs/:id/recommendations/:candidate_id/confirm`

```text
requirement_id: FR-VOC-004
request body: none. No Idempotency-Key is read.
auth and permission:
  authenticated Actor in the workspace; both the source VOC (:id) and the
  candidate VOC (:candidate_id) visible to the Actor
validation errors:
  - id or candidate_id path param is not a UUID: 422 validation.failed, field
    path id or candidate_id
  - :id equals :candidate_id: 422 validation.failed, field path
    candidate_voc_id, code invalid
auth and state errors:
  - either VOC missing, archived, or not visible: 404 not_found.record. The
    same envelope for all three, so the response never confirms that an
    unreadable candidate id names a real VOC (FO ADR-0034 D4).
idempotency behavior: none. Mutation rate-limit tier.
```

`dismiss` records a dismissal for the pair at the active `embedding_version`
and returns `204` with no body. The dismissal scope is the FO ADR-0031 arm that
let the Actor see the candidate: the candidate's Managed System when it is in
the Actor's `voc.read` scope (Admin included), shared by every Actor with that
scope, or the dismissing Actor alone when the Actor could see the candidate
only as its Reporter. A repeat dismissal of the same pair under the same scope
and `embedding_version` leaves the stored decision unchanged. Audit event:
`voc_recommendation_dismissed` (subject is the source VOC).

Within this saved recommendation resource, `confirm` is the only path that creates or joins a cluster, through the same
cluster commands as `POST /voc-clusters` and `POST /voc-clusters/:id/vocs`,
inside one transaction. It returns `200`:

```json
{ "voc_cluster_id": "uuid", "cluster_created": true }
```

- If the source VOC is already a member of a cluster in its Primary Managed
  System, `confirm` joins the newest such cluster (`cluster_created: false`).
  Otherwise it creates a cluster titled with the source VOC's title and adds
  the source VOC as a member (`cluster_created: true`).
- It then adds the candidate VOC as a member. A candidate that is already a
  member is not an error.
- The source and candidate must share a Primary Managed System; otherwise
  `422 validation.failed`, field path `candidate_voc_id`, code `out_of_scope`.
- Cluster authorization applies: Admin, or Developer with `finding.manage` on
  the Managed System; otherwise `403 permission.denied`.
- The decision is stored as confirmed with the cluster id; a confirmation
  replaces an earlier dismissal of the same pair under the same scope. A
  confirmed pair is excluded from `GET /vocs/:id/recommendations` for every
  Actor at that `embedding_version`.
- Audit events: `voc_recommendation_confirmed` (subject is the cluster) plus
  the cluster commands' own audit events (`voc_cluster_created`,
  `voc_cluster_member_added`) as applicable, committed in the same
  transaction.

## Close-out responsibility (FO ADR-0067; VOC/Finding implemented by #1090)

VOC create keeps ordinary Reporter owner fields forbidden. Privileged owner
Actor/team override requires server `voc.triage`; authorized explicit null opts out and
omission requests defaults. Persist existing owner fields while remaining untriaged;
invalid explicit assignment rejects `validation.failed`, absent/invalid automatic defaults
fall through to existing scoped unassigned queue with Admin warning. Creation DTO/audit
returns safe routing metadata, with no private skipped-candidate IDs for Reporter.
VOC-origin Finding transitions use the destination resolver and retain source
visibility and atomic links/audit/replay. Task Request routing remains the separate 56-F item. Optional later triage assignment remains valid.

## Analytics Area report destination extension (FO ADR-0069)

These destination keys are implemented by #1077 (VOC/Finding part). Keep existing unfiltered,
legacy and paging behavior. Apply workspace and source authorization before Area filtering,
counts and page limits. A UUID matches only the source's own current `analytics_area_id`;
`unset` matches null. A syntactically valid unknown, foreign or System-incompatible Area yields
an empty authorized result, without catalog existence disclosure. Archived referenced Areas
remain filterable; they are not selectable as new classifications. Browser key is
`filter.analytics_area=<uuid|unset>`; clients translate it to the owning wire query key below.
Grouped report counts and exact list membership must share the owner predicate, including
cross-source availability rules; hidden links are not absent links. These ordinary reads write
no source records or domain audit events. Source repair commands keep their existing gates/audits.

For `GET /vocs`, the existing wire filter supports `filter.analytics_area` as UUID or `unset`;
no alternate wire key is introduced. `GET /vocs?view=inbox` without a tab is the non-archived total,
including resolved/closed VOCs. `tab=unassigned` requires both owner fields null;
`tab=no-task` is the direct active VOC→Task complement, a connection inspection rather than
mandatory work. `tab=high-no-link` matches high/critical severity and missing canonical expected
follow-up: no direct or qualifying cluster-origin Finding/Task Request/Task follow-up, using the
existing shared `buildVocListPredicate` / recovery predicate. #1226 also excludes a current
VOC-owned no-follow-up decision from this gap; #1045/#1077 introduced no separate VOC
resolution lifecycle. Count each VOC once.
Report links include the source Managed System UUID and Area UUID/unset. Existing Triage's archived
Managed System exclusions remain; report links use Inbox so retained context is still readable.

## VOC Cluster suggestions (FO ADR-0068; BE/shared shipped #1097; UI shipped #1098)

Requirement: FOP-VOC-003/004, FOP-OUT-004. VOC owns the separate non-domain
suggestion resource. Its read/generation never writes a Cluster or saved
recommendation decision. Existing saved confirm/create/join semantics above
remain unchanged; the new command is a second explicit human creation path.

```text
GET /voc-cluster-suggestions?managed_system_id=<uuid>
POST /voc-cluster-suggestions/:id/confirm
POST /voc-cluster-suggestions/:id/discard
POST /voc-cluster-suggestions/:id/restore
```

All routes require session/workspace validation. List filters the caller's
Finding-read MS scope, requires elevated `finding.read` and both active VOCs
readable through the existing VOC predicate, then C6 eligibility before ordering
and limit. Optional UUID MS filter grants no authority. Read tier; response
`200 { items }`, maximum 20 eligible pending pairs, score DESC/sorted UUID ASC.
Each item is `{ id, primary_managed_system_id, revision,
embedding_version, source_hashes:[hash_a,hash_b],
vocs:[{id,display_id,title,description_rich_content}, {...}] }`, in sorted UUID
order. Both bodies are current authorized VOC prose, not cached shadow text.
No partial pairs, unfiltered total, score/confidence, severity or Cluster ID.
Provider disabled returns `200 { available:false, reason:'provider_disabled',
items:[] }`; enabled reads return `200 { available:true, items }` (possibly
empty). This availability union is separate from saved recommendations/preview.

C6 first requires both active-version embeddings' source-row watermarks to be
at least the current VOC `updated_at`. Generation/read/confirm/restore recompute
`deriveVocEmbeddingInput(...).sourceHash` in TypeScript and compare both hashes
to scoring rows; provider/model/dimensions/version must match the pair and the
stored metadata and the active provider identity. Incompatible dimensions are
filtered before cosine distance.
Generation pins the independent `VOC_CLUSTER_SUGGESTION_CUT = 0.85`; saved
recommendations retain 0.75. Metadata refresh increments revision once, identical
retry changes nothing and spends no admission.

Reads filter elevated Finding scope and both canonical VOC visibility predicates
in SQL before ordering or paging. They use score DESC/sorted VOC UUID ASC/suggestion
ID ASC keyset pages of 100 visible candidates, checking C6 on each page, and
continue until 20 eligible pairs or exhaustion, stopping after 10,000 visible
candidates and returning only complete pairs found. This read ceiling never
limits whole-workspace occupancy calculation. No total is returned.

Mutation tier; required UUIDv4 `Idempotency-Key` and strict body:
`{ expected_revision, embedding_version, source_hashes:[hash_a,hash_b] }` for
confirm/restore, `{ expected_revision }` for discard. `expected_revision` is a
positive integer. Permission is elevated `finding.manage` on MS plus both VOC
reads, rechecked before replay. Missing/foreign/unreadable suggestion or VOC
is identical `404 not_found.record`; readable pair without management capability
is `403 permission.denied`; malformed inputs are `422 validation.failed`.
Stale revision/text/vector, membership, veto or restore expiry/conflict is
`409 conflict.stale_write`, without hidden pair detail. Same key with changed
request is `409 conflict.idempotency_key_reuse`. Serialize with coordinated
workspace/MS/member locks before the suggestion row and Cluster commands.

Confirm rechecks FO ADR-0068 C6, creates one human Cluster with title from the
reviewed sorted-first VOC, adds exactly two members and confirms it atomically.
`201 { voc_cluster_id, cluster_created:true }`; same-key replay or already
confirmed authorized command returns `200` with that same result, no second
Cluster/audit. Terminal confirmed replay still requires current pair read/manage
access, but does not rerun pending-membership eligibility against its own result.
Concurrent membership acquisition returns stale instead of joining. It writes
suggestion state/reference, existing Cluster creation/member/confirmation audits
and `voc_cluster_suggestion_confirmed`, all in one transaction. It
writes no saved recommendation decision or Entity Link and creates no execution
work. Existing domain Cluster APIs apply afterwards.

Discard sets soft discard actor/time and increments revision, retains the pair
across versions, returns `200 { id, revision, discarded_at, undo_until }`.
Repeat discard (with current revision) is a no-op and cannot extend the original
five-minute deadline. Restore is only by the original discard actor within that
server deadline; other actors receive `403 permission.denied`. After C6,
disjointness/pending-cap rechecks it clears that discard's veto and returns
`200 { id, revision }`; repeat successful restore with current revision is a
no-op. Same-key replay returns the original command result after authorization,
without mutating or renewing grace. Confirmed suggestions cannot be discarded
or restored. Changed human actions write suggestion discard/restore
audit events; no-op/replay/reads write none. These actions cannot delete or undo
Cluster/member/link/audit work, and affect no Dashboard/coverage queues.

## Draft Similar-VOC Preview (FO ADR-0068; shipped by #1099)

`GET /vocs/similarity-preview/availability` uses the POST's session/workspace
preHandlers for every role and the normal read rate tier. No request body or
Idempotency-Key is required. It returns strict `200 {available:true}` when
`VOC_SIMILARITY_PREVIEW=enabled` and `isEmbeddingEnabled` is true, otherwise
`200 {available:false, reason:'provider_disabled'}`. Cache control is
`private, no-cache`; unauthenticated requests return 401. This config-only read
performs no provider calls, paid ledger/budget writes, domain audit, Entity Link
or dashboard side effects. The normal read-tier abuse bucket remains in effect.
The create screen renders the semantic card only after `available:true`, with
no placeholder while loading, on error or when unavailable (FO ADR-0068 amendment,
2026-10-14). A POST `provider_disabled` outcome also hides the card.

Requirement: FOP-VOC-001/004, #340. `POST /vocs/similarity-preview`; strict body
`{ primary_managed_system_id:uuid, title, description_rich_content }`, existing
VOC title/rich-content validation, required UUIDv4 `Idempotency-Key`. Same
session/workspace boundary as VOC create; all roles, no triage/Finding grant.
Validate active selected MS without granting candidate reads. Existing request
body ceiling and 16 KiB UTF-8 derived prose ceiling are enforced before spend;
validation/rich-content errors use existing envelopes. Missing/foreign MS is
`404 not_found.record`; archived MS is `409 conflict.parent_archived`.

A distinct preview-abuse bucket is 10 requests/minute/actor, independent of
submit and paid budgets. Atomic Postgres paid reservation is actor 2/minute and
20/UTC day, workspace 10/minute and 100/UTC day across all roles/pods. If denied,
roll back all reservations; `429 rate_limited.actor` or
`rate_limited.workspace`, `{ budget_period:'minute'|'day', retry_after_seconds }`
and `Retry-After`. Fail storage with `500 internal.unexpected`, zero egress.
Disabled/invalid/unauthenticated/no-authorized-active-version-candidate inputs
make zero paid calls. With provider enabled and no authorized candidate, return
successful empty without spending a paid slot.

Sanitize content and send only `deriveVocEmbeddingText` prose, one input/call,
no attachment/mention attributes or candidate prose. Commit reservation before
cancellable provider I/O, ten-second deadline, zero automatic retries. All
attempts including failed/timeout/uncertain/crashed dispatch consume allowance.
Same-key changed canonical text/MS conflicts (`409 conflict.idempotency_key_reuse`);
concurrent/same-key retry never dispatches twice. VOC-owned ledger stores hashes
and provider/model/version metadata, never raw input or result IDs/titles.
Vector lives at most ten minutes, tombstone 24h; expiry applies even if cleanup
is late. Identical replay reauthorizes/requeries fresh candidates, never a cached
response body. In-flight/unknown outcome or incompatible in-flight configuration
returns `provider_outcome_unknown`; expiry returns `preview_expired`; new paid
attempt needs a new explicit button request/key.

```text
200 { available:true, items:[{id,display_id,title,created_at}] }
200 { available:false, reason, items:[] }
reason = provider_disabled | provider_failed | provider_timeout |
         preview_expired | provider_outcome_unknown
```

Candidate query: same current workspace/MS, unarchived, compatible active-version
embeddings with `e.updated_at >= v.updated_at`, `similarVocVisibilityPredicate`
before score ordering/limit; cosine >= 0.75, top three, score DESC/UUID ASC.
Recheck visibility and provider/model/version/dimensions after completion and
on replay. A true empty result is `available:true`; quota/unavailable is never
empty-success or heuristic fallback. No score/severity/private fields/total.
No VOC, Cluster/member, recommendation decision, domain audit, Entity Link or
Dashboard mutation. Operational budget/ledger writes and sanitized logs only.
Submission and saved embedding enqueue remain independent. Preview admission
is controlled by `VOC_SIMILARITY_PREVIEW=enabled|disabled` (default enabled),
independently of submission and saved embedding enqueue; no workspace settings UI.

Implementation details (#1099): sanitize first, derive text, then enforce
`VOC_SIMILARITY_PREVIEW_MAX_TEXT_BYTES = 16 * 1024` UTF-8 bytes. Over the ceiling
returns `422 validation.failed` with `fields:[{path:['description_rich_content'],
code:'too_big'}]` before reservation. Before a new reservation, an EXISTS query
uses the same visibility, MS, unarchived, active-version, provider/model/dimensions
and watermark filters as ranking. No compatible readable candidate returns
`{available:true,items:[]}` with no ledger, budget or paid transport writes.
The watermark is a conservative freshness signal, not a recomputed source hash.
Provider identity is read without I/O via `identity()`; one provider instance is
shared by route and saved ingestion jobs. A preview-owned AbortController covers
the call and response body read; an aborted signal is a timeout regardless of
the provider error wrapper. No retry is dispatched.

Resolve an existing actor-scoped key before disable/existence/budget shortcuts:
changed canonical MS/text hash conflicts; reserved/outcome_unknown returns unknown;
current disable returns provider_disabled; succeeded with incompatible identity/version
returns unknown, then an expired vector returns preview_expired; failed/timed_out
replay their reason; otherwise requery current readable candidates. A budget denial
or duplicate claim rolls back all four increments and rereads the committed ledger
before returning a denial. Replays never renew vector/tombstone TTLs.

Migration `0070_voc_similarity_preview.sql` precreates
`voc.similarity_preview_cleanup`, registered unconditionally every ten minutes.
Cleanup nulls expired vectors while preserving vector_expires_at, deletes request
tombstones only after 24h, and deletes only ended UTC budget windows. New app
SELECT/INSERT/UPDATE/DELETE grants are confined to these two operational tables;
invoker triggers deny platform_app DELETE of live tombstones/windows.


## Authorized VOC no-follow-up decision (#1226)

`POST /vocs/:id/no-follow-up` records `후속 조치 불필요` with a strict
`{ reason: string }` body. The raw reason is limited to 2000 characters, trimmed,
and required to remain nonblank. `DELETE /vocs/:id/no-follow-up` has no body and
withdraws the current decision; it never physically deletes it and needs no reopen reason.
Both commands require a UUIDv4 `Idempotency-Key`, use the mutation rate tier,
and return HTTP 200 with the existing detail-or-summary write-response matrix.
Route, method, subject and parsed input distinguish intents. A replay checks `voc.triage` and
both archive guards again and answers with the detail or summary built under current access. The stored
receipt is the first answer without `screen_context`, the shape the previous release replays (#4694). When
that receipt is over 16 KiB, its body is not stored and a retry returns `conflict.idempotency_key_reuse`.

Both check workspace ownership and deny-first `voc.triage` inside the transaction.
An Admin explicit deny returns `permission.denied`; Developer missing, expired or
revoked grant returns `permission.scope_required` with the existing requestable permission.
Missing/foreign VOC returns `not_found.record`; archived VOC/parent retains
`conflict.record_archived`/`conflict.parent_archived`. Authorization precedes
state-dependent conflict disclosure. POST requires high/critical severity, no
qualifying active direct or member-Cluster follow-up, and no current decision.
DELETE requires a current decision. Unavailable actions return HTTP 409
`conflict.stale_write`, `detail.failure_code=action_no_longer_available`.
Failures write no decision, source audit or recovery history.

Internal full detail readers receive optional typed `follow_up`:
`{ decision: null | { decision: 'no_follow_up', reason, actor_id, decided_at },
can_record: boolean, can_withdraw: boolean }`. Availability includes scoped triage
permission and archived-parent checks, and uses the canonical follow-up predicate
without exposing hidden linked identities. GET and composed post-write detail
use the same projection. Summary and `isReporterArm` omit the entire field;
`voc.triage` alone grants no full read. The detail UI additionally waits for an
approved scoped permission check, presents a required-reason dialog, and shows
current reason, actor, time and withdrawal.

VOC owns `voc.no_follow_up_decisions`: one state row per workspace/VOC, updated
on record/withdraw; audit events `voc_no_follow_up_recorded` (VOC, actor, reason)
and `voc_no_follow_up_withdrawn` (VOC, actor) retain history. The workspace recovery
lock precedes idempotency/capture/source locks. Recording resolves the
`high-severity-unlinked` occurrence with command evidence. Withdrawal reactivates
and clears personal hiding only if the current VOC is still an eligible gap;
a new link, lower severity or archival must not fabricate an active gap.

A current decision clears `no-link`/`high-no-link`, nav counts, Dashboard high
follow-up coverage, recovery and the Area report's `voc.high_no_followup` through
the VOC-owned canonical predicate. It changes neither `no-task`/`with_task` nor
reporter-facing status or unrelated queues. Direct active VOC→Finding/Task/Task
Request and member-Cluster→Finding/Task Request links still count independently
of relation, target status and target visibility. Frontend settlement refreshes
VOC detail/lists, nav, recovery, Dashboard summary and Area reports; drafts and
keys belong to the selected VOC/scope/action and are discarded on context loss.
