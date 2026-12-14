### ActorName

`@ap/components`의 `ActorName`은 사람 id 하나를 Kernel `useActorLabels` 규칙으로 표시한다. 조회한 이름, 세션 사용자는 «나», 조회 중이면 «…», 조회가 끝난 뒤 이름이 없으면 «이름 확인 불가»를 쓴다([Kernel §4](../kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities)). 목록을 `PeopleNamesScope`로 감싸면 행의 이름 조회를 하나로 묶는다. `id`가 `null`·`undefined`·빈 문자열이면 «—»를 표시한다. 읽기에 표시 이름이 있으면 `name`으로 넘겨 조회를 건너뛴다. 공백만 있는 `name`은 Kernel 규칙을 따른다. 전달받거나 조회한 이름은 앞뒤 공백을 걷어 내고, 전체 id와 같거나 UUID 형식이면 «이름 확인 불가»로 표시한다. UUID는 대소문자 차이도 같은 값으로 본다. Kernel의 대체 표기가 전체 id를 포함할 때도 «이름 확인 불가»를 쓴다.

이름은 주변 문장이나 컨트롤의 일부인 평문이다. 이름에 별도 Tab 정지나 id 툴팁·`title`·접근성 설명을 두지 않는다. 목록과 버튼 안에서도 `<ActorName id={id} />`를 쓰고, 글자 스타일은 감싼 자리와 `className`으로 정한다.

