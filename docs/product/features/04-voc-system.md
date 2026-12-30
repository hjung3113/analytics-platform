# VOC System

## Purpose

VOC handles opinions, complaints, requests, questions, and praise directly submitted by internal AD-authenticated Actors.

VOC is the user's or customer's voice as submitted inside the company. Survey analysis does not create new VOC.

## Boundary

Owns:

```text
- VOC
- VOC Triage
- VOC Inbox
- VOC Cluster
- Reporter-facing VOC Status
- Public Update
- Reporter Reply
- Internal Comment
```

Does not own:

```text
- Survey Response
- Finding evidence model
- Task backlog
- Task internal status
- Permission approval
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
- VOC
- VOC Triage
- VOC Inbox
- VOC Cluster
- Similar VOC Recommendation
- Reporter-facing VOC Status
- Public Update
- Reporter Reply
- Internal Comment
```

## Definition

```text
VOC = 내부 AD 인증 Actor가 직접 제출한 고객 또는 사용자 의견, 불만, 요청, 질문, 칭찬
```

Reporter is the Actor who submitted a specific VOC. Reporter is not a Role Level, persona, or external customer contact in MVP.

**VOC public part (ADR-0110 decision 3, #1288 g).** The part of a VOC any signed-in user may read when the VOC is theirs, in a system they hold `voc.read_public` (or `voc.read`/`voc.triage`) on, or in the 「플랫폼」 system: title, body (rich content), reporter-facing status, Public Updates (visibility `public`, with a body) and the attachments of the body and of those Public Updates. It is served by `GET /vocs/public` and `GET /vocs/public/:id` as an allowlist, never as a filtered operator response. Reporter identity and uploader, owner, severity, triage state, Cluster, links, linked execution, similar VOCs, permission decisions, Reporter Replies (and their attachments) and Internal Comments are not part of it. Site and room scopes follow #98.

## Status Model

Reporter-facing VOC Status:

```text
- 접수됨
- 검토 중
- 담당자 배정됨
- 처리 중
- 해결 준비 중
- 해결됨
- 다시 처리 중
- 종료됨
```

Important rule:

```text
Task Done은 고객 문제가 해결되었다는 뜻이 아니다.
Released 또는 고객 노출 확인 이후에만 해결됨으로 볼 수 있다.
```

Reporter-facing VOC Status changes:

```text
- Only workspace Admin or Developer within the same Managed System Permission Scope can change Reporter-facing VOC Status.
- Status changes happen through an explicit Public Update flow or an explicit reporter-status review action.
- Task Done, Task Released, Reporter Reply, and cluster bulk update candidates must not automatically change Reporter-facing VOC Status.
- Changing Reporter-facing VOC Status should prompt review of whether a Public Update is needed.
- The default status-change UI opens Public Update composition.
- Changing status without Public Update is allowed only with an explicit skip reason, such as correcting an accidental status or avoiding duplicate communication after a recent Public Update.
- Every Reporter-facing VOC Status change is a per-VOC decision and must be audited.
- MVP does not allow direct bulk Reporter-facing VOC Status update. Bulk or
  cluster flows may generate candidates and copy draft message content, but each
  selected VOC must still be reviewed and applied as a separate audited decision.
- New Survey evidence may be attached to a VOC whose Reporter-facing VOC Status
  is Closed, when policy and permissions allow it. Attachment must not
  automatically reopen or change Reporter-facing VOC Status; the API should
  provide `review_reporter_status` or `write_public_update` as follow-up
  candidates when communication may be needed.
```

## Triage And Ownership

VOC Triage is a primary VOC workspace, not only an Inbox filter.

VOC Inbox and VOC Triage are separate workspace views under the same VOC route
family:

```text
- VOC Inbox is for open-processing work: newly submitted VOCs, recently updated VOCs, Reporter Replies, waiting reporter follow-up, and other items that need quick handling.
- VOC Triage is for structured decisions: owner, severity, category, Analytics Area, similar VOC, follow-up path, public update, and no-follow-up decisions.
- Both views use list-first scanning and VOC Detail inspection.
- Triage must not be reduced to an Inbox filter because it owns decisions that change classification, ownership, routing, and follow-up state.
```

VOC triage state:

```text
- Untriaged
- Triaged
- Needs More Information
- Dismissed / Not Actionable
```

VOC ownership state:

```text
- Unassigned
- Assigned to User
- Assigned to Team
```

New VOC starts Untriaged. It is Unassigned only when no explicit owner or default owner rule resolves ownership. (FO ADR-0067 Actor/team defaults and fallback are implemented by #1090.) When a default owner rule applies, the actual owner field is prefilled and the VOC is assigned but still Untriaged. Triage, owner assignment, reporter-facing status, Finding creation, and Task Request creation are separate decisions.

Every VOC must have exactly one Primary Managed System. Analytics Area is optional and can only be selected from the chosen Primary Managed System.

VOC Source Context is optional and defaults to Direct Use:

```text
- Direct Use
- Proxy Report
- Operational Discovery
- Stakeholder Request
```

MVP does not track a separate affected_user field. When Source Context is Proxy Report, the VOC form should prompt the Reporter to describe who or which team they are reporting for and the situation they observed. Proxy or multi-system context belongs in the VOC description, tags, separate linked records, or entity links.

## Key Workflows

### WF-VOC-001: VOC Triage And Ownership

```text
VOC
→ Unassigned / Untriaged
→ Assign owner or team
→ Classify severity, category, Analytics Area
→ Decide public update, Finding, Task Request, cluster, or no follow-up
```

### WF-VOC-002: Optional VOC To Execution

```text
VOC
→ optional VOC Cluster
→ optional Finding
→ optional Task Request
→ reviewed conversion to Task
→ optional Reporter-facing Update
```

VOC may bypass Finding when the follow-up action is clear from a single VOC.
Create Finding first when multiple evidence sources, VOC Clusters, Survey
results, or explicit analysis must be summarized before execution. High
Severity alone does not force Finding, but High Severity plus unclear scope,
impact, confidence, or root cause should prompt Finding synthesis before Task
Request.

### WF-VOC-003: Similar VOC Recommendation

```text
VOC text preprocessing
→ Embedding generation
→ Similarity Top N recommendation
→ Admin or same-scope Developer confirms Cluster
```

## Functional Requirements

### FR-VOC-001: Create VOC

Priority: MUST

Acceptance Criteria:

```text
- Reporter can create VOC without Task access.
- Any AD-authenticated Actor can create their own VOC without a Permission Request in a Managed System that is `open` (the default, ADR-0113). A system set to `restricted` admits only Admin and holders of a `voc.create` grant for it; the 「플랫폼」 system is always open. An explicit `voc.create` deny blocks creation in either mode. VOCs filed earlier stay readable and editable.
- Admin, Developer, and User can all create VOC in an open system.
- VOC requires one Primary Managed System.
- Reporter may optionally select Analytics Area only under the chosen Primary Managed System.
- Created VOC starts as "접수됨".
- Created VOC appears in VOC Triage under Untriaged. It appears under Unassigned only when no explicit or default owner resolves ownership.
- Reporter can edit title, description, and attachments only before triage starts.
- Severity is not collected from Reporter at creation.
- Audit log records creation.
```

### FR-VOC-002: Manage VOC Triage

Priority: MUST

Acceptance Criteria:

```text
- Admin and same-scope Developer can view Unassigned, Untriaged, High Severity, Waiting Reporter, Similar VOC Suggested, Linked to Finding, and No Follow-up views. See the Triage tabs in FO ADR-0022 and the [VOC Inbox](#voc-inbox) queue rules.
- Admin and same-scope Developer can assign owner or team directly from the list.
- Unassigned can be filtered by Managed System and Analytics Area.
- Admin and same-scope Developer can set severity, owner, category, Analytics Area, and Reporter-facing Status.
- Admin and same-scope Developer can create Finding or Task Request from VOC when appropriate.
- Reporter Reply on a Waiting Reporter VOC reactivates the internal queue without automatically changing Reporter-facing VOC Status.
```

### FR-VOC-003: VOC Cluster

Priority: MUST

Acceptance Criteria:

```text
- Admin and same-scope Developer can manually create clusters, add/remove VOCs, and confirm clusters.
- Cluster can link duplicate, similar_issue, same_root_cause, or same_feature_area VOCs.
- Cluster can create Finding.
- Cluster is not a reporter-visible object in MVP.
- Cluster membership changes are audited.
- Cluster does not merge VOC records; each VOC remains an independent record.
- Cluster public update behavior is candidate-only; applying a candidate creates separate Public Update records on selected VOCs.
```

Manual VOC Cluster creation closes the form on the write answer and selects the new Cluster by ID. The list refreshes in the background and the selected Cluster draws from its detail read. The add-member picker acknowledges the write while the detail and candidate reads refresh. It keeps each added row disabled for the current picker opening.

### FR-VOC-004: Similar VOC Recommendation

Priority: SHOULD

Acceptance Criteria:

```text
- System recommends similar VOCs using embedding similarity.
- Recommendation does not auto-cluster without authorized confirmation.
- Recommended matches can be dismissed.
```

The recommendation mechanism (FO ADR-0034) is pgvector-backed, versioned embeddings, a recommendation resource with directional dismissal, and explicit confirmation that creates or joins a cluster without auto-clustering. Its HTTP surface is `GET /vocs/:id/recommendations`, `POST /vocs/:id/recommendations/:candidate_id/dismiss`, and `POST /vocs/:id/recommendations/:candidate_id/confirm`. FO ADR-0031's same-Managed-System heuristic remains alongside this resource when recommendations are unavailable. The triage panel's Cluster 추천 section renders per-candidate recommendations with confirm and dismiss actions.

The 0.75 similarity threshold (`VOC_RECOMMENDATION_SIMILARITY_THRESHOLD`) is unvalidated against real embeddings. The evaluation fixture verifies query and threshold mechanics, not recommendation quality.

The shipped VOC create panel remains a separate FO ADR-0031 same-Managed-System heuristic peer read, without embedding availability, score, dismiss or confirm. FO ADR-0068 accepts a second, optional paid Draft Similar-VOC Preview (BE/shared #1099, FE #1100 implemented; rendered only when the config-only availability read returns `available:true`, with no card/placeholder in the provider-free MVP per the FO ADR-0068 2026-10-14 amendment): explicit `유사 VOC 확인` only, disclosure before sending derived draft prose, no typing-triggered requests, actor/workspace budgets, honest quota/provider/empty states and navigation only. Text/MS edits clear semantic results; preview never blocks submit. The heuristic heading stays `같은 Managed System의 최근 VOC`, the semantic heading `유사 VOC 추천`.

#### Close-out Cluster suggestions (FO ADR-0068; FE shipped #1098)

- Admin opt-in defaults off. Hourly automation stores pair-only suggestions outside domain Cluster tables; it does not create Clusters or members. Disabling stops generation while existing suggestions remain reviewable.
- Suggestion review lives in the existing `/voc-clusters` surface. The Admin/Developer fourth tab and Admin opt-in section render only after `GET /voc-cluster-suggestions` returns `available:true`; loading/error/provider-disabled states preserve existing screens. Availability loss returns to the default tab without altering Cluster URL selection. Elevated `finding.read` plus both VOC reads gate complete pairs and visible totals. Confirm/discard/restore require elevated `finding.manage` and both VOC reads.
- One reviewed fresh pair creates one human-confirmed Cluster. Existing manual drafts and saved create/join confirmation remain usable. Suggestions cannot create Finding, Task Request, Public Update or Entity Link before this creation because they are not domain Clusters.
- Initial suggestion cut 0.85, five new pairs/MS/UTC hour, 20 eligible pending/workspace are precautionary values, not measured calibration. Generation stays off until the seven-day shadow/workload and real-provider precision measurement in FO ADR-0068 passes.
- Exclude current Cluster members, stale vectors, archived/foreign VOCs and saved active-version dismissals in either orientation/any scope. Suggestion rejection is permanent across model versions; five-minute server-validated accidental-discard undo is the only reversal. Confirmed pair history prevents automatic re-proposal after member removal.
- API homes are `docs/architecture/platform-api/api/voc.md` (suggestion/preview resources) and `voc-clusters.md` (Cluster effects); storage fields are in `15-data-contracts.md`. Fully automatic clustering remains excluded.

### FR-VOC-005: Public Update

Priority: MUST

Acceptance Criteria:

```text
- Internal comments and public reporter updates are separated.
- Public Updates can be written by Admin or same-scope Developer.
- User cannot write Public Updates.
- Reporter can add Reporter Replies to their own VOC.
- Reporter Replies and Public Updates appear in the public VOC timeline.
- Internal Comments appear in a separate internal timeline.
- MVP conversation is append-only and not real-time chat.
- Reporter-facing updates can be written when status changes.
- Cluster-linked reporters can receive a bulk update candidate, but MVP does not auto-send cluster updates.
- Reporter-facing status changes remain explicit per-VOC decisions.
```

## UI / UX Requirements

### VOC Row Status Signals

VOC list rows may show multiple state signals at the same time, but they must
not imply that all states are one workflow.

```text
- Reporter-facing VOC Status: public progress visible to the Reporter.
- VOC Triage State: internal processing state for classification, follow-up, and review.
- Ownership State: whether the VOC is unassigned, user-assigned, or team-assigned.
- Linked Execution Signal: whether the VOC has linked Finding, Task Request, Task, or an explicit no-follow-up-needed decision.
```

Reporter-facing VOC Status and VOC Triage State must be visually separated.
Reporter-facing status is public progress; triage state is internal workflow.

### VOC Triage

The current triage-panel grouping is defined by [FO ADR-0051](../../adr/history/feedbackops/0051-triage-panel-grouped-sections-and-diff-summary.md).

Purpose:

```text
새 VOC를 빠르게 소유자에게 할당하고, 분류와 후속 흐름을 결정한다.
```

Views:

Triage tabs are the four-tab strip with a URL `tab` param defined by FO ADR-0022 (`미배정`, `미트리아지`, `높은 심각도`, `보류`). `미트리아지` (`tab=untriaged`) excludes postponed VOCs; they are in `보류` (`tab=waiting`).

Quick Actions:

```text
- Set Severity
- Assign Owner
- Assign Team
- Link Analytics Area
- Add to Cluster
- Create Finding
- Request Task
- Write Public Update
```

After a successful triage confirmation, a VOC still at `접수됨` opens the existing Public Update
composer for an actor allowed to publish, with `검토 중` and editable prefilled copy. The draft does
not change the public status; publishing pairs the answer and status through the existing command,
while closing sends nothing. Undoing triage while the editor is open closes it without publishing.
Triage undo does not revert an already-published Public Update.

Create Finding from VOC detail or Triage starts with the VOC title and severity
as editable defaults. Triage uses its staged severity, then the saved VOC
severity, then `medium`; VOC detail uses the saved severity or `medium` when it
has none. The operator can edit both values before creating the Finding.

Rich content surfaces:

```text
- VOC description
- Reporter Reply
- Public Update
- Internal Comment
```

All rich content surfaces use a WYSIWYG-first editor. Markdown or HTML may be internal formats or optional shortcuts, but users must not be required to write markup. Inline images are uploaded attachments displayed inline; base64 body images and external inline image URLs are not allowed in MVP. Rich Table support is spike-gated; large spreadsheets should be attachments.

### VOC Inbox

Purpose:

```text
열려 있는 VOC를 Zendesk / Intercom 스타일로 처리한다.
```

Views:

The Inbox shows 전체, 내 담당, 미분류, 높음, 미배정, and 더보기 in that order. 더보기 holds 연결 없음, 높음 · 연결 없음, and Task 없음. A selected queue from 더보기 appears alongside the five primary tabs. The `similar` tab (Similar VOC Suggested) is hidden until its predicate exists (FO ADR-0031).

A bare Inbox address opens 미분류. Search and Analytics Area links without a tab still cover all statuses. An explicit 전체 or 내 담당 selection stays in the address and in saved views, including when search or filters change.

내 담당 lists VOCs assigned directly to the signed-in Actor within the Inbox read scope. Team-only assignments are excluded. Resolved and closed VOCs remain in the queue while their assignment and ordinary Inbox visibility hold. `/vocs?view=my` lists the VOCs the caller submitted.

## Permissions

```text
- Reporter can create VOC.
- Reporter can read their own VOC, public updates, and Reporter Summary.
- Reporter cannot see raw Task Status, internal comments, priorities, dev discussion, severity, or confidence through linked work.
- Admin can read and manage VOC in workspace.
- Developer can read and manage VOC within their Managed System scope.
- Basic User cannot read Task internal comments through VOC links. Those comments are Task progress notes (`docs/adr/history/feedbackops/0049-finding-task-progress-notes.md`), not VOC Internal Comments.
```

## Cross-System Dependencies

```text
- Analytics Area from 03-core-platform.md
- Finding from 05-finding-insight-system.md
- Task Request from 06-task-project-system.md
- Entity Link from 11-entity-linking.md
- Public status separation from 10-cross-system-workflows.md
```

## Out Of Scope For MVP

```text
- Fully automatic clustering
- Cluster merge / split
- Omnichannel chat
- Help Center / Knowledge Base
- Auto-task creation
- External/customer-contact login
- affected_user field
- Per-Managed System workflow customization
```
