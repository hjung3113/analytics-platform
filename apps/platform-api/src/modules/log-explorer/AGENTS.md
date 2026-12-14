# log-explorer module

The Source side of this module (the `SourceReadPort` seam ADR-0119, the four reads `logExplorer.records|window|parsed|periods`, token scopes, the daily body budget, the export `POST /api/v1/log-explorer/export`, the admin `logExplorer.usage`) has no tables, repositories or migrations of its own; the only storage is the Investigations section below (`repositories/`) plus `core.rate_limits` counters.
Design: `docs/design/features/log-explorer/README.md`; contract: `docs/architecture/platform-api/api/log-explorer.md`.

## Invariants

- Run the Source contract harness for each real adapter. Search-capable adapters use `runSourceReadContract`; window-only adapters use `runSourceWindowContract`. Fail closed on port output outside the requested shape, time or row budget.
- Keep Source limits in `@ap/contract-schemas` and the module's `domain/limits.ts` aligned.

- **LEX-01** · `apps/platform-api/src/modules/log-explorer/errors.ts` · Source text is never stored, logged, audited or thrown: a port call throws only `SourceReadError` whose content is one code (`aborted`, `time_budget_exceeded`, `adapter_failed`, `invalid_request`, `invalid_response`) · a log line must not become a side channel for Source text · check: `apps/platform-api/src/modules/log-explorer/__tests__/leak-boundary.test.ts`
- **LEX-07** · `apps/platform-api/src/modules/log-explorer/index.ts` · The barrel never imports the synthetic adapter (`adapters/synthetic/`) or `testing/`: they are dev/test only, and `test-support/log-explorer-dev-assembly.ts` injects the synthetic one · synthetic output must never reach production · check: `apps/platform-api/src/modules/log-explorer/__tests__/production-graph.test.ts`

## Read endpoints

- Confirm capability and Source owner before reading and again before text leaves. Production uses the explicitly configured directory provider and reloads exact owner grants per judgment. Read its [API contract](../../../../../docs/architecture/platform-api/api/log-explorer.md) before changing directory assembly, cursor encoding or audit.
- Only the server may supply a trusted Round manifest to directory windows. Keep cursor binding fields aligned with the API contract and keep raw adapter cursors off the wire.
- Menu Dispatch passes the connection abort signal. Read/audit failure must stop delivery. Keep audit payloads aligned with the closed shared schema.

## Tokens, budget and export

- Update `@ap/contract-schemas` `log-explorer-export.ts` and the API contract together when changing limits. Charge budget on serialized output and decide the cap before delivery.
- Judge capability and Source ownership inside a read so an authenticated token's denied attempt can still be audited. During export rejudge after each Source page and before each chunk, including the first. Keep the response deadline below the lease TTL.

## Investigations

- For a Round origin, resolve the sample set through the lifecycle barrel on the caller's transaction. Reuse its evidence port for reverse lookups and never read lifecycle tables.
- When changing `explorer.investigate`, check the shared capability, token scope policy and the menu permission declaration together.
- Keep investigation audit aligned with `packages/feature/shared/src/audit/log-explorer-investigation.ts`. A reference is a location. Retain it even if the Source grant is lost, then return its status without a body.

## Evidence handoff

- `logExplorer.evidenceHandoff` (`investigation-handoff.ts`, pure parts in `domain/handoff.ts`) calls the log-lifecycle `roundEvidenceRefIntake` and the log-knowledge `draftEvidenceIntake` (barrels only, via `deps.handoff`) inside its own transaction; it never writes receiver tables, and a receiver refusal rolls everything back.
  - Right: `explorer.handoff` (menu permission `explorer:handoff`) plus the receiver's own, judged in `authorize` from the raw `input.target.kind` (`canAttach` / `canIntake`, so also on an idempotency replay) and again in `handle`. When optional `add` is supplied (only with `target: { kind: 'knowledgeDraft', mode: 'create' }` and `refs` equal to that single location), `explorer.investigate` is also required in `authorize` and `authorizeAtCommit`, the line is added to the investigation in the same transaction (bumping `row_version` and recording `explorer.evidence.added` alongside `explorer.evidence_handed_off`), and any refusal rolls back both writes.
- The `unresolved` judgment is ours: one guarded `getWindow(before 0, after 0)` per ref, `ok` / `source_absent` only; anything else (or no port, or a denied Source owner) refuses the handoff, and the window body is dropped at once. Never store an unknown state as unresolved, and never pass a Source body to a receiver, the audit or the answer.
- Dialog reads (`handoff-endpoints.ts`): `logExplorer.handoffCheck` answers ref statuses only (stored locations, or a single unstored sample-set candidate when the investigation is open, below cap, and the caller holds `explorer.investigate`) and passes one final delivery decision (`decideHandoffDelivery`, single read-only DB snapshot covering `explorer.handoff`, `explorer.investigate` for candidates, and Round visibility, plus Source-owner check, no await after it). Authorization is as of the start of the delivery decision, which performs only bounded authority reads; a change committed after that instant may not be reflected. Round model preselection lives on its own short read `logExplorer.handoffRoundModel` using the exact-ID `getActiveModelChoice` projection for the active visible model.
- Contract: `docs/architecture/platform-api/api/log-explorer.md` «Evidence handoff»; audit `explorer.evidence_handed_off` is body-free (`audit/log-explorer-investigation.ts`).
