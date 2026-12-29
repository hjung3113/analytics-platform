# Task System

## Purpose

Task manages execution work: Task Requests, Tasks, Boards, progress, assignees, and due dates.

It is a backstage system. Reporter or default User cannot access internal Task work details.

Project is not the MVP operating scope. Older Project language is superseded by Managed System for MVP filters, defaults, and permissions. If broader execution grouping is needed later, use Work Initiative language.

## Boundary

Owns:

```text
- Task Request
- Task
- Milestone
- Work Initiative (future grouping)
- Task internal status
```

Does not own:

```text
- VOC creation
- Reporter-facing VOC Status final decision without VOC-owner review
- Survey Response
- Finding evidence source
```

Depends on:

```text
- 01-domain-model.md
- 02-requirements-matrix.md
- 10-cross-system-workflows.md
- 11-entity-linking.md
```

## Core Concepts

```text
- Managed System
- Milestone
- Work Initiative (future grouping)
- Task
- Task Request
- Board
- Assignee
- Priority
- Due Date
```

## Task Status

```text
- Backlog
- Todo
- Doing
- Review
- Done
- Released
- Reopened
```

Task status is not the same as Reporter-facing VOC Status.
Task Detail exposes the same seven status destinations as the Task board to Admins
and Developers with `finding.manage` on the Task's Primary Managed System. A change
uses the board's status mutation and optimistic recovery behavior. The labelled
Select keeps the current value readable when disabled; its visible permission
reason is connected with `aria-describedby`, and pending or failed writes show
inline feedback.

The board draws a move from the card that was read when the move began. Column
totals always come from their last successful reads. A failed move clears the
projection immediately. A successful move keeps the projection until the affected
columns are read successfully by requests started after the write answer.

Standalone Tasks are valid. A Task may be created from internal planning without VOC, Survey, Finding, Evidence, or reporter-facing context. Every Task requires exactly one Primary Managed System in MVP.

A Task converted from an approved Task Request starts in Backlog by default. A Backlog Task may have an assignee, but execution does not start until the Task moves to Todo or Doing.

## Task Request

Task Request is a buffer object that prevents backlog pollution.

```text
VOC / VOC Cluster / Survey Finding
→ Task Request
→ Admin or same-scope Developer review
→ approved conversion to Backlog Task
```

UI language must keep Task Request and Task separate:

```text
- Use "Request Task" when creating an execution candidate from VOC, VOC Cluster, Finding, or Survey-derived Finding.
- Use "Convert to Task" when an approved Task Request becomes a Backlog Task.
- Use "Create Task" for standalone internal Tasks from the Tasks surface and as the submit action inside an approved Task Request's already-open conversion form (standalone create remains deferred, FO ADR-0027).
- Do not label VOC, Finding, or Survey follow-up actions as "Create Task".
- Task Request screens are review/intake surfaces; Task screens are execution backlog, board, and detail surfaces.
```

Field responsibility:

```text
Task Request owns:
- source object and entity link intent
- evidence summary
- requested outcome
- Primary Managed System
- requester
- reviewer decision and review notes

Convert to Task owns final execution fields:
- Task title
- assignee
- priority
- due date
- Milestone optional
- Analytics Area optional
- execution notes
```

Task fields may be suggested from the Task Request or source object, but they
are finalized during Convert to Task.

### Task Request Source Contracts

`POST /findings/:id/request-task`, `POST /vocs/:id/request-task`, and
`POST /voc-clusters/:id/request-task` create a Task Request from an existing
source object. Each request body is:

```text
evidence_summary required text
requested_outcome required text
```

The source object is the path object. The service copies that source's Primary
Managed System, stores requester from the session Actor, and creates only
`status='pending_review'`.

The storage table is `task_request.task_requests`:

```text
id uuid primary key
workspace_id uuid
source_type text -- finding | voc | voc_cluster
source_id uuid
primary_managed_system_id uuid
evidence_summary text
requested_outcome text
requester_actor_id uuid
status text default pending_review
created_at timestamptz
updated_at timestamptz
```

Side effects are atomic:

```text
- insert task_request.task_requests
- insert core.entity_links tuple:
  - (finding, task_request, requested_task)
  - (voc, task_request, requested_task)
  - (voc_cluster, task_request, requested_task)
- audit one source-specific event:
  - task_request_created_from_finding
  - task_request_created_from_voc
  - task_request_created_from_voc_cluster
```

Authorization reuses `finding.manage` for the Finding's Primary Managed
System. VOC request-task mirrors VOC create-finding authority: the actor must
be able to read the source VOC and must have `finding.manage` on the VOC Primary
Managed System, with Admin bypass. VOC Cluster request-task mirrors cluster
create-finding authority: Admin or Developer with `finding.manage` on the
cluster Primary Managed System. Review decisions land in FO ADR-0026; conversion
to Task and Link Existing Task land in FO ADR-0027. FO ADR-0028 documents the
VOC/cluster source extension.

### Conversion Contract: Task Request To Task

`POST /task-requests/:id/convert` converts only an approved Task Request into a
Backlog Task. The request body finalizes execution fields:

```text
title required
priority optional default medium
assignee_actor_id optional nullable
due_date optional nullable ISO date
milestone_id optional nullable, FK to task.milestones (FO ADR-0027 amendment)
analytics_area_id optional nullable
```

Side effects are atomic:

```text
- insert task.tasks with status backlog
- preserve entity_links:
  - (task_request, task, converted_to)
  - (finding, task, requested_task), from the request's own source Finding only (#768)
  - (voc, task, evidence_of) when that Finding's existing evidence links make this cheap
- update task_request.task_requests.status to converted
- audit task_created_from_request
```

The conversion form loads eligible assignees for the Task Request's Primary
Managed System. Once shown, the assignee picker stays focusable during refreshes
and after a refresh failure. While the lookup is pending or failed, the picker
is unavailable and shows neither a previous choice nor candidate options.
Choosing or submitting an explicit assignee requires a settled, successful lookup.
If the lookup fails, the field shows an error and offers Retry. A first lookup
that fails before the picker has appeared shows the error and Retry on their own.
On success, focus moves from Retry to the picker if the user is still on Retry.
Conversion checks any explicit assignee again when saving. An ineligible-assignee
response clears that selection if it is still current and refreshes the
candidates for the submitted Managed System.

The conversion form inherits the source Finding's Analytics Area only when the
Area is active and present in the form's options. If it is archived or
unavailable, show an unresolved `Analytics Area 선택 필요` value and a Korean
hint; block conversion until the operator selects an active Area or explicitly
chooses `없음`. Never submit the hidden source ID. If a previously selected Area
disappears from refreshed options, show the unresolved value and block
conversion until another explicit choice is made. Preserve an explicit Area or
`없음` choice across same-request refetches; selecting a different Task Request
resets the conversion form.

An approval updates the canonical queue row and keeps that approved request
selected, including when it leaves the current tab. The panel shows the approved
status, makes `Convert to Task` its primary action, and moves focus there after the
approval dialog closes. The conversion form focuses its prefilled title and uses
`Create Task` for its submit action. `Next Request` selects the next request in
the current filtered queue; it is disabled with an explanation when there is no
other loaded request and no remaining page. Rejecting or requesting more evidence
continues to select the next visible row, or the previous row when deciding the
last loaded row. If no loaded rows remain, fetch remaining cursor pages before
claiming emptiness. For those decisions, retain the decision panel/dialog until
focus reaches the next selection or the confirmed empty-state heading after
fresh data settles.
Revisiting the request must not replay an old result over newer row state or
change the current tab.

`POST /task-requests/:id/link-task` is the alternative path when suitable work
already exists. It requires an approved request and an existing Task in the same
workspace and Primary Managed System. It creates `(task_request, task,
converted_to)`, marks the request `converted`, and audits
`task_linked_to_request`.

Standalone Tasks remain a valid data shape through nullable
`source_task_request_id`. Standalone `POST /tasks` is deferred.

`GET /tasks/:id` returns a compact Task Detail read model. In addition to the
execution fields (`status`, `assignee_actor_id`, `priority`, `due_date`, Primary
Managed System), it resolves why the work exists: the source Task Request via
`source_task_request_id`, and the source Finding via the active
`(finding, task_request, requested_task)` link when present. Standalone Tasks
return `source = null`.

Finding Detail may link an existing in-scope Task directly through
`POST /findings/:id/link-task`. The command sets `finding.findings.linked_task_id`,
preserves canonical history with the existing
`(finding, task, requested_task)` tuple, and audits `finding_task_linked`.

## Key Workflows

### WF-TASK-001: VOC Follow-Up To Task Request

```text
VOC follow-up
→ Task Request
→ approve / reject / needs more evidence / link existing Task
→ converted Task starts in Backlog
```

### WF-TASK-001A: Finding To Existing Task

```text
Finding
→ Link Existing Task
→ Task Detail shows source context when it came from a Task Request
→ Finding Detail shows linked Task jump action
```

### WF-TASK-002: Finding To Milestone

```text
Future cross-system workflow, not MVP core:

Finding
→ Create Milestone
→ Create child Tasks
→ Show evidence in Milestone Detail
```

## Functional Requirements

### FR-TASK-001: Create Task Request

Priority: MUST

Acceptance Criteria:

```text
- Contributor can create Task Request from VOC, VOC Cluster, Survey Finding, or Finding.
- Task Request requires exactly one Primary Managed System.
- Task Request stores source link and evidence summary.
- Task Request appears in Pending Review queue.
```

### FR-TASK-002: Approve Task Request

Priority: MUST

Acceptance Criteria:

```text
- Workspace Admin or Developer within the same Managed System scope can approve, reject, request more evidence, convert to Task, or link existing Task.
- Approval and conversion are separate domain decisions: approval accepts the execution candidate; conversion creates a Backlog Task.
- The UI may offer Approve and Convert as one fast path, but audit events and application service behavior must still record approval and task creation separately.
- Approved Task Requests may remain approved until a reviewer converts them to Task or links an existing Task.
- Conversion is where title, assignee, priority, due date, Milestone, and evidence summary are finalized for Task execution.
- Link Existing Task is the alternative to creating a new Task when suitable work already exists.
- Self-approval by the same scoped Developer requires explicit Task Request self-approval capability, reason, and audit metadata.
- Decision is audited.
- Converted Task starts in Backlog and preserves source Finding and Evidence links.
```

### FR-TASK-003: Manage Task

Priority: MUST

Acceptance Criteria:

```text
- Task supports title, status, assignee, priority, due date, Managed System, optional Milestone, and Analytics Area.
- Task can link VOC, Survey, Finding, and Evidence.
- Task Detail shows why the work exists.
- Task Detail shows an append-only progress-note timeline titled Progress notes. Reading and writing both require Admin or Developer with finding.manage on the Task's Managed System. finding.read is not enough. A User is denied. The section stays visible and shows a permission-blocked panel.
- A person posts a note. A successful status change appends a status_change note; a same-status no-op does not. Notes are not editable or deletable.
- Task progress notes are the internal comments this system means. They are not VOC Internal Comments, and they are not Finding progress notes.
```

### FR-TASK-004: Manage Milestone

Priority: SHOULD

Acceptance Criteria:

```text
- Milestone is created from the Tasks surface; Finding -> Milestone creation is future (WF-TASK-002).
- Milestone can group Tasks.
- Milestone Detail shows Why this milestone exists, source, Analytics Area, evidence count, and linked objects.
```

## UI / UX Requirements

### Task Request Queue

Views:

```text
- Pending
- Needs evidence
- Approved
- Rejected
- All
```

Actions:

```text
- Approve
- Reject
- Request More Evidence
- Convert to Task
- Link Existing Task
```

### Task Detail

Task UI should follow Linear's fast, compact issue style.

Task Board cards show only execution-scanning fields and linked-context
indicators. Detailed source context belongs in Task Detail or the source
object's route.

Task Board card:

```text
- title
- Task status
- assignee
- priority
- due date
- Primary Managed System
- linked-context indicator when source VOC, Finding, Survey, Evidence, or Task Request exists
```

Always show:

```text
- Basic Task fields
- Primary Managed System
- Progress notes
```

Show when linked context exists:

```text
- Evidence Panel
- Source Finding
- Source VOC / Survey
- Reporter-facing Status
- Reporter Summary / Public Update candidate
```

### Milestone List And Detail

Milestone UI should preserve the dense, list-first Task experience. The
Milestones view shows each Milestone as a compact row with source context,
Managed System, Analytics Area, owner, status, due date, and progress.

Selecting a Milestone opens RightDetailPanel as the Milestone Detail. The detail
panel is the source of truth for milestone context.

Milestone Detail sections:

```text
- Header: title, Primary Managed System, Analytics Area, owner, status, due date, actions
- Overview: Why this milestone exists, source Finding / VOC / Survey context, reporter-safe summary candidate
- Tasks: child Task list with status, assignee, priority, and due date
- Evidence: linked Evidence Highlights and source objects
- Activity: decisions, audit events, and updates
```

Reporter-facing summaries must not expose internal Task status, backlog priority,
internal due dates, or Developer discussion.

## Permissions

```text
- Reporter / default User cannot access Task internal comments or backstage detail. Those internal comments are progress notes (`docs/adr/history/feedbackops/0049-finding-task-progress-notes.md`): GET and POST both require Admin or Developer with `finding.manage` on the Task's Managed System.
- Admin can manage Task Requests and Tasks.
- Developer can manage Task Requests and Tasks within their Managed System scope.
- Access to one Managed System does not grant access to sibling Managed Systems unless permission scope explicitly includes them.
- Conversion and Link Existing Task reuse `finding.manage` on the Primary Managed System until a later Task-specific capability is approved.
```

## Cross-System Dependencies

```text
- Finding creates Task Request or links execution work.
- VOC status may be updated after Released, but not automatically on Done.
- Survey Outcome validation of Task or Milestone is future (WF-X-004).
- Entity Links preserve source and visibility.
```

## Out Of Scope For MVP

```text
- Jira-level workflow customization
- Complex field customization
- Sprint / cycle automation
- Automatic priority decision
```

## Responsibility routing (FO ADR-0067; implemented)

Assigned-reviewer Actor/team fields on Task Request route pending work;
`reviewer_actor_id` remains the actual deciding Actor. Reviewer default → eligible owner
→ same-system Analytics Area team → shared authorized review queue never grants exclusive
review or self-approval. Authorized explicit null opts out; invalid automatic candidates
fall through with Admin warning, invalid explicit assignments reject `validation.failed`.

Converted Task has `assignee_team_id` paired with `assignee_actor_id`.
Use the owner resolver on omission, explicit Actor/team/null when permitted, retain Backlog,
links/audit/idempotency, and notify only a concrete Actor once. Defaults change no existing
assignments. Source-owned display/edit/filter and Home assigned-reviewer filter shipped with
fields; personal views do not invent team membership. Home and Dashboard summary counts stay
scope-wide; Task Request queue badges count the list under active reviewer filters.
The older conversion assignee validation/status text describes shipped behavior; FO ADR-0067
supersedes it only for explicit responsibility validation and default/null routing.
