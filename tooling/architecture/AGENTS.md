# tooling/architecture/ — architecture gates

Repository-wide architecture checks. First piece: the server boundary and schema ownership checks (rules 12 and 13), moved from `ops/platform-api/scripts/` (#4464).

## Pieces

- `check-boundaries.mjs` checks `apps/platform-api` and the feature packages: import boundaries, approved cross-module surfaces (rule 12) and table ownership (rule 13).
- `check-schema-ownership.mjs` is its rule 13 helper (Drizzle declarations identify tables, views and writes).
- `baseline.mjs` holds the shrink-only baseline helpers and the merge-base growth gate.
- `check-boundaries.surfaces.json`, `check-boundaries.schema-owners.json`: the reviewed surface and owner lists.
- `check-boundaries.baseline.json`, `check-boundaries.schema-baseline.json`: shrink-only baselines.
- `check-boundaries.test.mjs`: fixture tests of every rule, run by CI on each non-docs-only PR.
- `snapshot.mjs`: strict NUL-delimited Git tree inventory, governed blob reader, duplicate-key-rejecting JSON parser, key-preserving trailer reader, strict `.nvmrc` parser, and verified-checkout guard.
- `owners.json`: reviewed owner-to-role map, allowed dependency/dev/peer roles, controlled manifest fields and export subpaths, supported non-package contexts, dev/mock roots, external alias allowlist, and server module roles.
- `owners.mjs`: pure owner/role evaluator and offline `pnpm -r list` collector (Node builtins only, no exception ledger).
- `owners.test.mjs`: live-repo check, reconciliation and manifest-role faults, positive controls, and `check-gate.mjs` integration fixtures (registered in `ci.yml`).
- `policy-approval.mjs`: canonical JSON decoders (null-prototype reason maps; omission-only defaults) and `Architecture-Policy-Growth` v2 approval bound to `eventBase` and `mergeBase`, governing rule 12, rule 13, and `owners.json`.
- `check-gate.mjs`: single Node-builtin CLI invoked by `Platform static` on every non-docs-only PR (verified detached event-head checkout) and push/dispatch (checked-out SHA). Verifies provenance, checks policy approval and owner/manifest reconciliation, runs `check-gate.test.mjs`, and returns `0` pass / `1` policy or fixture failure / `2` invalid evidence.
- `check-gate.test.mjs`: end-to-end fixtures for provenance, approval, trailer cardinality, post-provenance failure scheduling, and the extracted `ci.yml` step on bash 3.2.

## Running

- `pnpm --filter @ap/platform-api-ops check:boundaries` runs the checker (also run by that package's `lint`).
- `node tooling/architecture/check-boundaries.test.mjs` runs the fixtures; run it when you change a rule or a helper.
- `node tooling/architecture/check-gate.mjs --event pull_request --base <sha> --head <sha> --print-digest` computes the v2 approval digest for a PR.
- `node --test tooling/architecture/check-gate.test.mjs` runs the verified-head and approval fixtures (in CI, `check-gate.mjs` always runs them on every non-docs-only run).
- Changing a rule: [docs](../../apps/platform-api/docs/02-domain-module-boundaries.md) describes how to add a surface entry and a fixture case.

## Invariants

- Baselines only shrink. A pair added since the merge-base fails unless a commit in the range carries `Boundary-Baseline-Growth: #<issue> <reason>`; the schema baseline never accepts the trailer.
- `check-gate.mjs` runs the full check and fixtures on every non-docs-only PR, push, and dispatch in one Node process; no route selector, allowlist, or `GITHUB_OUTPUT` protocol mediates execution. `--local` is refused whenever `CI` is set in the environment (any value, including empty). `--root` binds to the running CLI checkout outside the test harness.
- Provenance failures (HEAD mismatch, dirty tracked tree, shallow history, ambiguous merge-base, symlinked pin/script/fixture, `.nvmrc` mismatch against merge checkout or runtime) fail closed with exit `2` before running fixtures. Base tree acquisition (`git ls-tree` on the merge-base) runs inside the policy phase so a base read failure still runs verified-head fixtures once and exits with the highest severity (`2 > 1 > 0`). Fixture children do not inherit `NODE_TEST_CONTEXT` or `GITHUB_STEP_SUMMARY`.
- Substantive changes to the governed rule-12/rule-13 policy files, `owners.json`, or rule-12 baseline growth require exactly one Git-parsed `Architecture-Policy-Growth: #<issue> v2 <64-hex-digest> <reason>` trailer bound to `eventBase`, `mergeBase`, canonical policy hashes, and positive delta. Empty or malformed keyed trailers count for cardinality and fail validation; formatting and pure shrink stay free; rule-13 schema baseline remains strictly shrink-only.
- Policy JSON intake preserves BOMs (`ignoreBOM: true`), rejects duplicate raw keys (including escaped spellings) on both base and head, stores reason maps in null-prototype objects to preserve own keys, and defaults `writeExceptions` only when omitted (explicit `null` fails exit `2`).
- Both the growth check and `policy-approval.mjs` read the merge-base's governed files at this folder and, only on proven absence from a successful `ls-tree`, fall back to `ops/platform-api/scripts/`. A read or decode failure of a present canonical file stays terminal. Drop that fallback once no open branch predates the move.
- Conclude a baseline is absent at the merge-base only from a successful tree listing (`git ls-tree`); fail loudly with the ref and path on any lookup or read error so the fallback never masks an unreadable canonical blob.
- Paths of the checked code come from `ops/platform-api/paths.mjs`; this folder adds no second copy of the path map.
- Keep flags, defaults and exit codes of the checker unchanged; the feature gates call it by script name.
- Gate code stays out of the API image. Nothing here may be a build input of `apps/platform-api`.
