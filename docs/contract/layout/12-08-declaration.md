### 12.8 PanelWorkspace — 작업 영역 선언 API (#4493)

[PanelWorkspace](12-08-panelworkspace.md)의 패널 구성은 `@ap/components` 루트의 선언 빌더(`workspace`, `tabs`, `split`, `column`, `preset`, `named`, `conditional`), 연결 사본 훅(`useLinkedCopies`), 관련 타입(`WorkspaceRole`, `WorkspaceConditionalRole`, `WorkspaceAddedRole`, `WorkspacePlacement`, `WorkspaceMenuItem`, `WorkspaceTree`, `LinkedCopiesConfig`, `LinkedCopiesOptions`, `LinkedCopyAddress`, `LinkedCopyGraphSpec`, `LinkedCopyState`, `LinkedCopyTarget`, `LinkedCopyTime`)으로 작성한다. 메뉴가 역할·기본 패널·배치 트리(또는 단일 프리셋·`fit`/`stack` 기본이 다른 이름 붙은 프리셋)·`mode`·`compact` 규칙만 선언하면 `workspace(...)`가 `PanelWorkspaceProps`를 직접 돌려준다(`<PanelWorkspace {...workspace({ ... })} />`).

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

- **연결 패널·붙잡은 사본 (`useLinkedCopies`):**
  - `{ publisher, local, original, copy, source, time, originalTitle, address, owner, focusReturn, onLocalClose? }`와 `{ localItem, addPeriod, useFacts, isReady, isDenied? }`를 받아 `{ originalItem, facts, comparison, revealRequest, addition, openLocal, closeLocal, followSelection, closeOriginal, closeComparison, follow }`를 돌려준다. 원본/비교 사본 슬롯 상태, 저장 뷰 v1 그래프 직렬화·복원(`useSavedViewPanels`), `revealRequest`, `analysisPanelAddition`, 닫기 뒤 포커스 복귀와 `followSelection` 억제, `openLocal`·`closeLocal`·`followSelection`·`closeOriginal`·`closeComparison`·`follow` 동작을 SDK가 소유하고, 도메인 쿼리(`useFacts`)·준비 판정(`isReady`)·종결 거부 판정(`isDenied?`)·주소 코덱(`address.decode`/`encode`)·문구·본문 렌더링은 메뉴에 남는다.
  - `owner`가 바뀌면 슬롯 상태를 `{ original: 'page', comparison: null }`로 즉시 초기화하고, `owner`·슬롯 상태·직렬화된 v1 그래프 투영·명시적 `onOpen` 전달이 커밋될 때만 단일 상태 레코드 안의 `lifetime` 토큰을 단조롭게 갱신해 지연된 Save 응답이 주소 파생 그래프 변동이나 Open 경계를 넘어 묶이지 않게 한다. 이미 유효하게 열려 있는 원본(`page` 또는 `open`)에 대한 동일 항목 재열기는 기존 슬롯 정책과 Save 수명을 유지하며, 수동 대상 변경이 승인되거나 대상·로컬 항목이 어긋나거나 `isDenied`가 종결 거부를 보고하면 대기 중인 이전 항목의 연결 reveal을 폐기하고 유효 연결 대상(`originalItem`)이 일치할 때만 승격한다(동일 대상이 대기 중일 때는 유지). 외부 주소 도착으로 소유 로컬/재정의 원시 키가 바뀌면(같은 바이트로 돌아오는 왕복 포함) Save 수명은 유지한 채 단조 `actionSeq`만 올려 보유된 이전 `followSelection` 콜백을 거부한다. 주소가 바뀌는 `openLocal`·`closeLocal`·`closeOriginal`·`closeComparison`은 `setPage`의 `canWrite`로 가드 확인 뒤·history 쓰기 직전에 현재 살아 있는 동일 계획인지 확인하고(오래된 확인은 주소에 쓰지 않음), `onWritten` 확인 뒤에만 슬롯 은퇴·배치 제거(`purge`)·`onLocalClose`·포커스 복귀를 수행한다. `closeLocal`·`closeComparison`도 `closeOriginal(purge?)`처럼 선택적 `purge` 연속 콜백을 받으며, 패널 메뉴 삭제를 지연시키려면 역할의 `onRemoveRequest`를 사용한다. 그래프 전용·동일 원본 키 전이는 동기적으로 처리한다.
  - v1 그래프는 페이지 파생 상태(`comparison === null && original === 'page'`)와 `unreadable` 사본에서 `null`을 방출하고, 그 외에는 `[publisher, ...(originalOpen ? [original] : []), ...(comparison ? [copy] : [])]` 형태와 `hold` 시 `publisher.outputs`·`copy.inputs` 연결을 그대로 유지한다.
- **검사:** 런타임은 선언된 고정 역할과 프리셋에 대한 모든 참조를 검사한다. `primary`가 선언되지 않았거나 조건부 역할이거나, 각 프리셋 트리와 `compact.layout`이 모르는 역할을 적거나 역할·`'*'`를 두 번 적거나 고정 역할을 빠뜨리면 예외로 거부한다. 프리셋 트리에서 `placement` 없는 조건부 역할이나 `'*'`의 탭 묶음에 고정 역할이 없을 때, `{ before }`가 선언하지 않은 역할을 가리킬 때도 거부한다. 이 검사는 `enabled`와 무관해 잘못된 선언은 첫 렌더에서 실패한다. `added`의 id는 데이터에서 오므로 중복은 예외가 아니라 `PanelWorkspace`의 개발 진단이 알린다. `named`에서는 `defaults.fit`·`defaults.stack`이 방출된 프리셋 ID에 없는 경우(빈 프리셋 맵 포함)도 예외로 거부한다. 타입은 빈 `roles`, 선택 키·키 집합이 다른 유니온·숫자 리터럴 키·인덱스 시그니처(템플릿 리터럴 포함)가 있는 `roles`, 조건부 역할의 `primary` 사용, 알 수 없는 `primary`·역할·`named.defaults`, 빈 `tabs`, 자식 2개 미만 분기 같은 흔한 실수를 컴파일 시점에 더 일찍 막고, ID 형식·크기·가중치는 `PanelWorkspace`가 원래 예외로 검사하지 않으므로 선언 계층에서 중복 검사하지 않는다.
- **타입 검사 한계:** 타입 검사는 역할 맵의 겉보기 타입에서 계산하는 조기 피드백이다. 스프레드, 넓혀진 계산 키, 타입 좁히기(`Pick`·더 좁은 주석·명시적 타입 인자 등)로 타입에서 지워진 키는 컴파일을 통과할 수 있지만 `workspace()`의 런타임 검사가 명확한 메시지로 거부한다. 패널 구성이 달라지는 메뉴는 분기별로 고정 키가 드러나는 역할 객체를 직접 만들고, 더 큰 객체에서 일부 역할만 쓸 때는 해당 키만 실제로 복사해 넘긴다.
- **호환성:** 저장 키, 프리셋 ID, 패널 ID, `data-workspace-primary` 표식, 저장 바이트 형식, 저장 뷰 v1 그래프 형식, 900px 기본 `compactBelow`와 읽기 시 무쓰기 규칙은 직접 `PanelWorkspaceProps`와 `useSavedViewPanels`를 쓸 때와 같다.

#### 옵션과 설명 선언 (`DeclaredWorkspace`)

`<DeclaredWorkspace {...declaredWorkspace({ ... })} />`는 `workspace()`와 같은 선언에 `options`와 `explain`을 더 받는다. 메뉴는 콜백·상태·저장 뷰 훅을 쓰지 않는다. 둘 다 선언하지 않으면 `workspace()`와 같은 화면이고 버튼이나 줄이 늘지 않는다. `recipe`는 `explain`이 대신하므로 넘기면 타입 오류다. `conditional()` 안에서 옵션을 읽는 `render`는 인자 타입을 `(options: PanelOptionValues)`로 적는다.

```tsx
const ORDERS = declaredWorkspace({
  key: 'orders', label: text('주문', 'Orders'), primary: 'bars',
  roles: { bars: { title: text('매장별 주문', 'Orders by store'), declarationId: 'storeBars', render: options => <StoreBars order={options.order} /> } },
  layout: tabs('bars'), options: { items: [ORDER_OPTION] }, explain: true,
});
```

- **`options: { items }`:** 작업 영역 도구 줄의 `보기` 메뉴로 그리고, 값은 모든 역할의 `render(options)`에 넘긴다. 값은 옵션의 page key에 둔다(기본값 = 키 없음). 매니페스트 `pageKeys`에 없는 키는 값의 주인과 관계없이 첫 렌더에서 예외다. 잘못된 값이면 작업 영역 대신 이름을 밝힌 경고와 `초기화`를 보여 본문이 조회를 보내지 않는다.
- **`explain: true`:** Registry가 아는 패널(`declarationId`, 없으면 역할 id)의 동작 메뉴에 `이 패널 만든 방법`을 둔다. 한 번에 하나만 열리고 주소와 저장 뷰에 남지 않는다.
- **설명이 닫히는 때:** 뷰 열기(같은 뷰·같은 조건 포함), 조회 조건·Scope·사용자·세션 변경, 그 패널이 닫힐 때다. 되돌아와도 다시 열리지 않는다. 드릴과 page key 변경에는 남는다. 패널 `숨기기`는 닫기가 아니다.
- **`explain: { back }`:** `back(panel, close)`가 뒷면 그림만 바꾸고 상태는 작업 영역에 남는다.
- **상태의 주인은 하나:** `options`와 `explain`에 `value`와 `onChange`를 함께 주면 메뉴가 상태를 가진다. 이때 작업 영역은 옵션 값을 주소에서 읽거나 쓰지 않고, 잘못된 값의 검사와 경고도 메뉴 몫이다. 반쪽만 주면 타입 오류이자 첫 렌더 예외이고, 떠 있는 동안 주인을 바꿔도 예외다.

#### 선언 예

가장 작은 역할은 `{ title, render }`이다. `title`과 `label`은 `{ ko, en }`이다. 트리 하나, 이름 있는 프리셋 하나, 모드마다 다른 프리셋을 차례로 보인다.

```tsx
import { column, conditional, named, PanelWorkspace, preset, split, tabs, workspace, type WorkspaceAddedRole } from '@ap/components';

const text = (ko: string, en: string) => ({ ko, en });
const Body = ({ name }: { name: string }) => <p>{name}</p>;
const roles = {
  overview: { title: text('개요', 'Overview'), render: () => <Body name="overview" /> },
  detail: { title: text('상세', 'Detail'), render: () => <Body name="detail" /> },
};

// 트리 하나: compare는 detail 옆 탭으로 열리고, 열려 있는 동안 켜져도 같은 자리에 온다.
function DemoTree({ comparing }: { comparing: boolean }) {
  return <PanelWorkspace {...workspace({
    key: 'demo-tree', label: text('데모', 'Demo'), primary: 'overview',
    roles: { ...roles, compare: conditional({ title: text('비교', 'Compare'), render: () => <Body name="compare" /> }, comparing) },
    layout: split([60, tabs('overview')], [40, tabs('detail', 'compare')]),
  })} />;
}

// preset: 프리셋 id와 이름을 정하고, 사용자가 더한 패널과 아래 줄을 받는다.
function DemoPreset({ extras, trend }: { extras: WorkspaceAddedRole[]; trend: boolean }) {
  return <PanelWorkspace {...workspace({
    key: 'demo-preset', label: text('데모', 'Demo'), primary: 'overview', mode: 'fit', added: extras,
    roles: { ...roles, trend: conditional({ title: text('추세', 'Trend'), render: () => <Body name="trend" />, placement: { below: 40 } }, trend) },
    layout: preset('base', text('기본 배치', 'Default'),
      column([60, split([60, tabs('overview')], [40, tabs('detail', '*')])], [40, tabs('trend')])),
  })} />;
}

// named: 화면 맞춤과 아래로 쌓기가 다른 트리로 시작하고, 700px 미만에서는 한 묶음이 된다.
function DemoNamed() {
  return <PanelWorkspace {...workspace({
    key: 'demo-named', label: text('데모', 'Demo'), primary: 'overview', mode: 'fit', roles,
    layout: named({ fit: 'wide', stack: 'tall' }, {
      wide: { label: text('가로', 'Wide'), tree: split([60, tabs('overview')], [40, tabs('detail')]) },
      tall: { label: text('세로', 'Tall'), tree: column([50, tabs('overview')], [50, tabs('detail')]) },
    }),
    compact: { below: 700, layout: tabs('overview', 'detail') },
  })} />;
}
```

테스트는 `PanelWorkspace`를 `@ap/kernel`의 `I18nProvider` 안에 렌더링한다. `I18nProvider`의 기본 언어는 한국어라 탭은 한국어 제목으로 찾고, jsdom에는 `ResizeObserver`가 없어 시험에서 대역을 넣는다. 도크 엔진은 늦게 불러오므로 첫 탭은 `findByRole('tab', …)`로 기다린다.
