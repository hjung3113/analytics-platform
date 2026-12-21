# tooling/architecture/ — architecture gates

Repository-wide architecture checks. First piece: the server boundary and schema ownership checks (rules 12 and 13), moved from `ops/platform-api/scripts/` (#4464).

## Pieces

- `check-boundaries.mjs` checks `apps/platform-api` and the feature packages: import boundaries, approved cross-module surfaces (rule 12) and table ownership (rule 13).
- `check-schema-ownership.mjs` is its rule 13 helper (Drizzle declarations identify tables, views and writes).
- `baseline.mjs` holds the shrink-only baseline helpers and the merge-base growth gate.
- `check-boundaries.surfaces.json`, `check-boundaries.schema-owners.json`: the reviewed surface and owner lists.
- `check-boundaries.baseline.json`, `check-boundaries.schema-baseline.json`: shrink-only baselines.
- `check-boundaries.test.mjs`: fixture tests of every rule, run by CI on each non-docs-only PR.

## Running

- `pnpm --filter @ap/platform-api-ops check:boundaries` runs the checker (also run by that package's `lint`).
- `node tooling/architecture/check-boundaries.test.mjs` runs the fixtures; run it when you change a rule or a helper.
- Changing a rule: [docs](../../apps/platform-api/docs/02-domain-module-boundaries.md) describes how to add a surface entry and a fixture case.

## Invariants

- Baselines only shrink. A pair added since the merge-base fails unless a commit in the range carries `Boundary-Baseline-Growth: #<issue> <reason>`; the schema baseline never accepts the trailer.
- The growth check reads the merge-base's baseline at this folder and, for a base older than the move, at `ops/platform-api/scripts/`. Drop that fallback once no open branch predates the move.
- Conclude a baseline is absent at the merge-base only from a successful tree listing (`git ls-tree`); fail loudly with the ref and path on any lookup or read error so the fallback never masks an unreadable canonical blob.
- Paths of the checked code come from `ops/platform-api/paths.mjs`; this folder adds no second copy of the path map.
- Keep flags, defaults and exit codes of the checker unchanged; the feature gates call it by script name.
- Gate code stays out of the API image. Nothing here may be a build input of `apps/platform-api`.
