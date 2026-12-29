# tooling/architecture/ — architecture gates

Repository-wide architecture checks. First piece: the server boundary and schema ownership checks (rules 12 and 13), moved from `ops/platform-api/scripts/` (#4464).

## Pieces

- `check-boundaries.mjs` checks `apps/platform-api` and the feature packages: import boundaries, approved cross-module surfaces (rule 12), table ownership (rule 13), module direction, including the feature shared package's entries (rule 14), new source import cycles (rule 15), package ownership (rule 16) and the direction of the shared package's `src/core/` (rule 17).
- `check-schema-ownership.mjs` is its rule 13 helper (Drizzle declarations identify tables, views and writes).
- `baseline.mjs` holds the shrink-only baseline helpers and the merge-base growth gate.
- `check-boundaries.surfaces.json`, `check-boundaries.schema-owners.json`: the reviewed surface and owner lists.
- `check-boundaries.baseline.json`, `check-boundaries.schema-baseline.json`, `check-boundaries.graph-baseline.json` (rules 14 and 15): shrink-only baselines.
- `owners.json`: reviewed owner-to-role map, allowed dependency/dev/peer roles, controlled manifest fields and export subpaths, supported non-package contexts, external alias allowlist, and server module roles.
- `owners.mjs`: rule 16, the manifests, workspace members and tracked paths of the checkout against `owners.json` (no exception ledger).
- `check-gate.mjs`: run by `Platform static` on every non-docs-only run. Proves the checkout is the verified head (`snapshot.mjs`), prints what the policy files newly allow since the merge-base, and runs `--fixtures <file>` when given. Exit `0` pass, `1` fixture failure, `2` invalid provenance.
- Self-tests: `check-boundaries.test.mjs` (every rule), `owners.test.mjs` (rule 16 and the live tree), `check-gate.test.mjs` (provenance, growth summary, the `ci.yml` step) and `gen-menu.test.mjs` (`gen:menu` output passes the live checks). CI runs them on a push or dispatch, and on a PR only when the `arch` output of `.github/scripts/classify-changes.mjs` says these checks may be affected.

## Running

- `pnpm --filter @ap/platform-api-ops check:boundaries` runs rules 1–17 (also run by that package's `lint`).
- `node tooling/architecture/check-boundaries.test.mjs` runs the rule fixtures; run it when you change a rule or a helper.
- `node --test tooling/architecture/owners.test.mjs tooling/architecture/check-gate.test.mjs tooling/architecture/gen-menu.test.mjs` runs the other self-tests.
- When a rule starts charging writes through helper calls, add both an accepted shared-read fixture and a refused off-owner-write fixture. The refused fixtures cover each expression form whose attribution the rule changes.
- Changing a rule: [docs](../../apps/platform-api/docs/02-domain-module-boundaries.md) describes how to add a surface entry and a fixture case.

## Invariants

- Baselines only shrink. A pair added since the merge-base fails unless a commit in the range carries `Boundary-Baseline-Growth: #<issue> <reason>`; the schema baseline never accepts the trailer.
- A module import follows the `serverModules` roles in `owners.json`; a surface entry does not excuse it. A role's `allow` also names the `@ap/feature-shared` entries it may import; `apps/platform-api/src/lib/` and a schema file with a table of a server-platform module follow `server-platform`. A recorded cycle also covers a smaller one inside it, so breaking a cycle is shrink, not growth.
- The policy files are reviewed as JSON diffs. The gate's growth summary (a new role, a wider `allow`, a new surface entry or baseline row, an owner added or changed) is for the reviewer and never fails the job.
- Provenance failures (HEAD mismatch, dirty tracked tree, shallow history, ambiguous merge-base, symlinked pin/script/policy/fixture, `.nvmrc` mismatch against merge checkout or runtime) fail closed with exit `2` before running fixtures. Fixture children do not inherit `NODE_TEST_CONTEXT` or `GITHUB_STEP_SUMMARY`. `--root` must be the running CLI's checkout.
- The baseline growth check reads the merge-base's baseline at this folder and, only on proven absence from a successful `ls-tree`, at `ops/platform-api/scripts/`. A read or decode failure of a present file stays terminal. Drop that fallback once no open branch predates the move.
- Conclude a baseline is absent at the merge-base only from a successful tree listing (`git ls-tree`); fail loudly with the ref and path on any lookup or read error so the fallback never masks an unreadable canonical blob.
- Paths of the checked code come from `ops/platform-api/paths.mjs`; this folder adds no second copy of the path map.
- Keep flags, defaults and exit codes of the checker unchanged; the feature gates call it by script name.
- Gate code stays out of the API image. Nothing here may be a build input of `apps/platform-api`.
