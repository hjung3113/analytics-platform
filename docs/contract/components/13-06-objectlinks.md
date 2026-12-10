### ObjectLinks (Decided, #1930)

`@ap/components`의 본문 배치 조각. `kind`·`id`와 링크 옵션 `returnTo?`·`page?`·`global?`, 행의 `compact?`를 받는다. Kernel `objectLinks` 목록을 0개면 생략하고 1개면 목적지 이름의 `RowAction` + `PlatformLink`, 여러 개면 `RowAction` 모양의 «다른 화면» Popover로 그린다. Enter로 열고 Escape로 닫으면 트리거에 포커스를 돌려준다. 여러 항목의 접근성 이름은 «{id} 다른 화면에서 열기», title은 compact만 쓴다. 거부 항목은 disabled + `menuDenied`, 같은 이름은 공간 둘째 줄로 구분한다. `RowAction.menu?`는 같은 노드를 유지하는 본문 Popover 합성 옵션이며 기본은 기존 동작이다. 머리 배치는 `PlatformPage`가 `subjectLinks`로 소유하고 내부 묶음은 export하지 않는다. 자세한 선언·표시·의도 규칙은 [§22](../cross-menu-links.md#22-cross-menu-context-link).

`RowAction`의 `menu` 팝오버는 `open`, `defaultOpen`, `onOpenChange`를 받는다. 생략하면 닫힌 채 시작하고 사용자 동작으로 열린 상태가 바뀐다.

