##### 펼친 조회 바

펼친 조회 바는 기간(시작일·포함 종료일·단축 범위), 대상, 선언한 조건 묶음을 한 줄에 두고 폭이 부족하면 줄을 바꾼다. 적용 동작은 별도 줄에 둔다. 대상 대화창에는 적용할 수 있는 분류와 그 결과 열이 표시된다. 소속 기준은 하단 설정에서 대상과 함께 적용하며 대상 요약에는 «그 시점 소속»만 덧붙인다. 날짜와 기존 링크의 편집 규칙은 [Kernel §6.3](../kernel/06-04-time-contract.md#ctx-time)을 따른다.

`useReportQueryBarStatus`의 선택적 `conditionEditorKeys`는 편집기를 직접 열 수 있는 Context 키다. `periodAwaitingApply`와 `targetAwaitingApply`는 기간과 대안 대상이 초안에만 있는지를, `applyStatus`는 적용 가능 여부와 적용을 막는 사유를 전달한다.
`useRegisterContextEditorFocus`의 콜백은 선택적으로 `{ key, opener }`를 받아 해당 조건을 열고, 생략된 요청에는 기존 일반 편집기 열기 동작을 제공한다. `QueryView`의 조회 전 상태는 같은 페이지의 조회 바가 제공한 키에 대해 조건 버튼을 그린다.

