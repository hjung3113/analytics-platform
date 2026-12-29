### 분석 선택 전달 (Decided, ADR-0175)

패널은 `outputs`의 `selection`에 차원과 형태를 선언한다. 값 묶음(`set`)과 범위(`range`)는 메뉴 URL에 기록되며 공유 링크와 뒤로가기로 복원한다. 행 묶음은 화면에만 둔다. 같은 페이지에서 값을 받는 패널은 `filter` 또는 `highlight`를 선언한다. 필터를 적용한 패널의 배지는 적용 후 모집단 수 `n`과 «선택 적용»을 표시한다. 전역 기간과 설비 선택은 사용자가 명시적으로 적용할 때만 바뀐다. [ADR-0175](../../adr/0175-chart-selection-feeds-next-analysis.md), [ADR-0176](../../adr/0176-user-analysis-menu-one-definition-two-homes.md)

`AnalysisChart.markSelection`은 해당 차트의 강조와 선택 요약을 제어한다. 메뉴는 클릭·표의 체크·Brush 완료·초기화가 내보낸 키를 `onChange`로 받아 그대로 `keys`에 넘긴다. `keys`를 생략하면 차트 사양의 초기 선택을 따르고, 빈 배열은 선택을 지운다. 현재 선택 가능한 마크와 일치하지 않는 키가 있으면 선택 전체를 비운다. 도넛에서 값이 0인 조각은 공유할 마크가 없다.

시간·날짜 구간은 [«옆에 열기»](../layout/07-application-shell.md)를 쓴다.

`HeatmapCell.markSelectable: false`인 셀은 공유 선택에서 제외한다. 주소 전환으로 무효가 된 Brush는 쓰지 않으며, 유효한 빈 Brush는 선택을 지운다.

전용 반복 page 키는 `set` 코덱을 쓴다. `ANALYSIS_SELECTION_MAX_VALUES`를 넘는 주소는 선택을 비우고 한도를 안내한다. Context·드릴 변경 시 키를 지우고 저장된 뷰에서 제외한다. 뷰 적용은 [Kernel §21.3](../kernel/21-03-selector-save-address.md#213-선택기저장주소-decided)을 따른다. 복원은 강조와 요약만 갱신한다.

히트맵에 클릭 활성화가 설정되어 있고 `markSelection.onCellActivate`를 넘기면, 활성화 가능한 캔버스 클릭에서 셀 좌표와 갱신할 선택 키를 함께 받는다. 메뉴가 두 값을 한 주소 갱신으로 반영할 수 있다. 선택 요약의 활성화 버튼과 더블클릭은 차트 사양의 콜백을 사용한다. `markSelection`을 생략한 차트는 로컬 선택을 쓴다.

⌘Z·Ctrl+Z는 주 화면의 직전 항목이 분석 선택만 바꿨을 때([옆 화면](../kernel/06-06-analysis-context-cell.md) 제외) 되돌린다. 편집 중이거나 팝오버·대화상자·확인 창이 열리면(`<dialog>` 아닌 비모달은 초점이 있을 때만) 쓰지 않는다. 새로고침하면 이 기록만 사라진다. [시간선](16-16-chart-actions-and-keys.md)은 보기 먼저 되돌린다.

`AnalysisChartFrame.analysisSelectionOutput: { panelId, key, instanceId? }`를 선언하면 Brush·빠른 구간·키보드 선택·직접 범위의 결과를 해당 패널의 `range` 출력에 쓰고 URL에서 읽는다. 차트의 지우기는 출력도 지운다. «구간 선택»(직접 범위가 있는 차트에서는 더보기)에서 시작·끝을 입력해 «선택»을 누르면 편집기가 닫힌다. 선택한 범위는 칩의 편집 팝오버에서도 바꿀 수 있다. 시간축 차트는 시작과 끝이 같은 범위를 그리거나 분석 구간으로 적용하지 않는다(선택에는 축 정보가 없어 칩은 같은 끝점을 받는다). 범주축은 같은 값으로 시작과 끝을 정할 수 있고, 출력이 선언된 범주축에는 «분석 구간으로 적용»과 비활성 사유를 표시하지 않는다. 처음부터 출력을 생략하면 차트의 로컬 선택을 쓴다. `nextAnalysis`를 켠 채 연결된 출력을 거두거나 `null`을 넘기면 결과를 계속 표시하면서 범위 선택과 적용 확인을 닫고 로컬 범위를 표시하지 않는다. 인스턴스를 등록한 화면에서 차트가 이 URL 채널을 발행하면 `instanceId`를 넘겨 가용성을 보고한다([Kernel §21.1](../kernel/21-01-save-unit.md#211-저장-단위-decided)).

`directRange`는 [직접 범위](16-05-chart-type-options.md)를 따른다.

`set` 출력은 시리즈가 달라도 같은 X값을 하나로 묶고 공유 URL에 든 값을 강조한다. 일반 클릭은 집합을 한 값으로 바꾸고, Ctrl(⌘)/Shift+클릭은 값을 넣거나 뺀다. 지점 선택기의 선택·추가·빼기도 집합에 쓴다. 한도(`ANALYSIS_SELECTION_MAX_VALUES`)에 도달하면 안내하고 추가를 막는다. 빈 집합은 페이지 키를 지운다.

`markSelection.publishOnPointClick: false`면 일반 클릭은 지점 표시만 갱신한다. Ctrl(⌘)/Shift+클릭, 지점 선택기와 표의 선택은 출력을 쓴다. «원본 행» 등 출력 기반 동작은 집합을, 지점의 `selectionActions`는 표시한 지점을 받는다.

포인터가 활성 행과 집합을 모두 바꾸면 행을 먼저 쓴다. 표시용 행 교체에 `setPage({ row }, { replace: true, preserveSelectionUndo: true })`를 쓰면 선택을 하나씩 되돌릴 수 있다.

`AnalysisChartFrame.nextAnalysis`를 켜면 선택 요약 밖, 차트 뒤 Tab 순서에 «다음 분석» 행을 둔다. 여러 차트의 마지막 뒤 요소는 `nextAnalysisTarget`으로 넘긴다(마운트 전 `null`). 행에 `selectionActions`, 범위 주석, «지우기»를 둔다. Esc는 메뉴를 닫고 열었던 버튼으로 돌아간다. 기본값은 꺼짐이며 범위 동작은 선택 요약에 남는다.

범위·Brush 없이 범주축 지점 하나를 고르면, 행의 함수형 `selectionActions`는 양 끝(`from`, `to`)에 그 범주를 받는다. 이 동작은 칩에 등록하지 않는다. 지점 메뉴는 `pointActions`를 쓴다.

«조건으로»는 시간축 범위를 적용 확인 뒤 전역 기간으로 쓰며 기존 기간 적용 권한과 `canApplyRange`를 따른다. 범주축 범위에는 이 항목을 표시하지 않는다. 출력 차원이 `equipmentId`인 값 묶음은 «조건으로»를 눌렀을 때 전역 설비 선택을 그 값으로 바꾼다(`selection`, URL `selectedEquipmentIds`, [ADR-0059](../../adr/0059-app-injected-equipment-axes-and-condition.md)). 분석 권한이 없거나 값 하나라도 전역 설비 ID 검증을 통과하지 못하면 버튼을 비활성화하고 사유를 표시한다. 차트 선택만으로는 전역 기간 또는 설비 선택을 바꾸지 않는다.

행의 표준 항목은 «나누기» → «새 패널» → «다른 분석» → «원본 행» 순서다. 그 뒤에 기존 주석 동작과 메뉴의 `selectionActions`, «조건으로», 값 묶음의 선택 수, «지우기»가 온다.

선택 칩의 ⋯에서도 같은 순서로 표준 항목, `ChartSelectionAction` 항목, «조건으로», «지우기»를 사용할 수 있다. [칩 동작과 등록 조건](../components/13-10-01-fileattachbutton.md#platform-component)은 Components §13을 따른다.

- **나누기** — 출력의 `selection.drillLevel`이 다음 드릴 단계와 일치할 때 그 단계의 이름을 목록에 표시한다. 값 하나를 골랐으면 Kernel `enter`로 들어간다. 다음 단계에 `bases`가 있으면 기본 기준과 사용 가능한 대안을 같은 목록에서 고른다. 값이 여럿이거나 범위면 비활성 사유를 연결한다. 차트 안의 지점을 드릴 값으로 바꿔야 하면 `nextAnalysisPointDrill: { level, value(point), options?(value) }`를 선언한다. 로컬 지점 하나에 적용하며 값은 URL의 분석 선택으로 내보내지 않는다. `options`의 `page`는 드릴 쓰기에 합친다(Kernel §6.4).
- **새 패널** — 작업 영역이 추가를 지원하고 같은 메뉴에 이 키를 필터 또는 강조 입력으로 받는 패널이 있으면 표시한다. 이미 놓인 패널은 목록에서 제외하며 새 패널은 URL의 선택을 따라간다. 항목에 `again: 'follow' | 'hold'`를 주면 놓인 패널도 그 방식 하나만 계속 내놓고, 메뉴가 같은 패널의 두 번째 인스턴스를 옆에 더한다(기본은 지금처럼 제외). `again: 'hold'`인 놓인 항목은 `hold`가 켜진 작업 영역에서만 나오고(꺼져 있으면 그 항목만 빠지며 `again: 'follow'`는 남는다), 놓임은 항목의 `slots`(그 항목을 보이는 작업 영역 패널 ID들, 기본 `[id]`) 중 하나가 보이는지로 판정한다. 보이는 슬롯 없이 접히거나 띄워진 슬롯만 있으면 지금처럼 나오지 않는다. 작업 영역이 `returnsOpened`를 켜면 `onAdd`가 돌려준 패널 ID를 쓰는데, «새 패널» 행 버튼이 그대로 있으면 포커스는 그 버튼에 남고, 버튼이 가려지거나 사라졌을 때만 돌려준 ID의 탭으로 간다(켜지 않으면 반환값은 무시하고 항목 ID). 작업 영역이 `hold`를 켜면 패널마다 «<패널> · 선택 유지»가 함께 나온다. 유지한 패널은 그 순간의 선택과 차원을 `HeldAnalysisSelections`(`{ [key]: { dimension, selection } }`)로 고정해 `useAnalysisSelectionInputs`가 그 키에 URL 대신 유지한 값(`held: true`, 출처 가용성 대기 없음)을 돌려준다. 유지한 값은 저장된 뷰 값 규칙과 같은 `heldSelectionProblem`(1–5,000개의 서로 다른 빈칸 없는 집합, 끝이 빈칸 아닌 범위. 범위 순서와 달력 유효성은 차원 몫)을 통과하고 지금 그 키 채널의 차원·모양과 같을 때만 적용한다.
  아니면 그 키는 URL 오류인 `rejected`가 아니라 `rejectedHeld`에 들고, 패널은 그 키에 URL 값을 대신 쓰지 않는다. 유지한 값은 메뉴가 저장된 뷰 `panels`와 화면 메모리에만 두고 URL에는 쓰지 않는다(ADR-0176). 선택 유지 값의 출처 패널은 `PanelWorkspacePanel.keep`으로 숨김을 막을 수 있다. 한 차트 안에서 두 기간이나 집단을 겹쳐 보는 것은 Compare이고, 조건이 다른 두 조회를 나란히 보는 것은 같은 패널의 두 인스턴스(따라가는 것과 유지한 것)다.
  - 작업 영역의 분석 패널 카탈로그에 범주가 하나라도 있으면 차트 행과 분석 선택 칩 ⋯의 «새 패널»은 같은 범주형 선택기를 연다. 검색 위에 «입력: <선택 라벨>»을 표시하고, 기존 입력 조건을 만족하는 패널만 나열한다. 패널을 추가할 때 메뉴의 `onAdd`가 입력과 고정을 처리한다. «추가하면 고정»과 «종류로 만들기»는 도구줄의 «패널 추가»에 속한다. 범주가 없는 카탈로그와 `toolbarDraft`의 «새 패널»은 평면 목록을 쓴다.
  - `AnalysisPanelAddition.toolbarDraft(item)`에서 대상과 입력을 돌려주면 작업 영역 도구줄에도 같은 «새 패널»을 표시한다. 메뉴가 적용 기간처럼 준비된 입력을 넘긴다. 반환값이 없는 항목은 도구줄 목록에서 빠진다. `hold`, `again`, `slots`, `returnsOpened`는 선택 행과 같은 방식으로 동작한다.
- **다른 분석** — 출력에 명시한 `selection.objectKind`와 단일 값으로 [객체 링크](../cross-menu-links.md#객체-종류로-다른-화면-열기-decided)를 구한다. 조립에 있는 목적지만 표시하고 권한 없는 항목에는 사유를 붙인다. 전달 값, 빠진 페이지 키, 목적지에서 필요한 조건을 항목에 연결한다. 범위와 여러 값은 단일 값을 고르라는 사유와 함께 비활성으로 표시한다.
- **원본 행** — `AnalysisChartFrame.nextAnalysisRows`에 Scope가 필요한 메뉴 엔드포인트, 선택을 요청값으로 바꾸는 `params`, `columns`, `getRowId`를 넘긴다. 값 묶음과 범위를 지원하며 출처 차트가 보일 때 그 행과 분석 선택 칩의 ⋯에 표시한다. 오른쪽 상세 서랍은 선택을 부제에 쓰고 `useMenuQuery`로 읽은 행을 `PlatformDataTable`에 표시한다. 응답은 `{ rows, total?, truncated? }`다. 표시 한도는 `maxRows` 또는 엔드포인트의 `limits.maxRows`를 따른다. 서버가 일부만 반환했거나 표시 한도를 넘으면 표의 전체 페이지에서 볼 수 있는 행 수를 알린다. 빈 결과와 서버 거부·오류에는 공용 조회 상태를 표시한다. 열린 서랍은 선택을 따라 다시 조회하며 선택을 지우면 닫힌다. 보드에서 화면을 최소화하면 조회를 중지하고 화면을 복원하면 조회를 재개한다. 닫기와 Esc는 서랍을 연 버튼 또는 칩 ⋯에 포커스를 돌려준다.
  - `nextAnalysisRows.closeOnSuperseded`를 선언하면 다른 상세가 슬롯을 차지할 때 원본 행 서랍을 닫는다. 생략하면 상세 슬롯의 기본 복귀 규칙을 따른다.

패널 입력 투영과 가용성 판정에는 값 묶음을 `pageParams` 배열로, 범위를 `pageParam` 문자열로 넘긴다. 같은 단일 범위 키가 반복되면 메뉴 URL 코덱이 `duplicate_page_key` 오류를 낸다. 코덱을 통과한 값 중 유효하지 않은 분석 선택 값은 투영과 가용성 판정에서 빠지고 입력 훅의 `rejected`에 해당 키가 표시된다. 출력 훅의 `select(null)`로 URL에서 그 키를 지운다.

`useAnalysisSelectionChips(onClearCommit?)`는 현재 화면에서 유효한 분석 선택 키마다 값, 차원, 라벨(미선언 시 `null`)을 돌려준다. 출력 패널이 있는 키에만 첫 출력 패널을 `source`로 제공한다. [§22 도착 칩](../cross-menu-links.md#22-cross-menu-context-link)의 조건을 만족하면 `arrival.href`를 제공한다. 첫 출력 패널이 다른 칩의 키를 필터로 읽으면 그 칩의 키를 `after`에 담고 뒤에 놓는다. 앞선 키가 여럿이면 선언 순서상 첫 키를 쓴다. 복원한 URL에서 필터 입력이 순환하면 그 순환만 선언 순서상 첫 칩에서 끊고(그 칩의 `after`는 `null`), 순환 밖 칩의 `after`는 그대로 둔다. `clear(key)`는 해당 키 하나만 지우고, `clearAll()`은 화면의 분석 선택 키를 한 번에 지운다. 다른 페이지 키와 전역 Context는 유지한다. 주소 변경이 가드를 통과하면 주소를 쓰기 직전에 `onClearCommit`을 호출한다. 첫 인자는 지울 키이며 전체 지우기에서는 `null`이다. 두 번째 인자 `{ from, to }`는 현재 주소와 쓸 주소를 담는다. 보드에서는 부모가 `to`를 나중에 반영할 수 있다.

첫 출력 패널은 `useAnalysisSelectionOutput(panelId, key, { available })`로 현재 데이터에 있는 값 묶음(`readonly string[]`) 또는 범위(`{ from, to, compare?, candidates? }`)를 알릴 수 있다. 범위의 두 끝은 선택 값과 같은 형식으로 제공하며, 끝점이 닿아도 겹친 것으로 본다. 기본 문자열 순서는 같은 형식과 시간대의 ISO-8601 시각에 쓸 수 있으며, 숫자 축처럼 순서가 다른 경우에는 참조가 안정적인 비교 함수 `compare(a, b)`를 넘긴다. 값이 하나도 일치하지 않거나 범위가 겹치지 않으면 칩의 `available`은 `false`다. 일부만 일치하거나 가용성을 아직 모르면 `true`다. 범주 축의 `candidates`는 축 순서로 정렬한 `{ value, label }[]`이며, 양 끝이 목록에 있고 축 순서에 맞아야 가용하다. 로딩 중에는 `available`을 생략하거나 `undefined`로 둔다.
첫 출력 패널의 `filter` 입력을 따라가 같은 키로 돌아오는 경우 그 키의 가용성은 미보고로 본다. 드릴을 선언한 메뉴에서는 보고 당시의 드릴 값이 현재 주소와 일치할 때만 그 보고를 적용한다. `useAnalysisSelectionOutput()`의 `availabilityCurrent`는 현재 드릴 주소에서 보고 값이나 보고 철회(`available: undefined`)가 가용성을 읽는 쪽에 반영되었을 때 `true`다.

분석 선택 칩을 클릭하거나 Enter·Space를 누르면 편집 팝오버가 열리고 첫 입력으로 포커스가 이동한다. 편집 중에는 출처 강조를 유지한다. Esc로 닫으면 칩으로 돌아간다. 값 묶음은 첫 출력 패널의 현재 보고 값과 이미 선택한 값을 체크 목록에 표시한다. 보고 목록에 없는 선택 값에는 «해당 없음»을 붙인다. 범위는 시작과 끝을 편집한다. 범주 후보가 있으면 차트와 같은 라벨과 축 순서로 Select를 표시한다. 후보가 없으면 텍스트 입력을 쓰고, 보고한 `compare` 또는 기본 문자열 순서를 따른다. 시작이 끝보다 늦거나 후보에 없는 끝을 적용하면 오류를 표시한다. «적용»은 칩 모델의 `editor.replace(key, selection, onCommit?)`로 해당 키를 바꾼다. 지우기와 같은 주소 변경 관문을 쓰며, 변동이 없는 적용은 주소를 쓰지 않고 완료한다. 빈 값 묶음은 해당 키를 지운다.

값 묶음 편집기는 스크롤되는 체크 목록 위에 적용 전 선택 개수를 표시하고 바로 갱신한다.

`filter`로 키를 받는 패널은 `useAnalysisSelectionInputs(panelId).applied`에서 필터 값을 읽는다. 가용하지 않은 키는 `unavailable`에 들어가고 `applied`와 `filtered` 판정에서 빠진다. 가용성은 주 화면과 각 보드 칸의 메모리에 따로 둔다. 주 화면은 메뉴·경로·세션·리비전·Scope가 바뀌면 새 저장소를 쓴다. 보드에서는 칸 본문과 조회 편집기가 같은 저장소를 쓰며 페이지 키만 바뀌는 동안 재사용한다. 시트나 칸이 사라지거나 메뉴·경로 파라미터·Scope·어댑터·세션·리비전·Registry가 바뀌면 새 저장소를 쓴다. 조회 편집기가 열려 있어도 본문의 마지막 보고자가 내려가면 해당 보고를 지운다. 빌려 온 패널은 가용성을 보고하지 않는다. 예외는 받는 메뉴가 `outputs`로 연결한 출력이다: 그 키의 첫 쓰는 쪽이고 필터 순환 밖이면 받는 화면에 보고한다. URL, 저장된 뷰, 공유 링크에는 분석 선택 값만 남으므로 뒤로가기로 앞선 선택을 복원하면 출력 패널의 현재 데이터에 맞춰 가용성을 다시 판정한다.

출처 가용성을 기다리는 수신 패널은 `@ap/components`의 `resolveAnalysisSelectionFilter`를 쓴다. 가용성 판정 전 유효한 요청 여부, 해당 키의 `applied` 필터 값, 출처의 `availabilityCurrent`와 조회 상태를 넘긴다. 유효한 요청이 있고 출처 보고가 아직 반영되지 않았거나 출처가 로딩 중이거나 이전 결과를 표시하면 `waiting`으로 조회를 보류한다. 기다리지 않을 때 `applied`에 값이 있으면 `filtered`로 조회하고, 값이 없으면 `unfiltered`로 조회한다. `getAnalysisSelectionFilterBadge`에 판정, 실제 필터 조회 결과, 적용 후 모집단 수를 읽는 함수를 넘기면 `PanelWorkspacePanel.badge`에 쓸 개수와 «필터됨 · n · 선택 적용» 설명을 돌려준다. 이전 결과나 응답 실패에는 배지가 없으며, `empty` 응답은 0이다.

분석 선택 칩에 마우스를 올리거나 키보드로 포커스하면 첫 출력 패널을 강조한다. 표시 중인 패널은 포커스 링 안쪽에 출처 링을 그리고, 본문이 가려진 경우 표시 중인 탭으로 출처를 알린다. `PanelWorkspacePanel`의 배치 ID가 출력 선언의 패널 ID와 다르면 `analysisSelectionSourceId`에 출력 선언의 패널 ID를 지정한다. `useAnalysisSelectionOutput().highlighted`로 해당 키의 출처 강조를 읽어 범주·시간 축 막대와 선 차트의 점에도 점선을 그릴 수 있다. 가용성 보고나 선택 쓰기만 하는 호출은 `subscribeHighlight: false`로 구독을 끄고, 출처 차트에서 강조를 읽는다. 강조 상태는 화면·보드 칸별 메모리에 두고, 포인터가 벗어나거나 포커스를 잃으면 해당 입력의 강조를 끝낸다. 칩이 사라지면 강조도 지운다. 강조 자체는 포커스, 분석 선택 값, URL, 저장된 뷰를 바꾸거나 화면 읽기 알림을 내지 않는다. 애니메이션은 사용하지 않는다. `AnalysisChartFrame.highlightedValues?: readonly string[]`를 주면 X값(범주 ID 또는 시각 문자열)이 일치하는 범주·시간 축 막대와 선 차트의 점에 `chart-selection-outline` 점선을 추가한다. 기존 선택 링, 활성 행·최소/최대 테두리와 상태 마크는 유지하고, 점선은 막대 조각의 안쪽과 선 차트 상태 halo의 바깥에 그린다. 빈 배열은 점선을 지우며 선택과 포커스는 그대로다. 이 기능을 쓰는 시리즈는 즉시 다시 그린다.

