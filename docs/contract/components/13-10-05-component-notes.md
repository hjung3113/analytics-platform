##### 플랫폼 컴포넌트별 비고

예:

- GlobalContextBar (`@ap/shell`)
- PlatformPage (페이지 머리·슬롯, §8. 별도 PageHeader 컴포넌트는 없다)
- PageFilterBar
- DataTrustIndicator
- AnalysisChartFrame. `analysisSelectionOutput?: { panelId; key } | null`로 범위와 값 묶음을 메뉴 URL에 연결하며, `null`은 출력을 중단한다. `nextAnalysis?: boolean`으로 «다음 분석» 행을 켜고, 여러 차트가 있는 패널에서는 `nextAnalysisTarget?: HTMLElement | null`로 패널 하단에 배치할 수 있다. [출력 선언과 키보드 동작은 §16](../chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175)을 따른다. 출처 강조 `highlightedValues?: readonly string[]`의 그리기 규칙도 [§16](../chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175)이 소유한다.
- OrderedIntervalTrack (순서 축 구간·점의 범용 트랙, 선언·상태·성능 경계는 아래, 상호작용은 [§16](../chart/16-09-orderedintervaltrack.md#orderedintervaltrack-순서-트랙-decided-adr-0121))
- AnalysisChart (heatmap·donut·scatter·boxPlot·pareto·topNBar·histogram·sankey의 데이터·표·CSV 프레임, 종류별 로컬 선택, [§16](../chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract), [ADR-0058](../../adr/0058-analysis-chart-spec-union.md))
- SmallMultiplesGrid (공유 축으로 시계열을 비교하는 스크롤 격자, [§16](../chart/16-06-smallmultiplesgrid.md#작은-다중-차트-smallmultiplesgrid))
- LegendTree (계층 범례의 보이기·단일 현재 항목 또는 드릴 현재 단계(`onDrill`·`currentId`·`drillOnly`·`canDrill`, 보이기와 분리)·키보드 행 이동, [§16](../chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract), [ADR-0057](../../adr/0057-legend-tree-arrow-key-row-navigation.md))
- PlatformDataTable
- DetailDrawer
- GroupedSelectionList (`@ap/ui`, 분류된 체크박스·radio 선택과 검색·다중 선택 프리셋, 아래 계약)
- AuditTimeline
- QueryView / OutcomeView / StateMessage (응답 상태, EmptyState 역할), PlatformPage-provided shared outcome scope / banner (§19)
- `RecoverButton.primary?: boolean`은 공유 조회 복구에서 한 동작을 기본 버튼으로 강조한다. 생략하면 보조 버튼이다. `AccessRequestEntry.emphasis?: 'primary'`는 같은 강조를 신청 동작에 적용한다. `size="field"`는 필드 안의 기존 버튼을 쓴다.
- `PlatformPageBodyBoundary`는 호스트가 마운트된 `PlatformPage`의 본문을 감싸는 Context다. 본문을 받아 렌더할 노드를 돌려준다. 셸은 여기서 오류를 받아 머리와 조회 조건을 유지한다([Kernel §4](../kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities)). 제공하지 않으면 페이지가 본문을 직접 렌더한다.
- StatCard / Panel (icon chip 팔레트와 deprecated 값의 이전 규칙: [DESIGN — KPI tiles](../../../packages/sdk/components/src/archetypes/DESIGN.md#kpi-tiles-and-supporting-copy))
  `StatCard`는 `secondary`를 `value`와 `unit` 사이에 표시하므로 `secondary`에 같은 단위를 넣으면 화면에 두 번 나온다.
  모든 타일에서 `value`·`secondary`·`unit`은 들어가는 폭에서 기본 글자 크기를 유지하며, 폭이 부족하면 항목 사이에서 줄을 바꾼다. 항목 하나가 줄 전체보다 넓으면 그 항목만 한 줄에 들어갈 때까지 글자를 줄인다. 글자 크기는 0.75rem(기본 설정에서 12px)까지 줄이며, 그 크기에서도 들어가지 않는 긴 내용은 줄을 바꿔 전부 표시한다.
  타일 폭이 바뀌면 그 폭으로 화면에 표시되는 첫 프레임부터 글자 크기와 줄바꿈을 적용한다.
  컴팩트 타일(`comparison`·`trend`가 있거나 아이콘이 없는 `StatCard`)에서는 값과 단위가 한 묶음을 이루고, 비교 칩이 함께 들어가지 않으면 아래 줄로 내려간다. 숫자나 칩이 내려오면 내용에 맞춰 타일이 커지고, 같은 격자 행의 이웃 타일이 같이 늘어난다. 비교 칩 하나가 한 줄 전체보다 넓을 때만 칩의 변화량이 말줄임된다.
  - `comparison`은 `delta`와 둘 중 하나를 쓴다. 플랫폼 셸 밖에서 `comparison`을 쓰는 카드는 `@ap/kernel`의 `I18nProvider`로 감싼다. `current`·`previous`에 숫자나 `null`을 넘긴다. `kind`는 값 옆 알약에 이전 값(`value`), 절대 변화량(`absolute`), 상대 변화율(`percent`) 중 무엇을 표시할지 정한다. 메뉴가 `formatValue`로 이전 값을, `formatChange`로 부호 없는 절대 변화량을 단위와 함께 표기한다. 상대 변화율은 현재 값과 이전 값의 차이를 이전 값의 절댓값으로 나눈 뒤 백분율로 표시한다. 이전 값이 0이거나 계산한 백분율을 유한한 수로 표현할 수 없으면 절대 변화량을 표시한다. 비교에 필요한 값이 `null`·`NaN`·`±Infinity`이거나 차이가 유한하지 않으면 알약에 «—»를 표시한다. 비교 줄의 문구는 «이전 {값} · 전기 대비»이다. 폭이 부족하면 비교 줄을 줄바꿈하고, 전체 문구를 툴팁(`title`)에도 남긴다. `value`에서 알약에 «이전 {값}»을 표시할 때는 화살표와 비교 줄을 생략한다.
  - 좋은 방향은 `good: 'up' | 'down'`으로 선언한다. 생략하면 알약 색은 중립이다. 변화량의 절댓값이 `noChangeBand`(지표의 단위) 이하면 중립색 알약에 «변화 없음»을 표시한다. 양수 범위에 `formatNoChangeBand`를 넘기면 같은 알약에 «±{범위} 이내»를 함께 표시한다. 포매터는 부호 없는 범위와 단위를 표기한다.
    양수 범위의 경계는 관측값과 범위 크기에 따른 부동소수점 오차를 허용한다. 범위를 생략하거나 음수·비유한 값을 넘기면 0으로 처리한다. 범위를 벗어난 변화는 `absolute`·`percent`에서 화살표로 표시하고, 모든 `kind`에서 접근성 텍스트로 «증가» 또는 «감소»를 알린다. 좋은 방향을 선언한 카드는 성공·위험 색과 «좋아짐» 또는 «나빠짐» 접근성 텍스트도 쓴다. 알약 폭이 부족하면 숫자만 말줄임한다.
  - `trend`는 오른쪽에 80×28 추세선을 그리는 읽기 전용 숫자 배열이다. `null`에서 선이 끊기며 마지막 관측값을 점으로 표시한다. 관측값이 없으면 선을 그리지 않는다. 추세선은 보조 시각 요소(`aria-hidden`)이므로 메뉴는 추세선이 전달하는 정보를 텍스트로도 제공한다.
  - `comparison`·`trend`를 사용하거나 `icon`을 생략하면 최소 높이가 정해진 카드(104px, `footnote`가 있으면 120px)를 쓴다. 비교 칩이 값 아래 줄로 내려오면 카드가 그만큼 커진다. `icon`을 생략하면 아이콘 칸을 그리지 않는다. 기준·분모 `caption`은 한 줄에 남기고 넘치는 부분은 말줄임한다. 서식은 한 줄 인라인만 허용한다. 텍스트는 전체 내용을 `title`에 표시하며, 서식 있는 `caption`은 메뉴가 `captionTitle`로 전체 문구를 제공한다. `onClick`을 넘기면 버튼이 되고, 선택 상태(`active`)는 `accent-primary` 색의 1.5px 안쪽 선으로 표시한다.
- DrillPath / DrillLayout (드릴다운 경로 바, 대안 기준 표시, 복구 안내와 단계 본문, [§12.7](../layout/12-07-drilldown-layout.md#127-드릴다운-레이아웃-decided-adr-0025)). The right end of the path row is the slot for a nested workspace's top-collapsed chips ([edge collapse, peek and float](13-04-panelworkspace-edge-collapse-peek-float.md#panelworkspace-edge-collapse-peek-and-float)); a `DrillLayout` without such chips draws as before.
- Inspector (분석 화면 보조 섹션을 한 번 선언해 `stack`·`rail` 두 형태로 보인다, [ADR-0080](../../adr/0080-inspector-forms.md))
- HeaderOverflowItem (`@ap/components`, 페이지 머리 `⋯` 메뉴의 항목 한 줄. `allowed: false`면 숨기지 않고 비활성 + `reason`을 보인다. 셸 슬롯 `analysisActions`의 `Actions`가 이것으로 항목을 그린다, [layout.md](../layout.md) 슬롯, §22)
- ReturnLink (다른 메뉴에서 출발 화면으로 돌아가는 버튼, §22)
- FloatingWindow (`@ap/components`, 도메인을 모르는 비모달 창 틀 — 배경 차단막·포커스 가두기·외부 클릭 닫기 없음, 제목줄 끌기·8방향 핸들·방향키(Alt=크기)·`⋯` 메뉴(위치 5·크기 3)의 같은 결과, 호출자가 준 `area` 안에서만 그리고 `mode`(`window`/`fill`/`off`)가 바뀌어도 children은 재마운트되지 않는다. 창으로 못 그리는 폭은 `fitsArea`로 판정해 호출자가 `fill`을 고른다)
  - `FloatingWindow`는 `minSize`를 생략하면 기본 최소 크기 640×420px(`FLOATING_MIN_SIZE`)를 사용하며, `window` 모드에서 최소보다 작은 폭이나 높이는 각각 `area`가 허용하는 만큼 그 최소값까지 키워 그린다(`fill`은 영역 전체, `off`는 창 크기를 쓰지 않는다).
  - `window`와 `fill`은 제목과 호출자의 `actions`를 같은 제목줄에 그린다. 이동·크기 조절·위치 메뉴는 `window`에서만 제공한다. `off`는 제목줄을 그리지 않는다.
  - 이동·크기 조절 중 Escape는 끌기를 취소하고 원래 크기와 위치로 돌아간다.
  - `allowOverflow`는 붙어 있는 드롭다운 같은 창 안쪽 표면이 창 가장자리 밖으로 뻗어 나갈 때만 켠다(기본 `false`). 이 경우에도 크기 조절 띠는 창 안쪽 표면보다 위에서 포인터 입력을 받으며, 호출자는 실제 `area` 안에서 모든 조작이 닿도록 높이를 나누고 부족하면 본문 스크롤로 받는다.
- VirtualList (`@ap/components`, 기본 행 높이 `rowHeight`의 가상 스크롤 목록).
  - `scrollParentRef`를 넘기면 목록 앞뒤의 내용과 스크롤 영역을 공유한다. 행의 `start`는 목록 안에서의 위치다.
  - 위아래 여백은 CSS 클래스 대신 `padding` prop으로 넘겨 가상화기의 `paddingStart`/`paddingEnd`에 반영한다.
  - 호출자는 `renderItem`이 받은 `start`·`size`로 각 행을 배치하고, `listbox`/`option` 같은 역할과 키보드 처리는 호출자가 소유한다. `pinnedIndex`에 지정한 활성 행은 스크롤 범위 밖에서도 DOM에 유지된다.
  - 높이가 다른 행이 섞이면 `getRowHeight`에 메모한 크기 함수를 넘긴다. 행을 그룹으로 감쌀 때는 `renderItems`가 받은 현재 렌더링 범위와 `renderItem`을 쓴다. 그룹 안에서 행을 배치할 때는 목록 기준 `start`에서 그룹의 시작 위치를 뺀다.

