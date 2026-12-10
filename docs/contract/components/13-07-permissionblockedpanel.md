### PermissionBlockedPanel (#2534)

`PermissionBlockedPanel`(`@ap/ui`)에 `layout="card"`를 주면 잠금 아이콘과 설명을 가운데 카드에 표시한다. `layout="panel"`(기본값)은 기존 배치·상태별 아이콘·요청 버튼·`requiredScope` 출력과 문구를 그대로 쓴다. 카드는 `requiredRole?: string`을 주면 역할명을 «필요한 역할»로, `requiredRole`을 생략하고 `missing?: { permission: string; system?: string }`을 주면 권한명과 선택 시스템명을 «필요한 권한»으로 표시한다. 카드에서는 `requiredScope`를 표시하지 않는다. `lang`은 `ko`(기본값) 또는 `en`이다.

소비자는 `requestStatus`에 맞춰 `requestAction`에 요청 또는 상태 버튼을, `exitAction`에 허용된 이동 버튼을 전달한다. 카드는 본문과 왼쪽을 맞춘 한 줄에 `requestAction`, `exitAction` 순서로 놓는다. 메뉴·Scope 게이트에서는 `none`일 때 기본 강조 버튼 «권한 요청», `pending`일 때 상태 주소가 있으면 보조 버튼 «내 권한 요청 보기»를 먼저 놓는다. `approved-partial`은 승인 아이콘·«승인됨 · 아직 필요한 것»과 «남은 권한 요청» 버튼을 쓴다. `not-requestable`이면 요청 버튼을 생략한다. 열 수 있는 홈이 있으면 각 상태에서 같은 보조 버튼 «홈으로»를 `exitAction`으로 전달한다. 페이지 이동은 `Button asChild`와 `PlatformLink`를 조합해 버튼 모양의 링크로 표시한다. 제자리에서 요청 대화상자를 여는 동작은 버튼으로 표시한다.

`description`을 생략하면 카드가 상태에 맞는 설명을 표시한다. `pending`은 «검토 중» 배지 없이 본문으로 알리며, 본문에 `role="status"`를 둔다. 페이지 게이트는 `headingLevel={2}`와 `announceBody`를 쓰며 버튼은 알림 영역 밖에 둔다. 요청 대상과 제출 자격은 소비자와 서버가 판정한다. 카드는 조회·권한 판정·신청을 실행하지 않는다. 요약과 감사 메타데이터에는 기존 `summary`, `decisionId`, `evaluatedRelative` props를 쓴다.

메뉴가 자기 화면 안에서 권한 거부를 그릴 때는 공개 훅 `useAccessRequestSlot()`(앱이 꽂은 요청 슬롯, 없으면 `null`)과 `AccessRequestEntry kind="link"`에 `{ kind: 'permission', permission }` 대상을 주어 셸 메뉴 거부와 같은 «권한 요청»(원래 주소 포함)과 «홈으로»를 둔다(L-03, #3764). `kind="link"`는 대화상자를 그리지 않고 앱의 요청 폼 링크만 따른다: 상태를 읽는 동안은 자리를 지킨 busy 버튼, 읽기에 실패하면 요청 없이 «다시 시도»만 두고, children의 셋째 인자 `readMessage`로 그 사유를 카드에 쓴다. 기본값 `dialog`는 지금 동작 그대로다. Site·room 자리는 `useScopeAccessRequest()`를 쓰며, 이 훅은 세션에 Scope 요청 데이터(`requestableScopes`)가 있을 때만 슬롯을 준다.

#2640의 `useAccessRequestState`(`@ap/components`)는 메뉴·Scope 게이트와 기능의 페이지 링크형 요청 입구에 같은 확인 상태와 문구를 제공한다. 기능 다리는 이 훅을 기능 화면에 전달한다. 확인 중에는 요청 버튼을 포커스할 수 있지만 실행할 수 없고 `aria-busy`를 붙인다. 각 대상의 확인은 최대 8초이며, 실패하면 상태를 알리고 다시 읽을 수 있을 때 «다시 시도»를 표시한다. 메뉴와 Scope 슬롯은 원본 확인 상태, 재시도 함수, 세션·대상을 담은 `readKey`를 넘긴다. `useAccessRequestRead`가 제한 시간과 재시도를 한 곳에서 관리하고, 대상이 바뀌면 새로 시작한다. 확인이나 재시도 중 포커스한 버튼이 사라지면 남은 동작이나 페이지로 포커스를 옮긴다.

