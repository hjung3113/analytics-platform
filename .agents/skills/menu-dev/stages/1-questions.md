# Stage 1 — Questions and data meaning (`## 1.`, IDs `Q`)

Goal: who uses the menu, what they decide with it, which 3–7 questions the screen answers, and what data answers each. Everything later (contract, panels, layout) follows from these questions.

## First, once

- `시각 출력:` — «선택지 화면을 Artifact 링크로 볼까요, 이 컴퓨터에서 HTML 파일로 열까요?» Default `artifact` when this session has the Artifact tool, else `file`. Write the header line.

## Prefill

- If the menu replaces or mirrors an existing system screen, read what the repo already records about it (`docs/product/existing-systems.md`, the system's menus under `menus/<system>/`) and show the person what it shows today.
- GLOSSARY entries for the nouns the person used.

## Decisions, in this order

1. **User and decision** (Q1): role, the decision they make with this menu, how often (per shift, daily, weekly), the tool they use today. One decision line.
2. **Questions** (Q2…): 3–7 questions the screen answers, each one line, in the order the user asks them. Propose them from the person's story; let them edit, merge, drop. More than 7 → ask which belong to another menu.
3. **Fields per question**: for each Q, the fields and metrics needed (name, unit, how computed). Show as a table under the Q; a metric whose formula is unclear stays open here, not later.
4. **Data preparation** (one Q): ask exactly this: «이 데이터는 기존 시스템에 이미 있나요(어느 시스템, 어떤 표·API), 아니면 새로 만들어야 하나요?» Options: existing system data (record source system, table/API name, in-house owner — recorded only) / new data (record who will produce it) / mixed (per field). Then, for the mock: columns, calculation rules, value ranges and distributions (e.g. «가동률 0–100%, 대부분 70–95%, 5%는 결측»), cardinality of each level (e.g. «설비 20–40대, 설비당 모듈 4–12개»). Structure only: no real IDs or values.

## Check

- Every Q has a fields table; every field has a unit or «단위 없음».
- Every noun in the questions is a GLOSSARY term or marked new.
- `pnpm -s menu:status <spec>` names stage 2 next.

## Effect on later stages (tell the person when asked)

- Q fields become stage 2's grain and value states; Q order becomes stage 3's panel order and drill depth; data preparation decides stage 5's mock (synthetic from the ranges you recorded).
