# Page Archetypes design rules

[Shared platform design](../../../../../DESIGN.md)

## Layout and analysis composition

페이지 제목은 화면 제목 역할로 표시해 50px 헤더 안에서 위계를 구분한다. 최상위 카드와 분석 패널은 `elevation-panel`(`shadow-sm`)로 캔버스와 분리하며, 카드·상세 표면(`surface-card`·`surface-detail`)이나 도킹 패널 안에서는 그림자를 겹치지 않는다. 캔버스 띠는 카드 밖에서 캔버스 표면 위에 놓인 가로 컨트롤 줄(조회·Context 막대, 도구줄)이다. 띠 소유자가 자기 요소에 `data-canvas-band`를 단다(셸의 Context·조회 막대, 페이지·보드 머리, 목록 도구줄, 리치 에디터 도구줄, 화면이 직접 그린 도구줄: 설문 빌더·결과 머리, 모델 프로필 섹션 이동). 카드 안 캔버스색 우물, sticky 아래 줄, 페이지 셸처럼 띠가 아닌 캔버스색 영역은 표식이 없어 그 안 컨트롤이 제 면을 유지한다. 캔버스 띠 위의 컨트롤은 `on-canvas-band:` variant로 띠의 표면색을 따른다. 도킹 패널 사이 간격은 캔버스 표면색을 쓴다.<a name="rule-panel-elevation"></a><!-- cite: 최상위 카드와 분석 패널은 `elevation-panel` -->

정보 밀도는 장식 여백보다 우선한다. 정확한 비교는 표, 변화·분포는 차트, 요약은 KPI로 나눈다. 카드마다 동일한 시각 강도를 주는 card soup를 피하고 공유 surface/border로 계층을 만든다.<a name="rule-composition-hierarchy"></a><!-- cite: 카드마다 동일한 시각 강도를 주는 card soup를 피하고 --><a name="rule-composition-chart-use"></a><!-- cite: 변화·분포는 차트 -->

[Shared primitive appearance](../../../../../DESIGN.md#shared-primitive-appearance)

- 분석 레이아웃은 KPI 띠 위에 보조 글꼴의 얇은 제목·접기 머리 줄을 두며, “접힌 항목” 줄과 작은 보조 칩은 펼쳐진 카드보다 낮은 시각 위계를 쓴다(ADR-0022).
- 드릴다운 경로 바(`DrillPath`)는 본문 맨 위의 `text-xs` 칩 줄이다. 앞 단계 칩은 `text-secondary`에 hover 때 `surface-sunken`, 현재 단계 칩만 `accent-primary-soft` 바탕에 `font-medium`이고, 칩 사이는 `text-muted` ChevronRight 아이콘이다. 형제 바꾸기 ▾와 행 끝 들어가기 버튼은 24px 아이콘 버튼이다. 메뉴 위치 breadcrumb·복귀 버튼(secondary `sm`)과 모양을 섞지 않는다(06 §12.7, ADR-0025).

### Page header overflow

- 50px 한 줄 머리는 자기 폭이 좁아지면 설명 → 제목 말줄임 → Data Trust 문제명 → 로직 버전 혼재 배지 → 잠정 배지 순으로 필요한 만큼 접는다. 설명은 정보 아이콘 툴팁에 남긴다. 제목은 최소 폭을 지키고 전체 이름을 툴팁과 `title`에 남긴다. Scope 칩은 설명이 접힐 때까지 전체 이름을 지킨다. 자리가 없는 이동 경로는 화살표까지 숨긴다.<a name="rule-page-title-tooltip"></a><!-- cite: 제목은 최소 폭을 지키고 전체 이름을 툴팁과 `title`에 남긴다. -->
- 문제명이 접히면 주황색 경고 삼각형을 남긴다. 확인된 문제가 없고 배지가 하나라도 접히면 회색 데이터베이스 아이콘에 작은 주황색 점을 붙인다. 접힌 글은 버튼의 접근 가능한 이름과 `title`, 상세 팝오버에서 읽을 수 있다.
- 주 동작은 같은 크기로 남기고 보조 동작은 있을 때만 ⋯ 메뉴에 둔다. 폭이 다시 늘면 접힌 단계는 역순으로 돌아온다. 경계보다 여유가 생긴 뒤 펼쳐 접고 펼치기를 반복하지 않게 한다. 모든 단계를 접어도 자리가 모자랄 때만 머리가 가로로 스크롤된다. 1280px 이상에서 상세 패널을 열어도 가로 스크롤 없이 주 동작을 쓸 수 있다. 더 좁아져 스크롤이 생기면 Tab 포커스로 머리 안의 동작에 닿을 수 있고 스크롤바도 표시한다. [ADR-0035](../../../../../docs/adr/0035-page-header-yield-order.md)<a name="rule-page-header-actions"></a><!-- cite: 주 동작은 같은 크기로 남기고 보조 동작은 있을 때만 ⋯ 메뉴에 둔다. -->

### Wide layout and dock panels

| token | 역할·사용 | 값 출처 |
| --- | --- | --- |
| `breakpoint-wide` | 넓은 분석 grid를 전환하는 `wide:` 기준 | [Wide breakpoint](../../../ui/src/styles/index.css) |

- 도크 패널 영역(패널 작업 영역·탭 도크의 묶음)은 `radius-xl`(12px) 모서리와 8px 간격을 쓴다. 다른 카드·입력의 반경은 그대로다(#4044, [도크 계약](../../../../../docs/contract/layout/12-08-toolbar-and-panel-removal.md)).

### Compact analysis — Decided (#1141)

Opt-in page density and embedded chart/table chrome follow [06 §12](../../../../../docs/contract/layout/12-00-page-archetypes.md#12-canonical-page-archetypes). Every page defaults to compact density; developers can declare `density="comfortable"` explicitly (owner 2026-11-01, #1217). This changes spacing only: table rows, fonts, controls and page headers keep their existing sizes. Gentle bar emphasis follows [06 §16](../../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract); native center/edge Dock previews follow [Side Screen §7](../../../../../docs/contract/layout/07-side-screen.md#옆-화면이-있을-때-decided-adr-0190). [ADR-0103](../../../../../docs/adr/0103-compact-analysis-and-snap-dock.md) records the composition boundary. Embedded chrome (no border/radius/outer padding) follows the container — panel or side screen — at any density, so a panel or side screen shows one border ([#1166](../../../../../docs/adr/0103-compact-analysis-and-snap-dock.md)). The page-level rows above the content (context extension, return row) use the same 16px inset as the content. In compact: the collapsed QueryBar row insets 16px so `조회 조건` lines up with the content's left edge (comfortable 12px); `StatCard` uses 12px inner padding and an 8px icon–body gap (comfortable 16px/12px; number sizes unchanged); sibling panels on a page are 12px apart; the same-context `갱신 중` label of a query view sits inside the view's top-right corner on a compact page (above the view it would fall in the previous panel). A table's result line wraps the count and Data Trust button within the band, including confirmed problem text and provisional or mixed-version badges. The chart footer shows the same button and badges, with source, updated time and coverage inside the popover; a right- or left-pinned column keeps an opaque surface and a 20px fade on its inner edge while the row area overflows and is not scrolled to that end, so a half-clipped column does not read as cut text.

### Dashboard composition and focal point

플랫폼 Overview/Analysis Workspace의 시각 패턴은 [06 §12](../../../../../docs/contract/layout/12-00-page-archetypes.md#12-canonical-page-archetypes)를 소비한다. 요약 → 주요 분석 → 예외 → 상세 근거로 읽을 수 있어야 한다. KPI는 5–6개 이하로 제한하고 모든 tile을 hero 크기로 만들지 않는다. 주요 과제 하나에 넓이·순서·제목의 우선순위를 준다.

넓은 화면은 비교 패널을 나란히 두고 좁은 desktop은 column 수를 줄이거나 보조 패널을 접근 가능한 drawer로 옮긴다(06 §25 Candidate). pipeline 순서는 유지하고 필요하면 영역 안에서 가로 스크롤한다. 표 글자를 줄여 맞추지 않는다. 지원·캡처 범위는 루트 [AGENTS.md의 데스크톱 캡처·시각 QA 범위](../../../../../AGENTS.md#verification)를 따른다.

### KPI tiles and supporting copy

- icon·label·값·단위·기준이 있는 delta·보조 caption으로 구성한다. 한 tile에 무관한 두 primary 값을 쌓지 않는다.<a name="rule-kpi-tile-content"></a><!-- cite: icon·label·값·단위·기준이 있는 delta·보조 caption으로 구성한다 --><a name="rule-kpi-primary-value"></a><!-- cite: 한 tile에 무관한 두 primary 값을 쌓지 않는다 -->
- `StatCard`의 icon chip은 `blue`(`icon-blue-soft`)·`teal`(`icon-teal-soft`) 두 가지이며 연결된 현재 지표의 차트 색과 맞춘다. `purple`·`amber`는 deprecated 값으로 한 릴리스 동안 각각 `teal`·`blue`와 같은 클래스로 표시한다. 메뉴는 다음 SDK minor 전에 이전한다.
- primary 값은 `t-stat`, 보조 값은 `t-stat-2`; 숫자는 tabular, 단위는 덜 강조하되 읽을 수 있게 한다. delta는 비교 기간·분모를 함께 설명하고 증가 자체를 성공으로 판단하지 않는다.
- 값 → 원천 표/상세로 추적할 수 있어야 한다. 갱신 시각·coverage·정의 버전은 DataTrust 계약과 함께 표시한다. unknown을 0 또는 0%로 만들지 않는다.<a name="rule-kpi-unknown"></a><!-- cite: unknown을 0 또는 0%로 만들지 않는다 -->
- 보조 문구는 현재 조건과 다음 행동을 짧게 설명한다. sunken/hover/selected의 필수 문구는 secondary, 의미 문구는 공유 `text-text-*-label` 쌍을 사용한다. screenshot의 Live 표시는 실제 feed의 근거가 있을 때만 쓴다.

| 플랫폼 token | 역할·사용 시점 |
| --- | --- |
| `icon-blue-soft` / `icon-teal-soft` | KPI·분석 범주 icon chip 배경; navigation 그룹에는 채운 chip을 만들지 않음 |

[Icon chip colors](../../../ui/src/styles/platform-tokens.css)
