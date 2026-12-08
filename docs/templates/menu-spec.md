# <메뉴 이름> 메뉴 명세

<!-- Copy to menus/<system>/<group>/docs/<menu>.md. Rules: docs/design/menu-dev-flow.md §4. Check: pnpm menu:status <path>.
Decision lines read:
- **Q1** <decision>
  - 이유: <why>
  - 소유자: «<owner's words>» (YYYY-MM-DD, #issue)   or   - 제안: <who, where>   or   - 계약: <contract doc link or §>
  - superseded by Q2 — <why>   (only when a later decision replaced it; keep the old one)
A section or ### list with nothing to decide holds one line: 해당 없음: <reason>. Sections 2 and 3 keep all three ### layers; an empty layer keeps the section open. Structure only: no real equipment IDs or values. -->

메뉴: `<menu-id>`
시각 출력: <artifact | file>

## 1. 질문과 데이터 의미

<!-- Q: user role, the decision they make, 3–7 questions, frequency, current tool; per question the fields and metrics;
data preparation (existing system data or new, columns, calculation rules, value ranges and distributions), existing API/table and in-house owner. -->

## 2. 데이터 계약

### 계약 고정

<!-- D, source 계약: only. Wall-clock time and half-open day range (Kernel §6.3), URL length cap. -->

### 기본값

<!-- D, confirmed as one list: 확인: 소유자: «…» (YYYY-MM-DD). maxRows, too_large, apply mode, Data Trust kinds per endpoint.
ID grammar, legacy entry and the permission split start as «해당 없음» unless the menu needs them. -->

### 메뉴 고유

<!-- D, the person answers 3–4: grain, who computes (server judgement, reaggregation, full population vs sample with shown/total),
value-state set (n/a, unmeasured, null, unjudgeable + reason), hierarchy source (queried population or fixed list). -->

## 3. 패널 정의

### 계약 고정

<!-- P, source 계약: only (Decided contract sections). Drawer vs Modal (components §20); malformed page keys are rejected, not repaired. -->

### 기본값

<!-- P: display inputs never refetch (Kernel §5 panel declaration, Candidate #2433), chart Top N and «기타», export bundle (table/CSV/Workbook, §15),
per-type default interactions (chart §16). -->

### 메뉴 고유

<!-- P: question → panel; SDK piece, option on a piece, or new piece (shortage at prop granularity); PanelDeclaration
(queryInputs vs displayInputs, availability + disabledReason, grain, outputs and selection dimension/shape); drill levels (key passed down,
context received, gesture) and questions per depth; chart type; lending (accepts, receiver binding) and chartFields — or 해당 없음. -->

## P. 패널 만들기

<!-- P: build each shortage with the menu-panel skill (.agents/skills/menu-panel/); a shortage found at stage 4–7 lands here too.
Per shortage from §3: SDK (no domain knowledge) or menu-local; new piece or an option on an existing one; declaration API;
owner gates (root AGENTS.md §UI tests A and B for the piece; the menu look gate in PROFILE.md §Owner gates when adopting it changes how
the menu presents its information); how to revert. Record each approved workaround as a P decision.
Use «- 열린 결정: <question and decision owner> · 복귀 단계 <n>» for each unresolved shortage, or «해당 없음: <reason>» when existing SDK pieces suffice. -->

## 4. 화면 구조

<!-- S: start from «one screen, linked panels»; archetype; one layout across drill depth or per depth (decide first, state the remount cost);
then one ### per depth: panels and placement, what persists vs changes; overlay ownership (drawer, settings, Inspector vs URL keys);
way back; titles follow the shown result; cross-menu links. -->

## 5. 선언과 뼈대

<!-- D: mock realism only. Machine output is shown with «- 결과: <path or PR>». -->

## 6. 조립

<!-- S, or «- 결과: <path or PR>» for the generated checks. -->

## 7. 모양 마무리

<!-- S: remaining look picked via ?variant= after assembly; fix list. Sample (non-product) menus: «해당 없음: 견본 메뉴». -->

## 부록. 게시 후 URL 항목

해당 없음: 아직 게시 전이라 옛 주소·저장 키 버전·은퇴한 id가 없다.
