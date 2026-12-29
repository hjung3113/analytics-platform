### 종류별 상호작용

`AnalysisChart`의 `ChartSpec`은 종류와 입력 데이터의 유효 조합을 고정한다([ADR-0058](../../adr/0058-analysis-chart-spec-union.md)). 기존 line/bar `AnalysisChartFrame` 소비자는 그대로 유지한다.

`AnalysisChart.emptyContent`로 데이터가 없는 차트의 본문을 지정할 수 있다. 이 본문이 표시되는 동안 차트 범례와 범례 설명을 숨긴다. 생략하면 기존 `emptyText` 또는 SDK 빈 상태 문구를 사용한다. `hideWhenEmpty`는 빈 차트를 숨기는 데 우선 적용한다.

**범례는 플롯이 말한 이름을 되풀이하지 않는다.** 상자그림의 그룹, 생키의 항목, 히스토그램의 «개수»는 범례에 없다. 상태, 한계, `null` 견본은 남는다. 남는 것이 없으면 범례 줄도 그 접근 가능한 묶음도 두지 않는다.

**저장되는 차트 설정 `ChartConfig` v1 ([ADR-0176](../../adr/0176-user-analysis-menu-one-definition-two-homes.md)).** 설정으로 만든 패널(`panels`의 `source.kind: 'chart'`)이 저장하는 값이다. 그리는 입력(`ChartSpec`, Chart Frame props)과 따로이며, 종류·필드 매핑·옵션만 담는다.

- 종류는 `line`·`bar`. `x`(필드와 `time`/`category`), `measures`(1–8개, 필드는 서로 다름), 선택 `split`(차원 값마다 계열 하나, 이때 측정 하나), `orientation`(`horizontal`은 범주 축 막대만), `stack`(`none`/`stack`/`percent`), `areaFill`(선 차트만 — 막대 설정에는 `false`도 두지 않는다), `valueFormat`(`number`/`percent`와 소수 자릿수 0–6). 오른쪽 축 측정은 세로·쌓지 않은 차트만.
- 날 값이 `JSON.parse`가 만드는 평범한 데이터여야 한다(getter·심볼·숨은 키·배열의 이름 붙은 키·`undefined`·순환 없음). 검사한 값이 곧 저장·전송되는 값이다.
- 닫힌 형식이다: 모르는 키를 거부하므로 데이터 배열·행·hex·px·글꼴 값이 들어갈 자리가 없다. 색은 계열 토큰 이름(`chart-series-1`–`4`)만 받고, 없으면 순서대로 정한다. 숫자 표시는 함수가 아니라 서술자다.
- `invalidChartConfig`(`@ap/contracts`)와 `chartConfigSchema`(`@ap/contract-schemas`)가 같은 규칙으로 판정하고, 서버·HTTP 어댑터·mock 저장소는 이 판정으로 저장을 거부하거나 저장된 값을 읽을 수 없음(`panelsUnreadable`)으로 연다.
- 그리기: `resolveChartConfig(config, rows, fieldMeta, lang)`(`@ap/components`, 순수 함수)가 Chart Frame props(`series`·`unit`·`xType`·`orientation`·`stackMode`·`areaFill`·`reaggregation`·`valueFormat`·`decimals`·`vertical.rightAxis`·`metricVersion`)를 낸다. 서술자에 소수 자릿수가 없으면(자동) `valueFormat`과 `decimals`를 둘 다 내지 않고 차트가 [수의 자릿수](16-00-value-labels-and-totals.md)를 정한다. 선·막대의 그리는 입력은 이 props다(ADR-0176의 `ChartSpec` 자리). 차트 id·제목·Trust·콜백은 메뉴가 그대로 넘긴다. 계열은 측정 순서, `split`이면 처음 나온 값 순서이며, `split` 계열은 모든 x를 갖고 행이 없는 x는 배치용 `null`과 `noRecord`를 함께 넘겨 표·툴팁·범례가 «데이터 없음»으로 구분하고 지점 선택기에는 올리지 않는다.
- 고치지 않고 거부한다(`status: 'problem'`, `field`는 걸린 필드): 필드 메타 없음(`unknown-field`), 측정이 선언한 단위 없음·빈 단위(`missing-unit`; 무차원 측정도 `배`·`건`·`ratio`처럼 단위를 선언하고, 백분율 서술자여도 같다), 한 축에 단위가 둘(`mixed-units`, 그 축 첫 측정과 다른 첫 측정), 모든 측정이 오른쪽 축(`right-axis-only`), 백분율 쌓기에 백분율 서술자(`format-conflict`: 쌓기는 합한 양의 몫을, 선택기는 양을 원래 단위로 보이므로 3이 `300 %`로 읽힌다), `sum`이 아닌 측정 쌓기(`not-additive`), 유한수가 아닌 측정·백분율 쌓기의 음수·벽시계 시각(`YYYY-MM-DDTHH:mm:ss`)이 아닌 time x·빈 category x·빈 split 값(`bad-value`), 같은 점의 행 둘 또는 숫자와 글자가 같은 이름으로 그려지는 x·split 값(`1`과 `'1'`, `duplicate-point`). 행 값과 필드 메타는 자기 키만 읽는다. 백분율 서술자는 값을 ×100한 백분율 점수로 그리고 단위를 `%`로 둔다. 축 눈금·툴팁·선택기·CSV가 0.5를 모두 `50 %`로 읽고, 점 콜백도 그린 값(50)을 받는다. `areaFill`은 준 값 그대로 넘기고, `split` 계열 색은 측정 토큰부터 순서대로 돈다. 사유 문구는 메뉴가 정한다.

**메뉴가 선언한 지표·기준으로 만드는 차트 패널 ([ADR-0176](../../adr/0176-user-analysis-menu-one-definition-two-homes.md)).** 메뉴는 `MenuMeta.chartFields`에 사용자가 고를 수 있는 지표와 기준을 선언한다. 선언하지 않은 메뉴의 패널 추가는 지금과 같다.

- 지표 `{ id, label, unit, reaggregation, metricVersion?, permission?, breakdowns? }`, 기준 `{ id, label, dimension }`, 선 차트용 시간 필드 `time?: { field, label }`. 분석 데이터셋의 필드 설명과 같은 모양으로 맞춰 데이터셋 단계에서는 원천만 바꾸는 것이 계획이다(데이터셋 필드 계약은 아직 코드에 없다). `id`와 `time.field`는 메뉴의 차트 조회가 돌려주는 행의 필드이자 저장되는 `ChartConfig`의 필드라 한 이름 공간을 쓴다. `createRegistry`가 이름 겹침, 빈 라벨·단위, 모르는 `reaggregation`, 권한 형식, 지표의 `breakdowns`가 가리키는 기준, 기준 `dimension`의 형식(코드 패널 출력 차원과 같은 규칙, 200자 이하)을 검사한다.
- 차트 하나에 지표 하나(Decided). 종류는 선·막대만이며 아직 못 만드는 종류는 목록에 두지 않는다. 선은 `time` 위에 지표를 그리고 기준 값마다 계열 하나(`split`), 막대는 기준을 범주 축으로 그리고 고른 값을 기준 `dimension`의 `set` 분석 선택(출력 키 `selection`)으로 낸다. 메뉴의 차트 조회는 선이면 시각·기준 값마다, 막대면 기준 값마다 한 행을 돌려준다. 쌓기는 선의 기준 계열만이고 `sum` 지표만 된다. 백분율 쌓기는 지표가 음수 없음을 선언할 수 있을 때 연다. 기본 제목은 «지표 · 기준»이며 저장하지 않고 선언에서 읽는다.
- `chartPanelProblem(fields, draft, granted)`가 조합마다 첫 사유를 ko/en으로 돌려준다: 없는 지표·기준, 지표 권한 없음, 지표가 그 기준을 내지 않음, 시간 필드 없는 메뉴의 선, `sum`이 아닌 지표 쌓기, 막대 쌓기, 아직 덜 고름(`incomplete`). 권한 판정 `granted`는 필수라 권한을 모르는 호출이 보호된 지표를 통과시키지 않는다. 패널 추가의 칩 흐리기와 패널 설정 서랍이 같은 함수를 쓴다. 지표 칩은 지표만으로 판정하므로 아직 고르지 않은 기준 때문에 흐려지지 않으며 `incomplete`인 칩은 고를 수 있다. «더하기»는 `null`일 때만 켠다.
- `createChartPanel`이 `chart` 인스턴스를 만들고(`nextChartPanelId`가 `chart-<n>` id, 저장 규칙에 맞지 않는 id는 예외), 저장된 뷰를 열 때 `readChartPanel(fields, instance, granted)`이 저장된 설정과 출력이 지금 선언으로 만들 것과 정확히 같은지 대조한다. 메뉴가 지표·기준을 없앴거나 권한이 사라졌으면 그 사유를, 시간 필드·매핑·옵션·출력 차원이 달라졌으면 `changed`를 돌려준다. 그 패널만 사유를 보이고 나머지는 그리며, 저장된 인스턴스와 선택 출력은 바꾸지 않는다. `chartFieldMeta(fields, lang)`는 그리기의 필드 메타데이터를 낸다. 데이터 조회는 메뉴가 선언한 조회 하나이며 SDK가 클라이언트에서 합치지 않는다.
- 모양 키: 초안 `ChartPanelDraft`는 `ChartConfig`와 같은 이름의 모양 키를 든다 — 선은 `stack`·`areaFill`(`true`는 모든 선을 채움, `false`는 채우지 않음, 없으면 차트가 정함 — 실선 하나면 채움), 막대는 `orientation`·`color`(지표 하나의 계열 토큰), 둘 다 `decimals`(숫자 서식의 소수 자리, `CHART_PANEL_DECIMALS` 0–6, 없으면 차트가 정함). `createChartPanel`은 초안 종류의 키만, 그리고 기본값(`stack: none`, `orientation: vertical`, `chart-series-1`, 키 없는 `areaFill`·소수 자리)이 아닌 키만 쓴다. 그래서 모양을 건드리지 않은 패널은 1단계와 같은 설정을 저장한다. 호출자가 들고 있는 초안은 다른 종류의 키도 남지만, 저장된 설정에서 다시 읽은 초안에는 그 종류의 키만 있다. 모양은 출력을 바꾸지 않는다. `readChartPanel`은 저장된 설정에서 기본값으로 적힌 키를 없는 것으로 보고 대조하며, 초안이 들 수 없는 값(백분율 쌓기, 백분율 값 형식, 오른쪽 축, 선 차트의 `color`, 소수 자리 없는 `valueFormat`)은 `changed`다. 백분율 값 형식은 0.25를 25 %로 그리는데 지표 선언이 값이 0–1 비율인지 말할 수 없어(0–100 지표면 2500 %) 내지 않는다. 지표 선언에 단위나 비율 범위가 생기면 연다.
- `PanelAddMenu`에 `chartFields`를 전달하면 팝오버의 «종류로 만들기»는 접힌 상태로 시작한다. 펼치고 종류를 고르면 지표·기준이 나타나고, 유효한 조합의 제목을 미리 본다. Tab은 검색·검색 지우기(입력값이 있을 때)·복구 동작(있을 때)·고정 체크·«종류로 만들기»·펼친 칩 그룹·활성화된 «더하기»를 차례로 방문한다. «패널 추가»는 Enter·Space·↓로 열린다. 칩 그룹 안에서는 화살표가 초점만 옮기며(↑↓는 칩 줄 단위) Space/Enter로 고른다.
- «패널 추가»와 «새 패널» 팝오버는 [패널 추가 목록](../layout/12-08-panelworkspace.md#128-panelworkspace-decided-adr-0067-결정-391822)의 검색과 키보드 동작을 따른다. 차트와 분석 선택 칩에서 여는 «새 패널»은 종류 그림을 쓰는 좁은 미리보기를 표시한다. Esc는 목록을 연 «패널 추가», «새 패널» 또는 분석 선택 칩의 ⋯ 버튼으로 돌아간다.
- «더하기»는 `onAdd(id, pin, instance)`로 차트 인스턴스를 넘긴다. `nextChartPanelId`에는 항목 id, `shown`, 닫히거나 숨겨진 인스턴스까지 메뉴가 넘긴 `existingIds`를 사용한다. 메뉴가 인스턴스를 배치하고 저장하며, `pin`은 목록 추가와 같은 체크 값을 쓴다.

| 종류 | Zoom | Brush·선택 | Reset | Compare | Annotate | Export | Drill | 표로 보기 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| heatmap | — | 클릭·사각 끌기·표 체크박스로 셀 다중 선택 | 선택 해제 | — | — | manifest `features.export` | 단일 선택 요약·표 행의 상세 버튼 | 같은 셀 데이터·선택·상세 |
| donut | — | 클릭·표 체크박스로 한 항목 선택, 재클릭 해제 | 선택 해제 | — | — | manifest `features.export` | 단일 선택 요약·표 행의 상세 버튼 | 같은 구성비 데이터·선택·상세 |
| scatter | — | 클릭·사각 끌기·표 체크박스로 점 다중 선택(범주 칸 안 지터 포함) | 선택·끌기 영역 해제 | — | — | manifest `features.export` | 단일 선택 요약·표 행의 상세 버튼 | ID·그룹·양축 값과 단위·미측정·선택·상세, 선택 범주 모드의 그룹·짧은 라벨·하한·상한, 소비자 상태·사유 |
| boxPlot | — | 박스·중앙값·이상치 클릭·표 체크박스로 한 그룹 선택, 재클릭 해제 | 선택 해제 | — | — | manifest `features.export` | 단일 선택 요약·표 행의 상세 버튼 | 그룹·다섯 통계·n·이상치·미측정·선택·상세 |
| pareto | — | 막대 클릭·표 체크박스로 항목 다중 선택, 누적선은 선택하지 않음 | 선택 해제 | — | — | manifest `features.export` | 단일 실제 항목 선택 요약·표 행의 상세 버튼, 기타는 없음 | 표시 순서의 값·누적 %·기타·선택·상세 |
| histogram | — | `selectedBin` 제공 시 클릭·표 체크박스로 bin 선택 | 같은 경우 선택 해제 | — | — | manifest `features.export` | — | 구간 시작·끝·개수·전체 대비 비율·소비자 상태·사유, 키보드 접근 가능 |
| sankey | — | 항목·띠 클릭, 방향키·Home/End와 Enter, 표 체크박스로 하나 선택, 재클릭·Escape 해제 | 선택 해제, 나누기·단계 수를 선언한 처음으로 | — | — | manifest `features.export` | 선택 요약의 «‹부분›별로 나누기»·«합치기»(부분의 합이 값과 맞는 항목만) | 경로 분포(순서를 아는 형식)·항목·흐름의 값과 전체 대비·선택 |
| topNBar | — | 막대 클릭으로 선택, Ctrl(⌘)/Shift+클릭으로 추가, 표 체크박스 | 선택 해제 | — | — | manifest `features.export` | 더블클릭·Enter·요약 및 표 행의 상세 버튼 | 표시 TopN과 같은 순서·값·선택·상세 |
| LaneTimeline (별도 API) | Ctrl/⌘+wheel·버튼·키보드 확대, drag 이동 | 클릭·방향키/Enter 단일 선택, Escape 해제; 선택 `rangeBrush`면 `구간 선택`·drag·Shift+←/→ 시간 구간 | 시간 viewport 초기화 | — | — | manifest `features.export`(CSV·이미지) | — | 방향키/Home/End 탐색·DOM 텍스트 요약·구간 표(줄·시작·끝·상태·길이) |

`ChartSeries.step`의 `'start' | 'middle' | 'end'`는 선의 계단 위치를 정한다. 생략하면 직선으로 연결하며 결측 지점은 연결하지 않는다. `AnalysisChartFrame.vertical.yFit`은 세로 선 차트의 왼쪽 Y축을 값 범위에 맞추고, 선언된 축 확장 범위도 포함한다. 생략하면 기존 0 기준을 사용한다.

`AnalysisChartFrame`은 시간축 눈금을 관측된 버킷 경계에 놓는다. 버킷 간격을 추론할 수 있으면 표시 구간과 차트 폭에 맞춰 버킷 간격의 배수를 사용한다. 그 간격으로 표시 구간에 눈금이 하나도 나오지 않으면 구간의 첫 관측 버킷을 기준으로 삼는다. 관측 시각이 하나뿐이면 그 시각에만 눈금과 라벨을 표시하고 축 범위는 자동으로 정한다.


분석용 `Timeline`의 휠·끌기·키는 [차트 조작 목록과 단축키](16-16-chart-actions-and-keys.md)를 따른다.
