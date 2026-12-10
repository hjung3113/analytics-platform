# Wafer 실행 건수 메뉴 명세

<!-- Copy to menus/<system>/<group>/docs/<menu>.md. Rules: docs/design/menu-dev-flow.md §4. Check: pnpm menu:status <path>.
Decision lines read:
- **Q1** <decision>
  - 이유: <why>
  - 소유자: «<owner's words>» (YYYY-MM-DD, #issue)   or   - 제안: <who, where>   or   - 계약: <contract doc link or §>
  - superseded by Q2 — <why>   (only when a later decision replaced it; keep the old one)
A section or ### list with nothing to decide holds one line: 해당 없음: <reason>. Structure only: no real equipment IDs or values. -->

상태: 견본 메뉴 — `menu-dev` 스킬 완주(#3770). 사람 역할은 에이전트가 맡았고 모든 결정은 `제안:`이다. 값과 ID는 모두 합성이다.

메뉴: `wafer-run-count`
시각 출력: file

## 1. 질문과 데이터 의미

- **Q1** 사용자는 공정 엔지니어이고, 기간 동안 Wafer 실행이 가장 많았던 설비와 그 설비의 Module을 찾아 정비를 어디부터 볼지 정한다. 주 1회 본다. 지금은 기존 시스템의 집계 화면과 내려받은 표를 쓴다.
  - 이유: 쓰임이 많은 Module이 먼저 닳으므로 실행 건수가 정비 순서의 첫 근거다.
  - 제안: menu-dev walk (agent as developer)
- **Q2** 기간 동안 어느 설비가 Wafer 실행을 가장 많이 했는가.
  - 이유: 넓게 보고 들어갈 설비를 고르는 첫 질문이다.
  - 제안: menu-dev walk (agent as developer)
- **Q3** 고른 설비 안에서 어느 Module이 가장 많이 했고, 설비 전체의 몇 %인가.
  - 이유: 정비는 Module 단위로 하므로 설비 다음에 Module로 좁힌다.
  - 제안: menu-dev walk (agent as developer)
- **Q4** 이 건수는 언제까지의 데이터이고, 수집이 빠진 설비가 있는가.
  - 이유: 수집이 빠진 설비를 «건수 적음»으로 읽으면 정비 순서가 틀린다.
  - 제안: menu-dev walk (agent as developer)
- **Q5** 데이터는 기존 시스템 데이터다: 기존 시스템의 Wafer 실행 이력 표(표 이름·API·사내 담당은 사내 기록에만 둔다). 이 저장소는 같은 구조의 결정적 합성 데이터를 쓴다.
  - 이유: 새 데이터를 만드는 메뉴가 아니라 기존 실행 이력을 세어 보이는 메뉴다.
  - 제안: menu-dev walk (agent as developer)
  - 열: 설비 ID(EquipmentID), Module ID, Wafer 실행 시작 시각(벽시계), 실행 완료 여부.
  - 계산 규칙: 시작 시각이 `[from, to)` 안이고 완료된 Wafer 실행 한 건을 1로 센다. 설비 건수 = 그 설비 Module 건수의 합. Module 비율 = Module 건수 ÷ 설비 건수 × 100.
  - 값 범위와 분포(합성): 설비당 하루 200–1,500건, 대부분 600–1,000건. 설비당 Module 3–6개이고 가장 많은 Module이 설비 건수의 25–40%를 차지한다. 설비 중 약 5%는 기간 안에 수집이 없다(미측정).
  - 카디널리티: Scope당 설비는 mock 마스터의 설비 수(응답당 최대 24대), 설비당 Module 3–6개.
  - GLOSSARY: 설비 = EquipmentID, Module = Module / Slot, Wafer 실행 = Wafer(«Wafer 실행 한 건»). 새 용어 없음. «알람»은 GLOSSARY에 없어 지표로 쓰지 않았다.

| 질문 | 필드·지표 | 단위 | 계산 |
| --- | --- | --- | --- |
| Q2 | 설비 ID | 단위 없음 | 원본 열 |
| Q2 | 설비 실행 건수 | 건 | Module 건수의 합 |
| Q3 | Module ID | 단위 없음 | 원본 열 |
| Q3 | Module 실행 건수 | 건 | 완료 Wafer 실행 수 |
| Q3 | Module 비율 | % | Module 건수 ÷ 설비 건수 × 100 |
| Q4 | 데이터 기준 시각, 수집 범위 | 시각, 단위 없음 | 응답 `trust` |

## 2. 데이터 계약

### 계약 고정

- **D1** 기간은 벽시계 시각의 반열린 구간 `[from, to)`이고 지역 시간대로 바꾸지 않는다. 실행은 시작 시각이 구간 안일 때 센다.
  - 계약: [Kernel §6.3](../../../../docs/contract/kernel/06-03-scope-and-permission.md#ctx-time)
- **D2** 드릴 단계 값은 메뉴의 page 키이고 URL이 소유한다. 공유 링크는 4,000자를 넘으면 공유 스냅샷으로 바뀐다.
  - 계약: [Kernel §6.4](../../../../docs/contract/kernel.md), [ADR-0179](../../../../docs/adr/0179-share-snapshot-port.md)
- **D3** 설비를 좁히는 Context는 Scope 안의 공정(`roomNames`)·Line·PRC 그룹·Condition·Selection이다. Scope는 권한을 증명하지 않고 서버가 매번 다시 확인한다.
  - 계약: [Kernel §6.1–6.2](../../../../docs/contract/kernel.md)

### 기본값

확인: 제안: menu-dev walk (agent as developer)

- **D4** 행 상한: 설비 엔드포인트 64행(넘으면 `too_large`), Module 엔드포인트 12행.
  - 이유: 64는 합성 Site 가장 큰 곳의 설비 수이고, 설비당 Module은 6개를 넘지 않는다.
- **D5** 조회는 적용 방식이다(«적용»을 눌러야 조회). 기간과 Scope가 있어야 첫 조회를 한다.
  - 이유: 대상 없이 전체 설비를 읽지 않는다.
- **D6** 두 엔드포인트의 Data Trust 종류는 수집·범위(`collection`, `coverage`)다.
  - 이유: 실행 이력은 수집을 거치고, 수집이 빠진 설비가 Q4의 답이다.
- **D7** ID 문법·옛 진입·권한 분리는 해당 없음이다. 권한은 메뉴 권한 하나와 Scope 필요다.
  - 이유: 처음 만드는 읽기 메뉴이고 같은 Scope의 실행 건수는 같은 사용자에게 모두 보인다.

### 메뉴 고유

- **D8** 집계 단위: 깊이 1은 설비 한 대 한 행(`equipment`), 깊이 2는 고른 설비의 Module 한 개 한 행(`module`).
  - 이유: 깊이 1은 가장 굵은 단위로 Q2에 답하고, Module은 깊이 2에서만 필요하다.
  - 제안: menu-dev walk (agent as developer)
- **D9** 건수와 비율은 서버가 계산한다. 화면은 다시 합치거나 나누지 않는다(재집계 없음). 표본이 아니라 전체 모집단이다.
  - 이유: 두 화면이 같은 숫자를 다르게 세지 않게 한다.
  - 제안: menu-dev walk (agent as developer)
- **D10** 건수는 0 이상의 정수다. 수집이 없으면 미측정(값 `null`, 상태 `unmeasured`)으로 표시한다. 측정된 설비의 전체 건수가 0이면 Module 건수는 0, 비율은 `null`로 보내고 「전체 0건」으로 표시한다.
  - 이유: 0건과 수집 없음을 섞으면 수집이 빠진 설비가 «정비 뒤로»로 읽힌다(Q4).
  - 제안: menu-dev walk (agent as developer)
- **D11** 설비와 Module 목록은 적용된 Scope·Context 모집단의 응답에서 온다. 고정 목록이 아니다.
  - 이유: 고정 목록은 빈 가지를 보이고 데이터와 어긋난다.
  - 제안: menu-dev walk (agent as developer)

## 3. 패널 정의

### 계약 고정

- **P1** 화면 안 강조·정렬은 표시 입력이라 다시 조회하지 않는다. 조회는 적용된 Context와 드릴 단계 값만 입력으로 받는다.
  - 계약: [Kernel §5 패널 선언](../../../../docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract)
- **P2** 형식이 틀린 page 키(드릴 단계 값)는 고치지 않고 거절해 알린다. 모집단에 없는 설비 값은 «찾지 못함»으로 알린다.
  - 계약: [Kernel §6.4](../../../../docs/contract/kernel.md), [Layout §12.7](../../../../docs/contract/layout.md)
- **P3** 상세 화면은 서랍이다(이 메뉴는 상세를 열지 않는다).
  - 계약: [Components §20](../../../../docs/contract/components/20-detail-surface.md#20-detail-surface-contract)

### 기본값

확인: 제안: menu-dev walk (agent as developer)

- **P4** 막대는 Top N 없이 모든 행을 많은 순으로 보이고 «기타»로 묶지 않는다. 차트 내보내기는 SDK 기본(이미지·접근 가능한 표·CSV)이다. 상호작용은 가로 범주 막대의 기본(클릭 = 선택)에 드릴 실행만 더한다.
  - 이유: 응답이 설비 24대·Module 6개 이하라 다 보인다. 행 표·Workbook 내보내기는 Q에 없다.

### 메뉴 고유

- **P5** Q2와 Q3은 가로 막대 하나(`AnalysisChartFrame`, `orientation: 'horizontal'`)가 깊이마다 답한다. 기존 부품이다. 목록 표와 합계 카드는 고르지 않았다.
  - 이유: «어디가 가장 많나»는 길이 비교가 가장 빨리 읽히고, 표는 같은 답을 늦게 준다. 후보 화면: `03-panels.html`(선택 `bar`).
  - 제안: menu-dev walk (agent as developer)
- **P6** Q4는 `DataTrustIndicator`(응답의 `trust`)가 답한다. 미측정 설비와 Module의 값은 `null`로 유지하고 가로 막대의 `emptyCategoryLabel`로 「미측정」을 표시한다.
  - 이유: 데이터 기준 시각과 수집 빠짐은 플랫폼 어휘로 보인다.
  - 제안: menu-dev walk (agent as developer)
- **P7** Q3의 Module 비율은 깊이 2에서 막대 아래 작은 읽기 전용 표(`@ap/ui` `Table`: Module, 건수, 비율)로 보인다. 막대 값 라벨에 두 번째 값을 싣는 부품이 없어 우회한 것이다(§P).
  - 이유: 비율은 행 6개 이하의 완전 제공 값이라 Static Table 범위다.
  - 제안: menu-dev walk (agent as developer)
  - superseded by P13 — 막대 끝에 건수와 비율을 함께 표시할 수 있다.
- **P8** 드릴 계층은 두 깊이다: 깊이 1은 설비 목록, 깊이 2는 고른 설비의 Module 목록이다. 아래로 넘기는 키는 설비 하나(page 키 `drillEquipment`, 드릴 단계 하나)이고 깊이 2 조회의 입력이다. 두 깊이는 같은 적용 Context를 받는다. 올라가면 `drillEquipment`를 지우고, 전역 Context를 바꾸면 그 키를 지운다(`contextResetKeys`).
  - 이유: 정비는 설비 → Module 순으로 좁힌다(Q2 → Q3).
  - 제안: menu-dev walk (agent as developer)
- **P9** 드릴 제스처는 막대 더블클릭(키보드 Enter)이고 클릭은 선택만 한다. 깊이 2의 Module 막대는 드릴하지 않는다(가장 아래 단계).
  - 이유: 차트 계약의 드릴 안내와 HW Time과 같은 손동작이다.
  - 제안: menu-dev walk (agent as developer)
- **P10** 패널 선언: 깊이 1 막대는 조회 입력 = 적용 Context, grain `equipment`, 출력 = 고른 설비 하나(드릴 키 `drillEquipment`). 깊이 2 막대는 조회 입력 = 적용 Context + `drillEquipment`, grain `module`, 출력 없음. 둘 다 늘 쓸 수 있다(`availability` 조건 없음). 화면이 `PanelWorkspace`가 아니라 `DrillLayout`이라 `panels.ts` 선언은 두지 않는다.
  - 이유: 선택이 다음 분석(다음 깊이)의 입력이 되는 곳은 설비 막대 하나다.
  - 제안: menu-dev walk (agent as developer)
- **P11** 빌려주기와 «종류로 만들기»(`chartFields`)는 해당 없음이다.
  - 이유: 견본 메뉴이고 다른 메뉴가 이 패널을 빌릴 요구가 없다.
  - 제안: menu-dev walk (agent as developer)
- **P13** Q3의 비율은 깊이 2 Module 막대의 행 라벨에 «건수 · 비율»로 표시한다. 미측정과 전체 0건은 D10의 문구를 쓴다.
  - 이유: 막대 길이와 같은 줄에서 그 Module의 건수와 설비 전체 대비 비율을 읽을 수 있다.
  - 제안: menu-panel walk (agent as developer); 팀장 승인 2026-12-08

## P. 패널 만들기

- **P12** 부족분: 가로 막대 값 라벨이 값 하나(`valueFormat(v)`)만 받아 «건수 · 비율»을 한 막대에 싣지 못한다. 견본은 기존 `Table`로 우회하고(P7) SDK 부품을 만들지 않는다. 만든다면 도메인 지식 없는 SDK 옵션(예: 지점별 보조 라벨)이고 기본 동작은 그대로다.
  - 이유: 우회가 Q3에 답하고, 부품을 만드는 결정은 #3771(패널 만들기 P)과 팀장 몫이다.
  - 제안: menu-dev walk (agent as developer)
  - superseded by P14 — 범용 행 라벨 옵션으로 부족분을 해결했다.
- **P14** SDK · `AnalysisChartFrame` 선택 옵션 · `horizontal.rowLabels?: { name: string; text: (category: string) => string | undefined }` · A·B 해당 없음: 기본값을 바꾸지 않는 선택 옵션 · 되돌리기: 견본의 선언과 SDK 옵션을 함께 걷고 P7의 표를 되살린다. 저장 상태나 URL은 이 옵션에 의존하지 않는다.
  - 제안: menu-panel walk (agent as developer); 팀장 승인 2026-12-08
  - 이유: 막대 끝 공간과 툴팁·접근 가능한 표·CSV는 Frame이 맡고 메뉴는 범주별 글과 열 이름을 선언한다.

## 4. 화면 구조

- **S1** 한 화면이고 탭이 없다. 패널이 하나씩이라 «연결된 패널» 작업 영역(`PanelWorkspace`) 대신 드릴 화면(`DrillLayout`)에 깊이마다 막대 하나를 둔다.
  - 이유: 깊이마다 질문이 하나(Q2, Q3)라 연결할 두 번째 패널이 없다. 패널이 늘면 작업 영역으로 옮긴다.
  - 제안: menu-dev walk (agent as developer)
- **S2** Page Archetype은 Analysis Workspace(`pageType: 'analysis'`)다.
  - 이유: 조건을 적용해 조회하고 좁혀 들어가는 분석 화면이다.
  - 제안: menu-dev walk (agent as developer)
- **S3** 깊이를 넘어 배치 하나를 쓴다: 경로 바와 막대 자리는 같고 내용만 바뀐다. 후보 화면: `04-screen.html`(선택 `one`, 깊이 2 행 라벨은 P13).
  - 이유: `DrillLayout`이 깊이마다 본문만 바꾸므로 다시 마운트되는 것은 본문뿐이고, 남길 선택·크기 상태가 없다.
  - 제안: menu-dev walk (agent as developer)

### 깊이 1 — 설비

- **S4** 본문은 «설비별 Wafer 실행 건수» 가로 막대(12열 전체)이고 많은 순이다. 막대를 더블클릭하면 깊이 2로 간다. 데이터 신뢰는 페이지 머리에 둔다.
  - 이유: Q2와 Q4를 한 자리에서 답한다.
  - 제안: menu-dev walk (agent as developer)

### 깊이 2 — Module

- **S5** 본문은 «<설비> · Module별 Wafer 실행 건수» 가로 막대(12열 전체)다. 건수와 비율은 P13에 따라 같은 막대에 표시한다. 적용 Context와 기간은 깊이 1과 같고, 바뀌는 것은 설비 값과 본문뿐이다.
  - 이유: Q3에 답하고, 같은 기간·대상에서 좁힌 것임을 경로 바가 보인다.
  - 제안: menu-dev walk (agent as developer)

### 겹침 표면과 돌아가는 길

- **S6** 겹침 표면은 해당 없음이다: 서랍·설정·Inspector를 열지 않는다.
  - 이유: 상세 화면과 패널 옵션이 Q에 없다.
  - 제안: menu-dev walk (agent as developer)
- **S7** 돌아가는 길은 드릴 page 키다: 경로 바·브라우저 뒤로가 한 단계씩 올라가고, 깊이 2 주소(`?drillEquipment=<id>`)로 바로 들어갈 수 있다. 제목은 보이는 결과(응답의 설비)를 따른다.
  - 이유: 링크를 공유하면 같은 깊이가 열린다([Layout §12.7](../../../../docs/contract/layout.md)).
  - 제안: menu-dev walk (agent as developer)
- **S8** 메뉴 간 링크는 해당 없음이다.
  - 이유: 견본 메뉴이고 이어 볼 메뉴를 Q가 요구하지 않는다.
  - 제안: menu-dev walk (agent as developer)
- **S9** 저장된 보기는 끈다(`features.savedView: false`). 분석 적용 메뉴는 Registry가 저장된 보기를 켜므로 명시해서 끈다.
  - 이유: 공유할 상태는 드릴 주소(S7) 하나이고, 저장할 패널 배치나 선택이 없다.
  - 제안: menu-dev walk (agent as developer)
- **S10** 견본임을 메뉴 이름과 설명에 보인다: «Wafer 실행 건수 (견본)» / «Wafer run count (sample)», 설명은 «견본 메뉴:»로 시작한다. 묶음 이름은 «Wafer 실행» 그대로다.
  - 이유: 실제 메뉴가 아닌 흐름 검증용 견본이고, 사이드바와 페이지 머리에서 바로 보여야 한다. 플랫폼에 견본 표시 장치가 따로 없어 메뉴 이름에 둔다.
  - 소유자: «ㅇㅋ» (2026-12-08, #3770 결정 댓글: 새 묶음 «Wafer 실행» 허용, 조건 견본 표시)

## 5. 선언과 뼈대

<!-- D: mock realism only. Machine output is shown with «- 결과: <path or PR>». -->

- **D12** mock은 Scope 마스터의 설비 ID를 해시해 하루 건수(대부분 600–1,000, 열에 하나씩 200–599와 1,001–1,500), Module 3–6개와 배정 비중(1위 25–40%), 미측정 설비(약 5%)를 정한다. 기간에 비례한 설비 건수를 한 번 반올림하고, Module 순서로 동률을 푸는 최대 나머지법으로 배정한다. Module 합과 설비 건수는 같고, 대상을 좁혀도 같은 설비의 값이 유지된다. Coverage는 현재 깊이에서 반환한 행 중 측정된 비율이다(빈 모집단은 미확인). 갱신 시각은 응답 생성 시각, 원천은 `synthetic.wafer_runs`다. 데이터 기준 시각과 별도 수집·커버리지 평가는 미확인이다. 빈 결과는 `isEmpty`, 64대 초과는 `too_large`, 범위 밖 설비는 `found: false`로 응답한다.
  - 이유: Q5의 범위를 따르고 실제 ID·값을 쓰지 않는다(공개 저장소). 해시는 위치가 아니라 ID에서 나와 대상을 좁혀도 값이 흔들리지 않는다.
  - 제안: menu-dev walk (agent as developer)
- 결과: `menus/mars/wafer-runs/` (`pnpm gen:menu waferRuns --menu wafer-run-count`), `src/endpoints.ts`, `src/index.ts`, `src/mock/index.ts`, `apps/platform-web/src/menus.ts`(GROUPS 행), `.github/CODEOWNERS`, `changes/3770.md`

## 6. 조립

<!-- S, or «- 결과: <path or PR>» for the generated checks. -->

- 결과: `src/pages/WaferRunCount.tsx`, `src/messages.ts`, `src/mock/__tests__/index.test.ts`, `src/__tests__/manifest.test.ts`(생성기가 `src/` 바로 아래 만든 것을 옮김), `apps/platform-web/src/__tests__/query/server-conformance.test.ts`(PARAMS), `apps/platform-web/src/__tests__/assembly/workspace-assembly.test.tsx`(그룹 순서)

## 7. 모양 마무리

<!-- S: remaining look picked via ?variant= after assembly; fix list. Sample (non-product) menus: «해당 없음: 견본 메뉴». -->

해당 없음: 견본 메뉴

## 부록. 게시 후 URL 항목

해당 없음: 아직 게시 전이라 옛 주소·저장 키 버전·은퇴한 id가 없다.
