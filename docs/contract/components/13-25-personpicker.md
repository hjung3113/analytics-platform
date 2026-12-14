### PersonPicker

`@ap/components`의 `PersonPicker`는 `label`, 호스트의 `search: PeopleSearch`, `value: GroupMember | null`과 `onChange`를 받는 단일 사람 선택 필드다. 선택값의 `userId`는 소비자가 쓰기 명령에 전달한다. 목록과 선택값은 `EntityPicker`와 같은 한 줄 형식으로 «이름 (부서)»를 표시해 동명이인을 구분한다. 부서까지 같으면 디렉터리가 제공한 표기가 같다. 검색, 값 지우기, 입력 전 후보, 오류의 규칙은 `EntityPicker`를 따른다. 단, [EntityPicker](13-24-entitypicker.md#entitypicker) 2번 항목과 달리 이름이나 부서의 앞뒤 공백을 뺀 전체가 UUID 형식이면(단독 UUID) `userId`와 달라도 확인 불가 값으로 본다(이름은 «이름 확인 불가», 부서는 생략).

`clearPlacement`는 [EntityPicker](13-24-entitypicker.md#entitypicker)와 같다. 기본값은 `'outside'`이며 `'inside'`로 선택 해제 버튼을 필드 안에 둔다.

