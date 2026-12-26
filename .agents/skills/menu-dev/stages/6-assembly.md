# Stage 6 — Assembly (`## 6.`, IDs `S`, `- 결과:`)

Goal: the screen built from the spec's panels (`## 3.`) and layout (`## 4.`), with every generated check green for this menu. The person decides almost nothing here; a missing piece goes to stage P.

## Resume

Returning from P or in a new session: read the `## 6.` `- 결과:` lines, continue from the first panel or check not recorded there, and run `pnpm -s menu:status <spec>`.

## Build, panel by panel

1. Build each panel from its `## 3.` declaration with the [`ap-sdk-consumer`](../../ap-sdk-consumer/SKILL.md) skill, in the place `## 4.` gives it at each depth. Copy goes in `src/messages.ts`, ko and en for every phrase.
2. A need no SDK piece meets: write `- 열린 결정: <shortage at prop level> — <decision owner> · 복귀 단계 6` under `## P.` first, then run [`menu-panel`](../../menu-panel/SKILL.md); it hands back here.
3. One `- 결과: <path>` line per panel built.

## Generated checks — all exit 0

The declaration and outcome checks iterate every registered menu and the depth check every menu with drill levels, so the new menu joins without a line of its own. When one fails, fix the menu; the lists inside a check are for reasons, not for silencing it.

- **Declarations** (ko/en pairs, mock IDs ⊆ Scope master, panel query keys, required Context): `pnpm --filter @ap/platform-web exec vitest run src/__tests__/declarations`. The failure names the menu and endpoint. Equipment IDs under a field other than `equipmentId`/`equipmentIds`/`equipment` go in `RESPONSE_FIELDS`, an aggregate-only response in `NO_EQUIPMENT_IDS` (`mock-scope.test.ts`); a deliberate query-key difference goes in `expectedDifferences` with its reason (`panel-query-keys.test.ts`). An endpoint the screen reads only after a drill or gesture goes in `HOOK_ONLY` (`required-context.test.tsx`); a Context sample beyond `SAMPLE_CONTEXT` goes in `sampleContext` (`endpoint-samples.ts`).
- **Endpoint outcomes** (each endpoint's `empty`, `too_large`, `forbidden` shows its own notice): `pnpm --filter @ap/platform-web exec vitest run src/__tests__/query/endpoint-outcomes -t '<menu-id> makes outcomes'`, then once without `-t`, which fails while a registered endpoint is neither reached nor listed with a reason in `endpoint-outcomes.unreachable.ts`. A new route param or drill key needs a seed in `routeSamples` or `drillSamples` (`src/__tests__/query/test-support.tsx`). A new menu adds no line to `endpoint-outcomes.known-failures.ts`: CI refuses an added line (`.github/scripts/check-endpoint-outcome-failures.mjs`), so fix the screen.
- **Depths** (URL entry, reload, capture and accessible names at each declared drill depth): `cd apps/platform-e2e && pnpm exec playwright test -g "menu depths"`. Captures land in `.review/menu-depths-shots/<menu-id>-depth-<n>.png`; stage 7 reads them.
- **Lazy chunks**: `pnpm --filter @ap/platform-web build`, then `pnpm check:lazy-chunks`.
- One `- 결과: <check file or command>` line per check that passed.

## Check

- `pnpm -s menu:status <spec>` names stage 7 next (or P while a shortage is open).
- Tell the person: a sample menu ends at stage 7 with one line; a product menu picks its remaining look there.
