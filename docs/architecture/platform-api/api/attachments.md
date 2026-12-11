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

### Multipart limits

`POST /attachments` supplies `MAX_ATTACHMENT_BYTES` (25 MiB) as its multipart
`fileSize`. Larger files retain the 422 `attachment.too_large` response with
`detail.max_bytes` and a `too_large` field error at `file`. The multipart plugin's
`MULTIPART_CEILING_BYTES` is the largest profile cap (64 MiB for `data-file`).
`readFilePart` requires a caller-supplied positive integer cap up to that
ceiling. An omitted or invalid cap throws before multipart parsing, so a
route cannot silently inherit the largest cap.

### Upload transaction

Complete the object-store put before opening the metadata transaction. A slow
put holds no database connection, and metadata is recorded only against
bytes already stored. The transaction writes the attachment, audit and
idempotency receipt. If the command fails before COMMIT, including an
idempotency key/hash conflict, discard the just-written object. Replay
returns the original receipt and discards the redundant object. At or
after a failing COMMIT, retain the object because its row may have committed.
Cleanup is best effort. Log a failed delete without the storage key and
preserve the original result or error.

### Upload audit

`attachment_uploaded` uses the strict shared attachment audit schema.
Its `storage_key` detail is the filename-free `{workspace_id}/{attachment_id}`
reference. The real object key includes the filename. Leave legacy full
keys in pre-#1741 append-only history. The reduced reference keeps filenames
that may contain personal information out of new audit details.

### Data-file upload

Read the [platform file upload contract](platform-port.md#파일-올리기)
for the route, limits, refusal codes and shared mock policy. Stream the
file into `storage.put(Readable)`, counting bytes and hashing them. Check the extension upfront and hold the
64 KiB sniff prefix for content judgment. A 64 MiB file must fit
without collecting the part into one buffer or spooling it to a temporary
file. After the stream and multipart checks succeed, use the shared
`recordUpload` transaction. Oversize, type mismatch, disconnect, deadline,
storage failure or a disallowed second part leaves no recorded upload.
Discard a staged object on failure before recording, subject to the
[commit boundary](#upload-transaction) once recording starts. Release the
route slot in `finally`. The fingerprint includes the intake profile so a
key cannot replay a default upload as a data-file result.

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
belong to the [received-log Round contract](log-lifecycle.md#received-round-logs-3933).
Only the `validation_round_log` link branch accepts this intake profile.
Inspect uses one `REPEATABLE READ` snapshot. Inspect and open use stored
manifest totals for their aggregate limits, so neither needs to fetch
archive bytes to size a Round.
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
A `validation_round_log` attachment (a Round's received log archive, [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md), #3933) follows the Round's visibility (`platform:view`, same Workspace, visible immutable Round owner). It commits one `attachment_read` row before fetching bytes for each download and fails the download if that audit fails. A [Round log entry preview](log-lifecycle.md#received-round-logs-3933) records the requested window with `via: preview`. It streams at most 32 MiB of compressed bytes to a private temporary file, verifies the stored archive SHA-256, and streams the selected entry through gunzip or the ZIP reader. It verifies the entry size and SHA-256 against the Round manifest before returning any rows. The compressed digest pins the archive that passed the ADR-0184 ratio and aggregate inflated limits at intake. Each read also counts actual inflated bytes against the pinned entry size and the 128 MiB entry limit. At most two archive entry reads per process hold a slot from before storage open and spool creation through cleanup. The 10 s ATT-14 budget starts at the attachment service's entry and includes the slot wait. Temporary files are removed after success, refusal or cancellation. The [lease-bound worker read](log-lifecycle.md#worker-rest-identity-and-file-read-adr-0117-amendment-4) uses the same slot and archive reader. Its audit uses `via: worker` with the calling API token ID. The reader stages the inflated entry in a private temporary file for verification before streaming the response under the same slot and deadline. It is linked by a log-lifecycle action ([received Round logs](log-lifecycle.md#received-round-logs-3933)).

A `development_project` attachment follows project visibility in the actor's Workspace and writes one body-free `attachment_read` row before each byte read. A failed audit fails the read. The [project materials actions](log-lifecycle.md#development-project-materials-3933) link default-profile uploads and let Workspace admins delete with a reason. Deletion retains a tombstone and schedules byte erasure.
A preview of a validation issue's file is the `logLifecycle.issueAttachmentPreview` read
([log-lifecycle.md](log-lifecycle.md#file-preview-3807-c1)), not an attachments endpoint; it writes the same row with
`via: preview` and the requested row window.

Round log and XLSX previews call `judge` before any metadata refusal or slot wait. Inside the slot they lock and
recheck the active attachment, then use the [read gate](#read-gate) to judge again and record the audit.
A Round preview denied after the wait answers `preview.not_found` like a missing reference.
Text preview admits once for the probe and read under its deadline.

VOC-level attachments require `getVocDetail` to return `kind: 'full'`. Comment attachments
are authorized by VOC's `canReadConversationEntry` read seam, using the exact
conversation visibility rule: Public Updates for conversation readers, Internal
Comments for deny-aware triage readers, and Reporter Replies for triage readers
or the VOC Reporter's own replies. Attachments does not query conversation tables
for authorization. Unlinked uploads are downloadable only by their uploader.
The table has no `workspace_id` column. The storage-key prefix gates the
download's workspace. Unknown, foreign and archived attachments share the
404 `not_found.record` response. The row archive predicate
(`attachmentArchivedSql`) takes effect while the bytes may still exist.
An active attachment in the workspace whose parent entry is inaccessible or
missing returns 403 `permission.denied`.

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

### Parent deletion

Administrative deletion of validation issue files, development project
materials, 지식 Item files and received Round logs uses `deleteParentFile`
under the authorized parent's transaction and lock. For project materials
and received Round logs, the storage key must belong to the caller's
Workspace. Archive
the active row and set `erase_requested_at`, compare the reason with the
stored filename, append the parent's history, then write the ids-only
audit. A reason naming the file rolls back. A missing active row changes
nothing. Keep storage erasure out of the request.

The purge job's erase pass deletes the object for a requested row without
`bytes_erased_at`, then stamps `bytes_erased_at`. Storage failures leave
the request eligible for retry. The row stays for the owner's deletion
history and citation foreign keys. Rows without a request are ineligible.
The DB check requires an archived row for a request and a request for an
erased mark.

### Parent links

Keep `ATTACHMENT_PARENT_KINDS` aligned with `voc_attachments_parent_kind_check`.
The kinds are `voc`, `validation_round`, `validation_round_log`,
`validation_issue`, `knowledge_item` and `development_project`. Non-VOC
links write `parent_id` with NULL VOC and comment columns. Legacy rows with
NULL `parent_kind` and a VOC or comment id read as `voc`.

The owner calls `linkAttachments` inside its transaction. Unknown,
archived, already-linked or other-actor rows are refused. Validation
issues and Items require the `data-file` profile. VOCs, comments and
ordinary Rounds exclude `log-archive` and enforce the platform file cap
of 32 MiB. Development projects require `default`, that cap and their
workspace's storage-key prefix. Received log Rounds require an unexpired,
unlinked `log-archive` in their workspace, within its compressed cap and
with a stored manifest. A failing id throws `LinkAttachmentsRejected`
and rolls back the owner write and earlier links in that batch.

`recordUpload` persists the intake profile. The default command supplies
`default`. Only the data-file intake supplies `data-file`, after checking
content. The database constrains the profile and requires a SHA-256 for
`data-file`. A hash on a default upload does not establish intake eligibility.

### Evidence link end

The `manual_validation_attachment` Entity Link end resolves an active
`validation_round` attachment of the workspace with no Managed System.
Its `canRead` uses the same parent reader as download, with default denial
if that reader is absent. This keeps a link end from revealing a file its
download would refuse. See [Manual validation attachment](log-lifecycle.md#manual-validation-attachment-1451-design-d6).

### Read gate

Use the shared read gate for authorized attachment byte access. For session reads it checks
entitlement first, then invokes the registered kind's optional
`recordRead` once before fetching bytes. A denied entitlement writes
no audit. A failed audit prevents the storage read. The issue, Item,
development project and received-log Round readers have this hook.
The VOC and manual Round readers do not. `readUnlinkedUpload` is the
exception: it reads the uploader's own unlinked upload, which has no
parent to judge or audit.

Round log and XLSX previews recheck the attachment by Workspace, parent and attachment ID inside the slot.
They hold a shared lock on the active row through parent judgment and audit commit. If deletion commits
first, admission returns `preview.not_found` without an audit or storage open. Worker Round log reads perform
the same recheck and audit in the lease-admission transaction and return `404 not_found.record` if deletion
commits first. Workers run another transaction for the final authority check after staging. The same read signal
bounds pool checkout, statements, lock waits and commit in each transaction.
On abort the runner returns the signal's reason and discards any connection it holds. A late checkout goes back to
the pool without starting a transaction. A shorter pool-acquire, statement or lock timeout keeps its retryable 503
mapping. Storage opens only after admission commits and the signal is checked again. Other session reads commit
their audit in a separate transaction.

The runner sends no commit after abort. A commit already in flight can still land, leaving an audit row when
the read times out before storage opens. PostgreSQL may finish an in-flight statement before it observes the
closed socket and rolls back, bounded by the configured lock or statement timeout. The disconnected transaction
holds neither a pool entry nor a reader slot. The reader still cleans up its storage stream and scratch files.

The strict `attachment_read` detail contains ids and `via` (`download`, `preview` or `worker`),
plus the requested `{ from, limit }` for preview. Keep filenames, sheet
names and cell contents out of the retained audit.

### File preview

Use the parent module's read entry, such as
`logLifecycle.issueAttachmentPreview` or `logKnowledge.itemAttachmentPreview`.
The shared preview has no standalone HTTP route. It selects the active
file of the named parent within the workspace, then uses the [read gate](#read-gate)
with the requested window before any storage read, including the
continuation probe. The [File preview contract](log-lifecycle.md#file-preview-3807-c1)
specifies the format and resource limits, deadlines, continuation, row
numbering and refusal cases. Those source row numbers are used in row
references.

For XLSX, the spool and shared-string sidecars share the temporary write
budget. Use a preview-owned stream so cancellation can close the spool
even when the source emits no terminal event. Observe source errors from
receipt, and wait for source closure before confirming success against the
deadline and error state. Release the slot after at most three attempts to
remove its temporary directory. Log exhausted deletion at error level with
the path and error code. On first use per process, sweep matching temporary
directories older than ten minutes in an independent best-effort task
with the same removal-failure logging.
