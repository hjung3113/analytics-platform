# #3448 equipment-ID fixture swap

Commit 1 of #3448 made the platform equipment ID rule `^[A-Za-z0-9]{1,10}$` (`packages/sdk/contracts/src/values/equipment-id.ts`).
Commit 2 replaced the fixed IDs that rule refuses, mechanically from `map.tsv`, so a review reads the table instead of the diff.

## Files

- `map.tsv` — `old`, `new`, `class`, `files` (one row per old ID; built from the tree before the swap).
- `build-map.py <checkout>` — regenerates the table from a checkout's tracked files.
- `apply.py <checkout> map.tsv [--dry-run] [--keep FILE ...]` — whole-token replacement of every row that is not `skip`.

Both scripts run with `python3 -I`. They skip history: `CHANGELOG.md`, `.planning/releases/`, `docs/design/history/`, `docs/reviews/`, `changes/*.md`.

## Mapping rule (lead decision)

| Class | Old | New |
| --- | --- | --- |
| `mem` | `MEM-<proc>-<n>` (`MEM-PHOTO-0103`) | `<proc><n>` (`PHOTO0103`) |
| `site` | `FDRY-*`, `XIA-*` (`FDRY-ETCH-0227`) | `<proc><n>` (`ETCH0227`); hyphen-only removal would give 12 characters |
| `eq` | any other equipment ID (`EQ-1`, `EQ-SYNTH-01`) | hyphens removed (`EQ1`, `EQSYNTH01`) |
| `eqv` | lower-case eqv seeds (`eq-synth-01`, `eq-new-01`, `eq-demo-01`, `eq-unknown`) | hyphens removed (`eqsynth01`, `eqnew01`, `eqdemo01`, `equnknown`); `EQ-SYNTH-01` stays the upper-case twin of `eqsynth01` |
| `eq-lane` | `EQ-0207-0` (equipment + lane index, a segment ID, not an equipment ID) | `EQ0207-0` |
| `skip` | `ETCH-300`, `CMP-120` (log-dev model codes), `IMP-02` (a finding ID) | unchanged |

`build-map.py` flags a new ID over 10 characters (`TOO_LONG`) and two old IDs with one new ID (`COLLIDES`). The only collision is
`MEM-PHOTO-0103` and the bare `PHOTO-0103`, which are the same equipment (`PHOTO-0103` was a search substring and a path-decoding sample).

## Not covered by the table

- Template literals and generators (edited by hand): `MEM-PHOTO-${…}`, `MEM-TEST-${…}`, `MEM-FIXTURE-${…}`, `EQ-${…}`, `eq-${…}`,
  the mock world (`packages/host/mock-server/src/world.ts`: `${room}${number}`), the eqv integration tests (`eq` + a 4-hex run tag).
- Fixture file and folder names that embed `eq-synth-0N` or `eq-demo-0N` were renamed to the new ID, because the code reads those paths.
- Content-hash file names (`.batch.json`, `.mapping.json`, `.inventory.json`, `.layout.json`) and the hashes that name them were recomputed
  with `@eqv/core` (`observationHash`, the Mapping Version hash) and, for `eqdemo01`, with `pnpm --filter @eqv/editor demo:generate`.
