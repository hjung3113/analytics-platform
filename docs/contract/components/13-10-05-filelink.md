#### FileLink (#3807)

호출자가 `id`, `name`과 선택 `deleted`를 넘긴다. 활성 파일은 보조 기술에서 숨긴 파일 아이콘과 이름을 표시하고, 어댑터의 `fileDownloadHref(id)`가 URL을 주면 이름을 내려받기 링크로 표시한다. URL을 얻을 수 없으면 이름을 평문으로 표시한다. `deleted` 값이 참이면 id와 이름을 생략할 수 있으며 «삭제된 파일»/«Deleted file»만 표시한다.

`AnalysisSelectionChipZone` (`@ap/components`, #2733)은 현재 화면의 [분석 선택 모델](../chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175-2732)을 읽어 차원·값과 출력 패널 이름을 표시한다. 패널 이름에 미해결 치환자가 있으면 칩 라벨을 접근성 이름으로 쓰고 툴팁을 생략한다. 값이 가용하지 않으면 «해당 없음»을 붙인다. 수신 전용 키를 읽는 조회·표시 패널이 하나도 없으면 Kernel이 `applied: false`를 반환한다(#2876). 이때 칩에 같은 흐린 스타일과 «적용 안 됨»을 적용하고, 접근성 설명으로 화면이 이 선택을 조회에 쓰지 않는다고 안내한다. `applied`가 생략되면 적용된 것으로 본다. 칩 본문은 편집 팝오버를 열고, «적용»은 해당 선택의 값 묶음이나 범위를 바꾼다. 칩의 ×는 해당 선택을, «모두 지우기»는 분석 선택 전체를 지운다. 접힌 줄 배치는 [Layout §12.2](../layout/12-02-analysis-workspace.md#122-analysis-workspace)를 따른다.

칩의 ⋯는 선택의 동작과 «지우기»를 제공한다(#2734). Tab으로 이동하고 Enter·Space·아래쪽 화살표로 연다. Esc로 닫거나 칩이 남는 동작을 고르면 ⋯로 포커스를 돌려준다. 기간 적용을 취소하면 출발한 칩의 ⋯로 포커스를 돌려준다. 접힌 목록에서 시작했다면 목록을 다시 연다. 비활성 항목에는 행과 같은 사유를 표시한다.

수신 전용 칩은 차원과 값을 표시하며 ⋯에는 «지우기»만 둔다. [도착 칩](../cross-menu-links.md#22-cross-menu-context-link)은 칩 영역 맨 앞에 두고 공간이 부족하면 첫 도착 칩을 남긴다. ←는 선택이 담긴 복귀 주소로 이동한다.

`PlatformPage` 내부 브리지가 주 화면의 조회 바와 패널을 연결한다. 차트는 출력 패널 ID와 키로 동작을 등록하고, 패널이 가려지거나 내려가거나 출력을 중단하면 등록을 해제한다. 칩은 출력 선언과 객체 링크로 표준 동작을 구한다. 출처 패널을 소유한 `PanelWorkspace`가 한 곳이고 그곳에서 추가를 지원할 때 «새 패널»을 표시한다. 차트에서 등록한 동작은 같은 출력 패널 ID와 키로 등록한 차트가 하나일 때 공유한다. `AnalysisChartFrame.selectionActions`에 `ChartSelectionAction[]`을 넘기면 범위 동작을 행과 칩에 함께 표시한다. 렌더 함수가 돌려주는 노드와 차트 주석 동작은 차트에서 제공한다.

예:

- GlobalContextBar (`@ap/shell`)
- PlatformPage (페이지 머리·슬롯, §8. 별도 PageHeader 컴포넌트는 없다)
- PageFilterBar
- DataTrustIndicator
- AnalysisChartFrame. `analysisSelectionOutput?: { panelId; key } | null`로 범위와 값 묶음을 메뉴 URL에 연결하며, `null`은 출력을 중단한다. `nextAnalysis?: boolean`으로 «다음 분석» 행을 켜고, 여러 차트가 있는 패널에서는 `nextAnalysisTarget?: HTMLElement | null`로 패널 하단에 배치할 수 있다. [출력 선언과 키보드 동작은 §16](../chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175-2732)을 따른다. 출처 강조 `highlightedValues?: readonly string[]`의 그리기 규칙도 [§16](../chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175-2732)이 소유한다.
- OrderedIntervalTrack (순서 축 구간·점의 범용 트랙, 선언·상태·성능 경계는 아래, 상호작용은 [§16](../chart/16-09-orderedintervaltrack.md#orderedintervaltrack-순서-트랙-decided-adr-0121))
- AnalysisChart (heatmap·donut·scatter·boxPlot·pareto·topNBar·histogram의 데이터·표·CSV 프레임, 종류별 로컬 선택, [§16](../chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract), [ADR-0058](../../adr/0058-analysis-chart-spec-union.md))
- SmallMultiplesGrid (공유 축으로 시계열을 비교하는 스크롤 격자, [§16](../chart/16-06-smallmultiplesgrid.md#작은-다중-차트-smallmultiplesgrid-2740))
- LegendTree (계층 범례의 보이기·단일 현재 항목 또는 드릴 현재 단계(`onDrill`·`currentId`·`drillOnly`·`canDrill`, 보이기와 분리)·키보드 행 이동, [§16](../chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract), [ADR-0057](../../adr/0057-legend-tree-arrow-key-row-navigation.md))
- PlatformDataTable
- DetailDrawer
- GroupedSelectionList (`@ap/ui`, 분류된 체크박스·radio 선택과 검색·다중 선택 프리셋, 아래 계약)
- AuditTimeline
- QueryView / OutcomeView / StateMessage (응답 상태, EmptyState 역할), PlatformPage-provided shared outcome scope / banner (§19)
- `RecoverButton.primary?: boolean`은 공유 조회 복구에서 한 동작을 기본 버튼으로 강조한다. 생략하면 보조 버튼이다. `AccessRequestEntry.emphasis?: 'primary'`는 같은 강조를 신청 동작에 적용한다. `size="field"`는 필드 안의 기존 버튼을 쓴다.
- `PlatformPageBodyBoundary`는 호스트가 마운트된 `PlatformPage`의 본문을 감싸는 Context다. 본문을 받아 렌더할 노드를 돌려준다. 셸은 여기서 오류를 받아 머리와 조회 조건을 유지한다([Kernel §4](../kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities)). 제공하지 않으면 페이지가 본문을 직접 렌더한다.
- StatCard / Panel (icon chip 팔레트와 deprecated 값의 이전 규칙: [DESIGN — KPI tiles](../../../DESIGN.md#kpi-tiles-and-supporting-copy))
  `StatCard`는 `secondary`를 `value`와 `unit` 사이에 표시하므로 `secondary`에 같은 단위를 넣으면 화면에 두 번 나온다.
  컴팩트 타일(`comparison`·`trend`가 있거나 아이콘이 없는 `StatCard`)에서 `value`·`secondary`·`unit`은 한 묶음이라 한 줄에 같이 놓이고, 비교 칩과 한 줄에 다 들어가지 않으면 칩이 묶음 아래 줄로 내려와 전체 문구를 보인다. 타일 높이는 최소값(`min-h-26`, 각주가 있으면 `min-h-30`)이라 칩이 내려오면 타일이 커지고, 한 줄에 놓인 이웃 타일(`QueryView` kpi 패널처럼 칸을 늘리는 격자)이 같이 늘어난다. 묶음 하나가 한 줄 전체보다 넓을 때만 묶음 안에서 값이 말줄임되고, 칩 하나가 한 줄 전체보다 넓을 때만 칩의 변화량이 말줄임된다. 이유: 숫자도 변화량도 잘리면 읽을 수 없다(«39.5»→«3…», «▲ P…»).
  - `comparison`은 `delta`와 둘 중 하나를 쓴다. 플랫폼 셸 밖에서 `comparison`을 쓰는 카드는 `@ap/kernel`의 `I18nProvider`로 감싼다. `current`·`previous`에 숫자나 `null`을 넘긴다. `kind`는 값 옆 알약에 이전 값(`value`), 절대 변화량(`absolute`), 상대 변화율(`percent`) 중 무엇을 표시할지 정한다. 메뉴가 `formatValue`로 이전 값을, `formatChange`로 부호 없는 절대 변화량을 단위와 함께 표기한다. 상대 변화율은 현재 값과 이전 값의 차이를 이전 값의 절댓값으로 나눈 뒤 백분율로 표시한다. 이전 값이 0이거나 계산한 백분율을 유한한 수로 표현할 수 없으면 절대 변화량을 표시한다. 비교에 필요한 값이 `null`·`NaN`·`±Infinity`이거나 차이가 유한하지 않으면 알약에 «—»를 표시한다. 비교 줄의 문구는 «이전 {값} · 전기 대비»이다. 줄이 넘치면 끝에서 줄이므로 값을 앞에 두고, 줄 전체를 툴팁(`title`)으로 남긴다(#2743 ②). `value`에서 알약에 «이전 {값}»을 표시할 때는 화살표와 비교 줄을 생략한다.
  - 좋은 방향은 `good: 'up' | 'down'`으로 선언한다. 생략하면 알약 색은 중립이다. 변화량의 절댓값이 `noChangeBand`(지표의 단위) 이하면 알약은 화살표와 숫자 없이 중립색 «변화 없음»만 표시한다. 양수 범위의 경계는 관측값과 범위 크기에 따른 부동소수점 오차를 허용한다. 범위를 생략하거나 음수·비유한 값을 넘기면 0으로 처리한다. 범위를 벗어난 변화는 `absolute`·`percent`에서 화살표로 표시하고, 모든 `kind`에서 접근성 텍스트로 «증가» 또는 «감소»를 알린다. 좋은 방향을 선언한 카드는 성공·위험 색과 «좋아짐» 또는 «나빠짐» 접근성 텍스트도 쓴다. 알약 폭이 부족하면 숫자만 말줄임한다.
  - `trend`는 오른쪽에 80×28 추세선을 그리는 읽기 전용 숫자 배열이다. `null`에서 선이 끊기며 마지막 관측값을 점으로 표시한다. 관측값이 없으면 선을 그리지 않는다. 추세선은 보조 시각 요소(`aria-hidden`)이므로 메뉴는 추세선이 전달하는 정보를 텍스트로도 제공한다.
  - `comparison`·`trend`를 사용하거나 `icon`을 생략하면 최소 높이가 정해진 카드(104px, `footnote`가 있으면 120px)를 쓴다. 비교 칩이 값 아래 줄로 내려오면 카드가 그만큼 커진다. `icon`을 생략하면 아이콘 칸을 그리지 않는다. 기준·분모 `caption`은 한 줄에 남기고 넘치는 부분은 말줄임한다. 서식은 한 줄 인라인만 허용한다. 텍스트는 전체 내용을 `title`에 표시하며, 서식 있는 `caption`은 메뉴가 `captionTitle`로 전체 문구를 제공한다. `onClick`을 넘기면 버튼이 되고, 선택 상태(`active`)는 `accent-primary` 색의 1.5px 안쪽 선으로 표시한다.
- DrillPath / DrillLayout (드릴다운 경로 바, 대안 기준 표시, 복구 안내와 단계 본문, [§12.7](../layout/12-07-drilldown-layout.md#127-드릴다운-레이아웃-decided-adr-0025)). The right end of the path row is the slot for a nested workspace's top-collapsed chips (#3999, [edge collapse, peek and float](13-04-panelworkspace-edge-collapse-peek-float.md#panelworkspace-edge-collapse-peek-and-float)); a `DrillLayout` without such chips draws as before.
- Inspector (분석 화면 보조 섹션을 한 번 선언해 `stack`·`rail` 두 형태로 보인다, [ADR-0080](../../adr/0080-inspector-forms.md))
- HeaderOverflowItem (`@ap/components`, 페이지 머리 `⋯` 메뉴의 항목 한 줄. `allowed: false`면 숨기지 않고 비활성 + `reason`을 보인다. 셸 슬롯 `analysisActions`의 `Actions`가 이것으로 항목을 그린다, [layout.md](../layout.md) 슬롯, §22, #1424)
- ReturnLink (다른 메뉴에서 출발 화면으로 돌아가는 버튼, §22)
- FloatingWindow (`@ap/components`, 도메인을 모르는 비모달 창 틀 — 배경 차단막·포커스 가두기·외부 클릭 닫기 없음, 제목줄 끌기·8방향 핸들·방향키(Alt=크기)·`⋯` 메뉴(위치 5·크기 3)의 같은 결과, 호출자가 준 `area` 안에서만 그리고 `mode`(`window`/`fill`/`off`)가 바뀌어도 children은 재마운트되지 않는다. 창으로 못 그리는 폭은 `fitsArea`로 판정해 호출자가 `fill`을 고른다, #893)
  `FloatingWindow`는 `minSize`를 생략하면 기본 최소 크기 640×420px(`FLOATING_MIN_SIZE`)를 사용하며, `window` 모드에서 최소보다 작은 폭이나 높이는 각각 `area`가 허용하는 만큼 그 최소값까지 키워 그린다(`fill`은 영역 전체, `off`는 창 크기를 쓰지 않는다).
  - `window`와 `fill`은 제목과 호출자의 `actions`를 같은 제목줄에 그린다. 이동·크기 조절·위치 메뉴는 `window`에서만 제공한다. `off`는 제목줄을 그리지 않는다 (#2950).

`Inspector`(`@ap/components`, **Decided**, [ADR-0080](../../adr/0080-inspector-forms.md))는 분석 화면의 보조 설정(대상·범례·옵션)을 `sections`(`id`·`title`·`icon`·`summary?`·`render`)로 한 번 선언하고 `form`으로 보인다. `stack`은 [WAI-ARIA APG 아코디언](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/)을 따른다: 제목(`h3`) 안의 버튼이 `aria-expanded`·`aria-controls`를 갖고 Enter·Space로 바뀌며, 여러 섹션을 함께 열 수 있는 것이 기본이다(`defaultExpanded` 생략 = 모두 열림). 제목은 줄어들지 않고 접힌 섹션의 `summary`는 머리에 말줄임과 `title` 속성으로 남으며, 스택 전체가 스크롤하고 섹션 안은 스크롤하지 않는다([Carbon 아코디언](https://carbondesignsystem.com/components/accordion/usage/)의 원칙). 내용 패널은 `region`이 아니다(APG의 landmark 남용 경고). `rail`은 40 px 열에 섹션당 아이콘 버튼 하나이고, 버튼은 섹션 제목을 접근 가능한 이름으로 갖고 `@ap/ui` Tooltip이 포커스에서도 보인다. 클릭·Enter는 그 섹션을 비모달 Popover peek로 열고(오른쪽으로, 맨 위에 섹션 제목(`h3`)이 보이고 peek의 이름이 된다), Escape는 닫고 포커스를 그 버튼으로 돌리며, peek은 한 번에 하나다. 열린 버튼은 색만이 아니라 막대 표시와 `aria-expanded`로 드러난다. **섹션 내용은 질의를 소유하지 않는다**: 질의는 Inspector 위(메뉴)에 두고 결과를 `render`에 넘긴다. 섹션 토글·peek·`form` 전환은 Inspector 밖의 어떤 것도 다시 실행하지 않는다(`stack`은 섹션을 마운트한 채 유지, `rail`은 peek 중인 섹션만 마운트하고 닫힌 섹션의 `render`는 호출하지 않으며 `form` 전환 때 섹션 내용은 다시 마운트된다). 펼침 집합은 `persistKey`(정적 id)로 `platform:inspector-expanded:v1:<user>:<menu>:<persistKey>`에 기억하며(PanelWorkspace와 같은 사용자·메뉴 범위, 사용자나 라우팅된 메뉴가 없으면 메모리에만 둔다) `expanded`/`onExpandedChange`로 controlled도 된다. "모두 접으면 레일" 전이는 만들지 않는다(사용자 변형 컨펌 선행).

후보(미구현): `PermissionGuard`(현재는 셸 `RouteOutlet`의 권한 게이트).

| 페이지 조건 조각 | 상태 | 경계 |
| --- | --- | --- |
| `PageConditionCategories` (`@ap/components`, #2338) | Candidate | `MenuMeta.pageConditions`의 범주 입력만 렌더링. 선언·codec은 [Kernel §5·§6.4](../kernel/05-00-menu-extension-contract.md#5-menu-extension-contract), 표 필터 모델·FilterLine은 §15. |

`PageConditionCategories`는 `declaration`, S1 `values`(디코딩된 키 맵), `onChange(categoryId, nextDecoded \| null)`을 받는다. callback은 해당 범주 소유 키 맵 전체를 교체하고 `null`은 그 범주의 키를 모두 제거한다(제약 없음). multi·groupedChecks·tree의 마지막 체크 해제는 빈 배열을 남겨 `선택한 항목 없음`으로 보인다. select·multi·search·range·date·groupedChecks·tree 입력, 범주별 `지우기`, 보이는 비활성 사유를 제공한다. 숫자·시각 입력은 미완성 문자열을 내부 입력 버퍼에 보존하고 blur 때 S1 codec과 범위 경계를 검증해 전달한다. 날짜는 기존 표 편집기와 같은 `@ap/ui Input`의 `datetime-local`·초 단위를 사용하며 시간대 변환하지 않는다.

`multi`·`groupedChecks`의 선언 `absent: 'all'`(#2341)은 키 없음을 «모든 옵션 체크»로 보이게 한다. 첫 해제는 전체에서 빼서 목록을 쓰고, 다시 전체가 되면 값 목록 대신 키를 지운다. 사용 불가 사유가 있는 옵션은 «모두»에 넣지 않고, `required`와는 함께 쓸 수 없다(Registry 거부). `~none`은 그대로 빈 선택이며 URL 문법·저장 상태·기본 동작(`absent` 없음)은 바뀌지 않는다.

`loadOptions(category, { signal })`은 S1 옵션 응답을 돌려준다. `inputsKey`는 호출자가 세션 세대·Scope·투영 Context(적용 기준 — 적용 전 draft Context는 옵션 조회를 다시 시작하지 않는다)·엔드포인트 입력·준비 상태를 포함한 전체 입력 정체성으로 제공한다. 변경·unmount 때 요청을 취소하고 이전 옵션을 즉시 가리며 늦은 응답은 버린다. 로딩·빈 목록·실패/재시도는 §19 상태 조각을 쓰고 부분 목록은 명시한다. `usePageConditionOptionsLoader(spec, params)`는 엔드포인트 소유 선언을 확인하고 Kernel `useMenuFetch`의 게이트·signal·서버 outcome을 유지하는 연결 훅이다. 여러 엔드포인트 loader의 선택은 호출자가 조립한다. 응답은 범주 전체의 값 유일성·라벨·선언 목록을 검증한 뒤 표시한다.

`tree`는 `treeSources`의 선언 `kind.source` 엔드포인트 id에 대응하는 `HierarchySource`로 읽는다(#2340, Candidate). 선언형 층에서는 `PlatformPage.pageConditionOptions.treeSources`가 같은 맵을 층까지 전달한다. 머리는 다른 범주와 같은 한 줄(`role=heading` `tabIndex=-1` 라벨·선택 수·지우기)이고 키 없음은 `제약 없음`, `~none`만 `선택한 항목 없음`이다. 독립 조각 `PageConditionTree`도 같은 제어 입력과 `category`, `source`, 선택 `pageSize`를 받는다. 연결한 source는 메뉴가 Kernel 요청 게이트와 서버 권한 판정을 보존해 제공한다. `inputsKey` 변경은 페이지·경로·검색·선택 중인 요청을 취소하고 캐시를 즉시 버린다. 기본 50개·최대 200개 페이지, 필요할 때만 자식 펼치기와 `더 불러오기`, 200ms 검색 지연을 쓴다. 검색 결과와 미로딩 선택값은 `resolveAncestors`와 대상의 부모 페이지로 `A › B › C` 경로를 복원한다. 조상 응답은 대상 자신을 포함하지 않는다. 로딩·실패는 값 부재로 추정하지 않으며 삭제 확인 또는 끝까지 조회한 부모 목록에 없는 값만 `이 화면에서 쓸 수 없는 값`으로 남긴다. `HierarchyFailure`의 권한 없음·삭제·오류는 각 상태와 재시도를 보인다. 노드 `target`은 사용하지 않는다.

- `value: 'nodes'`: 선택한 노드 id 하나가 앞으로 로딩할 자손까지 포함한다. 포함된 자손은 체크 상태와 상위 포함 사유로 표시하며 개별 토글로 상위 선택을 해제하지 않는다. 상위를 선택하면 이미 선택한 것으로 확인된 자손 id를 대체한다. 선택되지 않은 상위에 로딩된 선택 자손이 있으면 `mixed`다.
- `value: 'leaves'`: 선택한 잎 id만 전달한다. 상위 체크는 페이지를 끝까지 순회해 잎을 수집하고 전체 후보를 S1 인코더로 검증한 후 한 번만 전달한다. 범주 50값·메뉴 인코딩 2400자 상한 또는 조회 실패면 현재 값을 보존하고 사유를 안에 표시한다. 자르지 않는다. 선택 중 취소·지우기·입력 변경·unmount 시 늦은 완료는 전달하지 않는다. 로딩된 자손이 일부 체크되면 `mixed`, 모든 자손 페이지가 완성되고 모든 잎이 체크되면 `true`다.
- `role=tree`·`treeitem`, `aria-checked=true/mixed/false`, 논리 `aria-level`·형제 위치·펼침 상태와 로빙 포커스를 제공한다. HierarchyNav와 같은 ↑↓←→·Home·End 이동, Enter 펼치기, Space 체크다. 시각 들여쓰기는 60px에서 멈추며 논리 깊이는 제한하지 않는다. 마지막 값 해제는 빈 배열(`~none`), 범주 `지우기`는 키 제거다. 자체 스크롤·overlay·URL 소유권은 없다.

