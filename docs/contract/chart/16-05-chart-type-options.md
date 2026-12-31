#### 히트맵 밀도 선택 옵션

**히트맵 밀도 선택 옵션:** `HeatmapSpec.minRowHeight?: number`에 양의 유한 px 값을 주면 행마다 그 높이를 확보하고 모든 y축 라벨을 표시한다. 그려진 행의 높이가 글자 한 줄보다 낮으면 라벨을 [글자 자리](16-15-text-fitting.md) 규칙으로 솎는다. 패널이 높아 행이 이 값보다 높게 그려지면 그 높이로 정한다. `size="fill"`은 차트 내부에서 세로 스크롤하며 다른 크기는 내용 높이로 늘어난다. 생략·비유한·0 이하 값은 기존 자동 높이·라벨 간격을 유지한다. 최소 캔버스 높이는 `heatmapMinCanvasHeight(rows, minRowHeight)`(행 × 행 높이 + 축 공간)다. `statusDisplay?: 'marker' | 'border'`의 기본은 `marker`이며, `border`는 셀 내부 기호만 생략하고 상태 테두리·범례·툴팁·표·CSV·선택 요약은 유지한다.

히트맵 셀은 포인터를 올리거나 클릭해도 크기와 채움색을 유지한다. 클릭으로 고른 셀과 `markSelection`으로 주소에서 복원한 셀은 같은 선택 경로를 써서 같은 선택 테두리를 그리며, 테두리 모양과 `selectedCell` 제어 경로의 차이는 [마크·축·격자 기본값](16-02-mark-axis-grid-defaults.md#마크축격자-기본값-decided)을 따른다. 키보드로 탐색할 때는 표에서 초점을 받은 셀의 체크박스에 포커스 표시가 보인다.

**도넛 높이 맞춤:** standard chrome의 fill 도넛은 사용 가능한 그림 높이에 맞춘다. ECharts의 백분율 반지름은 폭·높이 중 작은 변을 기준으로 한다. 높이가 정해진 패널에서는 [낮은 패널](16-03-fill-height.md#낮은-패널) 규칙을 따르며, 높이가 정해지지 않은 카드에서는 카드 256px·고리 112px 바닥을 유지한다. 가운데 글자는 고리 안쪽에 들어갈 때만 적는다.

출력 미선언 선택은 Chart Local State다. 선언한 분석 선택 출력은 메뉴 URL에 기록한다. Global Context 변경 시 선택을 지우고 spec 변경 시 사라진 키를 버린다. 기본 캔버스 클릭은 드릴하지 않는다. 히트맵은 선택 `cellActivation: { on: 'click' | 'dblclick', onActivate(x, y) }`로 셀 실행을 선언한다. 키보드는 표 체크박스로 셀 하나를 선택한 뒤 선택 요약의 `선택 지점 실행`을 Enter로 실행하며, 기존 `onCellClick` 상세 버튼은 독립적으로 유지한다. `actionable: false`인 셀은 캔버스 클릭·더블 클릭으로 실행되지 않으며 요약의 `선택 지점 실행` 버튼을 비활성화한다. 해당 셀의 표 행과 선택 요약에는 상세 버튼을 표시하지 않는다. `selectedCell`을 제어하고 `onCellClick`을 선언한 경우에는 요약의 상세 버튼을 비활성화해 표시한다. 표의 체크박스와 상세 버튼이 키보드 경로이며, 선택은 체크 상태와 요약 글로도 표시한다. 합성 항목(기타·미분류)은 소비자 ID가 없으므로 상세 버튼이 없다. 눈에 보이는 데이터 요약을 차트 section의 `aria-describedby`로 연결한다.

표와 CSV는 같은 데이터 행과 수치 값을 사용한다. 히트맵 표와 선택 요약에는 [§16-01의 읽기 정보](16-01-tooltip-and-row-pieces.md#지점-툴팁)에 따라 범주명과 `HeatmapCell.reading`의 사유를 함께 표시할 수 있다. CSV의 상태·사유 열은 `HeatmapCell.status`의 `label`·`reason`을 사용한다.

히트맵의 누락 좌표는 빈 자리로, null은 기본 «미측정» 표식으로, 0은 값으로 구분한다. 소비자는 `nullLabel`로 «비교 보류»처럼 명시적 null의 문구를 지정할 수 있다. threshold 색은 승인된 실제 판정에만 쓰고 범례에 세 판정명을 함께 적는다.

히트맵 표의 첫 행 묶음은 셀 행만 담는다. 셀이 없는 열과 행은 그 뒤에 열, 행 순서로 각각 한 묶음(`<tbody>`)을 이루고 이름마다 한 줄씩 적는다. 묶음은 «칸이 없는 열 2개»/“Columns without cells: 2”, «칸이 없는 행 3개»/“Rows without cells: 3”처럼 축과 줄 수를 적은 제목 행(`<th scope="rowgroup">`)으로 시작하며, 이름이 없는 묶음은 그리지 않는다. 줄이 무엇이고 어느 축의 이름인지는 제목이 알리므로, `nullLabel`이 값 칸의 말과 같거나 이름이 빈 글자여도 구분된다. 값 칸에는 차트 요약이 누락 좌표를 셀 때와 같은 말 «데이터 없음»/“No data”을 적고 다른 축의 칸은 비운다. 누락 좌표 하나하나는 적지 않고 요약의 개수로 알린다. 이 줄은 셀이 아니므로 선택과 상세가 없고, 셀 수와 CSV에 들어가지 않는다.

`DonutSpec.selectedId?: string | null`은 주어진 조각을 선택하고 중앙에 이름·값·비율을 보이며(null·알 수 없는 ID는 선택 없음), 클릭·표 선택·초기화 뒤에는 `selectedId`나 전역 Context가 바뀔 때까지 로컬 선택을 유지하고 `onSelectedChange(id | null)`로 선택만 알리며(합성 항목·해제는 null), `onSliceClick`은 기존 상세 버튼에서만 실행한다.

도넛의 자동색 조각은 표시 순서대로 `chart-series-1`부터 `chart-series-5`까지 사용한다. 조각에 명시한 색이 우선하며, 계열 색 순서는 자동색 조각에만 적용한다. `기타`는 `chart-remainder`로 표시한다.

`HeatmapSpec.categories?: readonly HeatmapCategory[]`는 `{ id, label: Text, tone: Tone }` 목록과 `HeatmapCell.category`로 수치 scale 대신 범주 채움·범례를 선언한다. `Tone`은 `StatusBadge`의 success·warning·danger·neutral·info를 그대로 쓰며, 각 상태의 기존 soft 배경에 짝지은 label 글자색을 우선 적용하고, 값 글자의 대비는 [마크·축·격자 기본값](16-02-mark-axis-grid-defaults.md#마크축격자-기본값-decided)을 따른다. 툴팁·표·CSV·선택 접근 이름에 같은 번역 범주명을 포함하고 `status`의 테두리·기호·사유는 독립적으로 유지한다. 범주 ID가 없거나 선언에 없으면 값은 그대로 두고 채움·범주명만 미확인으로 표시한다. 상한 초과와 하한 미달처럼 방향이 있는 판정은 `HeatmapCategory.statusEdge?: 'top' | 'bottom'`으로 칸의 어느 변에 표시할지 선언한다([변 표시](#히트맵-변-표시)). `categories`를 생략하면 수치 scale과 기존 표·CSV·이벤트를 쓰며, 수치 칸은 hover·강조·선택을 포함한 모든 상태에서 범례에 해당하는 scale 색을 불투명도 1로 그린다(선택 테두리 모양은 [마크·축·격자 기본값](16-02-mark-axis-grid-defaults.md#마크축격자-기본값-decided)을 따른다).

#### 히트맵 변 표시

`HeatmapCategory.statusEdge`를 선언한 범주의 칸에 `status`가 있으면 상태 테두리와 기호 대신 네 변을 닫는 1px 고리와, 선언한 변에 고리를 포함한 3px 띠를 상태색으로 그린다. 변은 소비자가 정하고 SDK는 톤이나 값에서 짐작하지 않는다. `statusDisplay`가 무엇이든 같다.

- 높이 12px부터 고리와 띠의 양쪽 변을 기기 픽셀에 맞추고, 더 낮으면 높이에 비례해 얇아진다(고리 1/12, 띠 1/4). 너비 4px 미만의 고리는 너비의 1/4 이하로, 안쪽은 맞추지 않는다. 둘은 칸 안쪽에, 선택 테두리는 바깥에 그린다. 5×5px까지 색 없이 띠 자리로 구분한다.
- 값은 띠와 맞은편 고리 사이에 들어갈 때 적으며 남은 자리의 가운데로 1px 옮긴다([글자 자리](16-15-text-fitting.md)). null 칸은 고리를 점선으로 그린다.
- 범례는 그런 칸이 있을 때만 견본에 같은 표시를 두른다. 판정 이름이 현재 언어에서 범주 이름이나 `coversStatus?: Text`와 같으면 범주 이름만 적고, 나머지는 몇 개든 저마다 견본과 이름을 더한다. 띠 없는 칸에도 있는 판정은 한 이름 옆에 두 표시를 둔다.
- 툴팁·선택 요약·표의 상태 열은 기호 없이 판정 이름과 사유를 적는다. `reading`이 없는 칸은 체크박스 접근 이름에도 적는다.
- 선언하지 않은 범주와 범주 없는 히트맵은 기존 상태 표시를 유지한다.

scatter의 null 좌표는 표에 미측정으로 남기고 플롯에서는 제외한다. 시간 축은 [따로](16-05-scatter-time-axis.md) 정한다. 그룹은 색과 기호로 함께 구분한다. 선택 `xCategories`를 주면 `order`의 범주를 왼쪽부터 칸으로 놓고 점의 `category`로 배치하며 수치 `x`와 `xUnit`은 쓰지 않는다(축 이름은 `xLabel`). 빠지거나 선언되지 않은 범주의 점은 개발 진단과 함께 제외한다. `jitter`는 칸 너비에 대한 퍼짐 비율로 기본 0.6, 범위 [0, 0.9]이며 0은 칸 중앙이다. 점 ID의 안정 해시로 위치를 정하므로 입력 순서와 반복 실행에 흔들리지 않는다. null y는 표에 미측정으로 남고 그리지 않는다. `groups`는 `ChartRowGroups`와 같은 선언으로 짧은 칸 라벨 아래에 연속 그룹마다 라벨을 한 번 걸쳐 그리고 그룹 사이에 구분선을 둔다. 표·CSV·점 선택기·선택 요약에도 선언한 그룹 헤더와 짧은 라벨을 쓴다. `bounds`는 범주마다 하한·상한을 각각 선택 제공한다. 상·하한은 서로 다른 점선 패턴으로 칸 너비에 걸쳐 그리고 둘 다 있을 때만 옅은 띠를 채운다. 이웃한 같은 값은 이어 그리며 y 범위에 경계를 포함한다. 실제 있는 선·띠만 범례에 내고, 표·CSV는 점의 범주별 하한·상한을 표시하며 없는 값은 빈 칸이다. 점 툴팁·점 선택기·선택 요약은 값이 있는 항목만 보이고 값 없는 항목(없는 하한·상한, 없는 상태)은 숨긴다([Frame의 경계 안내 규칙](16-01-tooltip-and-row-pieces.md#지점-툴팁)과 같게). `boundLabels`로 범례와 열 이름을 바꿀 수 있다(기본 상한·하한·기준 범위).

`ScatterSpec.valueFormat?: (v: number) => string`은 수치·범주 산점도의 y 관측값을 툴팁과 표 셀에 표시할 때만 적용한다. 소비자는 단위 없이 숫자 글만 반환하고 SDK가 툴팁의 값과 표의 열 머리에 y 단위를 붙인다. 생략하면 [수의 자릿수](16-00-value-labels-and-totals.md) 규칙을 따르며, null은 포맷 함수에 넘기지 않는다. x 표시, 축 눈금, 경계, 점 위치, 판정 및 CSV 수치는 바뀌지 않는다.

`ScatterPoint.status`는 수치·범주 모드 모두 소비자가 준 판정만 받으며 SDK는 경계로 판정을 만들지 않는다. [Frame의 상태 표시 규칙](16-01-tooltip-and-row-pieces.md#지점-툴팁)의 상태 테두리·톤별 기호와 (tone, label)별 범례, 툴팁·표·선택 요약·CSV의 상태·사유 글을 재사용한다. 차트 요약 줄은 점별 상세를 늘어놓지 않고 상태별 개수만 더한다. 색만으로 그룹·상하한·상태를 구분하지 않으며 새 옵션이 없으면 기존 투영을 유지한다.

수치·범주 scatter의 점 선택 컨트롤 접근 이름과 선택 요약에는 점 ID와 표시 라벨을 함께 쓴다. 라벨이 없거나 ID와 같으면 ID만 쓴다. 같은 시각이나 범주에 표시 라벨이 같아도 ID로 점을 구분할 수 있다. 표와 CSV는 ID 열과 이름 열을 따로 두며, 이름 열에는 표시 라벨을 그대로 쓰고 라벨을 지정하지 않으면 ID를 쓴다.

`ScatterSpec.density='quiet'`는 선택 옵션이다. 일반 점 6px·채움 0.45, 상태 점 6px·채움 0.6·불투명도 0.75의 상태색 1px 고리를 쓰고 바깥 받침을 뺀다. 모든 묶음은 원 하나로 그리고 범주 요약은 개수만 쓴다. 상태 기호는 hover·선택 때 표시하며 기준 띠(0.12)·점선·선택 강조·표·CSV는 유지한다. 범주 가로축은 겹치는 라벨과 칸 폭보다 긴 묶음 라벨을 숨긴다(구분선 유지). quiet 정지 상태의 톤·묶음 확인은 hover·선택·범례·표·CSV에 의존한다.

boxPlot은 호출자가 계산한 통계를 받으며 min/max는 수염 끝점이다(Tukey도 실제 inlier 끝점). 잘못된 통계와 미제공 n은 미측정이며, null 그룹은 상자 폭 점선 칸(`nullBoxDash`, 비클릭)을 «미측정» 둘레에 그린다(자리 없으면 칸만 남김). Pareto는 유효 항목을 값 내림차순으로 안정 정렬해 표시 한도(기본 10, 최소 2)에 기타를 포함한다. 기타는 마지막이며 누적률은 유효 원본 합계를 분모로 표시 순서를 따른다. 목표 도달 요약은 정렬한 원본 항목 수를 센다(목표 기본 0.8, (0,1]). 요약의 항목 수도 원본 수이며, 기타가 있으면 화면 행 수를 함께 밝힌다(«원본 12개 항목(화면 4행, 나머지 기타) · 합계 165 건 · 상위 5개 항목이 80% 도달»). 합계 0이면 도달을 주장하지 않는다.

**histogram (Decided):** 공개 `HistogramSpec`은 `bins: HistogramBin[]`(`{ start; end; count }`) 또는 `values: number[]` 중 정확히 하나와 `xUnit`·`xLabel`을 받는다. 주어진 bins는 정렬하거나 재집계하지 않고 수치 축의 실제 폭·간격으로 그린다.
유한한 start < end, 음수가 아닌 안전 정수 count(정수와 차이 1e-9 이하는 반올림), 입력 순서에서 앞서 수락한 bin과 겹치지 않는 항목만 수락하며 나머지는 개발 진단 후 제외한다. values의 비유한 값과 명시적 `binning.domain: [min, max]` 바깥 값은 개발 진단 후 제외한다(양 끝은 포함). `binning.width` 또는 `binning.count` 중 하나로 같은 폭의 구간을 정한다. 둘 다 없으면 Sturges `ceil(log2(n) + 1)`을 1–512로 제한한다. count도 양의 안전 정수이며 최대 512로 제한하고 개발 진단을 남긴다. width는 유한 양수이고 512개를 넘게 요구하면 진단 후 빈 상태로 거부하며 임의로 넓히지 않는다. width 사용 시 min부터 시작하여 마지막 구간 끝이 max를 포함하도록 올림하고, 그 밖에는 max에서 끝난다. 구간은 `[start, end)`이고 마지막 끝만 포함한다. min과 (count 지정 또는 단일 값일 때) max는 그대로 두고, 그 밖에 계산한 경계(width 사용 시 마지막 끝 포함)는 유효숫자 15자리로 정리해 부동소수 누적 오차(0.1×3)를 없애되, 그 이동이 구간 폭의 1e-9 이하일 때만 정리하고 아니면 계산값을 그대로 쓰며, 각 값의 소속은 이렇게 내보낸 경계와의 비교로만 정한다(표·툴팁·CSV·`binStatus`에 보이는 구간과 개수가 항상 일치). 단일 값은 기본 폭 1(수치 표현에 필요하면 더 넓게)의 구간 하나를 중심으로 만들며 명시 count·width는 그대로 적용한다. 잘못된 조합·domain·수치로 표현 불가능한 구간은 개발 진단 후 빈 상태다. 비율은 수락한 값의 전체 개수 대비 %다. `binStatus(bin)`의 소비자 판정만 상태색 채움·기호·상태 범례로 표시하며 기준선으로 상태를 추론하지 않는다.
기호는 입력 순서에서 경계가 맞닿고 tone·label이 같은 연속 상태 bin(소비자가 상태를 부여한 0개 bin 포함)마다 가장 높은 첫 bin 위에 하나만 표시하며, 채움색·툴팁·키보드 표·CSV·상태 범례는 bin별 판정을 유지한다. 툴팁은 구간·개수·비율·상태 사유, 같은 데이터의 키보드 표와 CSV는 시작·끝·개수·비율·상태(기호 포함)·사유를 제공한다. 관측값이 없는 명시 bin의 0도 데이터이며 입력이 비면 기존 빈 상태를 쓴다. 표·CSV·이미지 복사·인쇄는 기존 프레임과 권한 게이트를 재사용한다. Brush·드릴·Zoom·Compare·Annotate는 제공하지 않는다.

**sankey (Decided, #4525):** [생키 옵션](16-05-sankey-options.md)이 입력 형식, 값의 규칙, 나누기·묶기·접기, 선택을 정한다.

- `ScatterSpec.selectedId`: 점 선택(`onSelectedChange` 없으면 클릭·초기화·Brush 뒤 ID·Context 변경까지 로컬 유지). `onSelectedChange?: (id: string | null) => void`를 주면(`markSelection` 없을 때) `selectedId`만 주인이며 클릭·표·초기화(`null`)를 알리고 Brush는 없다. `groups[].soft?: boolean`은 옅은 색, `xTitle?: false`는 x축 제목만 숨긴다. `timeView`가 있으면 다섯째 묶음부터도 `color`를 지키고 범례 옆 설명이 남은 폭을 쓴다. 이때 `standard` chrome 단독 패널에서는 도구와 설명·힌트를 패널 머리에, `metricVersion`을 바닥글에 둔다.
- `AnalysisChartProps.showSelectionSummary?: boolean`: 기본 `true`. `false`면 차트 아래 선택 요약 줄을 숨긴다. `legendCaption`은 범례 옆 남은 폭을 쓰고 잘릴 때 전체 글을 제공한다.
- `BoxPlotSpec.selectedId` / `ParetoSpec.selectedId`: 그려진 그룹·원본 항목 선택(ID나 전역 Context 변경까지 로컬 유지).
- `HistogramSpec.yMax` fixes the count-axis maximum when the bins describe a subset of a common population. Set `markContinuity` with stable bin edges to retain marks between snapshots. Counts draw at their final value on the next paint. A changed bin series or zoom policy uses the ordinary chart replacement rules.
- `HistogramSpec.selectedBin`: 시작·끝이 같은 bin 선택. 클릭·표 선택·초기화 가능, 경계나 전역 Context가 바뀔 때까지 로컬 선택 유지.

네 선택 prop에서 `null`·그려지지 않은 값은 선택 없음이며, 생략하면 기존 동작을 유지한다.
`AnalysisChart`가 선택 prop을 따르는 동안 빈 상태를 표시하면 아무 항목도 선택하지 않으며 선택 요약도 숨긴다.

**직접 범위(`directRange`):** `directRange`의 `onChange`는 화면에서 쓸 범위를 소비자에 전달한다. 차트가 `range` 출력(`analysisSelectionOutput`)도 선언하면 범위의 주인은 출력이고 `value`는 쓰지 않는다. 직접 고른 범위도 주소에 남아야 뒤로 가기로 돌아오고 다음 분석의 입력이 되기 때문이다. 출력이 있을 때 차트는 다음을 지킨다.

- 끌기, 띠의 첫 번째 누르기와 누르고 있는 손잡이 키는 미리 보기다. `onChange(범위, 'drag')`만 부르고 출력은 그대로 둔다. 그동안에는 출력의 범위 대신 미리 보는 범위를 그린다.
- 손을 떼기, 띠의 두 번째 누르기, 키를 놓거나 손잡이를 떠나기는 확정이다. `onChange(범위)`를 부르고 출력을 Brush와 같은 경로로 한 번 쓴다. 출력에 이미 있는 범위면 쓰지 않는다.
- 고른 범위의 더블클릭과 손잡이의 Escape는 출력을 한 번 지우고 `onChange(null)`을 부른다.
- 조작이 취소되면 쓰지 않고 `onChange(출력의 범위)`를 부른다. 첫 번째 누르기 뒤에 다른 곳을 누를 때도 같다.
- 출력의 범위는 어디서 골랐든 직접 범위의 손잡이로 그려 바로 조절할 수 있게 하고, 같은 범위를 Brush 표시로 겹쳐 그리지 않는다. 쓰기가 거절되면 출력의 범위를 다시 표시한다.
- [공유 주소의 구간 강조](16-12-analysis-selection-feed.md)는 확정할 때 같은 이력 단계에서 지우고, 점 강조는 남긴다.

`range` 출력이 없으면 범위의 주인은 소비자다. 직접 조작을 시작하면 현재 축에 그릴 수 없는 값까지 기존 Brush 선택과 공유 주소의 구간 강조를 지우고, 점 강조는 남긴다. 직접 범위는 화면에만 남는다. 두 채널 값이 있을 때 차트는 Brush 범위를 먼저 표시한다.

끄는 동안 축의 범주나 가로 좌표계가 바뀌거나 포인터 캡처 또는 창 포커스를 잃으면 끌기 전 범위를 복원한다. 차트의 높이나 세로 위치만 바뀌면 끌기를 이어 간다. 끌기 전 범위를 현재 축에 표시할 수 없으면 범위를 지운다. 소비자가 끌기 전 값이나 현재 끌기에서 차트가 전달한 값과 다른 `value`를 주면 끌기를 끝내고 새 값을 바로 표시한다. 이때 `onChange`는 호출하지 않는다. 출력이 주인일 때는 끄는 동안 주소의 범위가 바뀐 것이 그 경우이고, 소비자가 미리 보기를 거두도록 `onChange(새 범위)`를 부른다.
