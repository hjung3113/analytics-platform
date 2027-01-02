### ListTable

Decided ([#4765](https://github.com/hjung3113/analytics-platform/issues/4765#issuecomment-8153918909)). `ListTable`(`@ap/ui`)은 열 이름과 칸을 맞추고, 목록 너비에 따라 일부 칸을 아랫줄의 사실로 옮긴다. `ObjectRow`는 열 이름이 없는 개별 행이고, 정적 `Table`은 칸을 아랫줄로 옮기는 배치와 행 열기를 제공하지 않는다. 선택 줄은 `ObjectRow`와 같은 `RowSelectionBar`를 쓴다.

화면은 열 ID·이름·읽는 순서, `placement`(칸 자리), `columnAt`(열이 나타나는 너비), `gridClassName`(열 너비)을 선언한다. 너비는 가장 가까운 `@container/list-table` 상자를 기준으로 잰다. `columnAt`은 생략하면 항상 보이고, `2xl`은 42rem, `4xl`은 56rem부터 보인다. `never`는 사실 묶음의 열 이름을 눈에서만 숨긴다. 좁은 너비에서 눈에서만 숨는 열 전용 칸(`columnAt` 미만)과 아랫줄(`ListTableLowerLine`)의 칸, 그리고 어디에 있든 사실 묶음 칸(`layout="facts"`)은 읽기 전용 내용에만 쓴다. 이 칸들은 넘친 부분을 잘라 초점 윤곽선이 온전히 보이지 않으므로, 버튼·링크 같은 조작 요소는 아랫줄 밖에서 모든 너비에 보이는 `layout="column"` 칸에 둔다. 화면은 열 ID를 표 안에서 고유하게 짓고(DOM ID 참조는 선언 순서로 만들므로 공백을 포함한 임의 문자열을 쓸 수 있다), 행마다 선언 순서대로 빈 칸까지 둔다. 열 이름이 보이는 글로 이미 드러나는 좁은 목록은 `hideHeadings`로 열 이름 줄을 그리지 않는다. 열 이름은 그대로 읽히고 행 이름에도 쓰인다. 기본은 그리는 것이다. 중복 열 ID, 선언되지 않은 열의 칸·행 이름, 표 밖의 칸은 예외를 던진다. 아랫줄로 옮기거나 눈에서 숨긴 칸도 읽는 순서에는 남는다.

`onSelect`가 있는 행을 그리는 표는 제목 열의 ID를 `openColumn`에 넘긴다. 각 행은 그 열에 일반 제목 글자만 담은 `layout="column"` 칸을 아랫줄 밖에 한 번 둔다. 제목 칸은 행 DOM 안에 있고 모든 너비에서 보인다. 제목 칸에는 조작 요소나 제목 요소(heading)를 넣지 않으며, 칸의 `className`과 열의 `placement`에는 CSS 위치 지정(`position`)을 넣지 않는다. 표는 그 칸에 행과 같은 이름을 가진 실제 버튼을 그린다. 행 이름에는 스크린 리더의 버튼 목록에서도 각 행을 알아볼 수 있는 값을 넣는다. 행의 Tab 정지점과 ref는 이 버튼을 가리킨다. ref는 버튼이 그려져 있는 동안 연결된다. 제목 글자는 버튼 밖에서 드래그로 선택할 수 있다. 버튼에 포커스가 오면 행 전체에 윤곽선이 보인다.

`ListTableRow`는 `onSelect`가 있을 때 행 DOM 안의 처리되지 않은 일반 클릭이나 버튼 동작(Enter·Space 포함)으로 한 번 열리고, `aria-selected`로 선택을 표시한다. 포털·별도 내부 조작 요소와 그 라벨 클릭, 이미 처리된(`defaultPrevented`) 이벤트, 보조 키(Ctrl·Shift·Meta·Alt) 클릭, 행을 걸치는 글 선택을 끝내는 클릭에는 반응하지 않는다. 이 제외는 행 본문을 누를 때의 규칙이고, 버튼은 포인터를 받지 않는다. Enter를 누르고 있을 때의 반복 입력은 행을 다시 열지 않는다. 별도 조작 요소는 제목 칸 밖에 둔다. `onSelect`가 없는 일반 행은 `tabIndex={-1}`로 Tab 순서에서 빠지되 행 ref로 포커스를 받을 수 있고 같은 윤곽선을 표시한다.

목록은 포커스를 가진 행에서 `onSelect`의 유무를 바꾸지 않는다. 행 이름은 기본으로 열 이름과 칸 값을 순서대로 읽는다. `name`으로 읽을 칸의 순서를 정하고 이미 뜻이 드러나는 값은 `includeLabel: false`로 읽는다. 표와 행은 `data-testid`를 받는다. 기본 두 줄 행의 최소 높이는 60px이고 `rowSize="one-line"`은 44px이다. `ListTableLoadingRow`도 같은 격자와 최소 높이를 쓰고, 화면이 넘긴 `busyLabel`을 본문 행 그룹에 붙인다.

`ListTableLowerLine`은 `until` 너비에서 칸을 격자로 돌려보낸다. 그 안의 `ListTableCell layout="fact"`는 열이 되기 전까지 점으로 나뉜 사실 한 개를 그린다. `layout="facts"`는 `Fact` 여러 개를 한 칸에 담는다. 표 밖의 같은 사실 줄은 `FactLine`과 `Fact`로 그린다. 점은 장식이며 읽거나 복사하는 글에 들어가지 않는다. `bodyRef`는 행을 담은 본문 행 그룹을 가리킨다. 행이 들고 나는 움직임을 붙일 때 `useListMotion({ scroller: 'ancestor' })`의 ref를 넘긴다. 이 값은 목록을 담은 가장 가까운 스크롤 상자에서 읽던 자리를 지키게 한다. 기본값 `'self'`는 목록 자신이 스크롤할 때 쓴다.

칸 내용과 배지, 조회·빈 상태·오류·더 보기·사라진 행의 포커스는 화면이 정한다.
