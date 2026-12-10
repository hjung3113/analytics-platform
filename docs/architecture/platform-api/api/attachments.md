# Attachments

Index and global rules: [03-api-contracts.md](../03-api-contracts.md). This file is the normative contract for the sections below.

## Attachments

```text
POST /attachments
GET /attachments/:id/download
```

`POST /attachments` requires an authenticated Actor in the workspace, an
`Idempotency-Key`, and a `multipart/form-data` file part. Uploads are limited to
25 MiB. Before buffering the body, each server process takes an upload
admission slot (`ATTACHMENT_UPLOAD_CONCURRENCY`, default 4). If all slots are
occupied, it immediately returns HTTP 503 `service.unavailable` with
`Retry-After: 5`; it does not queue the upload. The slot is released after
success, failure, or client abort.
A malformed multipart body (no boundary, or a file part truncated after its
headers) returns 422 `validation.malformed_request`.

`POST /api/v1/platform/files` ([platform-port.md](platform-port.md), #1741) stores through the same upload command and
the same admission slots, with a 32 MiB per-request limit; `POST /attachments` keeps 25 MiB. The MIME allowlist is one
closed set shared by both routes and includes `application/json`.

### Received log upload (#3933)

`POST /api/v1/platform/files/log-archive` is the `log-archive` profile of
`uploadFile`. It uses the platform upload's session, workspace, CSRF,
idempotency and admission gates. It checks `platform:view` and Round management
(`lifecycle:round-manage`, backed by `lifecycle.round.manage`) before parsing the multipart body.
A multipart `file` may be up to 32 MiB compressed. The filename extension
(case-insensitive) and magic bytes must agree on gzip (`.gz`) or ZIP (`.zip`).
The server records `application/gzip` or `application/zip` from that judgment.

A successful response adds `sha256` of the stored archive and `archiveEntries`
to the usual upload file. Intake saves the digest, manifest, entry count and total inflated bytes together on the attachment row. The count and total come from the inspected entries. All four are immutable once set. Each entry has `name`, one-based `order`, `sha256`
of the inflated body, `lineCount`, and `inflatedBytes`. Gzip uses the uploaded
filename. A gzip file must contain exactly one member and end at that member's
trailer. ZIP uses the original UTF-8 entry name and central directory order.
Every local record must match its directory entry, including its name, sizes,
CRC and any data descriptor. ZIP64 end records must agree with any classic
fields that carry exact values.
Empty directory records count against the ZIP entry limit and do not produce
log entries. CRLF, LF and CR each end one line, and a final unterminated line
counts. A leading UTF-8 BOM counts toward byte length and the digest. The
attachment inspector in the module barrel returns `{ ok: true, entries }` or
`{ ok: false, reason }`.

Inspection limits are 100 ZIP records, 128 MiB inflated per entry, 2 GiB
inflated per archive, and a 200:1 expansion ratio per entry. The ratio uses
the entry's compressed payload bytes. The scanner enforces limits as bytes
inflate. Its refusal codes are `too_large`,
`unsupported_type`, `type_mismatch`, `invalid_archive`, `entry_name_invalid`,
`too_many_entries`, `entry_too_large`, `archive_too_large`, `inflate_ratio`,
`nested_archive`, `encrypted_entry`, `symlink_entry`, and `unsupported_text`.
The upload maps these refusals to `invalid` field errors at `file`. Entry
names must fit the 1,024-character `attachmentId#entryName` reference and
cannot include control characters or traversal or absolute paths. Text
containing NUL or a UTF-16 BOM is refused.

The storage step keeps the compressed bytes. It runs before the transaction
that records the unlinked attachment, upload audit and idempotency key.
Cancellation observed before the transaction enters COMMIT rolls back the
transaction and removes the staged object. A disconnect once COMMIT is in
flight can leave a committed upload. Retry with the same file and
idempotency key to recover the receipt. Unlinked archives follow the
uploader-only download and 24-hour purge rules below. Legacy parent links
and the Sample Window's unlinked upload reader exclude this profile. Round linking and Round aggregate limits
belong to the received-log Round contract.
[ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md) · [HTTP upload time budgets](../../../integration/http-adapter-contract.md)

### Download and retention

`GET /attachments/:id/download` requires an authenticated Actor in the
workspace and streams the authorized attachment with its MIME type, size, and
filename headers.

Every linked attachment has a parent kind (`voc`, `validation_round`, `validation_issue`, `knowledge_item`, `development_project`, `validation_round_log`). The download rule below for
VOC-level and comment attachments is the `voc` kind and is unchanged. A `validation_round` attachment (manual
Evidence of a log-lifecycle Round) is readable by an Actor who holds `platform:view` when its Round exists in the
Actor's workspace, and by nobody else; VOC rights never grant it and it never grants VOC access. A linked attachment
whose kind has no registered reader is denied (403 `permission.denied`). Linking a round attachment is the
`logLifecycle.roundEvidenceAttach` action ([log-lifecycle.md](log-lifecycle.md)), not an attachments endpoint; only
unlinked, non-archived uploads of the caller can be linked, and a linked row never moves to another parent.
Links to VOCs, comments and validation rounds accept files up to 32 MiB. Links to validation issues and 지식 Items accept only files stored by the data-file upload intake (`intake_profile = 'data-file'`, which always carries a SHA-256 hash); any other file is refused, hashed or not.
A `validation_issue` attachment (an item attachment, 항목 첨부, [ADR-0182](../../../adr/0182-person-attached-log-evidence-files.md))
is readable by an Actor who holds `platform:view` and may read the issue in the Actor's workspace (the issue detail's
visibility rule), and by nobody else; linking it is the `logLifecycle.validationIssueAttachFiles` action. Every download
of such a file first writes one `attachment_read` audit row (attachment id, parent kind, issue id, `via: download`;
never the filename); if that row cannot be written the download fails. A `knowledge_item` attachment (a 지식 Item file,
#3808) follows the same rule with the Item's read right (`platform:view` and the Item detail's visibility rule in the
Actor's workspace; an archived Item's files stay readable) and the Item id as parent id; linking it is the
`logKnowledge.itemAttachFiles` action ([log-knowledge.md](log-knowledge.md#item-files-3808-f)).
A `validation_round_log` attachment (a Round's received log archive, [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md), #3933) follows the Round's visibility (`platform:view`, same Workspace, visible immutable Round owner). It commits one `attachment_read` row before fetching bytes for each download and fails the download if that audit fails. Entry previews and worker reads are planned. It is linked by a log-lifecycle action ([received Round logs](log-lifecycle.md#received-round-logs-3933)).

A `development_project` attachment follows project visibility in the actor's Workspace and writes one body-free `attachment_read` row before each byte read. A failed audit fails the read. The [project materials actions](log-lifecycle.md#development-project-materials-3933) link default-profile uploads and let Workspace admins delete with a reason. Deletion retains a tombstone and schedules byte erasure.
A preview of a validation issue's file is the `logLifecycle.issueAttachmentPreview` read
([log-lifecycle.md](log-lifecycle.md#file-preview-3807-c1)), not an attachments endpoint; it writes the same row with
`via: preview` and the requested row window.

VOC-level attachments require full parent VOC detail access. Comment attachments
are authorized by VOC's `canReadConversationEntry` read seam, using the exact
conversation visibility rule: Public Updates for conversation readers, Internal
Comments for deny-aware triage readers, and Reporter Replies for triage readers
or the VOC Reporter's own replies. Attachments does not query conversation tables
for authorization. Unlinked uploads are downloadable only by their uploader.
Unknown, cross-workspace or archived attachments return 404; an active attachment in the workspace
whose parent entry is inaccessible or missing returns 403 `permission.denied`.

The hourly `core.attachments_purge` job reclaims unlinked uploads (no VOC, comment or other parent link) older than 24
hours. Candidate selection alone does not authorize deletion: each candidate is
locked and re-checked in a short transaction, then claimed using `archived_at`.
That transaction commits before storage deletion; `linkAttachments` rejects the
claim through its existing archived-row rejection and the parent command rolls
back. If a link commits first, the locked re-check skips that candidate, preserving
the parent, attachment row, and bytes. Storage-delete failures leave the claim in
place for the next run to retry. A successful storage deletion is followed by a
row deletion guarded by both the claim and the absence of a parent link. Fresh
uploads are never claimed.

The same job erases the bytes of deleted files (#3807 h): a row whose owning module
requested the erase (`erase_requested_at`, set with `archived_at` by
`deleteParentFile` in that module's transaction, for an admin-deleted validation issue or 지식 Item file) loses its object, and the job marks it `bytes_erased_at`. The row
stays, because the owner's deletion record and citations reference it. A storage
failure leaves the request for the next run; nothing without a request is erased.
