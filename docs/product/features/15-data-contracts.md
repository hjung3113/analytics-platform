# Data Contracts

## Purpose

This document centralizes implementation-facing data contracts.

System documents may explain why fields exist, but this document is the first place an AI coding agent should check for canonical fields, enums, and ownership.

## General Rules

```text
- All domain records include workspace_id unless explicitly global.
- All user-created records include created_by when applicable.
- All records that can be changed include created_at and updated_at.
- Archive is preferred over hard delete for objects referenced by other systems.
- Cross-system optional relationships use entity_links unless a direct foreign key is explicitly listed.
- VOC, Finding, Task Request, Task, and Survey require exactly one primary_managed_system_id in MVP.
```

## Managed System

Owner: Core Platform

```text
core.managed_systems
- id: uuid, required
- workspace_id: uuid, required
- slug: text, required; immutable after create; unique per workspace among non-archived rows
- name: text, required
- external_key: text, nullable
- default_owner_actor_id: uuid, nullable
- default_owner_team_id: uuid, nullable; at most one of default_owner_actor_id and default_owner_team_id is set
- default_reviewer_actor_id: uuid, nullable (storage implemented by #1089, FO ADR-0067; creation routing shipped in #1090/#1091)
- default_reviewer_team_id: uuid, nullable (storage #1089; creation/edit routing #1091, FO ADR-0067); XOR-or-both-null with reviewer Actor
- default_survey_operator_actor_id: uuid, nullable
- archived_at: timestamp, nullable
- archived_by_actor_id: uuid, nullable
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- Managed System is the MVP scope and defaulting context inside a workspace.
- Managed System must not create separate VOC, Survey, Task, Finding, Dashboard, or Entity Link system instances.
- Defaults prefill responsibility but can be overridden by authorized users.
- Default owner or team may prefill actual owner fields but does not mean the record is triaged.
- Project language in older contracts is superseded by Managed System for MVP scope.
- Active versus archived is archived_at; there is no status column (FO ADR-0017). Archiving a Managed System archives its non-archived Analytics Areas in the same transaction.
- external_key is optional reference metadata and does not imply forced sync.
```

## Survey

Owner: Survey

```text
survey.surveys
- id, workspace_id, display_id: uuid/uuid/text, required; display_id unique per workspace
- type: enum(discovery, validation, outcome), required
- status: enum(draft, open, closed), required
- title: text, required; description: text, nullable
- primary_managed_system_id: uuid, required; analytics_area_id: uuid, nullable
- operator_actor_id, created_by: uuid, required
- responses_identity_protected: boolean, required
- opened_at, closed_at: timestamp, nullable; created_at, updated_at: timestamp, required

survey.survey_questions
- survey_id, workspace_id, kind, prompt, sort_order, branch_depth: required
- choice options, rating bounds/labels, and one-level branch-parent metadata are nullable by kind

survey.survey_responses / survey.survey_response_answers
- responses snapshot respondent_actor_id and identity_protected; answers reference both a
  response and question through survey-qualified foreign keys.

survey.survey_response_excerpt_approvals
- id, workspace_id, survey_id, response_id, question_id, redacted_excerpt, approved_by,
  approved_at: required; revoked_at: nullable.
- Stores an explicit, redacted evidence excerpt only. It never stores respondent identity
  or raw response text; revocation preserves the approval row.
- Raw response text is available only through the single-question, workspace-scoped Survey
  evidence reader used during Finding creation. Result reads expose active redacted approvals only.
```

Survey response evidence reader contracts:

```text
survey.lock_response_evidence_subject(workspace_id, response_id)
- Takes a transaction-scoped advisory lock derived deterministically from the response UUID.
- Returns either no row or exactly the safe eight-column subject projection: response_id,
  survey_id, survey_display_id, survey_type, survey_status, primary_managed_system_id,
  analytics_area_id, identity_protected.
- The response must belong to the supplied workspace. The lock serializes evidence work for
  that response without granting raw-table UPDATE privilege to the definer owner.

survey.read_response_text_candidate(workspace_id, response_id, question_id)
- Returns either no row or exactly question_id, question_label, raw_text for the requested
  text answer in the supplied workspace. It never returns another answer from the response.

survey.read_approved_result_excerpts(workspace_id, survey_id)
- Returns only approved_excerpt_id, question_id, redacted_excerpt for active (not revoked)
  approvals belonging to the supplied workspace and survey. Raw response text is never exposed.
```

Rules:

```text
- A draft Survey has neither lifecycle timestamp; open has opened_at only; closed has both.
- Question branches are limited to depth 0 or 1; a branch parent must be depth 0.
- Response identity protection is stored on the response and inherited by its answers.
```

## Analytics Area

Owner: Core Platform

```text
core.analytics_areas
- id: uuid, required
- workspace_id: uuid, required
- managed_system_id: uuid, required
- slug: text, required; unique per Managed System among non-archived rows
- name: text, required
- owner_team_id: uuid, nullable
- archived_at: timestamp, nullable
- archived_by_actor_id: uuid, nullable
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- Analytics Area is flat under its Managed System; there is no parent column. Visual grouping is by naming convention (FO ADR-0017).
- Analytics Area belongs to exactly one Managed System.
- archived Analytics Areas remain visible on historical records.
- feature analytics_areas is the MVP source of truth.
- owner_team_id is a routing/defaulting hint only and does not grant authorization.
- Analytics Area is not an MVP permission boundary.
- VOC Analytics Area must belong to the VOC Primary Managed System.
```

## VOC

Owner: VOC

```text
vocs
- id: uuid, required
- workspace_id: uuid, required
- display_id: text, required; unique per workspace (VOC- prefix, FO ADR-0029)
- primary_managed_system_id: uuid, required
- reporter_id: uuid, required
- title: text, required
- description_rich_content: rich_content, required
- source_context: enum(direct_use, proxy_report, operational_discovery, stakeholder_request), required default direct_use
- trace_id: nullable text (#606), optional client correlation id (`client-…`, ≤80); wire name `trace_id`; not in the public projection
- triage_state: enum(untriaged, triaged, needs_more_information, dismissed_not_actionable), required
- reporter_facing_status: enum from Reporter-Facing VOC Status, required
- severity: enum(low, medium, high, critical), nullable until triage
- analytics_area_id: uuid, nullable
- owner_user_id: uuid, nullable
- owner_team_id: uuid, nullable
- triage_state_review_postponed_at: timestamp, nullable
- archived_at: timestamp, nullable
- archived_by_actor_id: uuid, nullable
- created_by: uuid, required
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- reporter_id is the Actor who submitted the VOC.
- Reporter is not a Role Level or external contact.
- No affected_user field exists in MVP.
- Proxy Report context is captured in description_rich_content, not a separate affected_user field.
- Reporter can edit title, description, and attachments only before triage begins.
- After triage begins, Reporter adds information through Reporter Reply.
- Severity is assigned during triage by Admin or same-scope Developer.
- Analytics Area is optional and must belong to primary_managed_system_id.
- Absence of Analytics Area is valid in MVP.
```

## Finding

Owner: Finding / Insight

```text
findings
- id: uuid, required
- workspace_id: uuid, required
- display_id: text, required; unique per workspace (FIN- prefix, FO ADR-0029)
- primary_managed_system_id: uuid, required
- title: text, required
- summary: text, required
- source_type: enum(voc, voc_cluster, survey, survey_response, manual), required
- source_id: uuid, NULL for manual and survey_response after FO ADR-0064 cutover; required for ordinary source provenance
- evidence_count: integer, required
- severity: enum(low, medium, high, critical), required
- confidence: enum(low, medium, high), nullable
- status: enum(draft, active, not_actionable, converted, archived), required
- analytics_area_id: uuid, nullable
- owner_actor_id: uuid, nullable (storage implemented by #1089, FO ADR-0067; creation/edit routing #1090)
- owner_team_id: uuid, nullable (storage #1089; creation/edit routing #1090, FO ADR-0067); XOR-or-both-null with owner Actor
- linked_task_id: uuid, nullable
- linked_milestone_id: uuid, nullable, FK to task.milestones.id ON DELETE RESTRICT (no application writer yet)
- created_by: uuid, required
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- Finding should have at least one Evidence Highlight before Task Request approval.
- linked_task_id and linked_milestone_id are convenience references; canonical cross-system history still uses entity_links.
- primary_managed_system_id is the MVP scope context and must not create a separate app partition.
- analytics_area_id must belong to primary_managed_system_id when present.
- Absence of analytics_area_id is valid in MVP.
- User-directed status changes use `PATCH /findings/:id` and allow only draft -> active, draft -> not_actionable, active -> not_actionable, and not_actionable -> active.
```

## Evidence Highlight

Owner: Finding / Insight

```text
evidence_highlights
- id: uuid, required
- workspace_id: uuid, required
- finding_id: uuid, required   # parent Finding (added by FO ADR-0024 §F; POST /findings/:id/evidence-highlights)
- primary_managed_system_id: uuid, required
- source_type: enum(voc, survey_response, note), required
- source_id: uuid, NULL for note and survey_response after FO ADR-0064 cutover; required for voc
- source_title: text, nullable
- source_meta: text, nullable
- quote_or_summary: text, NULL for survey_response after FO ADR-0064 cutover; required for voc/note
- approved_excerpt_id: uuid, NULL in public parents after FO ADR-0064 cutover; exact Survey binding is private
- analytics_area_id: uuid, nullable
- sentiment: enum(negative, neutral, positive), nullable
- importance: enum(low, medium, high), nullable
- created_by: uuid, required
- created_at: timestamp, required
```

Rules:

```text
- Evidence Highlight preserves VOC source reference publicly and Survey response reference
  in a Survey-owned protected extension (FO ADR-0064); never substitute Survey ID for response ID.
- Evidence visibility cannot exceed source visibility.
- source_title and source_meta are read-time DTO derivations for source_type=voc only.
  source_title is the source VOC title; source_meta is the source VOC display_id.
  Both are always present on the DTO and become null when the source is withheld,
  unreadable, unresolved, or not a VOC.
```

## VOC Cluster

Owner: VOC

```text
voc_clusters
- id: uuid, required
- workspace_id: uuid, required
- display_id: text, required
- title: text, required
- summary: text, nullable
- severity: enum(low, medium, high, critical), nullable
- confidence: enum(low, medium, high), nullable
- rationale: text, nullable
- owner_user_id: uuid, nullable
- status: enum(draft, confirmed), required
- primary_managed_system_id: uuid, required
- created_by: uuid, required
- confirmed_by: uuid, nullable
- confirmed_at: timestamp, nullable
- created_at: timestamp, required
- updated_at: timestamp, required
- member_count: integer, non-negative, required
```

Read DTO extensions:

```text
- members: optional array of { voc_id, added_by, added_at, display_id?, title?, severity?, reporter_facing_status? }
- linked_findings: optional array of { id, display_id, status }
```

Candidate-peer picker DTO (separate read endpoint):

```text
ListSameManagedSystemCandidatePeersQuery
- q: text, optional; trimmed, max 100 after trimming, blank = no filter; case-insensitive display_id prefix OR title contains, %/_ literal
- limit: integer(1..50), default 20
- cursor: opaque keyset cursor shared with Finding/Task lists, optional; malformed = 422 at cursor (invalid_cursor)

ListSameManagedSystemCandidatePeersResponse
- candidate_basis: literal(same_managed_system_active_voc), required
- candidates: array of SameManagedSystemCandidatePeerDto, required
- page: { has_more: boolean, required; cursor: opaque string, present only when has_more }, required

SameManagedSystemCandidatePeerDto
- voc_id: uuid, required
- display_id: text, required
- title: text, required
- severity: enum(low, medium, high, critical), nullable, required
- reporter_facing_status: text, required
```

Rules:

```text
- Workspace fields are nullable and existing clusters receive no fabricated backfill.
- owner_user_id references an assignable internal user in the cluster workspace.
- confirmed_by and confirmed_at are server-owned. A draft-to-confirmed transition
  writes both atomically; later confirmation requests preserve the original provenance.
- linked_findings lists every active `created_finding` or `evidence_of` Finding link of the
  cluster that the reader can read (`docs/architecture/platform-api/api/voc-clusters.md`, Linked Findings
  visibility). Cross-system history is canonical through entity_links, not the Finding's
  source_type/source_id convenience columns (`docs/agents/feature-implementation.md`, Product Invariants; reconciled
  2026-10-13 in #1070).
- linked_findings is derived at read time. It exposes only id, display_id, and
  status; title and summary are intentionally omitted to avoid content leakage.
- Cluster detail and list reads include linked_findings as an array. Create and
  update responses may omit it.
- `member_count` is the authorized membership total, not total membership. It
  uses the same per-member predicate as `members`: Admin, `voc.read` on the
  member Managed System, or reporter ownership. This contract change prevents
  the count from disclosing hidden VOC existence. It is always present and
  does not require a stored column.
- Member enrichment fields are additive and optional. They are returned only
  for authorized members; unreadable and corrupt cross-System memberships are
  absent rather than masked or represented by placeholders.
- `candidate_basis` deliberately names the temporary same-Managed-System active-
  VOC heuristic. Candidate peers are membership-picker options, not semantic
  matches or cluster recommendations; real embedding similarity is the
  separate recommendation resource (FO ADR-0034). The DTO must not add a
  similarity score, confidence, or rationale.
- Candidate peers exclude existing members/source VOCs, archived VOCs, and
  cross-Managed-System VOCs. Candidate item visibility is Admin, `voc.read` on
  the candidate Managed System, or reporter ownership. Triage-only/effective
  summary scope grants no candidate visibility; unreadable candidates are absent.
```

## Task Request

Owner: Task

```text
task_requests
- id: uuid, required
- workspace_id: uuid, required
- display_id: text, required; unique per workspace
- source_type: enum(finding, voc, voc_cluster), required
- source_id: uuid, required
- primary_managed_system_id: uuid, required
- evidence_summary: text, required
- requested_outcome: text, required
- requester_actor_id: uuid, required
- status: enum(pending_review, approved, rejected, needs_more_evidence, converted), required
- assigned_reviewer_actor_id: uuid, nullable (storage #1089; creation/edit routing #1091, FO ADR-0067)
- assigned_reviewer_team_id: uuid, nullable (storage #1089; creation/edit routing #1091, FO ADR-0067); XOR-or-both-null
- reviewer_actor_id: uuid, nullable; actual deciding Actor, never a routing default
- decision_reason: text, nullable
- decided_at: timestamp, nullable
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- Approval, rejection, and conversion are audited.
- Converted Task must preserve source context through entity_links.
- Request creation from source objects preserves source context through
  `(finding, task_request, requested_task)`, `(voc, task_request,
  requested_task)`, or `(voc_cluster, task_request, requested_task)`.
- Task Request creation audits the source-specific event:
  `task_request_created_from_finding`, `task_request_created_from_voc`, or
  `task_request_created_from_voc_cluster`.
- Reviewer may be Admin or Developer within the same Managed System scope.
- Self-approval by the same scoped Developer requires explicit `task_request.self_approve` capability.
- Self-approval stores self_approved, reason, source_entity, and managed_system_id audit metadata.
- FO ADR-0067 default resolution into the assigned-reviewer pair is implemented. `reviewer_actor_id` remains actual decision attribution.
```

## Task

Owner: Task

```text
tasks
- id: uuid, required
- workspace_id: uuid, required
- display_id: text, required; unique per workspace (TASK- prefix, FO ADR-0029)
- primary_managed_system_id: uuid, required
- title: text, required
- status: enum(backlog, todo, doing, review, done, released, reopened), required
- priority: enum(low, medium, high, urgent), required
- assignee_actor_id: uuid, nullable
- assignee_team_id: uuid, nullable (storage #1089; conversion/edit routing #1091, FO ADR-0067); XOR-or-both-null with assignee Actor
- due_date: date, nullable
- milestone_id: uuid, nullable, FK to milestones.id ON DELETE RESTRICT
- analytics_area_id: uuid, nullable
- source_task_request_id: uuid, nullable
- created_by: uuid, required
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- Converted Task starts in backlog.
- Conversion and Link Existing Task require an approved Task Request.
- Conversion audits task_created_from_request.
- Link Existing Task audits task_linked_to_request.
- Standalone Tasks are valid with source_task_request_id = null.
```

TaskDetailDto extends TaskDto with:

```text
source: null | {
  task_request?: {
    id: uuid
    status: pending_review | approved | rejected | needs_more_evidence | converted
  }
  finding?: {
    id: uuid
    title: string
    summary: string
    evidence_count: number
  }
}
```

Rules:

```text
- source is null for standalone Tasks.
- source.task_request is derived from source_task_request_id.
- source.finding is derived from the active (finding, task_request, requested_task) link (for a Finding-sourced request, its own source Finding first, #773).
```

## Milestone

Owner: Task

```text
milestones
- id: uuid, required
- workspace_id: uuid, required
- display_id: text, required, unique per workspace (MLS- prefix)
- primary_managed_system_id: uuid, required, immutable after create
- title: text, required
- why: text, required
- status: text, required, default 'planning'; CHECK restricts values to
  planning | in_progress | blocked | released (FO ADR-0050)
- owner_actor_id: uuid, required
- analytics_area_id: uuid, nullable
- start_date: date, required
- target_date: date, required
- created_by: uuid, required
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- task.tasks.milestone_id references milestones.id ON DELETE RESTRICT; fops_app has no DELETE grant.
- finding.findings.linked_milestone_id references milestones.id ON DELETE RESTRICT; application code has no writer yet.
- primary_managed_system_id is set at create and is not a PATCH field.
```

## Permission Request

Owner: Permission / Access

```text
permission_requests
- id: uuid, required
- workspace_id: uuid, required
- requester_actor_id: uuid, required
- requested_capability: text, required
- requested_managed_system_id: uuid, nullable
- requested_object_type: text, nullable
- requested_object_id: uuid, nullable
- reason: text, required
- requested_expiration: timestamp, nullable
- source_object_type: text, nullable
- source_object_id: uuid, nullable
- source_action_id: text, nullable
- return_route_intent: text, nullable
- status: text + CHECK(pending, needs_more_info, approved, rejected, expired, revoked, cancelled), required; cancelled is added by migration 0058 (FO ADR-0066)
- revision: positive integer, required, default 1; migration 0058 (FO ADR-0066)
- created_at: timestamp, required
- updated_at: timestamp, required
```

Rules:

```text
- Sensitive permissions require reason.
- requested_managed_system_id carries supported Managed System scope; nullable workspace scope is capability-policy controlled. Single-object authorization is post-MVP (FO ADR-0066). Preserve historical requested_object_type/id, reject non-null object scope in new create/edit/supplement and legacy approval, and never silently widen it. source_object_* remain provenance.
- Requester pending edit and needs_more_info supplement retain identity; withdrawal to cancelled frees the open slot and preserves history. Every successful request mutation advances revision and updated_at (#1080).
- Approval retains requested scope/expiration and records actual granted scope/expiration separately in response and audit; no requested-field overwrite.
- analytics_area_id is not an MVP permission boundary.
- Expiry and revocation must be enforceable.
- Decisions are audited. The deciding Admin, decision time, reason, and an Admin's more-info note are recorded on the audit event, not on this table; approval inserts a permission_grants row and deny inserts a permission_denies row.
```

## Entity Link

Owner: Entity Linking

```text
core.entity_links
- id: uuid, required
- workspace_id: uuid, required
- source_type: text, required
- source_id: uuid, required
- target_type: text, required
- target_id: uuid, required
- relation_type: enum from docs/architecture/platform-api/06-entity-linking-contract.md (runtime registry in packages/feature/shared/src/core/entity-links.ts), required
- visibility: enum(internal_only, summary_visible, visible_to_reporter, admin_only), required
- status: enum(active, stale, detached, revoked), required, default active
- managed_system_id: uuid, required
- created_by: uuid, required
- created_at: timestamp, required
- updated_at: timestamp, nullable
- detached_by: uuid, nullable
- detach_reason: text, nullable
- detached_at: timestamp, nullable
```

Rules:

```text
- relation_type=generated_voc is forbidden.
- source_type and target_type are each one of voc, survey, survey_response, finding, voc_cluster, task_request, task; only the registered (source_type, target_type, relation_type) pairs are valid.
- At most one active link exists per (workspace_id, source_type, source_id, target_type, target_id, relation_type).
- Detach sets status=detached with detached_by, detach_reason, and detached_at; stale and revoked are reserved and not written.
- source and target must belong to the same workspace for MVP.
- visibility is enforced on every read path.
- Production Task tuples added by FO ADR-0027:
  - (task_request, task, converted_to)
  - (finding, task, requested_task)
  - (voc, task, evidence_of)
- VOC/cluster Task Request source tuples added by FO ADR-0028:
  - (voc, task_request, requested_task)
  - (voc_cluster, task_request, requested_task)
- Survey response provenance tuples (written only by Finding-domain commands):
  - (survey_response, finding, generated_finding)
  - (survey_response, finding, evidence_of)
- Outcome Survey context tuple (written only by Survey create and draft-update commands):
  - (survey, task, measures_outcome_of) — optional, same Managed System, internal-only, and not follow-up evidence.
```

## Reporter-Facing VOC Status

Owner: VOC

```text
enum:
- received
- reviewing
- assigned
- progress
- prep
- resolved
- reopened
- closed
```

Rules:

```text
- Task status `done` does not automatically map to Reporter-Facing VOC Status `resolved`.
- Released can create a review candidate for Admin or same-scope Developer to write a Public Update.
- Reporter-Facing VOC Status must not expose raw Task Status.
```

## Task Status

Owner: Task

```text
enum:
- backlog
- todo
- doing
- review
- done
- released
- reopened
```

Rules:

```text
- Task status is internal.
- Converted Task starts in `backlog`.
- A `backlog` Task may have an assignee, but execution starts at `todo` or `doing`.
- Reporter-visible summaries use explicit summary contracts, not raw Task internals.
```

## Rich Content

Owner: Core Platform / surface owner

Rules:

```text
- VOC description, Reporter Reply, Public Update, and Internal Comment use a shared rich content foundation.
- Editor UX is WYSIWYG-first; Markdown or HTML must not be required from users.
- Inline images are stored as uploaded attachments and referenced from rich content.
- Base64 body images and external inline image URLs are not allowed in MVP.
- Rich Table support is spike-gated in MVP; when enabled, tables are stored as rich content nodes.
- Large spreadsheet-like data should be attachments.
```

## VOC Same-Managed-System Peer Projection

`similar_count` (the retained DTO field name) on every operator VOC list/detail item
(absent in the reporter arm, #696) is the authorized total of active same-workspace, same-primary-Managed-System
peers, excluding the source VOC.
Detail additionally includes `similar.items`, capped at three and ordered by
`created_at DESC, id DESC`, with `id`, `display_id`, `title`,
`reporter_facing_status`, and nullable `severity`. It is not a second count.

Peer visibility is `voc.read` scope or reporter ownership of that peer. A
triage-only summary envelope includes neither field. See FO ADR-0031.

## Permission Grant reissue (FO ADR-0066 / #1085)

`permission.permission_grants` remains the existing Permission-owned table.
Add nullable timestamp `superseded_at`, set only on an expired, unrevoked exact-scope
predecessor during atomic reissue. Insert a fresh grant ID; retain all predecessor
expiry, grantor/time and revoke metadata. No in-place renewal or fake revoke.
`permission_grants_active_uq` retains its complete COALESCE scope tuple and uses
`revoked_at IS NULL AND superseded_at IS NULL`; expiry remains a runtime predicate.
Checks, scope resolution, active lists, revoke validation and seed existence checks
exclude superseded rows. An old/expired grant ID remains non-revocable (409).
See `apps/platform-api/docs/04-database-and-migrations.md` for rollout and rollback limits.

## Coverage settings and recovery projections (FO ADR-0067; implemented)

`core.workspace_settings.coverage_thresholds` (BE/shared #1087; editor and rendered
consumers shipped #1088 in the same PR): JSON object with exactly `voc-task`,
`finding-execution`, `high-followup`, `released-update`, `analytics-area`; each pair has
integer `good_min_percent`/`warn_min_percent`, 75/40 defaults, `0 <= warn < good <= 100`.
Resolved missing row/keys default; PATCH accepts partial maps of complete pairs or single-cutoff updates (merged with the stored pair and validated against `0 <= warn < good <= 100` under the singleton lock).
Coverage DTO status adds `no_data` only for total zero; unreadable keys remain absent.
Summary DTO adds server `computed_at`; it is not an atomic database snapshot time.

Dashboard-owned 56-H storage (`dashboard.recovery_identities`, `recovery_history`,
`recovery_presentations`; Survey response equivalents live under `survey.outcome_recovery_*`):

- Stable identity: opaque `recovery_item_id`, workspace, category, source key; unique
  workspace/category/source, current occurrence and active/resolved/withdrawn projection.
- Occurrence/history: identity + occurrence unique, resolution time/action/evidence metadata
  and safe metadata, separate withdrawal/observation metadata; no raw body/private comment.
  Reopen increments occurrence, preserves earlier resolutions, resets personal hiding.
- Personal presentation: workspace/session Actor/identity/occurrence unique, snooze until
  (one or seven days), current-occurrence mute and restore. It cannot store resolution.

Index active scope/category, history `(workspace_id, resolved_at, id)`, source identity,
and Actor presentation keys. History reads are limited to three calendar months by
resolution time: inclusive first instant of the current UTC month minus two whole months.
Filter current permissions before count/LIMIT, order `(resolved_at DESC, id DESC)`, and bind
cursors to the session Actor and current filters/scopes. Runtime history has no general
UPDATE/DELETE grant; no pruning is implemented. Any later pruning preserves stable identities,
current occurrence and indefinite `core.audit_log`. Initialize active identities without
fabricating prior history. Source predicates remain authoritative and transition recording
commits with source/link repairs; reconciliation marks observation time when exact evidence
is unavailable. Survey-owned response presentation/history uses a gated adapter, not a
second decision store or response identity disclosure to non-personal holders.

Responsibility pairs above and existing VOC owner fields validate workspace, active team,
and destination Actor eligibility. No backfill from `created_by`/`reviewer_actor_id`, no
automatic reassignment, team membership, or permission grant. Safe creation
metadata `default_resolved`, `source_rule`, `managed_system_id`, persisted responsibility,
and skipped-rule categories lives in responses/creation audits, not a second assignment
truth; private candidate IDs stay out of Reporter responses.

## Analytics Area report projection — implemented (FO ADR-0069, #1077–#1079)

This is a computed read projection, not a table or new lifecycle. Wire shape is owned by
`docs/architecture/platform-api/api/dashboard.md`; metric meanings by FR-DASH-002 in `08-dashboard-system.md`.
VOC/Finding/Task/Survey retain their existing nullable `analytics_area_id`, attributed independently
to each source's current classification. Null is valid and has a per-System `미지정` row; referenced
archived UUIDs remain distinct from a new Area reusing the same slug/name. No source Area backfill,
mandatory field, linked-source inheritance rule or Task Request Area column is introduced.
Canonical active `requested_task` links define Finding handoff, not `linked_task_id`.
Survey report totals count Surveys and use Survey-grain `follow_up_needed`; the response-grain
FO ADR-0055 decision state remains Survey-owned and is never copied into report storage.

## Survey protected provenance (FO ADR-0064; migration 0059)

Migration 0059 models these Survey-owned protected extensions; it is applied.
Names and application seams are in
`docs/architecture/platform-api/history/survey-provenance-cutover-739.md`.

| Survey-owned extension | Private fields | Consistency |
| --- | --- | --- |
| `survey.finding_response_bindings` | workspace_id, finding_id, response_id, historical_generated_title, historical_generated_summary | Exactly one binding per Survey-derived Finding, including zero highlights |
| `survey.highlight_response_bindings` | workspace_id, highlight_id, response_id, approved_excerpt_id, approved_excerpt_snapshot | Exactly one binding per Survey highlight; approval belongs to exact response |

Workspace-qualified composite keys/constraints and transactional validation
must enforce parent/Survey/response/approval consistency. `fops_app` has no
SELECT or general DML on either extension; narrow owner-backed functions are
specified in `apps/platform-api/docs/04-database-and-migrations.md`. Original UUIDs
and historical generated text remain recoverable to the controlled operator.

Public Survey Finding title/summary is deterministic allowlisted source metadata
only; never copied excerpt text, Survey title or respondent data. Public Survey
highlight binding/text columns are NULL; DTO quote is supplied only after fresh
source/target and exact-active-approval checks. Denied/revoked text is omitted,
with safe local metadata/unavailable state. VOC/Cluster IDs and note/VOC text
retain ordinary behavior. Task source summaries/defaults must not automatically
copy Survey excerpt text; independently authored prose is outside this backfill.

Canonical Entity Link fields and active uniqueness remain unchanged; after #740,
ordinary app access uses the filtered view excluding both Survey
endpoints in every status. Audit identifiers remain canonical but raw app audit
SELECT is revoked. #816 approval selection IDs are safe selection references,
not response IDs; candidate suppression counts response subjects/answers, never
approval rows. Its DTO/API shapes are owned by the API contracts.

## VOC Cluster Suggestion (FO ADR-0068; storage #1096, BE/shared shipped #1097)

Owner: VOC. Separate from both domain Clusters and shadow measurements.

```text
voc.voc_cluster_suggestions
- id: uuid; workspace_id, primary_managed_system_id: uuid, required
- voc_a_id, voc_b_id: uuid, required; sorted, distinct same-workspace/MS pair
- unique: (workspace_id, primary_managed_system_id, voc_a_id, voc_b_id), across all versions
- state: pending | discarded | confirmed; revision: positive integer
- provider, model, dimensions, embedding_version: required current scoring metadata
- source_hash_a, source_hash_b: derived-text fingerprints, required
- embedding_watermark_a/b: source-row watermarks, required
- score, cut, run_correlation_id: required; created_at, refreshed_at: timestamptz
- discarded_by_actor_id, discarded_at: nullable, required together only when discarded
- confirmed_by_actor_id, confirmed_at, voc_cluster_id: nullable, required together only when confirmed
```

Pair identity/initial timestamp are immutable; rescore updates pending metadata
and increments revision. Confirmed state/reference are terminal; discarded state
can only restore within five minutes by its actor with fresh validation, clearing
its own discard fields and incrementing revision. Confirm retains reviewed
scoring/hash metadata. Discard history remains append-only in human audit.
All referenced VOCs/Cluster/actors belong to the workspace; MS matches both VOCs
and the resulting Cluster. Keep terminal rows forever, no hard delete. Pending
eligibility is derived from current text/vectors/provider/MS/archive/membership/
saved-dismissal state before reads or occupancy counts. Ineligible pending rows
release cap/disjoint occupancy without becoming human rejection. Proposal UUID
is not a CLU display ID; no status/origin fields are added to domain Clusters.

Suggestion read DTO is the complete-pair shape in
`docs/architecture/platform-api/api/voc.md`: current authorized titles/prose, reviewed
hashes/version/revision, no partial pair, hidden total, score or execution fields.
Human-confirmed Cluster uses existing DTO/status/provenance fields. Suggestion
confirm writes no saved directional recommendation decision.

VOC-owned operational storage (hourly bounded generator registered by #1097):

```text
voc.voc_cluster_suggestion_counters
- workspace_id: PK/FK; eligible_pending_count: non-negative integer, default 0; updated_at
voc.voc_cluster_suggestion_admissions
- workspace_id, primary_managed_system_id, window_start: composite PK
- window_start: timestamptz at a UTC hour boundary; new_admissions: non-negative integer, default 0
voc.voc_cluster_suggestion_cursors
- workspace_id, primary_managed_system_id: composite PK; embedding_version: positive integer
- embedding_watermark: required timestamptz source-row watermark; last_voc_id: required UUID tie-break
- reconciliation_after_voc_id, reconciled_at: nullable progress; updated_at
```

Cursor UUIDs are scan positions, not retained entity references. Counters/cursors
are shared across pods. Only generator commands spend admissions and advance
cursors; generation and the human confirm/discard/restore commands recompute the
workspace occupancy counter, atomically with their committed writes. Policy
toggles never materialize or update them.
Only ended hour admission buckets may be reclaimed by the app; durable suggestions,
workspace occupancy and cursors have no app DELETE/TRUNCATE. Migration guards enforce
write-time workspace/MS reference integrity, immutable pair/initial timestamp and
confirmed history; NO ACTION FKs retain referenced VOC/Actor/Cluster rows.
Current eligibility, disjointness/caps, revision increments and five-minute restore
validation belong to the shipped application commands (ADR item 2), not these DB checks.
Existing source changes may make pending pairs ineligible; reads must recheck them.

## Draft Similar-VOC Preview operational data (FO ADR-0068; shipped by #1099)

```text
voc.voc_similarity_preview_requests
- id: UUID attempt identity (operational logs only)
- workspace_id, actor_id, idempotency_key(UUIDv4): unique required identity
- request_hash, primary_managed_system_id, provider/model/dimensions/version: required
- outcome: reserved | succeeded | failed | timed_out | outcome_unknown
- reserved_at, completed_at(nullable), expires_at: timestamptz; tombstone TTL 24h
- vector(nullable), vector_expires_at(nullable): successful retry vector, at most ten minutes
voc.voc_similarity_preview_budgets
- workspace_id, scope(actor|workspace), actor_id(actor scope only), scope_key(non-null), period(minute|day), window_start
- used_attempts: non-negative integer
- unique: workspace/scope/actor-or-workspace/period/UTC window
```

Reservation claims one request and increments all four actor/workspace buckets
atomically; rolled-back denials increment none. One dispatched/uncertain attempt
consumes allowance; completion updates only operational outcome/vector. No raw
draft text, attachment data, saved candidate prose, result IDs/titles or cached
response body. Ended buckets can be purged; reads enforce vector/tombstone TTL
independently of cleanup. Identity is actor-scoped, never a shared draft cache.
In-flight/version-incompatible/expired replay cannot redispatch and exposes an
explicit unavailable reason. Candidate DTO is only `{id,display_id,title,created_at}`
with the availability union in `docs/architecture/platform-api/api/voc.md`. There is no
persisted source VOC, recommendation decision, Entity Link or domain audit row.

## Automatic-default diagnostic inputs (#1089)

Core owns `core.responsibility_default_failures`: UUID id, workspace/system FKs,
workflow, responsibility, skipped rule, safe category, created_at. Closed values and
Admin-only response contract live in `docs/architecture/platform-api/api/core.md` and
`packages/feature/shared/src/core/managed-system-diagnostics.ts`. No candidate or source identity,
private content, or membership is stored. Runtime SELECT/INSERT is append-only;
configuration edits supersede earlier observations through the registry audit diff,
without deleting historical input or changing assignments. Creation producers remain
#1090/#1091; these diagnostic observations are not Dashboard recovery items.
