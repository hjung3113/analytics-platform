# Notifications Module Agent Guide

## Ownership

- This module owns the notification catalogue, fan-out dispatch port, delivery job, and actor-scoped in-app read model.
- Core owns the notification concept and shared storage contract; this directory owns the implementation.
- Notifications are not a second audit log. Audit history remains in `core.audit_log` and is never mutated by this module.

## Invariants

- Callers resolve recipient Actor ids in the request transaction and pass them to `notify`; this module does not read domain repositories to resolve recipients or mutate domain records.
- **NTF-01** · `apps/platform-api/src/modules/notifications/service.ts` · One pg-boss job is enqueued per recipient in the caller's transaction, and a rollback leaves no job · a notification must never be sent for a write that did not happen · check: `apps/platform-api/src/modules/notifications/__tests__/dispatch.integration.test.ts`
- The Korean summary is rendered by the catalogue and frozen at insertion.
- **NTF-02** · `apps/platform-api/src/modules/notifications/routes.ts` · In-app reads and read/archive mutations are scoped to the session Actor and workspace; a row outside either scope is indistinguishable from an absent row · another actor's notifications must not be enumerable · check: `apps/platform-api/src/modules/notifications/__tests__/routes.integration.test.ts`
- Application DML may update only `read_at`, `archived_at`, and `email_sent_at` on `core.notifications`; there is no hard-delete path.
- **NTF-03** · `apps/platform-api/src/modules/notifications/jobs/dispatch.ts` · The handler commits the inbox row in its own transaction first, so the inbox never depends on SMTP: a send failure keeps the inbox row and the retry sends without a duplicate row · a relay outage must not lose the in-app notification · check: `apps/platform-api/src/modules/notifications/__tests__/dispatch.integration.test.ts`
- **NTF-04** · `apps/platform-api/src/modules/notifications/jobs/dispatch.ts` · Email is sent outside any transaction (a send held inside one is killed by the idle-in-transaction budget): read the row, send when `email_sent_at` is null, then stamp it with an `IS NULL` guard; a send failure throws so pg-boss retries only the email · an open transaction across an SMTP call is killed · check: `apps/platform-api/src/modules/notifications/__tests__/dispatch.integration.test.ts`
  - Delivery is at-least-once: a crash between send and stamp, or concurrent handlers for the same deduplication identity that both see a null timestamp, can send twice.
- **NTF-05** · `apps/platform-api/src/modules/notifications/channels.ts` · `MockEmailChannel.send` logs one line that carries the recipient actor id and neither the summary nor the recipient email · a notification body must not leak into logs · check: `apps/platform-api/src/modules/notifications/__tests__/channels.test.ts`
  - Logs and CLI output carry ids and counts only; never summaries, recipient emails or job payloads. Only the mock channel's log line is asserted by a test.
- Failed `notifications.dispatch` jobs are inspected and replayed with `src/cli/jobs-inventory.ts` and `src/cli/jobs-replay.ts` (allowlist: this queue only; dry run by default). Runbook: `ops/platform-api/docs/release/failed-jobs-replay.md`.

## Verification

- Cover transactional enqueue/rollback, handler idempotency, inbox row kept on a send failure and a retry that sends once without a duplicate row, no open transaction during the send, queue boot validation, actor/workspace isolation, and the database grant boundary when changing this module.
