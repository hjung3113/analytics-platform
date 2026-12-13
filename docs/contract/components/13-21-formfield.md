### FormField — 라벨·입력·도움말·오류 (Decided, [ADR-0161](../../adr/0161-form-field-hint-always-visible-render-function.md))

- `@ap/ui`의 `FormField({ label, required?, showRequiredMark?, requiredMark?, requiredText?, tip?, action?, hint?, error?, errorRole?, id?, describedBy?, className?, children })`. `children`은 렌더 함수이고 `control`(`id`·`aria-describedby`·`aria-invalid`·`aria-required`)을 라벨 가능한 입력 **하나**에 펼친다(`<Input {...control} />`). `id` 기본값은 `useId()`이고 `describedBy`는 도움말·오류 id 뒤에 붙는다. 한 필드에 입력이 여럿이면 `FormField`를 나눈다.
- 순서는 라벨 → 입력 → 도움말 → 오류, 간격 6px, 루트는 `content-start`로 위쪽 정렬한다(나란히 놓인 필드 중 한쪽에만 도움말이나 오류가 생겨도 다른 쪽 입력 칸이 내려가지 않는다). 라벨은 `FieldLabel`(필수 `*`, 선택 `tip`). 도움말(`text-xs text-text-muted`)은 **항상 보이고** 오류가 나도 남는다. 오류(`text-xs text-text-danger-label`)는 그 아래에 더하고 문구는 `break-keep`이다.
- 입력 옆에 놓는 버튼은 `action?: ReactNode`로 전달한다. 라벨 아래 한 줄에서 입력과 버튼의 높이 중심을 맞추고 8px 간격을 둔다. 입력 쪽이 남는 폭을 쓰고 버튼 쪽은 줄어들지 않는다. 도움말과 오류는 이 줄 아래에 놓인다. `action`을 생략하면 기존 입력 배치를 쓴다. 버튼을 조건부로 표시하면서 입력 노드와 포커스를 유지하려면 버튼 대신 빈 Fragment(`<></>`)를 전달한다. 빈 버튼 칸은 공간을 차지하지 않는다.
- `ap/form-field-action`은 작성된 클래스 이름을 읽어, 모든 상태에서 가로로 배치되는 줄에 `FormField`가 하나 있고 옆 버튼에 정렬용 클래스(`mt-*`·`-mt-*`·`pt-*`의 0이 아닌 값, `self-end`)가 있으면 보고한다.
  - 줄의 `className`이 고정 문자열이어야 한다. 조건식·`cn()`·전달받은 `className`, variant에 따라 방향이나 표시 방식이 바뀌는 줄은 리뷰에서 확인한다. 조건·브레이크포인트·클래스 병합을 추적하면 세로로 배치되는 정상 상태까지 잘못 보고할 수 있다.
  - 한 줄을 따로 쓰는 버튼은 필드 줄 밖에 두며, 이 규칙은 `basis-*`를 읽지 않는다.
  - 줄의 `items-end`는 요소 자식이 `FormField` 하나와 버튼뿐일 때만 보고한다. 여러 라벨이 달린 입력 옆에 공통 버튼을 두는 줄에서도 쓰이는 정렬이다.
  - 버튼을 감싼 요소의 여백, `Button`·`button` 이외의 컴포넌트, `md:flex`처럼 특정 너비부터 flex가 되는 줄은 이 규칙이 읽는 범위 밖이므로 리뷰에서 확인한다.
  - 뒤에 오는 클래스가 여백을 덮어쓰거나 별개의 조건이 필드와 버튼이 동시에 나타나지 않게 하면 보고될 수 있다. 이때는 해당 위치에 이유를 적어 lint를 끈다.
- `aria-describedby`는 도움말 id, 오류 id, `describedBy` 순서이며 있는 것만 넣는다. `aria-invalid`는 오류가 있을 때만, `aria-required`는 `required`일 때만 입력에 닿는다. `Combobox`는 트리거 button에 둘 다 전달하고, `MultiCombobox`는 `aria-required`를 button에 넘기지 않는다.
- 오류에는 기본적으로 `role="alert"`·`aria-live`를 쓰지 않는다. 여러 필드가 한꺼번에 오류를 내므로 필드마다 알리지 않는다(§26/§19 한 알림자). 한 필드에 대한 서버 거절을 즉시 알려야 할 때만 `errorRole="alert"`을 선택적으로 쓴다. 호출하는 쪽은 제출하거나 칸을 벗어날 때 `error`를 넣고(글자마다 넣지 않는다), 제출이 막히면 첫 잘못된 입력으로 포커스를 옮긴다.
- 오류 테두리는 각 입력이 칠한다: `Input`·`Textarea`·`SelectTrigger`·`Combobox` 트리거는 `aria-invalid:border-accent-danger`, `MultiCombobox`는 바깥 div의 `has-[[aria-invalid=true]]:border-accent-danger`. 감싸개는 테두리를 칠하지 않는다.
- 이전: `log-knowledge`(`CatalogDrawer`·`ItemFormParts`·`SpecControls`)와 `improvement-items`의 일반 필드 사본은 `FormField`로 이전했다. 여러 컨트롤을 한 라벨 아래 묶는 경우(`OwnerPicker`, `HandoffOwnerFields`, `IssueState` `ChoiceField` 등)는 억지로 이전하지 않고 루트 위쪽 정렬(`content-start`)만 맞춘다. `notice-voc`는 이미 `FormField as Field` 별칭으로 사용한다.

폼 검증 조각은 모두 옵트인이고 기존 기본값은 바뀌지 않는다.

- `FieldLabel`·`FormField`의 `requiredMark?: 'asterisk' | 'text'` 기본값은 `'asterisk'`다. `'text'`는 «· 필수»를 표시하고, `requiredText`로 소비자가 Kernel i18n의 `requiredMark` 번역을 넘길 수 있다. `FormField.showRequiredMark`는 입력의 `aria-required`를 유지하면서 외부 라벨에 이미 표시한 시각 표식을 숨길 때만 사용하며 기본값은 `true`다. `RequiredMark`는 두 표식 모양을 같은 방식으로 그린다. `FormField.errorRole="alert"`은 단일 서버 거절에만 사용하고 여러 필드의 입력 검증에는 사용하지 않는다. `@ap/kernel` 메시지 `requiredMark`는 ko/en을 제공한다.
- `useValidatedSubmit({ validate, onValid })`는 제출 값을 검증하고 필드별 `errors`와 `handleSubmit(values)`를 돌려준다. 오류가 있으면 렌더 후 폼 안의 `[aria-invalid="true"]` 컨트롤 중 꺼지지 않은(`:disabled`가 아닌) 첫 컨트롤로 포커스를 옮긴다(꺼진 칸은 포커스를 받을 수 없다). 한 필드를 수정할 때는 `clearError(field)`로 그 오류만 지우고, `clearErrors()`는 닫기·초기화·모드 변경처럼 폼 전체가 리셋될 때 사용한다. 서버가 거절한 칸은 옵트인 `setServerErrors(errors)`로 같은 `errors`에 두면 같은 규칙으로 첫 칸에 포커스가 간다(`{}`로 지움). `FormField`의 render-prop `control`을 실제 입력에 펼쳐야 한다.
- 선택 적용 가능한 의사결정 규칙 조각(`DecisionRuleKind`, `createDecisionUndoToastAction`, `DecisionReasonField`, `requiredDecisionReasonError`, `DecisionImpactConfirmDialog`)의 공개 API와 사용법은 [`@ap/ui` 문서](../../../packages/sdk/ui/docs/decision-rules.md)를 따른다.
- `Button.disabledReason?: ReactNode`는 버튼이 `disabled` 또는 `loading`일 때만 보이는 설명을 그려 `aria-describedby`로 연결한다. 이 prop을 전달하면 설명이 숨겨져 있는 동안에도 같은 wrapper를 유지해 버튼 노드와 ref가 바뀌지 않는다.
- `Button`과 `FormSurfaceSubmit`의 짧은 사유는 버튼 아래 기존 폭에 표시한다. 긴 사유는 여유 공간이 있으면 15rem까지 넓어지고 단어 단위로 줄바꿈하며, 아래 콘텐츠를 필요한 높이만큼 민다. 시작 정렬 줄에서는 끝 방향으로, 끝 정렬 줄에서는 시작 방향으로 넓어지며 버튼들의 가로 위치는 유지한다. `DialogFooter`와 `SheetFooter`의 끝 정렬 줄 및 `FormLayout`의 동작 줄에는 이 규칙이 적용된다. 직접 구성한 끝 정렬 줄에는 버튼을 감싸는 행에 `button-reason-end`를 붙여 사유 문구도 끝 정렬한다.
- `FormSurfaceSubmit`은 저장 중(`pending`)에 단축키 칸을 레이아웃에 남긴 채 숨기고 그 자리에 스피너를 표시한다. 제출 시 필드 오류를 표시한다.
- `validateLines(text, rule, { maxLines, maxLinesMessage? })`는 CRLF·LF·CR 줄을 1부터 검사하고 상한 다음 줄을 오류로 보고한다. 마지막 줄바꿈 하나로 생긴 빈 줄은 세지 않으며, 상한 뒤 내용을 조용히 버리지 않는다. `LineErrorList`는 선택적 `id`를 받고 처음 5개 오류와 «외 n건»을 표시하며 `messages`로 Kernel `lineError`·`lineErrorMore` 번역을 연결할 수 있다. 상한 메시지는 Kernel `lineLimitExceeded`를 넘긴다.

