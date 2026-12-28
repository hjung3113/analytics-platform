# Stage 5 — Declarations and skeleton (`## 5.`, IDs `D`, `- 결과:`)

Goal: the menu's package, endpoints, manifest and synthetic mock, written from stages 1–4. The person decides one thing, the mock's realism; the rest is commands and code you write from the spec. Each step you finish gets one `- 결과: <path or command>` line under `## 5.`.

## Registry row — propose, then confirm

Show one list built from the spec: group (new or existing, §0), menu id, ko/en labels, path, `pageType` (the stage 4 archetype). The person confirms or edits it once. The `gen:menu` command in the `- 결과:` line records the row; it needs no decision line.

## Generate

- **New group:** add its `GROUPS` row above `// </gen:menu-groups>` in `apps/platform-web/src/menus.ts` (the generator refuses a group not there; a new space also follows `apps/platform-web/AGENTS.md` «Adding a space», and a new permission is declared as [`menus/AGENTS.md`](../../../../menus/AGENTS.md) «New group package» says). Run `pnpm gen:menu <group> --menu <id> --label-ko <ko> --label-en <en> --page-type <archetype> --dry-run`, show the person the file list, then run it without `--dry-run` and `pnpm install`. It writes the package with its tests under `src/__tests__/`, the app wiring and the CODEOWNERS line, and keeps the spec's `docs/` folder.
- **Existing group:** add the manifest entry, endpoints and mock to that package by hand; no generator.

## Mock realism — the one decision (D)

Prefill from stage 1 data preparation (columns, ranges, distributions, cardinality per level) and stage 2 value states. Ask which population and outcomes the mock shows. Recommend: values seeded from Scope-master equipment IDs (`EQUIPMENT` in `@ap/mock-server`), so a narrowed target keeps each row's value; every value state from stage 2 present; `too_large` past `maxRows`; out-of-Scope targets refused. Record one `D` decision, as in [the sample spec](../../../../menus/mars/wafer-runs/docs/wafer-run-count.md) `## 5.`.

## Write from the spec

- `src/endpoints.ts`: one `defineEndpoint` per stage 2 endpoint (grain, `maxRows`, Data Trust kinds, required Context), replacing the generated sample.
- `src/mock/index.ts`: handlers that follow the mock decision.
- `src/index.ts`: `query`, `features`, `pageKeys` and `drill.levels` from stages 2–4. An Apply analysis menu without saved views declares `features: { ...NO_FEATURES, savedView: false }` (`docs/contract/kernel.md` «Analysis 기본값»).

## Hand steps the generator leaves

- `@ap/ui` in the package `dependencies` when a panel imports it, then `pnpm install`.
- `changes/<issue>.md` in the package (`menus/AGENTS.md`; a second PR of the same issue adds its own `changes/<issue>-<name>.md`, because two PRs that edit one file conflict).
- One sample in `ENDPOINT_PARAMS` (`apps/platform-web/src/__tests__/declarations/endpoint-samples.ts`) per endpoint with `paramKeys`, and a branch in its `sampleContext` function when the endpoint needs Context beyond `SAMPLE_CONTEXT`; conformance and the declaration checks read it.
- The new group in the group-order pin of `apps/platform-web/src/__tests__/assembly/workspace-assembly.test.tsx`.
- A menu the real server has no data for (a mock-only sample): its binding joins `MOCK_ONLY_GROUPS` in `apps/platform-web/src/menus.ts`.
- `pnpm --filter @ap/contract-schemas gen:endpoints`, which rewrites `packages/sdk/contract-schemas/endpoints.json`.

## Check

- `pnpm --filter @ap/menu-<folder>` with `typecheck`, `test` and `lint`; `pnpm --filter @ap/platform-web typecheck`; `pnpm --filter @ap/contract-schemas check:endpoints`.
- `pnpm -s menu:status <spec>` names stage 6 next.
