# @ap/contract-schemas

Zod wire-contract schemas and JSON Schema 2020-12 artifacts. [ADR-0096](https://github.com/hjung3113/analytics-platform/blob/main/docs/adr/0096-contract-schemas-zod-source-and-reference-implementations.md) owns the source-direction decision. This private workspace package is outside `SDK_PACKAGES`; `pnpm sdk:schemas` produces a release asset, not a sixth installable SDK package.

## Editing schemas

- Production `src/**` imports `zod` (exact version in package.json, using `zod/v4`) and its own files. Canonical `@ap/contracts` policy enters through `src/canonical-policy.ts` alone: it re-exports, by relative path, exactly what the schemas need, and `tsconfig.runtime.json` emits those sources so the server gets no SDK dependency. Test files alone may import `@ap/contracts`, its `@ap/contracts/build` entry, its `vocab.json` and the shared stored-panel cases `@ap/contracts/testing/saved-view-panels`.
- Keep schema-owned vocabulary lists in `src/vocab.ts`. `vocab.test.ts` and type-equivalence tests bind them to the contracts vocabulary. Open app-owned permissions remain strings (ADR-0072).
- Schemas are the intended source, but until the first Node runtime tarball consumer the existing hand-written `@ap/contracts` types stay and `equivalence.test.ts` must prove equality under `tsc`. Its test-only `Wire<T>` removes readonly modifiers; endpoint declarations also normalize Permission brands, turn paramKeys into key lists, and drop phantom `_types`. A remaining mismatch is a blocker: report it instead of weakening either representation.
- Keep `.readonly()` out of schemas: it adds JSON Schema `readOnly` metadata. Retain field-comment semantics, including present sourceLogicVersions being non-empty, distinct, non-empty strings.
- Server leaves: a `tsconfig.<leaf>.json` next to `tsconfig.runtime.json` compiles canonical contracts sources as-is into `dist/<leaf>` and `package.json` exports them as a subpath; the core server imports their types and runtime exports directly. A leaf file imports nothing, or only modules already inside a leaf: a type-only import still pulls the whole graph into the program. `turbo.json` `@ap/contract-schemas#build` inputs lists exactly the contracts sources the runtime build and the leaves read; `tooling/sdk/contract-schemas-inputs.test.mjs` (`pnpm sdk:test`) compares both directions. Current leaves: `./share-snapshot-policy` (share-snapshot-policy.ts, guards.ts, well-formed-text.ts, app-relative-path.ts, result.ts; #1869) and `./saved-view-policy` with `./app-relative-path` (saved-view-policy.ts, app-relative-path.ts under the one `tsconfig.saved-view-policy.json`; #3294), `./rich-content` (comment normalization and the pure TipTap helpers; #3808), and `./data-file-policy` (`adapter/data-file-policy.ts`: data-file extensions, recorded MIME types, the content check and the upload budget `DATA_FILE_UPLOAD_TIMEOUT_MS`, shared with the mock server and the HTTP adapter; #3807), plus `./row-reference` (`row-reference.ts`, citation types and limits; #3807) and `./columnar` (`menu/columnar.ts`: the chunk request check and the row-to-column conversion, shared with the mock server, and the column answer check; #4934). Unit tests import the canonical contracts sources, never `dist`: only a task that depends on `@ap/contract-schemas#build` (`@ap/platform-api` lint, typecheck and test) may import a compiled subpath. `links/saved-view.ts` imports from the policy module and never the reverse.

## Generated files and gates

- After schema edits, run `pnpm --filter @ap/contract-schemas gen:schemas` and commit `schemas/*.json`.
- After menu endpoint edits, run `pnpm --filter @ap/contract-schemas gen:endpoints` and commit `endpoints.json`. The Vite loader reads `menus/*/*/src/endpoints.ts` and `platform/*/src/endpoints.ts`, including grouped exports, validates declarations and rejects duplicate IDs, then sorts by ID. External module endpoints and mock assembly are outside this snapshot.
- Endpoint drift runs through root `pnpm sdk:test` (`tooling/sdk/sdk-schemas.test.mjs` calls `check:endpoints`). Keep this outside the package test's turbo cache: menu files live outside this package and must invalidate the check. Package unit tests remain scoped to `src/**/*.test.ts`.
- Verify changed schemas with package `lint`, `typecheck` and `test`, then root `pnpm sdk:test`. Completion requires committed snapshots matching both schema and endpoint sources.

## Artifact format rules

- Keep artifact and runtime differences explicit. JSON Schema describes shape; canonical ordering, lone surrogates, byte budgets, plain-data checks and stored-state checks may require runtime validation. Preserve strict fixed shapes and the Condition map's arbitrary-axis schema.
- Round log `fileRef` (1,024) and archive entry names (987) count code points in the artifact and at runtime; the shared BMP and supplementary boundary table in `src/__tests__/round-log-entry-preview.test.ts` pins both.
- Keep Context identifiers aligned with the Kernel contract and `contextCapabilitySchema` aligned with the declarable capabilities. Check emitted timestamps and wall-clock ranges against the corresponding runtime validators.
- For Source reads and exports, change caller limits and the API contracts with the schemas. Keep sample set refinements aligned with log-lifecycle. Oversize export ranges reach the server's `explorer.range_too_large` refusal.
- Keep the saved-view chart config schema aligned with `invalidChartConfig` via their shared cases. For menu snapshots, update the contracts emitter and the API's copy together. The server validates row order and digest.
- Build release assets with `pnpm sdk:schemas`; verify by checksum because tar mtimes prevent byte reproducibility.

### VF worker contract: what only the server checks

- Keep VF claim's open body and true-only capability declarations aligned with the worker parser. Keep the SDK review vocabulary aligned with `@ap/feature-shared`. For SDK/server differences, read the [VF worker REST contract](../../../docs/architecture/platform-api/api/log-lifecycle.md#worker-rest-for-vf-review) and update `vf-worker-schema-equivalence.test.ts` alongside the parser/schema. Its server-only refusal cases check field code and path for secret checks, admission and the canonical body cap.
- Keep the queue claim profile limits aligned with the API and stored `engineProfileRef`. `claim-filter.test.ts` checks both parsers. The validation opinion schema fixes per-field shapes and caps; the server judges settings, sample and per-attempt totals.

## Deferred work

[The #531 scope record](https://github.com/hjung3113/analytics-platform/issues/531#issuecomment-6464260358) records reasons and reopen conditions for endpoint-specific schemas, z.infer type replacement, Pydantic/Python generation and CI, reference engines, internal identity-token schemas, declaration-header activation and a sixth SDK package tarball.

## Repository-side reading (not in the shipped README, #1603)

- [ADR-0096](../../../docs/adr/0096-contract-schemas-zod-source-and-reference-implementations.md); server-side order in the [in-house rollout guide](../../../docs/integration/in-house-rollout.md); [first menu screen](../../../docs/guides/first-menu-screen.md).
- The bundle README (`pnpm sdk:schemas`) is generated from this package README: edit that, not `tooling/sdk/sdk-schemas.mjs`.
