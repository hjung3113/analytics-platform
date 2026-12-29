##### Inspector

`Inspector`(`@ap/components`, **Decided**, [ADR-0080](../../adr/0080-inspector-forms.md))는 분석 화면의 보조 설정(대상·범례·옵션)을 `sections`(`id`·`title`·`icon`·`summary?`·`render`)로 한 번 선언하고 `form`으로 보인다. `stack`은 [WAI-ARIA APG 아코디언](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/)을 따른다: 제목(`h3`) 안의 버튼이 `aria-expanded`·`aria-controls`를 갖고 Enter·Space로 바뀌며, 여러 섹션을 함께 열 수 있는 것이 기본이다(`defaultExpanded` 생략 = 모두 열림). 제목은 줄어들지 않고 접힌 섹션의 `summary`는 머리에 말줄임과 `title` 속성으로 남으며, 스택 전체가 스크롤하고 섹션 안은 스크롤하지 않는다([Carbon 아코디언](https://carbondesignsystem.com/components/accordion/usage/)의 원칙). 내용 패널은 `region`이 아니다(APG의 landmark 남용 경고). `rail`은 40 px 열에 섹션당 아이콘 버튼 하나이고, 버튼은 섹션 제목을 접근 가능한 이름으로 갖고 `@ap/ui` Tooltip이 포커스에서도 보인다. 클릭·Enter는 그 섹션을 비모달 Popover peek로 열고(오른쪽으로, 맨 위에 섹션 제목(`h3`)이 보이고 peek의 이름이 된다), Escape는 닫고 포커스를 그 버튼으로 돌리며, peek은 한 번에 하나다. 열린 버튼은 색만이 아니라 막대 표시와 `aria-expanded`로 드러난다. **섹션 내용은 질의를 소유하지 않는다**: 질의는 Inspector 위(메뉴)에 두고 결과를 `render`에 넘긴다.
섹션 토글·peek·`form` 전환은 Inspector 밖의 어떤 것도 다시 실행하지 않는다(`stack`은 섹션을 마운트한 채 유지, `rail`은 peek 중인 섹션만 마운트하고 닫힌 섹션의 `render`는 호출하지 않으며 `form` 전환 때 섹션 내용은 다시 마운트된다). 펼침 집합은 `platform:inspector-expanded:v2:` 뒤에 `[userId, menuId, persistKey]`의 JSON을 붙인 키에 기억한다. `persistKey`는 정적 ID이며 사용자나 라우팅된 메뉴가 없으면 메모리에 둔다. 새 키에 값이 없고 등록·폐기 메뉴 ID로 소유권을 하나로 정할 수 있으면 이전 v1 키의 펼침 집합을 읽는다. 빈 배열은 모두 접힌 상태로 복원한다. 편집은 새 키에 저장하고 이전 값은 보존한다. `expanded`/`onExpandedChange`로 controlled도 된다. "모두 접으면 레일" 전이는 만들지 않는다(사용자 변형 컨펌 선행).

펼침 기록에는 만료 시점이 없다. 지원하는 브라우저 프로필이 이전 펼침 기록 읽기에 더 이상 의존하지 않는다는 근거가 생기면, 소유자 승인을 받은 별도 후속 변경에서 호환 읽기를 제거한다.

후보(미구현): `PermissionGuard`(현재는 셸 `RouteOutlet`의 권한 게이트).

