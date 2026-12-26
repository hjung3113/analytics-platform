# Charts design rules

[Shared platform design](../../../../../DESIGN.md)

차트는 기본 그리기 지속 시간이 0이며 엔진에 고정된 효과는 [Chart §16 그리기 모션](../../../../../docs/contract/chart/16-02-mark-axis-grid-defaults.md)에 있다.

### Chart and linked kpi states

| Family | Hover / pressed / selected | Focus / disabled / busy |
| --- | --- | --- |
| Chart·linked KPI | series/outline 강조; 의미 색 바꾸지 않음 | actionable mark만 focus/drill-down; 동일 tooltip/table 접근 |

## Charts

[차트 고르기](../../../../../docs/contract/chart/16-04-choosing-a-chart.md#차트-고르기)

[06 §16](../../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)과 [§26](../../../../../docs/contract/platform-ui-contract/26-accessibility-baseline.md#26-accessibility-baseline)의 Chart Frame/interaction 계약을 따른다. 모든 차트에는 **title, unit, textual summary, 동일 데이터 table 접근 경로**가 있다. legend는 이름+선 모양/기호+색을 제공한다. Tooltip은 hover와 keyboard focus에 대응하고 label/value/unit을 포함한다. passive mark에 가짜 pressed 동작을 넣지 않는다.<a name="rule-chart-text-alternative"></a><!-- cite: textual summary, 동일 데이터 table 접근 경로 -->

기본 범주 색 순서는 `chart-series-1` → `chart-series-2` → `chart-series-3` → `chart-series-4` → `chart-series-5`다. 다섯 번째 자동색은 도넛과 생키에 적용한다. 기존 `chart-blue` / `chart-teal` / `chart-green`도 계속 유효하다(`chart-purple`은 sdk-v0.48.0에서 제거, `chart-series-3`을 쓴다). series fill 정체성은 `chart-*`, 범주 구분은 `cat-*`, 상태 판정은 별도 label vocabulary로 표현한다. `chart-status-*`는 실제 판정일 때만 쓴다. 얇은 line/outline mark는 `chart-*-stroke` 별칭을 쓰고 legend도 같은 stroke 색을 사용한다. 이전 기간의 `cat-amber` 선·외곽선 마크는 `cat-amber-stroke` 별칭을 쓴다. stroke 별칭은 EChart의 JS 매핑(`chartTheme.ts` `strokeAliases`)으로만 쓰며 Tailwind 유틸리티가 아니다. 기준선은 `text-secondary` 점선과 label을 쓰고 null은 빗금으로 구분한다. 막대와 영역, series symbol, 선택/annotation fill은 기존 fill token을 유지한다. P50 solid / P95 dashed처럼 색 이외의 구별을 유지한다. 선택/brush/drill-down이 전역 Context를 바꾸는지는 명시적으로 구분하고 단순 chart click으로 조용히 조건을 바꾸지 않는다.<a name="rule-chart-context-change"></a><!-- cite: 단순 chart click으로 조용히 조건을 바꾸지 않는다 --><a name="rule-chart-status-verdict"></a><!-- cite: `chart-status-*`는 실제 판정일 때만 쓴다 -->

마크·축·격자·상태 기호와 히트맵은 [Chart §16.02](../../../../../docs/contract/chart/16-02-mark-axis-grid-defaults.md)를 따른다.

Top N으로 묶은 기타는 차트 맨 끝에 `chart-remainder`로 표시하고, 툴팁과 표에 묶인 범주 수를 표시한다.
직교 축의 기준선과 기준 띠는 공통 `referenceMarks`로 선언한다. 기준 띠는 `text-secondary`를 옅게 채우고 라벨을 붙인다. 점선은 비교와 기준에 쓰며, 값만 적은 기준선 이름이 축 눈금과 같으면 중복해서 쓰지 않는다. 맞닿은 누적 막대·도넛·히스토그램 조각 사이는 6px 이상 조각에서 1px을 비우고 끝이 드러난 모서리만 둥글게 한다.

### 차트 참고 설계

결함 건수 막대는 0에서 시작하고 정수 눈금, 날짜, 단위를 표시한다. 축 최댓값은 데이터로 정한다. 대기열·진행률에서는 완료율과 성공률을 구별하고 분모가 없는 나머지는 표시하지 않는다. 제품 단계의 의미와 배치는 해당 화면에서 정한다.

### Chart label size discrepancy

| 역할 | 크기 / 굵기 | 글자색 | 사용 |
| --- | --- | --- | --- |
| 차트 마크 라벨 | 12px 이상 | 마크 대비에 맞는 토큰 | 막대 값·기준선·주석 |

[Chart §16.02 — Mark, axis and grid defaults](../../../../../docs/contract/chart/16-02-mark-axis-grid-defaults.md) · [CHART_MARKS and font resolvers](chartMarks.ts)

차트 기본 글자는 12px이다. 축 라벨·축 이름은 `--text-caption`, 마크 안 값 라벨은 `--text-chart-mark`를 쓰며 둘 다 12px 이상이다. 작은 다중 차트에서 상태 기호 자체에만 10px을 쓴다(`MARKER_SIZE`).<a name="rule-chart-status-glyph"></a>

### Chart color roles

| 플랫폼 token | 역할·사용 시점 |
| --- | --- |
| `chart-series-1` / `chart-series-2` / `chart-series-3` / `chart-series-4` / `chart-series-5` | 기본 범주 색 순서 |
| `chart-series-1-stroke` / `chart-series-2-stroke` / `chart-series-3-stroke` / `chart-series-4-stroke` / `chart-series-5-stroke` | 얇은 선·외곽선과 선 범례에 사용. 카드 대비 ≥3:1 |
| `chart-heat-seq-0..4` | 값이 낮음에서 높음으로 가는 순차 heatmap ramp |
| `chart-heat-div-0..4` | 목표와 방향이 정의된 경우의 diverging heatmap ramp |
| `chart-status-good` / `chart-status-warn` / `chart-status-critical` | 승인된 실제 판정의 상태색만; 작은 글자는 의미 label token을 사용 |
| `chart-no-data` / `chart-no-data-pattern` | 결측값은 0·최저값·기타와 구분해 빗금으로 표시 <a name="rule-chart-missing-value"></a><!-- cite: 결측값은 0·최저값·기타와 구분해 빗금으로 표시 --> |
| `chart-selection-outline` | 선택·hover 강조 외곽선; series 색 정체성은 보존 |
| `chart-median-on-fill` | 진한 box fill 위 불투명 median 선 |
| `chart-blue` / `chart-teal` / `chart-green` | series 정체성; 의미 있는 얇은 선 대비는 Chart stroke 결정 참고 |
| `chart-blue-stroke` / `chart-teal-stroke` / `cat-amber-stroke` | 얇은 line/outline mark와 해당 line legend 전용; fill과 작은 글자에는 쓰지 않음 |
| `chart-remainder` | 이름과 분모가 확인된 나머지 범주 |
| `chart-grid` | 보조 grid; 의미 있는 데이터 선에 쓰지 않음 |

[Palette and stroke values](../../../ui/src/styles/platform-tokens.css) · [Mark geometry](chartMarks.ts) · [Stroke decision and rollout contrast measurements](../../../../../docs/design/design-system-history.md#chart-stroke-contrast--decided-b-2026-10-04)

| token | 역할·사용 | 값 출처 |
| --- | --- | --- |
| `surface-hatched` (utility) | 결측 셀·범례의 대각선 빗금. 0·일반 중립 셀과 모양으로 구별 | `compat.css`; 기존 `--surface-sunken`·`--border-subtle` 색 변수를 사용해 테마를 따름. 새 색 token 없음 |

`AnalysisChartFrame`은 blue/teal/`chart-series-1…5`/amber 시리즈 선, 선 범례 견본, 브러시 외곽선에 해당하는 stroke 별칭을 쓴다. 막대·영역 채움과 선 위 심볼은 원래 채움 색을 유지하고, 그래서 툴팁 마커(심볼 색을 따름)도 채움 색이다. 녹색 계열의 얇은 선은 `chart-series-5`를 지정해 `chart-series-5-stroke`를 쓴다. `chart-green`은 채움 이름으로 쓴다.

### Chart legend and series encoding — Decided (B, 2026-10-04)

- Compare가 켜져 있고 현재 메뉴 manifest가 Compare를 제공할 때만 범례를 `현재 기간` / `이전 기간` 두 행으로 묶는다. 그 외에는 그룹 제목 없는 일반 범례다. 제목은 `@ap/kernel` i18n 사전을 사용한다.
- 시리즈 소비자는 `dashed`와 색을 선언한다. 현재 기간의 실선은 `'solid'`, 대시는 `[8, 4]`를 쓴다. 이전 기간의 비점선은 `[2, 2]`, 대시는 `[8, 3, 2, 3]`으로 변환한다. ECharts 선과 SVG 선 견본은 같은 dash 배열을 쓴다.
- 범례의 기본 자리는 플롯 위이며, 플롯에 이미 있는 이름은 넣지 않는다([Chart §16.5](../../../../../docs/contract/chart/16-05-interaction-by-chart-type.md)). 모든 범례는 같은 견본 부품(`ChartLegendSample`)을 써서 사각형·원·점선 칸·상태 기호는 12px, 선은 24px, 글자는 12px로 맞춘다. 값이 없는 자리의 견본은 그림에 그런 자리가 있을 때만 둔다([§16](../../../../../docs/contract/chart/16-00-horizontal-row-labels.md)). 막대의 미측정은 점선 칸, 끊긴 선과 데이터 없음은 열린 꺾쇠로 표시한다. 옆 범례가 있는 도넛은 고리와 범례를 함께 카드 가운데에 둔다. 낮은 패널에서는 위아래 범례가 한 줄까지 줄고 나머지는 «+N»에서 연다([낮은 패널](../../../../../docs/contract/chart/16-03-fill-height.md#낮은-패널)).
- 채움 견본은 [Chart §16.02](../../../../../docs/contract/chart/16-02-mark-axis-grid-defaults.md)를 따른다. 외곽선에는 stroke 별칭을 쓴다. 이름 있는 나머지 `chart-remainder`는 `border-control`로 둘러싼다.
- `cat-amber-stroke`는 이전 기간 amber 차트 선·외곽선에만 쓰며 작은 글자에는 쓰지 않는다. P95/reference `markLine`과 라벨은 모든 경우 `text-secondary`다.

막대 안 값 label은 흰 글자 4.5:1을 넘는 blue·teal·green·magenta에 `text-on-accent`, 주황(흰 3.83:1, 진한 글자 4.63:1)과 회색 기타에 `text-primary`를 쓴다(`chartValueLabels.ts`).

[Legend rollout examples and decision](../../../../../docs/design/design-system-history.md#chart-legend-and-series-encoding--decided-b-2026-10-04)
