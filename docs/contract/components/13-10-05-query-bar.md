##### 펼친 조회 바

펼친 조회 바는 기간(시작일·포함 종료일·단축 범위), 대상, 선언한 조건 묶음을 한 줄에 두고 폭이 부족하면 줄을 바꾼다. 적용 동작은 별도 줄에 둔다. 대상 대화창에는 적용할 수 있는 분류와 그 결과 열이 표시된다. 소속 기준은 하단 설정에서 대상과 함께 적용하며 대상 요약에는 «그 시점 소속»만 덧붙인다. 날짜와 기존 링크의 편집 규칙은 [Kernel §6.3](../kernel/06-04-time-contract.md#ctx-time)을 따른다.

`useReportQueryBarStatus`의 선택적 `conditionEditorKeys`는 편집기를 직접 열 수 있는 Context 키다. `periodAwaitingApply`는 기간이 초안에만 있음을, `targetAwaitingApply`는 초안이 필수 대안 대상 조건을 충족함을 뜻한다. `QueryView`는 적용된 조회에서 해당 조건이 여전히 누락된 경우에 이 값을 읽는다.

`applyStatus`의 `available`은 화면에 이 초안에 대해 활성화된 `적용` 버튼이 있다는 뜻이다. `blocked.reason`은 적용을 실행할 수 없는 이유를 전달한다. 버튼 위치 안내는 조회 바 버튼의 설명에 둔다. `reasonKey`가 본문의 누락 조건과 일치하면 같은 사유는 한 번만 표시한다. `applyStatus`를 생략하면 본문은 선택한 기간이나 대상이 아직 적용되지 않았다는 사실만 안내한다.
`useRegisterContextEditorFocus`의 콜백은 선택적으로 `{ key, opener }`를 받아 해당 조건을 열고, 생략된 요청에는 기존 일반 편집기 열기 동작을 제공한다. `QueryView`의 조회 전 상태는 같은 페이지의 조회 바가 제공한 키에 대해 조건 버튼을 그린다.

