# HW Time 메뉴 명세

상태: 역채움 — 코드와 ADR에서 거꾸로 적은 결정 기록(#3768). 형식은 [메뉴 개발 흐름 §4](../../../../docs/design/menu-dev-flow.md#4-메뉴-명세-형식). 선언의 원본은 코드다: `menus/mars/hw-time/src/index.ts`(manifest), `menus/mars/hw-time/src/endpoints.ts`(응답 계약), `menus/mars/hw-time/src/panels.ts`(패널 선언). 결정이 남긴 원문이 없으면 출처를 `제안:`과 그 기록으로 적었다. 예시 값은 모두 합성이다.

메뉴: `hw-time`
시각 출력: artifact

## 1. 질문과 데이터 의미

- **Q1** 사용자는 설비·공정 엔지니어이고, Module·Motion 동작 시간의 산포에서 HTM 기준 밖 동작과 그 설비를 찾는다. 기본 단위는 설비 하나다.
  - 이유: MARS의 대표 메뉴이고 MCC·RCC와 같은 단위를 쓴다.
  - 제안: 역채움, [GLOSSARY 동작시간분석](../../../../GLOSSARY.md)(그중 «기본 단위는 설비 하나»만 소유자 2026-11-05 기록)
- **Q2** 어느 설비 × Module이 HTM 밖인가, 판정 상태별로 얼마나 되는가.
  - 이유: 넓게 보고 좁힐 곳을 고르는 첫 질문이다.
  - 제안: 역채움, 패널 `heatmap`·`donut`·`pareto` 선언에서 읽음
- **Q3** 한 Module 안에서 어느 Motion이 시간을 차지하고 기준 밖인가.
  - 이유: Module 시간은 Motion 평균의 합이라 원인은 Motion 단위로 본다.
  - 제안: 역채움, 패널 `moduleMotions`·`motionTable` 선언에서 읽음
- **Q4** 한 Motion의 회차 분포는 어떻고 기준선과 어디서 만나는가.
  - 이유: 평균만으로는 일부 회차의 이탈을 못 본다.
  - 제안: 역채움, 패널 `scatter`·`distribution` 선언에서 읽음
- **Q5** 시간이 지나며 바뀌었는가(일별 평균, 설비 × 일).
  - 이유: 기준 밖이 지속인지 한때인지 가른다.
  - 제안: 역채움, 패널 `trend`·`equipmentDays` 선언에서 읽음
- **Q6** HTM 기준은 언제 누가 바꿨는가.
  - 이유: 판정이 바뀐 이유가 기준 변경일 수 있다.
  - 제안: 역채움, 패널 `boundHistory` 선언에서 읽음
  - 이력의 시각·기준·행별 키는 D16을 따른다(#4385).
- **Q7** 판정의 근거가 된 원본 행을 보고 내보낸다.
  - 이유: 차트 결과를 행 단위로 확인하고 밖에서 다시 본다.
  - 제안: 역채움, 패널 `table` 선언에서 읽음
- **Q8** 데이터는 기존 시스템(MARS 동작시간 통계)의 것을 보인다. 이 저장소는 같은 구조의 합성 데이터를 쓴다. 열: 설비 ID, Module 타입, Module, Motion, 회차 시각, 소요 초, HTM 상·하한과 그 키(Maker + Model + PPID + Recipe + Module + Motion).
  - 이유: 새 데이터를 만드는 메뉴가 아니라 기존 통계를 옮겨 보이는 메뉴다.
  - 제안: 역채움, [기존 업무 시스템 배경](../../../../docs/product/existing-systems.md)과 `menus/mars/hw-time/src/endpoints.ts`에서 읽음

| 질문 | 필드·지표 | 엔드포인트 |
| --- | --- | --- |
| Q2 | 설비 × Module 셀의 Module 평균·Motion 평균과 판정 | `hwTime.matrix` |
| Q3 | Module의 Motion별 평균과 판정 | `hwTime.matrix`, `hwTime.motionStats` |
| Q4 | 회차 소요 초, 표본 shown/total, 전체 모집단 구간별 회차 수 | `hwTime.runs`, `hwTime.distribution` |
| Q5 | 일별 평균과 판정, 설비 × 일 판정 | `hwTime.runs`(`daily`), `hwTime.equipmentDays` |
| Q6 | 기준 변경 감사 이벤트 | `hwTime.boundHistory` |
| Q7 | 단계별 원본 행, 내보내기 행, 선택한 회차의 원본 행 | `hwTime.levelRows`, `hwTime.tableRows`, `hwTime.exportRows`, `hwTime.trend`, `hwTime.runRows` |

## 2. 데이터 계약

### 계약 고정

- **D1** 기간은 벽시계 시각의 반열린 구간 `[from, to)`이고, 패널의 날짜(`date`)는 그 구간과 겹치는 벽시계 하루다. 지역 시간대로 바꾸지 않는다.
  - 계약: [Kernel §6.3](../../../../docs/contract/kernel/06-04-time-contract.md#ctx-time)
- **D2** 측정을 읽는 엔드포인트는 시간 도메인을 합친다(`mergeTimeDomain`). 계층 엔드포인트는 소속만 읽으므로 합치지 않는다.
  - 계약: [ADR-0172](../../../../docs/adr/0172-site-wide-time-domain-guarantee.md), Kernel §6.3

### 기본값

확인: 제안: 역채움, 값의 원본은 `menus/mars/hw-time/src/endpoints.ts`

- **D3** 행 상한: 단계 행·내보내기 120, 추세 행 8, 빌려준 추세의 설비 20. 개요 모집단은 설비 64대를 넘으면 `too_large`다.
  - 이유: 추세 8행은 요청 URL을 짧게 하고 여러 줄 추세를 읽을 수 있게 한다. 빌려준 추세 20대는 Configuration 한 행렬의 비교 설비 수다.
- **D4** 행렬은 셀 상한이나 모집단 문턱을 넘으면 `too_large`를 낸다. 모집단 문턱은 셀 상한보다 먼저 거절할 수 있다.
  - 이유: 설비 × Module 셀 수가 그리기와 서버 비용을 정한다.
- **D5** 조회는 적용 방식이고 기본값을 자동 적용한다. 대상 Context(공정·라인·공정 그룹·Condition·Selection) 중 하나가 있어야 첫 조회를 하고, 옛 진입에도 기간을 적용한다.
  - 이유: 대상 없이 전체 설비를 읽지 않는다.
  - 대상 창에서 분류 값 이름을 누르면 그 값만 남고, 옆 체크박스로 값을 더하거나 뺄 수 있다. 결과 표의 행을 체크하면 설비 ID를 고정한다.
  - 시간 기준이 달라 함께 집계할 수 없고 영향 설비를 확인했으면 상단에 영향 설비 대수가 표시된다. 전체 설비 ID와 사유는 «자세히»에서 확인한다.
- **D6** 모든 엔드포인트의 Data Trust 종류는 수집·가공 지연·범위(`collection`, `processing_delay`, `coverage`)다. 원본 표의 결과 줄에서 신뢰 버튼을 열어 원천·갱신 시각·커버리지를 확인한다.
  - 이유: 동작시간 통계는 수집과 가공을 거친다.
- **D7** Context는 시간·공정·라인·공정 그룹·Condition·Selection을 적용으로 받는다. PPID·Recipe는 받지 않는다.
  - 이유: 합성 데이터에 Job 축이 없다(#2072).
- **D8** 권한은 메뉴 권한 `analytics:view`와 Scope 필요 하나다. 데이터 권한을 따로 나누지 않는다.
  - 이유: 같은 Scope의 설비 통계는 같은 사용자에게 모두 보인다.

### 메뉴 고유

합성 데이터의 H1–H4 Motion 측정값은 같은 설비·Module·Motion의 실행 평균을 공통으로 사용한다. 히트맵과 원본 표는 이 평균에 같은 HTM 기준을 적용하고, 추세와 설비 목록은 같은 실행의 일별·전체 평균을 표시한다. 계층(`modulesByMotion`), 히트맵, Motion 통계, 실행·분포·일별 집계, 원본 표는 공통 쌍 가용성 표를 읽는다. PM4의 Vent는 해당 없음으로 이 모든 응답에서 빠지며, PM3 하위 항목처럼 적용 대상이지만 값이 없는 항목은 명시적 `null`과 기존 Module 합계 집계 단위를 유지한다.

합성 데이터 지원 기간은 벽시계 기준 `[2025-12-31T00:00:00, 2027-01-03T00:00:00)`이다. 기본 조회와 연도 경계 테스트를 포함한다. 요청 기간 검증과 시간 도메인 가드는 원래 기간을 사용한다. 검증을 통과한 요청에서 지원 기간과 겹치지 않으면 측정·기록 조회는 기존 빈 결과(`empty`)를 반환하고, 일부만 겹치면 그 구간에서만 값을 만든다. 소속을 읽는 계층 조회에는 이 제한을 적용하지 않는다.

- **D9** 집계 단위는 패널마다 선언한다: 설비 × Module 셀(`matrixStat`), Motion 통계(`motionStat`), 회차(`run`), 일별(`dailyStat`), 설비 × 일(`equipmentDay`), 감사 이벤트(`auditEvent`), 단계 원본 행(`rootAggregate`).
  - 이유: 같은 화면이 다섯 가지 단위의 질문(Q2–Q7)에 답한다.
  - 제안: 역채움, `menus/mars/hw-time/src/panels.ts`
- **D10** 서버는 Motion 평균과 HTM 판정을 계산하고, Motion 평균의 합을 Module 값으로 낸다. 기존 차트의 히트맵은 Motion 드릴 전에는 체크한 Motion 값의 합을, Motion으로 드릴한 뒤에는 그 Motion의 서버 값만 표시한다. 깊이 1의 차트는 그 합의 Module 타입별 평균을 설비마다 표시한다. «종류로 만들기»의 Module·Motion 지표에는 `reaggregation: 'none'`을 선언해 서버 값을 설비·일·Motion에 걸쳐 재집계하지 않는다. 4단계 구간 분석은 별도의 회차 합계와 횟수를 사용한다. 선택한 날짜의 설비별 합을 횟수의 합으로 나누어 평균을 구하고, 전체 기간 평균과의 차이를 표시한다. 일별 평균을 다시 평균하지 않으며 구간 평균에는 HTM 판정을 붙이지 않는다.
  - Module 판정 롤업(및 체크한 Motion만 따르는 화면의 판정 롤업)은 값 기반 상태 우선순위 `상한 초과 > 하한 미달 > 미측정(값 없음, 판정 불가) > 정상 > 기준 없음(값 있음, 판정 불가)` 순서를 따른다(`rollUpHtm`). 판단 대상 Motion 가운데 값이 없는 항목이 하나라도 있고 나머지 항목이 정상이면(값이 있으나 기준이 없는 항목 포함) 결과는 «판정 불가»다. 체크를 따르는 화면(설비 × Module 히트맵, 산점도·추세 «Module 시간», 원본 표 Motion 단계)은 대상 Module에 속한 체크 Motion(`motionsByModule`)만 판정해 체크하지 않은 `상한 초과`나 미측정이 섞이지 않게 하고, 원본 표 Motion 단계는 체크·적용 대상 Motion 값이 명시적 `null`이고 서버 판정 항목이 없어도 미측정으로 집계한다(명시된 서버 사유와 생략·비대상 값은 유지). 체크를 무시하는 화면(설비 × 날짜 히트맵, 원본 표 Module 단계의 서버 Module 판정)은 서버의 전체 Motion 롤업을 따른다.
  - 이유: 판정 키(Maker + Model + PPID + Recipe + Module + Motion)를 서버만 안다.
  - 제안: 판정 계약 #1794, `newPanelData.ts`의 `heatmapValues`, `stepped.ts`의 `chartRows`, `chartFields`의 `reaggregation: 'none'`(#2761)
- **D11** 산점도는 표본이고 `shown`/`total`을 함께 낸다. 일별 평균과 분포 구간은 표본 전 전체 모집단에서 서버가 계산한다. `hwTime.motionDays`는 같은 조회 조건과 Module·Motion 드릴, 판정(`verdict`), 날짜(`date`)를 적용한 전체 회차를 집계한다. 응답은 전체 기간의 분포 경계·횟수와 기준선, 일별 설비 회차 수·초 합계와 분포 구간별 횟수를 싣는다. 데이터의 크기는 일 수 × (설비 수 + 분포 구간 수)에 비례한다. Scope, 시간 커버리지, 64대 상한 및 초과 응답은 기존 분포 조회와 같다.
  회차 원본 조회 `hwTime.runRows`(#4390, 소유자 결정 B 2026-12-19)는 같은 조회 조건과 드릴·판정·날짜에 설비 선택(`motionEquipment`, 기존 키)과 벽시계 일 범위(`fromDate`·`toDate`, 양끝 포함)를 적용한 모든 회차를 표본 없이 페이지로 낸다. 행은 회차 ID, 설비 ID, Module, Motion, 원천 시각(`at`), 소요 초, 판정이다. `total`은 걸러진 모집단의 정확한 건수다. 정렬은 첫 `sorting` 키만 쓴다. 정렬이 없거나 값이 같으면 회차 시각, 회차 ID 오름차순으로 순서를 고정해 페이지 사이에 반복되거나 빠지는 행이 없다. 일 범위는 둘 다 주거나 둘 다 생략해야 하고 D1의 날짜 규칙대로 적용 기간과 겹쳐야 한다. 반쪽·역순·형식이 틀린 범위와 형식이 틀린 설비 ID는 원본 표의 설비 거르기와 같게 거절한다. 적용 모집단 밖의 설비 ID는 빈 교집합이며 데이터를 더하지 않는다. `hwTime.motionDays`는 같은 설비 선택을 받아 좁힌 모집단을 집계한다(생략하면 기존 응답). 두 조회는 같은 회차 모집단을 읽으므로 같은 조건에서 범위 안 날짜의 `motionDays` 설비 회차 수 합은 `runRows.total`과 같다. 설비 상한·Scope·필수 Context·시간 커버리지는 `motionDays`와 같다.
  산점도 점의 툴팁과 «표로 보기»의 이름은 해당 회차의 원천 시각(`HwTimeRunObservation.at`)을 표시한다. [Kernel §6.3](../../../../docs/contract/kernel/06-04-time-contract.md#ctx-time)에 따라 설비 시각의 날짜와 정밀도를 보존한다.
  회차 시간은 툴팁과 표에서 소수 둘째 자리까지 표시한다. 점 위치, HTM 기준·판정과 CSV에는 원래 값을 쓴다.
  - 이유: 회차 점을 다 그리지 않으면서 평균과 분포는 표본에 휘둘리지 않게 하고, 선택 줄이 가리키는 회차는 원본 표에서 빠짐없이 보게 한다.
  - 제안: 역채움과 #4390, `menus/mars/hw-time/src/endpoints.ts` `HwTimeRuns`·`HwTimeDistribution`·`HwTimeRunSelection`·`HwTimeRunRow`, `menus/mars/hw-time/src/mock/overview.ts` `runRows` · check: `menus/mars/hw-time/src/mock/__tests__/runRows.test.ts`
- **D12** 값 상태: 판정은 정상·상한 초과·하한 미달·판정 불가이고, 판정 불가에는 우선순위 순으로 세 가지 이유(① Recipe 미분리 `recipe-unsplit` ② 기준 없음 `no-criteria` ③ 미측정 `not-measured`, 기준이 있으나 값이 `null`인 경우)가 붙는다. 롤업(`rollUpHtm`)은 값 기반 상태 우선순위로 상태를 고른 뒤, 결과가 판정 불가이면 입력된 판정 불가 사유 중 가장 우선순위가 높은 사유를 따로 고른다(사유가 전혀 없으면 사유 없이 «판정 불가»를 내며, `partial`은 최종 사유가 `not-measured`일 때만 붙는다). 단일 Motion 또는 모든 Motion이 미측정이면 «미측정 — 판정 불가», 일부 Motion만 측정되고 나머지가 미측정이면 `partial: true`로 «일부 미측정 — 판정 불가»를 표시한다. 사유가 서로 다른 판정 불가 항목을 한 묶음·개수로 합치거나 사유 없이 상태만 전달된 경우에는 사유를 붙이지 않고 «판정 불가»만 표시한다. 표(`원본 표`, `HTM 판정 표`)와 추세·산점도(겹쳐 보기·분할 표)는 이 전체/일부 사유 문구를 그대로 표시한다.
  - 설비 × Module과 설비 × 날짜 히트맵은 [§16-01의 `HeatmapCell.reading`](../../../../docs/contract/chart/16-01-tooltip-and-row-pieces.md#지점-툴팁)으로 `verdict` 미선택 상태에서도 툴팁·선택 요약·체크박스 접근 이름·표 보기에 HTM 사유를 표시한다. 표 보기와 선택 요약은 범주명과 번역된 사유 문장을 함께 보여 준다. Recipe 미분리 칸은 «판정 불가» 범주와 «Recipe·PPID별 통계가 아직 없어 HTM과 비교할 수 없습니다.»를 표시한다. 판정 불가에 사유가 없으면 범주명만 표시한다.
  - 칸 채움과 범주 범례는 `category`를 따른다. `HeatmapCell.status`는 기존 판정 강조 규칙을 적용해 `verdict` 미선택 시 상한 초과·하한 미달을 강조하고, 선택 시 일치하는 칸을 강조한다. 강조 범례는 해당 판정 라벨(«미측정 — 판정 불가»·«일부 미측정 — 판정 불가» 등, `normal` 선택 시 «판정: 정상»)을 쓴다.
  - 히트맵의 명시적 `null` 값은 «미측정»으로 표시한다. 설비 × Module 히트맵은 관측값이 없는 대상 조합에도 미측정 칸을 둔다. Motion의 `modulesByMotion`에 없는 Module은 해당 없음(n/a)이다.
  - 이유: 미측정과 해당 없음을 섞으면 빈 칸이 기준 안으로 읽힌다.
  - 제안: 판정 계약 #1794, 계층 계약 #3347
- **D13** 계층(Module 타입 → Module·Motion, Motion별 소속 Module)은 적용된 Scope·Context 모집단에서 서버가 낸다. 고정 목록이 아니다. ID는 비어 있지 않은 아무 글자(한글·공백 허용)이되 `~`로 시작하지 않고 `/`·` · `·NUL을 담지 않으며, 표의 고정 열 ID(`equipmentId`, `subItem`, `judgement`, `total`)는 예약이다.
  - 이유: 실제 Module·Motion 이름은 사업장마다 다르고, `/`는 추세 경로 구분자, ` · `는 행 라벨 구분자, `~`는 «선택 없음» 표시다.
  - 제안: 계층 ID 문법 #3347, 설비 ID 규칙 #3448
- **D14** Recipe/PPID 분할은 자리만 두고 `none` 하나만 연다.
  - 이유: 서버가 Recipe/PPID별 통계를 아직 내지 않는다.
  - 제안: 조건 층 설계 #2336의 분할 예약, `menus/mars/hw-time/src/shared/useHwTimeFilter.ts` `HW_TIME_SPLITS`

- **D16** `hwTime.boundHistory` 서버 계약(#4385, 선언: `src/endpoints.ts`): 응답은 고유한 사건 `id`를 가진 `AuditEvent` 배열이다.
  - 요청 `from`·`to`는 설비 wall-clock의 초 경계이고, 응답 `at`은 `Z` 또는 offset이 포함된 ISO instant이다. 서버가 확인한 설비 시계에서 `from ≤ 사건 시각 < to`인 사건만 낸다. UTC 표현과 단순 문자열 비교로 범위를 판정하지 않는다([Kernel §6.3](../../../../docs/contract/kernel/06-04-time-contract.md#ctx-time)).
  - 기준 키마다 가장 늦은 사건의 `changes.upper[1]`·`changes.lower[1]`은 같은 요청의 Module·Motion·모집단 판정에 적용한 상·하한(초, 문자열)이다. 해당되는 Motion에 기준이 없으면 `null`이다. 해당되지 않는 Module·Motion 조합에는 사건이 없다.
  - 사건의 `htm`은 선택이다. 있으면 `maker`·`model`·`module`·`motion`은 문자열이고, `ppid`·`recipe`는 각각 문자열, `null` 또는 생략을 허용한다. 해당 행에 Maker · Model · Module · Motion을 보이고 `ppid`·`recipe`의 값이 있으면 각각 `PPID:`·`Recipe:`를 붙인다. 키 없는 응답은 그대로 유효하고 그 행에는 키 줄을 두지 않는다. 화면은 `target.id`를 해석하지 않는다.
  - 합성 데이터: 적용 기간과 지원 기간이 겹치는 구간을 `[시작, 끝)`으로 삼고, 적용된 모집단에서 Module 타입이 맞는 Maker + Model마다 사건을 낸다. `KR-WALL`(MEM·FDRY)은 UTC+09:00, `CN-XIA`(XIA)는 UTC+08:00으로 변환해 UTC `Z`로 낸다. 현재 사건은 `끝 − 1초`, 이전 사건은 `max(시작, 현재 사건 − 7일)`이다. 1초 구간에는 현재 사건만 내고 이전 기준은 그 사건의 변경 전 값으로 유지한다. Recipe/PPID 분할이 없어(D14) `ppid`·`recipe`는 내지 않는다.
  - 이유: 조회 기간 안의 기준 변경을 같은 Module·Motion·모집단의 HTM 판정과 대조하기 위해서다(Q6).
  - 제안: `menus/mars/hw-time/src/endpoints.ts` `HwTimeBoundHistoryEvent`, `menus/mars/hw-time/src/mock/newPanels.ts` `history`, `menus/mars/hw-time/src/pages/analysis/NewPanels.tsx` `BoundHistoryPanel` · check: `menus/mars/hw-time/src/mock/newPanels.test.ts`, `menus/mars/hw-time/src/pages/analysis/BoundHistory.capture.test.tsx`

## 3. 패널 정의

### 계약 고정

- **P2** 형식이 틀린 page 키(거르기, `sort`, `row`, `trend`, `date`)는 고치지 않고 거절해 알린다.
  - 계약: [Kernel §6.4](../../../../docs/contract/kernel.md), `usePageKeyRules`
- **P3** 원본 표의 행 상세는 서랍이고 `focus` 키만 따른다.
  - 계약: [Components §20](../../../../docs/contract/components/20-detail-surface.md#20-detail-surface-contract)

### 기본값

확인: 제안: 역채움, `menus/mars/hw-time/src/panels.ts`

- **P1** 체크(Module·Motion 거르기)와 판정·날짜 강조는 표시 입력이라 다시 조회하지 않는다. 조회 입력이 같은 패널은 같은 응답을 나눈다.
  - 이유: 거르기와 강조마다 다시 조회하면 같은 응답을 여러 번 읽는다.
  - 제안: 역채움, `menus/mars/hw-time/src/panels.ts` `queryInputs`·`displayInputs`; SDK 동작은 [Kernel §5 패널 선언](../../../../docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract)(Candidate, #2433)
- **P4** 원본 표는 표·CSV 내보내기를 켜고 내보내기 엔드포인트(행 120)를 쓴다. Motion 판정 표는 CSV를 끈다. 원본 표의 긴 판정 문구는 열 안에서 줄바꿈한다.
  - 이유: 원본 표만 밖에서 다시 볼 행이다.
  - 원본 표의 건수 옆에 표시 중인 행의 적용 조회 기간을 함께 표시한다. 조회 조건 칩과 같은 적용 기간 값과 표기(예: `2025-12-31 → 2026-01-01 (2일)`, 영어 `2025-12-31 → 2026-01-01 (2d)`)를 쓴다. 좁은 패널에서 기간 문구가 줄을 넘기면 건수의 마우스 오버 도움말과 접근성 설명으로 제공한다. 폭이 넓어지면 건수 옆에 다시 표시한다. 다시 조회하는 동안 이전 행이 보이면 그 행의 기간을 표시한다.
  - 합성 행 상세의 일 추세는 적용 기간과 지원 기간이 겹치는 날짜마다 값을 만든다. 지원 기간과의 겹침 여부와 관계없이 요청 기간이 366일을 넘으면 범위 초과로 처리한다.
  - «회차 원본 보기»는 Module과 Motion이 정해진 상태에서 연다. 회차 원본 표는 설비·Module·Motion·회차 시각·소요 시간·HTM 판정을 표시한다. 설비 수와 적용 기간, 정확한 회차 수를 표시하고 `hwTime.runRows`로 정렬과 페이지 이동을 처리한다. «설비별 집계 보기»로 돌아간다. CSV는 설비별 집계에서 제공한다. 붙잡은 표와 두 번째 원본 표는 기존 조회를 유지한다.
  - 소유자: «추천» (2026-12-19, #4390)
- **P5** 가로 막대는 행이 많으면 높이를 고정하고 안에서 스크롤한다(`rowPitch`). 범주 확대 대신 Brush를 둔다.
  - 이유: 설비 × Module 행이 수십 개라 막대가 얇아지면 못 읽는다([ADR-0079](../../../../docs/adr/0079-chart-row-focus-row-pitch.md)).

### 메뉴 고유

- **P6** 드릴 계층은 Module 타입(`moduleType`) → Motion(`drillMotion`) → Module(`drillModule`)이고 단계 수 상한은 없다. 단계가 바뀌면 행·상세·표 정렬·페이지를 초기화한다. 경로 바·계층·차트 동작으로 이동할 때 현재 Module과 Motion을 계속 열 수 있으면 추세 대상과 선택 구간을 단계 키와 같은 주소 변경에 담는다. 추세 대상이 달라져 구간을 지우는 이동에서는 선택 요약에 이유를 표시한다. 선택한 설비가 현재 모집단에 없어도 이유를 표시한다.
  - 현재 단계를 다시 고르면 추세 대상과 구간을 유지한다. 화면에서만 고른 구간은 주소에 싣지 않는다.
  - 이유: Motion 이름이 타입마다 반복되므로 타입 다음에 Motion으로 좁히고, 그 Motion을 가진 Module로 내려간다. 단계 이동 때의 선택 유지와 이유 표시는 #4390 소유자 결정 B다(«추천», 2026-12-19).
  - 제안: 역채움, `menus/mars/hw-time/src/shared/historySummary.ts` `HW_TIME_DRILL`, [ADR-0063](../../../../docs/adr/0063-consumer-owned-chart-pieces-and-unbounded-drill.md)
- **P7** 1–3단계 막대는 더블클릭으로 다음 단계에 드릴하고 클릭은 선택만 한다. 4단계는 드릴이 없다. 추세 열기는 지점 동작 메뉴에 둔다.
  - 이유: 클릭은 연결 패널의 선택으로 쓰인다.
  - 소유자: «드릴은 막대 더블클릭(가안). 클릭=선택은 그대로. 추이 열기는 지점 동작 메뉴(우클릭)에 남김.» (2026-11-30, #3365)
- **P8** Motion 단계는 나누기 기준 «일별»을 고를 수 있고, 그때 본문은 설비 × 일 판정 히트맵이다. Module을 명시적으로 모두 뺐으면 이 기준을 쓸 수 없다.
  - 이유: 같은 Motion을 날짜로 나눠 지속 여부(Q5)를 본다.
  - 제안: #3046, [ADR-0178](../../../../docs/adr/0178-drill-alternative-basis.md)
- **P9** 패널은 열한 개다: `heatmap`(Q2), `donut`·`pareto`(Q2), `moduleMotions`(Q3), `motionTable`(Q3), `scatter`·`distribution`(Q4), `trend`·`equipmentDays`(Q5), `boundHistory`(Q6), `table`(Q7). 차트 종류·조각·엔드포인트는 선언이 원본이다.
  - 이유: 질문마다 한 패널, 비교·추세·분포·기록·구성으로 나눈 «패널 추가» 목록과 같다(#2744, #2761).
  - 제안: 역채움, `menus/mars/hw-time/src/panels.ts`
- **P10** 선택은 다음 분석의 입력이다: 히트맵 칸 → 막대 행 강조(`row`), 추세 Brush 구간 → 날짜 범위(`trendRange`), Module별 Motion 막대 → 설비 집합(`motionEquipment`, 원본 표를 거름), 도넛 조각 → 판정(`verdict`), 설비 × 일 칸 → 날짜(`date`).
  - 패널 위 선택 요약에 설비, 기간, 회차 수를 한 줄로 표시하고 선택이 없으면 그 상태를 적는다. 설비별 평균·분포·설비 목록은 선택한 설비와 기간을 따른다. 분포 연결을 해제하면 조회 조건에 해당하는 분포를 표시한다. 선택을 따르지 않는 패널과 추가한 패널은 선택이 있을 때 이유를 한 줄로 표시한다.
  - 선택 요약·연결된 분포·회차 원본은 같은 모집단을 사용한다. 조회가 바뀌면 이전 회차 수와 표 행을 가리고, 빈 응답·조회 거절·실패는 공통 상태로 표시한다. 저장된 구간의 날짜를 확인하는 추세 조회가 실패하면 회차 수와 구간 부재 안내를 숨긴다. 연결 패널과 회차 원본은 추세 응답에 맞는 공통 복구 동작을 표시한다. 응답을 받지 못하면 «다시 시도»를 표시하고, 실패 상태에서도 «구간 지우기»를 쓸 수 있다. 구간을 확인하거나 지울 때까지 회차 원본을 요청하지 않는다. 추세 조회에 성공했지만 구간이 없으면 이유를 표시하고 조회 기간 전체를 쓴다. 연결을 해제한 분포는 이 구간의 영향을 받지 않는다.
  - 이유: 연결 패널 화면에서 고른 것이 바로 다음 패널을 좁혀야 한 화면이 된다. 선택 요약과 패널별 이유 표시는 #4390 소유자 결정 B다(«추천», 2026-12-19).
  - 제안: 역채움, `menus/mars/hw-time/src/panels.ts` `outputs`
- **P11** 쓸 수 없는 패널은 이유를 보인다: 히트맵은 Module 타입, Motion 표는 Module, 회차 패널은 Module과 Motion(또는 추세 대상), Module별 Motion 막대는 4단계가 필요하다.
  - 이유: 패널 추가 목록에서 왜 비활성인지 알아야 다음 동작을 고른다([ADR-0165](../../../../docs/adr/0165-workspace-per-step-panels-add-and-pin.md)).
  - «패널 추가»는 조회 조건으로 실제 패널을 미리 보여 준다. 원본 표는 첫 표의 검증된 정렬로 첫 페이지부터 읽고 주소를 바꾸지 않는다. 잘못된 정렬·페이지 값은 같은 경고를 표시하고 행을 조회하지 않는다. 사용할 수 없는 패널은 행에 전체 사유를 표시하고, 선택을 이어 갈 수 있으면 오른쪽에서 계층으로 이동한다(#4380, 소유자 B안 2026-12-19).
  - 제안: 역채움, `availability`·`disabledReason`
- **P12** 거르기 체크는 반복·숨김 page 키 `module`·`motion`에 고른 값을 적는다. 키가 없으면 전부, `~none` 하나는 명시적 빈 선택이다.
  - 이유: 긴 체크 목록을 주소창에 보이지 않되 공유 링크·저장된 뷰는 싣는다(#2336).
  - 제안: 조건 층 문법 #2336
- **P13** 추세 패널을 Configuration에 빌려준다. 받는 쪽은 Context와 Module·Motion 값을 묶고, 추세의 날짜 범위 출력(`trendRange`)은 받는 화면의 page 키에만 쓴다.
  - 이유: 설정 변경일과 동작시간 변화를 한 화면에서 맞춰 본다(#2763).
  - 제안: [ADR-0176](../../../../docs/adr/0176-user-analysis-menu-one-definition-two-homes.md) 빌린 패널의 출력, `menus/mars/configuration/src/index.ts` `lentPanels`
- **P14** 접혀 있는 «종류로 만들기»를 펼치면 지표 둘(Module 평균, Motion 평균, 재집계 없음), 기준 하나(설비), 시간 축 하루를 낸다. Module·Motion 기준은 내지 않는다.
  - 이유: 서버가 설비를 넘는 Module별 값과 Motion별 일별 값을 내지 않아 그릴 수 없다.
  - 제안: #2761, `menus/mars/hw-time/src/chartFields.ts`
- **P15** 패널을 더하면 고정(기본 켬)하고, 고정 집합은 반복·숨김 page 키 `pins`에 싣는다.
  - 고정 하나는 같은 패널 하나가 답한다. 원본 표는 분석 선택을 따라가는 표가 고정을 받고, 붙잡은 표에는 고정이 없다. 고정을 풀어도 패널은 남는다.
  - 이유: 고정이 링크와 저장된 뷰로 함께 가야 한다.
  - 제안: 고문 결정(소유자 위임) #2391, [ADR-0165](../../../../docs/adr/0165-workspace-per-step-panels-add-and-pin.md)

## P. 패널 만들기

- **P16** 가로 막대의 행 포커스(`activeCategory`)와 행 높이 고정 스크롤(`rowPitch`)을 SDK `AnalysisChartFrame`의 제어형 prop으로 둔다.
  - 이유: 막대 둘이 같은 행을 보이는 일은 도메인 지식이 없고 다른 메뉴도 쓴다.
  - 제안: 코디네이터(소유자 위임) #690, [ADR-0079](../../../../docs/adr/0079-chart-row-focus-row-pitch.md)
- **P17** 보조 설정은 SDK `Inspector`(`stack`·`rail` 두 형태)의 «옵션» 섹션에 둔다.
  - 이유: 설정 개수가 화면마다 다르고 차트 폭이 필요하다.
  - 제안: 코디네이터 #690, [ADR-0080](../../../../docs/adr/0080-inspector-forms.md)
  - P18로 대체. `Inspector`는 SDK에 남는다.
- **P18** 막대 옵션(정렬·묶음·최소·최대·시작 맞춤)은 작업 영역 동작 줄에서 «패널 추가» 앞에 접힌 «보기»(`PanelOptions`)로 둔다. 묶음은 2·3단계에서 제공한다.
  - 이유: 현재 막대와 앞 단계 막대가 같은 옵션을 읽는다.
  - 상태: 기존 숨김 page 키(`barsSort`, `barsGroup`, `barsMinMax`, `align`)와 저장 뷰 계약 유지.
  - 이전: 패널 머리 배치 결정은 #2391 및 [ADR-0165](../../../../docs/adr/0165-workspace-per-step-panels-add-and-pin.md) 참조.
  - 소유자: «접힘은 a / 추천대로» (2026-12-10, #3999 시안 2A)
- **P19** 행을 읽기 위한 그룹 라벨(`rowGroups`)을 SDK 차트에 둔다. 계층·접기·그룹 값은 두지 않는다.
  - 이유: HW Time 요구는 다단 범주축처럼 읽는 보조 표시다.
  - 소유자: [ADR-0063 개정](../../../../docs/adr/0063-consumer-owned-chart-pieces-and-unbounded-drill.md) (2026-11-16, #2326)
- **P20** 작업 영역 패널 선언에 놓는 자리(`placement: 'below'`)와 고정(`pin`), 메뉴가 목록을 주는 `PanelAddMenu`를 SDK에 둔다.
  - 이유: 더한 패널이 탭 뒤에 숨지 않게 하고, 고정은 page 키 규칙을 그대로 따른다.
  - 제안: 고문 결정(소유자 위임) #2391, [ADR-0165](../../../../docs/adr/0165-workspace-per-step-panels-add-and-pin.md)
- **P21** 이미 열린 배치에 패널이 합류할 자리(`panelSplits`)와, 나누기 기준이 있는 단계에서 더블클릭이 기준 목록을 건너뛰는 선택지(`skipBasisOnDoubleClick`)를 SDK에 둔다. 둘 다 기본 동작은 그대로다.
  - 이유: 한 배치로 드릴하면 이전 단계 차트가 탭 뒤로 숨고, 2단계 기준이 더블클릭 드릴을 가로챈다.
  - 제안: #3356·#3365, PR #3367

## 4. 화면 구조

- **S1** HW Time을 단계별·비교·개요·표 네 View 메뉴로 두고 레이아웃 조각을 보이는 데모로 쓴다.
  - 이유: 같은 데이터로 여러 배치를 견준다.
  - 제안: 코디네이터 #690 계획 (2026-10-24)
  - superseded by S2 — 소유자가 View·탭을 바꾸면 앞 결과와 비교하기 어렵다며 한 화면을 골랐다(ADR-0078).
- **S2** 메뉴 `hw-time` 하나가 `PanelWorkspace` 하나에 연결된 패널을 그린다. 고른 항목이 연결된 패널의 결과를 바꾼다. 패널을 묶는 탭은 사용자 선택으로만 생긴다.
  - 이유: 앞서 본 결과를 화면에 남긴 채 비교한다.
  - 소유자: #2350 캡처 검토, [ADR-0078](../../../../docs/adr/0078-hw-time-layout-recipes.md) (2026-11-16)
- **S3** 기본 패널은 일곱 개(조건, 히트맵, Motion 누적 막대, Motion 표, 회차 분포, 일별 추세, 원시 표)이고 Module → Motion 순으로 들어가며, 옵션은 Inspector 레일에 둔다.
  - 이유: 질문마다 패널 하나를 늘 보인다.
  - 소유자: [ADR-0078](../../../../docs/adr/0078-hw-time-layout-recipes.md) (2026-11-16)
  - superseded by S4 — 드릴 깊이에 따라 패널이 바뀌는 네 단계로 바뀌었다(ADR-0165 부분 대체).
- **S4** 화면은 드릴 깊이 네 단계다: 왼쪽 계층, 이전 단계 차트와 현재 차트, 패널 도구 옵션, 패널 추가·고정. 4단계는 아래 줄에 HTM 추세를 기본으로 둔다. 드릴 대상 Module과 Motion의 추세가 있고 둘 다 필터에 남아 있으면, 위에는 계층, 구간의 설비별 평균, 분포, 설비 목록을 놓는다. 이전·현재 차트는 탭으로 두고 전체 조회 기간을 표시한다. 구간 분포가 기존 분포를 대체한다. 두 패널(추세, 분포)은 «패널 추가»에서 빠진다. 설비 상세가 열리면 위쪽은 평균과 설비 목록을 앞에 둔 두 묶음으로 표시한다. 이 배치는 상세가 열린 동안에만 적용하며, 상세를 닫으면 편집한 배치로 돌아온다.
  - 원본 표는 기본 배치에서 HTM 추세 아래 한 줄을 모두 쓴다. 원본 표 두 개를 열면 같은 줄에 나란히 놓인다. 사용자가 배치에서 옮긴 표는 저장된 자리에 남는다. «패널 추가», 분석 선택의 «새 패널», «숨긴 패널»에서 열면 저장된 탭 묶음에서도 표를 활성 탭으로 선택한다. 단독 화면에서는 초점을 옮기고 쌓기 모드에서 그 줄을 표시한다(화면 맞춤에서는 스크롤하지 않는다). 움직임 줄이기가 켜져 있으면 즉시 스크롤한다. 링크·저장된 뷰·새로고침으로 열릴 때는 초점과 스크롤을 옮기지 않는다. 원본 표에는 전체 조회 기간을 표시한다. 오른쪽에 가려진 열이 있으면 행 동작 열 앞에 화살표를 표시한다.
  - 연결 패널을 쌓을 때 원본 표가 열려 있으면 기본 줄 높이는 위쪽 445px, 추세 295px, 원본 표 570px이다. 표가 닫혀 있으면 위쪽 680px, 추세 400px이다. 기본 높이는 새 줄을 정할 때 쓰고, 표를 열고 닫아도 기존 분석·추세 줄의 사용자 높이를 유지한다.
  - 추세는 «겹쳐 보기»로 시작한다. 플롯을 끌어서 구간을 고르고 끝점을 조절하거나 구간을 옮긴다. 두 보기에서 도구 줄은 보기 전환, 패널 설정, 날짜 범위와 지우기, 나머지 도구 순이다. 답 패널 한 줄에 링크 아이콘, «전체 기간» 또는 «선택 구간», Module·Motion, 설비 수와 건수를 표시한다. 추세의 «이 패널만» 조건과 Module 시간 설정은 답 패널에 적용되지 않으며, 조회 기준이 다르면 답 패널의 한 줄 설명을 가리키거나 화면 읽기 도구로 읽을 때 «조회 조건 · 동작 시간»을 함께 제공한다.
  - 4단계 Motion 추세의 두 보기에서 날짜 범위 뒤 «다음 분석»에 «구간 분포»의 연결 상태를 표시한다. 처음에는 연결되어 선택 구간을 따른다. 연결을 해제하면 구간 분포는 기존 조회 조건의 전체 기간을 표시하며, 추세의 구간을 옮기거나 지워도 전체 기간을 유지한다. 다시 연결하면 현재 추세 구간을 따른다. 설비별 평균과 설비 목록은 계속 추세 구간을 따른다. 주소와 저장된 메뉴 뷰는 연결 해제를 `distributionLink=detached`로 기록한다. 이 값이 없으면 연결된 상태로 연다. 추세 구간과 지점 선택은 각자의 상태를 따른다. 적용된 조회 조건이 달라지거나 드릴·판정·날짜 선택이 바뀌면 연결 상태를 초기화한다. 소유자 선택 B(2026-12-16), 주소·저장된 뷰 적용 승인(2026-12-17, #4061).
  - 4단계의 설비 상세에 데이터가 있으면 머리말에 «합성 데이터 · 조회 기간 전체»를 표시한다. 추세에서 구간을 골라도 상세의 기간은 전체 조회 기간이다.
  - 직접 선택은 화면에만 남고 기존 Brush 출력은 지운다. 더보기의 Brush·시작/끝·빠른 구간은 URL 출력과 답 패널을 함께 갱신한다. 같은 URL을 열면 추세 조회가 돌려준 날짜로 구간을 복원한다. 추세 조회가 실패하거나 구간을 해석할 날짜가 없으면 세 답에 전체 기간 결과를 표시한다. 직접 선택은 현재 추세에 그릴 수 없는 Brush 출력도 지운다. 답 조회의 로딩·오류·상한 상태는 세 답 패널 안에서 표시한다.
  - 이유: 깊이마다 질문이 다르고, 사용자가 고른 패널은 다음 단계에도 남아야 한다.
  - 제안: 고문 결정(소유자 위임) #2391, [ADR-0165](../../../../docs/adr/0165-workspace-per-step-panels-add-and-pin.md)
- **S5** 단계마다 배치를 따로 저장한다(단계별 `persistKey`·`presets`).
  - 이유: 새 prop 없이 단계마다 다른 패널을 둔다.
  - 제안: [ADR-0165](../../../../docs/adr/0165-workspace-per-step-panels-add-and-pin.md) 결정 1
  - superseded by S6 — 드릴마다 작업 영역이 다시 마운트되어 반짝이고 접은 계층·크기가 풀렸다(#3356).
- **S6** 드릴 깊이를 넘어 배치 하나(`hw-time-v2`)를 쓰고 작업 영역은 마운트된 채 남는다. 이전 단계 차트와 4단계 추세(아래 40%)는 단계에 따라 나타난다. 구간 분석에 들어오거나 나갈 때 사용자가 배치를 편집하지 않은 작업 영역은 해당 단계의 기본 배치를 따른다. 사용자 배치의 기존 묶음은 유지하고 세 답 패널을 각각 드러나는 묶음에 추가한다. 옛 단계별 저장 배치는 읽지 않는다.
  - 이유: 사용자가 바꾼 접힘·숨김·크기가 드릴을 넘어 남아야 한다. 따로 편집된 네 기록은 하나를 고를 근거가 없다.
  - 제안: PR #3367 Decisions (#3356)
- **S7** 작업 영역은 화면 맞춤(`fit`)으로 시작한다. 저장한 배치가 없는 4단계에서 원본 표가 열려 있으면 쌓기(`stack`)로 시작한다.
  - 이유: 계층·이전·현재 차트가 한 화면 높이 안에서 함께 보이는 배치다.
  - 제안: 역채움, `menus/mars/hw-time/src/pages/analysis/AnalysisWorkspace.tsx` `declaredWorkspace()` 선언의 `mode`; 플랫폼 기본은 쌓기([ADR-0130](../../../../docs/adr/0130-workspace-stack-default-and-declared-stack-layout.md))

### 깊이 1 — 대상만 고름

- **S8** 현재 차트는 설비별 Module 타입 평균이고 계층이 왼쪽 20%를 쓴다. 이전 단계 차트는 없다.
  - 이유: 어느 타입으로 들어갈지 고른다(Q2).
  - 제안: 역채움, `menus/mars/hw-time/src/pages/analysis/AnalysisWorkspace.tsx` 단계 형태의 `declaredWorkspace()` 선언(`form: 'classic'`)

### 깊이 2 — Module 타입

- **S9** 이전 단계 차트(왼쪽 34%)와 현재 차트 «<타입> · 설비–Module별 Motion». 막대 옵션 «묶음»(설비 › Module 또는 Module › 설비)을 연다.
  - 이유: 타입 안의 설비 × Module을 Motion 구성으로 비교한다(Q2, Q3).
  - 제안: 역채움, S8과 같은 선언, `menus/mars/hw-time/src/pages/analysis/stepped.ts` `workspaceOptions`

### 깊이 3 — Motion

- **S10** 현재 차트는 «<타입> · <Motion> · 설비–Module별»이고, «일별» 기준이면 설비 × 일 히트맵이다.
  - 이유: 한 Motion을 설비–Module 또는 날짜로 나눠 본다(Q4, Q5).
  - 제안: 역채움, P8

### 깊이 4 — Module

- **S11** 현재 차트 «<Module> · <Motion> · 설비별»과 아래 줄 HTM 추세(40%). «묶음» 옵션은 숨긴다. 더블클릭 드릴은 없다.
  - 이유: 마지막 단계는 설비별 이탈과 그 시간 변화를 본다(Q4, Q5).
  - 제안: 역채움, S4·P7

### 설비별 실행 시간 비교

Motion 막대 하나를 고르면 «다음 분석»의 «다른 설비와 비교»를 쓸 수 있다. 지점 메뉴에서 같은 동작을 실행하면 메뉴를 연 막대를 기준으로 비교한다.
비교 탭은 막대의 설비, Module, Motion, 값과 전체 조회 기간을 담는다. 같은 Module 타입·Module·Motion의 실행을 현재 조회 조건으로 읽고, 설비별로 묶어 공통 시간 축에 그린다. 출처 설비는 색으로, 막대 값은 기준선으로 표시한다. 서버의 설비 수 한도와 실행 표본을 따르며 표시한 실행 수를 알려 준다.
탭을 바꿔 이전 비교로 돌아갈 수 있다. 구간 분포와 설비 선택 칩을 열어 둔 상태에서 현재 단계의 막대를 골라도 발행된 설비 선택은 유지된다. 발행된 선택이 없으면 첫 막대가 설비 선택을 발행한다. 비교는 기존 작업 영역 아래에 펼치며 자동으로 스크롤하지 않는다.

주소와 저장된 메뉴 뷰는 열린 순서대로 `compareSource`를 반복하고 활성 탭을 `compareActive`로 기록한다. 두 키에는 설비·Module 타입·Module·Motion 식별자만 들어간다. 복원할 때 현재 Scope와 조회 조건에 맞는 관측값에서 기준선을 구한다. 열 수 없는 탭은 건너뛰고 활성 탭을 열 수 없으면 첫 유효한 탭을 선택한다. 비교 키가 없는 주소나 저장된 메뉴 뷰는 비교 탭을 열지 않는다. 조회 조건을 새로 적용하면 비교 탭을 닫는다.

### 겹침 표면과 돌아가는 길

- **S12** 원본 표 행 상세 서랍에서 열 행은 `focus`가 정한다. 패널 설명(레시피)과 패널 설정은 화면 상태다. 저장 뷰를 열면 둘 다 닫히며, 조건과 패널이 지금과 같은 뷰나 이미 열린 뷰를 열 때도 같다. 막대 옵션은 숨김 page 키다.
  - 공유 주소는 일별 드릴과 추가 패널의 설비 × 날짜 히트맵, 설비 × Module 히트맵, 실행 산점도, 판정 도넛, 파레토의 선택 강조와 요약을 복원한다. 주소가 가리킨 기본 패널이 열려 있지 않으면 해당 패널을 연다. 현재 데이터에서 선택 대상을 찾을 수 없으면 선택 없이 연다.
  - 관측이 없는 설비 × Module 조합은 공유 선택 대상에서 빠진다. 한도를 넘는 주소는 선택 없이 열고 한도를 안내한다. 고정된 패널을 삭제하면 고정과 강조를 한 번에 지워 뒤로가기로 둘 다 복원한다.
  - 현재·이전 단계 막대와 추가 Module별 Motion 막대, 실행 추세 겹쳐 보기와 일별 판정 수, 행 상세의 구성 막대와 일별 추세도 지점과 구간 강조를 복원한다. 지점은 시리즈와 X값을 함께 비교한다. 같은 지점을 다시 고르거나 이미 비어 있는 강조를 지울 때는 주소를 갱신하지 않는다. 겹쳐 보기에서 유효한 강조를 열 때는 해당 차트를 표시한다. 추세 패널을 삭제하면 그 패널에서 열었던 모든 대상의 겹쳐 보기와 일별 판정 수 강조, 발행한 구간과 고정을 함께 지운다.
  - 차트 강조 복원은 다른 패널의 조회를 바꾸지 않는다. 날짜 적용, 판정 적용, 상세 열기는 각각 기존 동작을 따른다. 차트의 표 보기와 최대화는 화면 상태다. 설비별 집계 표는 기존 `sort` 키를 사용한다. 사용자 정의 차트의 정의는 공유 주소에 싣지 않는다.
  - 회차 원본 보기, 그 표의 정렬과 페이지는 화면 상태다. 기존 `trendRange`와 분포 연결 키(`distributionLink`)를 사용한다. 뒤로·앞으로, 저장된 뷰와 링크는 도착한 page 키 그대로 열며, 이전 화면의 구간을 가져오거나 도착한 구간을 지우지 않는다. 이동 때 구간을 지웠다는 안내는 그 이동에서만 표시한다. 추세에서 구간을 끄는 동안에는 집계로 미리 보고, 손을 떼어 구간을 확정한 뒤 회차 원본을 조회한다.
  - 이유: 링크로 다시 열 것은 URL에, 잠깐 여는 것은 화면에 둔다. 회차 원본 보기는 #4390 소유자 결정 B다(«추천», 2026-12-19).
  - 제안: 역채움, `menus/mars/hw-time/src/index.ts` `hiddenPageKeys`
- **S13** 돌아가는 길은 드릴 page 키다: 경로·계층 이름·브라우저 뒤로가 한 단계씩 올라간다. Context를 바꾸면 선언된 `contextResetKeys`가 드릴과 강조를 지운다.
  - 뒤로 이동해 같은 드릴의 다른 Context를 복원할 때 경로 칩이 계속 표시되면 그 칩의 포커스를 유지한다.
  - 이유: 링크를 공유하면 같은 단계가 열린다.
  - 제안: 역채움, `contextResetKeys`, [layout §12.7](../../../../docs/contract/layout.md)
- **S14** 저장된 뷰는 `SAVED_VIEW_SUPPORT`가 허용한 Context 키 여섯과 page 키를 싣는다. URL에 있는 `page`, `focus`, 분석 선택 출력 `motionEquipment`, `trendRange`와 차트 강조 키(`markFrame` 포함)는 저장 목록에서 빠진다. 저장된 뷰 적용과 미리보기를 포함해 Context나 드릴을 바꾸면 차트 강조를 지운다.
  - 이유: 저장된 뷰는 메뉴가 저장용으로 선언한 적용 상태만 다시 연다.
  - 제안: 역채움, `SAVED_VIEW_SUPPORT`, [Kernel §21](../../../../docs/contract/kernel/21-00-saved-view-contract.md#21-saved-view-contract)

## 5. 선언과 뼈대

- **D15** mock은 적용된 Scope·Condition·Selection이 가리킨 마스터 설비 ID를 행으로 쓰고(응답당 24대, 마스터 순서), 값은 그 설비의 사업장 안 순번을 씨앗으로 만든다. 개요 모집단이 64대를 넘으면 `too_large`다.
  - 이유: 보인 행을 그대로 설비 조건으로 쓸 수 있고, 모집단을 좁혀도 같은 설비는 같은 값이다(#2868).
  - 제안: 역채움, `menus/mars/hw-time/src/mock/syntheticEquipment.ts`
- 결과: `menus/mars/hw-time/src/index.ts`, `menus/mars/hw-time/src/endpoints.ts`, `menus/mars/hw-time/src/panels.ts`, `menus/mars/hw-time/src/mock/hwTime.ts`

## 6. 조립

- 결과: 한 화면 연결 패널 PR #2350, 한 배치 드릴과 더블클릭 드릴 PR #3367
- 결과: `menus/mars/hw-time/src/pages/analysis/SteppedWorkspace.test.tsx`(드릴 중 계층 접힘과 작업 영역 마운트 유지)

## 7. 모양 마무리

- **S15** 막대 툴팁은 마우스를 올린 조각 하나만 보인다(`tooltipMode="item"`).
  - 이유: 조각 하나의 값을 본다.
  - 소유자: «마우스 오버한 해당 조각에대한거만 궁금하니까» (2026-11-30, #3363)
- **S16** 조각이 하나도 없는 줄은 남기지 않고 빼며 «값 없는 줄 N개 숨김»으로 알린다.
  - 이유: 빈 줄이 비교를 방해한다.
  - 소유자: «줄남기지말고 아무 조각없으면» (2026-11-30, #3364)
- 결과: `menus/mars/hw-time/src/pages/analysis/__tests__/BarsChartOptions.test.tsx`

## 부록. 게시 후 URL 항목

- **S17** 옛 id `hw-time-steps`·`hw-time-compare`·`hw-time-overview`·`hw-time-table`은 앱 조립에서 `hw-time`의 은퇴 id로 선언한다. 옛 주소는 Context와 page 상태를 보존해 바꿔 열고, 옛 `?view=`는 무시한다.
  - 이유: 저장된 보드 칸·즐겨찾기·최근 방문이 한 화면을 연다.
  - 제안: #2330, [ADR-0078](../../../../docs/adr/0078-hw-time-layout-recipes.md), `apps/platform-web/src/menus.ts` `RETIRED_MENUS`
- **S18** 옛 단계별 배치 키(`hw-time-s1-v1`…`hw-time-s4-v1`)는 읽지 않고 지우지도 않는다. 저장된 뷰 스키마는 버전 1이다.
  - 이유: S6.
  - 제안: PR #3367 Decisions
