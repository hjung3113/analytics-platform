# Attachments Module Agent Guide

## Ownership

Attachments owns the upload and download commands, the storage seam, the filename and MIME rules, and the link step that attaches an uploaded file to a parent (`linkAttachments`): a VOC, a VOC comment, a validation round or its received logs, a validation issue, a 지식 Item, or a development project. It writes only `voc.voc_attachments`.

It implements Core's attachment governance (`apps/platform-api/docs/02-domain-module-boundaries.md`) — it is not a second owner. Storage shape and server-proxied transfer are FO ADR-0011. VOC owns the read projections of its own attachment links (`voc/repo-read.ts`).

## Invariants

- **ATT-01** · `apps/platform-api/src/modules/attachments/service.ts` · Put before opening the DB transaction. · check: `apps/platform-api/src/modules/attachments/__tests__/upload-command.integration.test.ts`
- **ATT-02** · `apps/platform-api/src/modules/attachments/service.ts` · Delete on definite non-commit or replay/conflict. Keep after ambiguous COMMIT. · check: `apps/platform-api/src/modules/attachments/__tests__/upload-command.integration.test.ts`
- **ATT-03** · `apps/platform-api/src/modules/attachments/routes.ts` · Preserve the cap and oversize reply. · check: `apps/platform-api/src/modules/attachments/__tests__/post-attachments-validation.integration.test.ts`
- **ATT-04** · `apps/platform-api/src/modules/attachments` · Keep the shared audit schema, filename-free key and old history. · check: `apps/platform-api/src/modules/attachments/__tests__/post-attachments-happy.integration.test.ts`
- **ATT-05** · `apps/platform-api/src/modules/attachments` · Use the storage prefix as workspace gate. Foreign is 404. · check: `apps/platform-api/src/modules/attachments/__tests__/get-attachments-download.integration.test.ts`
- **ATT-06** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · Sync `ATTACHMENT_PARENT_KINDS`, DB CHECK, reader registry and owner link command. Keep legacy VOC rows. · check: `apps/platform-api/src/modules/attachments/__tests__/link-parent-kind.integration.test.ts`
- **ATT-08** · `apps/platform-api/src/modules/attachments/entity-link-provider.ts` · Resolve active workspace Round files via the parent reader. · check: `apps/platform-api/src/modules/attachments/__tests__/entity-link-provider.test.ts`
- **ATT-09** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · Gate unlinked uploads on uploader, VOC downloads on full detail. · check: `apps/platform-api/src/modules/attachments/__tests__/parent-kinds.test.ts`
- **ATT-10** · `apps/platform-api/src/modules/attachments/repo.ts` · Link in the owner transaction. Refuse foreign, archived, linked, wrong-profile or oversize files. · check: `apps/platform-api/src/modules/attachments/__tests__/link-parent-kind.integration.test.ts`
- **ATT-11** · `apps/platform-api/src/modules/attachments/service.ts` · Return 404 for archived files, regardless of byte erasure. · check: `apps/platform-api/src/modules/attachments/__tests__/get-attachments-download.integration.test.ts`
- **ATT-12** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · Gate download and preview with `admitRead`. Commit registered body-free audits before storage access. · check: `apps/platform-api/src/modules/attachments/__tests__/parent-kinds.test.ts`
- **ATT-13** · `apps/platform-api/src/modules/attachments/data-file-intake.ts` · Stream and validate before recording. Clean up on failure and isolate data-file replays. · check: `apps/platform-api/src/modules/attachments/__tests__/data-file-intake.integration.test.ts`
- **ATT-14** · `apps/platform-api/src/modules/attachments/preview-text.ts` · Check parent, gate and audit, then open storage (including resume probes). Align CSV rows with citations. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/validation-issue-preview.integration.test.ts`
- **ATT-15** · `apps/platform-api/src/modules/attachments/repo.ts` · Archive, queue erasure, write history and audit under the parent lock. Purge retries and retains the row. · check: `apps/platform-api/src/modules/core/jobs/__tests__/purge-unlinked-attachments.integration.test.ts`
- **ATT-16** · `apps/platform-api/src/modules/attachments/log-archive.ts` · Use one inspect snapshot. Bind approved manifest, hash and inflated budgets to Round open/link. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-logs.integration.test.ts`
- **ATT-07** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · Unregistered kind: deny download (403) without a fallback reader, including VOC. · check: `apps/platform-api/src/modules/attachments/__tests__/get-attachments-download.integration.test.ts`

## Cross-System Rules

- ATT-07 also checks reader default-deny in `apps/platform-api/src/modules/attachments/__tests__/parent-kinds.test.ts:91`.

- The purge job claims old unlinked rows by locking, re-checking, and setting `archived_at` in a short transaction before deleting storage; the link guard rejects claimed rows; storage failures retain the claim for retry. Only still-claimed, unlinked rows are deleted. Its erase pass (ATT-15) reads only `voc_attachments` columns, so it knows no owner's records.
- `linkAttachments` and the purge job treat a row as unlinked only when `voc_id`, `comment_id` and `parent_id` are all NULL; leaving `parent_id` out of the purge predicate deletes linked non-VOC evidence.
- `listAttachmentsByParent` (`repo-read.ts`, barrel) lists a non-VOC parent's active attachments for the workspace (`includeArchived` adds archived ones with `archived: true`, for a reader that shows a cited file as gone); the caller has already judged read access to the parent.
- The `data-file` route's body is bounded by its own budget, `DATA_FILE_BODY_TIMEOUT_MS` (225 s: the contract's 240 s `DATA_FILE_UPLOAD_TIMEOUT_MS`, the client's wait, less 15 s for the answer to reach the client), declared as `config.requestBodyTimeoutMs`; every other route, `POST /attachments` and `POST /api/v1/platform/files` included, keeps `HTTP_REQUEST_TIMEOUT_MS` (30 s, `lib/request-body-timeout.ts`; #3807, #3860). Pinned by `apps/platform-api/src/modules/platform-port/__tests__/platform-files-route.test.ts` and `apps/platform-api/src/lib/__tests__/request-body-timeout.test.ts`.

## Verification

- Find orphaned objects with the [orphan runbook](../../../../../ops/platform-api/docs/release/attachment-orphans.md).
- Change upload profiles with both platform file routes and the shared contract cap. Run `apps/platform-api/src/modules/attachments/__tests__/upload-part-closing-boundary.test.ts` over a real socket when changing multipart intake. Injection cannot reproduce a missing closing boundary.
- Check the parent module's integration for cross-workspace and per-parent reads, including failed audits. Keep filename, sheet names and cell text out of the audit. Check preview/continuation budget and line numbering with the preview tests.
