# Permission

Index and global rules: [03-api-contracts.md](../03-api-contracts.md). This file is the normative contract for the sections below.

## Permission

FO ADR-0066 (accepted 2026-10-13) amends this contract; it is implemented by
#1080–#1086 (migration 0058 applied, #1083 revision consumers shipped). #1080
implements requester edit/cancel/supplement revisions, required revisions for all
Admin decisions, supported-scope narrowing, and corresponding audits. #1081
implements selected owner/Admin detail and explained risk. #1085 implements
direct-grant options/writes and superseded-grant filtering.
Existing endpoints retain their other rules. Single-object scope is post-MVP;
source objects remain provenance. FR-PERM-001/002 are the requirement anchors.

```text
GET /me/permissions/check?capability={capability}&managed_system_id={uuid?}
  -> 200 { state, decision }
  -> 401 auth.session_invalid
  -> 422 validation.unknown_capability

GET /me/permissions/scope?capability={capability}
  -> 200 { scope: { kind: "all" } }
  -> 200 { scope: { kind: "scoped", managed_system_ids: [uuid, ...] } }
  -> 401 auth.session_invalid
  -> 422 validation.unknown_capability

POST /permission-requests
GET /permission-requests          # admin-only workspace list (#87)
GET /permissions/requests         # canonical review-console list
GET /permission-requests/mine     # caller's open requests; ?status=all = own requests in every status (newest 50)
POST /permissions/requests/:id/approve
POST /permissions/requests/:id/reject
POST /permissions/requests/:id/need-more-info
POST /permissions/requests/:id/deny
POST /permission-requests/:id/submit-more-info
GET /permissions/grants
GET /permissions/denies
POST /permissions/grants/:id/revoke
POST /permissions/denies/:id/revoke
# FO ADR-0066 lifecycle and direct-grant endpoints:
GET /permission-requests/:id      # requester-owned selected detail
PATCH /permission-requests/:id    # pending edit
POST /permission-requests/:id/cancel
GET /permissions/requests/:id     # Admin selected detail
GET /permissions/grant-options?actor_id={uuid}
POST /permissions/grants
POST /permissions/grants/batch
POST /permission-requests/batch
```

### Atomic capability batches (#2406, #2420)

`POST /permissions/grants/batch` accepts one `actor_id`, `items` (1–50 capability/scope
candidates), one `reason`, optional `expires_at` and the existing `self_approval`
envelope. `POST /permission-requests/batch` accepts `items` (1–50 requested
capability/scope candidates), one `reason`, optional `requested_expiration` and
`return_route_intent`. Both support `Idempotency-Key` and return
`201 { batch_id, items }`, with each item shaped like its single-endpoint result.
Each candidate passes the single-endpoint rules and writes its own audit record
with `batch_id`; one refused row rolls back the whole batch.

Row-scoped failures retain the existing error code, detail keys and `row N:`
message, and add `detail.item_index` (zero-based index in the submitted `items`).
This includes unknown capabilities, sensitive-reason validation, duplicate
candidates and per-row policy/write failures. Non-row errors need not carry an
index. Clients preserve the draft and identify the refused row from that field.

### `GET /me/permissions/check`

Point check of one capability for the session actor. `capability` is required
and must be a known capability; `managed_system_id` is an optional UUID. A
missing `capability` or a non-UUID `managed_system_id` returns
`422 validation.failed`; an unknown capability returns
`422 validation.unknown_capability`. The route is a read: it takes no
`Idempotency-Key` and carries no per-route rate-limit tier.

Response `200`:

```ts
{
  state: "approved" | "blocked_non_requestable" | "request_access" |
    "pending_request" | "hidden_existence" | "rejected" | "expired" |
    "revoked" | "summary_visible";
  decision:
    | { allow: true; via: "direct_grant" | "role" | "managed_system_scope"; grant_id?: uuid }
    | {
        allow: false;
        reason: "workspace_mismatch" | "explicit_deny" | "no_grant" |
          "grant_expired" | "grant_revoked" | "sensitive_reason_missing";
        requestable: Array<{ workspace_id: uuid; managed_system_id?: uuid }> | null;
      };
}
```

`state` is a display hint derived from `decision` plus the caller's own open
(`pending` | `needs_more_info`) Permission Request for the same capability and
the same `managed_system_id` scope (a request without a Managed System matches
only a check without one). Backend decisions on the enforcing routes stay
authoritative.

On a denied check with a concrete Managed System, `requestable` is `null` if the
exact target is outside the same scope candidates used to validate new requests.
This excludes archived and unknown Managed Systems. Existing allow decisions
still apply to historical data.

The generic check answers for the role layer only. For a caller whose role level
is `admin`, the route re-applies the per-capability admin module bypass declared
in `CAPABILITY_META.adminModuleBypass` (`packages/feature/shared/src/core/enums/capabilities.ts`)
through `applyAdminModuleBypass`, so the hint matches the module route that
enforces the capability. `always` turns any non-`workspace_mismatch` denial
into `allow: true, via: "role"`; `unless_denied` does the same except for an
`explicit_deny`; `none` leaves the decision unchanged.

### `POST /permission-requests`

The create body accepts `requested_expiration?: iso8601`. When present, the
service stores that requested end time on the Permission Request.

```ts
{
  requested_capability: string;
  requested_managed_system_id?: uuid;
  // requested_object_type/id are rejected when non-null (FO ADR-0066)
  reason: string;
  requested_expiration?: iso8601;
  source_object_type?: string;
  source_object_id?: uuid;
  source_action_id?: string;
  return_route_intent?: string;
}
```

Response adds `revision: 1` to
`{ id: uuid, status: "pending", created_at: iso8601 }`. Validate a known capability
and active workspace Managed System against server scope candidates inside the
transaction; reject ordinary workspace.admin requests and unsupported object
scope with `422 validation.failed`. Retain optional expiration, no default;
non-null expiration must be future. Already-effective access is
`409 conflict.capability_already_granted`; duplicate complete open scope/source
is `409 conflict.permission_request_duplicate`. An overlapping active Explicit Deny
returns `409 conflict.capability_already_denied` on creation and approval; lift
the deny first. Admin selected detail omits `approve` while the requested scope
overlaps a deny. Overlap follows [05 Permission Policy](../05-permission-policy.md).
Request creation participates in
recipient serialization with direct grant/approval (FO ADR-0066).

### `POST /permission-requests/:id/submit-more-info`

Any authenticated member may resubmit a request only when the request belongs
to that actor in the current workspace and has status `needs_more_info`. Admins
use the same requester check; there is no admin bypass. An unknown request id,
a request in another workspace, or another member's request returns
`404 not_found.record`.

The strict request body accepts:

```ts
{
  expected_revision: positive_integer; // required
  reason?: string; // 1–2000 characters
  requested_managed_system_id?: uuid | null;
  // Non-null object scope is unsupported; no object-scope mutation field (FO ADR-0066).
  requested_expiration?: iso8601 | null;
}
```

Omitted values keep the stored value. JSON `null` clears requested Managed System
only when server policy permits workspace scope, or clears requested expiration;
`reason` cannot be null. Legacy non-null object scope is rejected, never silently
stripped. Use server candidates and validate active workspace Managed System and
future non-null expiry; `{ expected_revision }` alone may resubmit unchanged values.
Submitted reasons are trimmed and must remain non-empty. A sensitive
capability returns `validation.sensitive_reason_required` for an empty resolved
reason; other capabilities return `validation.failed` with a `reason` field
error. Unknown keys and malformed values return `422 validation.failed`.
An invalid UUIDv4 `Idempotency-Key` returns
`422 validation.malformed_idempotency_key`; a stored capability outside the
current vocabulary returns `422 validation.unknown_capability`. An unknown
managed-system id or one from another workspace returns `422 validation.failed`
with `fields: [{ path: ['requested_managed_system_id'], code: 'custom' }]`. A
non-UUID `:id` returns `422 validation.failed`.

```json
{
  "id": "uuid",
  "status": "pending",
  "updated_at": "iso8601",
  "revision": 1
}
```

The command compares expected_revision after locking the request row inside
the idempotent run and accepts only `needs_more_info`; status/revision mismatch
returns `409 conflict.stale_write` with authorized current_revision. Success
advances revision/updated_at, and the audit gains previous/resulting revisions. A
resolved managed-system id must belong to the current workspace. When the
scope tuple changes, the service rechecks the capability in the same
transaction and returns `409 conflict.capability_already_granted` if the actor
already has it. An active-request unique-index collision returns
`409 conflict.permission_request_duplicate`.

An optional UUIDv4 `Idempotency-Key` stores and replays the `200` response for
the same actor, key, and body. Reusing that key with a different body returns
`409 conflict.idempotency_key_reuse`. The transaction updates the request and
writes the strict `permission_more_info_submitted` audit detail, including the
stored pre-image, atomically.

`GET /me/permissions/scope` (Slice 11 #215) is the per-Managed-System bulk
equivalent of `GET /me/permissions/check` and resolves in the same order, so
membership in its result is identical to a point check on every Managed System.
`all` is returned only when every Managed System is allowed; an active
Managed-System-scoped deny forces `scoped` enumeration.

`GET /permission-requests` (Slice 3 #87) — admin-only workspace-wide list of
open (`pending` | `needs_more_info`) requests by default, plus a `count`; it
accepts the same `status` filter as `GET /permissions/requests`. Guarded by the
`workspace.admin` capability (mirrors the managed-systems mutation gate); a
non-admin caller receives `permission.denied` → `403`. Response:

```json
{
  "requests": [
    {
      "id": "uuid",
      "requester_actor_id": "uuid",
      "requested_capability": "string",
      "requested_managed_system_id": "uuid | null",
      "requested_expiration": "iso8601 | null",
      "reason": "string",
      "status": "pending | needs_more_info | approved | rejected | cancelled",
      "revision": 1,
      "created_at": "iso8601"
    }
  ],
  "count": 0
}
```

`GET /permissions/requests` is the canonical Admin review-console list and
accepts `status=pending|needs_more_info|approved|rejected|cancelled|all`; without a
status it returns open requests. It uses the same review item shape, including
`requested_expiration` and proposed revision. Collection rows remain minimal;
Admin detail is fetched through the new selected-detail endpoint below. `all`
retains history including cancelled/expired/revoked; terminal rows expose no
decision actions. Cancellation disappears from both default open lists and mine.

### `POST /permissions/requests/:id/approve`

The strict approve body accepts:

```ts
{
  expected_revision: positive_integer; // required
  reason?: string;
  granted_managed_system_id?: uuid | null; // narrowing override
  expiration?: iso8601 | null;
  self_approval?: {
    policy_citation: string;
    peer_reviewer_absence: string;
  };
}
```

Omitting `expiration` keeps the request's `requested_expiration`; `null` grants
permanent access; an ISO datetime overrides the requested value. A datetime at
or before the current time returns `422 validation.failed` with
`fields: [{ path: ['expiration'], code: 'custom' }]`. The grant's `expires_at`
is the resolved value; even an unchanged non-null requested expiry must be future.
Omitted granted_managed_system_id keeps requested scope; a UUID narrows a server-
valid workspace ask to one active Managed System or retains that same system.
Null keeps workspace scope only if already requested and permitted. No widening,
sibling move, unsupported object scope, or fictitious system-scoped workspace.admin:
`422 validation.failed` with the offending field. Request fields stay unchanged.

Response is `200 { id, status: approved, grant_id, revision, updated_at,
requested_managed_system_id, granted_managed_system_id, requested_expiration,
granted_expiration }` (scope and expiry values nullable). The strict
`permission_approved` audit records both requested/granted scope and expiry,
previous/resulting revision, and previous_grant_id on reissue. It retains
its request subject and existing notification. Shared grant writer preserves
predecessor history and inserts a new grant ID on reissue. Eligible active duplicates conflict.
The Admin gate, status and proposed revision/replay rules below apply to approve too.

### `POST /permissions/requests/:id/reject`, `/need-more-info`, `/deny`

The three non-approving decisions share the approve route's gate and
transaction shape. Each requires `workspace.admin` (checked before any
`Idempotency-Key` replay, so a cached response never bypasses it); a
non-admin caller receives `403 permission.denied`. The request row is locked
inside the transaction. An unknown id or one from another workspace returns
`404 not_found.record`. Only `pending` and `needs_more_info` requests are
decidable; all four commands require expected_revision and compare it after
locking in the idempotent run. Status/revision mismatch returns
`409 conflict.stale_write` with authorized current_revision. Every successful
decision advances revision and updated_at; responses below also add both fields.
Unknown body
keys, or a value over 2000 characters, return `422 validation.failed`. An
invalid UUIDv4 `Idempotency-Key` returns `422 validation.malformed_idempotency_key`;
a valid one stores and replays the `200` response for the same actor, key, and
body, and reuse with a different body returns `409 conflict.idempotency_key_reuse`.
The four decision routes use the `sensitive` rate-limit tier (5 per minute per
Actor).

A decision never executes the originally blocked domain action. Each success
writes one audit event, with `capability`, `managed_system_id`, and
`requester_actor_id` in its detail.

#### `POST /permissions/requests/:id/reject`

```ts
{ expected_revision: positive_integer, reason?: string } // max 2000; non-empty after trim
```

An empty or whitespace-only `reason` returns `422 validation.failed` with
`fields: [{ path: ['reason'], code: 'too_small' }]`. The request moves to
`rejected`; no grant or deny row is written. The requester receives a
`permission_request.decided` notification (`outcome: "rejected"`). The audit
event is `permission_rejected`, with `reason` in its detail.

```json
{ "id": "uuid", "status": "rejected" }
```

#### `POST /permissions/requests/:id/need-more-info`

```ts
{ expected_revision: positive_integer, note?: string } // max 2000; non-empty after trim
```

An empty or whitespace-only `note` returns `422 validation.failed` with
`fields: [{ path: ['note'], code: 'too_small' }]`. The request moves to
`needs_more_info` and stays decidable. This decision sends no
`permission_request.decided` notification. The audit event is
`permission_needs_more_info`, with `note` in its detail.

```json
{ "id": "uuid", "status": "needs_more_info" }
```

#### `POST /permissions/requests/:id/deny`

```ts
{ expected_revision: positive_integer, reason?: string } // max 2000; non-empty after trim
```

An empty or whitespace-only `reason` returns `422 validation.failed` with
`fields: [{ path: ['reason'], code: 'too_small' }]`. Deny writes an explicit
deny row for the requester, the requested capability, and the requested
Managed System (with `reason`, created by the deciding admin), and moves the
request to `rejected`. If the requester already has an active deny for that
scope, the route returns `409 conflict.capability_already_denied`. The
requester receives a `permission_request.decided` notification
(`outcome: "rejected"`). The audit event is `permission_denied`, with
`reason` and `deny_id` in its detail.

```json
{ "id": "uuid", "status": "rejected", "deny_id": "uuid" }
```

### Active grants and denies

`GET /permissions/grants` and `GET /permissions/denies` require
`workspace.admin`; non-admin callers receive `403 permission.denied`. Both
return `{ items }` for the current workspace, ordered newest first, without
pagination. Grant items contain `id`, `actor_id`, `capability`,
`managed_system_id`, `granted_by_actor_id`, `granted_at`, and `expires_at`.
Only rows with `revoked_at IS NULL`, proposed `superseded_at IS NULL`, and no
expiry or a future expiry are returned. A department-rule row also carries
`authorizes`: `true` when the row meets the
[department-rule eligibility policy](../05-permission-policy.md#department-rule-policy),
`false` when that policy now excludes it. An excluded row stays listed for
inspection and revoke; replacement by a direct grant or approval follows the
same policy (a removed declaration is still refused as
`validation.unknown_capability`). `true` is not a full access decision: scope,
catalog, role, denies and token gates still apply.
Other rows omit it.
Deny items contain `id`, `actor_id`, `capability`,
`managed_system_id`, `reason`, `created_by_actor_id`, and `created_at`; only
rows with `revoked_at IS NULL` are returned.

### `POST /permissions/grants/:id/revoke` and `/permissions/denies/:id/revoke`

Both commands require `workspace.admin`, use the `sensitive` rate-limit tier,
and accept a strict body `{ reason: string }`. The reason is trimmed and must
contain 1–2000 characters. An optional UUIDv4 `Idempotency-Key` replays the
same `200` response for the same Actor, key, and body; the Admin capability is
checked inside the transaction before replay. Reusing the key with a different
body returns `409 conflict.idempotency_key_reuse`.

Each command locks its target row in the current workspace. A missing row or a
row from another workspace returns `404 not_found.record`. An already-revoked
row, expired grant, or proposed superseded grant returns `409 conflict.permission_not_active`.
The `:id` path parameter must be a UUID; otherwise the route returns
`422 validation.failed`.

Grant revoke sets `revoked_at`, `revoked_by_actor_id`, and `revoked_reason`,
then writes one `permission_revoked` audit row with subject type
`permission_grant` and detail `{ grant_id, capability, managed_system_id,
grantee_actor_id, reason }`. The grantee receives the in-app and email
`permission_grant.revoked` notification. Its subject reference is allowed for
the grantee and workspace Admins and unavailable to other Actors.

Deny lift sets `revoked_at` and `revoked_by_actor_id`, then writes one
`permission_deny_revoked` audit row with subject type `permission_deny` and
detail `{ deny_id, capability, managed_system_id, denied_actor_id, reason,
self_lift?: true }`; `self_lift` is present only when the deny targets the
Admin lifting it.
The reason is retained in the audit row; the deny table has no reason-for-lift
column. A self-lift follows `permission_self_approval`: `forbidden` returns
`403 permission.denied` without changing the row or writing an audit event, and
`allowed` permits the lift. An Admin may revoke their own grant because it only
lowers privilege. Lifting a deny sends no notification.

Both return `200 { id, revoked_at }`. Permission Request status is unchanged.
Expired reissue under FO ADR-0066 inserts a fresh ID after marking its exact-tuple
predecessor superseded_at; audit and both writes are atomic. Preserve grant
provenance/revoke metadata and full unique scope tuple, exclude superseded rows
from all effective readers and seed checks, and keep old-ID revoke 409.
The next permission check observes the revocation immediately; a revoked grant
is requestable again, and so is an expired grant (#767), while an explicit active
deny remains non-requestable. `workspace.admin` is the exception: it is never
ordinarily requestable (FO ADR-0066 O3), so its no-grant, expired and revoked denies
carry `requestable: null` and map to `blocked_non_requestable` (#1239).

## Requester and selected-read contracts (FO ADR-0066; implemented #1080–#1083)

All commands below use strict shared schemas (under
`packages/feature/shared/src/core/permissions/`). IDs must be UUIDs; revision is a positive
integer. Unknown keys, missing revision, malformed fields/unsupported scope or
past resolved expiry return `422 validation.failed` with field paths. Malformed
UUIDv4 key returns `validation.malformed_idempotency_key`.

Owner item lookup combines ID + session workspace + requester, with no Admin
bypass: missing/foreign/non-owner all `404 not_found.record`. Admin reads/commands
check `workspace.admin` first (403 on failure), then workspace-filtered 404.
Require session for all reads/writes (401 if invalid). Optional UUIDv4 mutation
keys replay stored success after authorization, before status/revision validation;
hash action/ID/revision/body. Different-body reuse is 409
`conflict.idempotency_key_reuse`. Transaction/audit/idempotency failure rolls back
all writes. Read endpoints accept no Idempotency-Key and have no mutation tier.

### `POST /permission-requests/:id/cancel` (implemented #1080)

Strict body `{ expected_revision: positive_integer, reason?: string }`; trim
reason, max 2000, empty treated as omitted. Requester only; `pending` or
`needs_more_info` only. Lock/reload and compare revision inside the idempotent run;
wrong status/revision is `409 conflict.stale_write` with `{ current_revision }`
(proposed detail shape after authorization). Success:
`200 { id, status: cancelled, updated_at, revision }`. Use mutation rate-limit tier.
Set cancelled, advance revision/time, free existing open uniqueness. Strict new
`permission_request_cancelled` request-subject audit includes previous status,
requester/capability/scope, reason if supplied and previous/resulting revisions.
No grant, deny, entity link, notification, blocked-action execution or queue write;
derived open Dashboard/mine counts lose this request. No owner-resolution effects.

### `PATCH /permission-requests/:id` (implemented #1080)

Strict body `{ expected_revision, reason?, requested_managed_system_id?: uuid | null,
requested_expiration?: iso8601 | null }`. Only `pending`; needs_more_info uses its
existing supplement path. Omit keeps, null clears nullable values only if policy
allows. Immutable requester/capability/source/return intent cannot be supplied.
Retain ID, advance revision/time, return `200 { id, status: pending, updated_at,
revision }`. Use mutation tier. Validate supported scope/expiry and resolved reason,
including sensitive reason requirements, inside transaction; reject legacy object
scope. Changed scope already held is `409 conflict.capability_already_granted`;
complete open-tuple collision is `409 conflict.permission_request_duplicate`.
No partial writes; status/revision rules match cancel. New strict request-subject
`permission_request_updated` audit includes identity, complete previous/resulting
editable reason/scope/expiry and revisions. No grant/deny/link/notification/domain
action or queue write; derived status lists reflect current request. No owner resolution.

### Requester mine and `GET /permission-requests/:id` (#1080 / #1081)

Mine stays session-only and owner scoped. Without a query it returns only the caller's open
(`pending` | `needs_more_info`) requests, newest first, unbounded as before. `?status=all` (#657)
returns every status of the caller's own requests in the caller's workspace, ordered `created_at desc, id desc`,
at most the newest 50 (no truncation signal). The item shape is the same; only `status` takes all seven values.
Any other `status` value or any other query key is `422 validation.failed`. Items carry revision, requested_expiration,
updated_at and return_route_intent. Selected owner detail returns
current request identity, reason, supported requested scope, source/return intent,
status/timestamps/revision, latest Admin question (nullable), typed editable scope
candidates and allowed actions (edit only pending, supplement only needs_more_info,
withdraw either open; terminal none). Latest question comes through a Core-owned
audit projection, not a Permission query into audit storage. No risk, deny internals,
email, raw Survey text or unsafe source summaries. Item ownership 404 as above.
No writes, audits, links, notifications, queue or default-owner effects for these reads.

### `GET /permissions/requests/:id` (#1081)

Admin selected read, 200 current request/revision and requested/source context,
requester display name/Role Level, effective access/scope/expiry, administrative
authority context, authorized safe source summary when available, matching active
deny state, typed approval scope candidates and allowed decision actions. Terminal
requests have no actions. Risk is `risk_indicators: [{ code, evidence }]` with
proposed codes `sensitive_capability`, `workspace_scope`, `no_expiration`,
`active_deny`; evidence contains the corresponding capability, requested scope,
null expiry or overlapping deny scope. Workspace asks overlap all active denies
for that capability; system asks match workspace/same-system denies, not sibling
or revoked denies. A successful zero-signal result is `[]`; failed computation
returns an error (existing `internal.unexpected` 500), never a false safe result.
Permission computes only selected-row context, no per-list-row risk/large source
collection scan. Source-owner gates/allowlists apply; Admin without personal Survey
capability receives no restricted response text. No email or deny-reason leakage
into requester detail. Read has no writes/audits/links/notification/queue/default effects.

Selected response contracts are exported as `permissionRequestOwnerDetailSchema`
and `permissionRequestAdminDetailSchema` from
`packages/feature/shared/src/core/permissions/selected-detail.ts`. Both responses carry the
request fields at the top level, preserving the mine names, plus
`requester_actor_id` and nullable `source_summary`. Owner detail adds
`latest_admin_question`, `latest_admin_decision` (`{ outcome: 'rejected' \| 'denied', reason, created_at }` of the latest refusal, only while the request is `rejected`, else `null`; `reason` is the reviewer's text for `rejected` and always `null` for `denied`, because an explicit deny's reason is the operator's record and never reaches requester detail; read through `core.latest_permission_request_decision`, migration 0164), `editable_scope_candidates`, and `allowed_actions`
(`edit`, `supplement`, `withdraw`). Admin detail adds `requester`
(`id`, `display_name`, `role_level`), `effective_access`,
`administrative_authority`, `approval_scope_candidates`, `matching_denies`,
`risk_indicators`, and decision `allowed_actions`
(`approve`, `reject`, `need_more_info`, `deny`).

`effective_access` contains the existing capability `decision`, effective `scope`,
and the selected decision grant's nullable `expires_at` and
`granted_managed_system_id`; role-derived access has no grant expiry.
`administrative_authority` records the reviewer's `workspace.admin` authority,
`is_requester`, resolved `permission_self_approval`, and
`self_approval_required`. Forbidden self-approval omits `approve` from actions.
Scope candidates never broaden or move a system request to a sibling. If the
original requested scope is unsupported by the command's shared scope policy
(including legacy workspace-scoped Developer capabilities and object requests),
Admin detail returns no approval candidates or `approve` action. Supported
workspace `survey.export` requests retain workspace approval and system narrowing;
non-approving decisions and requester withdrawal remain available for open requests.

Risk evidence is a strict union: `sensitive_capability` has `{ capability }`,
`workspace_scope` has `{ managed_system_id: null }`, `no_expiration` has
`{ requested_expiration: null }`, and `active_deny` has
`{ denies: [{ id, managed_system_id }] }`. Matching denies expose only ID and
scope, with no deny reason. Historical unknown capability data fails selected
context calculation with `internal.unexpected`; collection reads stay minimal.

VOC and Task owner projections return only authorized
`{ type, id, display_id, status }` navigation metadata by workspace and source ID.
Their existing source-owner read gates apply, independently of review authority:
VOC uses scope-or-reporter visibility; Task requires an elevated Role Level and
`finding.manage`, matching its shipped detail route.
Survey, Survey Response and other unavailable sources remain opaque with
`source_summary: null`; selected reads do not query raw Survey candidate or
response readers. Selected context uses a repeatable-read, read-only transaction
without recipient/request mutation locks. The Core question projection is called
only after owner authorization; Auth owns the email-free display-name projection.

## Direct-grant contracts (FO ADR-0066 / #1085)

### `GET /permissions/grant-options?actor_id={uuid}`

Admin capability gate before data; invalid/missing UUID is 422 validation.failed;
unknown/foreign recipient is 404 not_found.record. Return 200 recipient ID/display
name/Role Level, typed supported capability/scope candidates, governance/self-policy
requirements, and advisory preflight per candidate: matching open request ID/review
route, overlapping deny IDs/lift destination, or available. All references are
workspace-filtered Admin-safe; no email. Workspace comes from session. Read has
no mutation tier, idempotency, writes/audits/links/notifications/queue/default effects.

The strict response is `permissionGrantOptionsSchema` in
`packages/feature/shared/src/core/permissions/admin.ts`:

```ts
{
  recipient: { id: uuid, display_name: string, role_level: 'admin' | 'developer' | 'user' },
  self_policy: 'allowed' | 'forbidden',
  self_approval_required: boolean,
  candidates: [{
    capability: known_capability,
    managed_system_id: uuid | null,
    governance_required: boolean, // true only for workspace.admin
    preflight:
      | { state: 'available' }
      | { state: 'request_review', request_id: uuid, review_route: string }
      | { state: 'deny_lift', deny_ids: uuid[], lift_route: string },
    prerequisites?: [{
      capability: 'voc.read',
      managed_system_id: uuid | null,
      state: 'held' | 'missing' | 'denied'
    }]
  }]
}
```

`voc.create` (ADR-0113, #1358) is Managed System scoped like `voc.read_public`: a direct grant is system-scoped only (the API rejects a workspace-wide grant with 422), to a User as well, although the decision function still honors an existing workspace-wide grant; a deny with `managed_system_id` blocks creation in that system only. A grant matters only in a system whose `voc_create_mode` is `restricted`; a deny applies in open mode and on the platform system too (`api/core.md`, `api/voc.md`).

Only a `voc.triage` candidate includes `prerequisites`, and the key is omitted
otherwise. An empty array is invalid. The prerequisite is `voc.read` on the same
Managed System; a workspace-wide triage candidate would use workspace `voc.read`
(`managed_system_id: null`). `held` means the recipient's effective `voc.read`
covers that scope (deny-aware and expiry-aware, the same rule as
`resolveCapabilityScope`). `denied` means an active explicit `voc.read` deny
blocks it, and an explicit deny wins over a covering grant. `missing` is every
other gap, including an expired grant. The field does not imply that
`voc.triage` grants `voc.read`, and it does not add a role bundle.

`available` means no matching open ask or overlapping active deny; it is advisory,
and submission still checks active duplicates and all write-time rules. Review links
use `/admin/permissions/requests?selected={request_id}`; deny lift links use
`/admin/permissions/grants?tab=denies&selected={first_deny_id}`. Deny IDs sort by ID.
Workspace governance confirmation belongs to the form, with no extra backend body key.

### `POST /permissions/grants`

Strict body `{ actor_id: uuid, capability: known_capability,
managed_system_id?: uuid, expires_at?: iso8601, reason: string,
self_approval?: { policy_citation: string, peer_reviewer_absence: string } }`.
Omitted managed_system_id means workspace only when capability policy permits;
omitted expiration means permanent. No object/team/Analytics Area/free-text scope.
Reason is trimmed 1–2000 for all direct grants; supplied expiry must be future.
Known capability vocabulary is `CAPABILITY_META`; server validates current active
workspace scope candidates. `workspace.admin` is workspace-only and selected via
an explicitly named governance mode with reason and confirmation in the form.
No ordinary request-access candidate offers it. Self-grant forbidden returns 403
permission.denied; allowed requires the strict non-empty existing self envelope.
Another-Actor envelope or missing/invalid allowed-self envelope is 422 validation.failed.

Sensitive tier (5/minute/Actor); optional UUIDv4 key. Gate workspace.admin inside
transaction before replay, even if access was denied since the original submit.
Unknown/cross-workspace recipient 404; invalid fields, scope, expiry, reason or
self envelope 422; eligible active duplicate `409 conflict.capability_already_granted`.
Matching open ask is `409 conflict.permission_request_duplicate` with proposed
Admin-safe `{ request_id, review_route }`; overlapping active deny is
`409 conflict.capability_already_denied` with proposed `{ deny_ids, lift_route }`.
Extend the closed error detail union (FO ADR-0012), without inventing error codes.
If both exist, matching ask directs to review; review still obeys deny precedence.
For workspace grant, any same-capability deny overlaps; for system grant only
workspace/same-system denies overlap. Neither request nor deny is silently changed.

Resolve/lock recipient through Auth seam; use recipient → request when relevant →
workspace policy → grant order and shared Permission grant command with approval.
Request creation/edit/supplement serialize by recipient too. Expired exact-tuple
reissue sets proposed superseded_at and inserts a fresh ID; no in-place renewal.
A direct grant or approval also supersedes an exact-tuple department-rule grant that the current capability policy excludes from authorization.
Return `201` actual `permissionGrantAdminItemSchema` item, parsed through shared
schema (`packages/feature/shared/src/core/permissions/admin.ts`), not fabricated form input.
New strict `permission_granted` grant-subject audit includes actual grant/recipient/
capability/scope/reason/expiry, create/reissue mode, predecessor ID on reissue,
self_grant: true and envelope only on self grant. Failed audit rolls back predecessor,
replacement and idempotency. No fake request, Role Level change, entity link,
request-decided notification or automatic domain action. No stored queue writes or
owner/reviewer resolution. Next privileged call on an existing recipient session
sees access immediately; invalidate client check/scope/grant caches on success.

## Site and room grants (ADR-0154; #1844c)

Permission services accept an optional `scopeCatalog: ScopeCatalog`. The module
factory `createPermissionServices` passes it to request, decision, direct-grant
and selected-read services. Boot selects the sole Scope source and supplies the
catalog in #1844d; no catalog means every site/room write fails closed with
`422 validation.failed`, message `scope catalog is not configured` and the kind
field path. Existing Managed System flows do not depend on this catalog.

`scope.read` and declared capabilities with `grantScope: 'site_room'` ([ADR-0192](../../../adr/0192-site-room-grant-scope-for-capabilities.md), [05-permission-policy.md](../05-permission-policy.md#declared-capabilities-adr-0157-1902)) accept `site` and `site_room` and never accept `managed_system`. Every `workspace`-scoped capability retains `managed_system` and rejects `site` and `site_room`, except `saved_view.approve`, which is granted directly for a `space` only. Input fields are optional without schema defaults; services resolve omitted kind to `managed_system`. Managed System payloads keep their existing keys and values. Site/room responses add scope fields and retain the nullable Managed System field. Site scope includes future rooms added to that site's catalog. Site/room writes reject Managed System or object authorization fields and unknown catalog values with `validation.failed` and the relevant field path.

### Request and decision fields

`POST /permission-requests` additionally accepts:

```json
{
  "requested_capability": "scope.read",
  "requested_scope_kind": "site_room",
  "requested_scope_site": "SITE-A",
  "requested_scope_room": "RA1",
  "reason": "Read synthetic room data"
}
```

For `site`, omit room or send null. The creation, mine, collection, owner detail,
supplement/edit/cancel and decision responses add `requested_scope_kind`,
`requested_scope_site`, `requested_scope_room` for site/room requests. Requester
item authorization remains workspace plus owner, with 404 for another actor.
Editing/supplementing accepts the same optional scope fields; omitted means keep
and null clears site/room only if the resulting target remains valid.

Approval accepts `granted_scope_kind`, `granted_scope_site`, `granted_scope_room`.
Omitted values retain the requested target. A site request may narrow to a room
in the same site; changing site, changing a requested room or widening a room to
a site is refused. Approval validates both the requested and resulting targets
against the current catalog. Success adds both requested and granted scope fields.
Rejection and needs-more-info retain the requested fields. Explicit deny is
`validation.failed` for `scope.read`, any `site`/`site_room` request, and any
`site_room` capability (even on an older `managed_system` request); selected
review never offers `deny` in those cases. When a request's scope kind does not
match the capability's current `grantScope` (in either direction), selected
review offers no approval, edit or supplement candidate and no `deny`; an admin
can still reject an open request and its owner can withdraw it. For an open
request, the owner also gets only `withdraw` when a site/room target left the
catalog or the owner's current Role Level may no longer hold the capability.
Closed requests have no owner actions. Selected admin `effective_access`
for a site/room request reflects the authoritative room judgment (current Role
Level, capability-wide explicit deny as `explicit_deny`, current `grantScope`,
active grant) and adds `scope_kind`, `scope_site`, `scope_room` and, when held,
`granted_scope_*`. Its legacy Managed System `scope` is always
`{ kind: "scoped", managed_system_ids: [] }` for these targets, never `kind: "all"`.
Keeping the existing union avoids forcing screen consumers to adapt in this API node. A site request is never a workspace-scope risk.

### Candidate read

`GET /permission-requests/scope-candidates` (optional query `?capability=<name>`,
default `scope.read`) requires a valid workspace-member session and returns the
caller's coverage for that registered `site_room` capability, never another
actor's grants. An unknown `capability` returns `422 validation.unknown_capability`;
a non-`site_room` capability returns `422 validation.failed` at `capability`:

```json
{
  "sites": [
    {
      "site": "SITE-A",
      "label": "Synthetic A",
      "rooms": [{ "room": "RA1", "granted": false }],
      "siteGranted": false
    }
  ]
}
```

No catalog returns `{ "sites": [] }`. Only catalog sites and rooms are emitted.
`granted` includes an active site grant's coverage; `siteGranted` means an active
site grant, rather than independently held room grants. This candidate read is
the only endpoint enumerating ungranted room names. Selected-detail candidates
contain only the selected request target; the candidate read supplies room choices.
No session or `ScopeCheck` room-name expansion is added here.

### Direct grants and lists

`POST /permissions/grants` accepts `scope_kind`, `scope_site` and `scope_room`
for Site and room grants. For example:

```json
{
  "actor_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "capability": "scope.read",
  "scope_kind": "site_room",
  "scope_site": "SITE-A",
  "scope_room": "RA1",
  "reason": "Read synthetic room data"
}
```

The response retains the existing grant item fields and adds `scope_kind`,
`scope_site`, `scope_room`. Grant options add a candidate with
`scope_kinds: ["site", "site_room"]`, `managed_system_id: null` for `scope.read`
(`governance_required: false`, `preflight: { "state": "available" }`) and for
each declared `site_room` capability the recipient's Role Level may hold (with
`preflight` reflecting any active capability-wide deny).
The kind list, rather than the null Managed System field, identifies supported
site/room targets. This advisory candidate does not enumerate rooms or replace
write-time target preflight.

`GET /permissions/grants` additionally accepts optional `scope_kind` and
`scope_site` filters. Site/room items add `in_catalog: boolean`; missing catalog
or removed values produce false. These rows remain visible and revocable by ID.
The original active/expiry filter remains. Revoke accepts site/room grant IDs
without catalog validation so removed targets can be cleaned up.

Approval and direct grant share `writePermissionGrant`, including exact-kind/site/
room predecessor identity, fresh-ID expired reissue, recipient serialization,
transactional audit and idempotency. Every site/room lifecycle audit carries scope
fields; approval also records requested/granted targets. Any Role Level can hold
`scope.read`, while declared `site_room` capabilities enforce their `roleLevels`
allow-list; Admin self-grant uses the existing policy/envelope and self_grant
audit. Resolver calls observe writes immediately. Production session snapshot and
sessionVersion polling integration remain #1844d's assembly responsibility.

### Saved View approval Space grants

An administrator can delegate `saved_view.approve` for one Space via
`POST /permissions/grants`. Send `scope_kind: "space"` and a nonempty
`scope_space` matching a Space ID represented by a menu in the server's loaded
declaration snapshot.

```json
{
  "actor_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "capability": "saved_view.approve",
  "scope_kind": "space",
  "scope_space": "mars",
  "reason": "Delegate approval for this system"
}
```

Writing Space grants is behind the deploy switch `PERMISSION_SPACE_GRANTS`
(`enabled` | `disabled`, default `disabled`; ADR-0177, #3252). While it is off,
a new direct grant or batch with a `scope_kind: "space"` item returns
`409 conflict.space_grants_disabled` (a batch names the row: `row N: …` and
`detail.item_index`) and the batch writes nothing. A retry with the
`Idempotency-Key` of a request that already succeeded while the switch was on
still returns its stored `201`, because nothing new is written. Listing, checks
and revoke of existing Space rows work with the switch in either state.

For `POST /permissions/grants/batch`, put the capability and both scope fields
on each item. Share the recipient, reason and optional expiry at the batch
level. The batch is atomic. Only `saved_view.approve` supports this scope kind.
An unknown Space or a Space grant combined with Managed System, Site or room
coordinates fails validation. Ordinary permission requests cannot create Space
grants, including requests that specify only the capability.

`GET /permissions/grants` accepts `scope_kind=space` and a `scope_space` filter.
Space items return the two scope fields, `managed_system_id: null`, and
`in_catalog` indicating whether the Space is present in the loaded snapshot.
A grant whose Space was removed stays visible while active and can still be
revoked by ID via `POST /permissions/grants/:id/revoke`. Grant and revoke audit
details include the Space coordinate. Active uniqueness and expired reissue
use the exact Space, so one actor can hold independent grants in different
Spaces. [Kernel §21.4](../../../contract/kernel/21-04-server-responsibility.md#214-서버-몫-정책-decided-adr-0099)
defines how Saved View approval uses these grants.

## Permission groups (ADR-0163, #2408)

A permission group is a named capability set. It holds **no** managed-system or
Site scope: the scope is picked on the request or grant. Grants and requests made
from a group are ordinary capability rows; `permission_group_id` on them only
records the origin. Editing or archiving a group never changes existing grants or
open requests.

```text
GET    /permission-groups                 # groups visible to the caller
GET    /permission-groups/:id             # one visible group (share links)
POST   /permission-groups
PATCH  /permission-groups/:id
POST   /permission-groups/:id/archive
PUT    /permission-groups/:id/shares      # personal groups only
POST   /permissions/requests/batch/:batch_id/decide
POST   /permission-requests/batch/:batch_id/submit-more-info
```

### Model and visibility

- `kind`: `operator` (made by `workspace.admin`, usable for direct grants, visible
  to every workspace session) or `personal` (made by anyone, a request template
  only, visible to its owner, the actors it is shared with, and `workspace.admin`).
- `name` 1–80 characters after trim, unique among non-archived groups of the same
  kind and owner (`operator` groups: unique in the workspace) →
  `409 conflict.permission_group_name_taken`. `description` ≤ 500.
- `capabilities`: 1–50 distinct known capability names. On create or when adding
  a member during an update, a personal group rejects sensitive, token-only, or
  non-ordinarily requestable capabilities with `422 validation.failed` and
  `fields: [{ path: ['capabilities', i], code: 'custom' }]`. Request `scope.read`
  through a Site or process target. Operator groups can still include it.
  An update may keep stored members that no longer meet personal group eligibility.
- An unknown, archived or invisible group id returns `404 not_found.record`
  (never `403`, so ids do not leak).

### Group item

```ts
{
  id: uuid; name: string; description: string | null;
  kind: 'operator' | 'personal';
  owner: { actor_id: uuid; display_name: string };
  capabilities: string[];          // registry order
  shared_with: { actor_id: uuid; display_name: string }[]; // owner and admin only, else []
  grant_count: number | null;      // admin only: active grants whose origin is this group
  can_edit: boolean;               // operator: admin; personal: owner
  updated_at: iso8601;
}
```

`GET /permission-groups` returns `{ items }`, operator groups first, then by name.
`?kind=operator|personal` filters. For `workspace.admin`, `?scope=all` adds every
personal group in the workspace (the console's 개인 tab); otherwise only visible ones.

### Writes

- `POST /permission-groups` `{ name, description?, kind, capabilities }`.
  `kind: 'operator'` requires `workspace.admin` (`403 permission.denied`).
  `201` group item.
- `PATCH /permission-groups/:id` `{ expected_updated_at, name?, description?, capabilities? }`;
  editor per `can_edit`, else `403 permission.denied`. A different `updated_at`
  returns `409 conflict.stale_write`. `200` group item.
- `POST /permission-groups/:id/archive` `{ expected_updated_at }`; same gate; `200 { id, archived_at }`.
- `PUT /permission-groups/:id/shares` `{ actor_ids: uuid[] }` (≤ 50, workspace
  human actors, not the owner); personal groups only (`422 validation.failed`
  on an operator group); owner only. `200` group item.
- Every write writes one audit event (`permission_group_created`, `_updated`
  with before/after capability sets, `_archived`, `_shared`) and accepts an
  `Idempotency-Key` like the batch endpoints.

### Requests and grants from a group

- `POST /permission-requests/batch` and `POST /permissions/grants/batch` accept
  `permission_group_id?: uuid`. The group must be visible to the caller; batch
  grants accept only `operator` groups (`422 validation.failed` with
  `path: ['permission_group_id']`). Every item's capability must belong to the
  group (`422`, row-scoped with `detail.item_index`); a subset is allowed, since
  held or unrequestable capabilities are left out by the client.
- Each written row stores `permission_group_id`; batch requests also store
  `batch_id` on every request row (single requests leave both null).
- Request list and detail items (`GET /permissions/requests`,
  `/permission-requests/mine`, both selected details) add
  `batch_id: uuid | null` and `permission_group: { id, name } | null` (name kept
  even after archive). Grant list and detail items add
  `permission_group: { id, name } | null`; a grant write response carries it only
  when the grant came from a group, so single grants keep their legacy shape.

### `POST /permissions/requests/batch/:batch_id/decide`

One decision over every decidable row of a batch request (`pending` or
`needs_more_info`), in one transaction with the single-decision gate,
idempotency, rate tier and per-row audit:

```ts
{
  action: 'approve' | 'reject' | 'need-more-info';
  expected_revisions: Record<uuid, positive_integer>; // every decidable row
  approve_ids?: uuid[];   // approve only: ≥1 decidable row
  reason?: string;        // ≤ 2000
  granted_managed_system_id?: uuid | null; // approve: same narrowing rule, all rows
  expiration?: iso8601 | null;             // approve: same rule, all rows
  self_approval?: { policy_citation: string; peer_reviewer_absence: string };
}
```

- `approve`: rows in `approve_ids` are approved like the single approve (grant
  row per capability with the request's `permission_group_id`); every other
  decidable row is **rejected** with `reason`. `reason` is required when any row
  is rejected or any approved row is sensitive (`422 validation.failed`,
  `path: ['reason']`); it is written as each sensitive grant's reason and each
  rejected row's reason.
- `reject`: every decidable row is rejected; `reason` required.
- `need-more-info`: every decidable row moves to `needs_more_info` with `reason`
  as the note; `reason` required.
- A missing or stale revision for any decidable row returns
  `409 conflict.stale_write`; a row-scoped refusal (deny overlap, already
  granted) rolls the batch back with `detail.request_id`.
- `200 { batch_id, items: [{ id, status, grant_id? }] }`. One
  `permission_request.decided` notification per batch (`outcome`: `approved`
  when ≥1 row is approved, else `rejected`).

### `POST /permission-requests/batch/:batch_id/submit-more-info`

The requester answers once for the whole batch:
`{ note, expected_revisions }`; every row in `needs_more_info` returns to
`pending` with the same note, following the single route's rules.
`200 { batch_id, items: [{ id, status, revision }] }`.

## Department rules

```text
GET    /permissions/department-rules
POST   /permissions/department-rules
DELETE /permissions/department-rules/:id
```

All three endpoints require a workspace session with `workspace.admin`. List
returns `200 { items }`, ordered by department, group name and rule ID. Create
returns `201` with the rule. Delete returns `204`.

```ts
// POST body
{
  department: string;
  permission_group_id: uuid;
  scope_kind?: 'managed_system' | 'site' | 'site_room'; // default managed_system
  managed_system_id?: uuid | null;
  scope_site?: string | null;
  scope_room?: string | null;
}
```

Rule items include `id`, `group_name`, `created_by_actor_id`, ISO 8601
`created_at`, and the POST fields with a resolved scope kind and nulls for
absent scope values. `includes_managed_system` indicates whether the rule
carries a Managed System scope. When true, a null `managed_system_id` selects
workspace-wide scope for capabilities that support it.

Matching, automatic grants and revocation at login, eligibility for
authorization, and audit events follow the
[department rule policy](../05-permission-policy.md#department-rule-policy).

- `403 permission.denied` for a caller without `workspace.admin`.
- `404 not_found.record` for a missing or archived group, a missing or
  deleted rule, or an ID belonging to another workspace.
- `422 validation.failed` for an empty department, a duplicate live rule,
  a personal group, a group with a sensitive capability or `workspace.admin`,
  or a scope the group cannot use. Editing a linked group to add either
  restricted capability or archiving a group with live rules also returns
  this code.

For POST `422 validation.failed`, the following codes are stable in
`detail.fields[]`. Clients can use the field path and code to choose copy.

| Path | Code | Condition |
|---|---|---|
| `["department"]` | `duplicate` | A live rule has the same department, group and scope. |
| `["permission_group_id"]` | `forbidden_workspace_admin` | The group contains `workspace.admin`. |
| `["permission_group_id"]` | `sensitive_capability` | The group contains a sensitive capability. |
| `["permission_group_id"]` | `unknown_capability` | The group contains a capability absent from the workspace registry. |
