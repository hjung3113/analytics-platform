# Tables design rules

[Shared platform design](../../../../../DESIGN.md)

표 헤더와 PlatformDataTable의 정렬 버튼은 `t-table-header`를 사용하며 선언한 대소문자를 그대로 표시한다(Decided, #2541).<a name="rule-table-header-type"></a><!-- cite: 표 헤더와 PlatformDataTable의 정렬 버튼은 -->

목록 선택은 selected surface와 2px `border-selected` 막대(`RowSelectionBar`)를 함께 써서 색과 형태로 현재 행을 표시한다. 표의 분석 선택 칸도 같은 표식이며(직각 테두리 없음), 붙은 선택 칸의 막대는 행 구분선을 넘어 한 줄로 이어지고 키보드 포커스는 칸 안쪽 포커스 링으로 따로 보인다(#3764). 칸 전체에 tone 바탕이 있는 격자(`TreeMatrix`, 페이지 소유 칸 선택)는 선택 바탕 + 안쪽 2px `border-selected` 링을 유지한다: 선택 바탕이 «값 차이» tone 바탕과 거의 같아 막대만으로는 고른 칸이 보이지 않는다(#3919).<a name="rule-row-selection"></a><!-- cite: 목록 선택은 selected surface와 2px -->

### Table states

| Family | Hover / pressed / selected | Focus / disabled / busy |
| --- | --- | --- |
| Table | hover + selected checkbox/shape | focus-within이 cell을 가리지 않음; busy도 헤더 유지 |

## Tables

- `TreeMatrix`의 고정하지 않은 compact 열은 폭에 맞춰 줄어들며 최소 폭은 spacing 16단계다. 더 줄일 수 없으면 가로로 스크롤한다. 넘치는 쪽 고정 열의 안쪽 가장자리에 머리와 그룹은 `surface-sunken`, 본문은 `surface-card`로 옅어지는 그라데이션을 표시한다 (#2950).

- 열 묶음 편집은 «컬럼» 팝오버 안의 별도 선택 화면에서 한다. 선택 체크박스는 «열 이름 선택», 숨은 열은 «숨김»으로 구별하고 이동·핀·보이기 컨트롤은 함께 놓지 않는다. 일반 목록의 묶음 행은 기존 컨트롤 옆 `icon-xs` 메뉴 하나로 편집하며, footer는 «묶음 만들기» 다음 «기본값으로»다([ADR-0167](../../../../../docs/adr/0167-editable-column-groups.md)).

- 열 묶음 헤더는 sunken 헤더 띠 안에서 문구만 표시한다. 열 헤더와 같은 글자 역할이며 묶음 span 아래에 `border-subtle` 선을 둔다. 맨 위 묶음이 시작하고 끝나는 자리에는 헤더부터 본문 끝까지(행 그룹 행 포함) 1px `border-control` 경계선을 둔다. 오른쪽 고정 동작 열의 경계선은 `border-strong`을 쓴다. 묶음 경계는 묶음을 선언한 표에만 있다. 이름은 자기 span 안에서 왼쪽을 따라오고 말줄임·`title`을 제공한다. 새 토큰은 없다([ADR-0166](../../../../../docs/adr/0166-table-column-groups.md)).
- 열 구분선은 선택 옵션 `columnDividers`다: 열 헤더 줄과 본문의 열 사이에 1px `border-subtle`(기본은 행 구분선만). 묶음 경계 자리는 묶음 경계선이 이긴다.
- 폭을 선언한 열 묶음의 묶음 넘김 경계는 기존 pinned-column fade와 같은 gradient pseudo-element를 안쪽 가장자리에 쓴다(그림자 없음). 헤더·본문·행 그룹 행의 배경과 hover·선택·활성 배경을 따른다. 숨은 내용이 있을 때만 `grab`, 끄는 동안 `grabbing` 커서와 기존 visible focus ring을 쓴다.

### Table density

플랫폼 표 동작은 [06 §15](../../../../../docs/contract/components/15-01-static-table-selection.md#15-platform-data-table-contract)가 소유한다. 머리와 본문 셀의 최소 높이는 «표 크기» 메뉴에서 작게 28px, 보통(기본) 32px, 크게 40px로 고른다. `rowSize="dense"`인 표는 24px, 28px, 36px이고 셀 좌우 여백은 12px이다. 가상 행도 같은 높이를 추정값으로 쓴다. 보통의 셀 위아래 여백은 4px이다. 줄바꿈·대체 글꼴·키보드 포커스 표시·데스크톱 최소 24px 조작 영역을 확보할 때는 행이 커질 수 있다. 정밀도가 낮은 포인터에서는 셀의 최소 높이가 44px(`pointer-coarse:min-h-11`)이다. 나머지 화면의 44px 조작 영역은 MVP 이후 정책이다. 스크린샷의 조밀한 배치를 근거로 기본 높이를 낮추지 않는다.

행 영역 높이는 내용만큼이고 페이지에 남은 높이(최소 240px)까지만 커진다. 동작 열은 오른쪽에 고정하고 `toolbar`(32px) 버튼을 쓰며, 선택 열은 선택을 쓰는 기능이 있는 표에만 둔다([ADR-0037](../../../../../docs/adr/0037-table-filter-consistency.md)).

[Components §15 — Table size](../../../../../docs/contract/components/15-02-platformdatatable-toolbar-and-result-line.md#toolbar-line-and-result-line) · [Table size code](tableSize.ts) · [Header and body styles](TableBody.tsx)

표가 컨테이너보다 좁으면 남는 폭을 사용자가 폭을 바꾸지 않은 일반 열에 기본 폭 비율로 나눠 컨테이너를 채운다(선택·동작 열, 왼쪽 고정 열, 사용자가 조절한 열은 그대로). 컨테이너보다 넓으면 가로로 스크롤한다. 오른쪽 고정 동작 열 왼쪽에는 `border-strong` 1px 선을 둔다. 고정 열의 불투명 표면을 유지하고 그림자와 배경 틴트를 쓰지 않는다. 가로 스크롤의 끝에 닿기 전에는 선 바깥으로 20px 페이드를 표시한다. 열 묶음 경계는 `border-control`로 구분한다. 헤더 글자는 줄바꿈하지 않고 한 줄에서 말줄임(…)하며 전체 이름은 `title`로 준다(정렬·크기 조절 표시는 그대로 보인다). 셀·헤더 좌우 여백은 16px다(`rowSize="dense"`는 12px). 본문 셀은 기존대로 어디서나 줄바꿈한다(#1166).

- 헤더 sunken + secondary, 데이터 primary, 수치 우측 정렬+tabular, ID mono. 상태와 범주 label을 구별한다. 열 제목 case는 Typography roles를 따른다.
- row divider는 border-subtle; checkbox·검색·filter 경계는 border-control. hover에서 focus와 selected checkbox/표식이 사라지지 않는다.<a name="rule-table-control-borders"></a><!-- cite: checkbox·검색·filter 경계는 --><a name="rule-row-focus-on-hover"></a><!-- cite: hover에서 focus와 selected checkbox/표식이 사라지지 않는다 -->
- 열 너비는 머리 오른쪽 끝을 끌어서만 바꾼다 — 늘 보이는 1px `border-subtle` 구분선, hover·끄는 동안 `accent-primary`, 더블클릭은 기본 너비. "컬럼" 팝오버는 보이기 체크박스와 줄 끝 핀 토글, 고정 묶음을 위에, 맨 아래 "기본값으로"([ADR-0024](../../../../../docs/adr/0024-table-column-controls-drag-width-pin-in-list.md)).
- 표 toolbar는 한 줄이고 컨트롤은 모두 32px다(`Button size="toolbar"`, `@ap/ui` `Input inputSize="toolbar"` — 32px, `surface-sunken`, 13px). 왼쪽은 제목(설명은 ⓘ 툴팁)과 검색, 화면 키, 필터 줄이고 오른쪽은 결과 건수·신뢰와 그룹·표 크기·컬럼·복사·내보내기이며 ▾는 메뉴 버튼에만 둔다. 이 한 줄이 폭에 안 맞을 때만 필터·결과 줄을 아래 줄로 내린다(작업공간 패널 표는 늘 두 줄, 06 §15). 폭이 부족하면 `복사 → 그룹 → 표 크기 → 컬럼 → 내보내기` 순으로 `⋯` 메뉴에 들어간다(06 §15, 노드 1217c·1217d). 표 크기(작게·보통·크게)는 행 높이와 기본 열 너비를 조절한다. 글자는 위의 공통 역할을 쓴다. 체크박스는 어느 크기에서나 14×14다. 그 밖의 toolbar는 제목/설명과 검색·filter·동작을 분리해 정렬하고 폭이 부족하면 wrap한다. 가로 overflow는 표 영역에 가두고 toolbar 접근을 유지한다.<a name="rule-table-menu-icon"></a><!-- cite: ▾는 메뉴 버튼에만 둔다 -->
- selection은 대상·선택 수·clear를 보여 준다. 현재 page 선택과 전체 결과 선택을 혼동하지 않는다. Context/Scope 변경 시 selection을 해제한다. nested 버튼이 있는 행을 통째 clickable wrapper로 만들지 않는다.<a name="rule-row-nested-actions"></a><!-- cite: nested 버튼이 있는 행을 통째 clickable wrapper로 만들지 않는다 --> 행을 여는 표는 `onRowOpen`을 쓴다. 행 안의 컨트롤이 받은 클릭과 키는 행을 열지 않는다([Components §15](../../../../../docs/contract/components/15-02-platformdatatable-filter-line.md)).
- sort는 `aria-sort`, bulk action은 권한·대상이 명확해야 한다. copy/export 동작·고정 toolbar는 [ADR-0008](../../../../../docs/adr/0008-table-owned-export-fixed-toolbar.md)의 현재 계약을 따른다. 이 문서가 새로운 backend 작업을 추가하지 않는다.
- copy Tooltip과 표 column menu도 공유 floating 표면(그림자 포함)을 쓴다([ADR-0023](../../../../../docs/adr/0023-feedbackops-primitive-shapes-and-sizes.md)). 표에 따로 둔 border-only 처리는 없다.<a name="rule-tooltip-floating"></a><!-- cite: copy Tooltip과 표 column menu도 공유 floating 표면 --><a name="rule-floating-no-border-only"></a><!-- cite: 표에 따로 둔 -->

- 관리 화면에는 필터 레일이 없다. 필터는 표 위 필터 줄의 칩과 열 머리 편집기로 두고, 빠른 검색은 표 툴바 줄에 둔다([ADR-0105](../../../../../docs/adr/0105-one-table-filter-model.md), ADR-0022 보충).<a name="rule-table-toolbar-search"></a><!-- cite: 빠른 검색은 표 툴바 줄에 둔다 -->
[Shared typography roles](../../../../../DESIGN.md#typography-roles)
