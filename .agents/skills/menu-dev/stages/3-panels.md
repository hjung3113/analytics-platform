# Stage 3 — Panel definition (`## 3.`, IDs `P`)

Goal: each question becomes a panel built from SDK pieces, and the drill hierarchy is declared. The menu declares; the SDK acts (ADR-0063). Keep the three `###` layer headings; group panels per depth with `####` under `### 메뉴 고유`.

## Prefill

- Look up SDK pieces with the [`ap-sdk-consumer`](../../ap-sdk-consumer/SKILL.md) skill (`intents.md`) and the public API files (`tooling/sdk/api/*.root.api.txt`). Show what already exists for each Q.

## Contract-fixed — write, do not ask

Under `### 계약 고정`: display inputs never refetch; Drawer vs Modal (`docs/contract/components.md` §20); a malformed page key is rejected, not repaired.

## Defaults — one list

Under `### 기본값`: chart Top N and «기타» (chart §16), export bundle (table, CSV, Workbook; components §15), per chart type default interactions (chart §16).

## Menu-specific — ask one at a time

1. **Question → panel** (P per panel): for each Q, 2–3 candidate pieces (KPI, table, bar, heatmap, timeline, Drawer…) with the recommendation first. Show candidates as one `panels` page when there are more than two. Mark each as: existing piece / option on a piece / new piece (shortage named at prop level — this goes to stage P).
2. **Drill hierarchy** (P): levels in order (e.g. equipment → module; N depths need N−1 drill keys, one per step below the top), the key passed down, the Context each level receives, the gesture (click, double-click, button — menu's choice). Then which Q each depth answers.
3. **Panel declaration** (P per panel, prefilled from 1–2): `queryInputs` vs `displayInputs`, `availability` + `disabledReason`, `grain`, outputs and the selection (dimension and shape) the next panel or depth reads. Selection feeding the next analysis is the point of the screen; name it for every panel that has one.
4. **Lending and chartFields** (P): can other menus borrow this panel, can users build their own chart from its fields — usually «해당 없음» for a first menu.

## Check

- Every Q is answered by a panel, or the spec says why not.
- Panels reading the same endpoint with the same grain share `queryInputs` (same-population rule, design doc §5).
- Close `## P.` before stage 4. When existing SDK pieces cover every panel, write `해당 없음: <reason>` under it. For each «새 부품» shortage, run [`menu-panel`](../../menu-panel/SKILL.md); it records the result as a `P` decision, or `- 열린 결정: <question and decision owner> · 복귀 단계 3` while an owner gate is open (an open decision keeps the menu at P).
- `pnpm -s menu:status <spec>`: go on to stage 4 only when it names stage 4 as next.
