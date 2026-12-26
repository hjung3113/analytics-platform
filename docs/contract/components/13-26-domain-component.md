### Domain Component

업무 의미가 있는 컴포넌트다.

예:

- EquipmentValidityTimeline
- MetricVersionDiff
- WaferJourneyTimeline
- VOCStatusTimeline

Domain Component를 억지로 Platform Component로 승격하지 않는다.

---

분석 보드의 활동 범위(최대화·최소화·닫기)와 복원 칩·레일 상태 표시는 [docs/16 §4](../../design/analysis-board.md#4-화면-구조-decided)와 [ADR-0087](../../adr/0087-board-minimize-restore-history.md)이 소유한다.

`focus=` 이외의 식별자로 상세를 복원하는 소비자는 `DetailDrawer`의 선택 prop `focusOnOpen`으로 도착(`false`)과 사용자가 연 상세(`true`)를 전달한다. 생략하면 Kernel의 기존 `focus=` 도착 판정을 따른다. 포커스 이동과 닫힐 때 복귀는 서랍이 소유한다. 선택 prop `reveal`(`@ap/ui` `useDetailPanelSlot`의 선택 `reveal`)은 사용자가 같은 상세를 다시 연 것을 알린다. 슬롯이 그 시점의 등록 목록으로 판단해, 다른 등록자가 앞에 있으면 새로 넘겨받고 이미 앞에 있으면 아무 일도 하지 않는다(다시 그리거나 다시 읽지 않음).

목록 행에서 페이지를 떠나지 않고 상세를 여는 메뉴(예: 큐의 VF 항목)는 `@ap/components`의 `useInPlaceDetail<S>({ rows, enabled, refresh?, leave? })`를 쓴다. 메뉴는 행의 여는 링크·버튼에 `control(list, rowKey, value)`를 펼치고, 페이지 수명 동안 마운트된 상세에 `selected`·`close`·`refresh`·`returnFocusRef`를 넘긴다. 일반 클릭만 그 자리에서 열고 수정 키·가운데 클릭은 브라우저에 맡긴다. `enabled`가 false면 `control`은 아무것도 더하지 않아 링크는 원래 이동을 지킨다. 닫히거나 다시 읽은 뒤 포커스는 같은 행, 연 때 목록의 다음 행, 이전 행, 지금 그 자리의 행, 페이지 제목 순으로 돌아가며, 늦게 마운트되는 가상 행을 기다리고 사용자가 다른 곳으로 옮긴 포커스는 가져오지 않는다. 행 키는 메뉴의 표 행 id를 그대로 넘긴다. 세부는 `useInPlaceDetail.test.tsx`가 고정한다.
상세에 저장하지 않은 글이 있을 수 있으면 선택 옵션 `leave`에 `(value, proceed)`를 받는 함수의 ref를 넘긴다. 훅은 그 자리에서 여는 클릭마다 새 값을 넘기고, 메뉴가 `proceed()`를 부를 때 연다. 부르지 않으면 열린 상세와 포커스 복귀 자리가 그대로다. 생략하면 바로 연다.
열린 행을 강조할 메뉴는 훅의 `activeRowId(list)`를 표의 `activeRowId`에 넘긴다. 상세가 닫혔거나 해당 목록의 현재 `rows`에 열린 행이 없으면 `null`을 반환한다.

**소유 표면 중지(Decided, [ADR-0088](../../adr/0088-surface-pause-detail-slot.md)):** 등록자를 소유한 화면이 잠시 가려졌지만 마운트는 남아 있으면(`@ap/ui` `SurfacePauseScope`, 예: 최소화된 보드) 그 등록자는 상세 슬롯의 자리를 지키되 보이지 않는다. 슬롯은 닫힌 것으로 보고(`open` false, 셸 aside 숨김), `activation`을 올리지 않고, `onSuperseded`·`onClose`를 부르지 않는다 — 중지는 종료가 아니다. 더 새 등록자가 슬롯을 가져가면 위 규칙대로 기존 등록자는 종료되고, 재개했을 때 여전히 승자인 등록자만 다시 보이며 그때 `activation`이 +1이라 VOC 드로어는 새로 보이는 상세에게 자리를 내준다. 중지된 상태로 새로 등록하는 등록자는 보이는 상세를 밀어내지 않는다. 중지된 `DetailDrawer`는 자기 transient UI를 닫고 포커스를 가져오거나 앞 화면으로 돌려주지 않는다. 최소화·복원 때 상세 우선권은 [ADR-0088](../../adr/0088-surface-pause-detail-slot.md)의 표(①–④)가 정한다.

