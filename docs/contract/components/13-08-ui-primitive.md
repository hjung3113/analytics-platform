### UI Primitive

shadcn/ui + Radix 조합은 [04 프론트엔드 기술 스택](../../architecture/frontend-ui-ux.md#프론트엔드-기술-스택-decided-2026-09-25)에서 Decided다. primitive 구현과 공개 export는 SDK `@ap/ui`가 소유하며, 소비자는 `@ap/ui`에서 직접 import한다([ADR-0043](../../adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md)·[ADR-0046](../../adr/0046-design-system-source-moves-to-platform-whole-package.md)). `TabsList`·`TabsTrigger`는 같은 패키지의 shadcn 탭을 감싼 플랫폼 선택 표식 구현이다([ADR-0023 개정](../../adr/0023-feedbackops-primitive-shapes-and-sizes.md#개정--탭-선택-표식-2026-10-15)). `TabsList`는 선택 prop `overflow`(`'scroll'` 기본 = 넘치면 가로 스크롤, `'menu'`)와 `moreLabel`(기본 `더보기`, `@ap/ui`는 i18n을 모르므로 메뉴가 자기 문구를 넘긴다)을 받는다. `overflow="menu"`는 들어가지 않는 탭을 마지막 보이는 탭 바로 뒤의 `더보기 ⌄` 메뉴로 옮기고(선택 탭이 숨으면 버튼이 그 탭 이름과 선택 막대를 보인다), 목록 자신의 상자 너비를 재므로 컨테이너가 확정된 너비를 줘야 한다(flex 행이면 `min-w-0 flex-1`). 숨은 탭은 DOM에 `hidden`으로 남아 `TabsContent`의 `aria-labelledby`가 계속 풀린다.
키보드는 ←/→/Home/End가 [보이는 탭…, 더보기 버튼] 순서를 돌고, 버튼에서 Enter/Space/↓로 메뉴(`menuitemradio`)를 열며, Tab 정거장은 목록 하나(선택 탭이 숨었으면 더보기 버튼)다. 포커스로 탭을 고르는 것은 같은 목록의 다른 탭이나 더보기 버튼에서 옮겨 올 때뿐이며, 코드의 `.focus()`, 확인창이 돌려준 포커스, Tab 키로 들어온 포커스는 고르지 않는다. `src/ui`는 표식 없는 `TabsListBase`·`TabsTriggerBase`를 각각 `TabsList`·`TabsTrigger`라는 기능 이름으로 재수출한다. 아래 primitive 역할 예시는 그 구체 컴포넌트 매핑까지 확정하는 것은 아니다.

`ListTabs`·`ListToolbar`(`@ap/ui`)의 선택 prop `maxVisible?: number`(`ListToolbar`는 `tabsMaxVisible`로 넘긴다)는 `TabsList overflow="menu"`와 별개인 개수 기준 접기다. 값이 없으면(기본) 지금과 같다. 값이 있고 탭이 그보다 많으면 앞 N개만 탭 줄에 두고 나머지는 「더보기 ‹숨은 수›」 메뉴 버튼 하나에 담는다(메뉴 항목은 아이콘·라벨·tip·숫자를 그대로 싣는다). 더보기 버튼은 마지막으로 보이는 탭 바로 뒤에 둔다. 선택된 탭이 숨은 쪽이면 마지막 보이는 자리에 올리고 밀려난 탭이 메뉴로 간다(선택 필터는 항상 보인다). 탭 목록의 화살표 키는 그대로이고, 메뉴 버튼은 Tab으로 닿아 Enter·Space·↓로 열며 Esc로 닫으면 포커스가 그 버튼으로 돌아온다. 이유: 한 줄 툴바가 빠른 필터 몇 개만 보여 주고 나머지를 접을 수 있어야 메뉴마다 같은 방식으로 쓴다(도메인을 모르는 조각, [ADR-0052](../../adr/0052-rich-content-stays-in-the-sdk.md)). `ListToolbar`는 `tabs`이나 `title`이 주어질 때만 탭·제목 블록(`data-list-toolbar-main`, `basis-[22rem]`)을 그리고, 둘 다 없으면 액션만의 한 줄(액션도 없으면 `min-h-toolbar`의 빈 막대)이다.

`InfoTip`(`@ap/ui`): props `{ label: string; children: ReactNode; descriptionId?: string }`. 24px ⓘ 버튼(`<button type="button" aria-label={label}>`)이고, hover·포커스로 tooltip(`TooltipContent portal size="sm"`, 최대 18rem)이 열리며 Esc로 닫힌다. 같은 글은 늘 있는 `sr-only` 설명 칸(`div`라 목록 같은 블록 설명도 올바르게 담는다) 하나에 두고 버튼이 `aria-describedby`로 가리킨다(`descriptionId`를 주면 그 id, 섹션도 같은 칸을 가리킬 수 있다). 정적 안내 문장에만 쓴다: 경고·부분 데이터·미완료 상태·권한 안내·상태 배지는 ⓘ로 숨기지 않고 보이는 글로 둔다(첫 화면 점검 원칙). 표 툴바 ⓘ(`ToolbarDescription`)는 이 조각에 기본 라벨 「설명」만 채운다. 차트 머리의 ⓘ(compact 차트의 `description`, 라벨 「차트 설명」)와 `LaneTimeline`의 「조작 방법」 ⓘ도 이 조각이다.

`FocusTooltip`(`@ap/ui`)은 컨트롤이 속한 문서에서 누른 Tab, Shift+Tab, 방향키, Home, End가 키보드 포커스를 옮길 때 이름표를 바로 연다. 닫힌 팝업에서 돌아온 포커스, 코드가 따로 옮긴 포커스, 다른 창에서 돌아오거나 문서 밖에서 Tab으로 들어올 때의 포커스에는 이름표가 닫힌 채로 남는다. 포커스가 떠나거나 Esc를 누르면 이름표가 닫힌다. 마우스에는 네이티브 `title`을 쓴다.

`IconButton`(`@ap/ui`)은 이름표가 있는 아이콘 버튼이다. `Button`을 직접 그리며 `variant`와 `size`는 같은 값을 쓴다. `label`이 언제나 접근 가능한 이름이다. `aria-label`, `aria-labelledby`, `title`, `asChild`, `disabled`, `loading`은 받지 않는다. 메뉴나 팝오버를 열 때는 `<DropdownMenuTrigger asChild><IconButton … /></DropdownMenuTrigger>`처럼 트리거를 바깥에 둔다.

- 이름표는 버튼 위에 놓이고, 창 위쪽에 자리가 없으면 아래로 옮긴다. 마우스나 펜을 올리면 0.4초 뒤에 열린다. 이름표가 열려 있거나 포인터가 벗어난 뒤 0.3초 안에 다른 아이콘 버튼에 닿으면 바로 열린다. 다른 도구 줄에서도 같은 규칙을 따른다.
- 화면이 받은 Tab, 방향키, Home, End가 포커스를 버튼으로 옮기면 이름표가 바로 열린다. 포커스를 옮기지 않은 키는 처리가 끝나면 뒤의 이동에 쓰이지 않으며, 대화상자가 열리거나 닫히면서 자동으로 옮겨진 포커스에는 열리지 않는다. 키가 옮길 포커스를 기다리는 아주 짧은 동안 자동으로 옮겨진 포커스에는 열릴 수 있고, 이 이름표도 Esc를 막지 않고 다음 이동에 닫힌다. 브라우저 주소창처럼 화면 밖에서 누른 Tab으로 들어온 첫 버튼에도 열리지 않는다. 터치로도 열리지 않는다. 버튼을 누르거나, 포인터를 벗어나거나, 키보드 포커스를 옮기면 해당 이름표가 닫힌다. Esc는 이름표를 어떻게 열었든 닫고 버튼을 둘러싼 조작에도 그대로 전달된다. 먼저 등록된 조작이 Esc를 그 자리에서 끝내면 이름표는 다음 Esc나 포커스 이동에 닫힌다.
- `shortcut`은 버튼 이름 옆에 키 모양으로 단축키를 표시한다.
- `disabledReason`은 지금 쓸 수 없는 이유를 이름 아래에 표시하고 보조 기술에는 설명으로 준다. 버튼은 `aria-disabled`로 포커스를 받지만 클릭, Enter, Space가 동작하지 않고 바깥 트리거의 메뉴도 열리지 않는다. `pointerdown`은 기본 동작이 막힌 채 전달된다. 설명은 `IconButton`의 `aria-describedby`에 한 번 선언하며 이유와 함께 읽힌다. 보이는 글로 이유를 둘 자리가 있으면 `Button`의 `disabledReason`을 쓴다.

`Stepper`(`@ap/ui`)는 소비자가 선언한 `steps`(`{ id, label }` 배열)를 원·라벨·연결선이 있는 읽기 전용 순서 목록으로 표시한다. ID는 목록 안에서 고유해야 한다. `aria-label`은 목록의 이름이며 `completedLabel`은 완료한 항목의 보조 기술용 문구다. `current`와 `completed`는 독립적으로 선언한다. 현재 항목에는 `aria-current="step"`과 번호를 유지해 진행 위치를 보여 준다. 현재 항목도 완료 목록에 있으면 완료 문구를 함께 읽는다. 그 밖의 완료 항목은 `accent-primary-soft`로 채운 원 안의 체크로, 대기 항목은 `border-control` 테두리의 번호로 표시하고, 완료 항목 뒤 연결선만 `accent-primary`로 칠해 어디까지 왔는지 색으로 읽힌다. 마친 흐름은 `current`를 생략하거나 `null`로 두고 마지막 단계까지 `completed`에 넣어 완료를 표시할 수 있다. 건너뛴 단계의 완료 여부는 소비자가 정한다.

`ShortHash`(`@ap/ui`)는 `value` 앞 8자를 고정폭 글꼴로 한 줄에 표시한다. `prefixLength`는 양의 정수로 바꿀 수 있다. 버튼을 누르면 공유 `copyText`가 원본 전체를 복사하고 `role="status"`로 성공(「복사했습니다」) 또는 실패를 알린다. 줄인 값에는 포인터 hover와 키보드 포커스에서 전체 값이 담긴 공유 Tooltip이 열리고, 보조 기술에는 같은 값이 버튼의 설명으로 제공된다. 원래 길이가 표시 길이 이하면 Tooltip을 붙이지 않는다. 복사 문구는 `lang`(`ko` 기본, `en` 지원)을 따른다.

기본 `FieldRow`에서 한 줄 값은 행 오른쪽 끝에 붙인다. 이름과 ID처럼 짧은 값을 여러 줄로 쌓으면 각 줄을 행 오른쪽 끝에 붙인다. `UserChip`의 짧은 이름과 둘째 줄도 같다. 둘째 줄이 줄바꿈되면 이름을 둘째 줄과 같은 왼쪽 시작점에 맞춘다. 이름과 둘째 줄에는 글자 크기에 맞는 기본 줄높이를 쓴다. 너비가 부족해 줄이 바뀌는 글은 값 영역의 왼쪽에 맞추고 라벨은 값 첫 줄의 기준선에 맞춘다. 한글은 단어 사이에서 줄을 바꾸며, 공백 없는 긴 식별자는 값 영역 안에서 줄을 바꾼다. 날짜, 상태 배지, 버튼, 입력처럼 한 줄인 값은 오른쪽에 둔다.

`UserChip`·`UserAvatar`(`@ap/ui`)는 `@ap/contracts` `personFallbackLabel` 규칙에 따라 읽을 수 없는 이름(`null`·`undefined`·빈 값·공백·bare UUID)이나 조회 중(`pending`) 상태를 머리글자로 그리지 않는다. 대신 기존 빈 점선 원형(`border-dashed`)을 쓰고, `UserChip`은 `pending`이면 «…», 그 밖에는 `unavailableLabel`(기본 «이름 확인 불가», 영어 모드는 호출자가 «Name unavailable» 전달)을 표시한다. 아바타 단독 자리의 `UserAvatar`는 같은 빈 점선 원형에 `role="img"`와 해당 접근 이름(`aria-label`)을 붙이며, 옆에 같은 글이 이미 보이면 `decorative`로 보조 기술에서 숨긴다. 사람이 배정되지 않은 «미지정» 상태는 `UserChip(null)`과 섞지 않고 호출자가 자기 미지정 표시를 유지한다.

기본 `FieldRow`는 조회 중이거나 이름을 확인할 수 없는 `UserChip`도 이름이 한 줄인 칩과 같은 기준선에 맞춘다. `SelectTrigger`는 한 줄로 제한한 선택값을 글 시작 쪽에 맞춘다.

`FieldRow layout="property"`는 라벨과 값을 왼쪽에 맞춘다. 라벨 열은 행 너비의 4분의 1까지 쓰고 최대 120px이다. 간격을 뺀 나머지 너비를 값 열에 주며, 긴 라벨과 값은 각 열에서 줄을 바꾼다. 공백 없는 식별자도 값 열 안에서 줄을 바꾼다.

기본 `FieldList`는 목록 자체의 너비가 28rem 이상일 때 두 열, 52rem 이상일 때 세 열로 표시한다. 28rem 미만에서는 기본 한 열로 표시한다. `className`은 행을 직접 담는 최상위 `dl`에 적용한다. 열 수는 한 열 상태에서 잰 `dl` 테두리 상자의 너비로 정한다. 열 사이는 1.5rem, 열 안의 라벨과 값 사이는 0.75rem 띄운다. 열 안에서는 라벨 옆에 값을 왼쪽 정렬하고 두 첫 줄의 기준선을 맞춘다. 값 안에 쌓은 항목은 한 열일 때처럼 내용 너비를 써서 배지나 버튼이 열 너비만큼 늘어나지 않는다. 상태 배지와 단독 입력·버튼은 줄 가운데에 맞춘다. 같은 열의 라벨 너비는 내용에 맞추되 최대 7rem이며 긴 라벨은 줄을 바꾼다.

`FieldRow wide`, `layout`을 명시한 행, 행 이외의 자식은 전체 너비를 차지한다. 행 이외의 자식도 `dl`의 내용이므로 `dt`·`dd`를 담은 `div` 묶음으로 쓰고, 안내 문구는 목록 밖 형제로 둔다. `FieldRow wide`의 값은 첫 번째 열의 값과 같은 위치에서 시작한다. 행이 기본 여백(`inset` 기본값)을 쓰면 열 배치에서는 목록이 그 좌우 여백을 가져가 라벨의 시작점이 한 열일 때와 같다. 여백이 이미 있는 컨테이너 안의 목록은 행에 `inset="none"`을 쓰고, 한 목록에서 두 값을 섞지 않는다. `DatePicker`가 있는 목록은 날짜가 잘리지 않도록 35rem부터 두 열, 59rem부터 세 열을 쓴다. 행이 모두 `layout`을 명시한 목록은 각 행의 기존 배치를 쓴다. 카드의 입력과 동작은 [§12.9](../layout/12-09-form-placement.md#129-입력-폼-배치)를 따른다.

`FieldList layout="inline"`(선택)은 객체 메타를 한 줄로 둔다. `dl`이 `flex flex-wrap`이 되고 안의 `FieldRow`는 라벨(muted, `text-xs`)·값(`text-sm`) 가로 쌍이 되며 `dt`/`dd`는 그대로다. 넘치면 줄을 바꾸고 값을 자르지 않는다. 행의 `layout`이 목록 값보다 우선하고, `FieldRow layout="inline"`은 목록 밖에서도 `span` 쌍으로 쓴다. stepper·Gate·경고 같은 배지는 `dl` 밖 형제로 둔다.

`Callout size="compact"`(선택, 기본 `default`): 주 내용 카드 안 얇은 알림 한 줄. 패딩(`px-2.5 py-1.5`)·줄 높이·제목 글자(12px)만 줄이고 tone·아이콘·제목·동작과 본문 글자(12px)는 그대로다. 글은 그대로 보인다(hover 전용 금지).

예:

- Button
- Input
- Select
- Dialog
- Popover
- Tabs
- Badge
- `SeverityIndicator`는 심각도를 막대로 표시할 때 쓰며, 옆에 심각도 라벨을 이미 표시하면 `decorative`로 접근 이름이 중복되지 않게 한다.
- SDK 기본은 목록·표·패널의 빈 조회 결과에 왼쪽 정렬 `StateMessage` 카드, 첫 사용으로 화면 전체가 비었을 때 가운데 정렬 `EmptyState`다. 기능 화면의 목록 빈 상태에는 같은 카드(아이콘·제목, 다음 단계가 있으면 본문)를 그리는 `ListStateMessage align="start"`를 쓴다. 표의 첫 사용 안내는 [§19 선언한 빈 문구](19-01-rules.md#19-loading--empty--error-taxonomy)를 따른다.

`Combobox`·`MultiCombobox`의 팝업 검색 필드와 아래 목록 행은 팝업 테두리 바깥쪽에서 좌우 16px에 맞추고 같은 모서리 반경을 쓴다. 스크롤바가 자리를 차지하든 목록 위에 겹쳐 보이든 얇은 스크롤바는 오른쪽 여백 안에 둔다. 포커스 링은 입력받는 검색 필드 안쪽에만 표시하고 활성 행은 배경(강제 색상 모드에서는 모서리를 따르는 윤곽선)으로만 구분한다.

`Badge variant="secondary"`의 바탕·테두리·hover는 [DESIGN의 배지 규칙](../../../DESIGN.md#status--badges)을 따른다. `SeverityIndicator`에 `severity={null}`을 주면 막대 폭에 맞춰 가운데에 줄표(—)를 표시한다. 기본 접근 이름은 「심각도 미지정」이며 `label`로 지정할 수 있다. `decorative`를 주면 보조 기술에서 숨긴다.

`StatusBadgeFrame`(`@ap/ui`)은 소비자가 고른 `tone`으로 글자색과 12% 배경색을 정한다. `dot`을 주면 같은 tone의 장식용 점을 라벨 앞에 표시하며, `indicator`를 주면 그 표시를 우선한다. `tone`과 `token`을 함께 주면 그 token으로 배경을 칠한다. 호출자가 `token` 없이 `tintClassName`을 주면 앞점이 있어도 그 배경을 쓴다. `token`과 `tintClassName`을 모두 생략하고 앞점이 그려질 때(`tone`과 `dot`이 있고 `indicator`가 없을 때)는 앞점의 tone token으로 배경과 `data-token`을 정한다. 그 밖에는 `data-token`에 명시한 `token`을 적고, `token`을 생략했으면 `data-token`이 없다. `muted`는 배경에 muted 색을 쓰고 라벨에는 `text-text-secondary`를 써서 선택 행에서도 읽을 수 있게 한다. 라벨과 점의 색은 `StatusBadge`와 같은 tone 표(`statusTone.ts`, `muted` = `StatusBadge`의 `neutral`)에서 오고, 배경만 배지마다 다르다(`StatusBadge`는 `accent-*-soft`, Frame은 tone 12%).

`appearance="plain"`은 목록의 평범한 상태에 쓴다. 표시(`indicator` 또는 `tone`과 `dot`)와 글자만 그리고, 바탕과 여백과 `data-token`은 없다. 이때 `tintClassName`과 `token`은 쓰지 않으며 글자색은 `text-text-secondary`다. 무엇이 평범하고 무엇을 채운 배지로 남길지는 소비자가 정한다.

**Dialog 닫은 뒤 포커스:** `DialogContent`·`DialogContentBare`·`AlertDialogContent`는 열릴 때 `document.activeElement`를 기억하고, 닫을 때 Radix 기본 처리 뒤에도 포커스가 `body`에 있으면(`DialogTrigger`가 없어 Radix가 null 트리거에 포커스를 보낸 경우) 그 요소가 연결돼 있을 때 되돌린다. Escape·닫기 버튼 모두 같다. 트리거가 있는 대화상자는 Radix가 트리거로 보내므로 달라지지 않는다. 소비자의 `onCloseAutoFocus`가 `preventDefault`하면 소비자가 이긴다(다른 요소로 보내거나 되돌리지 않을 때). 오버레이 scope가 숨겨져 `useScopedAutofocus`가 이벤트를 막은 경로는 소비자 호출도 복원도 하지 않는다. 화면은 이 동작을 손으로 되풀이하지 않고, 열기 요소와 다른 대상(행 트리거·목록 제목 등)으로 보낼 때만 `onCloseAutoFocus`를 쓴다.

`DialogContent`는 기본 스크림에서 바깥 모서리 닫기 버튼을 렌더링하고 `scrim="palette"`에서는 그 버튼을 생략한다. 셸의 Command Palette는 접근 가능한 이름을 붙인 `DialogClose`를 검색 필드 안쪽에 직접 배치한다.

**미저장 변경 이동 확인 (ADR-0115):** 셸의 `LeaveConfirmDialog`가 Kernel `useLeaveRequest()`의 대기 요청 하나를 표준 `AlertDialog`(`alertdialog`)로 그린다. 메뉴가 주는 상세는 「이동하면 변경이 사라집니다.」 위에 더하고, 알려진 목적지 이름은 별도 줄에 둔다. 목적지가 지금 메뉴이면(메뉴 안 page 키 변경) 그 줄을 뺀다. `머무르기`는 기본 포커스·primary, `변경 버리고 이동`은 destructive다. Escape·바깥 클릭도 머무르기이며, 취소·확인의 포커스는 [§26](../platform-ui-contract/26-accessibility-baseline.md#26-accessibility-baseline)을 따른다. 팔레트에서 취소하면 검색어·선택 결과·검색 칸 포커스를 유지한다.

- 기본 `ToggleGroup`의 켠 항목에는 선택 면·테두리·글자 굵기를 함께 적용한다. `appearance="filter"`와 `variant="outline"`은 기존처럼 표시한다. `appearance="swatch"`는 트랙 없는 색 원이다. 켠 항목은 링 하나이고 테두리를 같이 쓰지 않으며, 색은 자식이 그린다.


#### 목록 표 (ListTable)

`ListTable`(`@ap/ui`)은 열 이름과 칸을 맞추고, 목록 너비에 따라 일부 칸을 아랫줄의 사실로 옮긴다. `ObjectRow`는 열 이름이 없는 개별 행이고, 정적 `Table`은 칸을 아랫줄로 옮기는 배치와 행 열기를 제공하지 않는다. 선택 줄은 `ObjectRow`와 같은 `RowSelectionBar`를 쓴다.

화면은 열 ID·이름·읽는 순서, `placement`(칸 자리), `columnAt`(열이 나타나는 너비), `gridClassName`(열 너비)을 선언한다. 너비는 가장 가까운 `@container/list-table` 상자를 기준으로 잰다. `columnAt`은 생략하면 항상 보이고, `2xl`은 42rem, `4xl`은 56rem부터 보인다. `never`는 사실 묶음의 열 이름을 눈에서만 숨긴다. 좁은 너비에서 눈에서만 숨는 열 전용 칸(`columnAt` 미만)과 아랫줄(`ListTableLowerLine`)의 칸, 그리고 어디에 있든 사실 묶음 칸(`layout="facts"`)은 읽기 전용 내용에만 쓴다. 이 칸들은 넘친 부분을 잘라 초점 윤곽선이 온전히 보이지 않으므로, 버튼·링크 같은 조작 요소는 아랫줄 밖에서 모든 너비에 보이는 `layout="column"` 칸에 둔다. 화면은 열 ID를 표 안에서 고유하게 짓고(DOM ID 참조는 선언 순서로 만들므로 공백을 포함한 임의 문자열을 쓸 수 있다), 행마다 선언 순서대로 빈 칸까지 둔다. 중복 열 ID, 선언되지 않은 열의 칸·행 이름, 표 밖의 칸은 예외를 던진다. 아랫줄로 옮기거나 눈에서 숨긴 칸도 읽는 순서에는 남는다.

`ListTableRow`는 `onSelect`가 있을 때 행 DOM 안의 처리되지 않은 일반 클릭과 Enter·Space로 열리며 포커스와 선택을 표시한다. 포털·내부 조작 요소와 그 라벨 클릭, 이미 처리된(`defaultPrevented`) 이벤트, 보조 키(Ctrl·Shift·Meta·Alt) 클릭, 행을 걸치는 글 선택을 끝내는 클릭에는 반응하지 않는다. `onSelect`가 없는 일반 행은 `tabIndex={-1}`로 Tab 순서에서 빠지되 ref를 통한 코드 포커스를 받고 누를 수 있는 행과 같은 포커스 윤곽선을 표시하며, 클릭·Enter·Space를 무시한다. 행 이름은 기본으로 열 이름과 칸 값을 순서대로 읽는다. `name`으로 읽을 칸의 순서를 정하고 이미 뜻이 드러나는 값은 `includeLabel: false`로 읽는다. 표와 행은 `data-testid`를 받고, 행은 화면이 넘긴 ref를 연결한다. 기본 두 줄 행의 최소 높이는 60px이고 `rowSize="one-line"`은 44px이다. `ListTableLoadingRow`도 같은 격자와 최소 높이를 쓰고, 화면이 넘긴 `busyLabel`을 본문 행 그룹에 붙인다.

`ListTableLowerLine`은 `until` 너비에서 칸을 격자로 돌려보낸다. 그 안의 `ListTableCell layout="fact"`는 열이 되기 전까지 점으로 나뉜 사실 한 개를 그린다. `layout="facts"`는 `Fact` 여러 개를 한 칸에 담는다. 표 밖의 같은 사실 줄은 `FactLine`과 `Fact`로 그린다. 점은 장식이며 읽거나 복사하는 글에 들어가지 않는다. 칸 내용과 배지, 조회·빈 상태·오류·더 보기·사라진 행의 포커스는 화면이 정한다.
