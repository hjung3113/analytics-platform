#### Given rows

- Given rows (opt-in): `rows: readonly T[]` (+ `rowsLoading?: boolean`) replaces `loadPage` (the two are exclusive in the type; `refreshOn` and `selectAllResults` belong to `loadPage`). The table computes the local page and its §19 envelope during render (`ok`/`empty` by row count, `trust: null`, no assessments). Without `externalPagination` it filters (`validateFilters`, a failing filter is an `error` state as on a server), groups (`groupable`, `subtotal`) or sorts, and pages locally, all through the column value `value?.(row) ?? row[id]`, so a sortable column's id need not be a row property. With `externalPagination` the menu owns the window: every given row shows in the given order, and `filter`, `filterFields` and `groupable` are ignored (one development warning) because they need the whole result, which the table does not have. Without `urlState`, column sorting controls are also disabled (included in the development warning): sorting a window cannot order the whole result.
  With `urlState`, sorting remains available so the menu can request the sorted window. Local sorting applies the order and the resulting page in the same commit. A URL-controlled local page past the end emits one clamp notification for the same request and target while it remains out of range. Returning in range allows a later out-of-range request to notify again. A new `rows` reference recomputes the current page and keeps selection. While `rowsLoading` is true, the last result in the same Context stays visible unless `withholdRowsWhileLoading` is enabled.
  With `withholdRowsWhileLoading?: boolean` (default `false`, given rows only), `rowsLoading` removes previous rows from the DOM, accessibility tree, selection, copy and export. The result summary shows loading and the row count is unknown (`aria-rowcount="-1"`). The table closes its menus and filter editors and cancels pending transfers.
  Column headers and widths stay in place. For the same Context (including `filterKey` and column filters), page, sort and group, the table keeps the measured row area, including a pinned row's height. Loading bars stay visible in the row viewport. The table restores the viewport's scroll offset on reveal, clamped to the available range. Each scroll restore belongs to the result it revealed. A different result, another hold or a changed identity ends that restore. An empty or error result discards the measurements.
  With external pagination, include the window identity in `filterKey` when `urlState.page` does not change with the window.
  The caller withholds row-derived content in caller-owned external pager and toolbar slots. The caller owns read failures and denials through `QueryView`, which replaces the table with the outcome. A `rows` table shows no Data Trust, so the page shows it when the read carries one. Memoize `rows`, `columns` and `filterFields` when their inputs are stable. New references can re-run the local read.
  Withholding placeholders render up to eight bars and respect the page size. Ordinary loading keeps eight bars.
- Export entry — 표 소유 내보내기: `PlatformDataTable`이 `export?: TableExportOptions<T>` 계약으로 직렬화·파일·토스트까지 소유한다([ADR-0008](../../adr/0008-table-owned-export-fixed-toolbar.md)). 선택 행 복사도 같은 게이트·직렬화를 쓰는 내보내기다. 아래 "표 내보내기·복사 구현 계약"

Baseline (Decided — [Table density](../../../packages/sdk/components/src/table/DESIGN.md#table-density)와 일치):

```text
Row height       32px (보통 크기 기준; 작게 28px, 크게 40px — Table size)
Header height    32px (보통 크기 기준)
Cell padding     4px 16px
```

표의 결과 줄에는 결과 수와 [Data Trust 버튼](18-data-trust.md)을 둔다. 확인된 문제의 이름과 잠정·혼재 배지는 200px에서도 결과 수와 함께 줄을 넘겨 표시한다. 원천·갱신·커버리지는 버튼을 열어 확인한다. 고정 열(오른쪽 동작 열, 왼쪽 고정 열)은 머리·본문·hover·선택 행 모두 셀 전체가 불투명 배경이고, 행 영역이 가로로 넘치고 그 쪽 끝까지 스크롤하지 않은 동안 안쪽 가장자리에 20px 페이드(셀 자신의 pseudo-element, 포인터 무시)를 그려 반쯤 잘린 열의 글자가 보이지 않게 한다.

보통 크기의 행·머리 높이 기준은 32px이고, 사용자 표 크기(작게 28px·보통 32px·크게 40px)는 위 Table size 계약을 따른다. 행 높이는 줄바꿈·포커스·24px 최소 타겟에 따라 선택한 크기보다 늘어날 수 있으며, coarse-pointer(터치) 행은 44px 타겟까지 커진다. 동작 열 버튼은 `toolbar`(32px) 크기라 동작 열 셀은 위아래 여백이 없고 행은 32px에 머문다.

촘촘한 행(opt-in): `PlatformDataTable.rowSize?: 'dense'`는 차트 옆에 놓는 표를 위해 기준을 28px로, 머리와 본문 셀의 좌우 여백을 12px로 줄인다. 72px 아이콘 전용 동작 열의 여백은 보통 표와 같다. 사용자 표 크기는 그대로 적용되어 작게 24px, 보통 28px, 크게 36px이다. 글자 역할은 같고, 작게와 보통에서 행 안 버튼은 24px을 넘지 않는다. 제목 줄을 줄이는 `compact`와는 따로 켠다.

행 보이기(opt-in): `PlatformDataTable.revealRowId?: string | null`은 id가 바뀔 때 그 행이 보이게 한 번 이동한다. 차트에서 누른 막대의 행처럼 표 밖에서 고른 대상을 찾아갈 때 쓴다.

- 조회가 끝난 뒤 id가 바뀔 때마다 한 번만 시도한다. 주소가 쪽을 늦게 바꾸면 그 쪽을 기다리고, 그 사이 Context, 필터, 정렬, 그룹, 쪽 크기가 바뀌면 그만둔다. 기다리는 동안 행만 새로 오면 그만두지 않고 새 행에서 같은 id를 찾는다. 그 뒤의 정렬, 쪽 이동, 새로고침은 읽던 자리를 옮기지 않는다. 같은 행을 다시 찾으려면 사이에 `null`을 준다.
- 붙은 머리 아래에 온전히 보이는 행이면 움직이지 않는다.
- `rows`를 받은 표는 지금 필터와 정렬로 그 행이 있는 쪽을 찾아가며, `urlState`에는 뒤로 가기에 남지 않는 `clamp`로 알린다. 접힌 행 그룹에 있으면 그 그룹을 편다.
- 필터가 숨긴 행, 서버 쪽 나눔이나 `externalPagination`에서 지금 쪽에 없는 행은 찾지 않는다.
- 포커스, 선택, 현재 행(`activeRowId`)은 바꾸지 않는다. 다만 쪽이 바뀌어 포커스가 있던 행이 없어지면 쪽을 넘길 때의 포커스 규칙을 따른다.

표 높이·열 규칙([ADR-0037](../../adr/0037-table-filter-consistency.md)): 행 영역은 내용 높이만큼이고 최대 `max(240px, R)`까지만 커진다(R = 스크롤 컨테이너 가시 높이 − 고정 머리 − 표 위쪽 내용 − 표 아래 쪽 넘김·형제 내용·본문 아래 여백, 맨 위로 스크롤한 상태 기준). 명시한 `height`는 분석 표의 상한이다. 선택 열은 내보내기·복사, `bulkActions`, `rowSelection`을 쓸 때만 있다. `rowAction`이 있으면 동작 열은 오른쪽에 고정하고(불투명 배경·왼쪽 경계선), 스크롤 영역이 사용자 왼쪽 고정 열 + 동작 열(128px) + 120px보다 좁아도 사용자 왼쪽 고정 열 + 72px + 120px 이상이면 동작 열은 72px 아이콘 전용 compact 형태로 계속 고정한다(`rowAction(row, { compact })`; 모든 동작은 같은 접근 가능한 이름의 아이콘 버튼·링크이고 툴팁이 가린 글자를 hover와 키보드 포커스에서 보인다, 공통 부품 `RowAction` — 같은 요소를 두 형태로 그려 compact ↔ 일반 전환에도 DOM 노드와 포커스가 유지된다). 그보다 좁으면 고정하지 않고 일반(글자) 형태로 스크롤에 섞인다. 행 영역이 800px보다 넓어도, 첫 가로 위치에서 일반 동작 열이나 그 페이드에 가려진 데이터 열이 compact 동작 열과 그 페이드 앞에 온전히 드러나면 compact로 고정한다. 각 형태의 페이드는 가로로 더 스크롤할 수 있을 때만 감안한다. 너비를 지정한 열 그룹은 첫 위치에서 그룹 안에 온전히 들어오는 말단 열을 기준으로 판단한다. 동작 열은 사용자가 고정할 수 없고 저장되지 않는다. 행 영역은 기본으로 휠을 가둔다(`overscroll-contain`, 흐름 페이지·서랍). 작업 영역 패널이나 옆 화면 안에서는 본문도 스크롤하므로 행 영역 끝에서 휠이 바깥 컨테이너로 이어진다(`overscroll-auto`).
- **선택 높이 채움:** `PlatformDataTable.fill?: boolean`은 기본 `false`다. `fill`이면 부모 flex 영역의 남은 높이를 상한으로 쓰고 행 영역만 스크롤하며 `tableFit`의 높이 상한은 쓰지 않는다. `height`를 명시하면 그 행 영역 상한도 지킨다. 행이 적을 때는 내용만큼만 자라고 빈 고정 높이를 만들지 않는다. 메뉴는 높이를 DOM으로 재지 않고 `PlatformPage layout="fill"`의 남은 영역을 flex로 전달한다. `fill` 표가 보이는 동안에만 가장 가까운 `layout="fill"` 페이지가 본문을 컨테이너 높이로 묶는다(`min-h-0`, 내부 등록, 공개 prop 없음). 표가 없거나 `fill`이 아닌 페이지의 크기는 그대로다. 기본값과 기존 소비자의 상한 계산은 그대로다.

숫자는 오른쪽 정렬하고 `tabular-nums`를 사용한다.

대규모 데이터에서는 브라우저에 전체 데이터를 전달하지 않는다. 서버가 선언 행 상한(`limits.maxRows`)으로 판정한다 — [실서버 연결 체크리스트](../../integration/real-server-checklist.md) §3.

메모리 정렬(`sortRows`·`sortAndPage`, mock 서버·내보내기·행을 직접 넘기는 표)은 문자열 쌍을 `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })`로 비교해 자연 순서(`EQ2`가 `EQ10` 앞, 대소문자 무시)를 쓰고, 숫자와 날짜는 `<`, 값 종류가 섞인 열은 종류 순서(숫자, 불리언, 문자열, 그 밖의 값)를 먼저 따라 순서가 순환하지 않게 하며(결정: 리뷰 지적 반영, 되돌릴 수 있음), null은 오름차순 맨 뒤, 같으면 안정 순서다. locale은 실행 환경 기본이다(`PageQuery`에 언어가 없다). mock의 정렬 순서는 실서버와 맞춰야 하는 계약이 아니다 — 실서버는 DB collation으로 정렬한다.

표 URL 상태: 페이지 키 `page`는 1부터이며 생략=1, 정렬 키는 `<열 id>:asc|desc` 한 개다. 허용 열·키 이름은 페이지가 소유하고, 형식 오류는 보정하지 않고 거부한다(§6.4). 성공 응답(`ok`·`empty`)이 범위 밖 페이지이면 표가 마지막 페이지로 맞추고 페이지는 URL `page`를 replace로 고친다(0건이면 첫 페이지, 실패 응답은 맞추지 않음 — §19).

