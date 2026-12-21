### 12.8 PanelWorkspace — 작업 영역 선언 API (#4493)

[PanelWorkspace](12-08-panelworkspace.md)의 패널 구성은 `@ap/components` 루트의 선언 빌더(`workspace`, `tabs`, `split`, `column`, `preset`, `named`, `conditional`), 연결 사본 훅(`useLinkedCopies`), 관련 타입(`WorkspaceRole`, `WorkspaceConditionalRole`, `WorkspaceMenuItem`, `WorkspaceTree`, `LinkedCopiesConfig`, `LinkedCopiesOptions`, `LinkedCopyAddress`, `LinkedCopyGraphSpec`, `LinkedCopyState`, `LinkedCopyTarget`, `LinkedCopyTime`)으로 작성한다. 메뉴가 역할·기본 패널·배치 트리(또는 단일 프리셋·`fit`/`stack` 기본이 다른 이름 붙은 프리셋)·`mode`·`compact` 규칙만 선언하면 `workspace(...)`가 `PanelWorkspaceProps`를 직접 돌려준다(`<PanelWorkspace {...workspace({ ... })} />`).

- **빌더:**
  - `tabs(...roles)`: 비어 있지 않은 탭 그룹.
  - `split([weight, tree], ...)`: 가로 분할(자식 2개 이상).
  - `column([weight, tree], ...)`: 세로 분할(자식 2개 이상).
  - `preset(id, label, tree)`: 이름 있는 단일 프리셋.
  - `named({ fit, stack }, presets)`: 이름 있는 여러 프리셋과 모드별 기본 프리셋.
  - `conditional(role, enabled = true)`: 조건부로 열리고 닫히는 역할. `primary`와 정적 `layout` 트리에서는 타입으로 제외되며, `enabled`가 `false`면 출력 `panels`에서 빠진다.
  - `workspace({ key, label, roles, primary, layout, mode?, compact?, reveal?, addition? })`: 선언을 `PanelWorkspaceProps`로 변환한다.
- **변환 규칙 (`workspace`):**
  - `key` → `persistKey`, `mode` → `initialMode`, `compact.below` → `compactBelow`, `compact.layout` → `compactLayout`, `reveal` → `revealRequest`, `addition` → `analysisPanelAddition`. 생략된 선택 필드는 출력 객체에서 뺀다.
  - `roles`의 JavaScript 고유 키 열거 순서(배열 인덱스 같은 정수형 ID가 오름차순으로 먼저 오고, 나머지 문자열 키는 삽입 순서)대로 활성 역할(`conditional`이 아니거나 `enabled: true`)만으로 `panels`를 만든다. `role.height`는 `preferredHeight`, `role.selectionSourceId`는 `analysisSelectionSourceId`, `primary`와 일치하는 역할에만 `primary: true`를 붙인다. `icon`·`minWidth`·`minHeight`·`badge`·`placement`·`onRemove`는 있을 때만 넘긴다.
  - 활성 역할 중 하나라도 `menuItems`를 선언하면 `panelMenuItems`를 방출하고, 선언하지 않은 역할에는 빈 배열 `[]`을 돌려준다.
  - 맨 트리는 단일 프리셋 `default`로, `preset`은 그 `id`로, `named`는 JavaScript 고유 키 열거 순서(배열 인덱스 같은 정수형 ID가 오름차순으로 먼저 오고, 나머지 문자열 키는 삽입 순서)대로 `presets`를 만든다. `named`의 `defaults.fit`은 `initialPreset`이고, `defaults.stack`은 `defaults.fit`과 다를 때만 `stackPreset`에 넣는다.
- **연결 패널·붙잡은 사본 (`useLinkedCopies`):**
  - `{ publisher, local, original, copy, source, time, originalTitle, address, owner, focusReturn, onLocalClose? }`와 `{ localItem, addPeriod, useFacts, isReady }`를 받아 `{ originalItem, facts, comparison, revealRequest, addition, openLocal, closeLocal, followSelection, closeOriginal, closeComparison, follow }`를 돌려준다. 원본/비교 사본 슬롯 상태, 저장 뷰 v1 그래프 직렬화·복원(`useSavedViewPanels`), `revealRequest`, `analysisPanelAddition`, 닫기 뒤 포커스 복귀와 `followSelection` 억제, `openLocal`·`closeLocal`·`followSelection`·`closeOriginal`·`closeComparison`·`follow` 동작을 SDK가 소유하고, 도메인 쿼리(`useFacts`)·준비 판정(`isReady`)·주소 코덱(`address.decode`/`encode`)·문구·본문 렌더링은 메뉴에 남는다.
  - `owner`가 바뀌면 슬롯 상태를 `{ original: 'page', comparison: null }`로 즉시 초기화하고, `owner`·슬롯 상태·직렬화된 v1 그래프 투영·명시적 `onOpen` 전달이 커밋될 때만 단일 상태 레코드 안의 `lifetime` 토큰을 단조롭게 갱신해 지연된 Save 응답이 주소 파생 그래프 변동이나 Open 경계를 넘어 묶이지 않게 한다. 이미 유효하게 열려 있는 원본(`page` 또는 `open`)에 대한 동일 항목 재열기는 기존 슬롯 정책과 Save 수명을 유지하며, 수동 대상 변경이 승인되거나 대상·로컬 항목이 어긋나면 대기 중인 이전 항목의 연결 reveal을 폐기하고 유효 연결 대상(`originalItem`)이 일치할 때만 승격한다. 주소가 바뀌는 `openLocal`·`closeLocal`·`closeOriginal`·`closeComparison`은 `setPage`의 `canWrite`로 가드 확인 뒤·history 쓰기 직전에 현재 살아 있는 동일 계획인지 확인하고(오래된 확인은 주소에 쓰지 않음), `onWritten` 확인 뒤에만 슬롯 은퇴·배치 제거(`purge`)·`onLocalClose`·포커스 복귀를 수행한다. `closeLocal`·`closeComparison`도 `closeOriginal(purge?)`처럼 선택적 `purge` 연속 콜백을 받으며, 패널 메뉴 삭제를 지연시키려면 역할의 `onRemoveRequest`를 사용한다. 그래프 전용·동일 원본 키 전이는 동기적으로 처리한다.
  - v1 그래프는 페이지 파생 상태(`comparison === null && original === 'page'`)와 `unreadable` 사본에서 `null`을 방출하고, 그 외에는 `[publisher, ...(originalOpen ? [original] : []), ...(comparison ? [copy] : [])]` 형태와 `hold` 시 `publisher.outputs`·`copy.inputs` 연결을 그대로 유지한다.
- **검사:** 런타임은 선언된 고정 역할과 프리셋에 대한 모든 참조를 검사한다. `primary`가 선언된 고정 역할에 없거나 각 프리셋 트리와 `compact.layout`에 미선언·조건부·중복·누락된 고정 역할이 있으면 예외로 거부하며, `named`에서는 `defaults.fit`·`defaults.stack`이 방출된 프리셋 ID에 없는 경우(빈 프리셋 맵 포함)도 예외로 거부한다. 타입은 빈 `roles`, 선택 키·키 집합이 다른 유니온·숫자 리터럴 키·인덱스 시그니처(템플릿 리터럴 포함)가 있는 `roles`, 조건부 역할의 `primary`·정적 트리 사용, 알 수 없는 `primary`·역할·`named.defaults`, 빈 `tabs`, 자식 2개 미만 분기 같은 흔한 실수를 컴파일 시점에 더 일찍 막고, ID 형식·크기·가중치는 `PanelWorkspace`가 원래 예외로 검사하지 않으므로 선언 계층에서 중복 검사하지 않는다.
- **타입 검사 한계:** 타입 검사는 역할 맵의 겉보기 타입에서 계산하는 조기 피드백이다. 스프레드, 넓혀진 계산 키, 타입 좁히기(`Pick`·더 좁은 주석·명시적 타입 인자 등)로 타입에서 지워진 키는 컴파일을 통과할 수 있지만 `workspace()`의 런타임 검사가 명확한 메시지로 거부한다. 패널 구성이 달라지는 메뉴는 분기별로 고정 키가 드러나는 역할 객체를 직접 만들고, 더 큰 객체에서 일부 역할만 쓸 때는 해당 키만 실제로 복사해 넘긴다.
- **호환성:** 저장 키, 프리셋 ID, 패널 ID, `data-workspace-primary` 표식, 저장 바이트 형식, 저장 뷰 v1 그래프 형식, 900px 기본 `compactBelow`와 읽기 시 무쓰기 규칙은 직접 `PanelWorkspaceProps`와 `useSavedViewPanels`를 쓸 때와 같다.
