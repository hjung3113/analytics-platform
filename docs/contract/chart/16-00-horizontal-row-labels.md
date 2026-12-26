### 가로 막대의 행 라벨

**가로 막대의 행 라벨.** `AnalysisChartFrame.horizontal.rowLabels?: { name: string; text: (category: string) => string | undefined }`는 가로 범주 막대의 행마다 표시할 글을 범주 키로 받는다. `undefined`인 행은 라벨을 그리지 않고 해당 열을 비운다. `name`은 툴팁의 줄 이름이자 접근 가능한 표와 CSV의 열 이름이다. 막대 오른쪽 끝과 `startAlign`의 레인 끝에 라벨을 붙이고, 값이 모두 없으면 값 축 시작점에서 `emptyCategoryLabel` 대신 그린다. 그리는 글을 표시 글꼴로 재어 오른쪽 여백을 확보한다. 왼쪽 행 식별 열(행 그룹 포함)과 최소 플롯 폭(32px)을 먼저 두고 라벨은 남는 폭만 쓴다. 고정 행 간격(`rowPitch`)에서 차트가 그보다 좁으면 행 라벨 칸도 줄여 양쪽 여백의 합이 차트 폭을 넘지 않는다. 가장 긴 글이 남는 폭에 전부 들어가지 않으면 그 차트는 행 라벨을 하나도 그리지 않고 라벨의 자리를 막대에 준다. 줄인 값은 다른 값으로 읽히고, 한 행만 빠지면 그 행에 값이 없는 것으로 읽히기 때문이다. 이때 값이 모두 없는 행에는 `emptyCategoryLabel`을 그린다. 툴팁·표·CSV에는 언제나 전체 글을 담는다. 선언 패널에서 값이 같고 글이나 `name`만 바뀌어도 막대 끝 글과 툴팁이 새 글을 따른다. Top N으로 빠진 행과 합성 «기타»에는 라벨이 없고, `hideEmptyCategories`로 가린 행의 라벨은 표·CSV에 남긴다. 누적 막대에서 `valueLabels: 'total'` 또는 `'both'`의 합계가 활성화되면 같은 자리를 쓰므로 합계가 우선하며 개발 진단을 낸다. 옵션을 생략하면 기존 출력을 유지한다.

**범주 차트 도구 문구 (Decided).** 범주 차트의 툴바는 Chart Frame과 같은 `구간 선택`·`초기화` 버튼을 같은 순서로 쓴다. 전체형은 아이콘과 글자, 간소형은 같은 접근 이름의 아이콘 버튼이다.

**히트맵 null 라벨과 셀 강조 (Decided).** `HeatmapSpec.nullLabel?: string`은 값이 null인 셀의 범례, 툴팁, 표·CSV, 접근 가능한 요약과 선택 항목에 쓰인다. 기본값은 현재 언어의 «미측정»/“Not measured”이다. `HeatmapCell.actionable?: boolean`을 `false`로 지정하면 그 셀의 상세와 실행을 끈다. 생략하거나 `true`이면 차트에 선언된 셀 동작을 따른다. `false`인 셀도 차트·표·CSV에 표시되며 선택할 수 있다. 비어 있는 좌표와 범주 id 라벨의 의미는 별도다. `selectedCell?: { x: string; y: string; label?: string } | null`은 두 축의 라벨로 셀 테두리와 선택 요약·동작의 기본 대상을 정한다. 테두리·선택 요약·실행 대상은 항상 같은 셀을 가리킨다. 선택 요약에는 제어 셀의 기본 라벨 또는 `label`을 표시한다.
`cellActivation`을 선언한 히트맵에서 표 체크박스로 로컬 선택을 갱신해 값이 있는 셀 하나만 남으면, 그 셀을 테두리·요약·동작에 우선 사용한다(처음부터 값이 null인 셀만 체크한 경우는 제외한다). 이미 표에서 고른 셀은 (1) 캔버스 클릭·Brush로 다시 고르거나, (2) 메뉴가 준 `selectedCell` 값(`x`/`y` 기준)이 바뀌거나, (3) 새 데이터에서 그 셀의 좌표가 사라지거나 표 선택을 비울 때까지(체크 해제·초기화·다중 선택) 유지되며, 그 뒤에는 제어값을 따른다. 고른 셀이 데이터에 남은 채 값만 null로 바뀌거나 다시 채워져도 테두리·요약·대상은 그 셀에 머무르며, `선택 지점 실행`은 제어된 미확인 셀과 마찬가지로 Brush 모드가 꺼져 있고 선택한 셀이 있으며 그 셀의 `actionable !== false`일 때 활성화하며, 선택 요약의 상세 버튼은 Brush 모드와 관계없이 선택한 행에 드릴 콜백이 있을 때 활성화한다. 캔버스 클릭이나 Brush로 로컬 선택을 갱신하면 제어값을 따른다. 제어값이 null이고 실행할 표 선택도 없으면 테두리 강조가 사라지고 «선택 없음»을 표시하며 셀 동작을 비활성화한다. `selectedCell`을 생략하면 차트의 로컬 선택 테두리와 선택 요약·동작을 쓴다.

**히트맵 기준점 라벨 (Decided).** 발산형 `scale.pivotLabel?: string`은 메뉴가 정한 기준점 범례 문구이며, 생략하면 기존 `{pivot} 목표`를 표시한다.

**가로 막대의 행 포커스와 `rowPitch`([ADR-0079](../../adr/0079-chart-row-focus-row-pitch.md)).** `orientation="horizontal"`의 `horizontal`에 선언한다. 시간축에서는 무시하고 개발 중 경고한다.
`activeCategory`가 있으면(`null` = 행 없음) 프레임은 그 행만 강조하고 스스로 강조 상태를 바꾸지 않는다 — 막대 클릭은 `onActiveCategoryChange(category, 'pointer')`, 지점 선택기의 이동은 `(category, 'keyboard')`만 부르며 소유자는 메뉴 하나다.
강조는 색만이 아니라 그 행 막대의 테두리와 굵은 범주 라벨이고, 선택 요약이 `활성 행`을 적는다.
`activeCategory`가 없으면 강조는 없고 기존 동작 그대로이며, 콜백만 주면 강조 없이 클릭·이동만 알린다.
행 포커스와 `pointActivation`은 별개다. 클릭은 지점을 선택하고 행 콜백을 부른다. 더블클릭과 Enter, 또는 `선택 지점 실행`이 활성화를 실행한다.
`rowPitch`(px, 최소 24 — WCAG 2.2 2.5.8 대상 크기, 미만은 24로 올리고 개발 중 경고)는 차트 높이를 `행 수 × pitch + 축 여백`으로 만들고(`rowPitch`에서는 `containLabel` 없이 고정 격자 — 왼쪽 라벨 여백 140px, 행 영역이 정확히 `행 수 × pitch`라서 행 i의 윗변이 격자 위 여백 + i × pitch다) 플롯 상자가 주어진 `height`/`size`(`fill` 포함)만큼의 창으로 안에서 세로 스크롤한다. 메뉴가 패널 높이를 맞출 때는 같은 계산을 공개한 `rowPitchChartHeight(rows, pitch)`를 쓴다(패널 머리·범례 제외).
수정키 없는 휠은 가장 가까운 스크롤 컨테이너, 곧 이 안쪽 상자를 스크롤하고 끝에서 바깥으로 넘어간다([위 휠 규칙](16-00-analysis-chart-contract.md#16-analysis-chart-contract) 그대로).
**`rowPitch`에서는 범주 `dataZoom`(Shift+휠, `확대` 버튼)이 꺼지고 Brush는 유지한다** — viewport 모델이 둘이면 선택 요약·Brush 범위·내보내기가 어느 창 기준인지 모호해진다. `rowPitch` 가로 막대는 병합 갱신 때 막대가 다시 자라 클릭·더블클릭이 빗나가지 않도록 첫 그리기와 갱신 모두 진입 애니메이션을 끈다(`animationDuration: 0`). `markContinuity`를 켠 호환 갱신은 같은 범주 키의 막대를 유지하고 새 위치와 크기를 즉시 표시한다.
`revealActive`는 `activeCategory`가 밖에서 바뀔 때 그 행이 창 밖이면 `격자 위 여백 + 인덱스 × pitch`로 스크롤하며(순수 `revealScrollTop`) 포커스는 옮기지 않고, 프레임 자신의 클릭에서 온 변경은 스크롤하지 않는다.
`rowPitch`가 없다가 `revealActive`·`activeCategory`가 있는 채로 생기면 그 행을 다시 드러낸다(새 스크롤 상자는 맨 위에서 시작한다).
`activeCategory`가 밖에서 바뀌면(프레임 자신의 보고가 아닌 변경) 선택 지점, 곧 지점 선택기와 `지점 동작`의 대상도 그 행으로 옮긴다: 지금 선택한 시리즈의 그 행 지점이 `isPointSelectable`이면 그것, 아니면 그 행의 첫 선택 가능 지점이다.
포커스는 옮기지 않고, `null`은 선택을 그대로 두며, 프레임 자신이 이미 그 행을 선택한 변경은 다시 옮기지 않는다.
`rowPitch`가 **없는** 가로 범주축은 행이 낮으면 범주 라벨을 [글자 자리](16-15-text-fitting.md) 규칙으로 솎고, `rowGroups`도 없으면 이름의 폭은 캔버스의 3분의 1까지 쓴다.
`rowPitch`가 있으면 행이 글자 한 줄보다 낮을 때만 솎고, 정해진 여백에 맞춰 같은 규칙으로 두 줄로 적거나 줄인다.
프레임은 행 수 상한을 두지 않는다: 메뉴가 엔드포인트의 `limits.maxRows`로 자르고(§15 행 상한, §19 `too_large`) 전체 데이터를 프런트로 보내지 않는다(§27).

**행 이름 여백 `horizontal.rowLabelWidth`(옵트인).** `rowPitch`이고 `rowGroups`가 없는 행에서만 왼쪽 라벨 여백을 바꾼다: 없음 = 140px(기존 차트 전부 그대로), 숫자 = 그 px(최소 32), `'auto'` = 가장 긴 행 이름 폭(상한 140px, 그보다 긴 이름은 [글자 자리](16-15-text-fitting.md) 규칙으로 맞춤). 기본값을 바꾸지 않는 이유: 모든 메뉴의 가로 막대 배치가 함께 바뀐다. 좁은 패널(앞 단계 차트 등)이 `'auto'`로 켠다.

**오른쪽 값 축(`ChartSeries.axis`·`vertical.rightAxis`).** 선택 옵션이며 쓰지 않으면 옵션 출력과 버튼이 지금과 같다. `ChartSeries.axis?: 'left' | 'right'`(없음 = 왼쪽)와 Frame의 `vertical.rightAxis?: { unit: string; valueFormat?: (v: number) => string }`로 시간 단위와 비율처럼 단위가 다른 시리즈를 한 차트에 겹친다. 두 축의 척도는 서로 독립이고(각각 0부터), 오른쪽 축은 격자선을 그리지 않고 [단위의 자리](16-15-text-fitting.md#단위의-자리) 규칙으로 자기 단위를 축 이름이나 단위 줄에 쓴다. `compareSeries`도 자기 `axis` 필드를 따른다. 툴팁 값·지점 선택기·표·선택 요약(n·avg·max)은 **시리즈마다 자기 축의 단위와 `valueFormat`**(`vertical.rightAxis.valueFormat`, 없으면 Frame의 `valueFormat`)을 쓰고, 표로 보기와 CSV의 값 열 머리는 `이름 (단위)`로 쓴다. 서로 다른 축의 값은 어디서도 더하지 않는다. `markLines`는 왼쪽 축에 남고 기존 단위 걸러내기도 그대로다. Brush·Zoom은 x만 대상이라 영향이 없다. **세로(시간·범주) 비누적 차트에만 적용한다:** `orientation="horizontal"`은 범주가 y축이라 값 축이 하나이고, 누적은 서로 다른 척도의 값을 한 막대에 더할 수 없기 때문이다. 가로 범주 차트에 `axis: 'right'`가 있거나 세로 누적 차트에 오른쪽 축을 선언하면 모든 시리즈를 왼쪽에 그리고 개발 중 경고한다. `axis: 'right'`인 시리즈가 있는데 `rightAxis`가 없을 때도 왼쪽에 그리고 개발 중 경고한다.

