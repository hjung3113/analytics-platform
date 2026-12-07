# log-explorer module

The Source side of this module (the `SourceReadPort` seam ADR-0119, the four reads `logExplorer.records|window|parsed|periods`, token scopes, the daily body budget, the export `POST /api/v1/log-explorer/export`, the admin `logExplorer.usage`) has no tables, repositories or migrations of its own; the only storage is the Investigations section below (`repositories/`) plus `core.rate_limits` counters.
Design: `docs/design/features/log-explorer/README.md`; contract: `docs/architecture/platform-api/api/log-explorer.md`.

## Invariants

- **LEX-01** · `apps/platform-api/src/modules/log-explorer/errors.ts` · Source text is never stored, logged, audited or thrown: a port call throws only `SourceReadError` whose content is one code (`aborted`, `time_budget_exceeded`, `adapter_failed`, `invalid_request`, `invalid_response`) · a log line must not become a side channel for Source text · check: `apps/platform-api/src/modules/log-explorer/__tests__/leak-boundary.test.ts`
- **LEX-02** · `apps/platform-api/src/modules/log-explorer/errors.ts` · `toSourceReadError` rebuilds every thrown error as a fresh code-only `SourceReadError` from a whitelisted code; a dressed-up one carrying a body in message, cause or extra fields is not passed through (anything else is `adapter_failed`, a malformed answer `invalid_response`) · an adapter must not smuggle text through an error · check: `apps/platform-api/src/modules/log-explorer/__tests__/leak-boundary.test.ts`
- **LEX-03** · `apps/platform-api/src/modules/log-explorer/ports/guarded.ts` · `guardSourceReadPort` validates the request before the adapter is called, enforces AbortSignal and the time budget against an adapter that ignores them and refuses a late answer, cuts row text at 8,000 chars with `truncated`, recomputes the time-reversal marker and the window `truncated` flag, and fails closed (`invalid_response`) on an answer whose locations are out of file-then-line order, repeated or outside the request · an unguarded adapter could return unbounded or unordered text · check: `apps/platform-api/src/modules/log-explorer/__tests__/guard.test.ts`
  - Wire every entry point (`index.ts`, `read-endpoints.ts`) through `guardSourceReadPort`; the test wraps the port directly and does not see a missing wrapper. An answer outside the `@ap/contract-schemas` v0 shapes is also refused; no test asserts that.
- **LEX-04** · `apps/platform-api/src/modules/log-explorer/domain/time-reversal.ts` · Order is file order then line; never re-sort by timestamp (`markTimeReversals` only sets a flag) · the Source's order is the evidence order a reader follows · check: `apps/platform-api/src/modules/log-explorer/__tests__/guard.test.ts`
- **LEX-05** · `apps/platform-api/src/modules/log-explorer/read-endpoints.ts` · `unsupported`, `permission_denied` and `source_absent` are answered states, not errors; no fake trace, Top View or verdict · a missing capability must not read as an empty or successful read · check: `apps/platform-api/src/modules/log-explorer/__tests__/read-endpoints.test.ts`
- **LEX-06** · `apps/platform-api/src/modules/log-explorer/domain/evidence-ref.ts` · An `EvidenceRef` is `{ fileRef, line, fileSha256, note? }` and nothing else; an extra key is refused · a location must never grow into a body or excerpt · check: `apps/platform-api/src/modules/log-explorer/__tests__/evidence.test.ts`
- **LEX-07** · `apps/platform-api/src/modules/log-explorer/index.ts` · The barrel never imports the synthetic adapter (`adapters/synthetic/`) or `testing/`: they are dev/test only, and `test-support/log-explorer-dev-assembly.ts` injects the synthetic one · synthetic output must never reach production · check: `apps/platform-api/src/modules/log-explorer/__tests__/production-graph.test.ts`
  - Synthetic output carries `synthetic: true` and the label «합성» ("synthetic").
- **A real adapter proves itself with `testing/source-read-contract.ts`** (`runSourceReadContract(vitest api, target)`; scenario requirements in its header, negative controls included). Search-capable targets use `runSourceReadContract`; window-only targets use `runSourceWindowContract` in the same harness. Missing capabilities must answer an allowed `unsupported` reason, never a fabricated result.
- Limits are start values (design §3.1): change them in `@ap/contract-schemas` `source-read.ts` and `domain/limits.ts` together.

## Read endpoints

- **The right is judged inside the read, per request, and again before the text leaves** (`explorer.source.read` via `checkService`, then `SourceOwnerAccess`); a refusal is the answered state `permission_denied`, not a dispatch `forbidden`.
  - Production defaults to no `sourceReadPort` and deny-all owner access. `source-assembly.ts` enables only an explicit directory provider and reloads exact workspace/actor/owner secret grants per judgment. Configuration, Linux mount constraints and private conformance checks: [server README](../../../README.md#optional-source-window-provider-1817). Never wire the synthetic adapter into production; `buildServer({ logExplorer })` is the injection seam.
  - Directory windows require a server-resolved Round manifest in `SourceReadContext.trustedSampleSet`; client hashes/sample sets are not trusted. Keep the strict v0 request unchanged. The adapter hashes the entire byte stream before returning bounded rows, without caching bodies or digests. Search, Parser, periods and Top View remain unsupported; dataset availability has no trusted Round binding and remains unverified.
- **Page cursors are encrypted (AES-256-GCM) and request-bound** (`domain/cursor.ts`): the client never holds or can read an adapter cursor (it may carry log text); `WIRE_CURSOR_MAX` derives from the worst permitted adapter cursor.
  - Change the binding fields together with the contract doc.
- **`read-service.ts` is the only writer of the read event** `explorer.source.read` (closed schema in `@ap/feature-shared`): counts, digest, filter keys, result code; if the audit write fails, the read fails.
  - `leak-boundary.test.ts` allows `audit.record` in `read-service.ts`, `export-service.ts` and the investigation files (`INVESTIGATION_AUDIT_OK`) only; `read-endpoints.test.ts` pins that the row holds no body, filter value or file reference.
- Param errors name the field path and the schema's static message, never the value (`domain/read-params.ts`).
- The signal comes from `EndpointHandlerArgs.signal`; menu dispatch aborts it when the client closes the connection.

## Tokens, budget and export

- **Scopes:** `explorer.source.read`, `explorer.export`, `explorer.investigate` are capabilities, hence token scopes (`feature-shared` `CAPABILITY_META`, all sensitive, no Admin bypass). Export is its own right, never implied by the read.
  - Every authenticated token passes the read endpoints' entry gate (`authorize`) so a token without `explorer.source.read` still leaves a body-free attempt audit; the scope and the data right are judged inside the read (`holdsCapability`: no scope = `permission_denied` / `capability_not_held`, no Source access).
  - A service token's Source-owner grant is the same `SourceOwnerAccess` seam; do not add a table.
- **Budget and counters live in `usage-store.ts`, counters only** (rows of `core.rate_limits`, no migration). `domain/budget.ts` says who is counted (token + Actor for a token call, session Actor for a session) and holds the 50 MB all-or-nothing reservation; a reservation pins its UTC day for every write and refund.
  - What is charged is the serialized response body as sent (read: the menu-query envelope; export: the file), never the raw text length. A read is refused before the Source is asked and again after the answer if it would pass the budget; the page is never cut.
- **The export (`export-service.ts`, `export-routes.ts`) refuses before the first byte, never cuts:** rows ≤ 10,000; file ≤ 5 MB (bounded in-memory buffer, nothing stored); quotas — 1 concurrent via a `core.rate_limits` lease released by its own lease id so a late cleanup never frees a replacement, 20 a day, budget.
  - The whole response (Source reads and stream) is capped (`exportTotalMs`, 120 s) below the 150 s lease. Malformed bodies and `investigationId` attempts are audited with `sourceOwner`/digest/format null.
  - The right is judged after every Source page and immediately before every chunk, the first included (token active, capability, Source owner); a failure stops the stream and the audit says `revoked`.
- `leak-boundary.test.ts` fails if the module imports anything that reaches an LLM, embedding, search index or notification.
- Change the limits in `@ap/contract-schemas` `log-explorer-export.ts` together with the contract doc.

## Investigations

Owns the shareable state of a log investigation: its sample set (or the Round it references), saved filters and the evidence locations (API: `docs/architecture/platform-api/api/log-explorer.md`). Everything uses the single menu `log-explorer` (`menu.ts`).

- An `EvidenceRef` is `{ fileRef, line, fileSha256, note? }`: a location, never a body or excerpt. `domain/evidence.ts` refuses any other key; the cap is 100 and a `(fileRef, line)` is held once.
- `round_id` is a plain uuid, no cross-schema FK. A round origin stores no sample set; the read resolves it through the log-lifecycle barrel port (`lifecycleRead.getRoundSampleSet`), never through lifecycle repositories.
  - Create and every versioned write on a round-origin investigation resolve the Round through the same port on the write transaction before mutating; an unresolvable Round refuses the write (`roundId: not_found`), changing nothing and writing no audit row.
- Everything is owner-scoped: the list, the detail and every write find only the caller's own row in the session workspace; another owner's id, another workspace's id and an unknown id are the same answer (`data: null`, `not_found`).
- Stored refs are never deleted when access is lost; the detail returns each with a state (`domain/ref-state.ts`): `no_access` with `capability_lost` or `round_not_visible`. The Source ACL is the read side's seam: every ref carries `sourceAccess: 'unchecked'`; do not fabricate Source reads here.
- Versioned actions lock the row in `currentVersion` (`FOR UPDATE`); the engine answers `conflict` / `not_found`; an archived row is final (`illegal_transition`).
- Every write is one transaction: row change and one `core.audit_log` row. Audit detail has filter keys, counts and a note length only (`packages/feature/shared/src/audit/log-explorer-investigation.ts`, strict); filter keys are identifier-like so a key cannot carry a value.
- The capability `explorer.investigate` (menu permission `explorer:investigate`) is registered in `packages/feature/shared/src/enums/capabilities.ts`, the supported-scope policy and the `permissions` declaration of `investigationContribution` (`index.ts`); `platform-port/permissions.ts` is not edited for a menu permission.
- `logExplorer.evidenceLinks` (`read-endpoints.ts`): reverse lookup of an evidence location, entry right `platform:view`, read only through the log-lifecycle barrel port `deps.lifecycleEvidence` (`lifecycleEvidenceRead`); ids and locations only, no Source access, no audit. `__tests__/lifecycle-boundary.test.ts` pins that no explorer file imports a lifecycle repository or schema.

## Evidence handoff

- `logExplorer.evidenceHandoff` (`investigation-handoff.ts`, pure parts in `domain/handoff.ts`) calls the log-lifecycle `roundEvidenceRefIntake` and the log-knowledge `draftEvidenceIntake` (barrels only, via `deps.handoff`) inside its own transaction; it never writes receiver tables, and a receiver refusal rolls everything back.
  - Right: `explorer.handoff` (menu permission `explorer:handoff`) plus the receiver's own, judged in `authorize` from the raw `input.target.kind` (`canAttach` / `canIntake`, so also on an idempotency replay) and again in `handle`.
- The `unresolved` judgment is ours: one guarded `getWindow(before 0, after 0)` per ref, `ok` / `source_absent` only; anything else (or no port, or a denied Source owner) refuses the handoff, and the window body is dropped at once. Never store an unknown state as unresolved, and never pass a Source body to a receiver, the audit or the answer.
- Contract: `docs/architecture/platform-api/api/log-explorer.md` «Evidence handoff»; audit `explorer.evidence_handed_off` is body-free (`audit/log-explorer-investigation.ts`).
