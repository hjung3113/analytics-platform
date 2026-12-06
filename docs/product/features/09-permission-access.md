# Permission / Access System

## Purpose

Permission / Access controls who can see internal work, survey responses, exports, and admin functions.

Default access should be low after AD login.

This file owns permission UX and what each role can do, including the default user and the capability matrix.
Check order and audit event verbs live in docs/architecture/platform-api/05-permission-policy.md. Do not copy them here.

## Boundary

Owns:

```text
- Permission Request
- Role / Permission decisions
- Explicit Deny precedence
- Scoped and expiring access
```

Does not own:

```text
- Source object data
- Entity Link relation registry
- Dashboard queue definitions
```

Depends on:

```text
- 01-domain-model.md
- 02-requirements-matrix.md
- 11-entity-linking.md
```

## AD Principle

```text
AD 로그인
→ 기본 Actor Type: Internal Member
→ 기본 Role Level: User
→ 민감 기능과 Backstage 접근은 기본 차단
```

Role Level order is Admin > Developer > User. Reporter is not a role; it is the Actor who submitted a specific VOC. Adding a fourth Role Level is not a matrix-cell edit; the wiring is `docs/adr/history/feedbackops/0048-role-level-extension.md`. Role Levels are not extended for "another role": a named capability set, a **Permission Group**, covers that instead ([ADR-0163](../../adr/0163-permission-groups-replace-role-levels-as-templates.md)).

## Admin permission lists

The grant, deny, request review, and department-rule lists display admin data only while the current session's `workspace.admin` check is approved. The same condition applies to the review counts on Home and Managed Systems. A permission denial from an admin endpoint prompts a fresh check. While the check is pending, has failed, or returns a denial, the screens hide those admin rows and counts. The API owns authorization for each request. [Permission check](../../architecture/platform-api/api/permissions.md#get-mepermissionscheck).

## Department Rules

Workspace admins list, add, and delete rules in 운영 콘솔 → 권한 → 부서 규칙. A rule links a department to an operator Permission Group and its Managed System or Site · room scope; a matching department at login then grants the group's capabilities automatically, without approval. When access is granted, revoked or excluded: [department rule policy](../../architecture/platform-api/05-permission-policy.md#department-rule-policy). Requests and responses: [Department rules API](../../architecture/platform-api/api/permissions.md#department-rules).

## Default User Can

```text
- VOC 작성 without a permission request
- 본인 VOC 상태 확인
- 열려 있는 Survey 응답
- 공개 또는 허용된 Dashboard 일부 조회 optional
```

## Default User Cannot

```text
- Task 내부 댓글 조회
- Task Backstage 접근
- Survey 개인 응답 조회
- Export
- Role / Permission 변경
```

## Role Level, Scope, Capability

Role Level and grants control authorization. Capabilities are the authoritative permission decision.

User submits and sees their own allowed work. Developer works inside granted Managed System scopes. Admin runs workspace administration. The matrix below is the action grid.

The backend returns effective navigation and capability states for the current workspace and Managed System context. The frontend must not derive authorization from display labels.

## Capability Matrix

| Capability | User | Developer | Admin |
| --- | --- | --- | --- |
| Create own VOC (ADR-0113: a system set to `restricted` admits only Admin and `voc.create` holders; default `open`, an explicit deny still blocks) | yes in an open system, otherwise permission required (system scope) | yes in an open system, otherwise permission required (system scope) | yes, unless an explicit deny applies |
| Read own VOC public status | yes | yes | yes |
| Add Reporter Reply on own VOC | yes | yes | yes |
| Write Public Update | no | same Managed System scope | yes |
| Read all workspace VOC | no | scoped | yes |
| Read VOC public part in a granted system (`voc.read_public`, ADR-0110) | permission required (system scope) | permission required (system scope) | yes |
| Read public part of 「플랫폼」 system VOC (ADR-0110) | yes | yes | yes |
| Create Finding | no | scoped | yes |
| Create Task Request | no | scoped | yes |
| Approve Task Request | no | same Managed System scope | yes |
| Self-approve own Task Request | no | explicit scoped capability | yes |
| Create Task directly (not built, FO ADR-0027; data shape valid) | no | scoped | yes |
| Read Task internal comments | no | `finding.manage` on that Task's Managed System | yes |
| Create Survey | no | scoped | yes |
| Answer open Survey | yes | yes | yes |
| Read personal Survey responses | no | permission required | no — explicit capability required |
| Export Survey data (`survey.export`) | no | permission required | permission required |
| Manage log knowledge catalog (`knowledge.catalog.manage`) | no | permission required (workspace-wide) | yes |
| Import log knowledge catalog (`knowledge.catalog.import`) | no | permission required (workspace-wide) | yes |
| Write log knowledge items (`knowledge.item.publish`) | no | permission required (workspace-wide) | yes |
| Publish log knowledge model specs (`knowledge.spec.publish`) | no | permission required (workspace-wide) | yes |
| Write improvement items (`improvement.manage`) | no | permission required (workspace-wide) | yes |
| Manage log development projects (`lifecycle.project.manage`) | no | permission required (workspace-wide) | yes |
| Manage log validation rounds (`lifecycle.round.manage`) | no | permission required (workspace-wide) | yes |
| Write log knowledge drafts (`knowledge.draft.create`) | permission required (workspace-wide) | permission required (workspace-wide) | yes |
| Read original log text in the log explorer (`explorer.source.read`; also per Source owner) | permission required (workspace-wide) | permission required (workspace-wide) | permission required (explicit grant, no role bypass) and Source-owner access |
| Export original log text from the log explorer (`explorer.export`; also per Source owner; separate from reading) | permission required (workspace-wide) | permission required (workspace-wide) | permission required (explicit grant, no role bypass) and Source-owner access |
| Report the validation rule catalog (`validation.catalog.report`) | no (token only) | no (token only) | no (token only) |
| Write log explorer investigations (`explorer.investigate`) | no | permission required (workspace-wide) | permission required (explicit grant, no role bypass) |
| Hand log explorer evidence locations to a Round or knowledge draft (`explorer.handoff`; the receiving right is needed too) | no | permission required (workspace-wide) | permission required (explicit grant, no role bypass) |
| Manage log test datasets (`dataset.manage`) | no | permission required (workspace-wide) | yes |
| Approve a log test dataset baseline (`dataset.baseline.approve`; sensitive, session only) | no | permission required (workspace-wide) | permission required (explicit grant, no role bypass) |
| Run a log test regression suite (`dataset.suite.run`; session only, max 3 concurrent runs per user) | no | permission required (workspace-wide) | yes |
| Manage who can see a restricted knowledge model, SW version or Item (`knowledge.access.manage`; session only, no token; [Admin-only recipient policy](../../architecture/platform-api/05-permission-policy.md)) | no | no | yes |
| Approve Permission Request | no | no | yes |

Notes:

```text
- scoped means access depends on explicit Managed System permission scope; team and single-object authorization are outside MVP (FO ADR-0066).
- Managed System scope is the MVP authorization boundary below workspace Admin.
- Access to one Managed System does not grant access to sibling Managed Systems.
- Analytics Area is not an MVP permission boundary.
- Task Request self-approval is a sensitive scoped capability, not an automatic Developer permission.
- Task internal comments are progress notes (`docs/adr/history/feedbackops/0049-finding-task-progress-notes.md`). Reading them is not "assigned". It is Admin, or Developer with `finding.manage` on that Task's Managed System. A User is denied before grants are consulted. Finding progress notes are a different gate: read is Admin or Developer with `finding.read` (a User is denied before grants, even with `finding.read`); write is `finding.manage`, and an explicit grant is enough for a User.
- Explicit Deny overrides this matrix.
- VOC public part = title, body, reporter-facing status, Public Updates and the attachments of the body and of Public Updates only (Reporter Replies and their attachments stay with the Reporter and scoped triage), served by its own allowlist response and route. The VOC's system is its `primary_managed_system_id`; system-scoped grants use the existing Managed System scope (no `scope_kind` yet). Site and room scopes follow #98 (`docs/adr/0110-platform-feature-roles-and-scope.md` decision 3).
- Source object visibility still applies through entity_links.
```

Permission scope shape:

```text
- workspace_id required
- managed_system_id optional
- team and single-object authorization are not supported in MVP (FO ADR-0066)
- source_object_type/source_object_id identify provenance, not grant scope
```

List endpoints for Tasks, Task Requests, Managed Systems, Findings, VOC triage, and Dashboard queues must accept managed_system_id filters where scoped data can appear. Backend responses must exclude objects outside the actor's effective Managed System scopes.

List-filter meaning of managed_system_id=all: docs/architecture/platform-api/05-permission-policy.md, Permission Check Order.

## Default Owner / Reviewer Resolution

Accepted close-out contract, implemented: FO ADR-0067 supersedes FO ADR-0059 D1
and the earlier rule rejecting creation when automatic defaults cannot resolve.

VOC, Finding, Task Request, and converted Task destination application services resolve:

1. Permitted explicit Actor/team value; authorized explicit null opts out, omission requests defaults.
2. Managed System owner; for Task Request, reviewer pair first, then eligible general owner.
3. Active same-system Analytics Area owner team.
4. Existing scoped authorized operational queue with null responsibility and Admin-visible warning.

Invalid explicit assignments return `validation.failed`. Absent/invalid automatic candidates
fall through; they never block intake or grant permissions. Actor eligibility reuses the
owning gate (`voc.triage`, `finding.manage`, or Admin/scoped-Developer `finding.manage`
for Task Request/Task), including its Admin bypass/explicit-deny semantics. Active
same-workspace teams can be persisted without selecting a member or granting access.
Ordinary VOC reporters cannot supply owner fields; privileged overrides require `voc.triage`.

Persist actual fields, not a suggestion: VOC owner pair, Finding owner pair,
Task Request assigned-reviewer pair, and Task assignee Actor/`assignee_team_id` pair.
`reviewer_actor_id` remains the actual decision Actor. Untriaged/pending-review/Backlog
states and optional VOC owner (FO ADR-0045) remain valid. Assignment grants neither exclusive
review nor self-approval. Creation audits carry the persisted pair; a reporter-arm creation
response omits it (#696). Creation responses/audits include safe `default_resolved`,
`source_rule`, `managed_system_id`, and skipped-rule categories; the persisted pair stays
in the audit; never disclose private candidate IDs to a Reporter. Successful automatic assignment sets
`default_resolved=true`; explicit/null/fallback sets false. Admin warnings and source filters
must leave fallback work discoverable. Defaults do not retroactively reassign records.

Survey keeps its separate explicit operator → dedicated Managed System Survey default →
creator resolver and its existing validation/audit; it does not use team/fallback routing.

## Permission Request Data Model

```text
Permission Request
- id
- workspace_id
- requester_id
- requested_permission
- requested_scope
- source_object_type optional
- source_object_id optional
- source_action_id optional
- return_route_intent optional
- reason
- approver_id
- status: pending / needs_more_info / approved / rejected / expired / revoked / cancelled
- revision: positive integer, advances on every successful mutation (FO ADR-0066)
- more_info_request optional
- expires_at optional
- created_at
- decided_at
```

This is the conceptual shape. Stored columns are in `15-data-contracts.md`; the approver, decision time, and an Admin's more-info note are recorded on the audit event, not as columns on the request.

## Functional Requirements

### FR-PERM-001: Request Permission

Priority: MUST

Acceptance Criteria:

```text
- User can request supported Task/Managed System access, Survey creation, Survey personal response access, or Export. Workspace administrative capability is granted only through explicit Admin direct-grant governance, never an ordinary blocked-action ask (FO ADR-0066).
- Permission requests can start from blocked linked objects, blocked next actions, or explicit Admin request flows.
- Inline blocked-state requests must include the blocked object or action, requested scope, reason, and return route intent when available.
- Sensitive permission requests require reason.
- Request can include scope and expiration.
- After approval, the UI should return the requester to the originally blocked object or action when possible.
```

Requester form fields:

```text
- requested permission or capability, prefilled from blocked object/action when possible
- requested scope, prefilled from blocked object/action when possible
- blocked source object/action safe summary when available
- reason, required for sensitive permissions
- requested expiration or duration when supported
```

### FR-PERM-002: Decide Permission Request

Priority: MUST

Acceptance Criteria:

```text
- Admin can approve, reject, revoke, or let permission expire.
- Admin review detail shows requester identity, current role/scope, requested capability, requested scope, source object/action, safe source summary, reason, risk indicators, requested expiration, and explicit deny state.
- Admin can approve as requested, narrow a server-supported workspace scope to one valid Managed System, override granted expiration, reject, request more info, or revoke existing grants. A system scope cannot widen or move to a sibling; workspace-only authority cannot become fictitious system authority. Requested scope/expiry stay unchanged; response and audit distinguish granted values (FO ADR-0066).
- Request more info moves the request to needs_more_info with an Admin question or requested clarification.
- Requester can edit reason, supported scope, or optional expiration on the same pending ask, or supplement needs_more_info back to pending; capability/source/return intent remain immutable.
- Only the requester can withdraw pending or needs_more_info to cancelled with an optional reason; history stays and no grant/deny is created.
- Edit, withdrawal, supplementation and Admin decisions require the reviewed revision; stale writes require a refresh and new review, never auto-submit (FO ADR-0066).
- Decision is recorded in Audit Log.
- Approved permissions are scoped when scope is provided.
```

Reopened and reconciled 2026-10-13 by FO ADR-0066 (owner #1041, implemented #1080–#1086): supported-scope narrowing replaces the old policy prohibition; single-object enforcement is deferred.

Status (FO ADR-0061, 2026-10-05): grant revocation and deny lifting ship with the
Admin "활성 권한" screen in #762.

### FR-PERM-003: Enforce Explicit Deny

Priority: MUST

Acceptance Criteria:

```text
- Explicit Deny overrides general Allow.
- Source object visibility is respected when shown through Entity Links.
- Summary-visible links expose only the approved summary contract.
```

## UI / UX Requirements

```text
- Permission Request UI should be a simple request form and admin review queue.
- The user should see why access is blocked and what permission can be requested.
- Blocked linked objects and blocked actions may open inline Permission Request creation when the backend marks the state requestable.
- Requester form and Admin review detail are separate surfaces: requester sees what they are asking for and why; Admin sees the request plus risk, existing access, source context, and decision controls.
- Permission Request is normally an Admin surface or inline blocked-state action, not default navigation for general users.
```

## Cross-System Dependencies

```text
- VOC: Reporter can only see own VOC and public updates.
- Task: Backstage access is restricted.
- Survey: Personal responses and export require explicit permission.
- Entity Links: visibility contract must be enforced.
```

## Out Of Scope For MVP

```text
- Complex permission matrix builder
- Role simulation
- Advanced policy language
```

## MVP close-out review and direct grant (FO ADR-0066; implemented #1080–#1086)

Home's own open requests provide `수정`, `요청 철회`, and `보완 제출` only as allowed
by owner-scoped detail. Withdrawal retains history; closing a form does not withdraw.
Admin history includes `cancelled` with no decision controls.

Admin selected review shows current role/effective access and four explained server
signals under `검토 시 확인할 사항`: sensitive capability, workspace-wide scope,
no expiration, and overlapping active deny. No numeric risk/role-jump score.
`추가 확인 사항 없음` means successful computation with no signals; failure offers
retry. No requester risk/deny internals, email, or restricted Survey data.

The existing `활성 권한` screen gains `권한 부여`, with workspace Actor names,
server-supported capability/scope choices, required reason, and optional expiration.
`workspace.admin` requires explicit governance mode and confirmation; direct self
grant follows `permission_self_approval`, including the strict self envelope when
allowed. Matching open asks lead to review; overlapping denies require explicit
lift. Server validation repeats preflight checks. Grants do not promote Role Level.
Expired grant reissue preserves history and creates a new grant ID. Full API and
scope/error rules live in `docs/architecture/platform-api/api/permissions.md` and `05-permission-policy.md`.

## Approved Survey evidence reuse (FO ADR-0064)

The #816 safe picker/attachment grants no personal-response access:
Survey result readers select only currently suppression-visible approved excerpts
and attach with `finding.manage` on the target. Source and target Managed System
permissions are checked independently in one workspace. Existing role/deny rules
remain; Admin never bypasses personal-response access. Personal holders retain
existing below-threshold result exceptions but receive no response UUID from the
picker. Existing response-addressed creation retains the personal grant; attached
highlight reads retain their separate existing source-read audience and exact-active
approval check. Implementation/API authority: `05-permission-policy.md`,
`api/surveys.md` and `api/findings.md` under `docs/architecture/platform-api/`.
