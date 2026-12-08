# Stage 2 — Data contract (`## 2.`, IDs `D`)

Goal: the server-boundary decisions that fix endpoint shapes. Three layers (design doc §3): contract-fixed (cite, never ask), defaults (one list), menu-specific (3–4 questions). The spec section keeps all three `###` headings; a layer with nothing holds `해당 없음: <reason>`.

## Contract-fixed — write, do not ask

Under `### 계약 고정`, one decision each with `계약:` only:
- Times are wall-clock, day ranges half-open (`docs/contract/kernel.md` §6.3).
- URL length cap and deep-link keys (`docs/contract/kernel.md` §6).
Add any other contract line a Q field touches (e.g. Scope keys when the menu filters by equipment).

## Defaults — one list, one answer

Show together and record under `### 기본값` with one `확인:` line:
- `maxRows` per endpoint and the `too_large` notice past it.
- Apply mode (query on «조회», not on every change).
- Data Trust kind per endpoint (`docs/contract/components.md`, DataTrustIndicator).
- Saved views: off for a first menu (`features: { ...NO_FEATURES, savedView: false }`); an analysis Apply menu gets them by default and must then declare support (`docs/contract/kernel.md` «Analysis 기본값»).
- ID grammar, legacy entry, permission split: «해당 없음» unless the menu needs them.

## Menu-specific — ask one at a time

1. **Grain** (D): the row unit of each endpoint (e.g. per equipment per day). Recommend the coarsest grain that answers every Q at depth 1; finer grains belong to deeper drill levels.
2. **Who computes** (D): server judgement (the server returns the verdict) vs client reaggregation (none / allowed); full population vs sample (then the response carries shown/total). Recommend server-side judgement: two screens must not compute the same number differently.
3. **Value states** (D): which of n/a, unmeasured, null, unjudgeable (+ reason) each metric can take, and how each is shown. Recommend distinct states; never fold missing into zero.
4. **Hierarchy source** (D): drill levels come from the queried population (the response) or a fixed list. Recommend the queried population: a fixed list shows empty branches and drifts from the data.

## Check

- Every Q field from stage 1 appears with a grain, a state set and a limit (by eye: the contract-table lint is not built, design doc §7).
- Every Context key the menu reads is an axis the target picker edits (`docs/contract/kernel.md` §6, «대상 편집»: 공정·Line·PRC 그룹·Condition·Selection) or the period.
- `pnpm -s menu:status <spec>`.
