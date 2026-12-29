### GroupedSelectionList — 분류된 선택 목록 (Decided, ADR-0155)

`@ap/ui`의 도메인 없는 제어형 목록. 기능 패키지는 플랫폼 중 `@ap/ui`만 import할 수 있어서(경계 게이트 `tooling/architecture/check-boundaries.mjs`, [ADR-0097](../../adr/0097-platform-features-and-role-based-names.md)) 토큰 발급·권한 부여 화면이 쓰는 이 조각은 `@ap/ui`에 두고, `@ap/ui`는 Kernel에 의존하지 않으므로 문구를 prop으로 받는다. 소비자는 `{ id, label, items: { id, label, description?, badge?: { label, tone? }, disabledReason? }[] }[]`와 검색 placeholder·목록 `aria-label`을 선언한다. 각 id는 목록 전체에서 유일해야 한다. 문구는 `messages?: Partial<GroupedSelectionMessages>`이고 비운 키는 한국어 기본값이다. `GROUPED_SELECTION_MESSAGES`가 ko/en 표를 내보내므로 `useI18n`을 쓰는 메뉴는 `GROUPED_SELECTION_MESSAGES[lang]`을 넘긴다.

- `mode: 'multiple'`은 `value: readonly string[]`와 `onChange(ids)`를 받는다. Checkbox 행, 현재 검색에 보이는 활성 행만 대상으로 하는 그룹 3상태 선택·`n/m`, 전체 선택 수, 모두 해제를 제공한다. `presets?: { id, label, description, itemIds }[]`는 활성 항목을 기존 선택에 더한다. 설명은 공유 Tooltip과 버튼의 접근성 설명으로 제공한다.
- `mode: 'single'`은 `value: string | null`과 `onChange(id)`를 받는다. RadioGroup/RadioGroupItem을 사용하고 선택한 행 이름을 표시한다. 프리셋은 다중 선택 전용으로 타입에서도 금지하며 그룹 전체 선택·개수를 보이지 않는다.
- 프리셋의 선택 옵션 `onApply?()`는 프리셋 적용의 `onChange` 다음에 실행한다. 소비자가 선택 출처를 기록할 수 있으며 수동 행 선택에는 실행하지 않는다. 생략하면 기존 동작 그대로다.
- 검색은 그룹 이름·항목 이름·설명·id를 대소문자 구분 없이 찾는다. 검색과 프리셋 머리는 소비자가 소유한 한 스크롤 층 안에서 sticky다(단일 모드 `header="field"` 제외, 아래 표시 옵션). 목록은 자체 높이 제한이나 스크롤 층을 만들지 않는다.
- 비활성 항목은 설명 아래 이유를 표시하고 조작·프리셋·그룹 선택으로 바꾸지 않는다. 배지는 SDK가 StatusBadge로 렌더링한다. 키보드와 포커스는 공유 Checkbox·RadioGroup primitive를 따른다. 기본 행의 라벨과 설명은 공백 없는 긴 문자열도 행 너비 안에서 줄바꿈한다.
- 선택 수는 기본 `role=status`로 알린다. `announceSelection={false}`는 수를 그대로 보이되 라이브 알림만 끈다(페이지 조건 편집기 등 소유 폼이 선택 표시를 맡는 경우).
- 표시 옵션(모두 옵트인, 생략하면 위 기본 모양 그대로):
  - `density: 'compact'`: 설명 없이 라벨만 보이는 낮은 행. 긴 라벨은 자르지 않고 줄을 바꾼다. 설명은 행 끝 ⓘ 툴팁(`InfoTip`과 같은 모양)으로 옮기되 ⓘ는 Tab 순서에서 빼고 체크박스·radio의 접근성 설명이 설명과 비활성 이유를 갖는다(행마다 Tab 정지점 하나). 키보드로 그 체크박스·radio에 오면 같은 툴팁이 열리고 Esc로 닫힌다(마우스 클릭으로는 열지 않음, hover는 ⓘ에서). 비활성 행의 이유는 툴팁에만 두지 않고 라벨 아래 글로 보인다.
  - `hideDisabled`: 비활성이면서 선택되지 않은 행을 목록 끝 토글 뒤로 접는다. 토글 문구 `messages.hiddenItems(count)`는 소비자가 이유를 담아 준다(예: «로그인 세션에서만 쓰는 권한이라 토큰으로 못 받음 18개»). 펼친 행은 이유를 글로 보인다. 선택된 비활성 행은 접지 않는다. 개수는 현재 검색에 맞는 접힌 행만 세며, 접힌 행만 검색에 맞으면 «검색 결과 없음» 대신 토글이 남는다. 단일 모드에서도 쓸 수 있다.
  - `selectionSummary: 'chips'`(다중 전용): sticky 머리에 선택 항목을 칩(× 해제, 비활성 항목은 해제 버튼 없음)으로 보인다. 6개를 넘으면 머리 안에서 따로 스크롤하지 않고 «+N»으로 접고, 누르면 펼치며 «접기»로 돌아간다. 머리 아래 경계선이 지나가는 행이 비치지 않게 닫는다. Enter·Space나 보조 기술 활성화(`detail=0`)로 칩을 해제하면 사라진 칩의 포커스를 다음에 보이는 활성 칩, 이전 칩, 남은 칩이 없으면 검색칸으로 옮긴다(#3928). 활성화 때 칩 버튼에 포커스가 없었어도(문서에 포커스가 있어도) 같은 칩으로 옮긴다. 앞뒤 칩은 활성화할 때의 목록 순서로 정하며, 같은 변경에서 `groups`도 바뀌면 다시 그린 뒤 실제로 보이는 활성 칩 중에서 찾는다. 제어형 호출부가 변경을 거부하면 포커스를 옮기지 않고 요청을 버리며, `onChange` 안에서 포커스를 다른 컨트롤로 옮기거나 스스로 해제했으면 그대로 둔다. 포인트 클릭과 Tab 순서는 바뀌지 않는다.
  - `presetPreview`(다중 전용): 프리셋을 sticky 머리 위의 «버튼 | 추가될 항목» 줄로 옮기고, 추가될 활성 항목을 줄임표 없이 모두 나열한다. 모두 이미 선택돼 있으면 «추가할 항목 없음». 프리셋 설명은 기존처럼 툴팁과 접근성 설명이다.
  - `header: 'sticky' | 'field'`(단일 전용, 기본 `sticky`): `field`는 선택 행 이름 표시와 sticky 머리를 없애고, 검색칸을 폼 필드처럼 목록 바로 위에 둔다. 그룹이 하나면 그 이름을 검색칸 위 제목으로 올리고 목록 안 그룹 제목은 생략한다(폼 안의 단일 선택). 생략하면 위 sticky 머리 그대로다.
  - 새 문구 키는 `GroupedSelectionOptionMessages`로 따로 두어 기존 `GroupedSelectionMessages` 전체 객체를 만드는 소비자 타입이 깨지지 않는다. `GROUPED_SELECTION_MESSAGES` ko/en 표는 두 타입을 모두 채운다.
  - 첫 소비자: 서비스·개인 토큰 발급 드로어가 네 옵션을 모두 켠다.

