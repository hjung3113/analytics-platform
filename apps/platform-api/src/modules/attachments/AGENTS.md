# Attachments Module Agent Guide

## Ownership

Attachments owns upload, download, storage, filename and MIME rules, and `linkAttachments` for a VOC, comment, validation round, received log, validation issue, 지식 Item or development project. It writes only `voc.voc_attachments`.

It implements Core's attachment governance (`apps/platform-api/docs/02-domain-module-boundaries.md`) — it is not a second owner. Storage shape and server-proxied transfer are FO ADR-0011. VOC owns the read projections of its own attachment links (`voc/repo-read.ts`).

## Invariants

- **ATT-01** · `apps/platform-api/src/modules/attachments/service.ts` · For upload storage or transaction boundaries, see [Upload transaction][att-01]. · check: `apps/platform-api/src/modules/attachments/__tests__/upload-command.integration.test.ts`
- **ATT-02** · `apps/platform-api/src/modules/attachments/service.ts` · For upload rollback or replay, see [Upload transaction][att-01]. · check: `apps/platform-api/src/modules/attachments/__tests__/upload-command.integration.test.ts`
- **ATT-03** · `apps/platform-api/src/modules/attachments/routes.ts` · For multipart upload limits, see [Multipart limits][att-03]. · check: `apps/platform-api/src/modules/attachments/__tests__/post-attachments-validation.integration.test.ts`
- **ATT-04** · `apps/platform-api/src/modules/attachments` · For upload audit detail, see [Upload audit][att-04]. · check: `apps/platform-api/src/modules/attachments/__tests__/post-attachments-happy.integration.test.ts`
- **ATT-05** · `apps/platform-api/src/modules/attachments` · For download workspace filtering, see [Download and retention][att-05]. · check: `apps/platform-api/src/modules/attachments/__tests__/get-attachments-download.integration.test.ts`
- **ATT-06** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · For parent kinds or row shape, see [Parent links][att-06]. · check: `apps/platform-api/src/modules/attachments/__tests__/link-parent-kind.integration.test.ts`
- **ATT-08** · `apps/platform-api/src/modules/attachments/entity-link-provider.ts` · For manual attachment Entity Links, see [Evidence link end][att-08]. · check: `apps/platform-api/src/modules/attachments/__tests__/entity-link-provider.test.ts`
- **ATT-09** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · For VOC and unlinked read access, see [Download and retention][att-05]. · check: `apps/platform-api/src/modules/attachments/__tests__/parent-kinds.test.ts`
- **ATT-10** · `apps/platform-api/src/modules/attachments/repo.ts` · For link eligibility or rollback, see [Parent links][att-06]. · check: `apps/platform-api/src/modules/attachments/__tests__/link-parent-kind.integration.test.ts`
- **ATT-11** · `apps/platform-api/src/modules/attachments/service.ts` · For archived downloads, see [Download and retention][att-05]. · check: `apps/platform-api/src/modules/attachments/__tests__/get-attachments-download.integration.test.ts`
- **ATT-12** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · [Read gate and audit][att-12]. · check: `apps/platform-api/src/modules/attachments/__tests__/parent-kinds.test.ts`
- **ATT-13** · `apps/platform-api/src/modules/attachments/data-file-intake.ts` · For data-file intake, see [Data-file upload][att-13]. · check: `apps/platform-api/src/modules/attachments/__tests__/data-file-intake.integration.test.ts`
- **ATT-14** · `apps/platform-api/src/modules/attachments/preview-text.ts` · For file preview, see [File preview][att-14]. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/validation-issue-preview.integration.test.ts`
- **ATT-15** · `apps/platform-api/src/modules/attachments/delete-parent-file.ts` · For parent deletion or purge, see [Parent deletion][att-15]. · check: `apps/platform-api/src/modules/core/jobs/__tests__/purge-unlinked-attachments.integration.test.ts`
- **ATT-16** · `apps/platform-api/src/modules/attachments/log-archive.ts` · [Received log upload][att-16] and worker reads share a checked archive reader. Audit before opening storage. · check: `apps/platform-api/src/modules/log-lifecycle/__tests__/round-logs.integration.test.ts`
- **ATT-17** · `apps/platform-api/src/db` · Bind slot-held transactions to the [read signal][att-12]. · check: `pnpm --filter @ap/platform-api test:integration src/db/__tests__/deadline-transaction.integration.test.ts`
- **ATT-07** · `apps/platform-api/src/modules/attachments/parent-kinds.ts` · Unregistered kind: deny download (403) without a fallback reader, including VOC. · check: `apps/platform-api/src/modules/attachments/__tests__/get-attachments-download.integration.test.ts`

## Cross-System Rules

- Round evidence, links and projection follow [LLC-07/08/16](../log-lifecycle/AGENTS.md#invariants). For Item files, see [LKN-06/07/08/09](../log-knowledge/AGENTS.md#invariants).

- ATT-07 also checks reader default-deny in `apps/platform-api/src/modules/attachments/__tests__/parent-kinds.test.ts:91`.

- The purge job claims old unlinked rows by locking, re-checking, and setting `archived_at` in a short transaction before deleting storage; the link guard rejects claimed rows; storage failures retain the claim for retry. Only still-claimed, unlinked rows are deleted. Its erase pass (ATT-15) reads only `voc_attachments` columns, so it knows no owner's records.
- `linkAttachments` and the purge job treat a row as unlinked only when `voc_id`, `comment_id` and `parent_id` are all NULL; leaving `parent_id` out of the purge predicate deletes linked non-VOC evidence.
- `listAttachmentsByParent` (`repo-read.ts`, barrel) lists a non-VOC parent's active attachments for the workspace (`includeArchived` adds archived ones with `archived: true`, for a reader that shows a cited file as gone); the caller has already judged read access to the parent.
- The `data-file` route's body is bounded by its own budget, `DATA_FILE_BODY_TIMEOUT_MS` (225 s: the contract's 240 s `DATA_FILE_UPLOAD_TIMEOUT_MS`, the client's wait, less 15 s for the answer to reach the client), declared as `config.requestBodyTimeoutMs`; every other route, `POST /attachments` and `POST /api/v1/platform/files` included, keeps `HTTP_REQUEST_TIMEOUT_MS` (30 s, `lib/request-body-timeout.ts`; #3807, #3860). Pinned by `apps/platform-api/src/modules/platform-port/__tests__/platform-files-route.test.ts` and `apps/platform-api/src/lib/__tests__/request-body-timeout.test.ts`.

## Verification

- Find orphaned objects with the [orphan runbook](../../../../../ops/platform-api/docs/release/attachment-orphans.md).
- Change upload profiles with both platform file routes and the shared contract cap. Run `apps/platform-api/src/modules/attachments/__tests__/upload-part-closing-boundary.test.ts` over a real socket when changing multipart intake. Injection cannot reproduce a missing closing boundary.
- Check the parent module's integration for cross-workspace and per-parent reads, including failed audits. Keep filename, sheet names and cell text out of the audit. Check preview/continuation budget and line numbering with the preview tests.

## API contract references

[att-01]: ../../../../../docs/architecture/platform-api/api/attachments.md#upload-transaction
[att-03]: ../../../../../docs/architecture/platform-api/api/attachments.md#multipart-limits
[att-04]: ../../../../../docs/architecture/platform-api/api/attachments.md#upload-audit
[att-05]: ../../../../../docs/architecture/platform-api/api/attachments.md#download-and-retention
[att-06]: ../../../../../docs/architecture/platform-api/api/attachments.md#parent-links
[att-08]: ../../../../../docs/architecture/platform-api/api/attachments.md#evidence-link-end
[att-12]: ../../../../../docs/architecture/platform-api/api/attachments.md#read-gate
[att-13]: ../../../../../docs/architecture/platform-api/api/attachments.md#data-file-upload
[att-14]: ../../../../../docs/architecture/platform-api/api/attachments.md#file-preview
[att-15]: ../../../../../docs/architecture/platform-api/api/attachments.md#parent-deletion
[att-16]: ../../../../../docs/architecture/platform-api/api/attachments.md#received-log-upload-3933
