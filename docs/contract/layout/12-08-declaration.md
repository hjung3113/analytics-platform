### 12.8 PanelWorkspace — 작업 영역 선언 API (#4493)

[PanelWorkspace](12-08-panelworkspace.md)의 패널 구성은 `@ap/components` 루트의 선언 빌더(`workspace`, `tabs`, `split`, `column`, `preset`, `named`, `conditional`), 열리고 닫히는 패널의 선언(`panelSlots`)과 훅(`useWorkspacePanels`), 만든 차트의 그림(`MadeChartFrame`), 관련 타입(`WorkspaceRole`, `WorkspaceConditionalRole`, `WorkspaceAddedRole`, `WorkspacePlacement`, `WorkspaceMenuItem`, `WorkspaceTree`, `OpenPanel`, `MadeChartPanel`)으로 작성한다. 메뉴가 역할·기본 패널·배치 트리(또는 단일 프리셋·`fit`/`stack` 기본이 다른 이름 붙은 프리셋)·`mode`·`compact` 규칙만 선언하면 `workspace(...)`가 `PanelWorkspaceProps`를 직접 돌려준다(`<PanelWorkspace {...workspace({ ... })} />`).

- **빌더:**
  - `tabs(...roles)`: 비어 있지 않은 탭 그룹. `'*'`는 `added` 패널이 순서대로 들어갈 자리다.
  - `split([weight, tree], ...)`: 가로 분할(자식 2개 이상).
  - `column([weight, tree], ...)`: 세로 분할(자식 2개 이상).
  - `preset(id, label, tree)`: 이름 있는 단일 프리셋.
  - `named({ fit, stack }, presets)`: 이름 있는 여러 프리셋과 모드별 기본 프리셋.
  - `conditional(role, enabled = true)`: 조건부로 열리고 닫히는 역할. 트리에 적을 수 있고 `primary`는 될 수 없다. `enabled`가 `false`면 출력 `panels`와 배치에서 빠진다.
  - `workspace({ key, label, roles, primary, layout, added?, mode?, form?, compact?, reveal?, addition?, away?, removed?, scope?, recipe?, toolbar? })`: 선언을 `PanelWorkspaceProps`로 변환한다.
- **변환 규칙 (`workspace`):**
  - `key` → `persistKey`, `mode` → `initialMode`, `compact.below` → `compactBelow`, `compact.layout` → `compactLayout`, `reveal` → `revealRequest`, `addition` → `analysisPanelAddition`, `away` → `awayPanels`, `removed` → `removedPanels`, `scope` → `persistenceScope`, `recipe` → `panelRecipe`, `toolbar` → `toolbarActions`. `mode`를 생략하면 `stack`으로 시작한다. 생략된 선택 필드는 출력 객체에서 뺀다.
  - `roles`의 JavaScript 고유 키 열거 순서(배열 인덱스 같은 정수형 ID가 오름차순으로 먼저 오고, 나머지 문자열 키는 삽입 순서)대로 활성 역할(`conditional`이 아니거나 `enabled: true`)만으로 `panels`를 만들고 그 뒤에 `added`를 순서대로 붙인다. `role.height`는 `preferredHeight`, `role.selectionSourceId`는 `analysisSelectionSourceId`, `primary`와 일치하는 역할에만 `primary: true`를 붙인다. `icon`·`minWidth`·`minHeight`·`badge`·`onRemove`·`onRemoveRequest`와 `declarationId`·`analysisSelectionDrop`·`onOpenSettings`·`collapse`·`float`·`preserveStackRowHeight`·`pin`·`keep`은 있을 때만 같은 이름으로 넘긴다.
  - `form`은 한 `key`를 함께 쓰는 선언(예: 드릴 단계별 형태)의 이름이다. `defaultLayoutRevision`에 `<form>:<mode>`를 넣어, 손대지 않은 배치만 형태나 `mode`가 바뀔 때 새 기본 배치를 따른다.
  - 활성 역할 중 하나라도 `menuItems`를 선언하면 `panelMenuItems`를 방출하고, 선언하지 않은 역할에는 빈 배열 `[]`을 돌려준다.
  - 맨 트리는 단일 프리셋 `default`로, `preset`은 그 `id`로, `named`는 JavaScript 고유 키 열거 순서(배열 인덱스 같은 정수형 ID가 오름차순으로 먼저 오고, 나머지 문자열 키는 삽입 순서)대로 `presets`를 만든다. `named`의 `defaults.fit`은 `initialPreset`이고, `defaults.stack`은 `defaults.fit`과 다를 때만 `stackPreset`에 넣는다.
- **닫힌 역할이 있는 트리:** 고정 역할은 모든 트리에 정확히 한 번 적고, 조건부 역할과 `'*'`는 한 번 적거나 뺀다. 트리는 열린 역할만으로 접는다.
  - 닫힌 역할은 탭 묶음에서 빠지고, 빈 묶음은 자기 비율과 함께 사라진다.
  - 자식이 하나 남은 분할은 그 자식으로 바뀌고, 자식은 **분할의** 비율을 받는다. 남은 형제는 적힌 비율을 지키므로 빈 너비를 비율대로 나눈다.
  - `'*'`에는 `{ row }`를 선언한 패널과 그 트리가 이름으로 적은 id를 뺀 `added` 패널이 들어간다.
- **역할의 `placement`:** 처음 여는 배치는 트리를 따르고, `placement`는 이미 있는 배치에 패널이 합류할 때만 쓴다. 고정 역할과 탭 묶음을 함께 쓰는 역할은 생략한다. 배치 동작은 [패널 자리](12-08-panel-placement.md#패널-자리)에 있다.

| 선언 | 합류하는 자리 | 출력 |
| --- | --- | --- |
| 생략, 프리셋 트리에 적힌 조건부 역할·`added` | 트리에서 같은 묶음인 패널 옆 탭 | `placement: 'preset'` |
| 생략, 트리에 없음 | 기본 패널 묶음의 탭 | 없음 |
| `'below'` | 맨 아래 새 줄 | `placement: 'below'` |
| `{ below: n }` | 맨 아래 새 줄, 화면 맞춤에서 `n`% | `placement: 'below'`, `panelSplits` |
| `{ row: '줄-id' }` | 같은 id끼리 나누는 아래 줄 | `placement: { row }` |
| `{ before: '역할', share: n }` | 그 역할의 묶음 왼쪽 `n`% | `panelSplits`(역할이 닫혀 있어도 유지) |

- **열리고 닫히는 패널:** `panelSlots`로 선언하고 `useWorkspacePanels`로 쓴다. 규칙은 [패널 선언과 훅](12-08-panel-slots.md#패널-선언과-훅)에 있다.
- **검사:** 런타임은 선언된 고정 역할과 프리셋에 대한 모든 참조를 검사한다. `primary`가 선언되지 않았거나 조건부 역할이거나, 각 프리셋 트리와 `compact.layout`이 모르는 역할을 적거나 역할·`'*'`를 두 번 적거나 고정 역할을 빠뜨리면 예외로 거부한다. 프리셋 트리에서 `placement` 없는 조건부 역할이나 `'*'`의 탭 묶음에 고정 역할이 없을 때, `{ before }`가 선언하지 않은 역할을 가리킬 때도 거부한다. 이 검사는 `enabled`와 무관해 잘못된 선언은 첫 렌더에서 실패한다. `added`의 id는 데이터에서 오므로 중복은 예외가 아니라 `PanelWorkspace`의 개발 진단이 알린다. `named`에서는 `defaults.fit`·`defaults.stack`이 방출된 프리셋 ID에 없는 경우(빈 프리셋 맵 포함)도 예외로 거부한다. 타입은 빈 `roles`, 선택 키·키 집합이 다른 유니온·숫자 리터럴 키·인덱스 시그니처(템플릿 리터럴 포함)가 있는 `roles`, 조건부 역할의 `primary` 사용, 알 수 없는 `primary`·역할·`named.defaults`, 빈 `tabs`, 자식 2개 미만 분기 같은 흔한 실수를 컴파일 시점에 더 일찍 막고, ID 형식·크기·가중치는 `PanelWorkspace`가 원래 예외로 검사하지 않으므로 선언 계층에서 중복 검사하지 않는다.
- **타입 검사 한계:** 타입 검사는 역할 맵의 겉보기 타입에서 계산하는 조기 피드백이다. 스프레드, 넓혀진 계산 키, 타입 좁히기(`Pick`·더 좁은 주석·명시적 타입 인자 등)로 타입에서 지워진 키는 컴파일을 통과할 수 있지만 `workspace()`의 런타임 검사가 명확한 메시지로 거부한다. 패널 구성이 달라지는 메뉴는 분기별로 고정 키가 드러나는 역할 객체를 직접 만들고, 더 큰 객체에서 일부 역할만 쓸 때는 해당 키만 실제로 복사해 넘긴다.
- **호환성:** 저장 키, 프리셋 ID, 패널 ID, `data-workspace-primary` 표식, 저장 바이트 형식, 저장 뷰 v1 그래프 형식, 900px 기본 `compactBelow`와 읽기 시 무쓰기 규칙은 직접 `PanelWorkspaceProps`와 `useSavedViewPanels`를 쓸 때와 같다.

#### 옵션과 설명 선언 (`DeclaredWorkspace`)

`<DeclaredWorkspace {...declaredWorkspace({ ... })} />`는 `workspace()`와 같은 선언에 `options`와 `explain`을 더 받는다. 메뉴는 콜백·상태·저장 뷰 훅을 쓰지 않는다. 둘 다 선언하지 않으면 `workspace()`와 같은 화면이고 버튼이나 줄이 늘지 않는다. `recipe`는 `explain`이 대신하므로 넘기면 타입 오류다.

```tsx
const ORDERS = declaredWorkspace({
  key: 'orders', label: text('주문', 'Orders'), primary: 'bars',
  roles: { bars: { title: text('매장별 주문', 'Orders by store'), declarationId: 'storeBars', render: options => <StoreBars order={options.order} /> } },
  layout: tabs('bars'), options: { items: [ORDER_OPTION] }, explain: true,
});
```

- **`options: { items }`:** 작업 영역 도구 줄의 `보기` 메뉴로 그리고, 값은 모든 역할의 `render(options)`에 넘긴다. 값은 옵션의 page key에 둔다(기본값 = 키 없음). 매니페스트 `pageKeys`에 없는 키는 값의 주인과 관계없이 첫 렌더에서 예외다. 잘못된 값이면 작업 영역 대신 이름을 밝힌 경고와 `초기화`를 보여 본문이 조회를 보내지 않는다.
- **`explain: true`:** Registry가 아는 패널(`declarationId`, 없으면 역할 id)의 동작 메뉴에 `이 패널 만든 방법`을 둔다. 하나만 열리고 주소와 저장 뷰에 남지 않는다.
- **설명이 닫히는 때:** 뷰 열기(같은 뷰·같은 조건 포함), 조회 조건·Scope·사용자·세션 변경, 그 패널이 닫힐 때다. 되돌아와도 다시 열리지 않는다. 드릴과 page key 변경에는 남는다. 패널 `숨기기`는 닫기가 아니다.
- **`explain: { except, back }`:** `except`는 뺄 패널 id다. `back(panel, close, { slot, panel })`가 뒷면만 바꾸고 상태는 작업 영역에 남는다. 셋째 인자는 열린 자리와 패널이고, 고정 역할이면 `panel`이 없다.
- **상태의 주인은 하나:** `options`와 `explain`에 `value`와 `onChange`를 함께 주면 메뉴가 상태를 가진다. `explain`의 값은 설명이 열린 자리의 id이고, 깊이가 그리는 패널(`role: { depth, slot }`)이면 선언한 패널 이름이다. 이때 작업 영역은 옵션 값을 주소에서 읽거나 쓰지 않고, 잘못된 값의 검사와 경고도 메뉴 몫이다. 반쪽만 주면 타입 오류이자 첫 렌더 예외이고, 떠 있는 동안 주인을 바꿔도 예외다.

#### 패널 추가와 만든 차트 선언 (`DeclaredWorkspace`)

`declaredWorkspace`에 `panels`를 주면 작업 영역이 `useWorkspacePanels`를 대신 부른다. 열린 패널은 `added` 역할로 그려져 트리의 `'*'` 자리나 자기 `placement`에 열리고, 옵션 값과 설명을 고정 역할과 똑같이 받는다. 메뉴는 본문만 준다.

```tsx
const ORDERS = declaredWorkspace({
  key: 'orders', label: text('주문', 'Orders'), primary: 'bars',
  roles: { bars: { title: text('매장별 주문', 'Orders by store'), render: () => <StoreBars /> } },
  layout: tabs('bars', '*'),
  panels: panelSlots({
    source: { panel: 'bars', reserved: 'held-source' }, keep: { depth: 'held', query: 'held' }, pins: 'pins',
    panels: { bars: { role: true }, regions: {} },
  }),
  bodies: { regions: { title: text('지역 비중', 'Share by region'), render: () => <RegionShare /> } },
  add: true,
  charts: { body: chart => <OrderChart chart={chart} /> }, // 데이터를 읽고 <MadeChartFrame chart={chart} rows={rows} />를 그린다
});
const OrdersPage = () => <PlatformPage layout="fill"><DrillLayout fill><DeclaredWorkspace {...ORDERS} /></DrillLayout></PlatformPage>;
```

작업 영역을 `DrillLayout` 안에 두면 `fill`을 준다. 없으면 좁은 폭(예: 설정 서랍이 열린 옆)에서 모든 패널의 높이가 0이 된다.

- **`panels`와 `bodies`:** `role: true`가 아닌 패널마다 본문 하나가 있어야 한다. 빠진 본문, 선언하지 않은 패널이나 항상 고정 역할인 패널의 본문은 첫 렌더에서 예외이고, 대부분 타입 오류로 먼저 드러난다. 패널이 모두 고정 역할이면 `bodies`는 `{}`다. `panels`가 있으면 `added`·`reveal`·`addition`·`removed`는 작업 영역이 정하므로 넘기면 타입 오류다. `depth`를 생략하면 메뉴 드릴의 단계를 쓴다. `followable`인 패널의 동작 메뉴에는 본문의 `menuItems` 앞에 `따라가기로 바꾸기`가 있고(셋째부터의 짝 패널은 빼고), `closeSource: false`로 지키는 패널은 `숨기기`와 `삭제`가 이유와 함께 사용 불가다.
- **훅을 메뉴가 부를 때:** 작업 영역 위에서 패널을 알아야 하는 메뉴는 `useWorkspacePanels`를 직접 부르고 그 결과를 `panels`에 준다. 이때 작업 영역은 훅을 다시 부르지 않고 선택 제공자(`AnalysisSelectionInstances`)도 알림(`notice`)도 그리지 않는다. 둘과 `depth`는 메뉴 몫이고, `depth`를 작업 영역에도 주면 타입 오류이자 첫 렌더 예외다. `away`에 적은 자리는 배치에 남기고 그리지 않는다.
- **함수 본문:** 본문이 열린 패널에 따라 달라지면 `bodies`에 `panel => 본문`을 준다. 제목, 배지, 높이, 놓기 대상, 메뉴 항목이 패널마다 다를 수 있다. 그릴 수 없는 패널도 이 본문의 제목과 배지를 지킨다.
- **깊이가 그리는 패널의 자리:** `role: { depth, slot }`인 패널의 자리를 배치에 적으려면 그 `slot` 이름의 역할을 닫힌 `conditional(…, false)`로 선언한다. 역할은 자리만 뜻하고, 그 깊이에서는 `bodies`의 본문이 그 자리에 그려진다.
- **본문의 `height`:** `아래로 쌓기`에서 줄이 처음 받을 높이의 요청이다(`화면 맞춤`에는 쓰이지 않는다). 탭으로 합류하는 패널에 주면 합류한 줄 전체의 높이가 되고, 정해진 줄 높이는 저장된다. 이미 더 큰 높이가 저장된 줄은 그대로다. 그래서 자기 줄에 열리는 패널에만 준다. 만든 차트의 높이는 `charts.height`이며 뜻이 같다. 적지 않으면 높이를 요청하지 않고, 새 줄로 옮기면 기본 줄 높이를 받는다. 높이를 적지 않은 줄이 둘인 배치에서 둘째 줄에 패널이 합류하면 두 줄이 기본 줄 높이로 정해지는 것은 모든 패널에 같은 기존 규칙이다.
- **`add: true`:** 도구 줄의 `패널 추가`에 본문이 있고 지금 고정 역할이 아닌 패널을 보인다. 더할 수 없는 패널은 이유와 함께 사용 불가다. `추가하면 고정`은 선언에 `pins`가 있을 때만 보인다.
- **`add: { items, preview, reasonAction, shown, chartDisabledReason }`:** 메뉴의 목록으로 `패널 추가`를 그린다. `preview`와 `reasonAction`은 `PanelAddMenu`의 것과 같다. `shown`은 고정 역할이 지금 그리고 있는 항목의 id이고, 열린 패널과 함께 `이미 있음`으로 보인다. `이미 있음` 행을 고르면 고정을 바꾸지 않고 그 패널이나 같은 id의 고정 역할을 앞으로 가져와 포커스를 둔다. 여러 개가 열려 있으면 따라가는 패널이 먼저이고, 셋째부터의 짝(`overflow`)은 다른 것이 없을 때만 고른다. id가 같은 패널도 역할도 없는 항목은 고를 수 없다. `chartDisabledReason`은 패널 한도에서 차트 종류에 다는 이유를 대신하고, `undefined`로 적으면 종류를 고를 수 있는 채로 두고 추가할 때 거절한다. 더할 수 없는 이유는 항목의 것이 먼저이고 없으면 작업 영역이 채운다. 차트의 `새 패널`도 같은 목록을 쓴다. 짝(`beside`)이 있는 패널은 [`again` 규칙](12-08-panel-slots.md#패널-선언과-훅)이 내는 방식만 보인다. `again`을 생략한 짝이 열려 있으면 그중 아무 패널도 저장하지 않은 방식만 보이므로, 따라가는 패널과 유지한 패널이 함께 열려 있으면 둘 다 보이지 않는다. 열린 짝이 모두 숨겨져 있으면 `again: false`여도 두 방식을 모두 보인다. 읽을 수 없는 패널은 저장된 방식으로 센다.
- **`settings: true`:** 열린 패널과 배치의 모든 역할의 동작 메뉴에 `패널 설정`을 둔다. Registry가 모르는 역할은 고칠 것 없는 서랍이 열린다. 역할에 `onOpenSettings`를 직접 적으면 그것을 쓰고, `undefined`로 적으면 그 역할에는 없다. 이름과 받는 방식은 Registry 선언에서, 입력과 출처는 `panelSlots`의 `inputs`에서, 지금 값은 살아 있는 선택에서 읽으므로 메뉴는 콜백을 주지 않는다. `inputs`에 없는 입력은 나오지 않고, `none: 'page'`인 입력은 선택 유지 때만 나온다. 따라가는 입력은 지금 읽는 패널의 이름을 보이고, 읽는 패널이 없으면 이름이 없다. 유지한 입력은 `use`를 저장하되, 선언도 값도 `filter`면 뺀다. 고치지 않은 입력은 그대로 둔다. 고정 역할은 그 깊이에서만 열려도 내보내는 선택만 보인다. 셋째부터의 짝 패널(`overflow`)에는 없다. 생략하면 만든 차트에만 있다.
- **`settings: { subject }`:** 화면이 다루는 다른 조건(드릴, 정렬 등)을 문자열로 준다. 바뀌면 설정 서랍이 닫히고, 되돌아와도 다시 열리지 않는다. 설명은 닫지 않는다.
- **`reason`:** `(panel, sentence)`로 그릴 수 없는 패널(`problem`)과 차트를 메뉴의 방식으로 그린다. `sentence`는 SDK가 보일 문장이다. `undefined`를 돌려주면 SDK 문장이 남는다.
- **`charts: { body, height }`:** `패널 추가`에 메뉴 `chartFields`로 만드는 `종류로 만들기`를 붙이고, 만든 차트의 동작 메뉴에 `패널 설정`(모양, 쌓기)을 둔다. 매니페스트에 `chartFields`가 없으면 첫 렌더에서 예외다. `body`는 그릴 수 있는 차트에만 불린다.
- **`MadeChartFrame`:** 메뉴가 읽은 행으로 만든 차트를 그린다. 막대는 기준 값마다, 선은 기준 값과 날짜(`YYYY-MM-DDTHH:mm:ss`)마다 한 행이다. 행이 없으면 빈 상태를, 차트와 맞지 않으면 그 필드 이름과 그릴 수 없음을 알린다. 막대에서 고른 값은 `<인스턴스 id>.selection` 키로 나가며 고정 패널의 선택과 섞이지 않는다. 고를 수 없는 값은 `isPointSelectable`로 정한다. 주석과 내보내기가 쓰는 차트 id는 메뉴·인스턴스·지표·기준으로 정해 다른 메뉴나 지운 뒤 만든 차트와 주석을 나누지 않고 저장 뷰를 열면 같은 주석이 보인다.
- **만든 차트의 설명:** `이 패널 만든 방법`은 Registry가 아는 패널의 것이라 만든 차트에는 없다.
- **그릴 수 없는 저장 패널:** 메뉴가 더는 만들 수 없는 차트와 `problem`이 있는 패널은 제자리에 그 문제에 맞는 이유를 보이고 조회를 보내지 않는다. 지울 때까지 받은 그대로 다시 저장한다.
- **설정 서랍:** 화면 상태라 주소와 저장 뷰에 남지 않는다. 그릴 수 없는 초안은 저장을 막고, 열려 있는 메뉴 뷰를 `수정됨`으로 만들어 다른 뷰를 열기 전에 [뷰 전환 질문](../kernel/21-03-selector-save-address.md)을 받게 한다. 떠나거나 새로 고칠 때도 묻는다. 초안은 서랍을 닫거나 그 질문에서 버리면 없어진다. 서랍은 뷰 열기, 조회 조건·Scope·사용자·세션 변경, 그 차트가 닫힐 때 닫히고 되돌아와도 다시 열리지 않는다. 드릴은 차트가 남아 있으면 서랍을 닫지 않고(`settings.subject`에 넣지 않았을 때), 앞으로·뒤로는 조회 Context도 그대로일 때만 닫지 않는다. 잘못된 옵션 값의 경고가 작업 영역을 대신하면 서랍도 초안을 버리고 닫히며, 초기화한 뒤 다시 열리지 않는다.
- **조회 조건 변경의 뜻:** 조회 Context가 바뀐 것만 조회 조건 변경이며 이전 기간으로 되돌아가는 것도 같고, 페이지 조건은 아니어서 더한 패널과 열린 서랍이 남는다.
- **차트를 숨길 때:** 설정 서랍은 `숨기기`한 차트 옆에 그대로 열려 있고, 저장을 막는 초안도 계속 보인다.
- **저장 한도:** 패널 24개에 이르면 `종류로 만들기`는 그대로 열리지만 모든 종류가 이유와 함께 사용 불가이고(기본이며 `add.chartDisabledReason`이 대신한다), 목록의 패널도 그 이유를 보이되 이미 열린 패널은 한도 대신 `이미 있음`을 보인다. 입력이 16개를 넘을 패널은 그 패널만 이유를 보인다. 이미 열린 차트의 설정은 그대로 된다.

작업 영역 선언의 작은 예와 시험 방법은 [선언 예](12-08-declaration-examples.md#선언-예)에 있다.
