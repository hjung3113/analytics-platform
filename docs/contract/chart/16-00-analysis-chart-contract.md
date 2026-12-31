## 16. Analysis Chart Contract

**선택 요약 표시.** `AnalysisChartFrame`은 선택한 구간이 있을 때만 플롯 아래에 구간 행을 그린다. 구간과 시리즈별 n/avg/max를 왼쪽에, 조치를 오른쪽에 모아 «지우기»를 마지막에 둔다. 좁거나 낮은 칸의 배치는 [§16.14](16-14-persistent-annotation-and-selection.md)를 따른다. 선택 전에는 도구 줄의 «구간 선택»에서 편집기와 빠른 구간을 열어 플롯 높이를 확보한다. 시간축의 빠른 구간은 편집기가 닫혀 있고 «다음 분석»을 쓰지 않을 때 선택 행에도 표시한다. 기간 적용 확인·주석·잘림 안내는 각각 필요할 때 표시한다. `summary="quiet"`는 `standard`·`minimal` 크롬에서 활성 행·선택 지점·현재 경계 문구를 화면 읽기용으로 남긴다. 요약 영역이 있을 때 `aria-live="polite"`로 변화를 알린다. `AnalysisChart`는 종류별 선택 요약을 쓴다.

**차트 도구 줄(Decided).** `AnalysisChartFrame`은 가능한 도구를 확대 → 구간 선택 → 초기화 → 비교 → 주석 순으로 배치하고 오른쪽에 표로 보기 → 내보내기 → 더보기를 묶는다. `full`은 아이콘과 글자의 테두리 버튼(`secondary`, 켜고 끄는 도구는 `toggle`), 표준·최소 크롬은 접근 이름과 툴팁이 있는 `ghost` 아이콘을 쓰고 켜진 도구만 `toggle`로 표시한다. `AnalysisChart`의 모든 종류도 같은 도구 줄을 쓴다: 표로 보기·내보내기는 크롬 수준과 관계없이 도구 줄에 있고, 내보내기 팝오버에 CSV와 이미지 복사·인쇄를 모은다. 범주 선 차트에 `directRange`를 연결하면 «구간 선택»을 더보기 첫 동작으로 옮긴다.
더보기는 구간 선택 중에도 열리며 메뉴 추가 동작과 보조 읽기·조작을 담는다. 카드 안에 도구 줄을 두는 Chart Frame은 `headingInToolbar`로 제목을 카드 도구 줄에 둘 수 있다. `toolbarStart`는 확대 등 차트 도구 앞에 패널의 보기 전환, 설정, 범위 표기와 지우기 등을 놓는다. `full`은 설정에 필요한 폭을 확보하고, 한 줄에 다 들어가지 않으면 다음 줄로 넘긴다. `extraActions`는 `full`을 포함한 모든 크롬의 더보기에 놓인다. 선언 패널에 이전 결과가 표시되면 `extraActions`를 숨기고, `toolbarStart`는 자리를 지킨 채 조작만 막는다(`inert`, 새로 고침 중 다시 그리지 않음). 현재 조회의 입력은 `panel.controls`에 둔다. 선언 패널과 차트가 같은 결과(새로 고침 중·이전 결과 포함)를 표시하면 [패널의 신뢰 버튼](../components/19-01-rules.md)을 공유하고 차트에는 지표 버전을 남긴다. Trust가 다르면 차트의 신뢰 버튼을 유지한다. 선언한 작업 영역 패널이 흐린 이전 결과를 보여주는 동안 그 패널 차트의 도킹 머리 확대·축소·이동·초기화는 숨기지 않고 끄고, 끈 이유는 다른 차트 동작처럼 `aria-describedby`로 읽힌다.
`AnalysisChartFrame`과 `AnalysisChart`의 더보기 버튼과 대화상자의 접근 이름에는 각각 차트 제목을 넣는다. 버튼 툴팁은 짧은 «더보기»를 쓴다.

**도킹 차트 머리.** 머리 슬롯에서 이 배치를 선택한 호스트(`PanelWorkspace`, 분석 보드)는 탭 하나에 Chart Frame 하나를 두면 36px 머리 한 줄을 쓴다. 아직 첫 결과를 그리지 않은 차트 조회 패널(`QueryView` `panel.kind` `chart`·`chart-table`)도 차트 하나로 센다. 먼저 답한 차트를 머리에 합쳤다가 나머지가 그려질 때 다시 떼면, 머리를 다시 만들며 머리 버튼의 초점을 잃기 때문이다. 분석 보드 칸에서는 칸 동작과 배치 동작이 차트 «더보기»에 함께 들어가고, 칩이 다 들어가지 않으면 줄을 바꾸지 않고 «+N»으로 접는다. 패널 제목 옆 정보 팁에 차트 설명을 두고, `toolbarStart` 설정과 오른쪽 «표로 보기»·최대화·«더보기»는 항상 표시한다. 호스트가 머리에 그리는 내용(분석 보드의 시스템·차이·같은 조건 칩)이 먼저 자리를 잡고 차트 도구는 남는 폭을 쓴다. 설정 띠가 있으면 제목과 도구가 함께 줄어들고, 설정 띠는 아이콘 버튼 하나 너비(28px)를 확보한다. 설정은 한 줄이며 Tab과 가로 스크롤로 접근한다.

설정 띠가 없는 머리는 탭을 줄이기 전에 «표로 보기»를 같은 접근 이름의 아이콘으로 줄인다. «더보기»는 차트 동작과 패널 배치 동작을 구분해 담는다. 패널 탭에서 Shift+F10이나 메뉴 키를 누르면 같은 «더보기»를 연다. 나머지 도구는 «표로 보기» 왼쪽에 자리를 두고 영역에 포인터가 올라가거나 포커스가 들어올 때 보인다. 키보드 순서는 그대로라 표시 전에도 Tab으로 도구에 닿는다. 플롯의 단위 라벨은 머리 구분선 아래에서 최소 8px를 띄운다. 지표 버전은 원천·갱신·커버리지 뒤 같은 줄에 붙이고 원천 정보가 없어도 표시한다. 좁은 패널에서는 항목 사이에서 줄을 바꾸고 가로로 스크롤하지 않는다. 탭이 여럿인 묶음, 차트가 여럿인 패널, 도킹 밖 차트는 각 카드에 도구 줄을 둔다.

**조작 안내.** Chart Frame은 제목 옆 정보 팁에 가능한 조작을 안내한다. 설명을 팁에 표시할 때는 그 아래 문단에 조작 안내를 두고, 설명이 없어도 안내가 있으면 팁을 표시한다. 보조기기는 플롯에서도 안내를 읽을 수 있다. Top N은 차트 아래 한 줄에 조작을 안내한다. 클릭은 지점을 선택하고 Ctrl·⌘·Shift 중 하나를 누른 클릭은 지점을 추가하며, 안내 문구는 «Ctrl(⌘)/Shift+클릭»이다. 윈도우 사용자는 ⌘ 키가 없어 Ctrl로 추가해야 하기 때문이다. 추가 여부는 SDK 공통 차트의 한 판정(`addsToSelection`)이 정하며 Chart Frame과 Top N이 같이 쓴다. macOS는 Ctrl+클릭을 `contextmenu`로 보낸다. 브라우저마다 모양이 달라 Chromium은 버튼 0의 `contextmenu`만, Safari는 그 뒤에 같은 누름의 `click`을 한 번 더(마우스보다 Ctrl을 먼저 떼면 Ctrl 없이), Firefox 정식판은 왼쪽 버튼만 눌린(`buttons` 1) 버튼 2의 `contextmenu`를 보낸다. 차트는 지점 위의 이 이벤트를 Ctrl+클릭으로 읽어 지점을 추가하고 브라우저 메뉴를 막으며, 한 번 누름에는 선택을 한 번만 바꾼다(Safari의 뒤따르는 `click`을 다시 읽으면 값 묶음에서 추가한 값이 바로 빠진다). 지점 밖에서는 지점 동작이 있는 차트도 Ctrl+클릭의 브라우저 메뉴를 그대로 둔다. 오른쪽 클릭(오른쪽 버튼이 눌린 `buttons` 2)은 Ctrl을 눌러도 지점 동작이 있으면 지점 메뉴를, 없으면 브라우저 메뉴를 연다. 드릴 동작이 있으면 더블클릭 또는 차트에 포커스한 상태에서 Enter로 실행한다. 구간 선택을 켜기 전에는 «구간 선택을 켠 뒤 끌기», 켠 동안은 «끌어서 구간 선택»을 안내한다. 구간 편집기가 열리면 편집기 안에도 끌기 안내를 표시한다. `pointClickHint`는 소스 호환용으로 남아 있으며 안내는 SDK가 만든다.

**시리즈 단위.** `ChartSeries.unit`을 시리즈마다 선언하면 툴팁에 쓰고, 범례와 선택 값 라벨에는 축과 다를 때만 쓴다. 생략한 시리즈는 프레임 또는 해당 값 축의 단위를 사용한다. 단위 누락 경고는 개발 환경에서만 출력한다.

**툴팁 자리와 줄바꿈.** Chart Frame과 `AnalysisChart`의 모든 ECharts 툴팁은 차트 상자 안에 가두고(`confine`), 차트보다 긴 HTML 툴팁은 차트 폭에서 줄바꿈한다(`CHART_TOOLTIP_FIT`); 차트 안에 드는 툴팁은 그대로다. richText 툴팁은 가두기만 하며, 차트보다 길면 앞부분부터 보이고 끝은 잘린다.

**차트 종류의 항목 툴팁.** `AnalysisChart`의 모든 종류(히스토그램·산점도(범주 산점도 포함)·상자 그림·파레토·Top-N 막대·히트맵·도넛)의 항목 툴팁은 종류가 항목의 툴팁 글을 선언하고 SDK가 공통 HTML 툴팁(공통 테마와 `CHART_TOOLTIP_FIT`, 서버 글 이스케이프, 값 없는 항목 생략)으로 그린다. 종류별 글은 그대로이고 차트보다 긴 줄은 차트 폭에서 줄바꿈한다. HTML 툴팁은 차트 상자 안에서 플롯과 나란한 요소에 그려 보조기기가 툴팁 텍스트를 읽을 수 있게 한다. 테스트는 종류별 항목 툴팁의 HTML 모드를 확인하고 `packages/sdk/components/src/chart/`의 테스트 외 소스에서 `richText` 문자열 리터럴을 검사한다.

**축 툴팁 높이.** Chart Frame의 축 툴팁 첫 줄에는 서식이 적용된 축 라벨을 한 번 표시한다. 시리즈마다 색 점과 이름, 굵은 값을 한 줄에 두고 상태·경계 등 부가 정보를 이어 붙인다. 포인터를 올리면 차트와 상위 스크롤·잘림 영역이 겹치는 부분을 구한다. 그 폭에서 실제 툴팁과 같은 글꼴·테두리·여백·줄바꿈을 적용해 머리글과 범주 값 표식을 포함한 전체 높이를 재고, 같은 영역 안에 툴팁을 배치한다. 다 들어가면 받은 순서를 유지한다. 넘칠 때만 큰 값부터 정렬하고 값 없는 줄은 뒤로 보낸다. 줄을 하나씩 덜어 내고 흐린 글색의 «외 n개» / «n more»를 붙여 다시 잰다. 포인터에 가장 가까운 시리즈는 자체 값 축에서 그려진 픽셀 위치를 기준으로 남긴다. 가로 누적 막대에서는 포인터가 놓인 막대 조각의 시작점과 끝점을 기준으로 고른다. 거리가 같으면 먼저 받은 값을 남긴다. 같은 범주나 시각에서 포인터가 다른 시리즈로 옮겨가면 표시할 줄을 다시 고른다. 전체 값은 차트의 표에서 볼 수 있다.

**차트 크롬 수준(Decided).** `AnalysisChartFrame`·`AnalysisChart`의 선택 prop `chrome?: 'full' | 'standard' | 'minimal'`은 명시하면 위치에 관계없이 우선한다. 생략하면 카드와 보드 `EmbeddedPane`은 `full`, `PanelWorkspace` 패널은 `standard`다. `full`은 기존 제목·설명·텍스트 도구줄·범례·선택 요약을 유지한다. `standard`는 제목을 접근 이름으로 남기고 설명은 정보 툴팁, 기본 동작은 접근 이름과 툴팁이 있는 한 줄 아이콘 도구줄로 보인다. 차트를 읽는 데 범례가 필요하다는 소유자 결정에 따라 시리즈·상태·경계·색상 범례와 선택 요약은 더보기 밖에 유지하며, 가로 범례는 폭이 모자라면 다음 줄로 넘기고, 높이 상한을 넘을 때 세로로 스크롤한다(키보드로 도달 가능). `standard` 전용 선택 prop은 `legendPlacement?: 'top' | 'bottom' | 'side'`(기본 `top`), `toolsReveal?: 'always' | 'hover'`(기본 `always`), `legendCaption?: ReactNode`(기본 없음)다. `top`·`bottom`은 가로 줄 끝에 캡션을 붙이고 폭이 모자라면 가로 스크롤 대신 다음 줄로 넘긴다(최대 80px, 넘치면 세로 스크롤), `side`는 오른쪽 세로 목록 아래에 붙인다. 문자열 캡션이 잘리면 `title`로 전문을 보이고, 직접 넘긴 노드는 스스로 제공해야 한다.

`hover` 도구는 차트 hover 또는 focus-within 때 보이며 키보드 순서와 접근성 트리에 남고 더보기가 열린 동안에도 보인다. 카드 안에 도구 줄을 둘 때 Frame에 `headingInToolbar`를 켜거나 `toolbarStart`를 주면 합쳐진 도구 줄은 상시 표시한다. 세 옵션은 `full`·`minimal`에서는 무시한다. 소유자가 패널마다 배치를 골랐으므로 메뉴가 선언하고 SDK가 적용하며, URL은 SDK가 읽지 않는다.
표준 fill 플롯은 요약·구간·주석 행을 제외한 남은 높이에 맞춰 줄어들고 해당 행과 겹치지 않는다. Frame의 지점 선택기는 더보기에서 키보드로 조작한다. `full`에서 드릴·지점 동작·상태·세로 경계를 제공하면 도구 줄 아래에 둔다. `minimal`은 같은 아이콘 도구줄과 선택 요약을 쓰되 범례도 더보기 안에 둔다. 종류별 데이터 요약은 접근 설명으로 유지한다.

`standard` 범례의 항목 이름은 가용 폭을 넘으면 한 줄에서 말줄임표로 표시한다. 전체 이름은 `title`과 접근 가능한 텍스트에 남긴다. `top`·`bottom`은 항목 단위로 줄을 바꾸며, 한 항목이 한 줄의 폭보다 길 때만 이름을 줄인다. `side` 열은 가장 긴 이름에 맞춰 넓어지되 상한은 224px와 차트 줄 폭의 40% 중 작은 값, 최소는 128px다. 상한을 넘는 이름만 줄인다(도넛은 [글자 자리](16-15-text-fitting.md)). 넓은 패널은 그림 폭이 최대 96px 줄고, 좁은 패널은 128px 그대로라 그림이 덜 줄어든다. 채움(`size="fill"`) 차트에서는 목록이 줄 높이를 키우지 않고 그 안에서 세로로 스크롤한다. 채움 도넛의 `side` 목록도 같으며, 이때 줄 높이는 도넛 산식(카드 최소 256px, 그림 최소 112px)으로만 정해진다. 높이가 정해지지 않은 컨테이너에서도 같으며, 목록이 높이 0으로 사라지지 않는다. 고정 크기 차트의 목록은 전처럼 자기 높이를 가진다.

`AnalysisChartFrame.zoomOnly`는 표준 플롯 크기를 사용하며 제목 아래에 `legendCaption`을 둔다. 카드 안 도구 줄에는 조작 방법·확대·축소·확대 초기화를 표시한다. `rowPitch`로 확대가 꺼진 차트에는 조작 방법과 초기화만 표시한다. 일반 범례는 `legendPlacement`를 따르며, 생략 시 기존 크롬을 유지한다.

**Transient bar emphasis (Decided).** `AnalysisChartFrame.emphasisFocus?: 'series' | 'none'` defaults to `none` at the owner's request: hovering one series must not fade the others, which hid the values being compared. `series` is the opt-in for the old hover dimming. `none` avoids blur dimming of other series; native axis-tooltip emphasis on the hovered category is retained, and the hovered series itself is marked (a wider line or a series-coloured bar edge). With `series`, the other series fade to opacity 0.3 (`CHART_MARKS.blurOpacity`) instead of ECharts' 0.1. This is independent of persistent `activeCategory` selection (2px row outline and bold label, with the existing 3px Min/Max exception). Tooltip, point activation, Brush, Min/Max, nulls and total labels retain their semantics. The pure option builder receives the declaration without inspecting chart IDs or consumers. HWT StackPanel and TrendPanel still pass `none` explicitly (now the default).
`AnalysisChart` (scatter, heatmap and the other `ChartSpec` frames) already did not dim. See [ADR-0103](../../adr/0103-compact-analysis-and-snap-dock.md).


Primary candidate는 `../architecture/frontend-ui-ux.md`에 따라 Apache ECharts다.

플랫폼은 Chart의 비즈니스 정의가 아니라 **Chart Frame과 Interaction Contract**를 소유한다.

`AnalysisChartFrame`의 그림 위에서 수정키 없는 휠은 가장 가까운 스크롤 컨테이너를 그대로 스크롤하고(프레임이 막지 않는다), Shift+휠이 확대이며 키보드·포인터 대안은 툴바 `확대`·`축소`·`왼쪽으로 이동`·`오른쪽으로 이동` 버튼이다. 이동은 현재 창 너비의 절반이며 양 끝에서 멈춘다. 축소는 창 너비를 두 배로 넓히고 전체 구간에서 멈춘다. 이 조작은 선택 구간·비교·시리즈 표시·주석 초안을 유지한다. `directRange`가 연결된 범주 선 차트는 플롯을 끌어 범위를 고르고 Shift+끌기로 확대 창을 이동한다. 범위 끝과 이동 손잡이는 방향키·Home·End를 받으며 Escape는 범위를 지운다. 놓을 때 포인터에 가장 가까운 날짜 범주에 맞춘다. `range` 출력이 있는 차트의 `onChange`는 미리 보는 값에만 두 번째 인자 `drag`를 전달한다([직접 범위](16-05-chart-type-options.md)). 연결된 표는 이 변경에만 행 이동을 적용할 수 있고 숫자는 즉시 갱신한다. 움직임 줄이기를 선택해도 구간 값과 결과 갱신은 같다. 놓은 손잡이를 다시 잡으면 확정된 날짜와 포인터 이동량으로 새 구간을 계산한다. 열린 차트는 줄이기로 바꾸면 다음 그리기 전 움직임을 완료하며, 확대 창·Brush·선택·강조·고정 툴팁을 유지한다.

`directRange`의 끝 손잡이 막대는 플롯에 표시된 선택 구간의 양쪽 경계선 가운데에 맞춘다.

**기준선과 기준 띠.** `AnalysisChartFrame.referenceMarks`와 직교 축을 쓰는 `AnalysisChart`의 `spec.referenceMarks`는 같은 `readonly ChartReferenceMark[]`를 받는다.

- 선은 `{ type: 'line'; axis: 'x' | 'y'; value: number; label: string; kind?: 'spec' | 'target' | 'previous' | 'statistic' }`으로 선언한다. `kind`는 기준의 의미를 기록한다. 기존 라벨 배치와 토큰 색을 따르며 `tone`을 주면 상태 토큰 색을 쓴다. Pareto의 누적 목표선(기본 80%)에 별도 기준을 더할 수 있고, Pareto의 y 기준은 누적 비율 축(0–100)에 그린다.
- 띠는 `{ type: 'band'; axis: 'x' | 'y'; from: number; to: number; label: string }`으로 선언한다. 두 끝점 사이를 `text-secondary` 0.12 불투명도로 채우고 라벨을 표시한다. 값을 선언하지 않으면 띠를 그리지 않는다. 비유한 선 값이나 띠 끝점은 제외한다.
- 축은 화면의 실제 방향이다. 범주 축은 0부터 시작하는 범주 인덱스, 시간 축은 Frame과 같은 wall-clock의 밀리초 값, 수치 축은 해당 축의 단위로 받는다. 수치 산점도와 히스토그램 x축은 기준까지 축을 확장한다. Frame의 값 축, 히스토그램과 상자 그림의 y축, Top N의 x축은 해당 축에 유효한 띠가 있으면 그 축의 기준선 값과 띠 끝점까지 확장한다. 고정 축과 확대 창에서는 보이는 범위 안의 기준만 그린다. 히스토그램 선의 선택 필드 `id`가 중복되면 개발 진단 후 이후 항목을 제외한다. x축 선의 라벨은 양 끝에서도 플롯 가운데를 향한다.
- Frame은 값 축이 두 개일 때 기준을 왼쪽 축 기준으로 그리며, 백분율 누적 축과 `startAlign` 레인에서는 기준을 생략한다. 선의 선택 필드 `unit` 또는 `metricVersion`이 Frame과 다르면 해당 선을 생략하고 플롯 위에 `<라벨> 기준선은 단위가 달라 표시하지 않음`을 표시한다.
- 기존 `markLines`와 `referenceLines`는 계속 쓸 수 있다. Frame의 `markLines[].y`는 세로 차트에서 y축, 가로 막대에서 x축 값이다. 산점도의 `referenceLines`는 선언한 축, 상자 그림은 y축, 히스토그램은 x축을 쓴다. 두 옵션을 함께 주면 `referenceMarks`를 적용한다. 빈 배열로도 기존 별칭을 대체할 수 있다.

**가로 막대의 범주별 수치 표식 (Decided).** `AnalysisChartFrame.horizontal.categoryValueMarks?: { label: string; byCategory: ReadonlyMap<string, number | null> }`는 가로 범주 막대(누적 포함)의 공통 값 축에 행마다 마름모를 하나 그린다. 값은 Frame과 같은 단위로 전달한다. 막대 합과 표식 값은 독립이며, 표식은 범주 키로 행 순서와 확대에 맞춰 이동한다. 적어도 하나를 그릴 때 범례에 마름모와 선언한 라벨을 표시하고, 행 툴팁과 표·CSV에도 별도 라벨로 표시한다. 없는 키·null·비유한 값은 표식이 없으며, 축에 없는 범주는 무시한다. 생략 또는 `startAlign`이 실제 적용될 때 표식을 그리지 않는다.

**가로 막대의 빈 범주 라벨 (Decided).** `AnalysisChartFrame.horizontal.emptyCategoryLabel?: string`은 표시 중인 시리즈가 하나 이상이고 그 행의 값이 모두 null 또는 누락일 때 값 축 시작점에 흐린 글자로 표시한다. 누적 여부와 `startAlign`에 관계없이 행 순서와 확대를 따르며, 값 축 범위·지점 선택·차트 요약·범례에 영향을 주지 않는다. 행 툴팁과 접근 가능한 표의 값 셀, CSV의 값 셀에도 같은 문구를 쓴다. 생략하면 기존 표시를 유지한다.

