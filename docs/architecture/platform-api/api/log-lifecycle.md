# Log Lifecycle

Index and global rules: [03-api-contracts.md](../03-api-contracts.md). This file is the normative contract for the development project, its append-only history and the validation rounds (#1444 node c): seven reads and seven writes of menu `log-models`, including the hierarchy read (#1449). Design and decisions: the log-lifecycle design (`docs/design/features/log-lifecycle/`) §3–§5 and ADR-0117. Manual validation attachments (node c2, #1451) are included (one read, one write; see below). Node d (#1445) adds the validation request queue: [§Validation request queue](#validation-request-queue-node-d-1445). Node e (#1446) adds the Gate decision: [§Gate decision](#gate-decision-node-e-1446). The seams between the nodes (service token → claim → result → verdict → Gate) are pinned by one chain test, `apps/platform-api/src/modules/log-lifecycle/__tests__/contract-chain.integration.test.ts` (#1450 h; `-t "contract chain"`).

## Human validation records — As-built (#1808 N1/N2)

Migration 0128 stores neutral `validation_issue` records under a project and first Round, append-only occurrences, evidence references, separate issue / Round comments and field corrections. Same-workspace composite FKs enforce parent ownership down to an optional attempt/rule-result. SQL walls and limits: [database document](../../../../apps/platform-api/docs/04-database-and-migrations.md#human-validation-issues--as-built-storage--api-not-yet-1808-n1).

All fourteen surfaces belong to `log-models`, use no Context or Scope and require a human login session. Every API token (including `validation.worker`, `workspace.read` and scope-less tokens) receives `forbidden`. Reads require `platform:view` plus current workspace/project/first-Round visibility; linked occurrences also require their own Round visibility. Missing, foreign or hidden targets return `ok` + `null`, or `{ rows: [] }` for the issue list. Counts/activity exclude hidden objects. Discussion prose grants no Source access: excerpts remain exclusively behind the existing audited `excerpt` read and `lifecycle.excerpt.read`.

#### Immutable Round ownership (#2111)

A Round records `owner_model_id` and nullable `owner_software_id` from its locked project at creation. Both are immutable, independently of subsequent project SW changes. A recorded model with null SW means a model-only Round; null model means unresolved legacy ownership. Project visibility still follows its current model/SW. Round lists/details, requests, attempts, evidence (including attachment downloads), Gate history, summaries/counts and writes use the Round's recorded owner with the current knowledge object ACL. A visible project never makes a hidden historical Round visible. Queue SW labels use the recorded SW. Existing capability decisions and Source-owner checks are unchanged.

Migration 0133 leaves pre-migration owners unresolved. A spec pin identifies a model revision and a change digest, not an SW identity (multiple SWs can have the same digest); project events do not record a serialized Round-creation boundary. Neither the project's current SW nor event timestamps reliably establish the historical owner. These Rounds and their derived records are hidden from non-admin viewers. Admin with access to the project's immutable model may inspect/close the unresolved history, but cannot use it for an approving Gate decision; validation must use a newly opened Round. The migration does not guess an owner or grant additional table privileges.

Gate `approved` and `exception` require a resolved owner matching the project's current model/SW, including null equality. Otherwise the dispatch response is HTTP 200 `outcome: 'invalid'`, `fieldErrors: [{ path: ['roundId'], code: 'round_owner_unresolved' | 'round_owner_mismatch' }]`; no decision, stage change, event or audit is written. `gateAvailability.decisions` gives the same refusal reason. `rejected` remains a non-approving record under the existing rules. Close the old Round and open/validate a new Round for the current SW before approval. This preserves project editing and historical evidence without treating an old pass or exception as validation of a replacement SW.

## Reads

`POST /api/v1/menu-query`, prefix `logLifecycle.`:

| Endpoint | Params | Data |
| --- | --- | --- |
| `validationIssues` | `projectId?`, `roundId?`, `states?`, `cursor?`, `limit?` | `{ rows, nextCursor?, counts }`; rows contain id, `displayNo` (positive integer per workspace, shown as `VI-<n>`), project/first Round, corrected title, reporter/time, visible activity/time, `commentCount`, `occurrenceCount`, `roundCount`, `state` and `assigneeActorId` |
| `validationIssueDetail` | `issueId`, `cursor?`, `limit?` | `displayNo`, corrected title/body/expected/actual/repro, reporter/time, `state`, `assigneeActorId`, `lastTransition`, `stateVersion`, `allowedTransitions` and `occurrences: { rows, nextCursor? }`, or null; occurrences contain Round/optional attempt/result ids and reference-only evidence |
| `validationIssueActivity` | `issueId`, `categories?`, `cursor?`, `limit?` | issue comments, state transitions, field corrections and occurrence links in one newest-first stream; [§Merged validation issue activity](#merged-validation-issue-activity-3763b) |
| `roundDiscussion` | `roundId`, `cursor?`, `limit?` | Round comments `{ rows, nextCursor? }` or null; never issue comments |
| `issueAttachmentPreview` | `issueId`, `attachmentId`, `from`, `limit`, `encoding?`, `delimiter?`, `sheet?`, `resume?` | one window of a file of the issue (`attachmentPreviewSchema`), or null; [§File preview](#file-preview-3807-c1) |

Round comment rows are `{ id, authorActorId, body, correctsCommentId, createdAt }`. Occurrence rows are `{ id, roundId, attemptId, ruleResultId, linkerActorId, createdAt, evidence: [{ fileRef, line, fileSha256 }] }`; hidden occurrences are omitted. Detail includes `id`, `displayNo` (positive integer, shown as `VI-<n>`), `projectId`, `firstRoundId`, `title`, `body`, `expected`, `actual`, `repro`, `reporterActorId`, `createdAt` and its occurrence page. List timestamps are `createdAt` and `lastActivityAt`; comment/occurrence/Round counts are `commentCount`, `occurrenceCount`, `roundCount`.

States (#1808 H3, #3763a): `state` is the last transition's `toState`, or `reported` when there is none; `assigneeActorId` is that transition's assignee (null before the first one). Detail adds `state`, `assigneeActorId`, `lastTransition` (a transition row or null), `stateVersion` (`String(lastTransition?.seq ?? 0)`, matching `validationIssueChangeState`'s `expectedVersion`), and `allowedTransitions` (`{ toState, requirements }[]` for the calling viewer: legal targets filtered by `transitionPolicy` and `humanOnly`, with `requirements` mapping each of `reason`, `assigneeActorId`, `basisCommentId`, `occurrenceId` and `duplicateOfIssueId` to `'required' | 'optional' | 'forbidden'` from `transitionRequirements` for `seq + 1`; `[]` without `lifecycle.issue.triage`; display only — the action re-judges). The detail's last statement, after its reads and the rights lookup, re-judges the issue, the Round of each occurrence read and the last transition's citations: a hidden issue answers null, occurrences of a Round hidden meanwhile leave this page (the cursor still continues after the last row read) and hidden citations become null. `lastTransition` is a transition row: `{ id, seq, fromState, toState, reason, assigneeActorId, basisCommentId, occurrenceId, duplicateOfIssueId, actorId, createdAt }`; a cited occurrence or duplicate issue the reader cannot see now is `null`. `states` (1–9 distinct state codes) narrows the list rows and is part of the cursor binding; `counts` = `{ open, closed, byState }` covers every visible issue of the project/Round filter at the page's cutoff, ignoring `states` (Round-level counts with `roundId`). Activity ordering counts transitions. The counts feed the Gate warning of N3; nothing blocks the Gate.

Every instant these reads send (list, detail with its occurrences, Round comments and activity: `createdAt`, `lastActivityAt`, `lastTransition.createdAt`, activity `at`) is ISO 8601 in UTC with microseconds kept (`2026-12-01T00:05:00.123456Z`), so a page cursor continues from the exact row instant even when several rows share one millisecond (#3763h). Target/filter ids are UUIDs. Unknown keys, invalid values or cursors return `outcome: error`. Pages default to 50, maximum 100. Instance-scoped authenticated cursors expire after 30 minutes and bind workspace, actor, filters/target and limit. Issue lists sort visible activity/id descending; Round comments and detail occurrences sort timestamp/id ascending; the merged activity reads newest first. The first-page timestamp cutoff excludes later inserts but is not a cross-request MVCC snapshot. Every page reevaluates current ACL before counts/activity. Detail's cursor pages only its occurrences. Reads write no audit.

### Merged validation issue activity (#3763b)

`logLifecycle.validationIssueActivity` requires a human session with `platform:view`. The strict params are
`issueId` (UUID), `categories?`, `cursor?`, and `limit?` (integer, default 50, range 1–100). The response data is
`{ rows, olderCursor? }` for a visible issue or `null` if the issue is missing or hidden. Each page projects
the issue, linked Rounds and transition citations under a single final visibility check.

The first page selects the newest `limit` entries. Each page returns its rows in ascending `(createdAt, id, kind rank)`
order, with the timestamp exposed as `at`. Equal timestamps and IDs sort by comment, transition, correction,
occurrence, then attachment. Pass `olderCursor` as `cursor` to fetch the preceding page. The first-page
timestamp cutoff excludes newer writes from the walk. Authenticated cursors expire after 30 minutes and bind the
workspace, actor, issue, limit and sorted category filter. A rejected cursor returns `outcome: error` with
`message: cursor_invalid`.

The transition source reads through the existing `(issue_id, seq)` index with a top-N sort and has no dedicated
index (#3763 3763f): measured 2–2.7 ms for the transition query and a 15 ms read median at 10,000 transitions on one
issue (11.3 ms with an index), no difference at 20. Add an index when an issue passes about 1,000 transitions or the
read's p95 passes 50 ms.

Omit `categories` for all activity or supply a non-empty list of distinct categories:

| Category | Entry kinds |
| --- | --- |
| `comment` | `comment` |
| `history` | `transition`, `correction`, `occurrence` |
| `attachment` | `attachment` |

All entries contain `kind`, `id`, `at` and `actorId`.

| Kind | Additional fields |
| --- | --- |
| `comment` | `body`, `bodyRichContent` (rich document or null), `correctsCommentId` (nullable), `references` (row citations in the order written, `[]` when none) |
| `transition` | `from`, `to`, `reason`, `assigneeActorId`, `basisCommentId`, `occurrenceId`, `duplicateOfIssueId` (all except `from` and `to` are nullable). Hidden citations are null. Basis comments inherit the issue's visibility. |
| `correction` | `field`, `body`, `correctsEventId` (nullable) |
| `occurrence` | `roundId`, `attemptId` (nullable), `ruleResultId` (nullable), `evidenceCount` at the cutoff. Occurrences from hidden Rounds are omitted. |
| `attachment` | `attachmentId`, `fileName` (nullable), `sizeBytes`, `action` (`attached` or `deleted`), `reason` (nullable) |

Attachment entries (#3807 b, [ADR-0182](../../../adr/0182-person-attached-log-evidence-files.md)) come from
`log_lifecycle.validation_issue_attachment_event`: one `attached` entry per file linked by `validationIssueAttachFiles`
(`actorId` = who attached it), with the file's stored name and size. The response omits the storage key and hash.
The admin delete (#3807 h) writes a `deleted` history entry with the actor, time and deletion `reason`.
`reason` is null on `attached` entries. Every entry for an archived (deleted) file has `fileName: null`
because a name can hold personal data (ATT-04). The entries retain `sizeBytes`.

A comment's `references` (#3807 d) each contain `attachmentId`, `sha256`, `sheet` (string or null), `rowFrom`, `rowTo`,
`delimiter` (string or null) as written, plus `fileName` (the file's stored name, or null) and `deleted`. `deleted` is
true once the file is archived, and `fileName` is null by the same rule as its attachment entries.

### Actions

`POST /api/v1/menu-action`, prefix `logLifecycle.`, concurrency `none` (`version` for `validationIssueChangeState`); every write requires the existing session/CSRF checks and an `idempotencyKey` UUID:

| Action | Input | Capability | N1 command / audit event |
| --- | --- | --- | --- |
| `validationIssueRegister` | `projectId`, `firstRoundId`, `title`, `body`, `expected?`, `actual?`, `repro?` | `lifecycle.issue.contribute` | `create` / `lifecycle.validation_issue.created` |
| `validationIssueComment` | `issueId`, exactly one of plain `body` or TipTap `bodyRichContent`, `correctsCommentId?`, `references?` (row citations, see [Comment row references](#comment-row-references-3807-d)). Rich input uses surface `comment` and is normalized by the SDK comment rule `normalizeCommentDocument` (`@ap/contracts`): control characters other than TAB and LF leave both the stored document and the derived plain `body`. The secret rule applies to the derived text both before and after that step. | contribute | `commentIssue` / `lifecycle.validation_issue.commented` |
| `validationIssueCorrect` | `issueId`, `field` (title/body/expected/actual/repro), `body`, `correctsEventId?` | contribute | `correctField` / `lifecycle.validation_issue.field_corrected` |
| `validationIssueLinkOccurrence` | `issueId`, `roundId`, `attemptId?`, `ruleResultId?` | `lifecycle.issue.link` | `linkOccurrence` / `lifecycle.validation_issue.occurrence_linked` |
| `validationIssueLinkEvidence` | `occurrenceId`, `refs: [{ fileRef, line, fileSha256 }]` | link | `linkEvidence` / `lifecycle.validation_issue.evidence_linked` |
| `roundDiscussionComment` | `roundId`, `body`, `correctsCommentId?` | contribute | `commentRound` / `lifecycle.round.commented` |
| `validationIssueAttachFiles` | `issueId`, `attachmentIds` (1–10 distinct ids of the caller's unlinked uploads stored by the data-file intake) | contribute | `attachFiles` / `lifecycle.validation_issue.files_attached` |
| `validationIssueDeleteFile` | `issueId`, `attachmentId`, `reason` (see [Item attachments](#item-attachments-3807-b)) | `console:access` (workspace admin) | `deleteFile` / `lifecycle.validation_issue.file_deleted` |
| `validationIssueChangeState` | `issueId`, `toState`, `reason?`, `assigneeActorId?`, `basisCommentId?`, `occurrenceId?`, `duplicateOfIssueId?`; frame `expectedVersion` = current seq | `lifecycle.issue.triage` (+ `lifecycle.gate.decide` and an `internal_member` human for `waived`) | `changeState` / `lifecycle.validation_issue.state_changed` |

Successful action `data`: registration and Round comments return `{ id }`; issue comments and field corrections return `{ id, issueId }`; occurrence links return `{ id, issueId, added }` (`added: false` for an existing tuple); evidence links return `{ id: occurrenceId, issueId, count }`, where count is newly added references; file attaches return `{ id: issueId, issueId, count }`; a file delete returns `{ id: eventId, issueId }` (the `deleted` event). The standard menu-action envelope carries `version: null` and the replay flag. No write response contains prose or evidence locations.

The contribution declares menu permissions `lifecycle:issue-contribute` and `lifecycle:issue-link`. Both capabilities are workspace-only, non-sensitive, session-only explicit grants, with no Admin bypass or default role grant. User recipients are allowed. `lifecycle:issue-triage` (capability `lifecycle.issue.triage`, #1808 H3) has the same metadata but a User recipient is refused (supported-scope policy); `waived` also needs `lifecycle.gate.decide` (Admin bypass as for the Gate) and an `internal_member` actor; the rule lives in `transitionPolicy` only. Neither widens `lifecycle.round.manage` or Source rights. Closed Rounds accept registration and comments. Field corrections require the original reporter; comment corrections require the original author and same-target provenance. Originals remain immutable. Limits/normalization reuse `domain/validation-issue-input.ts` and `validation-issue-limits.ts`: title 200, prose 8,000, comments 4,000 characters; 20 evidence references per occurrence, all within Round samples, supplied hashes preserved. Unknown input keys and status/verdict/opinion/Gate inputs are rejected, never truncated.

The dispatcher checks parsed input targets before capability at initial authorization and again under the idempotency key lock, before receipt lookup. At either check, a hidden, foreign or missing target answers `200 not_found` with an empty action envelope. A visible target with a missing capability answers `forbidden`. After reading the version for `validationIssueChangeState`, the dispatcher checks for a fresh actor first, then reauthorizes in the same target-before-capability order. A missing fresh actor answers `forbidden`.

The Issue write locks project → Round → owner ACL and rechecks capability before writing. A target miss in the write or its storage service rolls back to the dispatcher's savepoint. The final authority check runs after rollback and takes precedence. A denied actor or ownership check answers `forbidden`. If final authority passes, the miss answers `200 not_found`.

For a fresh `validationIssueChangeState` that cites a missing, hidden or other-issue occurrence, the field check answers `200 invalid` with `occurrenceId: not_found`. A saved success still requires that occurrence to be visible on replay. If the occurrence is now hidden and final authority passes, replay answers `200 not_found`. Invalid input and failed storage provenance otherwise use their existing field errors.

Row, audit and menu receipt share one transaction. Receipts contain only ids/counts; audits contain stable ids, enum field names and counts, never title/body/comment/fileRef. Duplicate occurrence/reference links add no duplicate audit. A replay rechecks capability, ownership and current target visibility and adds no audit. The existing menu-action frame hashes workspace/action/input for the actor/key: same content returns the saved result; changed content returns the framework's `outcome: error`, `idempotency_key_reuse` (its conflict signal, not a version conflict).

The document and derived text stay in the comment row; the audit detail stays ids only.

A VF item opens its discussion on an issue through `vfItemCreateIssue` and `vfItemLinkIssue` (menu `log-model-round`, audit `lifecycle.validation_issue.vf_item_linked`): see [VF item discussion issue](#vf-item-discussion-issue-3809-d). Their target rule adds one branch: when the item, its request and Round are visible but the project is not, they answer `forbidden`, as for a visible target without the capability (the visible Round already names the project).

#### Comment field errors

The same secret guard as [Item comments](log-knowledge.md#item-comments-3808)
checks derived plain text before and after dropping control characters and
each stored document string. A refusal writes no comment, audit or
idempotency receipt. Both stored forms are append-only.

`validationIssueComment` returns these `fieldErrors` with `outcome: 'invalid'`.

| Field path | Code | Trigger |
| --- | --- | --- |
| `bodyRichContent` | `mutually_exclusive` | Both body fields were supplied. |
| `body` | `required` | Neither body field was supplied, or the plain or derived body is blank after normalization. |
| `body` | `too_long` | The normalized plain or derived body exceeds `COMMENT_BODY_MAX` (4,000 Unicode code points, line breaks included). |
| `body` | `secret_detected` | The plain or derived body matches the shared secret rule, including matches across formatted text nodes. |
| `bodyRichContent` | `secret_detected` | A string in the sanitized document matches the shared secret rule. |
| `bodyRichContent` | `disallowed_node` | The document has an invalid root or node/mark shape, uses a node or mark forbidden on the comment surface, or exceeds a document limit (node count, mark count, depth or total text bytes). |
| `bodyRichContent` | `external_image_forbidden` | An image node was supplied. |
| `bodyRichContent` | `disallowed_attr_key` | A node or mark has an attribute outside its allowlist. |
| `bodyRichContent` | `missing_required_attr` | A required attribute such as a link's `href` is absent. |
| `bodyRichContent` | `invalid_attr_value` | An attribute value fails its schema, including an over-length value such as a link `href` (2,048) or a code block `language` (32 UTF-16 code units). |
| `bodyRichContent` | `malformed` | A stored string contains NUL or an unpaired UTF-16 surrogate. |
| `body` | `malformed` | The supplied plain body is not a string. |
| `issueId` | `malformed` | The issue ID is absent or is not a UUID. |
| `correctsCommentId` | `malformed` | The supplied non-null correction ID is not a UUID. |
| `correctsCommentId` | `not_found` | The correction ID does not identify a comment on the same issue in the workspace. |
| `references`, `references.<i>…` | see below | A row citation is refused ([Comment row references](#comment-row-references-3807-d)). |
| Unexpected input key | `unexpected_field` | The menu dispatcher received an input key outside the action's declared keys. |

#### Comment row references (#3807 d)

`references` (absent = none) cites row ranges of the issue's own data files beside either body. Each citation is
`{ attachmentId, sha256, sheet, rowFrom, rowTo, delimiter }`: a spreadsheet citation names its `sheet` and has a null
`delimiter`, a text citation names the `delimiter` its preview used (`comma`, `tab` or `none`, the preview contract's
`ATTACHMENT_PREVIEW_DELIMITERS`) and has a null `sheet`. Rows are source rows (1-based, header row counted), inclusive.
The limits are `ROW_REFERENCE_LIMITS` (`@ap/contract-schemas/row-reference`, shared with the [지식 Item comment](log-knowledge.md#item-comment-row-references-3808-f)): at most 10 citations, at most 1,000 rows
each; the sheet bound is the preview's `ATTACHMENT_PREVIEW_SHEET_NAME_MAX` (128 code points). Sheet names and row
bounds are not re-read from the file. The citations are stored with the comment in one transaction, in the order given;
a correction carries its own and the corrected comment's stay unchanged. The audit detail does not change (ids only).
Any refusal writes no comment. `fieldErrors` with `outcome: 'invalid'`:

| Field path | Code | Trigger |
| --- | --- | --- |
| `references` | `too_many` | More than 10 citations. |
| `references`, `references.<i>`, `references.<i>.<field>` | `malformed` | Not a list, not an object, an unknown key, a missing field, an id that is not a UUID, a hash that is not 64 lowercase hex, an empty sheet, a sheet with a control character or a lone surrogate, a delimiter outside the preview's set, or a row that is not an integer from 1 to 2,147,483,647. |
| `references.<i>.sheet` | `too_long` | The sheet name exceeds 128 code points. |
| `references.<i>.delimiter` | `forbidden` | Both `sheet` and `delimiter` are set. |
| `references.<i>.delimiter` | `required` | Neither `sheet` nor `delimiter` is set. |
| `references.<i>.rowTo` | `before_row_from` | `rowTo` is less than `rowFrom`. |
| `references.<i>.rowTo` | `too_many_rows` | The range spans more than 1,000 rows. |
| `references.<i>.attachmentId` | `not_found` | A citation requires an active file with an `attached` entry on this issue. Archived files, another issue's or workspace's files, unlinked uploads and unknown ids all receive this error. |
| `references.<i>.sha256` | `mismatch` | The hash differs from the file's stored hash. |

#### Item attachments (#3807 b)

`validationIssueAttachFiles` links person-attached log files to a visible issue ([ADR-0182](../../../adr/0182-person-attached-log-evidence-files.md)). It takes the gate of `validationIssueComment`; a hidden, foreign or unknown issue is `200 not_found` (`MenuActionNotFoundError`, empty envelope) and nothing links. The link guard is the Attachments module's (`linkAttachments`, parent kind `validation_issue`): each id must be an unlinked, non-archived upload of the caller stored by the data-file intake (`intake_profile = 'data-file'`, [Attachments](attachments.md)). One call links every file and writes one `attached` event per file, or links nothing. Its `fieldErrors` with `outcome: 'invalid'`:

| Field path | Code | Trigger |
| --- | --- | --- |
| `attachmentIds` | `required` | The list is empty. |
| `attachmentIds` | `too_many` | More than 10 ids. |
| `attachmentIds` | `duplicate` | The same id twice (case-insensitive). |
| `attachmentIds.<i>` | `malformed` | The id is not a UUID. |
| `attachmentIds.<i>` | `invalid` | The id is unknown, another actor's upload, already linked, archived or was not stored by the data-file intake; the whole call rolls back. |

A linked file is downloaded through `GET /attachments/:id/download` by any actor who may read the issue ([Attachments](attachments.md)); each download writes one `attachment_read` audit row first (attachment id, issue id, `via`, actor; never the filename).

`validationIssueDeleteFile` (#3807 h) deletes one file of a visible issue. Only a workspace admin (`console:access`, the judgment of the other admin-only lifecycle actions) may; the uploader and every other holder of the comment right get `forbidden`, and every token is refused before any statement. A hidden, foreign or unknown issue, and a file that is not an active file of this issue (unknown, another issue's, an unlinked upload, already deleted), are `200 not_found` (`MenuActionNotFoundError`, empty envelope) and write nothing: a second delete of the same file writes no second event. One transaction under the issue's project lock (so it serialises with a comment citing the file) archives the attachment row, requests the erase of its bytes, writes the `deleted` event with the actor and the reason and the audit `lifecycle.validation_issue.file_deleted` with `{ attachmentId, eventId }` only (never the reason or the file name). From then on the file is not downloadable or previewable (`404`, an archived row), a new citation of it is `references.<i>.attachmentId: not_found`, and the activity shows the `deleted` entry with its reason and no name on either entry. The hourly attachments purge deletes the object later and keeps the row ([Attachments](attachments.md)); nothing is detached ([ADR-0182](../../../adr/0182-person-attached-log-evidence-files.md)). Every issue reader sees the reason, so it must keep the file's name and personal data out; the screen shows that hint. Its `fieldErrors` with `outcome: 'invalid'`:

| Field path | Code | Trigger |
| --- | --- | --- |
| `reason` | `required` | Blank after control characters other than TAB and LF are dropped and the text is trimmed. |
| `reason` | `too_long` | Over `VALIDATION_ISSUE_FILE_DELETE_REASON_MAX` (500 Unicode code points, the event table's check). |
| `reason` | `secret_detected` | The shared secret rule matches. |
| `reason` | `contains_email` | The reason holds an e-mail address (`local@domain.tld`; an address whose domain has no dot is not caught). |
| `reason` | `contains_file_name` | The reason holds the file's stored name, with or without its last extension, in any letter case or Unicode normal form, also inside another word (so a Korean particle after the name is caught, and a stem such as `data` refuses «wrong data»); a name or stem shorter than 2 code points is not looked for. Judged after the file is found. |

No other personal data (a person's name, a phone number) is detected; it stays the admin's care.

#### File preview (#3807 c1)

`logLifecycle.issueAttachmentPreview` reads one window of a linked text file or XLSX worksheet on the server (no route of its own: the Attachments preview, ATT-14). It takes the gate of the other issue reads (human session, `platform:view`). Params are the contract's `attachmentPreviewRequestSchema` (`attachmentId`, `from`, `limit` 1–500, `encoding?` `utf-8` | `cp949` | `utf-8-bom`, `delimiter?` `comma` | `tab` | `none`, `sheet?`, `resume?`) plus `issueId`; both ids must be UUIDs. Any other key or value is `outcome: error`.

| Case | Answer |
| --- | --- |
| A text file (`.csv`, `.tsv`, `.txt`, `.log`) linked to this issue, readable by the actor | `ok`, `data` = the text arm of `attachmentPreviewSchema`, parsed before it leaves |
| Unknown file or issue, an unlinked upload, a file of another issue or workspace, a deleted (archived) file | `ok`, `data: null`, `message: 'preview.not_found'` (a missing target reads as on every lifecycle read; the message is the contract's code); nothing is written |
| The actor may not read the issue (the download rule of the same file, `issueAttachmentParent`) | the same not-found answer: a hidden issue is a missing one (LLC-14); nothing is written. Download answers this file 403 |
| The bytes are gone from storage (a stale row) | the same not-found answer, after the read gate: its one audit row remains |
| A readable linked `.xlsx` with a previewable worksheet | `ok`, `data` = the sheet arm of `attachmentPreviewSchema`, parsed before it leaves |
| The requested XLSX sheet name is absent from the workbook | `ok`, `data: null`, `message: 'preview.not_found'` |
| The XLSX exceeds the data-file compressed ceiling (64 MiB), the counted inflate ceiling (256 MiB per ZIP entry or 512 MiB across the archive), the 1 Mi UTF-16 unit XML token ceiling, the ZIP directory limits (4,096 records or 1 MiB of name bytes), the 320 MiB combined temporary write budget, or the [contract's sheet-list maximum](../../../../packages/sdk/contract-schemas/src/attachment-preview.ts) | `too_large`, `message: 'preview.too_large'`. The compressed size is checked before inflation and the sheet count is checked from the workbook metadata before opening any sheet |
| An XLSX cannot be read as a workbook, the previewed sheet nests XML elements deeper than 256, has overlapping ZIP ranges or invalid ZIP offsets or names, or the selected tab has no worksheet data format | `error`, `message: 'preview.unsupported'` |
| A csv record over 4 MiB, as the window's first record | `too_large`, `message: 'preview.too_large'` |
| A quote that never closes (parse error), as the window's first record | `error`, `message: 'preview.unsupported'`; `delimiter: 'none'` reads the file as lines |
| Either of the two after rows of the window | the rows before it, `nextFrom` = its first line; that next window answers the refusal |
| The 10 s preview read budget expired | `timeout`, `message: 'preview.timeout'` |
| The object store was unavailable when opening a read | HTTP 502 with `code` and `message` both `'storage.unavailable'` |

The order is fixed: the file must be linked to the issue and the issue readable (else not found, nothing written), then the read gate judges the actor and writes one `attachment_read` audit row with `via: 'preview'` and the requested window `{ from, limit }` (never the filename, a sheet name or a cell), then the bytes are read. A failed audit fails the preview without reading a byte.

One 10 s budget starts at preview entry. For text it covers opening each storage read, probing the continuation boundary, and parsing the window, including any fallback from the start. For XLSX it also covers waiting for one of the two per-process slots and opening storage. Expiry or client disconnect cancels storage I/O and closes the open stream.

When a text response includes `resume`, send it back unchanged with `from: nextFrom` and the same encoding and delimiter settings. The server checks access and records the requested window before reading bytes for every request. It verifies the token against the file and parser settings, confirms the line break in storage, and starts the stream at the signed record boundary. If the verified checkpoint cannot be used to seek, the server reads from byte zero with the signed encoding and delimiter. An absent or invalid continuation reads from the start and skips to `from`. The token is signed with `ATTACHMENT_PREVIEW_RESUME_KEY` (at least 32 characters, never an IdP credential); without it each process uses a random key, so a token from another instance or from before a restart takes that from-start read. A `nextFrom` of `null` marks the end. Sheet responses omit `resume`.

Encoding: a UTF-8 BOM is `utf-8-bom`; otherwise the first 64 KiB that are strict UTF-8 are `utf-8`; anything else is `cp949`; `encoding` overrides the detection and the answer names the encoding used. `encodingReplaced` is true when a row of the window holds a replacement character. Delimiter: `.csv` defaults to `comma` and `.tsv` to `tab`. For `.txt` and `.log`, the first 64 KiB give `tab` when the sample contains at least two lines and all sampled lines have the same positive tab count (up to the first five complete nonblank lines). Otherwise use `none` (one cell per line, no quoting). An explicit `delimiter` overrides the default. A row's `row` is the first physical line of its record, counting from 1 with the header and empty lines (an empty line is a row with one empty cell); it is the same in every window. `from` starts the window at the first record that begins on or after that line. `nextFrom` is the first line of the next record, `null` at the end. Line breaks are `\r\n`, `\n` and `\r`, each one line inside quotes as outside, so a row has the same number with and without a delimiter. Once a window holds `limit` rows, at most 64 Ki more characters are read to find where the next record starts. Caps: 200 columns and 2 000 characters per cell (cut, `truncated.columns` / `truncated.cells`); a window ends early once its cells pass 2 000 000 characters, and `nextFrom` continues from there, so a window may hold fewer than `limit` rows. Reading stops once the record after the window is seen: rows 1–500 of a 64 MiB csv read 192 KiB of it (measured, `preview-text.test.ts`).

For XLSX, `sheets` contains every tab in workbook order. The preview selects the first tab by default or the exact name in `sheet`. Rows keep their one-based worksheet indices, so `from` and `nextFrom` can span gaps. Empty cells before a row's last cell appear as empty strings. Shared and inline strings resolve to their text. Other cells return their stored text, including serial numbers for dates stored as numbers and a formula's cached value if present. Worksheet answers carry `encoding: null`, `delimiter: null`, and `encodingReplaced: false`. The same row, column, cell, window character and time caps apply.

#### Issue states (#1808 H3)

Codes: `reported` (implicit initial), `investigating`, `fix_requested` (defect confirmed), `vendor_inquiry`, `on_hold` — open; `fix_verified`, `by_design`, `waived`, `dismissed` — closed. Legal moves (`domain/validation-issue-states.ts`, guard trigger `validation_issue_transition_guard`): `reported → investigating | dismissed`; `investigating → fix_requested | vendor_inquiry | on_hold | by_design | waived | dismissed`; `fix_requested → investigating | vendor_inquiry | on_hold | waived | fix_verified`; `vendor_inquiry → investigating | fix_requested | on_hold | by_design | waived`; `on_hold → investigating`; `fix_verified → investigating` (a person reopens on recurrence). `by_design`, `waived` and `dismissed` are terminal; a recurrence there adds occurrences only.

Required inputs: `assigneeActorId` (an actor of the workspace, self allowed) on every move except `reported → dismissed`; `reason` (plain text ≤ 4,000, secret patterns refused) on every move except the first `reported → investigating`; `basisCommentId` (a thread comment of the same issue) for `on_hold`, `waived`, and `by_design` from `vendor_inquiry` (the vendor's answer recorded by the assignee); `occurrenceId` only and always for `fix_verified`: an occurrence of this issue in a visible Round created after the issue entered `fix_requested`; `duplicateOfIssueId` optional and only with `dismissed`: another visible issue of the same project. Field errors: `toState/illegal_transition`, `<field>/required`, `<field>/not_allowed`, `assigneeActorId|basisCommentId|occurrenceId|duplicateOfIssueId/not_found`, `occurrenceId/round_too_early`, `duplicateOfIssueId/self`, `duplicateOfIssueId/other_project`.

Concurrency is the frame's `version`: `expectedVersion` is the issue's last `seq` as a string (`"0"` before the first transition); a stale one answers `conflict` with the current version, ABA included. `data` = `{ id, issueId, seq, state }`, `version` = the new seq. The unique `(issue_id, seq)` and the project lock judge concurrent writers. Audit detail is `{ transitionId, seq, fromState, toState }`, never the reason or comment text. The server never reads a rule result, verdict, opinion or Gate to judge a move and never moves a state on a PASS or a FAIL. Closed Rounds accept transitions. Every token is refused before any statement.

No severity, revalidation or external hand-off action is implemented; files are attached by `validationIssueAttachFiles` and deleted by `validationIssueDeleteFile` (above), never detached. These records never change machine results, verdicts, opinions, Gate, sample sets or comparisons; those decisions never consult human records. The owning [design](../../../design/features/log-lifecycle/validation-issues-discussion.md) records the later-node gates.

## Transport and permission

- Owning menu id `log-models` (`LOG_MODELS_MENU_ID`, manifest in `menus/log-dev/log-models`). Reads: `permission: 'platform:view'`, `requiresScope: false`, `context: {}`, `mergeTimeDomain: false`; every active workspace session may read; the workspace is the session actor's and no param names it.
- A bad param is an `error` outcome (HTTP 200, `data: null`, `message`), never an empty page. The outcome set has no `not_found`: an unknown or other-workspace id answers `ok` with `data: null` (the list reads answer an empty page); hierarchy paths use the explicit `{ failure: 'deleted' }` data described below.
- Writes: `POST /api/v1/menu-action`, `requiresScope: false`. Project actions declare menu permission `lifecycle:project-manage` (capability `lifecycle.project.manage`), round actions `lifecycle:round-manage` (`lifecycle.round.manage`). Both capabilities are workspace-scoped, non-sensitive, `adminModuleBypass: 'always'`, refused for a User recipient (supported-scope policy). Developers receive them by request.
- Refusals use the dispatch envelope: HTTP 200 `{ outcome: 'invalid', fieldErrors: [{ path, code }] }`; `outcome: 'conflict'` is only an `expectedVersion` mismatch (`version` = the current one); a missing or other-workspace target of a versioned action is `not_found`; creates replay by `idempotencyKey`.
- Every menu action receives the dispatcher's pre-commit authority judgment as the last statement of its write transaction: after every lock, foreign-key or unique-index wait and after the idempotency record, the dispatcher checks token validity, re-reads the actor's role on the transaction, and runs `authorizeAtCommit ?? authorize` ([checklist step 9](../../../integration/real-server-checklist.md#menuaction-판정-순서)). Actions whose post-write judgment differs from `authorize` (such as target visibility reads or distinct refusal codes) declare `authorizeAtCommit`. A right lost during the call answers `forbidden` (a revoked token: HTTP 401 `auth.token_invalid`) and nothing is written, no idempotency record either. Any handler refusal of an actor who lost the right is `forbidden` too, a refusal from a unique-index conflict included: every write runs inside a savepoint, and after a database error the dispatcher rolls back to it and judges before answering. An actor who keeps the right gets the original refusal.

## Reads

| Endpoint id | Params | Data |
| --- | --- | --- |
| `logLifecycle.hierarchy` | discriminated `op`, see [Hierarchy](#hierarchy-1449) | `HierarchyPage`, ancestor nodes, or `{ failure: 'deleted' }` |
| `logLifecycle.models` | `q`, `page`, `pageSize`, `sorting`, `filters`, `includeClosedProjects?` | `{ rows: ModelRow[], total }` |
| `logLifecycle.projectDetail` | `projectId` (uuid) | `ProjectDetail` or `null` |
| `logLifecycle.projectEvents` | `projectId`, `page`, `pageSize` (offset page, 50 default, 200 max) | `{ rows: EventRow[], total }`, newest first (`seq desc`) |
| `logLifecycle.rounds` | `projectId` | `{ rows: RoundSummary[] }`, `seq desc` |
| `logLifecycle.roundDetail` | `roundId` | `RoundDetail` (with `evidenceRefs`, see [Evidence locations](#evidence-locations-1474-x-h)) or `null` |
| `logLifecycle.roundEvidence` | `roundId` | `{ rows: [{ id, name, sizeBytes, mimeType, uploadedByActorId, linkedAt }] }` or `null` (see Manual validation attachment) |

`models`: the base rows are the knowledge models (`knowledge.equipment_model`, read directly: see 02 §Log Lifecycle), so a model without a project is a row with `project: null`. Row: `{ id, code, name, active, version, vendorId, vendorName, processes[{id,name}], createdAt, updatedAt, validation, pendingRequests, gateDecision, project }` with `project: null | { projectId, stage, kind, ownerActorId, latestRound: { id, seq, status } | null }`. `project` is the model's OPEN project (not `completed`, not `cancelled`). Sort ids: those of `logKnowledge.models` plus `stage` and `projectActivity` (`code, name, vendorName, active, softwareCount, stage, createdAt, updatedAt, projectActivity`); same `q` / page / sorting rules as [log-knowledge.md §Common params](log-knowledge.md). `updatedAt` remains the knowledge model record's edit time. `projectActivity` orders by the newest visible write timestamp of the selected development project (project writes/events, equipment materials, visible Rounds and their manual evidence/refs/comments/received logs/result sends, execution requests/attempts/opinions/diagnostics, VF snapshots, VF item decisions, VF follow-up creation and cancellation, visible VF item-issue links, Gate decisions, and visible validation issues and their occurrences/evidence/comments/corrections/transitions/files; reads do not count; hidden Rounds or restricted software events are excluded), with nulls last and deterministic tie-breaking by model code (`code_key`), then `id`. VF follow-up worker state transitions that carry no transition timestamp — worker claim, lease expiry/requeue, failure, and completion of an apply or unchanged remerge — do not advance `projectActivity` (a remerge that publishes a new VF snapshot still counts through `vf_review_snapshot.recorded_at`; see [backlog](../../../../.planning/backlog.md)). Both explicit `code` sorts and `projectActivity` tie-breakers compare the normalized `code_key`, settling equal keys by `id` ascending. The `id` suffix gives an unchanging result set a total order so offset pages stay steady without repeats or skips while underlying rows and access grants remain unchanged; intervening writes or grant changes between page reads can still shift rows across offset pages. Other consumers omit `projectActivity` and keep the default `code` order. Filter fields (ADR-0105): `active`, `id`, `vendorId`, `processes` as in `logKnowledge.models`, and `stage` (ops `in`, `notIn`, `isEmpty`, `isNotEmpty`; values the stage set `registered|kickoff|alpha|beta|completed|cancelled`; rows show only the open project, so `completed`/`cancelled` match nothing under `in`): `isEmpty` = the model has no open project, `notIn` excludes models without one (ADR-0105). Node f (#1447) adds `validation` (`none|queued|claimed|pass|fail|incomplete`; ops `in`, `notIn`), `pendingRequests` (all queued/claimed requests across the open project's Rounds), and `gateDecision` (newest human decision of the latest Round or null). Both model and Round lists use one validation projection: the newest request's `queued`/`claimed` state takes precedence; otherwise use the latest `succeeded` attempt ordered by `ended_at`, `started_at`, then id (all descending), or `none`. This is the same decisive attempt as the Gate; cancelling an unstarted request does not erase its predecessor's verdict. These are separate axes; a Gate decision never changes validation. For A2, `includeClosedProjects: true` opts into a display projection: prefer the open project, otherwise the newest closed project by `created_at desc, id desc`. The default remains open-only for existing consumers. Round projections and pending counts include only Rounds visible by their immutable owner; latest Round means latest visible Round in these read summaries. Under this opt-in, stage filters also match completed/cancelled projects; null means the model has never had a project. Creating a new development project still follows the unchanged one-open-project rule.

`ProjectDetail`: `{ id, modelId, model: { code, name, vendorName } | null, softwareId, softwareLabel, kind, stage, owner: { id, displayName }, targetDate, nextStages[], reopenTo, openRound: { id, seq } | null, version, createdBy, createdAt, updatedBy, updatedAt }`. `nextStages` lists the legal `projectSetStage` target stages from `stage` (`canSetStage`; never `completed`), not immediate write eligibility — the write still enforces action preconditions (see [§Stage transitions](#stage-transitions), including refusing a forward move with `toStage: open_round_exists` while a Round is open at the current stage). It includes `kickoff` while `registered`, while the management drawer omits the manual kickoff move because registration starts through `projectCreate` with `kickoff`, and existing registered projects can start from the workspace; `reopenTo` is where `projectReopen` would put the project (`null` = not reopenable). Node e adds `gateTarget` (the one stage the Gate may take the project to: the next step forward, `null` from `completed` and `cancelled`) and `gate: { latest, decidedOnLatestRound, decisionCount }` (`latest` = the newest Gate decision of any Round without its `basis`, `null` when the Gate never decided).

`EventRow`: `{ id, seq, kind, actor: { id, displayName }, at, before, after, reason }`. `seq` is the 1-based ordinal of an event in the caller’s visible project history, assigned oldest first after visibility filtering and before offset pagination. Rows, ordinals and `total` use one visibility evaluation as of the query’s statement time. A page past the end has empty `rows` and retains the visible `total`. A hidden or unknown project returns `{ rows: [], total: 0 }`. Ordinals can change when access changes. Use `id` for event identity. A `result_sent` event is included only when its Round is visible to the caller.

`RoundSummary`: `{ id, projectId, seq, stage, status, sampleCount, validation, gateDecision, sampleManifestDigest, specPin, note, version, createdBy, createdAt, closedBy, closedAt }`. `RoundDetail` adds nullable `ownerModelId` and `ownerSoftwareId` and omits the list-only `sampleCount`, `validation` and `gateDecision`, and adds `sampleSet: { files: [{ fileRef, order, sha256 }] (by `order`), sourceOwner }` and `gateDecisions[]` (the Gate history, see [§Gate decision](#gate-decision-node-e-1446)); request/attempt sections are read through the existing paged `requests` and `requestDetail` endpoints. Node f adds `gateAvailability` (below). `specPin` is `{ revisionId, changeSetDigest }` or `null` (shown as 미고정: the model had no published revision when the round opened).

### Hierarchy (#1449)

`logLifecycle.hierarchy` is a read-only projection for the `log-models` sidebar (`platform:view`, `requiresScope: false`, no Context). The session actor supplies the workspace; there is no workspace parameter. It reads the existing knowledge catalogs and open lifecycle projects without writes, new capabilities, grants or migrations.

- `op: 'children'`: optional `parentId` (null/omitted = vendors), `cursor`, `limit`.
- `op: 'ancestors'`: required `nodeId`; no paging parameters. Returns root through immediate parent, excluding the requested node.
- `op: 'search'`: required `query` (trimmed, 1–200 characters), optional `cursor`, `limit`. Case-insensitive literal label substring on all four kinds.

Unknown keys and keys of another operation are errors. `limit` is a positive safe integer, default 50, clamped to 200. Pages are `{ nodes, nextCursor? }`, in stable path-ID order (C collation); no count is promised. The opaque AES-GCM cursor authenticates the workspace, actor, operation, parent/search and clamped limit, expires after 30 minutes, and is valid only in the same server instance. Invalid, tampered, expired or replayed cursors return `outcome: error`, `message: cursor_invalid`.

Node: `{ id, parentId, kind, label, hasChildren, target }`. Kinds are `vendor`, `process`, `model`, `software`. IDs encode object UUIDs along their placement: `v/<vendor>/p/<process>/m/<model>/s/<software>` (prefixes for earlier levels). A model in multiple processes has one path per process; unassigned models use the per-vendor `p/none` node labeled `미분류`. Process nodes exist only for actual model placements. `hasChildren` is exact, including empty vendors/models and software leaves. As with the model list's unfiltered default, inactive catalog records remain visible. IDs remain stable on rename; subsequent reads return the new label. An unknown, moved or foreign-workspace path returns `{ failure: 'deleted' }`, which the menu Source turns into `HierarchyFailure('deleted')`. Authorization remains the dispatch engine's explicit `forbidden` outcome, mapped by the Source; ordinary read failures map to `error`.

Vendor targets open `log-models` with `{ vendorId }`; process targets use `{ vendorId, processId }` (the synthetic unassigned process uses the explicit `none` sentinel, projected to the existing `processes isEmpty` condition). Model and SW targets open the model's open `log-model-project` with params `{ projectId }` and page `{ node }`, where `node` is the selected object's full placement ID: `v/<vendor>/p/<process|none>/m/<model>[/s/<software>]`. The project and Round manifests both declare `node`; navigation to a Round within that project preserves it. Without an open project, both kinds target `log-models` with `{ vendorId, processId, modelId }`. Only the model-list screen's own `models` read projects `modelId` to the existing `id in` condition and `processId=none` to `processes isEmpty`; registration pickers remain independent. The menu's synchronous `currentNodeId` validates the object-only node grammar for hidden project/Round routes, or derives the full path from the list's three keys. No labels, ancestor expansion or search text enters target URLs. The body tables are unchanged. Bare project/Round deep links without `node` remain unmarked pending an SDK route-resolution seam; see [backlog](../../../../.planning/backlog.md).

### Request visibility and validation

Lifecycle object reads filter by the session workspace and object access.
Foreign and invisible IDs use the same result as missing IDs: `ok` with
null detail or an empty page for list reads. Hierarchy paths use their
documented deleted-path result. Reads with unknown parameter keys answer
`error`. Actions with unknown input keys report `unexpected_field`.

## Writes

| Action | `input` | Concurrency |
| --- | --- | --- |
| `logLifecycle.projectCreate` | `modelId`, `softwareId?`, `kind` (`new`\|`redevelopment`), `ownerActorId`, `targetDate?` (`YYYY-MM-DD`), `kickoff?: { reason }` (required, trimmed, 1–2,000 characters, strict object) | none (`idempotencyKey`) |
| `logLifecycle.projectSetStage` | `id`, `toStage`, `reason?` (required for `cancelled`) | `expectedVersion` |
| `logLifecycle.projectReopen` | `id`, `reason` | `expectedVersion` |
| `logLifecycle.projectUpdate` | `id`, `ownerActorId?`, `targetDate?` (null clears), `softwareId?` (null clears) | `expectedVersion` |
| `logLifecycle.roundOpen` | `projectId`, `sampleSet` or `logUploads`, `note?`, `expectedStage?`, `expectedRoundSeq?` ([#3933](#received-round-logs-3933)) | none (`idempotencyKey`) |
| `logLifecycle.roundClose` | `id` | `expectedVersion` |
| `logLifecycle.roundResultSend` | `roundId` (UUID), `recipient` (1–200 characters after trimming) | none (`idempotencyKey`) |
| `logLifecycle.roundEvidenceAttach` | `roundId`, `attachmentIds` (1–20, unique uuids) | none (`idempotencyKey`) |

`roundOpen` has no `specPin` input: the server computes it (below). Unknown input keys are `unexpected_field`.

Project writes commit row changes, development events and audit rows in one transaction. A save that changes nothing answers `ok` with the current version and writes nothing. Round writes write the audit row. Opening with received logs also writes the `round_logs_opened` development event.

`projectCreate` returns `data: { projectId, version }`. Plain creation leaves the project at `registered` with version `"1"`. The registration wizard sends `kickoff: { reason }` («등록 시작» or «Registration start»), so creation and the move to `kickoff` commit together and the receipt carries version `"2"`. The move records the same event and audit as `projectSetStage`. The reason is stored on the event and the stage audit records `{ from, to }`. A replay with the same key and input returns the saved receipt without appending history.

### Record a Round result send (#3933)

`logLifecycle.roundResultSend` requires a session with `lifecycle.round.manage` (menu permission `lifecycle:round-manage`). Missing, hidden and foreign Rounds answer `not_found`. A visible Round without the right and any API token answer `forbidden`. An open or closed Round can record a send unless its project is cancelled (`invalid`, `roundId: project_cancelled`). Recipient errors use `invalid` with `recipient: required`, `too_long`, `malformed` (control characters or unsafe text) or `secret_detected`.

An `ok` answer returns `data: { roundId, eventId }` and `version: null`. A new key appends one `result_sent` event. An identical frame replay rechecks Round visibility and returns the saved receipt with `replayed: true`. The event, audit and receipt commit together under the project then Round lock order. The event stores `after: { roundId, recipient, summaryRef: { attemptId, verdict, gateDecisionId, verdictRevision } }` and the rollback visibility field described in [History and sequence allocation](#history-and-sequence-allocation). References are nullable. The attempt is the newest by start time then ID, the Gate decision is the newest by recording time then ID, and the VF revision follows the workspace snapshot selection. No summary text is stored. The audit row `lifecycle.round.result_sent` (subject `validation_round`, action `update`) carries only `{ projectId, eventId }` in its detail.

### History and sequence allocation

`round_logs_opened`, `round_log_file_deleted` and `result_sent` store the Round's pinned software ID in `after.softwareId` when present so the rollback reader can apply software access before paging and counting. The current history response omits this field for those kinds.

On writes to an existing project, lock the project row `FOR UPDATE` before
allocating the next event or Round sequence as `max + 1`. A new project's
first event uses the project inserted in that transaction. The lock keeps
parallel writes from allocating the same number. A trigger protects
`development_event` from UPDATE and DELETE, and the app role has neither
grant.

### Manual validation attachment (#1451, design D6)

Manual validation records are Core attachments linked to a Round with parent kind `validation_round` (no new table; the parent seam is in [attachments.md](attachments.md)). The caller first uploads with `POST /attachments`, then calls `roundEvidenceAttach { roundId, attachmentIds }`. Right: `lifecycle.round.manage` (menu permission `lifecycle:round-manage`, like `roundOpen`/`roundClose`). The Round must be `open` (`roundId: illegal_transition` on a closed one, `roundId: not_found` for an unknown or other-workspace id). Each attachment must be an unlinked, non-archived upload of the caller; any miss is `attachmentIds.<i>: invalid` and the whole call rolls back (one transaction with the audit row); `attachmentIds` is `required` when empty, `too_many` above 20 (start value), `duplicate` on a repeated id. The audit row `lifecycle.round.evidence_attached` (subject `validation_round`, action `update`) carries `{ projectId, seq, count }` and no filename or key.

The action links files through the Attachments barrel. Each attached file also gets an Entity Link `manual_validation_attachment → validation_round` (`evidence_of`, `managed_system_id` NULL, `internal_only`; [ADR-0123](../../../adr/0123-entity-links-extend-to-targets-without-managed-system.md), contract [06](../06-entity-linking-contract.md#links-without-a-managed-system-adr-0123)). The injected Entity Link port writes the link row and its `entity_link.created` audit in the same transaction as the attach and its `evidence_attached` audit, so a failed link write rolls the attach back. Both ends are judged by their owning module's read permission; the link is command-only (not creatable, listed or detachable through `/entity-links`). Gate read port: `readRoundEvidenceLinks(deps, actor, roundId)` (log-lifecycle barrel) returns the Round's links, oldest first, with the Round's own visibility (`platform:view`, Round in the actor's workspace) or `null`; it carries no Gate logic (#1446).

Read: `logLifecycle.roundEvidence { roundId }` (right `platform:view`) answers `{ rows: [{ id, name, sizeBytes, mimeType, uploadedByActorId, linkedAt }] }` ordered by `linkedAt`, or `data: null` for an unknown or other-workspace Round. This is the complete file projection. Keep internal fields such as `sha256` off this response until the contract exposes them. The bytes come from `GET /attachments/:id/download`, allowed under the Round's own visibility (`platform:view`, Round in the actor's workspace). There is no detach action in v0.30.0.

### Evidence locations (#1474 X-h)

A body-free pointer to a place in a log file (`fileRef`, `line`, `fileSha256`, optional `note` ≤ 500) handed to a Round by the log explorer (`logExplorer.evidenceHandoff`, next PR). Not an attachment (those stay manual files, [above](#manual-validation-attachment-1451-design-d6)) and not an Entity Link: a location is a pointer, the Round owns the table `log_lifecycle.round_evidence_ref` (lead decision 2026-11-08). The receiver is a **service function**, not a menu action: the log-lifecycle barrel exports `roundEvidenceRefIntake({ checkService })` → `{ attach(tx, actor, { roundId, refs, origin }), canAttach(tx, actor) }`; the explorer calls `attach` inside its own transaction, so a refusal rolls the whole handoff back.

- **Input.** `roundId`; `refs[]` (1–100, `{ fileRef, line, fileSha256, note?, sourceResolved }`, strict; the shape is judged again here, the caller is not trusted; the same `(fileRef, line, fileSha256)` twice is `refs.<i>: duplicate`; the hash is lower-cased); `origin: { kind: 'log_explorer', id }` (the investigation id). `sourceResolved=false` is the explorer's Source read result (the original is gone); the Round has no Source.
- **Right.** `lifecycle.round.manage`, judged inside like the round actions. A service can throw only `MenuActionInvalidError`, so a denied right is `target: forbidden` (`canAttach` lets the sender pre-check in its own `authorize`). Round in the actor's workspace and `open`: `target.roundId: not_found` (unknown or other workspace), `target.roundId: round_closed`.
- **Sample set.** Each `fileRef` must be in the Round's `sample_set.files`: `refs.<i>.fileRef: not_in_sample_set`. Nothing is written when any pointer fails.
- **Status, decided by the Round.** `sourceResolved=false` → `unresolved`; else `fileSha256` ≠ that file's `sample_set` sha256 → `hash_mismatch`; else `match`. Nothing is rewritten into a "real" evidence.
- **Result.** `{ attached, alreadyAttached, byStatus: { match, hash_mismatch, unresolved } }`. A pointer already stored for the Round (same triple) is counted in `alreadyAttached` and not written again (`ON CONFLICT DO NOTHING`; a repeated handoff is harmless and keeps its first status and note); `byStatus` counts the newly attached ones. One Round holds at most 1000 pointers: `refs: round_full`.
- **Storage.** `round_evidence_ref` (migration 0116): `workspace_id`, `round_id` (composite FK to the Round), `seq` (1..n per Round, gapless, allocated under the Round row lock), `file_ref`, `line` (`bigint`, read as a number; any positive safe integer), `file_sha256`, `note?`, `status` (`match` · `hash_mismatch` · `unresolved`), `origin_kind` (`log_explorer`), `origin_id`, `handed_off_by`, `at`; unique `(workspace_id, round_id, file_ref, line, file_sha256)`. Append-only: `platform_app` holds SELECT and INSERT only and a trigger refuses UPDATE and DELETE for every role.
- **Audit.** `lifecycle.round.evidence_ref_attached` (subject `validation_round`, action `update`), only when `attached > 0`; detail (strict) `{ projectId, seq, attached, alreadyAttached, match, hashMismatch, unresolved, originKind, originId }` — no note, no file location, no hash.
- **Read.** `logLifecycle.roundDetail` gains `evidenceRefs: [{ seq, fileRef, line, fileSha256, note, status, originKind, originId, handedOffBy, at }]`, newest first (`seq desc`, all rows). Same visibility as the Round.

### Stage transitions

Stages: `registered, kickoff, alpha, beta, completed, cancelled`. Open stages are the first four.

| Action | Legal moves | Event kind |
| --- | --- | --- |
| `projectCreate` with `kickoff` | `registered→kickoff` within the creation transaction | `created`, then `stage_changed` |
| `projectSetStage` | `registered→kickoff` (workspace «착수 시작» recovery action), `kickoff→alpha`, `alpha→beta`; `cancelled` from any open stage (reason required) | `stage_changed` / `cancelled` |
| `projectReopen` | `cancelled →` the `before.stage` of the last `cancelled` event; `completed → beta` | `reopened` |
| (node e, the Gate only) | `beta → completed` | `gate_decided` |

`projectSetStage` with `toStage: 'completed'` is refused (`toStage: gate_required`); same-stage, backward and every other pair is `toStage: illegal_transition`. The DB guard `log_lifecycle.project_guard` carries the union of these pairs (`LEGAL_STAGE_PAIRS`, `domain/stage-transitions.ts`; a drift test pins the SQL list to the table); the service reserves `beta→completed` for the Gate. Under the project row lock, `projectSetStage` refuses each forward move while a Round is open at the current stage, so that Round retains its Gate path. The DB guard applies the same rule to the three manual forward pairs and allows the move when the open Round has an `approved` or `exception` Gate decision for the same source and target stages. The guard assumes Read Committed isolation and the application enforces Gate authorization. Cancel and reopen remain allowed.

`projectCreate` checks that the model exists in the workspace and is active (`modelId: not_found | inactive`), that `softwareId` is a version of that model (`softwareId: not_found`, also in `projectUpdate`) and that `ownerActorId` is an actor of the workspace (`ownerActorId: not_found`), all through the log-knowledge read port (`knowledgeLookup`: `getModel`, `getSoftware`, `getEffectiveSpecPin`). One open project per model: a second one is `modelId: open_project_exists` (create) or `id: open_project_exists` (reopen), mapped from the partial unique index `development_project_open_model_uq (workspace_id, model_id) where stage not in ('completed','cancelled')`. `projectUpdate` is refused on a completed or cancelled project (`id: project_not_open`). It writes `owner_changed` for an owner change and `target_changed` for a `targetDate` and/or `softwareId` change; `before`/`after` carry only the changed fields.

Error codes: `invalid` field errors — `['toStage'] gate_required | illegal_transition | open_round_exists`, `['id'] illegal_transition` (bad reopen, closing a closed round), `['modelId'|'id'] open_project_exists`, `['projectId'] open_round_exists | project_not_open | not_found`, `['reason'] required`, plus the input codes `required`, `malformed`, `too_long`. `conflict` is only the version mismatch. Project writes invalidate `logLifecycle.roundWorkspace` alongside `models`, `projectDetail`, `projectEvents` and `rounds`.

### Rounds

A round opens only on an open project (`projectId: project_not_open`), at most one round per project is `open` (partial unique index `validation_round_open_project_uq` → `projectId: open_round_exists`), `seq` is 1..n per project without gaps (allocated as `max + 1` under the project row lock, `FOR UPDATE`; the same lock orders event `seq`), `stage` is the project's stage at open. `owner_model_id`, `owner_software_id`, `sample_set`, `sample_manifest_digest`, `spec_pin`, `project_id`, `seq`, `stage` and `note` are immutable from insert (guard `log_lifecycle.round_guard` + no column grant); there is no sample-edit action. Only `status open→closed` (+ `closed_at/by`, `updated_*`, `row_version + 1`) may change; closed is final (`roundClose` on a closed round: `id: illegal_transition`).

`roundOpen.expectedStage` accepts a project stage from `registered|kickoff|alpha|beta|completed|cancelled`. An invalid value returns `expectedStage: malformed`. The server compares it against the visible project under the project row lock, before inspecting or linking staged logs or inserting a Round. A mismatch returns `invalid` with `expectedStage: project_stage_changed`. The registration wizard sends `kickoff` and links to the existing workspace on refusal. Ordinary workspace uploads omit the field and open at the current stage of an open project.

**Spec pin (server-computed).** At open the server asks log-knowledge `getEffectiveSpecPin(model, softwareId|null)`: `null` when the model has no published revision, else `{ revisionId, changeSetDigest }` where `changeSetDigest` = SHA-256 hex of `canonicalJson` (sorted keys) of the applicable change list in apply order `(start release order, created_at, id)`, each change as `{ id, targetKind, targetKey, changeKind, change }` (`change` = `change_json`); `[]` when the project has no `softwareId` or no change applies. The pin lives with log-knowledge's effective spec; log-lifecycle only stores it.

**`sampleSet` limits (start values; ADR-0117 has no fileRef rule yet).** `{ files: [{ fileRef, order, sha256 }], sourceOwner }`, strict (an unknown key is `malformed`). `files`: 1–1000 entries (`too_many` above); `order`: integers exactly `1..n`, each once (`order_invalid`), stored in the user's order and never re-sorted by time; `fileRef`: opaque string, trimmed, non-empty, ≤ 1024 characters, no control characters (C0, DEL, C1, NUL, lone surrogates → `malformed`), unique within the set (`duplicate`); `sha256`: 64 lowercase hex (`malformed`); `sourceOwner`: trimmed, non-empty, ≤ 200 characters. Field error paths are `sampleSet[.files.<i>[.<key>]]`.

**Manifest digest.** `sample_manifest_digest` = SHA-256 hex of `JSON.stringify({ files: [{ order, fileRef, sha256 }…] sorted by order, sourceOwner })` with exactly that key sequence (`sampleManifestDigest`, `domain/sample-set.ts`; node d reuses it for `input_manifest_digest`). Reordering the files changes it; identical input gives an identical digest.

## Gate decision (node e, #1446)

Design: log-lifecycle design §3 `gate_decision`, §4, §5, §10 D2/D3; ADR-0116 decision 4. The Gate is a **human** business approval of the next stage of a 개발 건. It is recorded beside the machine verdicts and never changes one: no script verdict, rule result or request is written, and nothing stores an AI opinion.

**Action `logLifecycle.gateDecide`** (menu `log-models`, menu permission `lifecycle:gate-decide`, `expectedVersion` = the **project's** version, `idempotencyKey`). Input (strict; an unknown key is `unexpected_field`): `roundId`, `targetStage` (`kickoff|alpha|beta|completed`), `decision` (`approved|rejected|exception`), `reason` (required, trimmed, ≤ 2000, for every decision), `exception` (`{ riskAcceptedBy: actorId, scope: text ≤ 500, until?: YYYY-MM-DD }`; required for `exception`, `malformed` for any other decision). Answer: `{ gateDecisionId, stage, selfApproved, version }`.

- **Who.** Capability `lifecycle.gate.decide`: workspace scope, **sensitive**, **session-only**, `adminModuleBypass: 'always'`, refused for a User recipient. A personal or service token is refused before any statement (`outcome: forbidden`; the capability cannot be a token scope: `scopes[i]: session_only`). The action also refuses an actor that is not an `internal_member` (a `system` identity), so no AI / Agent / service actor can decide (the #1198 review rule, applied as written: a session-only right plus a human actor). A refusal is HTTP 200 `outcome: 'forbidden'`.
- **Rules (server, in this order).** The Round must exist in the workspace (`not_found`); the project must be open (`roundId: project_not_open`); the Round must be the project's newest (`roundId: round_not_current`) and opened at the project's current stage (`roundId: round_stage_mismatch`); `targetStage` must be the next forward stage of the transition table (`targetStage: illegal_transition`; `cancelled` is never a Gate target) and `beta → completed` needs the project's `software_id` (`targetStage: software_required`). `approved` only when the Round's most recent `succeeded` attempt has `verdict = 'pass'` (`decision: verdict_not_pass`); `fail`, `incomplete` or no attempt pass only as `exception` with a reason and `riskAcceptedBy` (an actor of the workspace, else `exception.riskAcceptedBy: not_found`); an `exception` over a `pass` is refused (`decision: exception_not_needed`), so every exception in the history means the machine did not pass. `rejected` is always allowed.
- **Effect (one transaction).** Lock the project, then the Round; append the `gate_decision` row; every decision bumps the project `row_version` (two decisions with the same `expectedVersion`: exactly one wins, the other is `conflict`); an approving decision (`approved`, `exception`) also moves `development_project.stage` to `targetStage` in the same statement; then the `development_event` `gate_decided` (`before { stage }`, `after { stage, decision, targetStage, gateDecisionId, selfApproved }`, `reason`) and the audit row `lifecycle.gate.decided` (subject `validation_round`; ids, enums, `seq`, counts, `selfApproved` and `riskAcceptedBy` only — never the reason, the exception scope or the basis).
- **Self approval (D3).** Not refused. `self_approved` is stored with the decision: the decider is the requester of the Round's latest 검증 실행 요청, or the Round's opener when it has no request. History readers see it.
- **Evidence snapshot `basis`** (frozen at decision time, jsonb): `version: 1`, `attempts[]` (every `succeeded` attempt of the Round, oldest first: `attemptId`, `attemptNo`, `requestId`, `verdict`, `ruleSetRevision`, `inputManifestDigest`, `endedAt`), `decisiveAttemptId` / `decisiveVerdict` (the most recent one), `specPin`, `sampleManifestDigest`, `requestDigest` (of the decisive attempt's request, else the latest request, else `null`), `evidenceLinks[]` (the 수동 검증 첨부 read through `readRoundEvidenceLinks`: `attachmentId` and `linkedAt` only — no file name, size or content). Later attachments or attempts never edit a past row (append-only table); no stale / 재검증 필요 calculation exists (design §9): the digests are kept so it can be added later without touching past rows.

**Reads.** `logLifecycle.roundDetail` adds `gateDecisions[]`, oldest first: `{ id, roundId, fromStage, targetStage, decision, reason, exception, selfApproved, decidedBy: { id, displayName }, at, basis, basisSummary: { attemptCount, decisiveVerdict, evidenceLinkCount } }`. `logLifecycle.projectDetail` adds `gateTarget` and `gate` (above). Visibility is the Round's (`platform:view` + the workspace): **anyone who can read the Round reads every decider's reason text and exception scope**; the audit never carries them.

**Storage (migration 0113).** `log_lifecycle.gate_decision`: `id`, `workspace_id`, `round_id` (composite FK to `validation_round`, `RESTRICT`), `from_stage`, `target_stage`, `decision`, `basis`, `reason`, `exception` (set exactly when `decision = 'exception'`), `self_approved`, `actor_id`, `at`. Runtime role: SELECT, INSERT only; trigger `gate_decision_append_only` refuses UPDATE and DELETE for every role. Walls: [04 §Log lifecycle](../../../../apps/platform-api/docs/04-database-and-migrations.md).

## Storage

Schema `log_lifecycle` (migration of #1444 c): `development_project` (`model_id`/`software_id` plain uuids, no FK into `knowledge`; composite same-workspace FKs inside the schema), `development_event` (append-only: `seq` per project, `kind`, `before`/`after` objects, `reason`, `actor_id`), `validation_round`. Grants, triggers and the audit projection: [04 §Log lifecycle](../../../../apps/platform-api/docs/04-database-and-migrations.md). Audit events (`subject_type` → platform action): `development_project`: `lifecycle.project.created` → create, `.updated` / `.stage_changed` / `.reopened` → update, `.cancelled` → retire; `validation_round`: `lifecycle.round.opened` → create, `.closed` → retire. Details are body-free (ids, stage names, counts, changed field names).

## Validation request queue (node d, #1445)

Contract owner for the queue: this section plus [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) (decisions 1–10). Provisional `v0`; the worker schemas are `@ap/contract-schemas` `validation*` (`packages/sdk/contract-schemas/src/validation-queue.ts`). Terms: 검증 실행 요청 (request), 시도 (attempt), 규칙 결과, 근거 위치 (`{ fileRef, line, fileSha256 }`, one type).

### Human side (menu `log-validation-requests`)

Reads (`platform:view`): `logLifecycle.requests` (params `page`, `pageSize` ≤ 200, `states[]`, `priority` 0–2, `immediate`, `roundId`, `modelId`, `from`, `to`; data `{ rows, total, immediateTotal }`, newest first; `immediateTotal` = the share of «즉시» requests in the filtered set for the admin view), `logLifecycle.requestDetail` (`requestId`; request + round summary + `attempts[]` with `verdict`, `manifestMatches`, per-result counts and `requiredUnchecked` (required `ERROR|NOT_CHECKED|SKIPPED` count); request rows also include `modelCode`, `softwareLabel`, `roundSeq`; `null` when unknown), `logLifecycle.ruleResults` (`attemptId`, `page`, `pageSize`, `results[]`, `required`, `sorting` (up to three `{id,desc}` entries from `ruleId|result|required`, default `ruleId asc`, stable UUID tie-break); rows carry `evidence[{ fileRef, line, fileSha256, hasExcerpt }]` and `hasExcerpt`, never the text), `logLifecycle.excerpt` (`ruleResultId`, `evidenceIndex` 0–19).

**Attempt `ruleSet` (R-f, #1496).** Every attempt of `logLifecycle.requestDetail` carries `ruleSet`: `null` when the attempt stored no `ruleSetRevision`; else the lookup of that string in the current rule catalog (`RuleCoveragePort.findRuleSetRevision`, injected by the assembly): `{ state: 'matched', ruleSetKey, revision, isCurrent, status }`, or `{ state: 'ambiguous' | 'unknown' | 'no_catalog' }`. Display information only: results are not re-judged and the stored string is unchanged. The request is read first in its own transaction; the lookups run after it, outside that transaction. A rejected lookup does not fail the read: every attempt that needed it carries `{ state: 'unavailable' }` (shown as «규칙 세트를 확인하지 못함») and one warning with a fixed text (no token, row data or error message) is logged.

`logLifecycle.excerpt` is the one read with a write: it needs the right `lifecycle.excerpt.read` **for the Round's `sample_set.sourceOwner`** (table `log_lifecycle.excerpt_reader`; there is no per-source scope in the permission module, so this right is its own ACL, granted and withdrawn by an admin with `excerptAccessSet`; admin role alone does not read), is refused to a token (`forbidden`), is judged inside the transaction that writes the audit row (a withdrawn right refuses the same call), and writes `lifecycle.excerpt.read` naming the rule result and the evidence index, never the text. Answers: `ok` + `{ ruleResultId, evidenceIndex, deleted, excerpt }`; `deleted: true` and `excerpt: null` once the body was erased (retention purge or administrator deletion; the read is still audited); `ok` + `null` for an unknown id or an evidence entry without an excerpt.

Writes (menu permission `lifecycle:round-manage`, i.e. `lifecycle.round.manage`, session or token):

| Action | `input` | Concurrency |
| --- | --- | --- |
| `logLifecycle.requestCreate` | `roundId`, `priority` (0–2, higher is claimed first), `immediate?`, `engineProfileRef?: string \| null` (≤ 200 code points, omitted uses workspace default), `maxAttempts?` (1–10, default 3) | none (`idempotencyKey`) |
| `logLifecycle.requestCancel` | `id`, `reason?` (required when claimed, blank strings refused) | `expectedVersion` |
| `logLifecycle.requestRestore` | `id` | `expectedVersion` from the cancel answer |
| `logLifecycle.queueSettingsUpdate` (admin, `console:access`) | `runWindow?`, `leaseSeconds?` (30–3600), `immediateLimit?` (0–50), `excerptRetentionDays?` (1–3650), `opinionScale?`, `engineProfiles?`, `defaultEngineProfile?: string \| null`; at least one | none |
| `logLifecycle.excerptAccessSet` (admin) | `sourceOwner`, `actorId`, `allowed` | none |
| `logLifecycle.excerptDelete` (admin, `console:access`, session only) | `scope` (`round` \| `attempt`), `id` (the Round or attempt id), `reason` (required, ≤ 2,000) | none |

Field errors: `['roundId'] not_found | round_closed`, `['immediate'] queue.immediate_limit` (the user already holds the workspace's immediate limit, default 5, of queued or claimed «즉시» requests; counted under an advisory lock per workspace and user), `['id'] illegal_transition` (cancel of a request that is not `queued`/`claimed`), `['reason'] required`, `['actorId'] not_found`, `['runWindow'] malformed`, `['id'] not_found` (`excerptDelete`: unknown Round / attempt in this workspace). A Round request stores its round (`round_id`; since #1479 nullable, see Request subject), a request digest (SHA-256 of `{ roundId, sampleManifestDigest, engineProfileRef }`) and the registering actor; the samples are the Round's, which never change (`round_guard`, for every round). Cancel records the prior state in `cancelled_from`. It stores a supplied reason and uses NULL when a queued cancel omits it. Cancel of a claimed request clears its lease and ends its running attempt as `lease_expired`.

Cancel and restore each return `data: { requestId, version }` and the new top-level `version`. Restore requires a visible request cancelled from `queued` and an open Round. A matching version on an ineligible request yields `id: illegal_transition`. A closed Round yields `roundId: round_closed`. An immediate restore checks the original requester's active quota under the same advisory lock as create. A restore keeps the original queue position, clears the cancellation fields and leaves attempts intact. Normal late-result and heartbeat rules resume for a previously requeued attempt. A retry with the same idempotency key replays the stored success without another state change or audit event.

Restore does not check the engine profile catalog: like any queued request the row keeps its `engine_profile_ref`, so the claim offers it only to a worker that declares that profile.

### Worker REST (token-only, `v0`)

Prefix `/api/v1/validation-queue`. Every route is `tokenCallable` and needs an authenticated API token whose scopes hold `validation.worker`. A cookie session or a token without the scope is 403 `permission.denied`; no credentials 401. `validation.worker` is a **token-only scope** (`TOKEN_ONLY_SCOPES`, not a capability: no grant, request or role right, never held by a human session), and only a **service** token may carry it (a personal token with it is 422 `scopes[i]: service_only`). Audit rows of a token call carry the token's Actor and `api_token_id`. Every worker write (these routes, opinions, diagnostics and the VF worker routes) judges the token again as the last statement of its transaction (#3431), after every lock it waited on: a token revoked or expired during the call answers 401 `auth.token_invalid` and the transaction writes nothing. A refusal (404, 409) is answered 401 instead when the token is no longer active. An empty claim poll that expired nothing and claimed nothing (`204`, no lock waited on) is not judged again.

| Route | Body | Answers |
| --- | --- | --- |
| `POST /claim` | `{ engineProfiles? }` (#3521) | `200 { request, attempt, leaseExpiresAt }` (the request carries `roundId`/`suiteRunItemId` (one is `null`), `engineProfileRef`, `sampleSet`, `sampleManifestDigest`, `specPin`) · `204` nothing claimable now · `422 validation.failed` (`engineProfiles`, below; nothing is claimed) · `401 auth.token_invalid` (token revoked or expired during the call; nothing is claimed) |
| `POST /requests/:id/heartbeat` | `{ attemptNo }` | `200 { leaseExpiresAt }` · `409 queue.lease_lost` · `401 auth.token_invalid` (token revoked or expired during the call; nothing is written) |
| `POST /requests/:id/result` | `{ attemptNo, inputManifestDigest, executorVersion?, executorDigest?, ruleSetRevision?, summary?, results[] }` | `200 { requestId, attemptNo, state: 'succeeded', verdict, resultDigest, ruleCount }` · `409 conflict.stale_write` · `409 queue.lease_lost` · `422 validation.failed` · `401 auth.token_invalid` (token revoked or expired during the call; nothing is written) |
| `POST /requests/:id/fail` | `{ attemptNo, reason? }` | `200 { requestId, attemptNo, state: 'failed' }` · `409 …` · `401 auth.token_invalid` (token revoked or expired during the call; nothing is written) |

**Engine profile (#3521, [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) amendment 3).** A worker declares the engine profiles it runs in the optional claim field `engineProfiles` (contract `validationClaimInputSchema`, artifact `validationClaimInput.json`): 1–20 distinct strings of 1–200 characters (code points), compared exactly with `engine_profile_ref` (no trimming). With it, the claim takes only a request whose `engine_profile_ref` is in the list; without it (field absent), only a request whose `engine_profile_ref` is `null`. So a profiled request — a `requestCreate` with `engineProfileRef`, or a regression suite run item of a suite with `engineProfileRef` — reaches only a worker that declares that profile, and a worker that declares nothing never takes, and then fails, a request meant for another engine. Priority, age, run window, `not_before` and the open-Round test apply inside the filter as before; the filter is part of the same `for update skip locked` select. The lease-expiry requeue of the same call is not filtered (it is not a claim). Refusals, 422 `validation.failed` with one `detail.fields` entry, nothing claimed or requeued: `['engineProfiles'] malformed` (not an array, `null`, or empty), `['engineProfiles'] too_many` (more than 20), `['engineProfiles', i] malformed` (not a string, empty, contains NUL or contains a lone UTF-16 surrogate), `['engineProfiles', i] too_long` (over 200), `['engineProfiles', i] duplicate`. Other body fields, and a body that is not an object, are ignored as before. The 참조 작업자 takes `engineProfiles` (`runMockWorker({ engineProfiles })`, CLI `--engine-profiles a,b`).

**Round registration (#3952, ADR-0117 amendment 5).** Administrators declare the ordered catalog with `logLifecycle.queueSettingsUpdate.engineProfiles` (0–20 distinct strings of 1–200 characters) and an optional `defaultEngineProfile` (null or an exact member of the final list). Catalog entries and non-null defaults must match `/^[!-~]+(?: [!-~]+)*$/`. This allows printable ASCII with single internal spaces. A nonconforming entry returns `malformed` at `['engineProfiles', i]` and a nonconforming default at `['defaultEngineProfile']`. This rule applies to settings writes. Claim declarations retain their worker input rules and always compare exactly. Omitted settings fields keep their current values. Use an empty list and null together to clear a catalog with a default. The workspace starts with an empty list and a null default. The existing `lifecycle.queue_settings.updated` audit event lists changed field names only. Settings are managed through the API/CLI.

For `requestCreate`, omitting `engineProfileRef` uses the workspace default, explicit null creates an unprofiled request, and an explicit string must match the catalog exactly. An unknown string is an `invalid` menu-action answer with `fieldErrors: [{ path: ["engineProfileRef"], code: "unknown_engine_profile" }]`. A settings change that would leave an unknown default returns the same code on `defaultEngineProfile`. Profile text containing NUL or a lone UTF-16 surrogate returns `malformed` for the affected settings or registration field. Menu Dispatch carries these field errors in its HTTP 200 answer envelope. The resolved ref is stored as-is and used in the request digest. Successful idempotent replays retain their original result. `requests` and `requestDetail` show the stored ref, including historical refs removed from the catalog. Suite registrations retain their existing profile contract.

**Request subject (#1479, [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) amendment 1).** A request is for a Round (`round_id`, as above) XOR a regression suite run item (`suite_run_item_id`, registered by log-datasets through the barrel port `lifecycleSuiteRequests`, never through `requestCreate`); the DB CHECK `execution_request_subject_check` enforces exactly one. A suite subject also stores its `suite_run_id` and the sample list pinned at registration, so `claim` never reads log-datasets. The worker routes are unchanged; the claim `request` carries `roundId` (Round request) or `suiteRunItemId` (suite subject) and `null` in the other, with that subject\'s `sampleSet` and `sampleManifestDigest` (`specPin` is `null` for a suite subject). A suite subject is claimable whenever it is `queued` (no Round to be open) at priority 0. `logLifecycle.requests|requestDetail|requestCancel|requestRestore` see Round requests only. Excerpt retention for a suite subject counts from the finish of its suite run (every request of the run ended; latest `ended_at`), not from a Round close.

### Attempt opinions (#1778, [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) amendment 2)

Provisional `v0`; schemas `@ap/contract-schemas` `validationOpinion*`. An **opinion** is an append-only note on one item of an attempt, on its own axis. It is not one-to-one with a rule result: an item the in-house side found that has no rule result is stored too, and `rule_result_id` is set only when the attempt has a rule result whose `rule_id` equals the item key. It never changes `verdict`, a Gate decision, knowledge state or a regression comparison, and no code that computes those reads `attempt_opinion` (pinned by tests). The platform calls no LLM and adds no token path to Gate or Knowledge approval. The platform holds no grade vocabulary.

**Opinion scale.** `queue_settings.opinion_scale = { grades: [{ key, label }], marks: [{ key, label }] }` (array order is display order; key `^[a-z0-9_-]{1,32}$` and not `none` (reserved for the `opinionGrade` filter), label ≤ 40 characters, ≤ 12 of each, keys unique). Default is empty. It is set by `logLifecycle.queueSettingsUpdate` (admin, `console:access`; new optional input `opinionScale`, replaced whole, audited by the existing `lifecycle.queue_settings.updated` with changed field names only). Field errors: `['opinionScale'] malformed | duplicate_key | too_many`.

**Write (worker REST, token-only).** `POST /api/v1/validation-queue/requests/:id/attempts/:attemptNo/opinions`, `tokenCallable`, scope `validation.worker` (same rules as the other worker routes: session or scope-less token 403 `permission.denied`, no credentials 401). Any worker token of the workspace may write; it need not be the one that claimed the attempt.

| Body | Answers |
| --- | --- |
| `{ submissionId, opinions: [{ itemKey, grade, mark?, note?, evidence?, inputRevision?, producer? }] }` (1–500 entries; unknown key `malformed`) | `200 { requestId, attemptNo, recorded, duplicate }` · `404 not_found` (request or attempt unknown in this workspace; Round and suite-item requests both count) · `409 conflict.attempt_not_succeeded` · `409 conflict.stale_write` (same `submissionId` and item key, different content) · `422 validation.failed` · `401 auth.token_invalid` (token revoked or expired during the call; nothing is written) |

`submissionId` and `itemKey` ≤ 200 characters; `grade`/`mark` must be keys of the declared scale; `note` ≤ 1,000 characters; `evidence` is up to 20 locations `{ fileRef, line, fileSha256 }` that must be in the request subject's sample list; `inputRevision` and `producer` (opaque references such as a model or prompt version) ≤ 200 characters each, stored and shown as text only. Limits per attempt: 2,000 opinion rows and 256 KB of notes (`too_many`, `too_long`; nothing is cut). Field errors (`detail.fields[{ path, code }]`, nothing written): `opinion.scale_undeclared` (grades empty), `not_declared` (grade or mark), `not_in_sample`, `duplicate` (same `itemKey` twice in one body), `too_long`, `too_many`, `secret_detected` (the ADR-0117 decision 7 patterns on `itemKey`, `note`, `inputRevision`, `producer`); control characters are removed. Idempotency: `(attempt, actor, submissionId, itemKey)`; a retry returns the same answer and is counted in `duplicate`, judged BEFORE the current scale (a resend of a stored row stays `200 duplicate` after its grade or mark left the scale or the scale was emptied; changed content is `409 conflict.stale_write`; only new rows meet the current scale, with `not_declared` / `opinion.scale_undeclared`); a correction is a new `submissionId`. Audit: `lifecycle.opinion.recorded` (subject `execution_request`; `attemptNo`, `recorded`; never the note), written only when the call stored at least one new row (a pure resend writes none). `conflict.attempt_not_succeeded` is a queue-local code answered by the route, like `queue.lease_lost`, not an entry of the shared error registry. The worker contract states that `note` is a query or memo, not a log excerpt.

**Reads (`platform:view`, menu `log-validation-requests` / Round detail).** `logLifecycle.requestDetail` attempts gain `opinionCount` (0 when none; the Round screen shows no opinion UI at 0). `logLifecycle.ruleResults` rows gain `opinion`: `null`, or `{ grade: { key, label|null }, mark: { key, label|null } | null, hasNote, at, count }` for the latest opinion of the linked item (`label` is `null` when the key left the declared scale; the screen shows the key as text). `logLifecycle.opinions` (`attemptId`, optional `ruleResultId` or `itemKey`, `unlinked?: true` for items without a rule result, `page`, `pageSize` ≤ 100) has two shapes. **Item history** (`itemKey` or `ruleResultId` given): every opinion of that item, newest first, `{ id, itemKey, ruleResultId, grade, mark, note, evidence, inputRevision, producer, author, at }` — the only read that returns the note, evidence, revision or producer. **Item list** (neither given, including `unlinked: true`): one summary row per item, newest item first, `{ itemKey, grade: { key, label|null }, mark: { key, label|null } | null, hasNote, at, count }` of the item's latest opinion; it never carries `note`, `evidence`, `inputRevision` or `producer`; `logLifecycle.opinionScale {}` returns the declaration for columns and filters. Like `ruleResults`, the opinion reads answer for Round attempts (an unknown or hidden attempt, and the attempt of a suite-item request, gives an empty page); the write accepts both subjects. The note is untrusted text: rendered as text only, never in a list response (the item list above included), audit row, notification, search index or export. The rule results list can filter by `opinionGrade` (declared key or `none`) without changing `verdict` filters. Screen term for the query text: «설비사 질의» (open question in ADR-0117 amendment 2, item 9).

**Storage (migration 0126).** `log_lifecycle.attempt_opinion` and `queue_settings.opinion_scale`: see [04 §Attempt opinions](../../../../apps/platform-api/docs/04-database-and-migrations.md).

### Suite result read port (#1480)

`lifecycleSuiteResults` (barrel; `SuiteResultReadPort.latestSucceeded(tx, workspaceId, requestIds)`) is the only way log-datasets reads rule results for the comparison. For each given request of the workspace it returns the LATEST attempt (highest `attempt_no`) whose `outcome` is `succeeded` with that attempt's rule results as `{ ruleId, result, required }` — no expected/observed text, evidence or excerpt. A request with no succeeded attempt is absent from the map; a succeeded attempt with no rule rows is present with `rules: []`. It runs on the caller's transaction and reads no other workspace's rows. It writes nothing and adds no route, claim or state.

State table (`domain/request-states.ts`, the DB guard `log_lifecycle.request_guard` carries the same pairs between `LEGAL_REQUEST_PAIRS` markers; drift test): `queued→claimed|cancelled`, `claimed→succeeded|failed|queued|expired|cancelled`, plus `queued|expired→succeeded|failed` for a late result/fail (below); `succeeded` and `failed` are final. A cancelled request can return to `queued` only through the conditional restore rule above.

- **Claim** (one transaction): expired leases of the workspace are requeued first (`expired` when `attempt_count ≥ max_attempts`); then the highest-priority, oldest `queued` request with `not_before` passed, whose Round is still `open`, whose engine profile matches the worker's declaration (Engine profile, above), and that may run now — the run window is open, or the request is `immediate` — is locked `for update skip locked`, becomes `claimed` with `attempt_count + 1`, a lease of `leaseSeconds` (default 300) and a new `execution_attempt` (`input_manifest_digest` = the Round's until the worker reports). Two claim calls never get one request. Requeue happens on claim calls (no periodic job for leases); a lease that expired and was not yet requeued still accepts its worker's calls.
- **Run window** (`domain/run-window.ts`): `{ timezone (IANA), weekday: { fromHour, toHour }, weekendAllDay }`; start value Asia/Seoul, weekdays 22:00–06:00, weekend all day, judged on the wall clock of the zone by the server. Outside it only `immediate` requests are handed out.
- **Lease rules**: a call for the current attempt of a claimed request is accepted; a **result or fail** for the latest, lease-expired attempt of a request that went back to `queued` or reached `expired` after exhausting attempts, and that nobody took, is accepted (the request ends `succeeded`/`failed`; audit `late: true`); everything else — another attempt exists, the request is cancelled/finished, the attempt belongs to another worker — is `409 queue.lease_lost`, except that a **heartbeat** for the latest, lease-expired attempt of a request that went back to `queued` and that nobody took gives the lease back to that same attempt (request `claimed`, attempt `running`, `attempt_count` unchanged, lease extended; one transaction under the request row lock, so a claim by another worker that got there first makes it `queue.lease_lost`). A heartbeat on an `expired` request remains `queue.lease_lost`; only its latest lease-expired attempt may submit a result/fail.
- **Result idempotency**: the server canonicalises the normalised body (control characters removed) into `result_digest`. Same attempt, same digest → the same 200 with no new row; different digest, or a result after `fail` → `409 conflict.stale_write`.
- **Verdict** (`domain/verdict.ts`, server-computed; the result body has no verdict or opinion field, an unknown key is `malformed`; opinions come only through the opinions route above): any `FAIL` → `fail`; else an empty `results` list, a manifest digest different from the request's, or a `required` rule `ERROR|NOT_CHECKED|SKIPPED` → `incomplete`; else `pass`. An empty result is accepted and stored as a `succeeded` execution attempt with `incomplete` verdict and zero rules (HTTP 200, not 422); Gate approval therefore remains unavailable. The worker's `summary` (≤ 4,096 bytes) is stored for reference and never read by the verdict; the read projection is the allow-listed [진단 읽기 투영](#attemptout과-summary-허용-목록) (A1, As-built).
- **Input checks** (422 `validation.failed`, `detail.fields[{ path, code }]`; nothing is cut, nothing is written): `observed`/`expected` ≤ 500 characters, `ruleId` ≤ 200, ≤ 2,000 results, ≤ 20 evidence entries per rule result, excerpt ≤ 2,000 characters, excerpts ≤ 256 KB per attempt (`too_long`, `too_many`, `excerpt_total_too_large`); control characters are removed; in any worker text field (`ruleId`, `expected`, `observed`, excerpts, `executorVersion`, `executorDigest`, `ruleSetRevision`, `summary`) text matching a platform token (`ap_…`), a private-key header, a cloud/VCS/chat token or `password|passwd|secret|token|api key|access token|auth token` followed by `=` or `:` and any value is `secret_detected` (the server's one list, `apps/platform-api/src/lib/secret-text.ts`; false positives such as `token: expiry` are refused on purpose); an evidence `fileRef` outside the Round's sample set is `not_in_sample`; a duplicate `ruleId` is `duplicate`.
- **Error codes of the queue**: `queue.lease_lost` (409, answered by the worker routes; not an entry of the shared `ERROR_CODES` registry), `queue.immediate_limit` (field error code of `requestCreate`), `conflict.stale_write`.

### Storage (migration 0108)

`log_lifecycle.execution_request` (state, priority, `immediate`, lease columns, `attempt_count`/`max_attempts`, `row_version`, `cancelled_from`), `execution_attempt` (one per claim; `outcome running|succeeded|failed|lease_expired`, executor/rule-set references, `input_manifest_digest`, `result_digest`, `verdict`, `worker_summary`, `token_id`), `rule_result` (`attempt_id`, `rule_id` unique per attempt, `result`, `required`, `expected`, `observed`, `evidence` jsonb ≤ 20), `rule_result_excerpt` (the text, apart; `deleted_at`, `deleted_reason`; an erased row has an empty body), `queue_settings` (one row per workspace; a missing row = defaults), `excerpt_reader` (the per-source-owner right). Walls: see [04 §Validation request queue](../../../../apps/platform-api/docs/04-database-and-migrations.md). Audit events: `lifecycle.request.created|cancelled|restored|claimed|result_submitted|failed|lease_expired` (restore maps to `update` and records `{ roundId }`), `lifecycle.excerpt.read`, `lifecycle.queue_settings.updated`, `lifecycle.excerpt_access.set`, `lifecycle.excerpt.deleted` (administrator deletion; subject `validation_round` or `execution_request`; `scope`, `count`), `lifecycle.excerpt.purged` (retention job summary per workspace and run; subject `queue_settings`; `count`, `retentionDays`) (subject types `execution_request`, `queue_settings`, `excerpt_reader`); details are ids, counts and verdicts only. Heartbeats are not audited (a lease extension is transient). Not implemented: the Gate stale / 재검증 필요 calculation.

**Excerpt erasure (ADR-0117 decision 7).** After a Round is `closed` + `excerptRetentionDays` (setting, default 90) the excerpt BODY is physically erased; rule results, evidence locations and hashes stay and the excerpt reads as `deleted`. The free text of a VF review-item recommendation is erased by the same call ([VF review item model](#vf-review-item-model-3933)). Two doors, one storage path: (1) the daily job `lifecycle.excerpt_purge` (`excerpt-purge-job.ts`, pg-boss queue created by migration 0108, cron `45 3 * * *`, injectable clock, batches of 500, idempotent, one `lifecycle.excerpt.purged` summary row per workspace and run, never text; `deleted_reason` = `retention`); (2) the admin action `logLifecycle.excerptDelete` at Round or attempt scope with a required reason (stored in `deleted_reason`, not in the audit row). Both call `log_lifecycle.erase_excerpts(workspace, round, attempt, closed_before, reason, limit)`, a `SECURITY DEFINER` function (fixed `search_path`, EXECUTE for `platform_app` only, exactly one scope per call, workspace-filtered) because `platform_app` has no UPDATE on the table. The guard trigger `rule_result_excerpt_guard` allows exactly one UPDATE (live row → empty body with `deleted_at` and `deleted_reason` set, identity columns unchanged); the CHECK allows an empty body only when `deleted_at` is set.

### Evidence side table and reverse-lookup read port (node X-d, #1470, migration `*_rule_result_evidence.sql`)

`log_lifecycle.rule_result_evidence(rule_result_id, workspace_id, file_ref, line, file_sha256)` normalizes `rule_result.evidence` (log-explorer D4). Primary key `(rule_result_id, file_ref, line, file_sha256)` (a location is held once per result), composite same-workspace FK to `rule_result` (`ON DELETE RESTRICT`), reverse-lookup index `(workspace_id, file_ref, line, file_sha256)`. Location only, never text. `platform_app` has SELECT + INSERT; a guard trigger refuses every UPDATE/DELETE for any role. `insertRuleResults` writes the rows (deduped) in the same transaction as the rule result, so a failed side insert rolls the result post back. The migration backfills existing results idempotently.

The barrel read port `lifecycleEvidenceRead.findEvidenceLinks(tx, workspaceId, { fileRef, line, fileSha256, page, pageSize })` returns the rule results and the Rounds that cite the location in that workspace, newest first, paged; the endpoint is `logExplorer.evidenceLinks` ([log-explorer.md](log-explorer.md)).

The 참조 작업자 is `tooling/scripts/validation-worker-mock.mjs`: a **합성 fixture** that invents rule results from the sample list. It is not evidence of any in-house Validator integration.


## 진단 읽기 투영 (#1815)

**A1·A2·B1 As-built; B0 Decided.** [진단 리포트 설계](../../../design/features/log-lifecycle/diagnostic-report-parity.md)의 Slice A에서 summary 투영(A1)과 근거 상태 읽기(A2)는 아래 계약으로 구현했다. 시도 진단(B0/B1, [ADR-0159](../../../adr/0159-attempt-diagnostic-separate-worker-write-and-source-acl-read.md))은 플랫폼이 정한 구조로 구현했다(R1·R2). 기존 worker result 쓰기 shape·상한·verdict는 바꾸지 않는다.

### AttemptOut과 summary 허용 목록

`AttemptOut`의 기본 필드는 `id`, `attemptNo`, `workerActorId`, `startedAt`, `endedAt`, `outcome`, `executorVersion`, `executorDigest`, `ruleSetRevision`, `inputManifestDigest`, `manifestMatches`, `resultDigest`, `verdict`, `ruleCount`, `requiredUnchecked`, `counts`, `opinionCount`다. `withAttemptRuleSets`가 붙이는 별도 RuleSet 연결 투영도 유지한다. `requestDetail`은 Round 요청만 읽는다.

**As-built (A1).** `AttemptOut`에 세 필드를 항상 낸다: `workerSummaryProjection: 1`(서버가 적용한 허용 목록의 버전, 상수), `workerSummaryState: not_submitted | no_allowed_fields | available`, `workerSummary: WorkerSummaryV1 | null`. 허용 목록 버전 1은 아래 다섯 키뿐이다. 허용된 값이 하나 이상이면 available, 저장 summary가 null이면 not_submitted, 객체에 유효한 허용 키가 없거나 객체가 아닌 JSON이면 no_allowed_fields(이때 `workerSummary`는 빈 객체 대신 null)다. 실패 시도의 `{ reason }`도 저장 summary이므로 no_allowed_fields가 된다.

| 키 | 타입과 검사 | 이유 |
| --- | --- | --- |
| `fixture` | `'synthetic'` | 합성 결과 표시. 참조 작업자의 기존 키 |
| `mode` | `'pass' \| 'fail' \| 'incomplete'` | 생산자가 의도한 실행 모드. verdict가 아니며 verdict를 대체하지 않는다 |
| `durationMs` | 정수 0–86,400,000 | 실행 시간. 숫자라 원본 텍스트를 실을 수 없다 |
| `producer` | `^[a-z0-9][a-z0-9._-]{0,63}$` | 진단 생산자 식별자(아래 B1의 `producer`와 같은 문법). 의견의 `producer`(자유 text ≤200)와 같은 개념(생산자 식별자)이나 이 표면은 문법을 좁히고, 기존 의견 데이터는 바꾸지 않는다. 소문자·숫자·`._-`만이라 경로·문장을 담지 못한다 |
| `producerVersion` | `^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$` | 생산자 버전 문자열. 같은 이유로 좁은 문자 집합 |

검사는 읽을 때 저장 행마다 다시 한다(쓰기는 지금처럼 임의 JSON이라서). 키별로 따로 판정해 잘못된 값·미지 키·중첩 객체·배열은 그 키만 빼고, 원본 JSON·빠진 키 이름·빠진 값은 DTO·로그에 남기지 않는다. 쓰기 경로·4,096 bytes 상한·`secret_detected`는 그대로다.

**자유 텍스트 키를 두지 않는 이유.** 이 투영은 `requestDetail`의 시도 목록으로 `platform:view`만 있으면 읽힌다. R5에 따라 Source 유래 내용은 원본 소유자 ACL을 매 접근 판정해야 하는데, 제목·설명 같은 문장은 비밀 패턴 검사(ADR-0117 결정 7)를 통과해도 로그 줄·경로·값을 담을 수 있어 원본 비포함을 증명할 수 없다. 길이·문자 집합 제한도 짧은 원문 조각을 막지 못한다. 그래서 제목·설명·표는 아래 시도 진단에서 ACL 읽기로만 낸다. `counts`·verdict는 서버 계산 필드를 그대로 쓰며 worker summary 수치로 대체하지 않는다. summary 투영은 기존 객체 가시성 안에서만 내려주고 검색·감사·알림에 값을 더하지 않는다. 허용 목록을 바꾸면 `workerSummaryProjection`을 올린다.

### 근거 행의 두 상태 축

기존 `RuleResultOut`의 `id`, `ruleId`, `result`, `required`, `expected`, `observed`, `evidence`, `hasExcerpt`, `opinion`을 유지한다. `evidence[]`는 `{ fileRef, line, fileSha256, hasExcerpt }`이다. 발췌 본문은 목록에 넣지 않는다.

**As-built · #1815 A2.** `POST /api/v1/menu-query`, endpoint `logLifecycle.evidenceStates`, params `{ ruleResultId }` (uuid; unknown keys including `evidenceIndex` are rejected with `outcome: error`). Right `platform:view`, menu `log-validation-requests`, `requiresScope: false`, no Context. A human session is required; tokens return `forbidden` before any state lookup.

Returns `ok` + `{ rows: [{ ruleResultId, evidenceIndex, evidenceRef: { fileRef, line, fileSha256 }, excerptState, sourceState }] }`, one row per original evidence entry (at most 20), including duplicate locations at their original indices. An unknown, foreign-workspace or currently hidden result returns `ok` + `null`. A visible result without evidence returns `{ rows: [] }`. The read rechecks object visibility and the Round's current source-owner `lifecycle.excerpt.read` ACL each call in its transaction; revocation applies to the next call in the same session. It never reads excerpt storage for a caller without that right. The references and `hasExcerpt=false` fact already visible in `ruleResults` remain visible.

| Axis / returned value | Authority and handling |
| --- | --- |
| excerptState `not_submitted` | The visible result's evidence entry has `hasExcerpt=false`; no excerpt right is needed to learn this public fact |
| `not_loaded` | Right held and a live excerpt row exists; the body still requires the separate audited `excerpt` read |
| `no_permission` | Object visible, evidence has `hasExcerpt=true`, source-owner excerpt right missing; no existence or erasure metadata queried |
| `unknown` | Right held but the submitted excerpt has no stored row or has been erased; no authoritative deletion provenance |
| sourceState `no_permission` | Source-owner excerpt right missing; source existence/hash state is not checked |
| `hash_mismatch` | Right held and the same `fileRef` in the Round's sample manifest has a different sha256 than the evidence `fileSha256` |
| `not_checked` | Right held; no known same-file manifest mismatch. Does not assert current Source availability or existence |

Erasure reasons share one free-text `deleted_reason` column: the purge job writes `retention`, but the admin action can also write that exact text. Without authoritative provenance this read returns `unknown` for both, including legacy rows, and emits neither `expired` nor `deleted`. It never returns or parses the reason. No DDL, migration or backfill is added.

This module has no Source check available for this read. It makes no new Source call and reports no `available`, `absent`, `unsupported` or `temporarily_unavailable`; missing local injection means `not_checked`, never `absent`. Only the manifest comparison uses data already stored for the same file. Opening the original still uses the existing Source contract with a fresh ACL check. Excerpt and Source survival remain independent.

This read contains no body text and writes no audit row, verdict, Gate decision or opinion. The existing `RuleResultOut`, `hasExcerpt` and audited `excerpt` response remain unchanged; body access still records `lifecycle.excerpt.read` without text.

### 시도 진단 (AttemptDiagnostic, B0/B1)

**As-built (B1).** 결정과 대안은 [ADR-0159](../../../adr/0159-attempt-diagnostic-separate-worker-write-and-source-acl-read.md). 이 절이 wire·상한·읽기 계약을 소유한다. `AttemptDiagnostic`은 시도 × 생산자당 문서 하나, `DiagnosticItem`은 그 안의 항목이다. 규칙 결과·의견·사람 등록 항목과 다른 출처이며 verdict·Gate·Knowledge·회귀 비교·의견은 이 표를 읽지 않는다(시험으로 고정).

**쓰기 (worker REST, token-only).** `POST /api/v1/validation-queue/requests/:id/attempts/:attemptNo/diagnostics`, `tokenCallable`, scope `validation.worker`(다른 worker 경로와 같은 거절: 세션·scope 없는 토큰 403 `permission.denied`, 자격 없음 401). 요청 주체는 Round와 suite item 둘 다 받는다. 시도는 `succeeded`여야 한다.

```text
{ schemaVersion: 1, producer, producerVersion, inputManifestDigest,
  items: [ { itemKey, origin: 'rule' | 'analysis', ruleId?, title, explanation?,
             evidenceRefs?: [{ fileRef, line, fileSha256 }],
             tables?: [ { tableKey, title?, columns: [{ key, label, type: 'string' | 'number' | 'boolean' }],
                          rows: [ { <column key>: string | number | boolean | null } ] } ] } ] }
```

| 필드 | 규칙 |
| --- | --- |
| `schemaVersion` | `1`만. 다른 값은 `['schemaVersion'] unsupported_version` |
| `producer` | `^[a-z0-9][a-z0-9._-]{0,63}$`. 시도당 생산자 4개(`too_many`) |
| `producerVersion` | `^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$` |
| `inputManifestDigest` | sha256 hex. 시도의 저장값과 다르면 `['inputManifestDigest'] manifest_mismatch`(다른 입력의 진단을 섞지 않음) |
| `itemKey` | `^[A-Za-z0-9._:-]{1,200}$`, 문서 안 고유(`duplicate`). 배열 순번·제목을 키로 쓰지 않는다 |
| `origin`·`ruleId` | `rule`은 `ruleId` 필수이고 같은 시도의 규칙 결과여야 한다(`not_in_attempt`). `analysis`는 `ruleId` 선택(있으면 같은 검사). 읽기는 `ruleResultId`로 바꿔 낸다 |
| `title` | 한 줄(제어 문자 제거) 1–200자 |
| `explanation` | 0–4,000자, 개행·탭 유지(발췌와 같은 정리). 텍스트로만 렌더 |
| `evidenceRefs` | 항목당 20개, 위치는 요청 주체의 sample 목록 안(`not_in_sample`). 기존 근거 위치 타입 그대로 |
| `tables` | 항목당 4개. `tableKey` `^[a-z0-9_]{1,32}$` 항목 안 고유, `title` 200자 |
| `columns` | 표당 1–16개. `key` `^[a-z0-9_]{1,32}$` 고유, `label` 한 줄 1–80자, `type` 셋 중 하나 |
| `rows` | 표당 200행. 각 행은 열 key만 가진 평면 객체(빠진 key는 `null`), 값은 열 type에 맞는 string(한 줄 ≤ 500자)·유한 number·boolean·`null`. 중첩·배열·미지 key는 `malformed` |
| 문서 | items 1–500. 시도의 모든 생산자 합계 정규화 UTF-8 512 KiB(`diagnostic_total_too_large`) |

모든 텍스트(제목·설명·라벨·셀·키)에 ADR-0117 결정 7의 비밀 패턴을 적용한다(`secret_detected`). HTML·Markdown·수식·URL은 해석하지 않는 글자일 뿐이며 서버는 어떤 주소도 fetch하지 않는다. 초과·미지 필드는 422 `validation.failed`, `detail.fields[{ path, code }]`이고 아무것도 쓰지 않는다. 자동 절단은 없다.

**상한의 이유.** 셀 500자는 `expected`/`observed`와 같은 한 줄 기준이다. 설명 4,000자는 발췌 2,000자의 두 배로, 문단 몇 개의 «왜 문제인가»를 담고 원문 덤프는 막는다. 행 200·열 16은 화면의 표 영역에서 페이지·가로 스크롤로 읽는 표 크기다. 수량 상한만 곱하면 수 MB가 되므로 합계 512 KiB가 실제 상한이다: 같은 Source 유래 본문인 발췌의 시도당 256 KiB에 표 구조 오버헤드를 더한 두 배이고, 서버 JSON 본문 기본 한도(1 MiB) 안에서 한 요청으로 끝난다. summary 4,096 bytes는 표 하나도 못 담는 메타데이터 자리라 쓰지 않는다. items 500은 규칙 결과 상한 2,000의 4분의 1로, 진단은 주목할 항목만 담는다.

**멱등과 고침.** 서버가 정규화 본문(제어 문자 제거)의 digest를 저장한다. 같은 `(시도, producer)`에 같은 digest → `200 { requestId, attemptNo, producer, itemCount, duplicate: true }`, 다른 digest → `409 conflict.stale_write`. 생산자당 문서는 한 번 쓰면 바뀌지 않으며 고침은 새 시도다. `404 not_found`(요청·시도 없음), `409 conflict.attempt_not_succeeded`, `401 auth.token_invalid`(호출 중 토큰이 폐기·만료됨, 아무것도 쓰지 않음)는 의견 경로와 같다. 감사 `lifecycle.diagnostic.recorded`(subject `execution_request`; `attemptNo`, `producer`, `itemCount`, 본문 없음), 새 문서를 쓸 때만.

**읽기 (`platform:view`, menu `log-validation-requests`, 사람 세션만).** Round 시도만 답하고 suite item 시도·모르는/숨겨진 시도는 `ok` + `null`이다. 매 호출 트랜잭션에서 객체 가시성과 Round 원본 소유자의 `lifecycle.excerpt.read`를 다시 판정한다(근거 상태 읽기와 같은 권리).

- `logLifecycle.diagnostics` `{ attemptId, ruleResultId?, page, pageSize ≤ 100 }` → `{ access: 'granted' | 'no_permission', documents: [{ producer, producerVersion, schemaVersion, itemCount, createdAt }], rows: [{ producer, itemKey, origin, ruleResultId, evidenceCount, tableCount, rowCounts, bodyState, title }], total }`. 순서는 producer, 쓴 순서. 권리가 없으면 `title`은 `null`이고 나머지는 형태 메타데이터라 그대로 낸다(R5의 독립 메타데이터). 문서가 없으면 `documents: []`, `rows: []`. 권리가 있고 제목을 낸 호출은 `lifecycle.diagnostic.read`(subject `execution_request`; `attemptId`, `scope: 'list'`, 행 수)를 한 줄 쓴다.
- `logLifecycle.diagnosticItem` `{ attemptId, producer, itemKey, tableKey?, rowOffset? }` → `{ item: { producer, itemKey, origin, ruleResultId, title, explanation, evidenceRefs, bodyState, tables: [{ tableKey, title, columns, totalRows, rowOffset, rows }] } }`. 표마다 행 100개씩, `tableKey`+`rowOffset`으로 그 표의 다음 쪽을 읽는다. 권리 없음은 `forbidden`, 모르는 항목은 `ok` + `null`. 감사 `lifecycle.diagnostic.read`(`scope: 'item'`, `itemKey`, 본문 없음).

`bodyState`는 `live | erased_retention | erased_admin`이다. 지워진 항목은 `title`·`explanation`·셀·표 제목·열 라벨이 `null`이고 키·출처·규칙 연결·근거 위치·표 형태는 남는다. 새 표라서 삭제 원인을 열거형 열(`erased_cause`)로 저장하므로 원인을 낸다. 발췌 표의 `deleted_reason`은 관리자 사유 텍스트이고 열거형이 아니다(R3의 과거 발췌 행 `unknown`은 그대로).

**수명과 삭제.** 본문은 발췌와 같이 Round `closed` + `excerptRetentionDays`(suite 주체는 suite run 종료 기준) 뒤 지운다. 같은 일일 작업과 관리자 `excerptDelete`(Round·시도 범위)가 같은 저장 경로로 진단 본문도 지우며, 원인은 `retention`·`admin`으로 따로 기록한다. 수명 이유: 진단 본문은 발췌와 같은 Source 유래 텍스트다.

**저장 (B1 마이그레이션).** `log_lifecycle.attempt_diagnostic`(시도·workspace·producer·버전·schemaVersion·digest·바이트 수·actor·token, `(attempt_id, producer)` 고유)과 `attempt_diagnostic_item`(항목 키·순서·origin·`rule_result_id`·근거 jsonb·제목·설명·표 jsonb·`erased_at`·`erased_cause`). `platform_app`은 SELECT·INSERT만, 삭제는 발췌와 같은 `SECURITY DEFINER` 함수 경로, guard trigger가 그 한 가지 UPDATE만 허용한다. 열 이름·인덱스와 삭제 경로는 [04](../../../../apps/platform-api/docs/04-database-and-migrations.md#0134--attempt-diagnostics-1815-b1)가 소유한다.

**첨부 (R4).** schemaVersion 1에는 첨부 필드가 없다. 방향은 Source 소유 참조(형식 CSV·PDF·PNG, 내용 해시·크기·형식만 플랫폼에 저장, 열기는 Source 계약의 새 ACL 판정, 보관은 Source 수명이며 발췌 90일과 무관)다. 플랫폼 저장 첨부와 세션 전용 `uploadFile`의 worker 전용은 쓰지 않는다. 버전 2 필드로 여는 조건은 [backlog](../../../../.planning/backlog.md)의 #1815 행이 가진다.

## 작업자 입력 전달 (#1807)

**Candidate · 미구현.** [ADR-0152](../../../adr/0152-worker-input-delivery-source-owner-step.md)의 상세 계약 후보다. 소유자 확정·사내 적합성 확인 뒤 구현하며 endpoint 경로와 DDL은 정하지 않는다. 기존 Worker REST·SourceReadPort 동작은 그대로다.

### 해석 단계와 응답

논리 동작 이름 후보는 `resolveWorkerInput`이다. 작업자의 `requestId`, `attemptNo`, `sourceOwner`, `fileRef`, expected `sha256`를 받아 서버가 요청 주체의 고정 샘플 목록과 대조한다. Round와 회귀 항목 모두 claim에 고정된 순서·해시·manifest digest를 사용한다. 이유: 작업자가 다른 파일·시도의 읽기 권한을 만들 수 없어야 한다.

`fileRef`는 Source 종속 불투명 안정 참조로 유지한다. Source 어댑터만 실제 위치를 해석하고 URL·로컬 경로·스토리지 키를 DB의 `fileRef`로 쓰지 않는다. 응답 후보의 공통 메타데이터는 상태와 요청/시도 식별자이며 `ready`만 expected SHA-256, 만료 시각, 읽기 전용 전달 수단을 갖는다. 수단은 Source 소유 스트림, storage key broker, 짧은 TTL의 signed GET 중 하나다. 내부 키는 broker 안에 감추고 signed URL은 작업자 전달 응답에만 일시적으로 둔다. 영속 DTO·공개 딥링크에는 넣지 않는다.

| 상태 후보 | 의미와 작업자 동작 |
| --- | --- |
| `ready` | 현재 접근이 허용된 바이트 전달 수단. 읽은 뒤 별도로 해시 검증 |
| `absent` | 허가된 Source에서 원본 부재 확인. Rule FAIL로 바꾸지 않음 |
| `revoked` | 토큰·Source 접근 철회 또는 유효 claim 상실. 재발급·이어 읽기 중단 |
| `hash_mismatch` | Source가 확인한 바이트 해시가 고정값과 다름. 실행 금지 |
| `unsupported` | 해당 Source가 입력 전달을 지원하지 않음. 성공으로 대체하지 않음 |
| `temporarily_unavailable` | 일시 장애·전송 예산 초과. 제한된 재시도만 허용 |

인증·객체 가시성 판정 전에는 원본 존재 상태도 노출하지 않는다. 인증 실패·숨겨진 요청의 오류 봉투는 기존 서버 계약을 따르며 위 상태는 인증 이후의 전달 상태다.

### 권한과 수명

- 서비스 토큰 `validation.worker`와 현재 claim의 Actor·attempt·lease, workspace, Source ACL을 **매 접근** 서버에서 함께 판정한다. Source 권한을 토큰 scope로 대체하지 않는다.
- 새 전달 수단 발급은 유효 lease에만 허용하는 후보이며, 만료 시 기존 heartbeat로 연장/재획득한 뒤 다시 해석한다. 기존 큐의 늦은 result/fail 수락 규칙은 변경하지 않는다. 이유: 완료 결과 보존과 신규 원본 접근 승인은 다르다.
- 철회 뒤 재발급은 즉시 거절한다. 이미 발급한 signed GET은 만료까지 접근될 수 있고 진행 중 전송도 즉시 중단을 보장하지 못한다. TTL은 남은 lease·Source 정책 상한 중 짧은 값 이내로 제한한다. 즉시 철회가 필요하면 매 접근 검사와 활성 스트림 중단을 지원하는 게이트웨이를 선택한다. TTL 수치·허용 철회 지연은 Open이다.
- 대용량 전송 중에도 heartbeat를 유지한다. 취소·lease 재할당·권한 철회가 확인되면 전송·실행을 중단하고 임시 파일을 정리한다. 임시 스테이징도 Source 보관·삭제·사내 무반출 정책을 따른다.

### 무결성과 오류

작업자는 실제 끝까지 읽은 바이트의 SHA-256을 expected hash와 비교하고 사용자 파일 순서를 보존해 전체 manifest digest를 다시 계산한다. ETag를 SHA-256으로 쓰지 않는다. 부분 전송·절단·누락·해시 불일치는 성공 근거가 될 수 없다.

파일 접근 오류는 **Rule FAIL과 별개**다. 실행 전 실패는 기존 fail 경로로 시도를 종료한다. 부분 검증은 실제 검사하지 못한 필수 규칙을 `ERROR|NOT_CHECKED|SKIPPED`로 제출해 기존 verdict 계산을 따른다. 이미 확인한 FAIL이 있으면 기존 우선순위대로 verdict는 fail일 수 있다. 가짜 FAIL·PASS를 만들지 않는다. 재시도는 유효 lease·취소·전송 예산을 다시 확인하며 결과 멱등성은 ADR-0117 그대로다.

### 전송 한도와 기록 경계

파일 수는 기존 sampleSet 상한 안에서 정하고 파일별/총 바이트·동시 다운로드·전송 시간·재시도 수를 유한하게 제한한다. 스트리밍·백프레셔·취소를 지원하고 파일 전체를 플랫폼 메모리에 모으지 않는다. 구체 수치는 실사 항목이며 무제한 기본값은 허용하지 않는다.

호스트·스킴·포트 allowlist, redirect 재검사, DNS 해석 뒤 목적지 검증으로 SSRF를 막는다. 사용자 제공 URL을 직접 fetch하지 않고 Source가 해석한 목적지만 쓴다. 사내 목적지는 승인된 것만 허용하며 메타데이터 서비스·경로 탐색·임의 로컬 파일 접근을 차단한다. 업로드 MIME allowlist를 원본 로그 읽기 형식의 근거로 쓰지 않는다. 이유: 원본 입력과 수동 첨부는 다른 자원이다.

감사·서버/프록시/작업자 로그·추적·오류·알림에는 signed URL, query credential, 스토리지 키, 원본 경로, 토큰, 원문을 기록하지 않는다. 감사 후보는 request/attempt 식별자, 상태 코드, 바이트 수, 소요 시간뿐이며 원본 `fileRef`도 생략한다. 다운로드 credential은 메모리 수명 안에서만 다룬다.

### 적합성 확인과 Open decisions

공개 검증은 합성 파일로 분리 컨테이너 사이 공유 로컬 경로 없이 claim→해석→전송→SHA-256→result를 확인한다. 다른 Actor/attempt, 토큰 철회, URL 만료, hash mismatch, 부분 전송, lease 재할당, 전송 중 취소를 포함한다. 사내 실제 원본 적합성은 내부에서만 수행하며 경로·호스트·토큰·원문을 공개 CI/Artifact/AI에 옮기지 않는다.

| ID / 상태 | 선택지와 확인 질문 | 추천과 이유 |
| --- | --- | --- |
| I1 Open | Source 스트림/게이트웨이, storage broker, 임시 MinIO/S3 signed GET 중 어느 연결이 가능한가? 원본 위치·접근 주체·작업자 망 연결은? | 기존 Source 게이트웨이 우선. 복사를 줄이고 철회 판정을 한 곳에 둠. 공급자는 실사 전 미선택 |
| I2 Open | 짧은 URL TTL과 만료까지 철회 지연 허용, 또는 즉시 중단 프록시? | 철회 지연을 허용하지 않으면 프록시. 수치는 최대 파일·망 속도와 함께 확인 |
| I3 Open | 파일별/총 크기·동시 수·시간·재시도·임시 보관 상한은? | 측정한 최대 입력과 운영 예산에 맞춘 유한 상한. 업로드 32 MiB를 전용하지 않음 |
| I4 Open | 유효 lease에서만 새 전달 발급, 또는 별도 읽기 유예? | 유효 lease만 추천. heartbeat 재획득으로 재할당과 원본 접근 경합을 줄임 |

입력 전달은 미구현이며 I1–I4 답과 사내 적합성 조건이 갖춰질 때 구현 노드를 연다. 출력 리포트는 [#1815 설계](../../../design/features/log-lifecycle/diagnostic-report-parity.md)가 소유한다.

## Development project materials (#3933)

Project materials (자료) use the existing [default upload profile](attachments.md) at `POST /api/v1/platform/files` (32 MiB per file). It accepts XLSX, PPTX, DOCX, PDF, plain text and the image types in the attachment MIME allowlist. After `logLifecycle.projectCreate` returns the project ID, the registration wizard can link the caller's staged uploads in a separate action.

| Menu operation | Input | Right and result |
| --- | --- | --- |
| `logLifecycle.projectMaterials` via `menu-query` | `{ projectId }` | `platform:view` and project visibility in the actor's Workspace. Returns `{ rows: [{ id, name, sizeBytes, mimeType, uploadedByActorId, linkedAt }] }` in link order (ID breaks ties), or `ok` with `null` for a missing, hidden or foreign project. A visible project with no materials has `rows: []`. Visibility and rows come from the same database snapshot. |
| `logLifecycle.projectMaterialAttach` via `menu-action` | `{ projectId, attachmentIds }` with 1–10 distinct UUIDs | `lifecycle.round.manage` and project visibility. Links the caller's active unlinked default-profile uploads in the Workspace as one batch. Returns `{ attachmentIds }` in request order. |
| `logLifecycle.projectMaterialDelete` via `menu-action` | `{ projectId, attachmentId, reason }` | Workspace admin (`console:access`), session only, and project visibility. Returns `{ attachmentId, eventId }`. |

The actions require an `idempotencyKey`, use `concurrency: none`, and invalidate `logLifecycle.projectMaterials`. The attach batch is atomic. An unavailable upload or a wrong intake profile answers `attachmentIds.<index>: invalid`. A missing or hidden project, or a file outside the target project's active materials on delete, returns the action envelope with `outcome: not_found` (HTTP 200). Byte downloads return HTTP 404 for archived or missing files and HTTP 403 when the parent denies access.

Delete returns `reason / malformed` if the reason is missing, is not a string, or contains NUL or an unpaired UTF-16 surrogate. It then applies the [item file deletion reason rules](#item-attachments-3807-b), including a trimmed length of 1–500 characters. The deletion marks the attachment archived, records the reason in the append-only tombstone and schedules byte erasure in the same transaction. Linked materials are retained with their project until an admin deletes them.

The list returns metadata only. Each admitted byte read through `GET /attachments/:id/download` uses the `development_project` reader and commits one body-free `attachment_read` row before storage access. If the audit write fails, the read fails. Attach and delete write body-free `lifecycle.project.materials_attached` and `lifecycle.project.material_deleted` events in their write transaction.

## Received Round logs (#3933)

Contract for [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md) and the [workspace design §15](../../../design/features/log-lifecycle/README.md#15-받은-로그와-개발-건-작업-공간-3933). Implemented server operations cover archive staging, opening, listing, downloading and admin deletion. The server also provides audited entry preview, lease-bound worker file reads and the development workspace projection.

### Intake

Upload profile `log-archive`: extensions `.gz`, `.zip`, 32 MiB per file (`UPLOAD_FILE_MAX_BYTES_BY_PROFILE['log-archive']`), magic-byte check (gzip `1f 8b`, zip `PK\x03\x04`), SHA-256 of the stored file. The bounded archive inspector returns ordered `archiveEntries` on the upload receipt. Intake saves the entries and archive SHA-256 in the same attachment row from the bytes it stores. Staged inspection and Round opening use the saved manifest. The lease-bound worker read and index builder verify the stored archive SHA-256 before inflating. Refusals do not cut: an archive over any [ADR-0184 limit](../../../adr/0184-received-logs-stored-as-archive-attachments.md) is refused whole, counting inflated bytes itself and never trusting the declared size. Unsafe entries (`..`, absolute or drive paths, nested archives, encrypted entries, symlinks, NUL or UTF-16 text) are refused. An entry name must fit the file reference and preserve its identity under the evidence parser's whitespace normalization. A trailing whitespace character causes `entry_name_invalid`. The inspector reads; it does not store inflated bytes. Contract: [attachments.md](attachments.md).

### Reads

| Read | Params | Answers |
| --- | --- | --- |
| `logLifecycle.roundLogInspect` (`lifecycle.round.manage`) | `{ attachmentIds: uuid[] }`: unlinked `log-archive` uploads of the caller | `{ rows: [{ attachmentId, fileName, archiveSha256, ok, entries: [{ entryName, contentSha256, lineCount, byteCount, order }], error: { path, code } or null, totals: { files, bytes, inflatedBytes } }] }`. Returns one row per requested ID in input order. A refused row has `ok: false`, `fileName: null`, `archiveSha256: null`, `entries: []`, `totals: null` and an indexed `error`. A valid row has `ok: true`, its entry order from the archive, and `error: null`. A batch budget failure uses `log_total_too_large`. |
| `logLifecycle.roundLogEntryPreview` (`platform:view`, session and Round visibility) | `{ roundId, fileRef, line, limit }`. `fileRef` is the pinned `attachmentId#entryName`, `line` is the one-based first physical line, and `limit` is 1–500. | `{ fileRef, sha256, lineCount, rows: [{ row, cells }], nextFrom, truncated: { columns, cells }, encodingReplaced }`. `sha256` hashes the selected entry's inflated bytes. `lineCount` comes from the Round manifest. Send `nextFrom` as `line` for the next window. `null` indicates the last window. |
| `logLifecycle.roundLogFiles` (`platform:view`) | `{ roundId }` | `{ roundId, seq, rows: [{ order, fileRef, entryName, attachmentId, contentSha256, lineCount, byteCount, result }] }` in stored entry order. A visible Round with no active entries has `rows: []`. Missing, hidden and other-Workspace Rounds return `ok` with `data: null`. |

The list and archive downloader use the same immutable Round ownership rule. The list reads visibility, active attachments and results in one read-only `REPEATABLE READ` snapshot. `contentSha256` and `byteCount` describe the inflated entry. The most recent successful attempt is ordered by end time, start time and ID. A `FAIL` result whose normalized evidence matches this entry's `fileRef` and content hash yields `fail` (실패). Other entries yield `pass` (통과) when that attempt's verdict is `pass`, or `unconfirmed` (미확인). With no successful attempt, a failed or expired attempt yields `unconfirmed`. With no finished attempt, the result is `pending` (대기).

The preview envelope returns `ok` with `data: null` and `preview.not_found` for an unknown entry, missing bytes, an inactive attachment or a hidden Round. Only a caller authorized by the attachment's Round read gate receives `error` and `preview.line_out_of_range` for a line beyond the pinned count. An invalid request returns `error` and `invalid round log entry preview params`. Invalid archive integrity returns `error` and `preview.unsupported`, and preview size or deadline violations return `too_large` or `timeout` with `preview.too_large` or `preview.timeout`. All refusals carry `data: null`.

A preview counts CRLF, CR and LF as one line break each, including before or within the requested window. UTF-8 BOM is skipped and replacement characters in returned lines set `encodingReplaced`. For each physical line the draft format policy chooses tab, then comma, or one cell when neither occurs. Cells are positional. The draft 2.0 marker and type-specific column names await confirmation. The response keeps up to 200 columns and 2,000 UTF-16 units per cell, marks clipping in `truncated`, and ends a window before a row that would take it over 2,000,000 UTF-16 units. A requested line over 4 Mi UTF-16 units ends an existing window at that line or returns `preview.too_large` when it is the first requested line.

`roundLogFiles` returns metadata without a read audit. Entry preview and download use the [attachments read gate](attachments.md). The gate commits one `attachment_read` row before opening storage. Missing-entry and out-of-range refusals skip the byte-read audit. For preview the audit stores the requested `{ from: line, limit }` and the usual attachment, Round and actor identifiers. A failed audit fails the read.

Inspect and open judge the Round budget from the stored entry counts, compressed sizes and inflated byte totals. The budget query reads those scalars without accessing the manifests. Uploads without a stored manifest are ineligible. The manifest query reads only eligible uploads before the first budget refusal, in a prefix bounded by the 1,000-entry Round limit. The first upload that exceeds any limit and all subsequent rows report `log_total_too_large`. Inspect uses one read-only `REPEATABLE READ` transaction for both queries, so a purge between them cannot change which uploads supply the result.

### Writes

| Action | `input` | Concurrency |
| --- | --- | --- |
| `logLifecycle.roundOpen` (extended) | `projectId`, exactly one of `sampleSet` or `logUploads` (`{ attachmentIds: uuid[] }`, 1–1000), `note?`, `expectedStage?`, `expectedRoundSeq?` | none (`idempotencyKey`) |
| `logLifecycle.roundLogFileDelete` (session with `console:access`) | `attachmentId`, `reason` (1–500) | none |

`roundOpen.expectedRoundSeq` is an optional positive safe integer. For a numbered destination, send the `project.nextRoundSeq` shown when the user chooses the batch. The server compares it with the next sequence under the project row lock, before reading or consuming staged attachments. A mismatch returns `invalid` with `expectedRoundSeq: round_seq_changed`, opens no Round, and leaves staged attachments available. When omitted, the server allocates the next sequence as usual. A same-key replay with the original input still returns the saved receipt when authorized, even after the allocated sequence advances.

With `logUploads` the dispatcher checks replay under the idempotency lock before the handler reads project or attachment rows. The server locks the visible project and checks its stage and optional sequence, locks the caller’s Workspace attachments by ascending UUID, and checks staging eligibility and batch totals from the stored metadata. It builds `sample_set` server-side (`fileRef` = `attachmentId#entryName`, `sha256` = entry `contentSha256`, `sourceOwner` = `platform-attachment`, order = name order of all entries across the uploads), writes the `round_log_file` rows and links the attachments with parent kind `validation_round_log` in one transaction with the existing `lifecycle.round.opened` audit and a `round_logs_opened` development event. Staging expiry uses the database wall clock after the attachment lock wait. The replay receipt commits in the same transaction. The `round_logs_opened` event records `{ roundId, roundSeq, fileCount }` and the [rollback visibility field](#history-and-sequence-allocation). The project history applies immutable Round visibility before paging or counting these events. One refused upload refuses the whole call and opens nothing. Existing Round rules apply unchanged (`projectId: project_not_open | open_round_exists | not_found`, immutable `sample_set`). Sending both `sampleSet` and `logUploads`, or neither, is `malformed`.

`requestCreate` accepts an open Round with received logs. The claim contains the pinned sample list and manifest digest, and the lease holder reads the entries through the worker file route.

`roundLogFileDelete` resolves the attachment to its visible Round and takes that Round's project lock. It archives the whole uploaded archive, so all of its entries disappear from `roundLogFiles` and a new download returns 404. Entry previews and worker reads still waiting for a read slot also return their missing-file outcomes. In the same transaction it queues byte erasure, records the trimmed reason in `round_log_file_deletion`, appends the `round_log_file_deleted` development event and writes the `lifecycle.round.log_file_deleted` audit on the Round. The audit and action receipt carry `{ attachmentId, eventId }` where `eventId` identifies the tombstone. The development event adds `roundId` and uses Round visibility before paging or counting. A fresh request for an unknown, hidden, foreign, unlinked or already deleted archive returns `not_found`. For a matching key the dispatcher rechecks the Round archive named by the request and receipt under the same project lock, then rechecks current delete authority. Loss of Round visibility returns `not_found` if the caller retains the delete right. A caller who retains visibility and authority gets the saved receipt without another tombstone, event or audit. The manifest, file rows and evidence references remain available as historical records. Retention follows the development project with no automatic expiry. The delete action invalidates the active file list, project history, entry preview and Round workspace.

Field errors (strict; an unknown key is `unexpected_field`):

| Path | Codes |
| --- | --- |
| `expectedRoundSeq` | `malformed`, `round_seq_changed` |
| `logUploads.attachmentIds` | `required`, `too_many` (above 1000), `duplicate` |
| `logUploads.attachmentIds.<i>` | `not_found` (unknown, other Workspace, archived, expired or missing stored manifest), `forbidden` (uploaded by another actor), `not_unlinked` (already linked to a parent), `wrong_profile` (intake other than `log-archive`), `too_large` (stored archive size over 32 MiB) |
| `projectId` | `log_total_too_large` (the call would push the Round over 1 GiB compressed, 2 GiB inflated or 1,000 files in all entries) |
| `attachmentId` (of `roundLogFileDelete`) | `required`, `malformed` |
| `reason` (of `roundLogFileDelete`) | `malformed`, `required`, `too_long`, `secret_detected`, `contains_email`, `contains_file_name` |

### Worker REST: identity and file read ([ADR-0117 amendment 4](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md#개정-4-2026-12-09-3933))

| Route | Body | Answers |
| --- | --- | --- |
| `POST /claim` (extended) | `{ engineProfiles?, worker?: { kind, name? } }` | as before; `worker` is stored on the new attempt. `422 validation.failed` with field `worker.kind` (`malformed`, `too_long`, `secret_detected`) or `worker.name` (`malformed`, `too_long`, `secret_detected`); nothing is claimed. |
| `GET /requests/:id/files/:order` | Path `order` (positive decimal from the claim's pinned sample set), query `attemptNo` (one-based decimal, up to 9 digits) | `200` inflated entry bytes (`Content-Type: text/plain; charset=utf-8`, `X-Content-SHA256`) · `404 not_found.record` (request or order unknown in this workspace, request without a Round, or pinned entry whose storage object is missing) · `409 queue.lease_lost` (request is not `claimed`, lease has ended, or caller or attempt no longer matches) · `403 permission.denied` · `401` · `422 validation.failed` (missing or invalid `attemptNo` or an unexpected query key, with its field path) · `502 storage.unavailable` (storage unavailable or archive verification unsuccessful) |

`worker.kind`: `^[a-z0-9_-]{1,32}$`; `worker.name`: trimmed, ≤ 80 characters, control characters removed. Both are **display only**: `verdict`, result acceptance, Gate availability, regression comparison and VF snapshot receipt never read them (pinned by the existing amendment 2 decision 10 tests, extended). The file read is allowed only while the caller's token Actor holds the live lease of that claimed request; it writes one `attachment_read` row (`via: worker`) before reading bytes and fails when that row cannot be written.

Use `request.id`, `attempt.attemptNo` and the desired entry's `order` from the claim response. Keep `fileRef` for referring to that entry in result evidence. The numeric path keeps archive entry names out of access logs and fits the edge request-line limit independently of name length. Send the service token.

Inside the archive reader slot, the server checks the worker's authority and locks the active attachment row through the audit commit before opening storage. If deletion commits first, the read returns `404 not_found.record`. After verifying both SHA-256 values and staging the inflated bytes, it checks the lease, Actor, attempt and token again before releasing the stream. Both transactions use the [read deadline](attachments.md#read-gate), including checkout and lock waits. A deadline during either check returns 502 `storage.unavailable` without sending entry bytes. The response uses `Cache-Control: no-store`.

```sh
curl --fail --silent --show-error -H "Authorization: Bearer ${VALIDATION_WORKER_TOKEN}" \
  "${PLATFORM_BASE_URL}/api/v1/validation-queue/requests/${REQUEST_ID}/files/${ORDER}?attemptNo=${ATTEMPT_NO}"
```

### Workspace read

`logLifecycle.roundWorkspace` uses `platform:view` and accepts `{ projectId }`. An unknown, foreign or hidden project returns `ok` with `data: null`. An invalid project ID returns `error` with `data: null`. The response contains `{ project, materials: { rows }, rounds }` in a single read snapshot. Materials use the `projectMaterials` shape. Visible Rounds appear newest first with a `roundLogFiles` summary, the latest attempt by start time, its body-free latest opinion per item, and the current VF snapshot summary (request, attempt, revision, item count and recording time). The summary keeps pinned entries in stored order, uses `seq` for the entry order, and includes `deleted: true` when the archive is absent from the active attachment list.

| Field | Value |
| --- | --- |
| `project.nextRoundSeq` | Next Round sequence (`coalesce(max(seq), 0) + 1` over all Rounds of the project, matching `roundOpen`) when the caller holds `lifecycle.round.manage`; `null` otherwise so hidden Rounds are not disclosed to viewers who cannot open Rounds. Older servers may omit the field. |
| `project.gateAvailability` | For the visible open Round, `{ allowed, reasons }` reports whether the caller can record any Gate decision and the existing Gate refusal codes if blocked. It applies the same decisive-attempt and eligibility rules as `roundDetail`. Permission and attempt reads use the workspace snapshot. `null` when no open Round is visible. |
| `rounds[].resultSent` | Latest `result_sent` by project event sequence for that Round, as `{ at, recipient, actorId }`, or `null` before any send. Anyone who can see the Round in this workspace can see its recipient. Older servers may omit the field. |
| `rounds[].latestCompletedVerdict` | Verdict of the latest successful submission, even while a newer request is queued or running. `null` before the first verdict. |
| `rounds[].latestCompletedRequiredUnchecked` | The same successful attempt's `requestDetail.attempts[].requiredUnchecked` count of required `ERROR`, `NOT_CHECKED` and `SKIPPED` results, under the request detail's visibility rules. `0` means no stored rules in these buckets, including an accepted empty submission. `null` means there is no successful attempt or the count cannot be confirmed. Older servers may omit the field. |
| `rounds[].latestCompletedRequiredUncheckedSubject` | The `{ requestId, attemptId }` of the same admitted successful attempt counted above. This matches the decisive reference in the Round detail for the same snapshot. `null` when the count is unavailable, with neither ID exposed by this projection. Older servers may omit the field. Results links pin both IDs and recheck admission on open. |
| `rounds[].latestRequestCreatedAt` | The latest request's `createdAt`, ordered by creation time then ID descending. `null` before the first request. |
| `rounds[].latestAttempt.startedAt` and `.endedAt` | The latest attempt's execution window. `latestAttempt` is `null` before the first attempt and `endedAt` is `null` until it ends. The request and attempt are selected independently. |
| `rounds[].vfSnapshot.pendingCount` | Decidable items in the returned snapshot whose current decision is missing or stale under the four item-binding digests. A recorded Gate decision has no effect on the count. |
| `rounds[].roundLogFiles.rows[].firstFailure` | The lowest `FAIL` evidence line from the latest successful submission, matched by the same pinned file reference and content hash as the file result, as `{ line, ruleId }`. Ties use ascending rule ID. The field is `null` when matching evidence is absent or the archive is deleted. |

The workspace derives `failureCount` and `ruleChanges` from `FAIL` evidence on each Round's latest successful attempt. `ruleChanges` lists nonzero `{ ruleId, failDelta }` against the immediately preceding visible Round number. A missing or hidden predecessor yields `null`. File results follow the active list's matching rule for pinned reference and content hash, including after the archive is deleted. Rule-level counts include all normalized `FAIL` evidence. File rows carry `change: null` because their pinned references identify a file in a single Round.

Round open, Gate decisions, project material attach/delete, archive deletion and `roundResultSend` invalidate the workspace endpoint. `roundResultSend` also invalidates `projectEvents`. The workspace reader follows the refresh epochs of `requests` for request creation and `vfReviewItems` for item decisions. Those actions declare invalidation in their own menus. See [design §15](../../../design/features/log-lifecycle/README.md#15-받은-로그와-개발-건-작업-공간-3933).

See [`roundResultSend`](#record-a-round-result-send-3933) for the recorded `result_sent` event and its payload.

### Storage

`log_lifecycle.round_log_file`, `log_lifecycle.round_log_file_deletion`, `execution_attempt.worker_kind` / `worker_name`, attachment parent kind `validation_round_log`, intake profile `log-archive`, event kinds `round_logs_opened` and `round_log_file_deleted`: see [04 §Received Round logs](../../../../apps/platform-api/docs/04-database-and-migrations.md#received-round-logs-3933).

## Screen reads (node f, #1447)

`logLifecycle.queueStatus {}` belongs to `log-validation-requests`, requires only the existing `platform:view`, and answers `{ runWindow, immediateLimit, engineProfiles, defaultEngineProfile, serverAt, withinWindow, unclaimedProfiles }`. Settings come from the workspace's existing queue settings/defaults; `serverAt` is the database instant and `withinWindow` uses that instant.

`unclaimedProfiles` lists exact, non-null profile refs with a visible request that has been queued for at least two configured lease periods (10 minutes by default) and is eligible to claim now. A Round request must belong to a readable open Round; a suite request counts only for the actor who registered its run (lifecycle never reads log-datasets, so a shared dataset's other readers get no note; widening this needs a dataset-access port and is not implemented). The query applies the same run-window, immediate and `notBefore` checks as claim. The immediate and suite concurrency quotas apply when registering a request. Any attempt started within the same lookback for that exact profile in the workspace suppresses the signal, and so does a `claimed` request of that profile whose lease is still live (a worker busy with a long run is deployed, only not polling). The lookback is `UNCLAIMED_PROFILE_LEASE_PERIODS` (2) times `leaseSeconds` in `queue-read.ts`: one lease period for a worker to finish or lose a run, one more for it to poll again. The signal is read-only and derived from existing rows; it adds no write to the claim path and no migration. The array returns up to 50 distinct refs, oldest qualifying queue entry first, with ties ordered by profile ref. Further refs are omitted.

`roundDetail.gateAvailability` is `{ targetStage, projectVersion, reasons[], decisions: { approved, rejected, exception }, basis }`. Each decision is `{ allowed, reasons[] }`. Reasons are the existing action-rule codes: `session_required`, `permission_denied`, `project_not_open`, `round_not_current`, `round_stage_mismatch`, `verdict_not_pass`, `exception_not_needed`, `software_required`; approving decisions also report `round_owner_unresolved` or `round_owner_mismatch`. The read applies the current actor's existing Gate capability and the same pure target/verdict rules as `gateDecide`; it exposes no excerpt or new permission. A token can read the Round but receives `session_required`; the read does not attempt a sensitive mutation check for a token.

The availability/basis is a hint from independent reads, not an atomic authorization or a reservation. `gateDecide` remains authoritative under its project/Round locks and checks `expectedVersion` against the project version. Request date filters use page keys `requestedFrom`/`requestedTo`, mapped to API `from`/`to`, so they do not collide with global Context keys. The UI preserves conflict/error drafts; unknown/error retries use the Kernel result's identical-request retry. All final Gate history entries retain their original frozen basis.

## VF review

This section specifies the transport contract for [ADR-0181](../../../adr/0181-verification-item-decisions.md) and the [data model and screen design](../../../design/features/log-lifecycle/README.md#14-vf-검토). Implemented in #3422–#3425 (v0.56.0). See the design for the [Round lifecycle rules](../../../design/features/log-lifecycle/README.md#round-상태와-vf-검토).

### Worker REST for VF review

All routes are `POST`, set `tokenCallable: true`, and use the `/api/v1/validation-queue` prefix. The [existing worker guard](#worker-rest-token-only-v0) requires a service token with the `validation.worker` scope. Authentication failures use the existing token codes (401). A session or a token without that scope gets 403 `permission.denied`. Before looking up the target, lease or receipt, the server checks the Workspace and the original Round's [immutable Model/SW and current ACL](../05-permission-policy.md#vf-review-permissions). An absent or hidden target gets 404 `not_found.record`. A call over the request limit gets 429 `rate_limited.actor` with `detail.retry_after_seconds` and `Retry-After`, as on `/claim`.

The VF worker request bodies are public contracts in `@ap/contract-schemas`. VF is the first external worker and uses these routes, so the release bundle provides machine-checkable request shapes alongside the validation queue contracts.

| Route | Body | Answers | Implementation |
| --- | --- | --- | --- |
| `/requests/:id/attempts/:attemptNo/vf-review-snapshots` | `{ schemaVersion: 1, verdictRevision, snapshotDigest, items, remerge? }`. For a remerge, `remerge: { followupId, attemptNo, baseVerdictRevision }` is required | 200 `{ requestId, attemptNo, verdictRevision, payloadDigest, itemCount, followupId }`. The first snapshot has `followupId: null` | #3422 handles the first snapshot and returns 409 `conflict.stale_write` for a body with `remerge`. #3424 adds the remerge branch, which needs the follow-up table and lease |
| `/vf-followups/claim` | `{ engineProfiles?, decisionProvenance?: true, carriedDecisions?: true }`. The body is read non-strictly; only the boolean `true` declares a capability, and anything else or an absent field is the same as not declaring it (no 422). `engineProfiles` is validated like `/claim` and a malformed declaration is a 422 `validation.failed` (see the follow-up engine profile paragraph below). `carriedDecisions` is the declaration for an apply that holds a carried decision ([Binding digests and carried decisions](#human-actions)) and decides eligibility; `decisionProvenance` decides the shape | 200 `{ request, attemptNo, leaseExpiresAt }` or 204. The request carries `{ id, kind, requestId, roundId, runId, verdictRevision, decisionSetDigest?, decisions? }`. Decision fields are present only for `apply`; their shape depends on the declaration ([Apply claim, `decisions[]`](#decision-rules-and-auto-classification-3933)) | #3424, #3572, #3933 |
| `/vf-followups/:id/heartbeat` | `{ attemptNo }` | 200 `{ leaseExpiresAt }` or 409 `queue.lease_lost` | #3424 |
| `/vf-followups/:id/result` | `{ attemptNo, outcome: 'succeeded', decisionSetDigest, exportDigest, reportRef }` for `apply`, `{ attemptNo, outcome: 'unchanged', verdictRevision }` for `remerge`, or `{ attemptNo, outcome: 'failed', failureCode }` for either kind | 200 `{ followupId, attemptNo, state, resultDigest }`. Submit a changed remerge through the snapshot route | #3424 |

The request validators are `vfReviewSnapshotInputSchema`, `vfFollowupClaimInputSchema`, `vfFollowupHeartbeatInputSchema`, and `vfFollowupResultInputSchema`. The corresponding artifacts are `vfReviewSnapshot.json`, `vfFollowupClaim.json`, `vfFollowupHeartbeat.json`, and `vfFollowupResult.json`. The [schema guide](../../../../packages/sdk/contract-schemas/AGENTS.md#vf-worker-contract-what-only-the-server-checks) lists the checks that require the server.

**Claim capability declarations (#3933 node k2).** The claim parser validates `engineProfiles` like `/claim`, reads `carriedDecisions` and ignores every other field. Only the boolean `true` declares a capability; an absent field or any other value leaves it undeclared and is not refused. The `/contract-schemas` claim artifact therefore leaves the body open and both capability fields unconstrained, and states the `true`-only rule in their descriptions. See [Binding digests and carried decisions](#human-actions) and [Apply claim, `decisions[]`](#decision-rules-and-auto-classification-3933).

**Snapshot admission.** Only requests linked to a Round are eligible. A regression suite item request gets 422 `validation.failed` (`requestId / round_required`). For a first snapshot, the path must name a `succeeded` attempt of the original request (409 `conflict.attempt_not_succeeded` for any other state). For a remerge, the path names the attempt pinned by the first snapshot. The server uses the original request's canonical UUID as the VF `runId`.

`snapshotDigest` is `snapshot_digest` from the VF input manifest that pins the run's inputs, tools and configuration. The body carries it once as a submission binding shared by all items. It is stored on each decision and hashed into the decision digest, and it does not decide whether a decision is valid (see «Binding digests and carried decisions» under [Human actions](#human-actions)). `verdictRevision` identifies the revision of the merged VF proposal being published for review. AP computes `payloadDigest` from the validated `{ requestId, attemptNo, body }` with the canonical JSON method specified under [Human actions](#human-actions), preserving the submitted array order. It checks the identity of the publication body and its request and attempt. A remerge with the same inputs can retain `snapshotDigest` and publish a new `verdictRevision`.

The publication key is `(workspaceId, requestId, verdictRevision)`. After verifying target access, check the stored revision first. A worker with Round access gets the original first-snapshot response for the same payload. A remerge replay also requires the original follow-up attempt's worker Actor. Another Actor gets 409 `queue.lease_lost`. Reusing a publication key with a different payload gets 409 `conflict.stale_write`. The same code applies to a first submission with `remerge` or a later submission without it. Attempts, snapshots and follow-ups that point to different original requests get 404 `not_found.record`.

A new remerge snapshot must name a `remerge` follow-up and pass the **same result admission rule** as `/result` below. Its `baseVerdictRevision` must match both the request's pinned base and the current revision (409 `conflict.stale_write` on a mismatch). Append the snapshot and transition the follow-up to `succeeded` in one transaction. A late remerge can transition from `queued` or `expired` to `succeeded` and is audited with `late: true`. Snapshot admission can complete work from the original successful attempt or an eligible follow-up attempt after the Round closes.

**Follow-up engine profile (#3572, ADR-0117 amendment 6).** The optional `engineProfiles` field uses the same [list validation, exact comparison and 422 field codes as `/claim`](#worker-rest-token-only-v0). A declaration matches the original execution request's stored `engine_profile_ref`. With the field omitted, including a legacy `{}` body, only follow-ups of requests with a null ref are eligible. The queued candidate query applies the filter before `for update skip locked` on every new delivery, including after lease expiry. A malformed declaration is refused before expiry processing or delivery. The claim uses the shared 16 KiB VF follow-up body limit.

**Compatibility with VF-c.** VF from commit 774df3f (VF-c) sends `decisionProvenance: true` and `carriedDecisions: true` on every follow-up claim and may send `stableKey`, `recommendation` and `logRefs` on snapshot items. This AP reads the follow-up claim non-strictly (#3933 node k3): it honours `carriedDecisions` and `engineProfiles` and ignores `decisionProvenance`, which only matters once rule or auto decisions exist (node kW, next release). It accepts those snapshot item fields (node k2). An AP without k2 and k3 answers 422 to those requests, so deploy VF-c only against an AP that includes both (this release or later) and never pair it with an earlier AP.

**Follow-up delivery.** Use the [existing queue lease rules](#worker-rest-token-only-v0) and the [follow-up state table](../../../design/features/log-lifecycle/README.md#상태-전이). A claim first processes accessible expired leases in the Workspace regardless of profile. It then claims one accessible `queued` row for an `open` Round in ascending creation time and ID order, skipping locked rows. A queued request in a closed Round is ineligible for new delivery and does not expire by itself. It keeps the open slot until a person cancels it, subject to the recovery and late-result rules for previously delivered attempts. A claim without `carriedDecisions: true` skips an `apply` that holds a carried decision, on the same terms as the next sentence (the rows behind it stay reachable, no attempt is consumed, the request stays `queued`). An `apply` whose frozen decision set holds a row of source `rule` or `auto` is claimable only by a claim that declared `decisionProvenance: true`; for any other claim that row is skipped without blocking the rows behind it, consumes no attempt and stays `queued` ([Worker capability](#decision-rules-and-auto-classification-3933)). If a frozen decision reason would be refused by VF, retire that apply through the stored `queued → cancelled` transition without leasing or consuming an attempt. Record one `lifecycle.vf_followup.reason_reentry_required` audit event on the follow-up in the same transaction, without the reason text. After committing the retirement and releasing the open slot, the same poll looks for the next row in a fresh transaction. Future polls skip the retired row. If nothing is claimable, return 204. There is no execution window for follow-up claims. Leases use the Workspace's existing `leaseSeconds`. Each new delivery increments `attemptNo`. An expired lease at the delivery cap moves the request to `expired`. The latest lease-expired attempt requeued as `queued` can recover its lease by heartbeat from its owning Actor before a new delivery, keeping its `attemptNo`. Heartbeats from a previously delivered attempt follow these lease rules after Round closure as well. This endpoint uses the existing queue's 409 `queue.lease_lost` for both cancellation and lease loss, including exhaustion. In either case the host stops dispatch for that attempt and runs the same local cleanup.

**Result admission.** For both `/result` and a remerge snapshot, require the Actor that owns the named attempt. Accept the current `claimed` attempt, or accept the latest lease-expired attempt in `queued` or `expired` if it has not been taken over. The latter is a late result. Cancellation, another worker or attempt, and other ineligible states return 409 `queue.lease_lost` for an unseen result. If a late snapshot from remerge #1 is accepted first and advances the current revision, remerge #2 cannot publish a snapshot against the old base. Its snapshot gets 409 `conflict.stale_write` and #2 finishes with `/result { attemptNo, outcome: 'failed', failureCode }`.

The result key is `(workspaceId, followupId, attemptNo)`. After checking target access and the attempt's Actor, check the receipt slot before judging admission or applying the kind-specific 422 rules. If the slot is filled, the same normalized digest returns the original response, including the snapshot response when a snapshot filled the slot. A different digest returns 409 `conflict.stale_write`. Apply the admission rule to unseen results. The result of a successful `apply` must carry the pinned `decisionSetDigest` (409 `conflict.stale_write` on mismatch). It belongs to that pinned set even if current decisions changed during delivery. A remerge snapshot, an `unchanged` result and a failed result for the same attempt share one receipt slot under the follow-up row lock. Changing an accepted outcome returns 409 `conflict.stale_write`. An unseen `unchanged` result follows the same admission rule and its `verdictRevision` must equal both the pinned base and the current revision (409 `conflict.stale_write` on mismatch). It records `succeeded` with `unchanged: true` and appends no snapshot. An unseen `apply` result with `outcome: 'unchanged'` gets 422 `validation.failed` (`outcome / unsupported_for_kind`). An unseen `remerge` result with `outcome: 'succeeded'` gets 422 `validation.failed` (`outcome / snapshot_required`). `failureCode` identifies the worker's failure reason and is required for `outcome: 'failed'`.

**Worker audit.** Successful transitions and their audit rows commit together. Each event carries the authenticated worker Actor and token ID. For lease expiry, this is the caller whose claim processes the expiry. Heartbeat lease recovery adds no audit row, as in the original validation queue.

| Event | Subject | Detail |
| --- | --- | --- |
| `lifecycle.vf_snapshot.recorded` | Original `execution_request` | `attemptNo`, `verdictRevision`, `itemCount`, `followupId` (null for the first snapshot) |
| `lifecycle.vf_followup.claimed` | `vf_followup_request` | `kind`, `attemptNo` for a new delivery |
| `lifecycle.vf_followup.lease_expired` | `vf_followup_request` | `kind`, `attemptNo`, destination `state` (`queued` or `expired`) |
| `lifecycle.vf_followup.reason_reentry_required` | `vf_followup_request` | `kind: 'apply'`, existing `attemptNo` |
| `lifecycle.vf_followup.completed` | `vf_followup_request` | `kind`, `state` (`succeeded` or `failed`), `attemptNo`, `late`, and `unchanged: true` for an unchanged remerge |

A changed remerge records both the snapshot and the completion events. An unchanged remerge records only `lifecycle.vf_followup.completed`. Replays add no audit row. Store the event detail schemas in the shared log-lifecycle audit contract (`packages/feature/shared/src/audit/log-lifecycle.ts`).

**Snapshot items.** Each `items[]` entry is `{ itemId, itemKind, reviewKind?, reviewState, holdReasonCode?, candidateReasonCode?, checkIds, memberCount, claimDigest, membershipDigest, evidenceDigest, ruleDigest, contentRef, membersRef, evidenceRefs, ruleResultIds? }`. VF's `itemKind` describes the unit (`single` has one member, `group` has at least two). The adapter can still send `reviewKind: defect_candidate|review_candidate`. See the [snapshot item additions](#vf-review-item-model-3933) for how the server derives the stored value. `reviewState` is `decidable|hold`. `holdReasonCode` comes from VF `ReviewItem.hold_reason_code`, which uses VF `RunStep.waits[].reason_code`. It is required for `hold` and prohibited for `decidable`. The optional `candidateReasonCode` identifies the adapter's basis for proposing the item.

Item IDs are unique in the snapshot. Check IDs and rule result IDs are each unique within an item. `ruleResultIds` expresses an explicit mapping to rule results on the path attempt (422 `validation.failed`, `not_in_attempt` otherwise).

VF references (`contentRef`, `membersRef`, `evidenceRefs[]`, `reportRef`) carry `{ artifactId, sha256, mediaType, locator, contentClass, lineRange? }`. A locator has the form `artifact:<id>`, with the same ASCII identifier syntax as `artifactId`. The SDK and JSON Schema enforce this syntax and the parameter-free MIME syntax. `contentClass` is `internal|synthetic`. Line ranges are inclusive positive integers `{ start, end }` with `end >= start`. VF references stay in their own form. An explicit rule mapping links to AP evidence through the existing rule read, and its excerpt body uses the existing Source ACL. An authorized resolver interprets VF references. A locator is an identifier for that resolver, never a UI URL. Worker payloads exclude raw logs, excerpts, source paths and secrets.

**Input limits.** IDs, revisions, check IDs and reason codes use 1–200 ASCII characters (`[A-Za-z0-9][A-Za-z0-9._:-]*`). For a reason code, the UI resolves approved copy and shows a generic message and the identifier when the code is unregistered. Locators allow up to 209 characters including the prefix. `mediaType` allows up to 100 characters in MIME format without parameters. AP row and path IDs are UUIDs. Digests use 64 lowercase hex characters. Numeric fields are JSON safe integers, with both `attemptNo` values and `memberCount` positive. A snapshot carries 0–500 items. Each item carries 1–100 check IDs, 1–20 evidence references and 0–20 rule links. Snapshot transport and normalized JSON limits are set from the measured maximum-size fixture. The other VF routes have a 16 KiB transport limit. A body over its transport limit gets 413. Field or normalization errors get 422 `validation.failed` with `detail.fields` codes such as `required|malformed|unexpected_field|duplicate|too_many|too_long|secret_detected`. Reject control characters, line breaks, unpaired surrogates and secrets detected by the ADR-0117 string checks. Reject the entire invalid request before storing any of it.

**Additional server checks.** The SDK validator and JSON Schema validate the request shape and field bounds. The server applies these checks to otherwise valid bodies.

- For a follow-up result, the shared server secret filter checks `reportRef.artifactId`, `reportRef.mediaType`, `reportRef.locator`, `verdictRevision` and `failureCode` in their respective outcome branches.
- For a snapshot, the filter checks `verdictRevision`, `remerge.baseVerdictRevision`, and each item's `itemId`, `holdReasonCode`, `candidateReasonCode`, `checkIds[]`, `stableKey.checkId`, `stableKey.target`, `recommendation.checks[].checkId`, the `vf_item` row `recommendation.similarCases[].itemId` and `logRefs[].fileRef`. It also checks `artifactId`, `mediaType` and `locator` in each `contentRef`, `membersRef` and every `evidenceRefs[]` entry. The digest and row UUID syntax already excludes matches to the secret patterns. The recommendation excerpts (`rationale`, `checks[].expected`, `checks[].observed`) use the VF apply-claim pattern list on top of the shared one.
- The claim body is read non-strictly. The JSON Schema claim artifact therefore does not close the body, and it leaves `decisionProvenance` and `carriedDecisions` unconstrained: only `true` declares a capability and any other value is accepted and read as undeclared. The artifact states this rule in the field descriptions.
- The parser lowercases `ruleResultIds[]`, `remerge.followupId` and the row IDs of `recommendation.similarCases[]`. It caps canonical UTF-8 snapshot JSON after validation and normalization at 47 MiB ([Snapshot size](#vf-review-item-model-3933)). The SDK runtime checks unique stable keys (`checkId|target`, compared exactly); JSON Schema cannot express it.
- The HTTP boundary caps raw bodies at 64 MiB for snapshots and 16 KiB for the other VF routes. It returns 413 above those limits. Authentication, target and lease checks, stored-state admission (a `logRefs[].fileRef` must be a log file of the item's Round), the claim capabilities' effect on delivery and receipt digest computation also run on the server.

The SDK runtime also checks inclusive line-range order, unique snapshot item IDs, case-insensitive rule-result UUID uniqueness and well-formed claim profile strings. The JSON Schema artifacts cover the corresponding field shapes and bounds, including the #3933 item fields (`recommendation`, `stableKey`, `logRefs`). Lone UTF-16 surrogates in the new text fields are refused only by the runtime; the artifact patterns refuse control characters, line and paragraph separators and, for `stableKey.target`, the `|` separator.

### Human actions

Use `POST /api/v1/menu-action` with `menuId: 'log-model-round'`, `requiresScope: false` and `context: {}`. See [05 Permission Policy](../05-permission-policy.md#vf-review-permissions) for session, CSRF, capability, Actor and target checks. The screen treats an authorization 404 (`http_404` in the HTTP adapter) or a replay `not_found` as target unavailable. All three actions use `concurrency: 'none'`. The command ID is the Kernel's `idempotencyKey` (UUIDv4, canonical lowercase). The server supplies the Actor, timestamp and current decision ID.

| Action | `input` | Success `data` |
| --- | --- | --- |
| `logLifecycle.itemDecide` | `{ requestId, itemId, verdictRevision, snapshotDigest, claimDigest, membershipDigest, evidenceDigest, ruleDigest, expectedVersion, classification, reason? }` or the legacy input with `choice` and required `reason` | `{ decisionId, requestId, itemId, verdictRevision, decisionDigest, decisionVersion, recordedAt }` |
| `logLifecycle.vfFollowupCreate` | `{ requestId, kind, verdictRevision, decisionSetDigest? }`. The digest is required for `apply` and prohibited for `remerge` | `{ followupId, requestId, kind, state: 'queued', verdictRevision, decisionSetDigest }`, with a null digest for `remerge` |
| `logLifecycle.vfFollowupCancel` | `{ followupId, reason }` | `{ followupId, state: 'cancelled' }` |

`expectedVersion` is an integer in `input` (0 before the first decision). `choice` is `confirm|reject|close_unverified`. Send either `classification` or `choice`. Reasons follow the [shared VF reason contract](#decision-reason-contract). The `choice` form requires a reason. Use the worker input limits for identifiers and digests. Unknown keys get `unexpected_field`. For a new decision or follow-up creation, check that the Round is open before judging current item or projection state. A closed Round gets HTTP 200 `invalid` (`requestId / round_closed`). Authorized replay and cancellation of an open follow-up remain available.

**Decision replay and precedence.** Run the existing [write port judgment order](../../../integration/real-server-checklist.md#menuaction-판정-순서). After request shape, permission and target access checks, the port takes its `(actor, key)` lock and rechecks authorization before looking up its 24-hour receipt. A same-Actor, same-input hit returns the saved answer with `replayed: true` and this call's `correlationId`. The receipt is a copy of the original answer written in the same transaction as the decision. The port compares the input hash before the handler normalizes it, so even a change in the case of the request UUID can return the port's ID reuse error. A transport retry reuses the identical body and key.

On a port miss, `itemDecide` takes a Workspace decision-ID transaction lock before the original request lock. The handler consults the decision table at `(workspace_id, decision_id)` first. With the same Actor and normalized submission, return the original stored `data` after rechecking access, skipping binding and version judgment and any new audit entry. This restores the answer even after the port receipt expires. The port records this answer with `replayed: false`. A stored ID with a different Actor or normalized submission returns the handler's ID reuse error. Only a new ID proceeds to the Round and item checks under the original request lock. The first applicable VF reason maps to the following AP response.

| Order and VF reason | AP response | Screen re-read |
| --- | --- | --- |
| 1. `decision_id_reused` for a different submission or Actor | Port hit with different input (same Actor while the receipt lasts): HTTP 200 `error/idempotency_key_reuse`. Handler hit: HTTP 200 `invalid`, `idempotencyKey / decision_id_reused` | Current revision and target item |
| 2. `item_not_decidable` for no snapshot, missing item or hold | HTTP 200 `invalid`, `itemId / item_not_decidable` | Current revision and target item |
| 3. `binding_stale` for a differing submitted revision or any of the five digests of the submission binding (`snapshotDigest` and the four item digests) | HTTP 200 `invalid`, `verdictRevision / binding_stale` | Current revision and target binding |
| 4. `supersedes_mismatch` for a submitted version different from the current pointer version | HTTP 200 `invalid`, `expectedVersion / supersedes_mismatch` | Latest CAS version and current or previous decision |

The invalid response carries the reason in `fieldErrors[0]`. Both ID reuse responses correspond to VF `decision_id_reused` in conformance vectors. Conflicts have `data: null`, `version: null` and `replayed: false`. The version in a successful decision receipt envelope is also null. Conflicts consume no key and add no audit or decision row. The screen explicitly re-reads the current decision ID, version and revision under current ACL. To submit edited input, the user confirms again and the Kernel issues a new key. Ordinary input errors use field validation codes.

**Decision digest.** AP hashes the VF `ReviewDecision` 0.1.0 snake_case object excluding `submitted_at`, using VF canonical JSON (RFC 8785 with safe integers, UTF-16 key ordering and UTF-8) and SHA-256. Include `contract_version: '0.1.0'`, `run_id`, `item_id`, `verdict_revision`, the five binding digests, `decision_id`, `actor_id`, `choice` and the normalized `reason`. Derive `supersedes_decision_id` from the historical row for the submitted version, omitting it at version 0. A replay comparison also requires the stored submission's version to match. For a new decision, finalize the digest after CAS succeeds. The claim's `decisions[]` carries this `ReviewDecision` with `recordedAt` as `submitted_at`, plus AP `decisionVersion` and `decisionDigest`. Check implementation conformance against VF's cross-language canonical JSON and ID/version vectors.

**Follow-up commands.** Check that the Round is open before checking the current revision for either kind of creation. If there is no snapshot, return `invalid` with `verdictRevision / proposal_pending`. If the displayed revision differs, return `verdictRevision / projection_changed`. For `apply`, compare the displayed decision-set digest as well. A mismatch returns `decisionSetDigest / projection_changed`. A matching empty set returns `decisionSetDigest / no_applicable_decisions`. Refresh the same Round after projection errors. After those checks, an open request of either kind returns `kind / followup_already_open`. Cancellation is available in `queued` or `claimed`; a new cancellation of an ended request returns `followupId / illegal_transition`. Cancellation clears the lease and stores the human Actor, timestamp and normalized reason.

Both commands use the existing port's replay and different-input rules. Replays recheck current Round access. Keep the creation command ID on the follow-up row. On a port miss, compare the saved Workspace command ID, Actor and normalized input before checking Round status, revision or open requests. For an exact match, restore the original creation result and let the port record it with `replayed: false`. For a reused ID with different content or Actor, return `idempotencyKey / idempotency_key_reuse`. Write `lifecycle.vf_followup.requested` or `lifecycle.vf_followup.cancelled` in the creation or cancellation transaction. The subject is the original `execution_request`. Detail carries `followupId`, `kind`, `verdictRevision` and, for `apply`, `decisionSetDigest`. The reason stays on the follow-up row. The `lifecycle.item.decided` audit is part of the decision transaction. Its subject is the original execution request, and its detail contains the decision ID, item ID, choice, revision and version, plus `classification` when submitted. Replays add no audit row.

**Lock order.** For item decisions, take the port `(actor, key)` lock → Workspace decision-ID lock → original request row → item pointer. Follow-up creation takes the port lock → Workspace creation command-ID lock → original request row. Use distinct namespaces for the two Workspace locks in an advisory-lock key space separate from the port's. A first snapshot locks the original request. A remerge snapshot or an `unchanged` result locks the original request before the follow-up row so the current revision stays stable through the write. Cancellation takes the port lock and then the follow-up row. Claim, heartbeat and the other `/result` outcomes take only the follow-up row among these locks. Recheck applicable permissions and target access after waiting on a lock and before writing or returning a receipt or conflict.

**Decision-set digest.** For apply, a current decision is applicable when its item exists, is decidable, and its four item binding digests (`claimDigest`, `membershipDigest`, `evidenceDigest`, `ruleDigest`) equal the current item's, and it has a reason that passes the VF claim validator. The revision the decision was submitted against and its `snapshotDigest` take no part ([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) decision 14). Sort the applicable `{ item_id, decision_id, decision_digest }` entries by ASCII `item_id` ascending and hash the array with the same canonical JSON and SHA-256. This has the same form as the VF `ApplyBatch` decision-set digest. AP uses the same calculation for previews and for creation under the original request lock. An `apply` freezes the IDs, versions, digests and revision. The worker builds `user-verdicts.json` from the entire set.

**Binding digests and carried decisions.** A decision of any source stays applicable across verdict revisions while the four item digests it was made against are unchanged ([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) decision 14). VF owns the exact content of each digest; AP receives each as an opaque value and compares for equality.

| Value | Scope | Covers | Decides validity |
| --- | --- | --- | --- |
| `snapshotDigest` | Publication, shared by all items | The run's inputs, tools and configuration (VF input manifest) | No. Stored on the decision and hashed into the decision digest |
| `claimDigest` | Item | The item's claim | Yes |
| `membershipDigest` | Item | The item's member set | Yes |
| `evidenceDigest` | Item | The item's evidence. VF confirmed that the worker computes it ([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) results, item e) so that a change to `logRefs` changes it. AP cannot look inside it and does not check this | Yes |
| `ruleDigest` | Item | The rule the item rests on | Yes |
| `recommendation`, `stableKey` | Item | Stored on the item, outside every digest | No. A change never makes a decision stale |

Validity, the apply set, the confirmed-defect and reconfirm lists and both queues use this one predicate in SQL and in TypeScript. A decision of any source (`human`, `rule`, `auto`) is carried by the same rule. A differing item digest makes the decision `stale` exactly as before, and a new decision is still submitted against the current revision and all five digests (`binding_stale` is unchanged). AP never rewrites or recomputes a stored decision: a carried decision keeps its row, its stored `decisionDigest`, and its `ReviewDecision` with the `verdict_revision` and `snapshot_digest` it was submitted with. The apply claim carries that stored object unchanged; the VF 0.1.0 shape is not changed. An apply request still records its revision at creation, and `updateNeeded` is true only when the current decision-set digest differs from the last successful apply's frozen digest, so a remerge that changes only other items or metadata leaves the last result current. VF 0.1 refuses a whole apply that holds a `ReviewDecision` whose `verdict_revision` differs from the request's, so in the planned #3933 contract an `apply` whose frozen set holds a carried decision (stored `verdict_revision` different from the request's) is delivered only to a claim that declares `carriedDecisions: true`. Without the declaration the request stays `queued`, consumes no attempt, does not block other rows and shows `waitingReason: 'worker_capability'` (the same rule as the `decisionProvenance` declaration under [Decision rules and auto-classification](#decision-rules-and-auto-classification-3933)); an apply without a carried decision goes to any worker unchanged ([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) decision 14). Decisions stored before ADR-0185 decision 14 are not rewritten: validity is read, never stored, and a finished apply keeps its frozen set.

### VF review item model (#3933)

**Status.** The snapshot metadata, the decision classes, the carried decisions and the `carriedDecisions` declaration are implemented ([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md), [ADR-0186](../../../adr/0186-decision-reuse-rules-and-auto-classification.md)). Vendor checks, decision rules, automatic classification and the provenance capability are specified here and built by later nodes of #3933. A worker that sends the legacy snapshot fields continues to work, and an item without a recommendation reads as «추천 없음». Names follow the glossary. The question list and its sheet use «설비사 질문». The opinion's query text uses «설비사 질의».

**Snapshot item additions.** Each entry of `items[]` also accepts these optional fields. Unknown keys still get `unexpected_field`.

| Field | Shape | Limit and rule |
| --- | --- | --- |
| `title` | optional string | Producer-curated label, 1–160 Unicode code points. It must already be trimmed and fit on one line. The server rejects controls, line and paragraph separators, malformed Unicode, and existing snapshot secret patterns. Accepted text keeps its exact spelling. Producers must supply approved labels without raw logs, excerpts, artifact text, secrets, or other unapproved data. |
| `reviewKind` | `defect_candidate\|review_candidate` | Now optional. With `recommendation`, the server derives the stored `review_kind` (`defect` → `defect_candidate`, others → `review_candidate`). With neither, the item has no classification and reads as `review_candidate`. It does not decide defect-queue membership (see the `vfDefects` row) |
| `recommendation` | `{ recommendedClass: defect\|practice\|false_positive, rationale?, similarCases?, checks? }` | Stored on the item, never on a decision. No confidence number is accepted or shown |
| `recommendation.rationale` | string | Up to 600 characters, one line, excerpt-class free text (ADR-0117 string checks) |
| `recommendation.similarCases[]` | up to 3 of `{ kind: 'vf_item', requestId, itemId }` or `{ kind: 'knowledge_item', itemId }` | Checked for shape at submit. Resolved and visibility-filtered at read: a case the viewer cannot see is dropped, never refused at submit |
| `recommendation.checks[]` | up to 10 of `{ checkId, expected?, observed? }` | `checkId` uses the ID syntax; `expected` and `observed` are up to 120 characters each, excerpt-class |
| `stableKey` | `{ checkId, target }` | `checkId` uses the ID syntax (1–200). `target` is 1–200 characters of one-line plain text without `\|`, line breaks or control characters. **The normalization rule of the key (how a target is spelled) is owned by the VF domain.** AP applies none of its own: it stores `checkId\|target` (up to 401 characters: 200, the separator, 200) exactly as given and compares it exactly as stored. Reason: only the domain knows when two spellings name the same target, and a platform-side rewrite would make the key differ from the one the VF repo computes and break the link between Rounds. Unique in the snapshot when set (`duplicate`) |
| `logRefs[]` | up to 10 of `{ fileRef, lineRange: { start, end }, role }` | `role` is `defect\|related`. `fileRef` must be a file of the item's Round (`not_in_sample`); `lineRange` uses the VF line-range form (inclusive positive integers, `end >= start`, `malformed`) and `end` is not yet checked against the file's line count because AP stores no per-file line count (`out_of_range` is reserved for that check) |

The title is stored as nullable item metadata. An omitted title keeps the legacy identifier label and payload hash. A supplied title contributes to the canonical payload hash and leaves the item ID and binding digests unchanged. The existing viewer checks cover titles in `vfReviewItems` list/detail, `vfMyQueue`, and both `vfDefects` lists. Titles remain with the item when excerpts are erased. Producers are responsible for keeping this metadata free of excerpt-class content.

Recommendation rationale, expected and observed text are excerpt class and follow [excerpt erasure](#storage-migration-0108): the daily retention job and the administrator's `excerptDelete` (Round or attempt scope) remove `rationale` and every `expected` and `observed` of the item's recommendation through the same `log_lifecycle.erase_excerpts` call (migration 0171) and count them in its result. The recommendation keeps `recommendedClass`, `similarCases` and the check IDs, gains `textErased: true`, and the item's `stableKey`, `logRefs` and digests are not touched. The selected-item read returns the erased recommendation as stored; a screen shows the text as erased. Only the erased form of the row's own recommendation passes the append-only guard of `vf_review_item`; any other update and every delete still fail. A recommendation without text is not counted and gets no marker.

The stable key is compared exactly as stored. Equal target spelling across Models is never treated as the same concept.

**Snapshot size.** The per-item limits above are the contract. Two body limits are set in `domain/vf-review-snapshot.ts` so that 500 items at those limits fit: the transport limit `VF_SNAPSHOT_BODY_LIMIT` (64 MiB, the bytes of the request body) and the normalized limit `NORMALIZED_BYTE_LIMIT` (47 MiB, the canonical UTF-8 size of the parsed body, above the measured worst case of 48,527,652 bytes for 500 items with every field at its maximum and four-byte text). An over-limit request is refused whole (413 over the transport limit, 422 `validation.failed` with field `[]` and code `too_long` over the normalized limit), never truncated. The normalized check guards the parsed shape; the measured worst case stays below it.

**Field errors** answer 422 `validation.failed`; the path is in `detail.fields`.

| Path suffix | Code | When |
| --- | --- | --- |
| `items[i].stableKey` | `duplicate` | The same key, compared exactly as given, twice in one snapshot |
| `items[i].stableKey.target` | `malformed` | Empty, over 200 characters, or contains `\|`, a line break or a control character |
| `items[i].recommendation.rationale`, `…checks[j].expected`, `…checks[j].observed` | `too_long`, `secret_detected`, `malformed` | Over 600 / 120 characters, a secret pattern, or a line break or control character |
| `items[i].recommendation.similarCases`, `items[i].recommendation.checks`, `items[i].logRefs` | `too_many` | More than 3 / 10 / 10 entries |
| `items[i].recommendation.recommendedClass` | `malformed` | A value outside `defect\|practice\|false_positive` |
| `items[i].logRefs[j].fileRef` | `not_in_sample` | The file is not a log file of the item's Round |
| `items[i].logRefs[j]` | `malformed` | `start` > `end`, a non-positive integer, or an unknown `role` |
| `items[i].logRefs[j].lineRange.end` | `out_of_range` | Beyond the file's line count |

Example of one item with every new field:

```json
{
  "itemId": "it-0142",
  "itemKind": "single",
  "reviewState": "decidable",
  "checkIds": ["EQ-0123"],
  "memberCount": 1,
  "claimDigest": "…64 lowercase hex…",
  "membershipDigest": "…",
  "evidenceDigest": "…",
  "ruleDigest": "…",
  "contentRef": { "artifactId": "c-77", "sha256": "…", "mediaType": "text/plain", "locator": "artifact:c-77", "contentClass": "internal" },
  "membersRef": { "artifactId": "m-77", "sha256": "…", "mediaType": "text/plain", "locator": "artifact:m-77", "contentClass": "internal" },
  "evidenceRefs": [],
  "recommendation": {
    "recommendedClass": "practice",
    "rationale": "Module 3 logs this warning at every lot change; the spec does not require the event.",
    "similarCases": [{ "kind": "vf_item", "requestId": "6f1c9a5e-0d7b-4a3e-9c21-2b5d8e4f1a10", "itemId": "it-0088" }],
    "checks": [{ "checkId": "EQ-0123", "expected": "No WARN at lot change", "observed": "WARN at 14:02:11" }]
  },
  "stableKey": { "checkId": "EQ-0123", "target": "Module3/LotChange" },
  "logRefs": [{ "fileRef": "3d2f…#20261208_14.txt", "lineRange": { "start": 48211, "end": 48213 }, "role": "defect" }]
}
```

**Human action `itemDecide`** (final form; `menuId`, `concurrency`, replay and precedence above are unchanged):

| Field | Rule |
| --- | --- |
| `classification` | `defect\|practice\|false_positive\|close_unverified`. The server derives and stores `choice`: `defect` → `confirm`, `practice` and `false_positive` → `reject`, `close_unverified` → `close_unverified`. The digest is the digest of the derived `ReviewDecision`, so existing digest vectors and stored digests stay valid |
| `reason` | Required when the classification differs from the item's `recommendation.recommendedClass`, when the item has no recommendation, for `close_unverified`, when the decision closes an open vendor check (the reason is the vendor's answer) and when it corrects a `rule` or `auto` decision, and when `reuse` is sent (the rule's reason is the decision's reason). Optional otherwise. When an optional reason is omitted the server stores the fixed text «추천과 같음» (a human decision that matches the recommendation); an auto decision stores «자동 분류» and a rule decision stores the rule's reason. The stored `reason` is therefore always 1–1,000 UTF-16 code units: the DB check, the decision digest and VF `ReviewDecision` 0.1.0 stay valid. The VF reviewer must confirm that the fixed texts pass the VF `reason` rule (lead call, [ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) decision 6). The judge is the server; the screen mirrors it |
| `reuse?` | `{ scopeKind: software_version\|model\|vendor, expiresAt? }`; `expiresAt` defaults to 90 days and is at most 365 days ahead (`reuse / range` otherwise); the scope target is the item's own SW version, Model or vendor. Only with `practice` or `false_positive`; creates a decision rule in the same transaction (next subsection) |
| `corrects?` | `auto\|rule`, sent when the decision replaces a decision of that source. Recorded in the audit detail |

<a id="decision-reason-contract"></a>
**Decision reason contract shared with VF.** Every reason sent in an apply claim (human, rule, reuse, vendor answer, correction or fixed text) must be a well-formed, one-line string of 1–1,000 UTF-16 code units with no surrounding whitespace, C0/C1 controls, DEL, or Unicode line or paragraph separators. AP rejects secrets matched by either the VF apply-claim patterns or its own free-text patterns. AP refuses invalid input at write time with `reason / required`, `malformed`, `too_long` or `secret_detected`. VF refuses an entire claim with `invalid_response` when a decision's reason fails validation. AP and VF check the same [reason test vectors](../../../../packages/sdk/contract-schemas/fixtures/vf-apply-reason-vectors.json). VF asserts `vfRefuses` against its parser. AP asserts `apRefuses` against its write validator and refuses every vector VF refuses.

| Order and reason | AP response |
| --- | --- |
| 1. Shape and capability (as above) | 403 `forbidden`, or `invalid` with the field code |
| 2. `reason` missing where required | HTTP 200 `invalid`, `reason / required` |
| 3. `reuse` with `defect` or `close_unverified`, or `scopeKind: vendor` without `console:access` | HTTP 200 `invalid`, `reuse / unsupported_class`, `reuse / console_required` or `reuse / range`. Nothing is recorded in any of these cases. The screen offers scope `vendor` only to a session with `console:access` |
| 4. The four VF reasons of the precedence table above | Unchanged |

A decision with `defect` or `practice` on an item with an open vendor check closes that check in the same transaction. `false_positive` and `close_unverified` leave it open.

**Vendor check actions.** Human session with `lifecycle.item.decide`, open Round, decidable item, same `menuId` and `concurrency: 'none'`.

| Action | `input` | Success `data` | Refusals (`invalid`) |
| --- | --- | --- | --- |
| `logLifecycle.vfItemVendorAsk` | `{ requestId, itemId, question }`. `question` is one line of 1–1,000 characters, ADR-0117 string checks | `{ eventId, itemId, askedAt }` | `itemId / vendor_check_open` (already asked), `itemId / item_not_decidable`, `requestId / round_closed` |
| `logLifecycle.vfItemVendorWithdraw` | `{ requestId, itemId }` | `{ itemId, withdrawnAt }` | `itemId / vendor_check_none`, `itemId / not_asker` (neither the actor who asked nor `console:access`), `requestId / round_closed` |

**Queries** (same transport, cursor binding and ACL rules as the screen queries above):

| Query | Parameters | Response |
| --- | --- | --- |
| `vfItemEvidence` · `log-model-round` | `requestId, itemId, logRefIndex` | `{ lines: [{ lineNo, text }], context: { fileRef, fromLine, toLine }, truncated: boolean }`. One audited read per call; a failed audit fails the read. Context is the same file, 20 lines before and after, cut at the file bounds |
| `vfVendorChecks` · `log-model-round` | `projectId?, limit?, cursor?` | `{ rows, nextCursor, total }`. Open checks only: stable key, check IDs, target, question, evidence references |
| `vfCheckAgreement` · `log-model-round` | `requestId` | `{ rows: [{ checkId, n, m }] }` for the check IDs of the request's items. The counts cover every Round of the Workspace the viewer can see, without a period limit; `streak` is per (model, stable key) and has no place here. An item with several `checkIds` counts once under each of them (lead call; the `checkId` of its stable key is one value the VF domain picks for the group and is not the unit of agreement). `n` and `m` only; a percentage is the screen's to show from `n >= 5` |
| `vfItemHistory` · `log-model-round` | `requestId, itemId` | `{ rows }`: the latest 50 decisions of the same stable key across the project's Rounds, newest first, each Round visibility-checked; only this item's decisions when it has no key |
| `vfReviewItems` additions | `view?: all\|diff` (default `diff` from the second Round) | Rows add `classification`, `source`, `stableKey`, `roundState: new\|continuing\|resolved\|regressed` (null without a key), `recommendation`, `vendorCheck: 'open'\|null`, `sampled`. `counts` adds `vendorWait`, `resolved`, `autoClassified`, `sampled` |

**Audit.** `lifecycle.item.decided` detail adds optional `source` (`human|rule|auto`), `ruleId` and `corrects`. `lifecycle.item.vendor_check.asked|answered|withdrawn` (subject: original request; detail: `itemId`, `stableKey`, no question text).

### Decision rules and auto-classification (#3933)

Same status as the previous subsection ([ADR-0186](../../../adr/0186-decision-reuse-rules-and-auto-classification.md)). Rights are in [05 Permission Policy](../05-permission-policy.md#vf-review-permissions).

**Decision source.** `vf_item_decision` gains `source` (`human|rule|auto`, default `human`; legacy rows read as `human`), `rule_id` and `auto_basis` (`{ decisionIds: string[], streak: number }`). A DB check refuses `defect` and `close_unverified` on a row whose source is not `human`. Rule and auto rows are written only inside snapshot admission, under the original request lock, by the Workspace's `system` actor, and never on an item with an open vendor check: admission carries the open check over first and evaluates rules after that, because a vendor check is closed only by a human decision (lead call, [ADR-0186](../../../adr/0186-decision-reuse-rules-and-auto-classification.md) decision 2). **They do not imitate a human decision row**: the actor is the system actor and `source` names the rule or the auto basis. They are real rows of the same store — same CAS pointer, digest, history and effective decision set.

**Worker capability.** Provenance is opt-in per claim. A worker declares `decisionProvenance: true` in the `/vf-followups/claim` body, and only that claim receives the provenance fields. The reason: VF 0.1 parses every `decisions[]` entry as a closed object, so one unknown key fails the whole claim as `invalid_response` on the worker, the worker never learns the request ID, and the lease runs out. A system decision in the 0.1 shape is also indistinguishable from a human one in the VF report, so a worker that cannot read provenance must never be handed one.

| Claim | `apply` whose frozen set is human-only | `apply` whose frozen set holds a `rule` or `auto` row |
| --- | --- | --- |
| Declares `decisionProvenance: true` | Delivered, the capable shape below on every row | Delivered, the capable shape below on every row |
| Does not declare it | Delivered, the VF 0.1 shape below, unchanged | **Not delivered.** The request stays `queued`, consumes no attempt, does not block other rows and is claimable by a capable worker. The follow-up area shows `waitingReason: 'worker_capability'`, «작업자가 판단 규칙·자동 분류의 근거 전달을 지원하지 않습니다» |

The set is frozen at creation and a decision's source never changes, so the rule is a pure function of the request and the claim. A request that no capable worker takes stays `queued` and visible until a person cancels it or a capable worker claims it; it never turns `expired` by waiting, because only deliveries consume attempts. The rule applies to every delivery of the request, including a recovery after lease expiry. A `remerge` carries no decisions and is unaffected.

**Apply claim, `decisions[]`.** The base entry is the VF `ReviewDecision` with `recordedAt` as `submitted_at`, plus `decisionVersion` and `decisionDigest`. This is the exact VF 0.1 shape. **Without the declaration AP sends this shape and nothing more**: no `actorKind`, `source`, `ruleId` or `autoBasis` key on any row, human rows included, so a VF 0.1 worker keeps working unchanged. With the declaration every entry gains the fields below. They are explicit contract fields on the wire, not only audit text. AP writes them once at decision time and passes them through unchanged. A system decision never imitates a human one: its `actor_id` is the system actor and `actorKind` says so. The new fields are **not part of the decision digest** (the digest of the derived `ReviewDecision` above is unchanged, so stored digests and the decision-set digest stay valid); they travel next to it in the same object. The apply claim's `decisions[]` is also the input the VF worker builds its report from.

| Field | Type | Required | Limit and rule |
| --- | --- | --- | --- |
| `actorKind` | `human\|system` | always, capable shape only | `human` for a person's decision, `system` for a rule or auto decision. `system` goes with the Workspace system actor's `actor_id` (a UUID, never a person's); `human` goes with a person's `actor_id`. Any other pair is an AP bug and is never sent |
| `source` | `human\|rule\|auto` | always, capable shape only | `human` goes only with `actorKind: 'human'`; `rule` and `auto` only with `system` |
| `ruleId` | UUID string | when `source` is `rule` | The applied decision rule. Omitted for other sources |
| `autoBasis` | `{ decisionIds: string[], streak: integer }` | when `source` is `auto` | `decisionIds` are the UUIDs of the human decisions the auto decision rests on: all of source `human`, at least 5 and at most 50 (the newest 50 when the streak is longer). `streak` is the count AP computed at admission, a safe integer of at least 5. Omitted for other sources |

The apply claim carries `choice` only. `classification` is not a wire field until VF raises the contract version ([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) owner question 4), so `practice` and `false_positive` both read as `reject` in `user-verdicts.json`.

**What the declaration promises.** A worker that declares `decisionProvenance: true` accepts a non-person `actor_id` with `actorKind: 'system'`, does not refuse or rewrite the decision, and checks the pairing invariants (`system` goes with `choice: 'reject'`, `ruleId` exactly for `rule`, `autoBasis` exactly for `auto` with 5–50 distinct UUIDs and `streak >= 5`). VF stores the provenance beside each decision and shows it in its report. It is not written into `user-verdicts.json` or `ReviewDecision`, whose 0.1.0 schema is closed (`additionalProperties: false`). The report shows human and system decisions apart: a count of each, and for a system decision its `source` with `ruleId` or `autoBasis.decisionIds`. Items with an open vendor check are excluded from the set for every source. A worker that declared the capability and then cannot accept a row ends the follow-up with `/result { outcome: 'failed', failureCode: 'decision_actor_unsupported' }` (ID syntax, 1–200 ASCII characters). A worker that did not declare it never receives a provenance field and can never reach this code.

**Tests of the delivery rule** (node kW, fail-before: today every claim receives every row in one shape): capable and incapable claim, each with a human-only set and with a set holding a `rule` row and an `auto` row. Incapable with a human-only set gets the entries as the exact 0.1 JSON, asserted key by key and byte for byte against a stored 0.1 fixture the node adds, with no `actorKind`, `source`, `ruleId` or `autoBasis` anywhere in the response. Incapable with a system row gets 204 (or the next deliverable row), the request stays `queued` with `attemptNo` unchanged and `waitingReason: 'worker_capability'`, and the same request is then claimed by a capable worker. Capable gets the four fields on every row, human rows included, with the pairing invariants. A non-boolean-`true` value counts as not declared. A skipped request does not hide a human-only request queued behind it. Mutation: always send the capable shape, or deliver a system set to an incapable claim, and the matching test fails.

The examples show the **capable** shape and only the fields these decisions add; every `decisions[]` entry also carries the `ReviewDecision` fields (`run_id`, `verdict_revision`, the five digests, `decision_id`, `submitted_at`) and `decisionVersion`, `decisionDigest`. For a claim that did not declare the capability, an entry has exactly these base fields and none of the added ones.

Rule decision (a human decision carries `"actorKind": "human"`, `"source": "human"` and a person's `actor_id`, and neither `ruleId` nor `autoBasis`):

```json
{
  "contract_version": "0.1.0",
  "run_id": "6f1c9a5e-0d7b-4a3e-9c21-2b5d8e4f1a10",
  "item_id": "it-0142",
  "choice": "reject",
  "reason": "Same warning at every lot change; accepted behavior.",
  "actor_id": "9e0a1c44-2b7d-4f3a-9c15-6d2e8b4a7f01",
  "source": "rule",
  "actorKind": "system",
  "ruleId": "9b0e6d3a-1c2b-4d5e-8f60-7a9b8c7d6e5f"
}

```

`actor_id` here is the Workspace system actor's UUID, not a person's.

Auto decision:

```json
{
  "contract_version": "0.1.0",
  "run_id": "6f1c9a5e-0d7b-4a3e-9c21-2b5d8e4f1a10",
  "item_id": "it-0143",
  "choice": "reject",
  "reason": "자동 분류",
  "actor_id": "9e0a1c44-2b7d-4f3a-9c15-6d2e8b4a7f01",
  "source": "auto",
  "actorKind": "system",
  "autoBasis": {
    "decisionIds": [
      "0c4b2a71-5e3d-4f28-9a17-3c6d9e2b8a01",
      "1d5c3b82-6f4e-4a39-8b28-4d7e0f3c9b02",
      "2e6d4c93-7a5f-4b4a-9c39-5e8f1a4dac03"
    ],
    "streak": 6
  }
}
```

`decisionIds` shows three of the qualifying ids for brevity; the wire carries all of them, and `streak` is the count AP computed at admission.

**Rules and revocation.**

| Action | `input` | Success `data` | Refusals (`invalid`) |
| --- | --- | --- | --- |
| `logLifecycle.vfDecisionRuleRevoke` | `{ ruleId, reason }` (reason 1–500) | `{ ruleId, revokedAt }` | `ruleId / not_revoker`, `ruleId / already_revoked` |
| `queueSettingsUpdate` field | `autoClassSamplePercent`: integer 0–100 | as the action | `autoClassSamplePercent / range` |
| `vfDecisionRules` · `log-model-round` | `stableKey?, includeRevoked?, limit?, cursor?` | `{ rows }`: key, classification, scope, reason, expiresAt, createdBy, origin decision, revoked | — |

A rule always has `expiresAt`: at most 365 days ahead, no permanent rule, 90 days when `reuse` omits it. `reuse / range` answers a later date.

**Audit.** `lifecycle.item.auto_classified` (subject: original request; detail `itemId`, `classification`, `streak`, `sampled`, `decisionVersion`; actor: system), `lifecycle.item.rule_created|rule_revoked` (ids, scope kind, expiry, classification; no reason text).

**Gate.** Rule, auto and sample code lives outside `gate-actions.ts` and `gate-rules.ts`, writes no verdict, rule result, `gate_decision`, stage or development event, and a source test pins that the Gate files import none of it. `buildBasis` input and `gateDecide` are byte-identical.

### VF item discussion issue (#3809 d)

A VF item has no comments of its own. Its discussion lives on one linked 사람 등록 항목 ([validation issue](#human-validation-records--as-built-1808-n1n2)), opened by an explicit create or link. Both actions use `menuId: 'log-model-round'`, `requiresScope: false` and `context: {}`, and are human-only like the issue writes: a session with the explicit Workspace grant (no role bypass); every token gets `forbidden`.

| Action | Permission | `input` | Success `data` |
| --- | --- | --- | --- |
| `logLifecycle.vfItemCreateIssue` | `lifecycle:issue-contribute` | `{ requestId, itemId, title, body? }` | `{ issueId }` |
| `logLifecycle.vfItemLinkIssue` | `lifecycle:issue-link` | `{ requestId, itemId, issueId }` | `{ issueId }` |

- **Target.** The request must be visible and the item must be in its current snapshot. For a link, the issue must be visible to the Actor (the issue read rule: its project and first Round) and belong to the project of the request's Round. A missing or hidden request, Round or current item, and an unknown, hidden, other-project or other-Workspace issue all get the HTTP 200 action outcome `not_found` with `data: null` and `version: null`. A missing current item on the version read still runs the dispatcher’s fresh actor authorization. Refusals leave no issue, link, audit or successful receipt.
- **Hidden project.** When the item, its request and Round are visible but the viewer may not see the project (for example the project's current SW is restricted while the Round's own SW is not), both actions answer `forbidden`, the outcome of a visible target without the capability. The order is item and request (`not_found`), then project (`forbidden`), then, for a link, the issue (`not_found`). Both writes recheck the project after waiting on its lock. The project judgment precedes the issue lookup and discloses only what the visible Round already names.
- **Create.** Runs the `validationIssueRegister` path in the same transaction: its text rules, its project → Round → owner-access locks and its `lifecycle.validation_issue.created` audit. `projectId` and `firstRoundId` are the request's Round; an absent `body` takes the title. Field errors answer `invalid` as the register does.
- **One link per item.** The link is keyed by `(requestId, itemId)`, so it survives verdict revisions, and it is insert-only: there is no unlink or relink.
- **Versioned on the link state.** Both actions use `concurrency: 'version'`, and their version is the item's link state: `'unlinked'`, the linked issue id when the Actor can see that issue, or `'linked'` when it cannot (the id of a hidden issue is never disclosed). Send `expectedVersion: 'unlinked'`. Success answers `version` = the linked `issueId`. An item that already has a link answers `conflict` with that state as `version` and `data: null`; the menu-action envelope is unchanged. After a conflict the client re-reads `vfReviewItems` to get the link (`issueLink`, `validationIssueId`). A re-send whose `expectedVersion` equals that state passes the version check but meets the link under the same item lock and answers `invalid` (`expectedVersion / already_linked`); the link never changes. Writers of one item serialise on a per-item transaction lock taken before the version is read, so two racing calls end in one `ok` and one `conflict`, never a key violation.
- **Audit.** Each new link writes `lifecycle.validation_issue.vf_item_linked` (subject: the issue; detail: `requestId`, `itemId`), after the `created` row on a create. Replays add no audit row.
- **Replay.** A matched receipt rechecks the request and its Round, the project and the saved issue. A visible receipt can replay after its item leaves the current snapshot. Changed input on the same key preserves the target refusal, including a missing item or a hidden project, before the visible-target `idempotency_key_reuse` answer.
- **Re-read.** Both actions invalidate `vfReviewItems` on `ok`, `conflict`, `unknown`, `not_found` and `forbidden`. A screen that shows the issue list refreshes that list too. The detail withdraws protected regions if the reread is denied. Refused input remains available when the same item is readable again. A local VI-number lookup that sends no action leaves the write invalidation alone.

Reads report the link state (#3809 e): `vfReviewItems` (`rows` and `selected`), `vfDefects` (both lists) and `vfMyQueue` rows carry `issueLink` and `validationIssueId`.

| `issueLink` | When | `validationIssueId` |
| --- | --- | --- |
| `none` | The item has no link | `null` |
| `visible` | A link exists and the viewer can see the linked issue (its project and first Round) and the request | The issue id |
| `hidden` | A link exists but the viewer cannot see that issue | `null`; the id never reaches the wire |

A client offers create and link only for `none`: on `visible` it opens the issue, and on `hidden` it offers neither (both would answer `conflict`). Each read judges the state in one statement after its other reads, in the same read-only snapshot; a queue page without links runs no such statement and reports `none` for every row.

### Screen queries

Use the existing `POST /api/v1/menu-query` with the `logLifecycle.` prefix. These queries do not project global Context or Scope. Apply the [permission and visibility policy](../05-permission-policy.md#vf-review-permissions). A missing, hidden or foreign-Workspace single target returns `ok` with `null`. Page size defaults to 50 and is capped at 100. Break sort ties by `requestId, itemId` ascending. As with human validation queries, bind the cursor to the Workspace, Actor, target, filters, sort and page size for 30 minutes. A mismatched cursor or unsupported key or value returns `outcome: 'error'`. Recheck ACL on each page and distinguish empty results from failures.

| Query and owning menu | Parameters | Response |
| --- | --- | --- |
| `vfReviewItems` · `log-model-round` | `roundId, requestId, attemptId, itemId?, filter?, exceptions?, limit?, cursor?`. `filter: all\|pending`, up to three `exceptions` (`stale\|hold\|missing`) | `{ verdictRevision, decisionSetDigest, counts, rows, selected, nextCursor, followups, apply, canDecide, canRequestFollowup }`. Rows sort by `itemId` ascending. A visible `itemId` returns detail in `selected` even outside the page and filters |
| `vfDefects` · `log-defects` | `modelId?, period?, order?, limit?, cursor?, reconfirmCursor?`. Each cursor applies to its own list. `period: all\|7d\|30d`, `order: newest\|oldest` | `{ rows, nextCursor, total, modelCounts, reconfirm: { total, closedTotal, rows, nextCursor } }`. Sort by confirmation time, newest first by default. Both lists cover open and closed Rounds. The reconfirm list applies the same filters to the previous confirmation time. Its total includes closed Rounds and `closedTotal` counts the closed subset |
| `vfMyQueue` · `log-my-queue` | `order?, limit?, cursor?`. `order: oldest\|newest` | `{ rows, nextCursor, total }`. Sort by start of wait, oldest first by default. Rows carry the visible waiting count for their Round |

Validate the Round, request and attempt relationship. A missing selected item has `selected: null`. If the visible attempt has no snapshot, `verdictRevision` and `decisionSetDigest` are null and the item list and counts are empty. With a snapshot, `counts: { all, pending, stale, hold, missing }` are computed before filtering and pagination. `pending` selects decidable items with no valid current decision. `stale` is the subset of `pending` whose item digests changed and whose previous decision is shown. `hold` and `missing` match their respective `reviewState`. The exception chips form a union and then intersect with `filter`. Invalidate a Round cursor on a revision change and read from the first page again.

The selected item includes `stableKey` in stored `checkId|target` form or null, `recommendation` or null, and `logRefs` (empty for legacy items). Decision summaries and history include the effective `classification`. The wire value `legacy_reject` represents «결함 아님 (구분 전)». Its stored VF choice remains `reject`.

`apply` returns the current revision's included and excluded item keys, kinds, decision or exclusion reason from the same read (500 current items maximum, with a separate count for missing items). Exclusion reasons in priority order are `missing|hold|vendor_wait|stale|pending|reason_reentry_required` (`vendor_wait`: an open vendor check, any source). To list missing item names in the confirmation dialog, page through the Round query with the `missing` exception. `followups` includes the open request, last successful apply, whether an update is needed and the latest 50 history entries with a flag for more. Follow-up history states are `queued|claimed|succeeded|failed|expired|cancelled|reason_reentry_required`. The last state is derived from the reserved cancellation reason on a retired apply and displays «사유 다시 입력 필요». A current item otherwise eligible for apply sets `reasonReentryRequired: true` when VF would refuse its stored reason. The item keeps its decision and version, and the existing decide form records a new version with a valid reason. A fresh apply request can then freeze that version. The open request adds `waitingReason: 'worker_capability' | null`: `worker_capability` for a `queued` `apply` whose frozen set holds a carried decision (a decision submitted against another revision than the request's) or a `rule` or `auto` row, derived at read from the frozen set, never stored and not a state. It is a follow-up reason of its own; it does not extend the item `waitingReason` of `vfMyQueue` (`undecided|binding_changed`), and `vfMyQueue` and the original-request queue `log-validation-requests` list items and original requests, not follow-ups, so neither shows it. `canDecide` is false for a closed Round. `canRequestFollowup` reports the capability and ACL, which also govern cancellation. Enable creation only when the Round is `open`.

Rows carry `requestId, projectId, roundId, attemptId, itemId, itemKind, reviewKind, reviewState, modelId, modelCode, softwareLabel, roundSeq`. Workspace queue rows also carry `softwareId`. The read values of `reviewState` are `decidable|hold|missing`. A missing item keeps the classification from its last snapshot. A Round row keeps the CAS `decisionVersion` (0 before the first decision). If the pointer has a decision and the item's four digests (`claimDigest`, `membershipDigest`, `evidenceDigest`, `ruleDigest`) equal the decision's, put it in `currentDecision`, whatever revision and `snapshotDigest` it was submitted with. If any of the four changed or the item is missing, put the pointed-to decision in `previousDecision`. Set the unused fields to null. A decidable row with `previousDecision` is `stale` with waiting reason `binding_changed`. A decidable row with no pointer is waiting for `undecided`. A held row is excluded from both pending decisions and apply.

A decision summary is `{ decisionId, choice, actor: { id, displayName }, recordedAt, version }`. Selected detail adds the reason, submission binding, hold and candidate reason codes, references, rule links and the latest 50 decisions with a flag for more.

**Defect queue membership** (`vfDefects`, the defect set of an apply result and the reconfirm summary use the same rule, lead call, [ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) decision 5). A row whose decision has a classification is a confirmed defect when the classification is `defect`, whatever the item's `reviewKind` or recommendation; only a human row can hold `defect`. A legacy row without a classification is a confirmed defect when its `choice` is `confirm` and the item row of the revision the decision was made against (the decision's `verdictRevision`) has the stored `review_kind` `defect_candidate` (lead decision: the defect-ness of a legacy decision is anchored to the item kind at the decision's revision, not the current one; `vf_review_item` is append-only, so that row never changes, and the stored value is read, not a recommendation-derived one). A remerge that later derives another kind therefore neither adds nor removes a counted decision, and counts already reported do not change. `reject` and `close_unverified` are not defects. The queue, the defect set and the reconfirm summary share one predicate (`vfConfirmCandidateSql`, TS `isVfDefectDecision`); the history's class label for a legacy `confirm` is unchanged (`defect`). `reviewKind` derived from the recommendation is independent of membership. The reconfirm list counts a stale previous decision under the same condition.

Defect rows add `confirmation` (the decision summary), `reason` and `applyState`. Reconfirm rows carry the previous confirmation as `previousDecision` and add `roundClosed`. A closed Round reconfirm row is read-only. `unapplied|applied|changed` correspond to 미적용, 적용됨 and 적용 뒤 변경 in the design. `issueLink` and `validationIssueId` are the item's [discussion issue](#vf-item-discussion-issue-3809-d) state and its id when the viewer can see it, otherwise null.

Waiting rows add `checkIds: string[]`, `waitingSince`, `waitingReason: undecided|binding_changed`, `roundPendingCount`, `issueLink` and `validationIssueId`, and are limited to open Rounds. Each visible row returns its stored `vf_review_item.check_ids` in stored order after applying viewer scope and decision permission. `waitingSince` is stored at millisecond precision on `vf_review_item.waiting_since` by the `BEFORE INSERT` trigger `vf_review_item_set_waiting_since` (migration 0170 replaced the 0150 function for new inserts) as the truncated recorded time of the earliest snapshot in the current contiguous predecessor chain run where the item is decidable and the four item binding digests match («Binding digests and carried decisions» under [Human actions](#human-actions)), irrespective of revision or snapshot-digest changes; `vfMyQueue` and `vfDefects` read through the viewer-bound queue reader and filter, sort, keyset-page (`COLLATE "C"` tie-break) and aggregate in SQL.

Compute revision and decision counts at the same read point. Per-model defect counts include authorized defects after the period filter and before the model filter. Anchor the last 7 or 30 days in UTC at the first page read and carry that time in each defect cursor. A single supplied cursor sets the anchor for both lists. Cursors with different anchors return `cursor_invalid`. Workspace queue cursors page by time, request ID and item ID across revision changes. Counts can change between pages.
